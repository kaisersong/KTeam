import AppKit

func parse(_ row:[String:Any]) -> GuideCommand? {
    GuideCommand.parse(try! JSONSerialization.data(withJSONObject:row))
}

let binding:[String:Any] = ["kind":"bind","stamp":"signed","bundle":"org.test","x":-100,"y":200,"width":1000,"height":800]
guard case let .bind(bound) = parse(binding) else { fatalError() }
precondition(bound.stamp == "signed" && bound.bundle == "org.test" && bound.frame.minX == -100)
guard case let .bind(front) = parse(binding.merging(["frontTitle":"题目"]){ _,new in new }) else { fatalError() }
precondition(front.frontTitle == "题目")
precondition(parse(binding.merging(["frontTitle":false]){ _,new in new }) == nil)
for bad in [["width":0],["x":"-100"],["height":true],["stamp":""],["app":"other"]] as [[String:Any]] {
    precondition(parse(binding.merging(bad){ _,new in new }) == nil)
}

let point:[String:Any] = ["kind":"point","x":0.1,"y":0.2,"w":0.1,"h":0.1,"text":""]
guard case let .show(pointer) = parse(point) else { fatalError() }
precondition(pointer.pointer && pointer.text.isEmpty)
guard case let .show(answer) = parse(["kind":"answer","text":"查找\n 对应标签"]) else { fatalError() }
precondition(!answer.pointer && answer.target == nil && answer.text == "查找 对应标签")
guard case .hide = parse(["kind":"hide"]) else { fatalError() }
for bad in [["x":-0.001],["y":true],["w":0],["h":0.9],["extra":"foo"],["kind":"click"],
            ["text":String(repeating:"😀",count:81)],["text":"a\u{202e}b"]] as [[String:Any]] {
    precondition(parse(point.merging(bad){ _,new in new }) == nil)
}
precondition(parse(["kind":"point","text":"X"]) == nil)
precondition(parse(["kind":"answer","text":"  "]) == nil)
precondition(parse(["kind":"hide","text":"X"]) == nil)
precondition(parse(["kind":"answer","text":"X","y":0]) == nil)
precondition(GuideCommand.parse(Data(count:4097)) == nil)

let primary = CGRect(x:0,y:0,width:1500,height:1100)
let secondary = CGRect(x:-1000,y:-300,width:1000,height:1100)
let window = GuideLayout.flipped(CGRect(x:-940,y:360,width:800,height:600),height:1100)
precondition(window == CGRect(x:-940,y:140,width:800,height:600))
let mark = GuideLayout.anchor(pointer,window:window)!
precondition(mark.x == -820 && mark.y == 590)
precondition(GuideLayout.visible(window,anchor:mark,screens:[primary,secondary]) == window)
precondition(GuideLayout.visible(window,anchor:mark,screens:[primary]) == nil)
let across = CGRect(x:-240,y:100,width:800,height:600)
precondition(GuideLayout.visible(across,anchor:nil,screens:[primary,secondary]) == across.intersection(primary))
precondition(GuideLayout.visible(across,anchor:CGPoint(x:-20,y:300),screens:[primary,secondary]) == across.intersection(secondary))
let first:[String:Any] = ["x":0.04,"y":0.08,"w":0.3,"h":0.09]
let second:[String:Any] = ["x":0.04,"y":0.61,"w":0.3,"h":0.09]
func numbers(_ boxes:[[String:Any]]) -> [String:Any] { ["kind":"numbers","text":"","boxes":boxes] }
guard case let .show(options) = parse(numbers([first,second])) else { fatalError() }
precondition(options.duration == 20 && options.text.isEmpty && options.target == nil && !options.pointer)
precondition(pointer.duration == 5 && answer.duration == 10)
let nine = (0..<9).map { i in ["x":0.01,"y":Double(i)/10,"w":0.28,"h":0.07] }
guard case let .show(maximum) = parse(numbers(nine)) else { fatalError() }
precondition(GuideLayout(numbers:maximum.boxes,window:window,visible:window)!.badges.count == 9)
precondition(parse(numbers(nine+[["x":0.01,"y":0.93,"w":0.3,"h":0.05]])) == nil)
precondition(parse(numbers([["x":0.1,"y":0.1,"w":0.2,"h":0.2],["x":0.1,"y":0.3,"w":0.2,"h":0.2]])) != nil)
precondition(parse(numbers([])) == nil && parse(numbers([first])) == nil && parse(numbers([first,first])) == nil)
for bad in [["text":"泄露"],["kind":"point"],["extra":1],["boxes":true]] as [[String:Any]] {
    precondition(parse(numbers([first,second]).merging(bad){ _,n in n }) == nil)
}
for bad in [["x":true],["w":0],["y":-0.01],["h":1.5],["name":"其他"],["y":0.07]] as [[String:Any]] {
    precondition(parse(numbers([first,second.merging(bad){ _,n in n }])) == nil)
}
let numbered = GuideLayout(numbers:options.boxes,window:window,visible:window)!
precondition(numbered.badges.count == 2 && numbered.bubble == nil && numbered.pointerPath(progress:1) == nil)
precondition(numbered.badges[0].midY > numbered.badges[1].midY && window.contains(numbered.frame))
for (badge,box) in zip(numbered.badges,options.boxes) {
    let rect = CGRect(x:window.minX+box.minX*window.width,y:window.maxY-box.maxY*window.height,
                      width:box.width*window.width,height:box.height*window.height)
    precondition(rect.contains(badge) && numbered.frame.contains(rect))
    precondition(badge.midX < rect.midX && abs(badge.midY-rect.midY) < 0.01)
}
precondition(GuideLayout(numbers:options.boxes,window:window,visible:window.insetBy(dx:0,dy:60)) == nil)
precondition(GuideLayout(numbers:options.boxes,window:CGRect(x:0,y:0,width:100,height:100),visible:primary) == nil)

