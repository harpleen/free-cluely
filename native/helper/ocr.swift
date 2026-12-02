import CoreGraphics
import Foundation
import ImageIO
import Vision

// Reads the text in a screenshot with macOS's own text recognition (the
// Vision framework). It takes a fraction of a second, where a local model
// takes several seconds to read the same image, and it reads small text
// more reliably than a small model does.

struct OCRLine: Encodable {
  let text: String
  // Position in the image, each from 0 to 1, measured from the top left.
  let x: Double
  let y: Double
  let width: Double
  let height: Double
}

struct OCRResult: Encodable {
  let lines: [OCRLine]
}

func readText(inImageAt path: String) {
  guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
    let image = CGImageSourceCreateImageAtIndex(source, 0, nil)
  else { fail("Could not open the image.") }

  let request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate
  request.usesLanguageCorrection = true
  request.recognitionLanguages = ["en-GB", "en-US"]

  do {
    try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
  } catch {
    fail("Text recognition failed: \(error.localizedDescription)")
  }

  var lines: [OCRLine] = []
  for observation in request.results ?? [] {
    guard let best = observation.topCandidates(1).first else { continue }
    let box = observation.boundingBox // 0 to 1, measured from the bottom left
    lines.append(
      OCRLine(
        text: best.string,
        x: box.minX,
        y: 1 - box.maxY,
        width: box.width,
        height: box.height
      ))
  }
  printJSON(OCRResult(lines: lines))
}
