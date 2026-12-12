import AppKit

struct PointWindow {
    let frame: CGRect
    let id: CGWindowID
    let pid: pid_t
    let name: String
    let bundle: String

    static func at(_ point:CGPoint) -> PointWindow? {
        let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],kCGNullWindowID) as? [[String:Any]] ?? []
        for row in rows {
            guard row[kCGWindowLayer as String] as? Int == 0,
                  let bounds = row[kCGWindowBounds as String] as? NSDictionary,
                  let frame = CGRect(dictionaryRepresentation:bounds), frame.contains(point),
                  let id = row[kCGWindowNumber as String] as? CGWindowID,
                  let pid = row[kCGWindowOwnerPID as String] as? pid_t else { continue }
            return PointWindow(frame:frame,id:id,pid:pid,name:row[kCGWindowOwnerName as String] as? String ?? "",
                               bundle:NSRunningApplication(processIdentifier:pid)?.bundleIdentifier ?? "")
        }
        return nil
    }
}

enum CanvasKind {
    case sheet, slide, bubble
    var hint: String {
        switch self {
        case .sheet: return "单击识别单元格"
        case .slide: return "单击识别幻灯片文字"
        case .bubble: return "单击识别消息气泡"
        }
    }

    static func allowed(bundle:String, title:String) -> CanvasKind? {
        let id = bundle.lowercased()
        let name = title.lowercased().trimmingCharacters(in:.whitespacesAndNewlines)
        if id == "com.tencent.xinwechat" {
            return ["微信","wechat","weixin"].contains(name) ? .bubble : nil
        }
        let wps = id == "com.kingsoft.wpsoffice.mac"
        if wps || id == "com.microsoft.excel" {
            if name.range(of:#"(\.(xlsx?|xlsm|xlsb|csv|et|ett|ods)|^(工作簿|表格|book|workbook)\s*\d+)(\s*[*-].*)?$"#,options:.regularExpression) != nil { return .sheet }
        }
        if wps || id == "com.microsoft.powerpoint" {
            if name.range(of:#"(\.(pptx?|pptm|ppsx?|dps|dpt|odp)|^(演示文稿|presentation)\s*\d+)(\s*[*-].*)?$"#,options:.regularExpression) != nil { return .slide }
        }
        return nil
    }
}

struct LocalCanvas {
    let kind: CanvasKind
    let frame: CGRect

    // Resolve from the AX window that owns the frontmost Quartz window. Never
    // infer a document canvas from the application name or window size alone.
    static func find(at point:CGPoint, in source:PointWindow) -> LocalCanvas? {
        guard ["com.kingsoft.wpsoffice.mac","com.microsoft.excel","com.microsoft.powerpoint","com.tencent.xinwechat"]
            .contains(source.bundle.lowercased()) else { return nil }
        let app = AXUIElementCreateApplication(source.pid)
        AXUIElementSetMessagingTimeout(app,0.12)
        guard let windows = attribute(app,kAXWindowsAttribute) as? [AXUIElement],
              let window = windows.first(where:{ boundsOf($0) == source.frame }),
              attribute(window,kAXSubroleAttribute) as? String == "AXStandardWindow",
              attribute(window,kAXModalAttribute) as? Bool != true, !protectedField(window),
              let title = attribute(window,kAXTitleAttribute) as? String,
              let kind = CanvasKind.allowed(bundle:source.bundle,title:title) else { return nil }
        var leaf:AXUIElement?
        let status = AXUIElementCopyElementAtPosition(app,Float(point.x),Float(point.y),&leaf)
        if let leaf {
            guard !protectedField(leaf), let role = attribute(leaf,kAXRoleAttribute) as? String,
                  ["AXWindow","AXSplitGroup","AXGroup","AXScrollArea","AXTable","AXCell","AXLayoutArea","AXUnknown"].contains(role)
            else { return nil }
        } else if status != .notImplemented { return nil }
        if kind == .bubble {
            guard source.frame.width >= 540, source.frame.height >= 360,
                  let main = attribute(app,kAXMainWindowAttribute), CFEqual(window,main) else { return nil }
            // Exclude navigation, the title bar, toolbar and composer. Pixel
            // segmentation below must still find a closed bubble at the click.
            let frame = CGRect(x:source.frame.minX+225,y:source.frame.minY+62,width:source.frame.width-233,height:source.frame.height-178)
            return frame.contains(point) ? LocalCanvas(kind:kind,frame:frame) : nil
        }
        let deadline = ProcessInfo.processInfo.systemUptime + 0.25
        let wps = source.bundle.lowercased() == "com.kingsoft.wpsoffice.mac"
        func search(_ item:AXUIElement, depth:Int) -> CGRect? {
            guard depth < 12, ProcessInfo.processInfo.systemUptime < deadline,
                  let frame = boundsOf(item), frame.contains(point), !protectedField(item),
                  let role = attribute(item,kAXRoleAttribute) as? String,
                  ["AXWindow","AXSplitGroup","AXGroup","AXScrollArea","AXTable","AXLayoutArea"].contains(role)
            else { return nil }
            let large = frame.width >= 240 && frame.height >= 140 && frame.minY >= source.frame.minY + 55
            if !wps && large && ((kind == .sheet && role == "AXTable") || (kind == .slide && role == "AXLayoutArea")) {
                return frame
            }
            guard let children = boundedChildren(item,limit:80) else { return nil }
            // WPS exposes a pair of scroll tracks for the document, with a
            // separate layout for the ribbon, formula editor, notes and tabs.
            if wps && large && role == (kind == .sheet ? "AXGroup" : "AXSplitGroup") {
                // With scrollbars hidden the horizontal divider above the
                // speaker notes is the slide pane's sole accessibility child.
                if kind == .slide, children.count == 1, let divider = children.first,
                   attribute(divider,kAXRoleAttribute) as? String == "AXGrowArea",
                   let bar = boundsOf(divider), bar.width >= frame.width*0.95, bar.height <= 10, bar.minY > frame.midY {
                    let slide = CGRect(x:frame.minX,y:frame.minY,width:frame.width,height:bar.minY-frame.minY)
                    return slide.contains(point) ? slide : nil
                }
                let track = kind == .sheet ? "AXSplitGroup" : "AXScrollBar"
                let bars = children.compactMap { child -> CGRect? in
                    guard attribute(child,kAXRoleAttribute) as? String == track else { return nil }
                    return boundsOf(child)
                }
                if let bottom = bars.first(where:{ $0.width > frame.width*0.65 && $0.height < 40 && $0.minY > frame.midY }),
                   let right = bars.first(where:{ $0.height > frame.height*0.65 && $0.width < 32 && $0.minX > frame.midX }) {
                    let inner = CGRect(x:frame.minX,y:frame.minY,width:right.minX-frame.minX,height:bottom.minY-frame.minY)
                    if kind == .sheet && (point.x < inner.minX+32 || point.y < inner.minY+21) { return nil }
                    return inner.contains(point) ? inner : nil
                }
            }
            for child in children {
                if let canvas = search(child,depth:depth+1) { return canvas }
            }
            return nil
        }
        guard let frame = search(window,depth:0) else { return nil }
        return LocalCanvas(kind:kind,frame:frame.intersection(source.frame))
    }
}

enum PointLookup {
    case target(Target), local(CanvasKind), needsScreen, empty
}

func lookup(_ point:CGPoint, source:PointWindow, screen:CGRect, clicked:Bool) -> PointLookup {
    if let direct = hit(point,pid:source.pid,app:source.name,bundle:source.bundle,viewport:source.frame) {
        return .target(direct)
    }
    guard let canvas = LocalCanvas.find(at:point,in:source) else { return .empty }
    guard clicked else { return .local(canvas.kind) }
    guard CGPreflightScreenCaptureAccess() else { return .needsScreen }
    guard let current = PointWindow.at(point), current.id == source.id, current.pid == source.pid,
          current.frame == source.frame, current.bundle == source.bundle else { return .empty }
    // The only automatic pixel read is after a click on a verified canvas.
    // Scope it to a portion of the source window, excluding the picker and
    // every other app. The recognition path has no image/attachment output.
    let radius:CGSize
    switch canvas.kind {
    case .sheet: radius = CGSize(width:260,height:105)
    case .slide: radius = CGSize(width:410,height:125)
    case .bubble: radius = CGSize(width:500,height:245)
    }
    let area = CGRect(origin:point,size:.zero).insetBy(dx:-radius.width,dy:-radius.height)
        .integral.intersection(canvas.frame).intersection(screen)
    guard area.contains(point), area.width >= 12, area.height >= 12,
          let image = CGWindowListCreateImage(area,.optionIncludingWindow,source.id,[.bestResolution,.boundsIgnoreFraming]),
          let result = LocalRecognition.read(image,area:area,point:point,kind:canvas.kind) else { return .empty }
    return .target(Target(frame:result.frame,app:source.name,quote:result.text,secure:false,source:.recognized))
}
