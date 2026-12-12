import SwiftUI
import AppKit

struct Member: Identifiable, Decodable {
    let id: String
    let name: String
}
struct Bubble: Identifiable {
    let id = UUID()
    let mine: Bool
    let text: String
}

final class Conversation: ObservableObject {
    @Published var members = [Member]()
    @Published var bot = ""
    @Published var context = Selection() {
        didSet { if context.quote.isEmpty { clearHighlight?() } }
    }
    var clearHighlight: (() -> Void)?
    @Published var draft = ""
    @Published var messages = [Bubble]()
    @Published var busy = false
    @Published var bound = false
    @Published var uncertain = false
    @Published var status = ""
    @Published var loading = true
    @Published var inspecting = false
    @Published var correcting = false
    var reselect: (() -> Void)?
    var resize: ((CGSize) -> Void)?
    var pending = ""
    weak var editor: Editor?
    var ready: Bool {
        !busy && !uncertain && !correcting && !bot.isEmpty && !draft.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty && draft.utf16.count <= 8192
    }
    func send() {
        guard ready else { return }
        let text = draft.trimmingCharacters(in:.whitespacesAndNewlines)
        var event = ["type":"ask","bot":bot,"id":UUID().uuidString,"question":text]
        if !context.app.isEmpty { event["app"] = context.app }
        if !context.quote.isEmpty { event["quote"] = context.quote }
        if let png = context.png {
            event["capture"] = "region"
            event["image"] = png.base64EncodedString()
        }
        pending = text
        busy = true
        inspecting = false
        status = "正在发送…"
        emit(event)
    }
    func receive(_ event:[String:Any]) {
        let text = event["text"] as? String ?? ""
        switch event["type"] as? String {
        case "dismiss": NSApp.terminate(nil)
        case "offline": loading = false; status = "暂时无法连接团队服务"
        case "choices":
            loading = false
            if let rows = event["members"], let data = try? JSONSerialization.data(withJSONObject:rows),
               let choices = try? JSONDecoder().decode([Member].self, from:data) {
                members = choices; bot = choices.first?.id ?? ""
            }
            status = members.isEmpty ? "请先在 KTeam 配置可用成员" : ""
        case "bound": bound = true
        case "accepted":
            messages.append(Bubble(mine:true,text:pending))
            if draft.trimmingCharacters(in:.whitespacesAndNewlines) == pending { draft = "" }
            context = Selection()
            editor?.undoManager?.removeAllActions()
            status = "正在处理…"
        case "answer","paused":
            busy = false; status = ""
            messages.append(Bubble(mine:false,text:text))
        case "progress": status = text
        case "error","uncertain":
            busy = false; status = text; uncertain = event["type"] as? String == "uncertain"
        default: break
        }
    }
}

final class Editor: NSTextView {
    var submit: (() -> Void)?
    // Reselecting creates a new panel. SwiftUI may attach its editor after
    // makeKeyAndOrderFront, by which time the old editor has lost its window.
    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        guard let window else { return }
        DispatchQueue.main.async { [weak self, weak window] in
            guard let self, let window, self.window === window, window.isKeyWindow,
                  window.firstResponder === window else { return }
            window.makeFirstResponder(self)
        }
    }
    override func keyDown(with event:NSEvent) {
        if (event.keyCode == 36 || event.keyCode == 76) && !hasMarkedText() && !event.modifierFlags.contains(.shift) {
            submit?();return
        }
        if event.keyCode == 53 && !hasMarkedText() { NSApp.terminate(nil);return }
        super.keyDown(with:event)
    }
    override func performKeyEquivalent(with event:NSEvent) -> Bool {
        if event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command {
            switch event.charactersIgnoringModifiers {
            case "a": selectAll(nil)
            case "x": cut(nil)
            case "c": copy(nil)
            case "v": pasteAsPlainText(nil)
            case "z": undoManager?.undo()
            default: return super.performKeyEquivalent(with:event)
            }
            return true
        }
        return super.performKeyEquivalent(with:event)
    }
}

