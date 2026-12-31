// Reads the text on pages that are only pictures, such as scanned contracts, with the recognition built into macOS.
//   aiteam-read scan.pdf 1,2,5      prints {"1": "…", "2": "…"}
import AppKit
import Foundation
import PDFKit
import Vision

let args = CommandLine.arguments
guard args.count > 2, let doc = PDFDocument(url: URL(fileURLWithPath: args[1])) else { exit(1) }
var out: [String: String] = [:]
for n in args[2].split(separator: ",").compactMap({ Int($0) }) {
  autoreleasepool {
    guard let page = doc.page(at: n - 1) else { return }
    let box = page.bounds(for: .mediaBox)
    let scale = min(3, 3500 / max(box.width, box.height, 1))
    let image = page.thumbnail(of: NSSize(width: box.width * scale, height: box.height * scale), for: .mediaBox)
    var frame = NSRect(origin: .zero, size: image.size)
    guard let picture = image.cgImage(forProposedRect: &frame, context: nil, hints: nil) else { return }
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = true
    request.recognitionLanguages = ["zh-Hans", "en-US"]
    request.automaticallyDetectsLanguage = true
    try? VNImageRequestHandler(cgImage: picture).perform([request])
    out[String(n)] = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: "\n")
  }
}
if let d = try? JSONSerialization.data(withJSONObject: out) { FileHandle.standardOutput.write(d) }
