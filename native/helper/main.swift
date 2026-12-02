import Foundation

// fc-helper: the parts of Free Cluely that need macOS's own frameworks.
// The app starts it as a child process and reads what it prints.
//
//   fc-helper ocr <image file>
//       Prints the text macOS reads in the image, as one JSON object.
//
//   fc-helper listen [--locale en-GB] [--end-silence-ms 600]
//       Captures the sound this Mac is playing and prints what is said,
//       one JSON object per line, until standard input closes.
//
//   fc-helper transcribe [--locale en-GB] [--end-silence-ms 600]
//       The same, with the sound coming in on standard input as raw
//       16-bit samples, 16,000 a second, one channel. For testing.
//
//   fc-helper install-speech [--locale en-GB]
//       Fetches Apple's speech model for the language, if this Mac does
//       not already have it.
//
// Everything here runs on this Mac, and nothing seen or heard is sent
// anywhere. The only use of the network is install-speech, which downloads
// a model from Apple when asked to.

func fail(_ message: String) -> Never {
  FileHandle.standardError.write(Data((message + "\n").utf8))
  exit(1)
}

func printJSON<T: Encodable>(_ value: T) {
  let encoder = JSONEncoder()
  encoder.outputFormatting = [.withoutEscapingSlashes]
  guard let data = try? encoder.encode(value) else { fail("Could not encode the result.") }
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write(Data("\n".utf8))
}

// Reads "--name value" pairs after the command word.
func speechOptions(from arguments: [String]) -> SpeechOptions {
  var options = SpeechOptions()
  var index = 0
  while index + 1 < arguments.count {
    let value = arguments[index + 1]
    switch arguments[index] {
    case "--locale": options.locale = value
    case "--end-silence-ms": options.endSilenceMs = Double(value) ?? options.endSilenceMs
    default: break
    }
    index += 2
  }
  return options
}

let usage =
  "Usage: fc-helper ocr <image file> | fc-helper listen [--locale en-GB] | fc-helper transcribe [--locale en-GB] | fc-helper install-speech [--locale en-GB]"
let arguments = Array(CommandLine.arguments.dropFirst())

switch arguments.first {
case "ocr":
  guard arguments.count == 2 else { fail(usage) }
  readText(inImageAt: arguments[1])
case "listen":
  guard #available(macOS 26.0, *) else {
    emit(["type": "error", "message": "Listening needs macOS 26 or later."])
    exit(1)
  }
  // --no-probe skips the permission check, to test the plumbing from a
  // place where macOS will not give permission. The sound is then silence.
  let rest = Array(arguments.dropFirst())
  await listenToSystemAudio(
    speechOptions(from: rest.filter { $0 != "--no-probe" }), probe: !rest.contains("--no-probe"))
case "transcribe":
  guard #available(macOS 26.0, *) else {
    emit(["type": "error", "message": "Listening needs macOS 26 or later."])
    exit(1)
  }
  await transcribeStandardInput(speechOptions(from: Array(arguments.dropFirst())))
case "install-speech":
  guard #available(macOS 26.0, *) else { fail("Listening needs macOS 26 or later.") }
  await installSpeechModel(speechOptions(from: Array(arguments.dropFirst())))
case "mend":
  // For the tests only: what is made of damaged settled text, given the
  // live text for the same stretch. See "Damaged text" in speech.swift.
  guard arguments.count == 3 else { fail("Usage: fc-helper mend <settled text> <live text>") }
  struct Mended: Encodable {
    let damaged: Bool
    let text: String
  }
  printJSON(Mended(damaged: isDamaged(arguments[1]), text: mended(arguments[1], from: arguments[2])))
default:
  fail(usage)
}