private struct Composer: NSViewRepresentable {
    @ObservedObject var model: Conversation
    final class Coordinator: NSObject, NSTextViewDelegate {
        let model: Conversation
        init(_ model:Conversation) { self.model = model }
        func textDidChange(_ notification:Notification) {
            if let editor = notification.object as? Editor { model.draft = editor.string }
        }
    }
    func makeCoordinator() -> Coordinator { Coordinator(model) }
    func makeNSView(context:Context) -> NSScrollView {
        let scroll = NSScrollView()
        scroll.drawsBackground = false
        let editor = Editor(frame:NSRect(x:0,y:0,width:320,height:32))
        editor.font = .systemFont(ofSize:15)
        editor.isRichText = false
        editor.drawsBackground = false
        editor.isVerticallyResizable = true
        editor.autoresizingMask = [.width]
        editor.textContainer?.widthTracksTextView = true
        editor.textContainerInset = NSSize(width:0,height:4)
        editor.isAutomaticQuoteSubstitutionEnabled = false
        editor.isAutomaticDashSubstitutionEnabled = false
        editor.allowsUndo = true
        editor.delegate = context.coordinator
        editor.submit = { [weak model] in model?.send() }
        editor.setAccessibilityLabel("向 KTeam 提问")
        scroll.documentView = editor
        model.editor = editor
        return scroll
    }
    func updateNSView(_ scroll:NSScrollView,context:Context) {
        guard let editor = scroll.documentView as? Editor, !editor.hasMarkedText(), editor.string != model.draft else { return }
        editor.string = model.draft
        editor.setSelectedRange(NSRange(location:editor.string.utf16.count,length:0))
    }
}

// SwiftUI hosts the entire borderless panel in one view. Only the passive
// parts of its title bar should start a native window drag.
private struct PanelDragArea: NSViewRepresentable {
    final class Surface: NSView {
        override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
        override func resetCursorRects() { addCursorRect(bounds, cursor: .openHand) }
        override func mouseDown(with event: NSEvent) {
            window?.performDrag(with: event)
        }
    }
    func makeNSView(context: Context) -> Surface {
        let view = Surface()
        view.toolTip = "拖动以移动浮窗"
        return view
    }
    func updateNSView(_ view: Surface, context: Context) {}
}

private struct SizeKey: PreferenceKey {
    static var defaultValue = CGSize.zero
    static func reduce(value: inout CGSize, nextValue: () -> CGSize) { value = nextValue() }
}
struct Chat: View {
    @ObservedObject var model: Conversation
    @State private var correction = ""
    @FocusState private var correctingText: Bool
    @Environment(\.colorScheme) private var scheme
    private var accent: Color { scheme == .dark ? Color(red:0.49,green:0.83,blue:0.69) : Color(nsColor:jade) }
    private func icon(_ image:String,_ label:String,_ action:@escaping ()->Void) -> some View {
        Button(action:action) { Image(systemName:image).font(.system(size:13,weight:.medium)).frame(width:26,height:26).contentShape(Rectangle()) }
            .buttonStyle(.plain).foregroundColor(.secondary).help(label).accessibilityLabel(label)
    }
    private var header: some View {
        HStack(spacing:5) {
            HStack(spacing:5) {
                Image(systemName:model.context.quote.isEmpty ? "viewfinder" : "text.quote").font(.system(size:15,weight:.semibold)).foregroundColor(accent)
                if model.context.quote.isEmpty || model.context.app.isEmpty {
                    Text("KTeam 随处问").font(.system(size:13,weight:.semibold)).fixedSize()
                } else {
                    Text(model.context.app).font(.system(size:13,weight:.semibold)).lineLimit(1)
                        .frame(minWidth:82,maxWidth:110,alignment:.leading).layoutPriority(1)
                }
                Divider().frame(height:12).padding(.horizontal,4)
            }.frame(height:26).overlay(PanelDragArea())
            if model.loading { Text("连接中…").foregroundColor(.secondary) }
            else if model.members.isEmpty {
                Button("重试") { model.loading = true; emit(["type":"list"]) }.buttonStyle(.plain).foregroundColor(accent)
            } else if model.bound || model.busy {
                Text(model.members.first(where:{$0.id == model.bot})?.name ?? "成员")
                    .foregroundColor(.secondary).lineLimit(1).frame(height:26).overlay(PanelDragArea())
            } else {
                Menu {
                    ForEach(model.members) { member in
                        Button { model.bot = member.id } label: {
                            if member.id == model.bot { Label(member.name,systemImage:"checkmark") }
                            else { Text(member.name) }
                        }
                    }
                } label: { Text(model.members.first(where:{$0.id == model.bot})?.name ?? "选择成员").lineLimit(1) }
                .menuStyle(.borderlessButton).frame(maxWidth:145,alignment:.leading)
                .help("首次发送会创建独立私聊")
            }
            PanelDragArea().frame(maxWidth:.infinity).frame(height:26)
            icon("arrow.up.right.square","在 KTeam 中打开") { emit(["type":"open"]) }
            icon("xmark","关闭浮窗 (Esc)，已发任务继续执行") { NSApp.terminate(nil) }
        }.font(.system(size:12))
    }

