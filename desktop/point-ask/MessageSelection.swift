import AppKit

struct PointNode {
    let element: AXUIElement
    let role: String
    let frame: CGRect
    var classes: [String] { attribute(element,"AXDOMClassList") as? [String] ?? [] }
    var subrole: String { attribute(element,kAXSubroleAttribute) as? String ?? "" }
}

func boundedChildren(_ item: AXUIElement, limit: Int) -> [AXUIElement]? {
    var count = 0
    guard AXUIElementGetAttributeValueCount(item,kAXChildrenAttribute as CFString,&count) == .success,
          count <= limit else { return nil }
    if count == 0 { return [] }
    var result: CFArray?
    guard AXUIElementCopyAttributeValues(item,kAXChildrenAttribute as CFString,0,count,&result) == .success,
          let children = result as? [AXUIElement], children.count == count else { return nil }
    return children
}

struct MessageText {
    var parts: [(CGRect,String)] = []

    mutating func append(_ raw: String, at frame: CGRect) {
        // Icon fonts and object replacement characters are not message text.
        let value = String(raw.unicodeScalars.filter { $0.properties.generalCategory != .privateUse && $0.value != 0xFFFC })
        guard !value.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty else { return }
        if let last = parts.last, last.0 == frame && last.1 == value { return }
        parts.append((frame,value))
    }

    var quote: String {
        var result = ""
        var previous: CGRect?
        for (box,text) in parts {
            if let last = previous, !result.hasSuffix("\n"), !text.hasPrefix("\n") {
                if box.minY >= last.maxY - 2 || box.maxY <= last.minY + 2 {
                    result += "\n"
                } else if box.minX - last.maxX >= 3 && result.last?.isWhitespace == false && text.first?.isWhitespace == false {
                    result += " "
                }
            }
            result += text
            previous = box
        }
        return result.trimmingCharacters(in:.whitespacesAndNewlines)
    }
}

// Only explicit message containers can combine multiple labels. A row,
// arbitrary web group or an editor may contain unrelated text.
private func isBubble(_ node:PointNode, bundle:String) -> Bool {
    guard node.role == "AXGroup" else { return false }
    let classes = node.classes
    if bundle == "com.yzj.cloudhub.mac", classes.contains("msg-box"), classes.contains("text-msg") { return true }
    return classes.contains("message-bubble") || classes.contains("chat-bubble")
}

private func messageRoot(_ path: [PointNode], bundle: String) -> PointNode? {
    for (index,child) in path.enumerated() {
        guard ["AXGroup","AXListItem","AXRow"].contains(child.role) else { continue }
        if isBubble(child,bundle:bundle) { return child }
        if index+1 < path.count, path[index+1].subrole == "AXApplicationLog" { return child }
    }
    return nil
}

// An embedded webview can steal a hit from the active chat. Only follow
// the focused composer to its own chat pane, never search other tabs.
func focusedChat(_ app:AXUIElement, point:CGPoint, viewport:CGRect) -> AXUIElement? {
    var current = attribute(app,kAXFocusedUIElementAttribute)
    for _ in 0..<12 {
        guard let value = current, CFGetTypeID(value) == AXUIElementGetTypeID() else { break }
        let node = value as! AXUIElement
        guard !protectedField(node) else { return nil }
        if (attribute(node,"AXDOMClassList") as? [String])?.contains("main-content-area") == true,
           let frame = boundsOf(node), frame.contains(point), viewport.contains(frame) { return node }
        if attribute(node,kAXRoleAttribute) as? String == "AXWebArea" { break }
        current = attribute(node,kAXParentAttribute)
    }
    return nil
}

