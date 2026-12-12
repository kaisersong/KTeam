import AppKit
import ApplicationServices

let jade = NSColor(srgbRed: 36/255, green: 99/255, blue: 75/255, alpha: 1)
struct Selection {
    var app = ""
    var quote = ""
    var png: Data?
    var warning = ""
    var hasContent: Bool { png != nil || !quote.isEmpty }
}

final class KeyPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
    override func cancelOperation(_ sender: Any?) { NSApp.terminate(nil) }
    init(_ rect: NSRect, overlay: Bool) {
        super.init(contentRect: rect, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        isOpaque = false
        backgroundColor = .clear
        hasShadow = !overlay
        level = overlay ? .screenSaver : .floating
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        hidesOnDeactivate = false
        isReleasedWhenClosed = false
        acceptsMouseMovedEvents = overlay
        isMovableByWindowBackground = !overlay
    }
}

// Quartz and AX share a top-left origin on the primary display, even when
// the menu bar or the pointer is on another screen.
func flipped(_ rect: CGRect) -> CGRect {
    CGRect(x: rect.minX, y: (NSScreen.screens.first?.frame.maxY ?? 0) - rect.maxY,
           width: rect.width, height: rect.height)
}

struct Target {
    let frame: CGRect
    let app: String
    let quote: String
    let secure: Bool
}

private func attribute(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success else { return nil }
    return value
}

private func hit(_ point: CGPoint, pid: pid_t, app: String) -> Target? {
    let application = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(application, 0.16)
    var element: AXUIElement?
    AXUIElementCopyElementAtPosition(application, Float(point.x), Float(point.y), &element)
    guard let element else { return nil }
    AXUIElementSetMessagingTimeout(element, 0.16)
    let role = attribute(element, kAXRoleAttribute) as? String ?? ""
    guard !["AXWindow","AXApplication","AXWebArea","AXScrollArea","AXSplitGroup"].contains(role),
          let p = attribute(element,kAXPositionAttribute), CFGetTypeID(p) == AXValueGetTypeID(),
          let s = attribute(element,kAXSizeAttribute), CFGetTypeID(s) == AXValueGetTypeID() else { return nil }
    var origin = CGPoint.zero, size = CGSize.zero
    guard AXValueGetValue(p as! AXValue,.cgPoint,&origin), AXValueGetValue(s as! AXValue,.cgSize,&size),
          size.width >= 3, size.height >= 3 else { return nil }
    var frame = CGRect(origin: origin, size: size)
    guard frame.contains(point) else { return nil }
    if attribute(element,kAXSubroleAttribute) as? String == "AXSecureTextField" {
        return Target(frame: frame, app: app, quote: "", secure: true)
    }
    var text = ""
    if ["AXTextField","AXTextArea","AXComboBox"].contains(role) {
        // Do not take an entire editor, including text outside the viewport.
        text = attribute(element,kAXSelectedTextAttribute) as? String ?? ""
        if !text.isEmpty, let range = attribute(element,kAXSelectedTextRangeAttribute) {
            var raw: CFTypeRef?
            var selected = CGRect.zero
            if AXUIElementCopyParameterizedAttributeValue(element,kAXBoundsForRangeParameterizedAttribute as CFString,range,&raw) == .success,
               let raw, CFGetTypeID(raw) == AXValueGetTypeID(), AXValueGetValue(raw as! AXValue,.cgRect,&selected),
               selected.width > 0, selected.height > 0 {
                // Anchor to the selection, not the entire document. Pointing
                // elsewhere in the editor must not silently quote old text.
                guard selected.contains(point) else { return nil }
                frame = selected.intersection(frame)
            }
        }
    } else if ["AXStaticText","AXLink","AXButton","AXCell","AXHeading","AXMenuItem"].contains(role) {
        text = (attribute(element,kAXValueAttribute) as? String) ?? (attribute(element,kAXTitleAttribute) as? String) ?? ""
    }
    text = text.trimmingCharacters(in: .whitespacesAndNewlines)
    return Target(frame: frame, app: app, quote: text.utf16.count <= 12000 ? text : "", secure: false)
}

