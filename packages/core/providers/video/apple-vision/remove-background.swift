// 자동 배경 제거 with macOS Vision's foreground segmentation (VNGenerateForegroundInstanceMaskRequest, macOS 14+,
// part of the OS: nothing is downloaded). The provider (../apple-vision.ts) pipes decoded frames through it:
//
//     swift remove-background.swift <width> <height> < rgba frames > rgba frames
//
// Each input frame is width*height*4 RGBA bytes (ffmpeg -f rawvideo -pix_fmt rgba). Each output frame is the same
// picture with its alpha set to the mask of every foreground instance Vision finds (0 where it finds none), in
// straight alpha. One line per frame goes to stderr: {"frame": n, "instances": k}.
import CoreGraphics
import CoreVideo
import Foundation
import Vision

let args = CommandLine.arguments
guard args.count == 3, let width = Int(args[1]), let height = Int(args[2]), width > 0, height > 0 else {
    FileHandle.standardError.write("usage: remove-background.swift <width> <height>\n".data(using: .utf8)!)
    exit(2)
}
let frameBytes = width * height * 4
let input = FileHandle.standardInput
let output = FileHandle.standardOutput
let space = CGColorSpaceCreateDeviceRGB()

func readFrame() -> Data? {
    var data = Data(capacity: frameBytes)
    while data.count < frameBytes {
        guard let chunk = try? input.read(upToCount: frameBytes - data.count), !chunk.isEmpty else {
            return data.isEmpty ? nil : data
        }
        data.append(chunk)
    }
    return data
}

func image(_ data: Data) -> CGImage? {
    guard let provider = CGDataProvider(data: data as CFData) else { return nil }
    return CGImage(
        width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: width * 4,
        space: space, bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue),
        provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent)
}

/// The foreground mask (0..1 per pixel, width x height) or nil when Vision finds nothing.
func mask(_ picture: CGImage) -> (CVPixelBuffer, Int)? {
    let handler = VNImageRequestHandler(cgImage: picture, options: [:])
    let request = VNGenerateForegroundInstanceMaskRequest()
    do {
        try handler.perform([request])
        guard let result = request.results?.first, !result.allInstances.isEmpty else { return nil }
        let buffer = try result.generateScaledMaskForImage(forInstances: result.allInstances, from: handler)
        return (buffer, result.allInstances.count)
    } catch {
        FileHandle.standardError.write("vision: \(error)\n".data(using: .utf8)!)
        return nil
    }
}

var n = 0
while let frame = readFrame() {
    guard frame.count == frameBytes else {
        FileHandle.standardError.write("short frame (\(frame.count) of \(frameBytes) bytes)\n".data(using: .utf8)!)
        exit(1)
    }
    var out = frame
    var instances = 0
    let found = image(frame).flatMap(mask)
    out.withUnsafeMutableBytes { (px: UnsafeMutableRawBufferPointer) in
        let p = px.bindMemory(to: UInt8.self)
        guard let (buffer, count) = found else {
            for i in 0..<(width * height) { p[i * 4 + 3] = 0 }
            return
        }
        instances = count
        CVPixelBufferLockBaseAddress(buffer, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
        let mw = CVPixelBufferGetWidth(buffer)
        let mh = CVPixelBufferGetHeight(buffer)
        let row = CVPixelBufferGetBytesPerRow(buffer)
        guard let base = CVPixelBufferGetBaseAddress(buffer) else { return }
        for y in 0..<height {
            let my = min(mh - 1, y * mh / height)
            let line = (base + my * row).assumingMemoryBound(to: Float32.self)
            for x in 0..<width {
                let mx = min(mw - 1, x * mw / width)
                let a = max(0, min(1, line[mx]))
                p[(y * width + x) * 4 + 3] = UInt8((a * 255).rounded())
            }
        }
    }
    output.write(out)
    FileHandle.standardError.write("{\"frame\": \(n), \"instances\": \(instances)}\n".data(using: .utf8)!)
    n += 1
}
