import SwiftUI
import AppKit

func emit(_ event:[String:String]) {
    guard var data = try? JSONSerialization.data(withJSONObject:event,options:.withoutEscapingSlashes) else { return }
    data.append(10)
    FileHandle.standardOutput.write(data)
}

final class PointApp: NSObject, NSApplicationDelegate {
    private let model = Conversation()
    private var panel: KeyPanel?
    private var monitor: Any?
    func applicationDidFinishLaunching(_ notification:Notification) {
        monitor = NSEvent.addLocalMonitorForEvents(matching:.keyDown) { event in
            if event.keyCode == 53 && (event.window?.firstResponder as? NSTextView)?.hasMarkedText() != true {
                NSApp.terminate(nil); return nil
            }
            return event
        }
        model.reselect = { [weak self] in self?.select() }
        model.resize = { [weak self] size in self?.fit(size) }
        select()
        emit(["type":"list"])
        DispatchQueue.global().async { [weak self] in
            while let line = readLine() {
                guard let event = try? JSONSerialization.jsonObject(with:Data(line.utf8)) as? [String:Any] else { continue }
                DispatchQueue.main.async { [weak self] in self?.model.receive(event) }
            }
            DispatchQueue.main.async { NSApp.terminate(nil) }
        }
    }
    private func select() {
        panel?.orderOut(nil)
        guard let screen = NSScreen.screens.first(where:{$0.frame.contains(NSEvent.mouseLocation)}) ?? NSScreen.main else { NSApp.terminate(nil);return }
        let picker = Picker(frame:NSRect(origin:.zero,size:screen.frame.size))
        picker.choose = { [weak self] selection,area in self?.chat(selection,area,screen) }
        let overlay = KeyPanel(screen.frame,overlay:true)
        panel = overlay
        NotificationCenter.default.addObserver(forName:NSWindow.didResignKeyNotification,object:overlay,queue:.main) { [weak self, weak overlay] _ in
            DispatchQueue.main.async {
                if let overlay, self?.panel === overlay, overlay.isVisible, !overlay.isKeyWindow { NSApp.terminate(nil) }
            }
        }
        overlay.contentView = picker
        overlay.setFrame(screen.frame,display:true)
        overlay.makeKeyAndOrderFront(nil)
        overlay.makeFirstResponder(picker)
        picker.start()
    }
    private func chat(_ selection:Selection,_ area:CGRect,_ screen:NSScreen) {
        panel?.orderOut(nil)
        model.context = selection
        model.inspecting = false
        let view = NSHostingView(rootView:Chat(model:model))
        let size = view.fittingSize
        let visible = screen.visibleFrame.insetBy(dx:10,dy:10)
        let x = min(max(area.minX-8,visible.minX),visible.maxX-size.width)
        let y = area.minY-size.height-12 >= visible.minY ? area.minY-size.height-12 : min(area.maxY+12,visible.maxY-size.height)
        let card = KeyPanel(NSRect(origin:NSPoint(x:x,y:y),size:size),overlay:false)
        panel = card
        card.contentView = view
        card.makeKeyAndOrderFront(nil)
        if let editor = model.editor { card.makeFirstResponder(editor) }
        card.invalidateShadow()
    }
    private func fit(_ size:CGSize) {
        guard let panel, panel.contentView is NSHostingView<Chat>, let screen = panel.screen, size.width > 0 else { return }
        let bounds = screen.visibleFrame.insetBy(dx:10,dy:10)
        let frame = panel.frame
        let y = max(bounds.minY,min(frame.maxY-size.height,bounds.maxY-size.height))
        let x = max(bounds.minX,min(frame.minX,bounds.maxX-size.width))
        panel.setFrame(CGRect(origin:CGPoint(x:x,y:y),size:size),display:true)
        panel.invalidateShadow()
    }
}
let application = NSApplication.shared
let delegate = PointApp()
application.setActivationPolicy(.accessory)
application.delegate = delegate
application.run()