func messageTarget(_ path: [PointNode], bundle: String, app: String, point: CGPoint,
                   viewport: CGRect, deadline: TimeInterval) -> Target? {
    guard let node = messageRoot(path,bundle:bundle), node.frame.contains(point), viewport.insetBy(dx:-2,dy:-2).contains(node.frame) else { return nil }
    var remaining = 144
    var text = MessageText()
    func collect(_ element:AXUIElement, depth:Int) -> Bool {
        guard remaining > 0, depth < 15, ProcessInfo.processInfo.systemUptime < deadline else { return false }
        remaining -= 1
        let role = attribute(element,kAXRoleAttribute) as? String ?? ""
        guard !protectedField(element) else { return false }
        if attribute(element,"AXHidden") as? Bool == true { return true }
        guard let frame = boundsOf(element), node.frame.insetBy(dx:-3,dy:-3).contains(frame) else { return true }
        switch role {
        case "AXStaticText":
            if let value = labelOf(element,role:role) { text.append(value,at:frame) }
        case "AXImage" where frame.width <= 36 && frame.height <= 36:
            if let label = attribute(element,kAXDescriptionAttribute) as? String, label.count <= 16 {
                text.append(label,at:frame)
            }
        case "AXGroup","AXLink","AXHeading","AXList","AXListItem","AXRow","AXCell","AXTable","AXOutline":
            guard let children = boundedChildren(element,limit:remaining) else { return false }
            if children.isEmpty, role == "AXLink", let value = labelOf(element,role:role) {
                text.append(value,at:frame)
            }
            for child in children where !collect(child,depth:depth+1) { return false }
        case "AXTextArea","AXTextField","AXComboBox","AXWebArea","AXScrollArea": return false
        default: break
        }
        return true
    }
    guard collect(node.element,depth:0) else { return nil }
    let quote = text.quote
    guard !quote.isEmpty, quote.utf16.count <= 12000 else { return nil }
    // Log rows can extend through a column of action buttons outside the
    // bubble. Preserve the content padding while excluding that column.
    var frame = node.frame
    if !isBubble(node,bundle:bundle) {
        let content = text.parts.reduce(CGRect.null) { $0.union($1.0) }
        frame = content.insetBy(dx:-16,dy:-12).intersection(frame)
        guard frame.contains(point) else { return nil }
    }
    return Target(frame:frame,app:app,quote:quote,secure:false,source:.message)
}

// A transparent host view can win the point hit even when its sibling exposes
// a complete web tree. Search only the branch under this point in this window.
func webTarget(in root:AXUIElement, point:CGPoint, app:String, bundle:String,
               viewport:CGRect, deadline:TimeInterval, chatOnly:Bool = false, insideWeb:Bool = false) -> Target? {
    var remaining = 360
    func visit(_ element:AXUIElement, ancestors:[PointNode], web:Bool) -> Target? {
        guard remaining > 0, ancestors.count < 32, ProcessInfo.processInfo.systemUptime < deadline else { return nil }
        remaining -= 1
        guard let frame = boundsOf(element), frame.contains(point),
              let role = attribute(element,kAXRoleAttribute) as? String else { return nil }
        if protectedField(element) { return Target(frame:frame,app:app,quote:"",secure:true) }
        guard attribute(element,"AXHidden") as? Bool != true else { return nil }
        let here = PointNode(element:element,role:role,frame:frame)
        let path = [here] + ancestors
        let inside = web || role == "AXWebArea"
        if inside, ancestors.first?.subrole == "AXApplicationLog" || isBubble(here,bundle:bundle),
           let target = messageTarget(path,bundle:bundle,app:app,point:point,viewport:viewport,deadline:deadline) {
            return target
        }
        if inside && !chatOnly && ["AXStaticText","AXButton","AXLink","AXCell","AXHeading"].contains(role),
           let label = labelOf(element,role:role) {
            return Target(frame:frame,app:app,quote:label,secure:false)
        }
        guard ["AXWindow","AXGroup","AXSplitGroup","AXScrollArea","AXWebArea","AXList","AXListItem",
               "AXRow","AXTable","AXCell","AXLink","AXHeading"].contains(role),
              let children = boundedChildren(element,limit:512) else { return nil }
        for child in children.reversed() {
            if remaining <= 0 || ProcessInfo.processInfo.systemUptime >= deadline { break }
            if let found = visit(child,ancestors:path,web:inside) { return found }
        }
        return nil
    }
    return visit(root,ancestors:[],web:chatOnly || insideWeb)
}
