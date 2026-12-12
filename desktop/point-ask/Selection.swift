import AppKit
import ApplicationServices

let jade = NSColor(srgbRed: 36/255, green: 99/255, blue: 75/255, alpha: 1)
struct Selection {
    var app = ""
    var quote = ""
    var png: Data?
    var needsAccessibility = false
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

// Only quote a visible line directly under the pointer. An editor's AXValue
// may be the entire document, even when just one line is on screen.
private func lineAt(_ point: CGPoint, in element: AXUIElement, frame: CGRect) -> (String,CGRect)? {
    func value(_ key: String, _ parameter: CFTypeRef) -> CFTypeRef? {
        var raw: CFTypeRef?
        guard AXUIElementCopyParameterizedAttributeValue(element,key as CFString,parameter,&raw) == .success else { return nil }
        return raw
    }
    var position = point, index = CFRange(), line = CFRange(), box = CGRect.zero
    guard let parameter = AXValueCreate(.cgPoint,&position),
          let range = value(kAXRangeForPositionParameterizedAttribute,parameter), CFGetTypeID(range) == AXValueGetTypeID(),
          AXValueGetValue(range as! AXValue,.cfRange,&index), index.location >= 0,
          let row = value(kAXLineForIndexParameterizedAttribute,NSNumber(value:index.location)),
          let span = value(kAXRangeForLineParameterizedAttribute,row), CFGetTypeID(span) == AXValueGetTypeID(),
          AXValueGetValue(span as! AXValue,.cfRange,&line), (1...2048).contains(line.length),
          let bounds = value(kAXBoundsForRangeParameterizedAttribute,span), CFGetTypeID(bounds) == AXValueGetTypeID(),
          AXValueGetValue(bounds as! AXValue,.cgRect,&box), box.contains(point), frame.insetBy(dx:-2,dy:-2).contains(box),
          let text = value(kAXStringForRangeParameterizedAttribute,span) as? String else { return nil }
    return (text,box)
}

private func boundsOf(_ element: AXUIElement) -> CGRect? {
    var origin = CGPoint.zero, size = CGSize.zero
    guard let p = attribute(element,kAXPositionAttribute), CFGetTypeID(p) == AXValueGetTypeID(),
          let s = attribute(element,kAXSizeAttribute), CFGetTypeID(s) == AXValueGetTypeID(),
          AXValueGetValue(p as! AXValue,.cgPoint,&origin), AXValueGetValue(s as! AXValue,.cgSize,&size),
          size.width >= 3, size.height >= 3 else { return nil }
    return CGRect(origin:origin,size:size)
}

private func protectedField(_ element: AXUIElement) -> Bool {
    attribute(element,kAXSubroleAttribute) as? String == "AXSecureTextField" ||
        attribute(element,"AXProtectedContent") as? Bool == true
}

// Prefer the pointed leaf. Group labels are useful for calendar entries,
// table cells and icon buttons, but never serialize a whole window or editor.
private func labelOf(_ element: AXUIElement, role: String) -> String? {
    let keys = ["AXButton","AXCheckBox","AXRadioButton","AXMenuItem","AXPopUpButton"].contains(role)
        ? [kAXTitleAttribute,kAXDescriptionAttribute,kAXValueAttribute]
        : [kAXValueAttribute,kAXTitleAttribute,kAXDescriptionAttribute]
    for key in keys {
        let value = attribute(element,key)
        var label = (value as? String)?.trimmingCharacters(in:.whitespacesAndNewlines) ?? ""
        if label.isEmpty, ["AXCell","AXSlider","AXValueIndicator"].contains(role),
           let number = value as? NSNumber { label = number.stringValue }
        if !label.isEmpty { return label.utf16.count <= 12000 ? label : nil }
    }
    return nil
}

private func hit(_ point: CGPoint, pid: pid_t, app: String) -> Target? {
    let application = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(application, 0.16)
    var element: AXUIElement?
    AXUIElementCopyElementAtPosition(application, Float(point.x), Float(point.y), &element)
    let deadline = ProcessInfo.processInfo.systemUptime + 0.35
    let containers = ["AXGroup","AXRow","AXCell","AXHeading","AXLink","AXListItem"]
    let labels = ["AXStaticText","AXButton","AXMenuItem","AXImage","AXCheckBox","AXRadioButton",
                  "AXPopUpButton","AXMenuButton","AXTab","AXSlider","AXValueIndicator","AXDisclosureTriangle"]
    var candidates: [(AXUIElement,String,CGRect)] = []
    // Check ancestors for protected fields before asking for any text.
    for _ in 0..<6 {
        guard let item = element, ProcessInfo.processInfo.systemUptime < deadline else { break }
        AXUIElementSetMessagingTimeout(item, 0.12)
        let role = attribute(item,kAXRoleAttribute) as? String ?? ""
        if ["AXWindow","AXApplication","AXWebArea","AXScrollArea","AXSplitGroup","AXTable","AXList"].contains(role) { break }
        if protectedField(item) {
            return Target(frame:boundsOf(item) ?? CGRect(origin:point,size:CGSize(width:1,height:1)),app:app,quote:"",secure:true)
        }
        if let box = boundsOf(item), box.contains(point) {
            if ["AXTextField","AXTextArea","AXComboBox"].contains(role) {
                var raw: CFTypeRef?
                var selected = CGRect.zero, span = CFRange()
                if let range = attribute(item,kAXSelectedTextRangeAttribute), CFGetTypeID(range) == AXValueGetTypeID(),
                   AXValueGetValue(range as! AXValue,.cfRange,&span), (1...12000).contains(span.length),
                   AXUIElementCopyParameterizedAttributeValue(item,kAXBoundsForRangeParameterizedAttribute as CFString,range,&raw) == .success,
                   let raw, CFGetTypeID(raw) == AXValueGetTypeID(), AXValueGetValue(raw as! AXValue,.cgRect,&selected),
                   selected.contains(point), box.insetBy(dx:-2,dy:-2).contains(selected),
                   let quote = attribute(item,kAXSelectedTextAttribute) as? String, !quote.isEmpty, quote.utf16.count <= 12000 {
                    return Target(frame:selected,app:app,quote:quote,secure:false)
                }
                guard let (line,rect) = lineAt(point,in:item,frame:box) else { return nil }
                let text = line.trimmingCharacters(in:.whitespacesAndNewlines)
                return text.isEmpty ? nil : Target(frame:rect,app:app,quote:text,secure:false)
            }
            if labels.contains(role) || containers.contains(role) {
                candidates.append((item,role,box))
            }
        }
        guard let parent = attribute(item,kAXParentAttribute), CFGetTypeID(parent) == AXUIElementGetTypeID() else { break }
        element = (parent as! AXUIElement)
    }
    for (item,role,frame) in candidates {
        guard ProcessInfo.processInfo.systemUptime < deadline else { break }
        if containers.contains(role) && (frame.height > 320 || frame.width > 1450) { continue }
        if let text = labelOf(item,role:role) {
            return Target(frame:frame,app:app,quote:text,secure:false)
        }
        var count: CFIndex = 0
        guard containers.contains(role),
              AXUIElementGetAttributeValueCount(item,kAXChildrenAttribute as CFString,&count) == .success,
              (1...24).contains(count), let children = attribute(item,kAXChildrenAttribute) as? [AXUIElement] else { continue }
        // A click on the padding of a named cell or link belongs to that object.
        // Never collect a row of neighbours or traverse unrelated groups.
        let singleLabel = children.count == 1 && ["AXCell","AXLink","AXHeading"].contains(role)
        for child in children {
            guard ProcessInfo.processInfo.systemUptime < deadline else { return nil }
            guard let rect = boundsOf(child), rect.contains(point) || (singleLabel && frame.contains(rect)),
                  !protectedField(child), let kind = attribute(child,kAXRoleAttribute) as? String,
                  labels.contains(kind), let text = labelOf(child,role:kind) else { continue }
            return Target(frame:singleLabel ? frame : rect,app:app,quote:text,secure:false)
        }
    }
    return nil
}

// A native cursor stays locked to the pointer even while another app is
// responding to accessibility queries. The hotspot is always the arrow tip.
enum PointCursor {
    static let pick = arrow(label:"KTeam")
    static let quote = arrow(label:"点击引用")
    static let pressed = arrow(label:nil)
    private static func arrow(label:String?) -> NSCursor {
        let size = label == nil ? NSSize(width:30,height:30) : NSSize(width:88,height:48)
        let image = NSImage(size:size,flipped:true) { _ in
            let shadow = NSShadow()
            shadow.shadowColor = NSColor.black.withAlphaComponent(0.24)
            shadow.shadowBlurRadius = 2
            shadow.shadowOffset = NSSize(width:0,height:-1)
            let tip = NSBezierPath()
            tip.move(to:NSPoint(x:4,y:4))
            tip.line(to:NSPoint(x:25,y:11))
            tip.curve(to:NSPoint(x:25,y:13),controlPoint1:NSPoint(x:26.5,y:11.5),controlPoint2:NSPoint(x:26.5,y:12.5))
            tip.line(to:NSPoint(x:15,y:15))
            tip.line(to:NSPoint(x:12.5,y:25))
            tip.curve(to:NSPoint(x:10.5,y:25),controlPoint1:NSPoint(x:12,y:26.5),controlPoint2:NSPoint(x:11,y:26.5))
            tip.close()
            NSGraphicsContext.saveGraphicsState()
            shadow.set()
            tip.lineJoinStyle = .round
            tip.lineWidth = 3.5
            NSColor.white.setStroke()
            tip.stroke()
            NSGraphicsContext.restoreGraphicsState()
            jade.setFill()
            tip.fill()
            if let label {
                let badge = NSBezierPath(roundedRect:NSRect(x:20,y:21,width:64,height:22),xRadius:11,yRadius:11)
                NSGraphicsContext.saveGraphicsState()
                shadow.set()
                badge.fill()
                NSGraphicsContext.restoreGraphicsState()
                NSColor.white.withAlphaComponent(0.78).setStroke()
                badge.lineWidth = 1
                badge.stroke()
                let title = NSAttributedString(string:label,attributes:[.font:NSFont.systemFont(ofSize:12,weight:.semibold),.foregroundColor:NSColor.white])
                let text = title.size()
                title.draw(at:NSPoint(x:round(52-text.width/2),y:round(32-text.height/2)))
            }
            return true
        }
        return NSCursor(image:image,hotSpot:NSPoint(x:4,y:4))
    }
    static let crop: NSCursor = {
        let image = NSImage(size:NSSize(width:30,height:30),flipped:true) { _ in
            let cross = NSBezierPath()
            for delta:CGFloat in [-1,1] {
                cross.move(to:NSPoint(x:15+delta*4,y:15))
                cross.line(to:NSPoint(x:15+delta*12,y:15))
                cross.move(to:NSPoint(x:15,y:15+delta*4))
                cross.line(to:NSPoint(x:15,y:15+delta*12))
            }
            cross.lineCapStyle = .round
            NSColor.white.setStroke()
            cross.lineWidth = 4
            cross.stroke()
            jade.setStroke()
            cross.lineWidth = 2
            cross.stroke()
            return true
        }
        return NSCursor(image:image,hotSpot:NSPoint(x:15,y:15))
    }()
}

final class Picker: NSView {
    var choose: ((Selection, CGRect) -> Void)?
    private var origin: CGPoint?
    private var drag: CGRect?
    private var target: Target?
    private var last: CGPoint?
    private var timer: Timer?
    private var probing = false
    private var choosing = false
    private var pointer: CGPoint?
    private let trusted = AXIsProcessTrusted()
    private var missed = false
    private var prepared = Set<pid_t>()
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
    private var activeCursor: NSCursor = PointCursor.pick
    override func resetCursorRects() { addCursorRect(bounds,cursor:activeCursor) }
    private func updateCursor() {
        let next: NSCursor
        if target?.secure == true { next = .operationNotAllowed }
        else if drag != nil { next = PointCursor.crop }
        else if origin != nil || choosing { next = PointCursor.pressed }
        else if target?.quote.isEmpty == false { next = PointCursor.quote }
        else { next = PointCursor.pick }
        guard next !== activeCursor, let window, window.isVisible else { return }
        activeCursor = next
        window.invalidateCursorRects(for:self)
        next.set()
    }
    func start() {
        timer = Timer.scheduledTimer(withTimeInterval: 0.04, repeats: true) { [weak self] _ in self?.probe() }
        activeCursor.set()
        probe()
    }
    private func locate(_ p: CGPoint, then: @escaping (Target?) -> Void) {
        guard trusted, let window else { then(nil); return }
        let point = flipped(CGRect(origin:window.convertPoint(toScreen:p),size:.zero)).origin
        guard let (_,pid,app) = windows.first(where: { $0.0.contains(point) }) else { then(nil); return }
        let maxArea = bounds.width * bounds.height * 0.55
        let prepare = prepared.insert(pid).inserted
        let url = prepare ? NSRunningApplication(processIdentifier:pid)?.bundleURL : nil
        DispatchQueue.global(qos:.userInteractive).async {
            // Chromium/Electron may not expose the web accessibility tree until requested.
            if let url, ["Electron Framework","Google Chrome Framework","Chromium Framework","Microsoft Edge Framework"].contains(where:{
                FileManager.default.fileExists(atPath:url.appendingPathComponent("Contents/Frameworks/"+$0+".framework").path)
            }) {
                let application = AXUIElementCreateApplication(pid)
                AXUIElementSetMessagingTimeout(application,0.12)
                AXUIElementSetAttributeValue(application,"AXManualAccessibility" as CFString,kCFBooleanTrue)
            }
            var found = hit(point,pid:pid,app:app)
            if prepare && found == nil {
                Thread.sleep(forTimeInterval:0.07)
                found = hit(point,pid:pid,app:app)
            }
            let result = found
            DispatchQueue.main.async {
                guard let found = result, found.secure || found.frame.width * found.frame.height < maxArea else {
                    then(nil); return
                }
                then(found)
            }
        }
    }
    private func probe() {
        guard !choosing, origin == nil, let window, window.isVisible else { return }
        let p = window.mouseLocationOutsideOfEventStream
        if pointer != p {
            pointer = p
            missed = false
            if targetRect?.contains(p) != true { target = nil; updateCursor() }
            needsDisplay = true
        }
        guard trusted, !probing, p != last else { return }
        last = p
        probing = true
        locate(p) { [weak self] found in
            guard let self else { return }
            self.probing = false
            guard !self.choosing, self.origin == nil, self.window?.isVisible == true, self.pointer == p else { return }
            self.target = found
            self.updateCursor()
            self.needsDisplay = true
        }
    }
    private var targetRect: CGRect? {
        guard let target, let window else { return nil }
        return window.convertFromScreen(flipped(target.frame)).intersection(bounds)
    }
    private var outline: CGRect? { drag ?? targetRect }
    override func draw(_ dirtyRect: NSRect) {
        NSColor.black.withAlphaComponent(drag == nil ? 0.008 : 0.055).setFill()
        bounds.fill()
        if let rect = outline {
            let box = NSBezierPath(roundedRect:rect.insetBy(dx:-1,dy:-1), xRadius:5, yRadius:5)
            (target?.secure == true && drag == nil ? NSColor.systemRed : jade).setStroke()
            jade.withAlphaComponent(0.09).setFill()
            box.fill()
            box.lineWidth = 1.5
            box.stroke()
            if drag == nil, let target, !target.secure {
                let preview = target.quote.split(whereSeparator: { $0.isWhitespace }).joined(separator:" ")
                let title = (target.app.isEmpty ? "" : target.app+"  ·  ") + String(preview.prefix(28)) + (preview.count > 28 ? "…" : "")
                let style = NSMutableParagraphStyle()
                style.lineBreakMode = .byTruncatingTail
                let label = NSAttributedString(string:title,attributes:[.font:NSFont.systemFont(ofSize:12,weight:.medium),
                    .foregroundColor:NSColor.white,.paragraphStyle:style])
                let width = min(338,bounds.width-16,ceil(label.size().width)+22)
                let x = max(8,min(rect.minX,bounds.maxX-width-8))
                let y = rect.maxY+34 <= bounds.maxY ? rect.maxY+5 : rect.minY-31
                let chip = CGRect(x:x,y:y,width:width,height:26)
                if bounds.contains(chip) {
                    jade.setFill()
                    NSBezierPath(roundedRect:chip,xRadius:9,yRadius:9).fill()
                    label.draw(in:chip.insetBy(dx:11,dy:5))
                }
            }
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
        else if choosing { hint = "正在选取…" }
        else if !trusted { hint = "点选需要辅助功能权限    ·    按 A 开启    ·    拖动截图    ·    Esc 退出" }
        else if let target {
            hint = target.secure ? "密码输入框不可选取    ·    Esc 退出" :
                target.app + "    点击引用    ·    拖动截图    ·    Esc 退出"
        } else if missed { hint = "这里没有可引用的内容    ·    换个位置点选，或拖动截图" }
        else { hint = "移到内容上，单击引用    ·    拖动截图    ·    空格直接问    ·    Esc 退出" }
        let label = NSAttributedString(string:hint,attributes:[.font:NSFont.systemFont(ofSize:13,weight:.medium),.foregroundColor:NSColor.white])
        let size = label.size()
        let top = (window?.mouseLocationOutsideOfEventStream.y ?? 0) < 100
        let pill = NSRect(x:(bounds.width-size.width)/2-18, y:top ? bounds.maxY-90 : 44, width:size.width+36,height:38)
        NSColor(calibratedWhite:0.10,alpha:0.91).setFill()
        NSBezierPath(roundedRect:pill,xRadius:19,yRadius:19).fill()
        label.draw(at:NSPoint(x:pill.minX+18,y:pill.midY-size.height/2))
    }
    override func mouseDown(with event:NSEvent) {
        guard !choosing else { return }
        origin = event.locationInWindow
        pointer = origin
        updateCursor()
    }
    override func mouseDragged(with event:NSEvent) {
        guard let origin else { return }
        let p = event.locationInWindow
        let rect = CGRect(x:min(origin.x,p.x), y:min(origin.y,p.y),width:abs(p.x-origin.x),height:abs(p.y-origin.y)).intersection(bounds)
        if max(rect.width,rect.height) >= 5 { drag = rect } else { drag = nil }
        updateCursor()
        needsDisplay = true
    }
    override func mouseUp(with event:NSEvent) {
        guard !choosing, let start = origin else { return }
        defer { updateCursor() }
        origin = nil
        let box = drag
        drag = nil
        needsDisplay = true
        if let box {
            guard box.width >= 5, box.height >= 5, target?.secure != true else { return }
            captureDrag(box)
            return
        }
        // A click never captures pixels, even when the app exposes no AX content.
        guard trusted else {
            if let window {
                finish(Selection(needsAccessibility:true),CGRect(origin:window.convertPoint(toScreen:start),size:.zero))
            }
            return
        }
        // Recheck the exact click instead of using a stale hover target.
        choosing = true
        locate(start) { [weak self] found in
            guard let self, self.choosing, let window = self.window, window.isVisible else { return }
            self.target = found
            self.choosing = false
            self.needsDisplay = true
            if found?.secure == true { self.updateCursor(); return }
            if let found, !found.quote.isEmpty, let rect = self.targetRect {
                self.finish(Selection(app:found.app,quote:found.quote),window.convertToScreen(rect))
            } else {
                self.missed = true
                self.updateCursor()
            }
        }
    }
    private func captureDrag(_ rect: CGRect) {
        guard let window else { return }
        let area = window.convertToScreen(rect)
        guard CGPreflightScreenCaptureAccess() else {
            finish(Selection(warning:"框选需要屏幕录制权限，授权后重新唤起随处问。"),area)
            return
        }
        guard let image = CGWindowListCreateImage(flipped(area),.optionOnScreenBelowWindow,CGWindowID(window.windowNumber),[.bestResolution]),
              let data = NSBitmapImageRep(cgImage:image).representation(using:.png,properties:[:]), data.count <= 6*1024*1024 else {
            finish(Selection(warning:"无法截取此区域，请缩小范围后重选。"),area);return
        }
        finish(Selection(png:data),area)
    }
    private func finish(_ selection:Selection,_ area:CGRect) {
        choosing = false
        timer?.invalidate()
        NSCursor.arrow.set()
        choose?(selection,area)
    }
    override func rightMouseDown(with event:NSEvent) { NSApp.terminate(nil) }
    override func keyDown(with event:NSEvent) {
        if event.keyCode == 53 { NSApp.terminate(nil) }
        if event.keyCode == 49 { finish(Selection(),CGRect(origin:NSEvent.mouseLocation,size:.zero)) }
        if event.keyCode == 0 && !trusted {
            requestTextSelection()
        }
    }
    deinit { timer?.invalidate() }
}


func requestTextSelection() {
    AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String:true] as CFDictionary)
    NSWorkspace.shared.open(URL(string:"x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")!)
    NSApp.terminate(nil)
}
