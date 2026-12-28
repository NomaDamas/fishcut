// Reads the text in 8-bit gray frames with macOS Vision and writes one JSON line per frame.
//
//     swift scripts/tools/ocr_lines.swift < frames
//
// Each frame on stdin is a "<width> <height>\n" header followed by width*height gray bytes
// (ffmpeg -f rawvideo -pix_fmt gray). pii_scan.py runs several of these side by side.
// Each output line is {"lines": [{"text": ..., "box": [x0, y0, x1, y1], "words": [[text, x0, y0, x1, y1], ...]}]}
// in pixels from the top left. Vision skips most lines of an image much taller than it is wide,
// so the caller cuts such images into tiles (pii_scan.py does).
import CoreGraphics
import Foundation
import Vision

let input = FileHandle.standardInput
let output = FileHandle.standardOutput

func readExactly(_ count: Int) -> Data? {
    var data = Data(capacity: count)
    while data.count < count {
        guard let chunk = try? input.read(upToCount: count - data.count), !chunk.isEmpty else { return nil }
        data.append(chunk)
    }
    return data
}

func readHeader() -> (Int, Int)? {
    var bytes: [UInt8] = []
    while let byte = readExactly(1)?.first, byte != 0x0A {
        bytes.append(byte)
    }
    let numbers = String(decoding: bytes, as: UTF8.self).split(separator: " ").compactMap { Int($0) }
    return numbers.count == 2 && numbers[0] > 0 && numbers[1] > 0 ? (numbers[0], numbers[1]) : nil
}

// Korean is read too, so names in Korean interfaces reach the text dump. A request listing ["en-US", "ko-KR"] read
// a page of Korean text as nothing at all (or one garbled line), so ko-KR comes first and Vision also detects the
// language itself (#2300; seen on macOS 27.2.1, Vision revision 3). English pages read the same as with en-US alone,
// and lines that mix Korean with English words (names, addresses, prices) read whole.
let probe = VNRecognizeTextRequest()
probe.recognitionLevel = .accurate
let supported = (try? probe.supportedRecognitionLanguages()) ?? ["en-US"]
let languages = ["ko-KR", "en-US"].filter { supported.contains($0) }

func pixels(_ r: CGRect, _ w: Int, _ h: Int) -> [Int] {
    [Int(r.minX * Double(w)), Int((1 - r.maxY) * Double(h)), Int(r.maxX * Double(w)), Int((1 - r.minY) * Double(h))]
}

while let size = readHeader(), let gray = readExactly(size.0 * size.1) {
    let (w, h) = size
    var result: [String: Any] = ["lines": []]
    let image = CGDataProvider(data: gray as CFData).flatMap {
        CGImage(width: w, height: h, bitsPerComponent: 8, bitsPerPixel: 8, bytesPerRow: w,
                space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGBitmapInfo(rawValue: 0),
                provider: $0, decode: nil, shouldInterpolate: false, intent: .defaultIntent)
    }
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.recognitionLanguages = languages
    if #available(macOS 13.0, *) { request.automaticallyDetectsLanguage = true }
    request.usesLanguageCorrection = false  // corrections would turn IDs and addresses into words
    do {
        guard let image else { throw NSError(domain: "ocr_lines", code: 1) }
        try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
        var lines: [[String: Any]] = []
        for observation in request.results ?? [] {
            guard let candidate = observation.topCandidates(1).first else { continue }
            let text = candidate.string
            var words: [[Any]] = []
            var i = text.startIndex
            while i < text.endIndex {
                if text[i].isWhitespace { i = text.index(after: i); continue }
                var j = i
                while j < text.endIndex && !text[j].isWhitespace { j = text.index(after: j) }
                if let box = try? candidate.boundingBox(for: i..<j)?.boundingBox {
                    words.append([String(text[i..<j])] + pixels(box, w, h))
                }
                i = j
            }
            lines.append(["text": text, "box": pixels(observation.boundingBox, w, h), "words": words])
        }
        result["lines"] = lines
    } catch {
        result["error"] = "\(error)"
    }
    output.write(try! JSONSerialization.data(withJSONObject: result))
    output.write(Data([0x0A]))
}