// Text-only results can expose the name's glyph bounds instead of a list row.
let labels = [CGRect(x:-746,y:530,width:28,height:16),CGRect(x:-746.5,y:413.25,width:32,height:20)]
func compact(_ rows:[CGRect],visible:CGRect = window) -> GuideLayout? {
    let boxes = rows.map { rect in
        CGRect(x:(rect.minX-window.minX)/window.width,y:(window.maxY-rect.maxY)/window.height,
               width:rect.width/window.width,height:rect.height/window.height)
    }
    return GuideLayout(numbers:boxes,window:window,visible:visible)
}
let names = compact(labels)!
precondition(names.badges.count == labels.count && window.contains(names.frame))
for (label,badge) in zip(labels,names.badges) {
    precondition(badge.width >= 18 && badge.maxX+5 < label.minX && abs(badge.midY-label.midY) < 0.01)
    precondition(names.frame.contains(badge.insetBy(dx:-3,dy:-3)) && names.frame.contains(label))
}
let fitted = names.frame.offsetBy(dx:-0.25,dy:0.125)
let union = names.coverage(actual:fitted,visible:window)!
precondition(union.contains(names.frame) && union.contains(fitted))
precondition(names.coverage(actual:fitted,visible:names.frame) == nil)
precondition(names.coverage(actual:names.frame.offsetBy(dx:1,dy:0),visible:window) == nil)
let firstLabel = labels[0]
for invalid in [
    CGRect(x:-746,y:330,width:27,height:8),     // Too short
    CGRect(x:-746,y:330,width:6,height:18),     // Too narrow
    CGRect(x:window.minX+5,y:320,width:29,height:20),
    CGRect(x:-746,y:window.maxY-16,width:28,height:16),
    firstLabel.offsetBy(dx:0,dy:17),            // Badges overlap but labels do not
    firstLabel.offsetBy(dx:-32,dy:0),           // First badge would cover another label
    firstLabel.offsetBy(dx:32,dy:0)             // Second badge would cover the first label
] { precondition(compact([firstLabel,invalid]) == nil) }
let textOnly = CGRect(x:-747,y:400,width:40,height:180)
precondition(labels.allSatisfy(textOnly.contains) && compact(labels,visible:textOnly) == nil)
let badgeOnly = CGRect(x:-820,y:400,width:81,height:180)
precondition(names.badges.allSatisfy(badgeOnly.contains) && compact(labels,visible:badgeOnly) == nil)

