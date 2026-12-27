import CoreMedia
import AppKit
import Darwin
import ScreenCaptureKit

do {
    // One metadata read per ancestor, no text read. A second hit must
    // obtain its own window binding even at the same screen position.
    let leaf = AXUIElementCreateSystemWide(), editor = AXUIElementCreateApplication(getpid())
    var reads = 0
    for role in [kAXStaticTextRole,kAXGroupRole] {
        let result = AssistCapture.entryAncestor(leaf,role:kAXTextAreaRole,conversation:true) { node,keys in
            reads += 1
            precondition(Set(keys) == Set([kAXRoleAttribute,kAXParentAttribute,kAXSubroleAttribute,
                                           kAXWindowAttribute,kAXPositionAttribute,kAXSizeAttribute]))
            if CFEqual(node,leaf) { return [kAXRoleAttribute:role,kAXParentAttribute:editor] }
            return [kAXRoleAttribute:kAXTextAreaRole,kAXWindowAttribute:reads]
        }
        precondition(result != nil && CFEqual(result!.0,editor))
        precondition(result!.1[kAXWindowAttribute] as? Int == reads)
    }
    precondition(reads == 4)
    precondition(AssistCapture.entryAncestor(leaf,role:kAXTextAreaRole,conversation:true) { _,_ in nil } == nil)
    precondition(AssistCapture.entryAncestor(leaf,role:kAXTextAreaRole,conversation:true) { _,_ in
        [kAXRoleAttribute:kAXButtonRole,kAXParentAttribute:editor]
    } == nil)
    precondition(AssistCapture.entryAncestor(leaf,role:kAXTextAreaRole,conversation:false) { _,keys in
        precondition(keys == [kAXRoleAttribute,kAXParentAttribute])
        reads += 1
        return [kAXRoleAttribute:kAXGroupRole,kAXParentAttribute:leaf]
    } == nil)
    precondition(reads == 11)
}

