import AppKit
import Vision

// All coordinates inside the detector are image pixels with a top-left origin.
struct CanvasPixels {
    let width: Int
    let height: Int
    let scale: CGFloat
    private let data: [UInt8]

    init?(_ image:CGImage, scale:CGFloat) {
        width = image.width
        height = image.height
        self.scale = scale
        guard width > 12, height > 12, width <= 4096, height <= 4096,
              let context = CGContext(data:nil,width:width,height:height,bitsPerComponent:8,bytesPerRow:width,
                                      space:CGColorSpaceCreateDeviceGray(),bitmapInfo:CGImageAlphaInfo.none.rawValue),
              let buffer = context.data else { return nil }
        context.draw(image,in:CGRect(x:0,y:0,width:width,height:height))
        data = withExtendedLifetime(context) {
            Array(UnsafeBufferPointer(start:buffer.assumingMemoryBound(to:UInt8.self),count:image.width*image.height))
        }
    }

    // A grid line continues through many rows or columns. Looking for a thin
    // ridge on both sides keeps digits and coloured cell fills out of the grid.
    private func gridSpan(at coordinate:CGFloat, vertical:Bool) -> Range<Int>? {
        let extent = vertical ? width : height
        let length = vertical ? height : width
        let step = vertical ? 1 : width
        let across = vertical ? width : 1
        let gap = max(2,Int((scale*1.5).rounded()))
        guard extent > gap*2 else { return nil }
        var lines: [Int] = []
        var start: Int?
        for i in gap..<(extent-gap) {
            var count = 0
            for j in stride(from:0,to:length,by:3) {
                let index = i*step+j*across
                let center = Int(data[index])
                let a = Int(data[index-gap*step])-center
                let b = Int(data[index+gap*step])-center
                if (a >= 6 && b >= 6) || (a <= -6 && b <= -6) { count += 1 }
            }
            if count*3 > length*2/5 {
                if start == nil { start = i }
            } else if let first = start {
                lines.append((first+i)/2)
                start = nil
            }
        }
        guard let left = lines.last(where:{ CGFloat($0) <= coordinate }),
              let right = lines.first(where:{ CGFloat($0) > coordinate }),
              CGFloat(right-left) >= scale*9 else { return nil }
        return left..<right
    }

    func cell(at point:CGPoint) -> CGRect? {
        guard let x = gridSpan(at:point.x,vertical:true), let y = gridSpan(at:point.y,vertical:false) else { return nil }
        return CGRect(x:x.lowerBound,y:y.lowerBound,width:x.count,height:y.count)
    }

    // The click may land on a glyph. Find the dominant nearby fill, then its
    // connected component. A closed outline and dense straight edges exclude
    // the chat background, gaps, neighbouring bubbles, avatars and separators.
    func filledBox(at point:CGPoint) -> CGRect? {
        let x = Int(point.x), y = Int(point.y)
        guard (0..<width).contains(x), (0..<height).contains(y) else { return nil }
        let radius = max(1,Int(scale*11))
        var histogram = [Int](repeating:0,count:256)
        let xs = max(0,x-radius)...min(width-1,x+radius)
        let ys = max(0,y-radius)...min(height-1,y+radius)
        for row in ys { for column in xs { histogram[Int(data[row*width+column])] += 1 } }
        guard let fill = histogram.indices.max(by:{histogram[$0] < histogram[$1]}) else { return nil }
        var seed:Int?
        var distance = Int.max
        for row in ys { for column in xs where abs(Int(data[row*width+column])-fill) <= 3 {
            let d = (row-y)*(row-y)+(column-x)*(column-x)
            if d < distance { distance = d; seed = row*width+column }
        }}
        guard let seed else { return nil }
        var seen = [Bool](repeating:false,count:width*height)
        var queue = [seed]
        seen[seed] = true
        var columns = [Int](repeating:0,count:width), rows = [Int](repeating:0,count:height)
        var i = 0
        while i < queue.count {
            let index = queue[i]
            i += 1
            let row = index/width, column = index%width
            if row == 0 || column == 0 || row == height-1 || column == width-1 { return nil }
            rows[row] += 1
            columns[column] += 1
            for next in [index-1,index+1,index-width,index+width] where !seen[next] {
                seen[next] = true
                if abs(Int(data[next])-fill) <= 4 { queue.append(next) }
            }
        }
        guard let top = rows.firstIndex(where:{$0 > 0}), let bottom = rows.lastIndex(where:{$0 > 0}),
              let left = columns.firstIndex(where:{$0 > (bottom-top)/3}),
              let right = columns.lastIndex(where:{$0 > (bottom-top)/3}) else { return nil }
        let rect = CGRect(x:left,y:top,width:right-left+1,height:bottom-top+1)
        let inset = max(1,Int(scale*2))
        guard rect.contains(point), rect.width >= 24*scale, rect.height >= 26*scale,
              rect.width <= 560*scale, rect.height <= 440*scale,
              CGFloat(queue.count) > rect.width*rect.height*0.48,
              left >= inset, top >= inset, right+inset < width, bottom+inset < height else { return nil }
        func contrast(_ a:Int, _ b:Int, _ stride:Int, _ length:Int) -> Bool {
            var count = 0
            for offset in 0..<length {
                if abs(Int(data[a+offset*stride])-fill) >= 6 &&
                   abs(Int(data[b+offset*stride])-fill) >= 6 { count += 1 }
            }
            return count > length/2
        }
        guard contrast((top-inset)*width+left,(bottom+inset)*width+left,1,right-left+1),
              contrast(top*width+left-inset,top*width+right+inset,width,bottom-top+1) else { return nil }
        return rect
    }
}

