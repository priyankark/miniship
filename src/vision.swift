import Foundation
import Vision

// Input is a single local screenshot. Report text and centers in unit coordinates.
let request = VNRecognizeTextRequest()
request.recognitionLevel = .fast
request.usesLanguageCorrection = false
let handler = VNImageRequestHandler(url: URL(fileURLWithPath: CommandLine.arguments[1]))
try handler.perform([request])
let rows: [[String: Any]] = (request.results ?? []).compactMap { item in
    guard let result = item.topCandidates(1).first else { return nil }
    return ["text": result.string, "x": item.boundingBox.midX, "y": 1 - item.boundingBox.midY]
}
FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: rows))