do {
    let frame = CGRect(x:-75,y:121.5,width:60,height:20)
    var point = frame.origin, size = frame.size
    let data:[String:Any] = [kAXRoleAttribute:kAXStaticTextRole,
        kAXPositionAttribute:AXValueCreate(.cgPoint,&point)!,kAXSizeAttribute:AXValueCreate(.cgSize,&size)!]
    let digest = "7bcb60020d757ee04d230f4c50eb23734444559df5330cc780d733ed6852097c"
    var reads = 0
    func matches(_ data:[String:Any],_ text:String?="示例标题",_ box:CGRect?=nil,
                 owner:pid_t=42,sameWindow:Bool=true) -> Bool {
        AssistCapture.matchesConversationTitle(data,pid:42,owner:owner,sameWindow:sameWindow,
                                                frame:box ?? frame,digest:digest) {
            reads += 1
            return text
        } == true
    }
    precondition(matches(data))
    precondition(!matches(data,"示例标题群") && !matches(data," 示例标题") && !matches(data,nil))
    let prior = reads
    precondition(!matches(data,owner:43) && !matches(data,sameWindow:false))
    precondition(!matches(data,"示例标题",frame.offsetBy(dx:0.25,dy:0)))
    precondition(!matches(data,"示例标题",frame.insetBy(dx:2,dy:0)))
    let wrong:[String:Any] = [kAXRoleAttribute:kAXButtonRole,kAXSubroleAttribute:kAXSecureTextFieldSubrole,
        kAXURLAttribute:"https://invalid.test",kAXEnabledAttribute:false,"AXHidden":true,"AXVisible":false]
    for (key,value) in wrong {
        var altered = data
        altered[key] = value
        precondition(!matches(altered))
    }
    precondition(prior == reads)
    func stable(_ values:[Bool?],count:Int,cost:TimeInterval=0) -> Bool {
        var clock:TimeInterval = 0, index = 0
        let verified = AssistCapture.stableConversationHit(until:0.21,now:{ clock },wait:{ interval in
            precondition(interval == (index == 1 && values.first == true ? 0.012 : 0.025))
            clock += interval
        }) {
            defer { index += 1 }
            clock += cost
            return index < values.count ? values[index] : false
        }
        precondition(index == count)
        return verified
    }
    precondition(stable([true,true],count:2))
    precondition(stable([false,true,true],count:3))
    precondition(stable([true,false,true,true],count:4))
    precondition(!stable([false,true,false,true,false,true,false,true],count:8))
    precondition(!stable([true,nil,true,true],count:2))
    precondition(!stable([nil,true,true],count:1))
    precondition(!stable([true,true],count:2,cost:0.1))
    precondition(!stable([false,true,true],count:1,cost:0.195))
    let request = ["conversationTitle","42","12","-75","121.5","60","20",digest]
    for (i,invalid) in [(1,"0"),(2,"0"),(3,"nan"),(4,"-inf"),(5,"-1"),(6,"0"),(7,"示例标题"),
                        (7,digest.uppercased()),(7,String(digest.dropLast()))] {
        var args = request
        args[i] = invalid
        precondition(AssistCapture.run(args)["failed"] as? Bool == true)
    }
    precondition(AssistCapture.run(request+["extra"])["failed"] as? Bool == true)
}
do {
    typealias Proofs = AssistCapture.ConversationProofs
    let binding:[String:Any] = ["pid":42,"window":12,"stamp":"1.2-example","app":"Example","bundle":"org.example.test",
        "x":-52.5,"y":0,"width":900,"height":600,"title":"示例: \"a,b\" \\ 标题"]
    let title = ["conversationTitle","42","12","60","30","80","20",String(repeating:"a",count:64)]
    let entry = ["conversationEntry","42","12","AXTextArea","60","460","720","90"]
    let search = ["searchEntry","42","12","AXTextField","30","23","100","22"]
    func json(_ record:[String:Any]) -> Data {
        try! JSONSerialization.data(withJSONObject:record)
    }
    func source(_ seq:Any,_ fields:[String:Any] = binding) -> Data {
        json(["seq":seq,"args":["controlSource"],"binding":fields])
    }
    func request(_ seq:Int,_ args:[String]) -> Data { json(["seq":seq,"args":args]) }
    var session = Proofs(pid:42,id:12)
    func reject(_ line:Data) {
        var copy = session
        precondition(copy.reply(line) { _,_ in fatalError("unexpected proof read") } == nil)
    }
    reject(request(1,title))
    reject(source(true))
    reject(source("1"))
    reject(source(2))
    reject(Data(repeating:32,count:Proofs.limit+1))
    reject(Data())
    reject(Data(#"{"seq":1,"args":["controlSource"]}"#.utf8))
    for (key,value) in [("pid",43),("window",13),("document",NSNull()),("x",false),("pid",true),("title",42),
                        ("stamp",NSNull()),("unknown","extra")] as [(String,Any)] {
        var bad = binding
        bad[key] = value
        reject(source(1,bad))
    }
    for key in binding.keys {
        var bad = binding
        bad.removeValue(forKey:key)
        reject(source(1,bad))
    }
    var reads = 0
    func accept(_ line:Data,_ seq:Int,_ value:[String:Any],_ expected:[String]) {
        let result = session.reply(line) { args,original in
            reads += 1
            precondition(expected == args)
            if args == ["controlSource"] { precondition(original?.isEqual(to:binding) == true) }
            else { precondition(original == nil) }
            return value
        }!
        let row = try! JSONSerialization.jsonObject(with:result.data) as! NSDictionary
        precondition(!result.failed && row.count == 2 && row["seq"] as? Int == seq && reads == seq)
        precondition((row["value"] as? NSDictionary)?.isEqual(to:value) == true)
    }
    accept(source(1),1,["source":"verified"],["controlSource"])
    reject(source(1))
    reject(source(3))
    var other = binding
    other["title"] = "rewritten"
    reject(source(2,other))
    for args in [title+["extra"],["ocr-stream"],["takeover"],["conversation-proofs","42","12"],
                 ["fieldEntry"]+entry.dropFirst(),["fieldFocus"]+entry.dropFirst(),["controlSource","extra"]] {
        reject(request(2,args))
    }
    for (i,v) in [(1,"43"),(2,"13"),(1,"042"),(3,"AXTextField")] {
        var wrong = entry
        wrong[i] = v
        reject(request(2,wrong))
    }
    let tail = String(decoding:request(2,title).dropFirst(),as:UTF8.self)
    reject(Data(("{\"seq\":2,"+tail).utf8))
    reject(Data(("{\"other\":true,"+tail).utf8))
    reject(Data((String(decoding:request(2,title).dropLast(),as:UTF8.self)+",}").utf8))
    var stale = session
    precondition(stale.reply(request(2,title)) { _,_ in ["windows":[other]] } == nil)
    var live = binding
    live["frontmost"] = true
    live["conversationTitle"] = true
    accept(request(2,title),2,["windows":[live]],title)
    accept(request(3,entry),3,["windows":[]],entry)
    accept(request(4,search),4,["permission":false],search)
    accept(source(5),5,["source":"secureInput"],["controlSource"])
    reject(request(6,title))
    accept(source(6),6,["source":"verified"],["controlSource"])
    precondition(session.reply(request(7,entry)) { _,_ in ["failed":true] }?.failed == true)
    var withDocument = binding
    withDocument["document"] = "proof"
    var fileSession = Proofs(pid:42,id:12)
    precondition(fileSession.reply(source(1,withDocument)) { _,_ in ["source":"verified"] } != nil)
    precondition(fileSession.reply(request(2,title)) { _,_ in ["windows":[live]] } == nil)
}
do {
    func range(_ location:Int,_ length:Int) -> AXValue {
        var value = CFRange(location:location,length:length)
        return AXValueCreate(.cfRange,&value)!
    }
    let blank = "47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU="
    var search:[String:Any] = [kAXValueAttribute:"",kAXNumberOfCharactersAttribute:0,
        kAXChildrenAttribute:[],"AXPlaceholderValue":"示例"]
    // The native field fails the entire AX batch if a caret is requested
    // before focus. An echo still needs a single complete caret proof.
    func probe(_ count:Int,second:[String:Any]? = nil) -> String? {
        var requests = 0
        let digest = AssistCapture.searchEntryDigest { keys in
            requests += 1
            precondition(keys.contains(kAXValueAttribute) && keys.contains(kAXNumberOfCharactersAttribute) &&
                         keys.contains(kAXChildrenAttribute))
            let caret = keys.contains(kAXSelectedTextRangeAttribute)
            precondition(caret == (requests == 2))
            if caret && search[kAXSelectedTextRangeAttribute] == nil { return nil }
            return ((caret ? second : nil) ?? search).filter { keys.contains($0.key) }
        }
        precondition(requests == count)
        return digest
    }
    precondition(probe(1) == blank)
    search[kAXValueAttribute] = "示例"
    precondition(probe(2) == nil)
    search[kAXSelectedTextRangeAttribute] = range(1,0)
    precondition(probe(2) == nil)
    search[kAXSelectedTextRangeAttribute] = range(0,0)
    precondition(probe(2) == blank)
    var changed = search
    changed[kAXValueAttribute] = ""
    precondition(probe(2,second:changed) == nil)
    changed = search
    changed[kAXNumberOfCharactersAttribute] = 2
    precondition(probe(2,second:changed) == nil)
    search[kAXChildrenAttribute] = [1]
    precondition(probe(1) == nil)
    search[kAXChildrenAttribute] = []
    search[kAXNumberOfCharactersAttribute] = 2
    let actualQuery = probe(1)
    precondition(actualQuery != nil && actualQuery != blank)
    for count in [-1,0,1,501] {
        search[kAXNumberOfCharactersAttribute] = count
        search[kAXValueAttribute] = "样本"
        precondition(AssistCapture.searchDigest(search) == nil)
    }
    search[kAXNumberOfCharactersAttribute] = nil
    precondition(AssistCapture.searchDigest(search) == nil)
    let editor:[String:Any] = [kAXRoleAttribute:kAXTextAreaRole,kAXValueAttribute:"\n",
        kAXNumberOfCharactersAttribute:1,kAXChildrenAttribute:[1],"AXDOMClassList":["example"],
        kAXSelectedTextRangeAttribute:range(0,0),kAXVisibleCharacterRangeAttribute:range(0,1)]
    let paragraph:[String:Any] = [kAXRoleAttribute:kAXGroupRole,kAXValueAttribute:"",
        kAXNumberOfCharactersAttribute:0,kAXChildrenAttribute:[]]
    precondition(AssistCapture.blankParagraph(editor,paragraph))
    for key in editor.keys {
        var missing = editor
        missing.removeValue(forKey:key)
        precondition(!AssistCapture.blankParagraph(missing,paragraph))
    }
    let edits:[(String,Any)] = [(kAXRoleAttribute,kAXTextFieldRole),(kAXValueAttribute," "),
        (kAXValueAttribute,"\n\n"),(kAXNumberOfCharactersAttribute,2),(kAXChildrenAttribute,[1,2]),
        (kAXSelectedTextRangeAttribute,range(1,0)),(kAXSelectedTextRangeAttribute,range(0,1)),
        (kAXVisibleCharacterRangeAttribute,range(1,0))]
    for (key,value) in edits {
        var draft = editor
        draft[key] = value
        precondition(!AssistCapture.blankParagraph(draft,paragraph))
    }
    let contents:[(String,Any)] = [(kAXRoleAttribute,kAXImageRole),(kAXChildrenAttribute,[1]),
        (kAXValueAttribute," "),(kAXNumberOfCharactersAttribute,1)]
    for (key,value) in contents {
        var draft = paragraph
        draft[key] = value
        precondition(!AssistCapture.blankParagraph(editor,draft))
    }
}

// HID sampling may precede Electron delivery or run after the row collapsed.
do {
    let none = AssistClickGuard.Counts(down:6,up:6,drag:1)
    let held = AssistClickGuard.Counts(down:7,up:6,drag:1)
    let released = AssistClickGuard.Counts(down:7,up:7,drag:2)
    let repeated = AssistClickGuard.Counts(down:8,up:7,drag:2)
    var guardState = AssistClickGuard(none)
    precondition(!guardState.accept(.sample,held,now:0))
    precondition(!guardState.accept(.down,held,now:0))
    precondition(!guardState.accept(.approval,held,now:0))
    precondition(!guardState.accept(.sample,.init(down:6,up:6,drag:2),now:0))
    precondition(guardState.accept(.approval,none,now:1))
    precondition(!guardState.accept(.up,released,now:1))
    precondition(!guardState.accept(.check,held,now:1))
    precondition(guardState.accept(.sample,held,now:1))
    var outside = guardState
    precondition(!outside.accept(.sample,held,now:1.2))
    precondition(!outside.accept(.down,held,now:1.2))
    precondition(guardState.accept(.down,held,now:1.01))
    precondition(!guardState.accept(.down,held,now:1.01))
    precondition(!guardState.accept(.check,released,now:1.02))
    precondition(!guardState.accept(.up,held,now:1.03))
    precondition(!guardState.accept(.sample,repeated,now:1.04))
    precondition(guardState.accept(.sample,released,now:1.05))
    precondition(guardState.accept(.up,released,now:1.06))
    precondition(!guardState.accept(.up,released,now:1.07))
    precondition(guardState.accept(.check,released,now:1.08))
    precondition(!guardState.accept(.sample,repeated,now:1.09))
    precondition(guardState.accept(.approval,released,now:2))
    precondition(guardState.accept(.down,released,now:2.01))
    precondition(!guardState.accept(.up,repeated,now:2.02))
    precondition(guardState.accept(.up,released,now:2.03))
    precondition(guardState.accept(.check,released,now:2.04))
    var fast = AssistClickGuard(none)
    precondition(fast.accept(.approval,none,now:0))
    precondition(fast.accept(.down,released,now:0.1))
    precondition(fast.accept(.up,released,now:0.1))
    precondition(fast.accept(.check,released,now:0.1))
}

// Resolve z-order before filtering by size, sensitivity, visibility or app.
do {
    func window(_ owner:pid_t,_ id:CGWindowID,_ layer:Int = 0) -> [String:Any] {
        [kCGWindowOwnerPID as String:owner,kCGWindowNumber as String:id,kCGWindowLayer as String:layer]
    }
    let strip = window(8,1,3), front = window(12,2), other = window(12,3)
    precondition(AssistCapture.frontWindow([strip,front,other],pid:12) == 2)
    precondition(AssistCapture.frontWindow([window(9,7),front],pid:12) == nil)
    precondition(AssistCapture.frontWindow([window(12,0),other],pid:12) == nil)
    precondition(AssistCapture.frontWindow([strip],pid:12) == nil)
    var overlay = window(24,5)
    overlay[kCGWindowName as String] = ""
    let display = CGRect(x:0,y:0,width:1024,height:768)
    overlay[kCGWindowBounds as String] = display.dictionaryRepresentation
    precondition(AssistCapture.frontWindow([overlay,front],pid:12,isCursor:{ _,_ in false }) == nil)
    precondition(AssistCapture.frontWindow([overlay,front],pid:12,isCursor:{ $0 == 24 && $1 == display }) == 2)
    overlay[kCGWindowName as String] = "窗格"
    precondition(AssistCapture.frontWindow([overlay,front],pid:12,isCursor:{ _,_ in true }) == nil)

    // The sharing indicator is a separate layer-zero window. Only a verified
    // indicator may yield to its immediate owner window, including on a second display.
    func placed(_ owner:pid_t,_ id:CGWindowID,_ rect:CGRect) -> [String:Any] {
        var row = window(owner,id)
        row[kCGWindowBounds as String] = rect.dictionaryRepresentation
        row[kCGWindowName as String] = ""
        row[kCGWindowAlpha as String] = 1.0
        row[kCGWindowSharingState as String] = 1
        return row
    }
    let area = CGRect(x:-1120,y:60,width:960,height:700)
    let badge = CGRect(x:area.minX+16,y:area.minY+16,width:66,height:20)
    let actual = placed(12,21,area), indicator = placed(12,22,badge)
    let duplicate = placed(12,23,badge), external = placed(13,24,badge)
    let otherWindow = placed(12,25,area.offsetBy(dx:90,dy:60))
    func resolve(_ rows:[[String:Any]],_ proof:(pid_t,CGRect,CGRect)->Bool) -> CGWindowID? {
        AssistCapture.frontWindow(rows,pid:12,isCursor:{ _,_ in false },isIndicator:proof)
    }
    precondition(resolve([strip,indicator,actual,otherWindow],{ $0 == 12 && $1 == badge && $2 == area }) == 21)
    precondition(resolve([indicator,actual],{ _,_,_ in false }) != 21)
    precondition(resolve([otherWindow,actual],{ _,_,_ in true }) == 25)
    precondition(resolve([indicator,otherWindow,actual],{ _,_,_ in true }) != 21)
    precondition(resolve([indicator,duplicate,actual],{ _,_,_ in true }) != 21)
    precondition(resolve([external,actual],{ _,_,_ in true }) != 21)
    precondition(resolve([indicator,external,actual],{ _,_,_ in true }) != 21)
    precondition(resolve([indicator,placed(13,26,area)],{ _,_,_ in true }) != 26)
    func disappearing(_ fresh:[[String:Any]]) -> CGWindowID? {
        AssistCapture.frontWindow([indicator,actual],pid:12,isCursor:{ _,_ in false },
            isIndicator:{ _,_,_ in false },resample:{ fresh })
    }
    precondition(disappearing([strip,actual,otherWindow]) == 21)
    precondition(disappearing([placed(13,21,area)]) == nil)
    precondition(AssistCapture.frontWindow([indicator,actual],pid:12,isCursor:{ _,_ in false },
        isIndicator:{ _,_,_ in false },resample:{ nil }) == nil)
    precondition(AssistCapture.frontWindow([otherWindow,actual],pid:12,isCursor:{ _,_ in false },
        isIndicator:{ _,_,_ in false },resample:{ fatalError() }) == 25)
    for blocked in [[indicator,actual],[duplicate,actual],[actual,indicator],[otherWindow,actual],
                    [external,actual],[placed(12,21,area.offsetBy(dx:1,dy:0))],[front],[]] {
        precondition(disappearing(blocked) == nil)
    }
    // A disappearing overlay may outlive its AX node for a few ticks.
    // Never wait across an intervening window, movement or takeover.
    func delayRemoval(_ samples:[[[String:Any]]],allow:Bool = true,guarded:(() -> Bool)? = nil) -> (CGWindowID?,Int) {
        var count = 0
        let id = AssistCapture.frontWindow([indicator,actual],pid:12,isCursor:{ _,_ in false },
            isIndicator:{ _,_,_ in false },resample:{
                guard count < samples.count else { return nil }
                defer { count += 1 }
                return samples[count]
            },waitForRemoval:{ allow },activationGuard:guarded)
        return (id,count)
    }
    let pending = [indicator,actual]
    precondition(delayRemoval([pending,pending,[actual]]) == (21,3))
    precondition(delayRemoval([pending,[actual]],allow:false) == (nil,1))
    precondition(delayRemoval(Array(repeating:pending,count:10)) == (nil,9))
    let delayed = Array(repeating:pending,count:10)
    precondition(delayRemoval(delayed+[[actual]],guarded:{ true }) == (21,11))
    precondition(delayRemoval(delayed+delayed,guarded:{ true }) == (nil,17))
    precondition(delayRemoval(delayed+[[otherWindow,actual],[actual]],guarded:{ true }) == (nil,11))
    var remaining = 9
    precondition(delayRemoval(delayed+[[actual]],guarded:{ remaining -= 1; return remaining >= 0 }) == (nil,9))
    for blocked in [[indicator,external,actual],[actual,indicator],[indicator,otherWindow,actual],
                    [duplicate,actual],[placed(12,22,badge.offsetBy(dx:1,dy:0)),actual],
                    [indicator,placed(12,21,area.offsetBy(dx:1,dy:0))],[indicator,placed(13,21,area)]] {
        precondition(delayRemoval([blocked,[actual]]) == (nil,1))
    }
    // A short AX failure can recover. Losing focus during the read,
    // changed metadata or a mismatched binding never permits activation.
    let verified:[String:Any] = ["pid":pid_t(12),"window":CGWindowID(21),"title":"A","stamp":"old","width":CGFloat(960)]
    let originBinding = try! JSONSerialization.jsonObject(with:JSONSerialization.data(withJSONObject:verified)) as! NSDictionary
    func source(_ row:[String:Any],_ held:Bool = true) -> String {
        var reading = false
        return AssistCapture.switchProof(originBinding,front:{ !reading || held },read:{ reading = true; return .success(row) })
    }
    precondition(source(verified) == "verified")
    precondition(source(verified,false) == "foreground")
    for (field,value,reason) in [("stamp","new","owner"),("title","B","title"),("document","file","document")] {
        var changed = verified
        changed[field] = value
        precondition(source(changed) == reason)
    }
    var resized = verified
    resized["width"] = 961.0
    precondition(source(resized) == "geometry")
    precondition(AssistCapture.switchProof(originBinding,front:{ false },read:{ fatalError() }) == "foreground")
    let limit = CGRect(x:badge.minX,y:badge.minY,width:160,height:44)
    precondition(resolve([placed(12,27,limit),actual],{ _,_,_ in true }) == 21)
    for shape in [
        CGRect(x:badge.minX,y:badge.minY,width:161,height:20),
        CGRect(x:badge.minX,y:badge.minY,width:66,height:45),
        CGRect(x:badge.minX,y:badge.minY,width:0,height:20),
        CGRect(x:badge.minX,y:badge.minY,width:66,height:0),
        badge.offsetBy(dx:-17,dy:0),badge.offsetBy(dx:0,dy:-17),
        badge.offsetBy(dx:17,dy:0),badge.offsetBy(dx:0,dy:17)
    ] {
        precondition(resolve([placed(12,28,shape),actual],{ _,_,_ in true }) != 21)
    }
}

#if KTEAM_HOST_DISCLOSURE
// Pure envelope/target checks. No valid request is submitted to the OS.
do {
    let row:[String:Any] = ["pid":7,"window":19,"bundle":"example.fixture","stamp":"fixture",
                            "app":"示例","title":"示例：视图","x":-120,"y":10,"width":800,"height":640]
    let button:[String:Any] = ["label":"显示侧边栏","inverse":"隐藏侧边栏","x":-99.5,"y":16,"w":25,"h":23]
    func payload(_ change:[String:Any] = [:],_ patch:[String:Any] = [:]) -> Data {
        var request = row.merging(change) { _,next in next }
        request["target"] = button.merging(patch) { _,next in next }
        return try! JSONSerialization.data(withJSONObject:request)
    }
    let valid = HostDisclosure.decode(payload())!
    precondition(valid.matches(row))
    // A slow lookup or restarted inspection spends the original budget.
    // The write scan cannot borrow that extra time or revive an expired guard.
    let deadline = HostDisclosure.Guard.operationDeadline(start:0,submit:true)
    let preflightDeadline = HostDisclosure.Guard.operationDeadline(start:0,submit:false)
    precondition(deadline == 0.175 && preflightDeadline == 0.235)
    for start in [0.0,0.035,0.130,0.175,0.190,0.235,0.250] {
        precondition(HostDisclosure.Guard.scanDeadline(start:start,deadline:preflightDeadline,submit:false) == preflightDeadline)
        let press = HostDisclosure.Guard.scanDeadline(start:start,deadline:deadline,submit:true)
        precondition(press == (start < 0.060 ? start + 0.115 : deadline))
    }
    // An incomplete, non-conflicting app record can be read again. A
    // replacement owner or document must not survive the second lookup.
    var partial = row
    partial.removeValue(forKey:"bundle")
    partial.removeValue(forKey:"app")
    let incomplete = AssistCapture.incompleteApp(original:valid.expectedOwner,observed:partial,
                                                 bundle:nil,name:nil,missing:true)
    precondition(incomplete == .appMissing)
    for replaced in [false,true] {
        var reads = 0
        let result = AssistCapture.readTarget(original:valid.expectedOwner) {
            reads += 1
            if reads == 1 { return .failure(incomplete) }
            var current = row
            if replaced { current["stamp"] = "replacement" }
            return .success(current)
        }
        precondition(reads == 2)
        switch result {
        case .failure(let error): precondition(replaced && error == .owner)
        case .success(let current): precondition(!replaced && valid.matches(current))
        }
    }
    let file = HostDisclosure.decode(payload(["document":"file"]))!
    precondition(AssistCapture.incompleteApp(original:file.expectedOwner,observed:partial,
                                             bundle:nil,name:nil,missing:true) == .app)
    func preflight(_ first:AXError?,active:Bool = true,second:Bool = true,reads:Int) -> Bool {
        var attempts = 0
        let result = AssistCapture.preflight(active:{ active }) { failed in
            attempts += 1
            if attempts > 1 {
                if !second { failed(.cannotComplete) }
                return second
            }
            if let first { failed(first) }
            return first == .success
        }
        precondition(attempts == reads)
        return result
    }
    precondition(preflight(.success,reads:1))
    precondition(preflight(.cannotComplete,reads:2))
    precondition(!preflight(.cannotComplete,second:false,reads:2))
    precondition(!preflight(.cannotComplete,active:false,reads:1))
    precondition(!preflight(nil,reads:1))
    for reason in [AXError.invalidUIElement,.apiDisabled,.illegalArgument,.failure,.attributeUnsupported] {
        precondition(!preflight(reason,reads:1))
    }
    // An interrupted indicator proof can only invalidate the first read.
    // Neither an unproved element nor a second window permits a restart.
    let detached = HostDisclosure.indicatorFailure(.invalidUIElement,proved:true,soleOwner:{ true })
    precondition(preflight(detached,reads:2))
    precondition(!preflight(detached,active:false,reads:1))
    precondition(!preflight(detached,second:false,reads:2))
    precondition(!preflight(HostDisclosure.indicatorFailure(.invalidUIElement,proved:true,soleOwner:{ false }),reads:1))
    func unexpected() -> Bool { preconditionFailure("unrelated failure prompted a new window read") }
    precondition(!preflight(HostDisclosure.indicatorFailure(.invalidUIElement,proved:false,soleOwner:unexpected),reads:1))
    precondition(!preflight(HostDisclosure.indicatorFailure(.apiDisabled,proved:true,soleOwner:unexpected),reads:1))
    precondition(preflight(HostDisclosure.indicatorFailure(.cannotComplete,proved:false,soleOwner:unexpected),reads:2))
    let frame = CGRect(x:-99.5,y:16,width:25,height:23)
    precondition(valid.matchesButton(["显示侧边栏",""],frame:frame))
    precondition(!valid.matchesButton(["隐藏侧边栏"],frame:frame))
    precondition(!valid.matchesButton(["显示侧边栏","发送"],frame:frame))
    precondition(!valid.matchesButton(["显示侧边栏"],frame:frame.offsetBy(dx:0.5,dy:0)))
    precondition(!valid.matchesButton(["显示侧边栏"],frame:frame.insetBy(dx:1,dy:1)))
    for (label,inverse) in [("显示侧边栏","隐藏侧边栏"),("显示边栏","隐藏边栏")] {
        for change in [["label":label,"inverse":inverse],["label":inverse,"inverse":label]] {
            precondition(HostDisclosure.decode(payload([:],change)) != nil)
        }
    }
    let mismatches:[[String:Any]] = [["pid":9],["window":17],["stamp":"changed"],["bundle":"another"],
        ["app":"另一应用"],["title":"另一窗口"],["document":"另一文档"],["x":80],["height":641],["extra":true]]
    for patch in mismatches { precondition(!valid.matches(row.merging(patch) { _,next in next })) }
    let invalid:[[String:Any]] = [["pid":false],["pid":0],["pid":1.25],["window":0],["stamp":""],
        ["document":NSNull()],["action":"press"],["token":"other"],["width":1000,"extra":true]]
    for change in invalid { precondition(HostDisclosure.decode(payload(change)) == nil) }
    let denied:[[String:Any]] = [["label":"发送"],["inverse":"显示侧边栏"],["label":"显示 侧边栏"],
        ["label":"显示工具栏","inverse":"隐藏工具栏"],["label":"展开侧边栏","inverse":"收起侧边栏"],
        ["x":-121],["y":-3],["w":1],["h":true],["element_token":"reused"],["role":"AXButton"]]
    for patch in denied { precondition(HostDisclosure.decode(payload([:],patch)) == nil) }
    let duplicate = Data("{\"pid\":7,".utf8) + payload().dropFirst()
    precondition(HostDisclosure.decode(duplicate) == nil)
    let badge = CGRect(x:6,y:6,width:66,height:20)
    let area = CGRect(x:0,y:0,width:840,height:600)
    func clear(_ target:CGRect,_ title:String = "WindowSharingSessionButton",_ shift:CGFloat = 0) -> Bool {
        AssistCapture.clearIndicator(badge,button:badge.insetBy(dx:-1,dy:-1).offsetBy(dx:shift,dy:0),
                                      title:title,area:area,target:target)
    }
    let separate = CGRect(x:88,y:7,width:32,height:32)
    func document(_ windows:[String]) -> String? {
        AssistCapture.documentWindow(windows,standard:{ $0 == "document" },indicator:{ $0 == "indicator" })
    }
    precondition(document(["document"]) == "document")
    precondition(document(["indicator","document"]) == "document")
    precondition(document(["document","indicator"]) == "document")
    for list in [[],["indicator"],["document","dialog"],["document","document"],["document","indicator","dialog"]] {
        precondition(document(list) == nil)
    }
    precondition(clear(separate))
    precondition(!clear(separate,"显示侧边栏"))
    precondition(!clear(separate,"WindowSharingSessionButton",30))
    precondition(!clear(badge))
    precondition(!clear(separate.offsetBy(dx:-16,dy:0)))
    precondition(KTeamCheckDisclosure(nil) == 0)
    precondition("{}".withCString(KTeamCheckDisclosure) == 0)
    precondition(KTeamPressDisclosure(nil) == 0)
    precondition("{}".withCString(KTeamPressDisclosure) == 0)
    precondition(String(repeating:"a",count:16384).withCString(KTeamPressDisclosure) == 0)
}
#endif

if CommandLine.arguments.dropFirst() == ["--assist-video-jpeg"] {
    WindowVideoDecoder.run()
}
if CommandLine.arguments.dropFirst() == ["--video-encode"] {
    // Entirely synthetic image. No screen, application or permission access.
    let width = 641, height = 359
    guard let encoder = WindowH264(width:width,height:height) else { exit(77) }
    precondition(encoder.width == 642 && encoder.height == 360)
    var pixels = Data(repeating:255,count:width*height*4)
    defer { pixels.resetBytes(in:pixels.indices) }
    for y in 0..<height {
        for x in 0..<width {
            let i = 4*(y*width+x)
            pixels[i] = x < width/2 ? 0 : 255
            pixels[i+1] = 0
            pixels[i+2] = x < width/2 ? 255 : 0
        }
    }
    for _ in 0..<2 {
        var data = try encoder.encode(pixels)
        defer { data.resetBytes(in:data.indices) }
        var length = UInt32(data.count).bigEndian
        try withUnsafeBytes(of:&length) { try FileHandle.standardOutput.write(contentsOf:Data($0)) }
        try FileHandle.standardOutput.write(contentsOf:data)
    }
    exit(0)
}

if CommandLine.arguments.dropFirst().first == "--assist-stream" {
    AssistStream.run(Array(CommandLine.arguments.dropFirst(2)))
}
if CommandLine.arguments.dropFirst().first == "--assist" {
    let result = AssistCapture.run(Array(CommandLine.arguments.dropFirst(2)))
    print(String(data:try JSONSerialization.data(withJSONObject:result),encoding:.utf8)!)
    exit(0)
}

// Synthetic parent transport only. Exercise the write half-close used by
// child_process as well as a plain pipe, without asking the OS for a frame.
func checkStreamPeer(socket:Bool,pending:Bool) throws {
    var pair:[Int32] = [-1,-1]
    precondition((socket ? socketpair(AF_UNIX,SOCK_STREAM,0,&pair) : pipe(&pair)) == 0)
    defer {
        close(pair[0])
        if pair[1] >= 0 { close(pair[1]) }
    }
    let peer = AssistStream.Peer(input:pair[0])
    try peer.check()
    var command:UInt8 = 41
    precondition(write(pair[1],&command,1) == 1)
    try peer.check()
    if !pending {
        var readBack:UInt8 = 0
        precondition(read(pair[0],&readBack,1) == 1 && readBack == command)
        try peer.check()
    }
    let pixels = Data(repeating:7,count:150000)
    var copy = Data()
    try peer.send(pixels) { copy.append($0) }
    precondition(copy == pixels)
    var sent = 0
    do {
        try peer.send(pixels) { chunk in
            precondition(sent == 0)
            sent += chunk.count
            if socket { precondition(shutdown(pair[1],SHUT_WR) == 0) }
            else { close(pair[1]); pair[1] = -1 }
        }
        fatalError("write continued after EOF")
    } catch is AssistStream.Peer.Disconnected {}
    precondition(sent > 0 && sent < pixels.count)
    do {
        try peer.check()
        fatalError("capture allowed after EOF")
    } catch is AssistStream.Peer.Disconnected {}
    do {
        try peer.send(pixels) { _ in fatalError("late pixels after EOF") }
        fatalError("late reply succeeded")
    } catch is AssistStream.Peer.Disconnected {}
}
for socket in [false,true] {
    for pending in [false,true] { try checkStreamPeer(socket:socket,pending:pending) }
}

func picture() -> CVPixelBuffer {
    var image:CVPixelBuffer?
    let options = [kCVPixelBufferBytesPerRowAlignmentKey:64] as CFDictionary
    precondition(CVPixelBufferCreate(nil,2,2,kCVPixelFormatType_32BGRA,options,&image) == kCVReturnSuccess)
    return image!
}

let first = picture()
precondition(CVPixelBufferLockBaseAddress(first,[]) == kCVReturnSuccess)
let stride = CVPixelBufferGetBytesPerRow(first)
precondition(stride > 8)
let bytes = CVPixelBufferGetBaseAddress(first)!.assumingMemoryBound(to:UInt8.self)
memset(bytes,42,stride*2)
for (i,byte) in [UInt8(1),2,3,255,8,0,5,128].enumerated() { bytes[i] = byte }
for (i,byte) in [UInt8(37),18,3,0,1,2,3,200].enumerated() { bytes[i+stride] = byte }
CVPixelBufferUnlockBaseAddress(first,[])
let packed = try WindowPixels.copy(first,width:2,height:2)
precondition(Array(packed) == [1,2,3,255,135,127,132,255,255,255,255,255,56,57,58,255])
let reference = try AssistStream.videoReference("video IJi3yZaXJEYQ1wgymM1T4BZjIxvafVkpC3l8M7tI7Mo=\n")
precondition(AssistStream.sameVideo(packed,reference))
precondition(!AssistStream.sameVideo(packed,nil))
var nextPixels = packed
nextPixels[2] += 1
precondition(!AssistStream.sameVideo(nextPixels,reference))
for request in ["video \n","video <invalid>\n","video " + String(repeating:"a",count:44) + "\n"] {
    do { _ = try AssistStream.videoReference(request); fatalError("bad video reference") }
    catch AssistStream.Failure.invalid {}
}
for width in [1,3,1153] {
    do { _ = try WindowPixels.copy(first,width:width,height:2); fatalError("unexpected width") }
    catch AssistStream.Failure.invalid {}
}

if #available(macOS 14.2,*) {
    do {
        let area = CGRect(x:100,y:80,width:900,height:600)
        let header = CGRect(x:100,y:80,width:900,height:70)
        let center = CGPoint(x:180,y:120)
        func accepts(_ role:String,_ frame:CGRect,inside:Bool,subrole:String? = nil,children:Int = 1) -> Bool {
            AssistStream.disclosureContainer(role:role,subrole:subrole,frame:frame,area:area,
                                             center:center,inside:inside,childCount:children)
        }
        for role in ["AXGroup","AXScrollArea"] {
            precondition(accepts(role,area,inside:false))
            precondition(accepts(role,area,inside:false,subrole:""))
            precondition(!accepts(role,area,inside:false,subrole:"AXLandmarkBanner"))
            precondition(!accepts(role,area,inside:false,children:0))
            precondition(!accepts(role,area,inside:false,children:2))
            precondition(!accepts(role,header,inside:false))
            precondition(!accepts(role,area.offsetBy(dx:20,dy:0),inside:false))
        }
        precondition(!accepts("AXButton",area,inside:false))
        precondition(accepts("AXGroup",header,inside:true))
        precondition(accepts("AXGroup",header,inside:true,subrole:""))
        precondition(accepts("AXGroup",header,inside:true,subrole:"AXLandmarkBanner",children:3))
        precondition(!accepts("AXScrollArea",area,inside:true))
        precondition(!accepts("AXButton",header,inside:true,subrole:"AXLandmarkBanner"))
        precondition(!accepts("AXGroup",header,inside:true,subrole:"AXLandmarkNavigation"))
        precondition(!accepts("AXGroup",header,inside:true,children:0))
        precondition(!accepts("AXGroup",header.offsetBy(dx:0,dy:100),inside:true,subrole:"AXLandmarkBanner"))
    }
    // Budget applies to the entire scan, never to each element.
    precondition(AssistStream.buttonBudget(section:false) == 0.065)
    do {
        let bar = AssistStream.Toolbar(frame:CGRect(x:-600,y:30,width:580,height:46),
            identifier:"toolbar",subrole:nil,buttonIdentifier:"toggle",buttonSubrole:nil,
            roles:["AXButton","AXMenuButton"])
        let original = CGRect(x:-591,y:34,width:28,height:30)
        precondition(bar.accepts(button:original,original:original,after:false))
        let shifted = original.offsetBy(dx:127.5,dy:0)
        precondition(!bar.accepts(button:shifted,original:original,after:false))
        precondition(bar.accepts(button:shifted,original:original,after:true))
        for bad in [shifted.offsetBy(dx:0,dy:1),shifted.insetBy(dx:1,dy:0),
                    shifted.insetBy(dx:0,dy:1),original.offsetBy(dx:-10,dy:0)] {
            precondition(!bar.accepts(button:bad,original:original,after:true))
        }
        let changed = AssistStream.Toolbar(frame:bar.frame,identifier:"toolbar",subrole:nil,
            buttonIdentifier:"toggle",buttonSubrole:nil,roles:["AXButton","AXTextField"])
        precondition(bar != changed)
    }
    for role in ["AXHeading","AXWebArea","AXGroup","AXDialog","AXMenu","AXButton",""] {
        precondition(AssistStream.expansionContainer(role,launcher:false) == (role == "AXHeading"))
        precondition(AssistStream.expansionContainer(role,launcher:true) == (role == "AXWebArea" || role == "AXGroup"))
    }
    precondition(!AssistStream.expansionContainer(nil,launcher:true))
    precondition(AssistStream.headingName("  Open  Details\u{a0}\u{a0}详情 ") == "Open Details 详情")
    precondition(AssistStream.headingName("OpenDetails") != "Open Details")
    precondition(AssistStream.headingName("Open\u{200b}Details") != "OpenDetails")
    precondition(AssistStream.headingName(nil) == nil)
    precondition(AssistStream.headingKey("Ｆoo　页") == AssistStream.headingKey("Foo 页"))
    precondition(AssistStream.headingName("Ｆoo 页") != AssistStream.headingName("Foo 页"))
    let pin = AssistStream.headingWindow("document","translated title",focused:true)
    precondition(pin != nil && pin == AssistStream.headingWindow("document","translated title",focused:true))
    precondition(pin != AssistStream.headingWindow("other","translated title",focused:true))
    precondition(pin != AssistStream.headingWindow("document","changed",focused:true))
    precondition(AssistStream.headingWindow("document","translated title",focused:false) == nil)
    precondition(AssistStream.headingWindow("","translated title",focused:true) == nil)
    precondition(AssistStream.headingWindow("document","",focused:true) == nil)
    do {
        func group(_ active:Int,_ drift:CGFloat=0,_ stale:Bool=false) -> [AssistStream.SelectionSite] {
            (0...2).map { i in
                let chosen = i == active
                let box = CGRect(x:CGFloat(i)*80+drift,y:chosen ? 10 : 14,width:76,height:chosen ? 34 : 30)
                return AssistStream.SelectionSite(frame:box,selected:chosen || stale && i == 0)
            }
        }
        let before = group(0)
        precondition(AssistStream.SelectionSite.exchanged(before,group(1,0.5),from:0,to:1))
        for invalid in [before,group(2),group(1,1),group(1,0,true),Array(group(1).dropLast())] {
            precondition(!AssistStream.SelectionSite.exchanged(before,invalid,from:0,to:1))
        }
    }
    let sectionBudget = AssistStream.buttonBudget(section:true)
    precondition(sectionBudget > 0.065 && sectionBudget <= 0.125)
    let walkEnd = AssistStream.scanDeadline(sectionBudget,now:0.02,heading:true,expires:nil)!
    precondition(walkEnd > sectionBudget && walkEnd < sectionBudget * 2)
    precondition(AssistStream.scanDeadline(sectionBudget,now:0.02,heading:false,expires:nil) == sectionBudget)
    precondition(AssistStream.scanDeadline(sectionBudget,now:sectionBudget,heading:true,expires:nil) == nil)
    precondition(AssistStream.scanDeadline(sectionBudget,now:0.02,heading:true,expires:0.02) == nil)
    precondition(AssistStream.scanDeadline(sectionBudget,now:0.02,heading:true,expires:0.10) == 0.10)
    precondition(AssistStream.scanDeadline(sectionBudget,now:0.02,heading:true,expires:1) == walkEnd)
    func center(_ responses:[HeadingRead.Hit<Int>],_ expectedHits:Int,_ expectedBindings:Int,
                remaining:TimeInterval = 0.125) -> Int? {
        var hits = 0, bindings = 0, waits = 0
        let value = HeadingRead.center(hit:{
            defer { hits += 1 }
            precondition(hits < responses.count)
            return responses[hits]
        },refresh:{ page in
            bindings += 1
            return page == 1
        },remaining:{ remaining },pause:{ delay in
            precondition(delay == 0.008)
            waits += 1
        })
        precondition(hits == expectedHits && bindings == expectedBindings)
        precondition(waits == max(0,bindings-1))
        return value
    }
    precondition(center([.button(9)],1,0) == 9)
    precondition(center([.layout(1),.layout(1),.button(9)],3,2) == 9)
    precondition(center([.layout(1),.layout(2),.button(9)],2,2) == nil)
    precondition(center([.layout(1),.refused,.button(9)],2,1) == nil)
    precondition(center([.refused,.button(9)],1,0) == nil)
    precondition(center([.layout(1),.button(9)],1,0,remaining:0.010) == nil)
    precondition(center([.layout(1),.layout(1),.layout(1),.layout(1),.button(9)],4,3) == nil)
    let structure = HeadingRead.structure as NSArray
    precondition(structure.isEqual(to:[kAXRoleAttribute,kAXSubroleAttribute,kAXChildrenAttribute]))
    func absentAttribute(_ error:AXError) -> AXValue {
        var code = error
        return AXValueCreate(.axError,&code)!
    }
    for missing in [NSNull(),absentAttribute(.noValue),absentAttribute(.attributeUnsupported)] as [Any] {
        let node = HeadingRead.node([kAXStaticTextRole,missing,missing])
        precondition(node?.role == kAXStaticTextRole && node?.children.isEmpty == true)
    }
    let child = AXUIElementCreateApplication(getpid())
    let siblings = HeadingRead.node(["AXWebArea","",[child,child]])
    precondition(siblings?.children.count == 2)
    let noNodes = [AXUIElement]()
    precondition(HeadingRead.node([kAXButtonRole,"",noNodes])?.role == kAXButtonRole)
    for role in ["AXSheet","AXDialog","AXPopover","AXDrawer","AXSystemDialog","AXMenu",""] {
        precondition(HeadingRead.node([role,"",noNodes]) == nil)
    }
    for subrole in ["AXSecureTextField","AXDialog","AXSystemDialog",absentAttribute(.cannotComplete),42] as [Any] {
        precondition(HeadingRead.node([kAXGroupRole,subrole,noNodes]) == nil)
    }
    precondition(HeadingRead.node([kAXGroupRole,"",absentAttribute(.cannotComplete)]) == nil)
    #if KTEAM_HOST_DISCLOSURE
    let timeout = absentAttribute(.cannotComplete)
    precondition(HostDisclosure.interruptedLayout([timeout,"",noNodes]))
    precondition(HostDisclosure.interruptedLayout([kAXGroupRole,timeout,noNodes]))
    precondition(HostDisclosure.interruptedLayout([kAXGroupRole,"",timeout]))
    precondition(!HostDisclosure.interruptedLayout([kAXGroupRole,"",absentAttribute(.noValue)]))
    precondition(!HostDisclosure.interruptedLayout(["AXDialog","",timeout]))
    precondition(!HostDisclosure.interruptedLayout([timeout,"AXSecureTextField",noNodes]))
    precondition(!HostDisclosure.interruptedLayout([kAXGroupRole,timeout,absentAttribute(.apiDisabled)]))
    precondition(!HostDisclosure.interruptedLayout([kAXGroupRole,timeout,42]))
    precondition(!HostDisclosure.interruptedLayout([timeout,""]))
    #endif
    precondition(HeadingRead.node([kAXGroupRole,""]) == nil)
    precondition(HeadingRead.node([NSNull(),"",noNodes]) == nil)
    precondition(HeadingRead.fits(64,queued:511,remaining:1000))
    precondition(HeadingRead.fits(1,queued:999,remaining:1000))
    precondition(!HeadingRead.fits(2,queued:999,remaining:1000))
    precondition(!HeadingRead.fits(1,queued:Int.max,remaining:1))
    precondition(!HeadingRead.fits(0,queued:0,remaining:2001))
    var walk = HeadingRead()
    precondition(!walk.retry(.invalidUIElement,remaining:sectionBudget))
    precondition(!walk.retry(.apiDisabled,remaining:sectionBudget))
    precondition(!walk.retry(.cannotComplete,remaining:0.001))
    precondition(walk.retry(.cannotComplete,remaining:sectionBudget))
    precondition(!walk.retry(.cannotComplete,remaining:sectionBudget))
    func transition(_ initial:Bool,_ values:[Any?],_ expectedReads:Int,remaining:TimeInterval = 0.125) -> Bool {
        var reads = 0, waits = 0
        let result = HeadingRead.settled(values[0],initial:initial,remaining:{ remaining },read:{
            reads += 1
            precondition(reads < values.count)
            return values[reads]
        },pause:{ delay in
            precondition(delay > 0 && delay <= 0.004)
            waits += 1
        })
        precondition(reads == expectedReads && waits == reads)
        return result
    }
    for initial in [true,false] {
        precondition(transition(initial,[!initial],0))
        precondition(transition(initial,[initial,initial,!initial],2))
        precondition(!transition(initial,[initial,initial,initial,initial,!initial],3))
        precondition(!transition(initial,[initial,!initial],0,remaining:0.05))
        for bad in [nil,NSNull(),1,"false"] as [Any?] {
            precondition(!transition(initial,[bad,!initial],0))
            precondition(!transition(initial,[initial,bad,!initial],1))
        }
        for after in [true,false] {
            let expected = after ? !initial : initial
            precondition(AssistStream.expansionMatches(expected,initial:initial,after:after))
            precondition(!AssistStream.expansionMatches(!expected,initial:initial,after:after))
            let invalid:[Any?] = [nil,NSNull(),0,1,NSNumber(value:1),"true","false"]
            for value in invalid {
                precondition(!AssistStream.expansionMatches(value,initial:initial,after:after))
            }
        }
    }
    func disclosure(_ first:Bool?,_ next:Bool?,_ stale:Int,_ budget:TimeInterval = 0.08) -> [Int] {
        var reads = 0, waits = 0, left = budget
        let ok = AssistStream.verifyDisclosure(scan:{
            reads += 1
            return reads == 1 ? first : next
        },unchanged:{ waits < stale },remaining:{ left },pause:{ waits += 1; left -= $0 })
        return [ok ? 1 : 0, reads, waits]
    }
    precondition(disclosure(true,nil,10) == [1,1,0])
    precondition(disclosure(nil,true,0) == [0,1,0])
    precondition(disclosure(false,true,0) == [1,2,0])
    precondition(disclosure(false,true,3) == [1,2,3])
    precondition(disclosure(false,nil,1) == [0,2,1])
    precondition(disclosure(false,false,20) == [0,2,5])
    precondition(disclosure(false,true,2,0.011) == [0,1,0])
    precondition(disclosure(false,false,4,0.030) == [0,2,0])
    precondition(AssistStream.waitRevision("wait \(UInt64.max)\n") == UInt64.max)
    for command in ["wait -1\n","wait 1","wait 01\n","wait +1\n","wait 1\nframe\n"] {
        precondition(AssistStream.waitRevision(command) == nil)
    }
    let next = picture()
    precondition(CVPixelBufferLockBaseAddress(next,[]) == kCVReturnSuccess)
    let copy = CVPixelBufferGetBaseAddress(next)!.assumingMemoryBound(to:UInt8.self)
    let nextStride = CVPixelBufferGetBytesPerRow(next)
    memset(copy,0,nextStride*2)
    precondition(CVPixelBufferLockBaseAddress(first,.readOnly) == kCVReturnSuccess)
    for row in 0..<2 {
        memcpy(copy+nextStride*row,CVPixelBufferGetBaseAddress(first)!+stride*row,8)
    }
    CVPixelBufferUnlockBaseAddress(first,.readOnly)
    CVPixelBufferUnlockBaseAddress(next,[])
    do {
        let local = WindowFrames()
        let window = CGRect(x:-200,y:-100,width:200,height:200)
        let target = CGRect(x:-190.5,y:-85.5,width:28,height:25)
        func stamp() -> (full:UInt64,local:UInt64?) { local.disclosureStamp(target,window:window) }
        local.offer(.complete,at:1,image:first)
        precondition(stamp().local == nil)
        local.observingWindow(true)
        let baseline = stamp()
        precondition(baseline.local != nil)
        precondition(CVPixelBufferLockBaseAddress(next,[]) == kCVReturnSuccess)
        copy[nextStride+4] ^= 1
        CVPixelBufferUnlockBaseAddress(next,[])
        local.offer(.complete,at:2,image:next)
        let animated = stamp()
        precondition(animated.full != baseline.full && animated.local == baseline.local)
        local.offer(.complete,at:3,image:first)
        precondition(CVPixelBufferLockBaseAddress(next,[]) == kCVReturnSuccess)
        copy[nextStride+4] ^= 1
        copy[0] ^= 1
        CVPixelBufferUnlockBaseAddress(next,[])
        local.offer(.complete,at:4,image:next)
        local.offer(.complete,at:5,image:first)
        let reverted = stamp()
        precondition(reverted.local != baseline.local)
        local.notifyChange()
        let changed = stamp()
        precondition(changed.local != nil && changed.local != reverted.local)
        precondition(local.disclosureStamp(target.offsetBy(dx:60,dy:0),window:window).local != changed.local)
        precondition(local.disclosureStamp(target.offsetBy(dx:-100,dy:0),window:window).local == nil)
        local.observingWindow(false)
        precondition(stamp().local == nil)
        precondition(CVPixelBufferLockBaseAddress(next,[]) == kCVReturnSuccess)
        copy[0] ^= 1
        CVPixelBufferUnlockBaseAddress(next,[])
    }
    do {
        let local = WindowFrames()
        let window = CGRect(x:-200,y:-100,width:200,height:200)
        let heading = CGRect(x:-190,y:-75,width:80,height:70)
        precondition(local.sectionWake(heading,window:window) == nil)
        local.offer(.complete,at:1,image:first)
        precondition(local.sectionWake(heading.offsetBy(dx:-30,dy:0),window:window) == nil)
        precondition(local.sectionWake(heading.offsetBy(dx:0,dy:90),window:window) == nil)
        let hint = local.sectionWake(heading,window:window)!
        let collapse = local.sectionWake(heading,window:window,collapsing:true)!
        precondition(collapse.changed(first) == false && collapse.changed(nil) == nil)
        precondition(hint.changed(first) == false)
        precondition(hint.changed(nil) == nil && hint.changed(first,now:.infinity) == nil)
        let baseline = local.revision
        local.notifyChange()
        precondition(local.revision != baseline && hint.changed(first) == false)
        func flip(_ offset:Int) {
            precondition(CVPixelBufferLockBaseAddress(next,[]) == kCVReturnSuccess)
            copy[offset] ^= 1
            CVPixelBufferUnlockBaseAddress(next,[])
        }
        let corner = CGRect(x:-200,y:-100,width:50,height:50)
        precondition(local.panelWake(corner.offsetBy(dx:-1,dy:0),window:window).isEmpty)
        let panel = local.panelWake(corner,window:window)
        precondition(panel.count == 2 && panel.allSatisfy { $0.changed(first) == false })
        precondition(panel.allSatisfy { $0.changed(first,now:.infinity) == nil })
        precondition(local.panelWake(corner.offsetBy(dx:150,dy:150),window:window).count == 2)
        flip(0) // A press at the heading itself is not a content paint.
        flip(nextStride+4)
        precondition(panel.allSatisfy { $0.changed(next) == false })
        precondition(hint.changed(next) == false)
        flip(nextStride)
        precondition(panel.filter { $0.changed(next) == true }.count == 1)
        precondition(hint.changed(next) == true)
        local.offer(.complete,at:2,image:next)
        precondition(collapse.changed(next) == true)
        var freshPanel = panel
        let afterPress = local.panelRevision(&freshPanel)
        precondition(afterPress == local.revision && freshPanel.count == panel.count)
        precondition(freshPanel.allSatisfy { $0.changed(next) == false })
        precondition(freshPanel.filter { $0.changed(first) == true }.count == 1)
        try local.waitForChange(since:baseline,section:collapse)
        try local.waitForChange(since:baseline,section:hint)
        flip(0)
        flip(nextStride+4)
        flip(nextStride)
        local.invalidate(.target)
        _ = local.panelRevision(&freshPanel)
        precondition(freshPanel.isEmpty)
        do { try local.waitForChange(since:baseline,section:hint); fatalError("stale section") }
        catch AssistStream.Change.target {}
    }
    precondition(AssistStream.freshFrameBudget >= AssistStream.cadence.seconds * 2)
    precondition(AssistStream.freshFrameBudget < 0.15)
    for video in [false,true] {
        for front in [false,true] {
            let expected = video || front ? AssistStream.freshFrameBudget : 0
            precondition(AssistStream.frameWait(video:video,frontmost:front) == expected)
        }
    }
    do {
        let idle = WindowFrames()
        let tick = CMClockConvertHostTimeToSystemUnits(CMTime(value:1,timescale:20))
        let requested = tick * 4
        let full = AssistStream.freshFrameBudget
        precondition(idle.waitBudget(since:requested,video:false,frontmost:true) == full)
        idle.offer(.complete,at:tick,image:first)
        precondition(idle.waitBudget(since:requested,video:false,frontmost:true) == 0)
        precondition(idle.waitBudget(since:requested,video:true,frontmost:true) == full)
        precondition(idle.waitBudget(since:requested,video:false,frontmost:false) == 0)
        precondition((try! idle.next(since:requested,until:Date())) == nil)
        idle.offer(.idle,at:tick*3,image:nil)
        precondition(idle.waitBudget(since:requested,video:false,frontmost:true) == full)
        precondition((try! idle.next(since:requested,until:Date())) == nil)
        idle.offer(.complete,at:requested,image:next)
        precondition((try! idle.next(since:requested,until:Date())) === next)
        // A stream update racing the still must not lend it its revision.
        precondition((try! idle.sampled(first,since:requested)) == nil)
    }
    let frames = WindowFrames()
    func image(since time:UInt64) -> CVPixelBuffer? {
        try! frames.next(since:time,until:.distantPast)
    }
    let before = frames.revision
    frames.offer(.idle,at:1,image:nil)
    precondition(image(since:1) == nil && frames.revision == before)
    frames.offer(.complete,at:4,image:first)
    let initial = frames.revision
    precondition(initial != before)
    precondition(image(since:4) === first && image(since:5) == nil)
    frames.offer(.idle,at:5,image:nil)
    precondition(image(since:5) === first && frames.revision == initial)
    frames.offer(.complete,at:7,image:next)
    precondition(image(since:5) === next && frames.revision == initial)
    let stale = try frames.sampled(first,since:6)
    precondition(stale == nil)
    precondition(CVPixelBufferLockBaseAddress(first,[]) == kCVReturnSuccess)
    CVPixelBufferGetBaseAddress(first)!.assumingMemoryBound(to:UInt8.self)[stride+7] = 201
    CVPixelBufferUnlockBaseAddress(first,[])
    let still = try frames.sampled(first,since:8)
    precondition(still != nil && frames.revision == still && still != initial)
    try frames.waitForChange(since:initial)
    let previous = frames.revision
    try frames.waitForChange(since:previous)
    precondition(frames.revision == previous)
    frames.notifyChange()
    try frames.waitForChange(since:previous)
    precondition(frames.revision != previous)
    frames.offer(.complete,at:0,image:first)
    frames.offer(.idle,at:9,image:nil)
    precondition(image(since:9) == nil)
    frames.offer(.complete,at:10,image:first)
    precondition(image(since:10) === first)
    let target = AXUIElementCreateApplication(getpid())
    let other = AXUIElementCreateSystemWide()
    let streamFrames = WindowFrames()
    let observer = WindowObservation(target,streamFrames)
    let prior = streamFrames.revision
    observer.receive(other,kAXUIElementDestroyedNotification)
    precondition(streamFrames.active && streamFrames.revision != prior)
    observer.receive(target,kAXTitleChangedNotification)
    precondition(streamFrames.active)
    observer.receive(target,kAXUIElementDestroyedNotification)
    streamFrames.invalidate(.target)
    precondition(!streamFrames.active && streamFrames.invalidation == .destroyed)
    let original:[String:Any] = ["title":"sample","x":1,"document":"doc","pid":1]
    precondition(AssistStream.difference(original as NSDictionary,original) == nil)
    for (field,reason) in [("title",AssistStream.Change.title),("document",.document),("x",.geometry),("pid",.owner)] {
        var changed = original
        changed[field] = nil
        precondition(AssistStream.difference(original as NSDictionary,changed) == reason)
    }
    let bound:[String:Any] = ["pid":1,"window":7,"title":"test","x":2,"y":0,"width":400,"height":200,
                              "bundle":"test.editor","app":"Editor","stamp":"a"]
    let expected = bound as NSDictionary
    func missing(_ fields:[String:Any],_ bundle:String? = nil,_ name:String? = nil) -> AssistStream.Change {
        AssistCapture.incompleteApp(original:expected,observed:fields,bundle:bundle,name:name,missing:bundle == nil && name == nil)
    }
    precondition(missing(bound) == .appMissing && missing(bound,"test.editor") == .appMetadata)
    precondition(missing(bound,"test.other") == .app && missing(bound,nil,"钥匙串") == .app)
    for key in ["pid","window","title","x","y","width","height"] {
        var altered = bound
        altered[key] = "changed"
        precondition(missing(altered) == .app)
    }
    var document = bound
    document["document"] = "doc"
    precondition(AssistCapture.incompleteApp(original:document as NSDictionary,observed:bound,
                                              bundle:nil,name:nil,missing:true) == .app)
    func probe(_ owner:NSDictionary?,_ first:AssistStream.Change,_ next:AssistCapture.TargetResult,
               _ expectedCalls:Int) -> AssistStream.Change? {
        var count = 0
        let result = AssistCapture.readTarget(original:owner) {
            count += 1
            return count == 1 ? .failure(first) : next
        }
        precondition(count == expectedCalls)
        if case .failure(let reason) = result { return reason }
        precondition(expected.isEqual(to:try! result.get()))
        return nil
    }
    for unavailable in [AssistStream.Change.appMissing,.appMetadata] {
        precondition(probe(nil,unavailable,.success(bound),1) == unavailable)
        precondition(probe(expected,unavailable,.success(bound),2) == nil)
        precondition(probe(expected,unavailable,.failure(unavailable),2) == unavailable)
        precondition(probe(expected,unavailable,.failure(.screenAccess),2) == .screenAccess)
        var replaced = bound
        replaced["stamp"] = "b"
        precondition(probe(expected,unavailable,.success(replaced),2) == .owner)
    }
    for failure in [AssistStream.Change.secureInput,.screenAccess,.target,.offscreen,.sharing,.appearance,.app,.appPolicy,.appExited,.processIdentity] {
        precondition(probe(expected,failure,.success(bound),1) == failure)
        let stopped = WindowFrames()
        stopped.invalidate(failure)
        stopped.offer(.complete,at:1,image:first)
        stopped.invalidate(.stopped)
        precondition(!stopped.active && stopped.invalidation == failure)
        do { _ = try stopped.next(since:0,until:.distantPast); fatalError("unexpected recovery") }
        catch let reason as AssistStream.Change { precondition(reason == failure) }
    }
    for status in [SCFrameStatus.blank,.suspended,.stopped] {
        let closed = WindowFrames()
        closed.offer(.started,at:14,image:first)
        closed.offer(status,at:15,image:nil)
        closed.offer(.complete,at:16,image:next)
        precondition(!closed.active)
        do { _ = try closed.next(since:10,until:.distantPast); fatalError("unexpected recovery") }
        catch let reason as AssistStream.Change { precondition(reason == closed.invalidation) }
        do { try closed.waitForChange(since:0); fatalError("unexpected change") }
        catch let reason as AssistStream.Change { precondition(reason == closed.invalidation) }
    }
}
do {
    // A cold hardware session may be replaced once. A successful first
    // packet, invalidated window or failed replacement never gets a retry.
    for mode in ["cold", "warm", "invalid", "failed"] {
        var startup = AssistStream.VideoStartup()
        var attempts = 0, replacements = 0
        let packet = Data([7])
        func send() -> Data? {
            try? startup.encode({
                attempts += 1
                if mode == "warm" && attempts == 1 || mode == "cold" && attempts == 2 { return packet }
                throw AssistStream.Failure.invalid
            }, replace:{
                replacements += 1
                return mode != "invalid"
            })
        }
        let first = send()
        precondition(first == (mode == "cold" || mode == "warm" ? packet : nil))
        precondition(attempts == (mode == "cold" || mode == "failed" ? 2 : 1))
        let prior = attempts
        precondition(send() == nil && attempts == prior + 1)
        precondition(replacements == (mode == "warm" ? 0 : 1))
    }
}
print("passed")