// Render the native badges without opening a window. Each center must
// include both the bright glyph and the darker background, never a blank dot.
let bitmap = NSBitmapImageRep(bitmapDataPlanes:nil,pixelsWide:Int(window.width),pixelsHigh:Int(window.height),
    bitsPerSample:8,samplesPerPixel:4,hasAlpha:true,isPlanar:false,colorSpaceName:.deviceRGB,bytesPerRow:0,bitsPerPixel:0)!
let surface = NSGraphicsContext(bitmapImageRep:bitmap)!
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = surface
surface.cgContext.translateBy(x:-window.minX,y:-window.minY)
numbered.drawNumbers(in:surface.cgContext)
names.drawNumbers(in:surface.cgContext)
NSGraphicsContext.restoreGraphicsState()
for badge in numbered.badges+names.badges {
    let x = Int(badge.midX-window.minX), y = Int(window.maxY-badge.midY)
    var ink = 0, fill = 0
    for i in (x-7)...(x+7) {
        for j in (y-7)...(y+7) {
            guard let color = bitmap.colorAt(x:i,y:j), color.alphaComponent > 0.8 else { continue }
            if color.redComponent > 0.75 { ink += 1 }
            if color.redComponent < 0.25 { fill += 1 }
        }
    }
    precondition(ink > 8 && fill > 8)
}
for label in labels {
    let x = Int(label.midX-window.minX), y = Int(window.maxY-label.midY)
    precondition(bitmap.colorAt(x:x,y:y)!.alphaComponent == 0)
}

let size = CGSize(width:440,height:90)
let dock = GuideLayout(anchor:nil,pointer:false,size:size,visible:window)!
precondition(window.contains(dock.frame) && dock.bubble!.midY > window.midY)
for x in [window.minX+1,window.midX,window.maxX-1] {
    for y in [window.minY+1,window.midY,window.maxY-1] {
        let target = CGPoint(x:x,y:y)
        for point in [true,false] {
            let guide = GuideLayout(anchor:target,pointer:point,size:size,visible:window)!
            precondition(guide.frame.contains(target) && window.contains(guide.frame))
            precondition(!guide.bubble!.contains(target) && guide.frame.contains(guide.bubble!))
            for progress:CGFloat in [0,0.5,1] {
                let path = guide.pointerPath(progress:progress)
                if !point { precondition(path == nil); continue }
                let bounds = path!.boundingBoxOfPath
                let tip = path!.currentPoint
                precondition(tip.x == bounds.minX && tip.y == bounds.maxY)
                precondition(guide.frame.contains(bounds) && !guide.bubble!.intersects(bounds))
                if progress == 1 { precondition(tip == target) }
            }
        }
    }
}

let arrow = GuideLayout(anchor:CGPoint(x:window.midX,y:window.midY),pointer:true,size:.zero,visible:window)!
precondition(arrow.bubble == nil && window.contains(arrow.frame))
precondition(arrow.pointerPath(progress:0)!.currentPoint != arrow.anchor)
let send = GuideCommand.Mark(text:"",target:CGRect(x:0.92,y:0.95,width:0.06,height:0.035),pointer:true)
let tip = GuideLayout.anchor(send,window:window)!
let button = CGRect(x:window.minX+window.width*0.92,y:window.maxY-window.height*0.985,
                    width:window.width*0.06,height:window.height*0.035)