enum LocalRecognition {
    struct Result {
        let frame: CGRect
        let text: String
    }

    private static func lines(_ image:CGImage) -> [Result] {
        let request = VNRecognizeTextRequest()
        // Revision 2 supports Chinese and English on the deployment target
        // and avoids the long first-use model compilation of newer revisions.
        request.revision = VNRecognizeTextRequestRevision2
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = false
        request.recognitionLanguages = ["zh-Hans","en-US"]
        request.minimumTextHeight = 0.012
        do { try VNImageRequestHandler(cgImage:image,options:[:]).perform([request]) }
        catch { return [] }
        let width = CGFloat(image.width), height = CGFloat(image.height)
        return (request.results ?? []).compactMap { observation in
            guard let candidate = observation.topCandidates(1).first else { return nil }
            let text = candidate.string.trimmingCharacters(in:.whitespacesAndNewlines)
            guard !text.isEmpty else { return nil }
            let r = observation.boundingBox
            return Result(frame:CGRect(x:r.minX*width,y:(1-r.maxY)*height,width:r.width*width,height:r.height*height),text:text)
        }
    }

    private static func padded(_ image:CGImage) -> CGImage {
        let factor = image.height < 64 ? 2 : 1
        let w = image.width*factor, h = image.height*factor
        guard let ctx = CGContext(data:nil,width:w+32,height:h+32,bitsPerComponent:8,bytesPerRow:0,
                                  space:CGColorSpaceCreateDeviceRGB(),bitmapInfo:CGImageAlphaInfo.noneSkipLast.rawValue)
        else { return image }
        ctx.setFillColor(gray:1,alpha:1)
        ctx.fill(CGRect(x:0,y:0,width:w+32,height:h+32))
        ctx.interpolationQuality = .high
        ctx.draw(image,in:CGRect(x:16,y:16,width:w,height:h))
        return ctx.makeImage() ?? image
    }

    static func read(_ image:CGImage, area:CGRect, point:CGPoint, kind:CanvasKind) -> Result? {
        guard area.contains(point), !area.isEmpty else { return nil }
        let scale = CGFloat(image.width)/area.width, sy = CGFloat(image.height)/area.height
        guard (0.9...4).contains(scale), abs(scale-sy) < 0.1 else { return nil }
        let pixel = CGPoint(x:(point.x-area.minX)*scale,y:(point.y-area.minY)*sy)
        func screen(_ r:CGRect) -> CGRect {
            CGRect(x:area.minX+r.minX/scale,y:area.minY+r.minY/sy,width:r.width/scale,height:r.height/sy).intersection(area)
        }
        guard let pixels = CanvasPixels(image,scale:scale) else { return nil }
        if let frame = kind == .sheet ? pixels.cell(at:pixel) : pixels.filledBox(at:pixel) {
            let margin = (kind == .sheet ? 0.65 : 3)*scale
            guard let crop = image.cropping(to:frame.insetBy(dx:margin,dy:margin)) else { return nil }
            let fragments = lines(padded(crop)).sorted { $0.frame.midY < $1.frame.midY }
            var message = MessageText()
            for fragment in fragments { message.append(fragment.text,at:fragment.frame) }
            let quote = message.quote
            guard !quote.isEmpty, quote.utf16.count <= 12000 else { return nil }
            return Result(frame:screen(frame),text:quote)
        }
        // Never substitute a nearby message when its bubble is uncertain.
        if kind == .bubble { return nil }
        // Slides and borderless worksheets have no cell boundaries. Accept
        // only text directly under the pointer, never the nearest paragraph.
        let matches = lines(image).filter { $0.frame.insetBy(dx:-3*scale,dy:-3*scale).contains(pixel) }
        guard let line = matches.min(by:{ $0.frame.width*$0.frame.height < $1.frame.width*$1.frame.height }),
              line.text.utf16.count <= 12000 else { return nil }
        return Result(frame:screen(line.frame.insetBy(dx:-3*scale,dy:-3*scale)),text:line.text)
    }
}