    private func finishCorrection() {
        model.correcting = false
        correction = ""
        DispatchQueue.main.async { model.editor?.window?.makeFirstResponder(model.editor) }
    }

    @ViewBuilder private var reference: some View {
        let context = model.context
        if !context.quote.isEmpty {
            let multiple = context.quote.contains("\n") || context.quote.count > 38
            let height: CGFloat = model.inspecting ? 115 : (multiple ? 36 : 20)
            if context.source == .recognized {
                HStack {
                    Label("本机识别 · 仅发送文字",systemImage:"text.viewfinder").foregroundColor(.secondary)
                    Spacer()
                    if model.correcting {
                        let value = correction.trimmingCharacters(in:.whitespacesAndNewlines)
                        if value.utf16.count > 12000 { Text("文字过长").foregroundColor(.secondary) }
                        Button("取消") { finishCorrection() }.foregroundColor(.secondary)
                        Button("完成") { model.context.quote = value; finishCorrection() }
                            .disabled(value.isEmpty || value.utf16.count > 12000)
                    } else {
                        Button {
                            correction = context.quote
                            model.correcting = true
                            DispatchQueue.main.async { correctingText = true }
                        } label: { Label("校对",systemImage:"pencil") }
                    }
                }.buttonStyle(.plain).font(.system(size:12,weight:.medium)).foregroundColor(accent)
                    .disabled(model.busy || model.uncertain)
            }
            if model.correcting {
                TextEditor(text:$correction).font(.system(size:13)).focused($correctingText)
                    .accessibilityLabel("校对识别文字").frame(height:86)
                    .clipShape(RoundedRectangle(cornerRadius:7))
            } else {
                HStack(spacing:8) {
                    RoundedRectangle(cornerRadius:1).fill(accent).frame(width:2,height:height-4)
                    if model.inspecting {
                        ScrollView {
                            Text(context.quote).textSelection(.enabled).fixedSize(horizontal:false,vertical:true)
                                .frame(maxWidth:.infinity,alignment:.leading)
                        }.frame(height:115)
                        icon("chevron.up","收起引用") { model.inspecting = false }
                    } else {
                        Button { model.inspecting = true } label: {
                            HStack(spacing:7) {
                                Text(context.quote).lineLimit(multiple ? 2 : 1).frame(maxWidth:.infinity,alignment:.leading)
                                Image(systemName:"chevron.down").font(.system(size:10))
                            }.contentShape(Rectangle())
                        }.buttonStyle(.plain).help("查看引用原文")
                    }
                    icon("xmark.circle.fill","移除引用") { model.context = Selection(); model.inspecting = false }
                        .disabled(model.busy)
                }.font(.system(size:12)).foregroundColor(accent).frame(height:height)
            }
        } else if let png = context.png, let image = NSImage(data:png) {
            HStack(spacing:8) {
                Button { model.inspecting.toggle() } label: {
                    HStack(spacing:9) {
                        if model.inspecting {
                            Image(nsImage:image).resizable().scaledToFit().frame(maxWidth:310,maxHeight:182)
                        } else {
                            Image(nsImage:image).resizable().scaledToFit().frame(width:56,height:38)
                                .clipShape(RoundedRectangle(cornerRadius:5))
                            Text("区域截图 · 点击预览")
                        }
                        Spacer(minLength:0)
                    }.contentShape(Rectangle())
                }.buttonStyle(.plain).help("展开或收起选取内容")
                icon("xmark.circle.fill","移除引用") { model.context = Selection(); model.inspecting = false }
            }.font(.system(size:12)).padding(9).background(accent.opacity(0.08),in:RoundedRectangle(cornerRadius:10)).disabled(model.busy)
        } else if context.needsAccessibility {
            VStack(alignment:.leading,spacing:7) {
                Text("开启辅助功能后，就能点击引用文字、按钮和单元格。")
                Button("开启辅助功能",action:requestTextSelection).buttonStyle(.borderedProminent).tint(accent)
            }.font(.system(size:12))
        } else if !context.warning.isEmpty {
            VStack(alignment:.leading,spacing:7) {
                Text(context.warning).fixedSize(horizontal:false,vertical:true)
                if !CGPreflightScreenCaptureAccess() {
                    HStack(spacing:8) {
                        Button("开启屏幕录制") {
                            CGRequestScreenCaptureAccess()
                            NSWorkspace.shared.open(URL(string:"x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")!)
                            NSApp.terminate(nil)
                        }.buttonStyle(.borderedProminent).tint(accent)
                    }
                }
            }.font(.system(size:12)).foregroundColor(.secondary)
        }
    }
    private func answer(_ text: String) -> AttributedString {
        var formatted = (try? AttributedString(markdown:text,options:.init(interpretedSyntax:.inlineOnlyPreservingWhitespace))) ?? AttributedString(text)
        formatted.link = nil
        return formatted
    }
    private var historyHeight: CGFloat {
        let rows = model.messages.reduce(0) { total, item in
            total + max(1,item.text.split(separator:"\n",omittingEmptySubsequences:false).reduce(0) { $0 + max(1,($1.count+25)/26) })
        }
        return min(235,CGFloat(rows*23+model.messages.count*18))
    }
    private var transcript: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment:.leading,spacing:12) {
                    ForEach(model.messages) { entry in
                        if entry.mine {
                            Text(entry.text).textSelection(.enabled).padding(.horizontal,11).padding(.vertical,8)
                                .background(accent.opacity(0.11),in:RoundedRectangle(cornerRadius:12))
                                .frame(maxWidth:.infinity,alignment:.trailing)
                        } else {
                            Text(answer(entry.text)).textSelection(.enabled).lineSpacing(4).frame(maxWidth:.infinity,alignment:.leading)
                        }
                    }
                    Color.clear.frame(height:1).id("end")
                }.padding(.vertical,3)
            }.onAppear { proxy.scrollTo("end") }.onChange(of:model.messages.count) { _ in proxy.scrollTo("end") }
        }.font(.system(size:14)).frame(height:historyHeight)
    }
    var body: some View {
        VStack(alignment:.leading,spacing:10) {
            header
            if !model.messages.isEmpty { transcript }
            reference
            if !model.status.isEmpty {
                HStack(spacing:8) {
                    if model.busy { ProgressView().controlSize(.small) }
                    Text(model.status).lineLimit(4).fixedSize(horizontal:false,vertical:true)
                    Spacer(minLength:0)
                    if model.uncertain || model.status.contains("确认") {
                        Button("打开会话"){ emit(["type":"open"]) }
                    }
                }.font(.system(size:12)).foregroundColor(.secondary)
            }
            HStack(alignment:.center,spacing:6) {
                icon("cursorarrow.click","重新选取，保留问题") { model.reselect?() }.disabled(model.busy || model.uncertain)
                ZStack(alignment:.topLeading) {
                    if model.draft.isEmpty {
                        Text(model.bound ? "继续追问…" : model.context.hasContent ? "想了解这部分的什么？" : "给成员发消息…")
                            .font(.system(size:15)).foregroundColor(.secondary).padding(.leading,5).padding(.top,4).allowsHitTesting(false)
                    }
                    Composer(model:model).frame(height:model.draft.count > 20 || model.draft.contains("\n") ? 70 : 28)
                }
                Button { model.send(); model.editor?.window?.makeFirstResponder(model.editor) } label: {
                    Image(systemName:"arrow.up").font(.system(size:15,weight:.bold)).foregroundColor(.white)
                        .frame(width:30,height:30).background(Color(nsColor:jade).opacity(model.ready ? 1:0.40),in:Circle())
                }.buttonStyle(.plain).disabled(!model.ready).accessibilityLabel("发送").help("回车发送，Shift + 回车换行")
            }
            .padding(7).background(Color.primary.opacity(0.045),in:RoundedRectangle(cornerRadius:14))
            if model.draft.utf16.count > 8192 { Text("问题过长，请缩短至 8192 字以内。").foregroundColor(.secondary) }
        }
        .padding(14).frame(width:428).fixedSize(horizontal:true,vertical:true)
        .background(.regularMaterial,in:RoundedRectangle(cornerRadius:21,style:.continuous))
        .overlay(RoundedRectangle(cornerRadius:21,style:.continuous).strokeBorder(Color.primary.opacity(0.12)))
        .overlay(alignment:.top) {
            Capsule().fill(Color.secondary.opacity(0.38)).frame(width:34,height:4)
                .frame(maxWidth:.infinity).frame(height:14)
                .overlay(PanelDragArea()).padding(.horizontal,14)
        }
        .background(GeometryReader { geo in Color.clear.preference(key:SizeKey.self,value:geo.size) })
        .onPreferenceChange(SizeKey.self) { size in DispatchQueue.main.async { model.resize?(size) } }
    }
}