let edge = GuideLayout(anchor:tip,pointer:true,size:.zero,visible:window)!
let landed = edge.pointerPath(progress:1)!
precondition(button.contains(landed.currentPoint) && edge.bubble == nil)
precondition(landed.boundingBoxOfPath.maxY == tip.y && landed.boundingBoxOfPath.minX == tip.x)
precondition(edge.pointerPath(progress:0)!.currentPoint != tip && edge.frame.contains(landed.boundingBoxOfPath))
let coverage = CGRect(x:80,y:230,width:100,height:120)
func row(_ pid:pid_t,_ id:CGWindowID,_ frame:CGRect,_ layer:Int = 0) -> [String:Any] {
    [kCGWindowOwnerPID as String:pid,kCGWindowNumber as String:id,kCGWindowLayer as String:layer,
     kCGWindowBounds as String:frame.dictionaryRepresentation,kCGWindowSharingState as String:1,
     kCGWindowAlpha as String:1.0,kCGWindowName as String:"Title"]
}
let sourceWindow = GuideLayout.flipped(window,height:primary.height)
func numbersVisible(cover:CGRect) -> Bool {
    let obstruction = GuideLayout.flipped(cover,height:primary.height)
    return GuideVisibility.clear([row(51,2,obstruction,3),row(50,1,sourceWindow)],
        pid:50,id:1,original:sourceWindow,title:"Title",coverage:GuideLayout.flipped(union,height:primary.height),
        helper:88,isCursor:{ _,_ in false },isDock:{ _ in false })
}
precondition(numbersVisible(cover:CGRect(x:-925,y:310,width:15,height:30)))
for rect in labels+names.badges { precondition(!numbersVisible(cover:rect)) }
let target = row(50,1,bound.frame)
func clear(_ list:[[String:Any]]) -> Bool {
    GuideVisibility.clear(list,pid:50,id:1,original:bound.frame,title:"Title",coverage:coverage,helper:88,isCursor:{ $0 == 76 && $1 == primary },isDock:{ $0 == 99 })
}
let outside = CGRect(x:700,y:800,width:150,height:150)
precondition(clear([target]) && !clear([]))
precondition(clear([row(88,2,coverage,3),row(51,3,outside,3),target]))
precondition(!clear([row(51,2,coverage,3),target]))
precondition(!clear([row(50,2,outside),target]))
precondition(clear([row(50,2,CGRect(x:6,y:39,width:66,height:20)),target]))
precondition(!clear([row(50,2,CGRect(x:82,y:236,width:66,height:20)),target]))
precondition(!clear([row(50,1,bound.frame.offsetBy(dx:1,dy:0))]))
precondition(!clear([row(52,1,bound.frame)]))
precondition(!clear([target.merging([kCGWindowName as String:"Changed"]){ _,v in v }]))
let dockLevel = Int(CGWindowLevelForKey(.dockWindow))
func backing(_ pid:pid_t,_ level:Int) -> [String:Any] {
    row(pid,2,primary,level).merging([kCGWindowName as String:"Dock"]){ _,v in v }
}
precondition(clear([backing(99,dockLevel),target]))
precondition(!clear([backing(98,dockLevel),target]))
precondition(!clear([backing(99,0),target]))
precondition(!clear([row(99,2,primary,dockLevel),target]))
func cursor(_ pid:pid_t,_ rect:CGRect) -> [String:Any] {
    row(pid,2,rect).merging([kCGWindowName as String:""]){ _,v in v }
}
precondition(clear([cursor(76,primary),target]))
precondition(!clear([cursor(76,coverage),target]))
precondition(!clear([cursor(75,primary),target]))
precondition(!clear([row(76,2,primary),target]))
let banner = CGRect(x:primary.maxX-275,y:primary.minY+20,width:256,height:90)
let clearArea = CGRect(x:primary.midX-30,y:primary.midY,width:70,height:40)
precondition(GuideVisibility.clearOfBanners([banner],display:primary,coverage:clearArea))
for boxes in [[],[banner,clearArea],[.zero],[banner.offsetBy(dx:500,dy:0)]] {
    precondition(!GuideVisibility.clearOfBanners(boxes,display:primary,coverage:clearArea))
}
precondition(!GuideVisibility.clearOfBanners([banner],display:primary,coverage:banner.offsetBy(dx:0,dy:100)))
func bannerVisibility(_ owner:pid_t,_ layer:Int,_ known:Bool = true) -> Bool {
    GuideVisibility.clear([row(owner,2,primary,layer),target],pid:50,id:1,original:bound.frame,title:"Title",
        coverage:clearArea,helper:88,isCursor:{_,_ in false},isDock:{ _ in false },
        banners:{ pid,screen,area in known && pid == 72 && screen == primary && area == clearArea })
}
precondition(bannerVisibility(72,dockLevel+1))
precondition(!bannerVisibility(72,dockLevel+1,false))
precondition(!bannerVisibility(72,dockLevel))
precondition(!bannerVisibility(73,dockLevel+1))
print("passed")