final class Picker: NSView {
    var choose: ((Selection, CGRect) -> Void)?
    private var origin: CGPoint?
    private var drag: CGRect?
    private var target: Target?
    private var last: CGPoint?
    private var timer: Timer?
    private var probing = false
    private var showDragHint = false
    private let trusted = AXIsProcessTrusted()
    private let windows: [(CGRect,pid_t,String)] = {
        let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements], kCGNullWindowID) as? [[String:Any]] ?? []
        return rows.compactMap { row in
            guard row[kCGWindowLayer as String] as? Int == 0,
                  let bounds = row[kCGWindowBounds as String] as? NSDictionary,
                  let rect = CGRect(dictionaryRepresentation: bounds),
                  let pid = row[kCGWindowOwnerPID as String] as? pid_t else { return nil }
            return (rect, pid, row[kCGWindowOwnerName as String] as? String ?? "")
        }
    }()
    override var acceptsFirstResponder: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func resetCursorRects() { addCursorRect(bounds, cursor: .crosshair) }
    func start() {
        timer = Timer.scheduledTimer(withTimeInterval: 0.045, repeats: true) { [weak self] _ in self?.probe() }
        probe()
    }
    private func probe() {
        guard trusted, !probing, origin == nil, window?.isVisible == true else { return }
        let mouse = NSEvent.mouseLocation
        guard mouse != last else { return }
        last = mouse
        if showDragHint { showDragHint = false; needsDisplay = true }
        let point = flipped(CGRect(origin: mouse, size: .zero)).origin
        if target?.frame.contains(point) != true { target = nil; needsDisplay = true }
        guard let (_,pid,app) = windows.first(where: { $0.0.contains(point) }) else { return }
        probing = true
        DispatchQueue.global(qos:.userInteractive).async { [weak self] in
            let found = hit(point, pid: pid, app: app)
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                self.probing = false
                guard self.origin == nil, let window = self.window, window.isVisible else { return }
                let now = flipped(CGRect(origin:NSEvent.mouseLocation,size:.zero)).origin
                if let found, found.frame.contains(now),
                   !found.quote.isEmpty || found.secure || found.frame.width * found.frame.height < self.bounds.width * self.bounds.height * 0.55 {
                    self.target = found
                } else { self.target = nil }
                self.needsDisplay = true
            }
        }
    }
    private var outline: CGRect? {
        if let drag { return drag }
        guard let target, let window else { return nil }
        return window.convertFromScreen(flipped(target.frame)).intersection(bounds)
    }
    override func draw(_ dirtyRect: NSRect) {
        NSColor.black.withAlphaComponent(0.045).setFill()
        bounds.fill()
        if let rect = outline {
            let box = NSBezierPath(roundedRect:rect.insetBy(dx:-1,dy:-1), xRadius:5, yRadius:5)
            (target?.secure == true && drag == nil ? NSColor.systemRed : jade).setStroke()
            jade.withAlphaComponent(0.09).setFill()
            box.fill(); box.lineWidth = 2; box.stroke()
            if drag != nil {
                for x in [rect.minX,rect.maxX] { for y in [rect.minY,rect.maxY] {
                    NSColor.white.setFill()
                    let dot = NSBezierPath(ovalIn:NSRect(x:x-3,y:y-3,width:6,height:6))
                    dot.fill(); dot.stroke()
                }}
            }
        }
        let hint: String
        if let drag { hint = "\(Int(drag.width)) × \(Int(drag.height))    松开选取    ·    Esc 取消" }
        else if showDragHint { hint = "拖动鼠标框选需要的内容    ·    空格直接问    ·    Esc 退出" }
        else if let target {
            hint = target.secure ? "密码输入框不可选取    ·    Esc 退出" :
                target.app + (target.quote.isEmpty ? "    点击截取此区域" : "    点击引用文字") + "    ·    拖动框选    ·    Esc 退出"
        } else {
            hint = (trusted ? "指向内容或拖动框选" : "拖动框选    ·    A 开启辅助功能") + "    ·    空格直接问    ·    Esc 退出"
        }
        let label = NSAttributedString(string:hint,attributes:[.font:NSFont.systemFont(ofSize:13,weight:.medium),.foregroundColor:NSColor.white])
        let size = label.size()
        let top = (window?.mouseLocationOutsideOfEventStream.y ?? 0) < 100
        let pill = NSRect(x:(bounds.width-size.width)/2-18, y:top ? bounds.maxY-90 : 44, width:size.width+36,height:38)
        NSColor(calibratedWhite:0.10,alpha:0.91).setFill()
        NSBezierPath(roundedRect:pill,xRadius:19,yRadius:19).fill()
        label.draw(at:NSPoint(x:pill.minX+18,y:pill.midY-size.height/2))
    }
    override func mouseDown(with event:NSEvent) { origin = event.locationInWindow }
    override func mouseDragged(with event:NSEvent) {
        guard let origin else { return }
        let p = event.locationInWindow
        let rect = CGRect(x:min(origin.x,p.x), y:min(origin.y,p.y),width:abs(p.x-origin.x),height:abs(p.y-origin.y)).intersection(bounds)
        if rect.width >= 5 && rect.height >= 5 { drag = rect } else { drag = nil }
        needsDisplay = true
    }
    override func mouseUp(with event:NSEvent) {
        defer { origin = nil; drag = nil; needsDisplay = true }
        guard let window, let rect = outline, rect.width >= 3, rect.height >= 3,
              drag != nil || rect.contains(event.locationInWindow) else { showDragHint = true; return }
        if target?.secure == true { return }
        let area = window.convertToScreen(rect)
        if drag == nil,let target,!target.quote.isEmpty {
            finish(Selection(app:target.app,quote:target.quote),area);return
        }
        guard CGPreflightScreenCaptureAccess() else {
            finish(Selection(warning:"框选需要屏幕录制权限。授权后重新唤起，或直接输入问题。"),area)
            return
        }
        // Capture below the overlay. No full-display bitmap or temporary file.
        guard let image = CGWindowListCreateImage(flipped(area),.optionOnScreenBelowWindow,CGWindowID(window.windowNumber),[.bestResolution]),
              let data = NSBitmapImageRep(cgImage:image).representation(using:.png,properties:[:]), data.count <= 6*1024*1024 else {
            finish(Selection(warning:"无法截取此区域，请缩小范围后重选。"),area);return
        }
        finish(Selection(app:drag == nil ? (target?.app ?? "") : "",png:data),area)
    }
    private func finish(_ selection:Selection,_ area:CGRect) {
        timer?.invalidate()
        choose?(selection,area)
    }
    override func rightMouseDown(with event:NSEvent) { NSApp.terminate(nil) }
    override func keyDown(with event:NSEvent) {
        if event.keyCode == 53 { NSApp.terminate(nil) }
        if event.keyCode == 49 { finish(Selection(),CGRect(origin:NSEvent.mouseLocation,size:.zero)) }
        if event.keyCode == 0 && !trusted {
            AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String:true] as CFDictionary)
            NSApp.terminate(nil)
        }
    }
    deinit { timer?.invalidate() }
}
