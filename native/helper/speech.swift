import AVFoundation
import CoreMedia
import Foundation
import Speech
import os

// Turns speech into text with the recogniser built into macOS 26
// (SpeechAnalyzer and SpeechTranscriber). It runs on this Mac and needs no
// permission, and nothing it hears leaves the Mac.
//
// The recogniser needs Apple's speech model for the language. macOS keeps
// that model for the whole Mac, and on most Macs English is already
// there. Where it is not, listening stops and says so: fetching it from
// Apple is a download, and this app makes no network contact that was not
// asked for. `fc-helper install-speech` is the asking.
//
// What the helper prints while listening, one JSON object per line:
//   {"type":"ready"}                 the recogniser is loaded and hearing
//   {"type":"partial","text":"..."}  what is being said now; replaces the last partial
//   {"type":"final","text":"..."}    a stretch of speech it has settled on; replaces the partial
//   {"type":"pause"}                 the speaker has stopped, and the text so far covers all they said
//   {"type":"error","message":"..."} it cannot go on (with "code":"permission" when macOS refused)
//
// How the recogniser behaves, measured on macOS 26.6, because the rest of
// this file is built on it:
//
// - It sends "live" text for what is being said, in a burst once for each
//   second of sound, and "settled" text for a stretch once it has made up
//   its mind.
// - The live text runs up to 0.3 s behind the voice ("What is your
//   biggest weak"), and has no closing full stop or question mark.
// - Left alone it settles a stretch one to two seconds after the speaker
//   stops, and the settled text has the last word and the punctuation.
// - It can be told to settle at once (SpeechAnalyzer.finalize). That is
//   not done here: afterwards its settled text for the next stretch comes
//   back damaged, opening with stray punctuation and with words missing
//   or wrong (",... you choose that subject over the others who?" for
//   "And why did you choose that subject over the others?").
//
// So when the speaker has been silent for 0.6 s, the helper hands the
// recogniser two more seconds of silence in one go (see hurry). The
// recogniser then does at once what it would have done had the speaker
// stayed silent that long: it completes its live text and settles the
// stretch, question mark and all. "pause" is printed after that text,
// about three quarters of a second after the last word. If the speaker
// carries straight on, nothing is lost: their words follow the silence.

private let outputLock = NSLock()

func emit(_ object: [String: Any]) {
  guard JSONSerialization.isValidJSONObject(object),
    var data = try? JSONSerialization.data(withJSONObject: object)
  else { return }
  data.append(0x0A)
  outputLock.lock()
  FileHandle.standardOutput.write(data)
  outputLock.unlock()
}

// With FC_HELPER_DEBUG set, what the helper is doing is written to
// standard error, one line at a time, for finding faults.
let debugging = ProcessInfo.processInfo.environment["FC_HELPER_DEBUG"] != nil
private let began = DispatchTime.now().uptimeNanoseconds
func debug(_ part: String, _ message: @autoclosure () -> String) {
  guard debugging else { return }
  // Read `began` first: it is set the first time it is read, and must not
  // come out later than the time it is taken away from.
  let start = began
  let ms = (DispatchTime.now().uptimeNanoseconds &- start) / 1_000_000
  FileHandle.standardError.write(Data("[\(part) \(ms) ms] \(message())\n".utf8))
}

struct HelperError: Error, CustomStringConvertible {
  let description: String
  var refused = false  // it was macOS saying no, for want of permission
}

struct SpeechOptions {
  var locale = "en-GB"
  // Silence after speech that counts as the speaker having stopped. Part
  // of every answer's wait, so kept short.
  var endSilenceMs = 600.0
  // Sound needed before speech counts as started, so a click does not.
  let minSpeechMs = 200.0
  // The quietest level treated as a voice, as a fraction of full scale.
  let voiceLevel = 0.008
  // Silence handed to the recogniser when the speaker stops, to have it
  // settle at once. It has to carry the recogniser past two of its
  // once-a-second bursts: the first completes the live text, the second
  // settles it.
  let hurryMs = 2000.0
}

// MARK: - Damaged text

// Settled text that opens with sentence punctuation is damaged (see the
// note at the top). With nothing forcing the recogniser it has not been
// seen, but if it does turn up it is repaired here, not passed on.

func hasWords(_ text: String) -> Bool {
  text.unicodeScalars.contains { CharacterSet.alphanumerics.contains($0) }
}

func isDamaged(_ text: String) -> Bool {
  guard let first = text.trimmingCharacters(in: .whitespacesAndNewlines).first else { return false }
  return ",.;:!?…".contains(first)
}

private func isWordCharacter(_ character: Character) -> Bool {
  character.isLetter || character.isNumber || character == "'" || character == "’"
}

// The words of a text as they are compared: lower case, no punctuation.
private func plainWords(_ text: String) -> [String] {
  text.lowercased().split(whereSeparator: { !isWordCharacter($0) }).map(String.init)
}

// The start of `text` up to, but not including, its word number `count`.
private func opening(of text: String, words count: Int) -> String {
  var seen = 0
  var inWord = false
  for index in text.indices {
    let isWord = isWordCharacter(text[index])
    if isWord, !inWord {
      if seen == count { return String(text[..<index]) }
      seen += 1
    }
    inWord = isWord
  }
  return text
}

// Makes the best of damaged settled text: the stray opening is taken off,
// and if opening words are missing they are put back from the live text
// for the same stretch.
func mended(_ settled: String, from live: String) -> String {
  var text = String(settled.drop(while: { !isWordCharacter($0) }))
  let mine = plainWords(text)
  let theirs = plainWords(live)
  if mine.count >= 3, theirs.count > 3, Array(theirs.prefix(2)) != Array(mine.prefix(2)) {
    let key = Array(mine.prefix(3))
    let furthest = min(theirs.count - 3, 15)
    if furthest >= 1, let lost = (1...furthest).first(where: { Array(theirs[$0..<($0 + 3)]) == key }) {
      text = opening(of: live.trimmingCharacters(in: .whitespacesAndNewlines), words: lost) + text
    }
  }
  if let first = text.first, first.isLowercase { text = first.uppercased() + text.dropFirst() }
  return text
}

// MARK: - What has been heard

// The text the recogniser has sent, and the one place the helper's
// "partial", "final" and "pause" lines are printed from, so that they
// leave in the order things happened. Two things act on it: the loop that
// reads the recogniser's results, and the pause detector.
private actor Heard {
  private var draft = ""  // the latest live text that no settled text has replaced
  private var draftStart = 0.0  // where in the sound that text begins, in seconds
  private var covered = 0.0  // how far into the sound the recogniser's text reaches
  private var settledThrough = 0.0  // seconds of sound whose text has been printed as final
  // Where the speaker last stopped: the last sound of their voice, and
  // the moment, 0.6 s later, when the silence was long enough to count.
  private var stop: (frame: Int64, time: Double, noticed: Double)?
  private var waiting = false  // "pause" has not been printed for that stop yet
  // What was said up to that stop has been settled, or there was nothing
  // to settle (a cough or a chime counted as speech).
  private var stopSettled = false
  private(set) var ending = false  // no more sound is coming, so the results are meant to end
  private let spokeAt: OSAllocatedUnfairLock<Int64>  // the frame at which speech last began

  init(spokeAt: OSAllocatedUnfairLock<Int64>) {
    self.spokeAt = spokeAt
  }

  func end() {
    ending = true
  }

  private func printFinal(_ text: String) {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if hasWords(trimmed) { emit(["type": "final", "text": trimmed]) }
  }

  // Nobody has started speaking since the speaker last stopped.
  private var stillSilent: Bool {
    guard let stop else { return false }
    return spokeAt.withLock { $0 } <= stop.frame
  }

  // Prints "pause" in a moment. The recogniser's text arrives as a burst
  // of results a millisecond or two apart, each a word longer than the
  // last, and the pause has to follow the last of them, not the first.
  // Each call takes the place of the one before.
  private var pauseTicket = 0
  private func pauseSoon(afterMs delay: Int = 40) {
    pauseTicket += 1
    let mine = pauseTicket
    Task {
      try? await Task.sleep(for: .milliseconds(delay))
      self.pauseNow(ifStill: mine)
    }
  }

  private func pauseNow(ifStill mine: Int) {
    guard mine == pauseTicket, stillSilent else { return }
    emit(["type": "pause"])
  }

  // Live text: what is being said now, for the sound from `start` to `end`.
  func live(_ text: String, start: Double, end: Double) {
    // Live text for a stretch that begins later than the one in hand means
    // the recogniser has moved on. If the earlier live text is still
    // standing, nothing came to replace it, and it is as final as it will
    // ever be.
    if start.isFinite, start > draftStart + 0.05, hasWords(draft) {
      printFinal(draft)
      settledThrough = max(settledThrough, start)
    }
    let changed = text != draft
    draft = text
    if start.isFinite { draftStart = start }
    if end.isFinite { covered = max(covered, end) }
    emit(["type": "partial", "text": text])
    afterText(changed: changed, settledTo: nil)
  }

  // Settled text for the stretch from `start` to `end`.
  func settled(_ text: String, start: Double, end: Double) {
    // The recogniser now and then settles a stretch a second time.
    if end.isFinite, end <= settledThrough + 0.05 { return }
    if hasWords(text), !isDamaged(text) {
      printFinal(text)
    } else if hasWords(text) {
      debug("speech", "settled text damaged; mending it")
      let live = draft.trimmingCharacters(in: .whitespacesAndNewlines)
      let sameStretch = hasWords(live) && (!start.isFinite || abs(start - draftStart) < 0.06)
      printFinal(mended(text, from: sameStretch ? live : ""))
    } else {
      // Nothing but punctuation. Leave the live text standing: it is
      // printed as final when the recogniser moves on.
      return
    }
    draft = ""
    if end.isFinite {
      settledThrough = max(settledThrough, end)
      covered = max(covered, end)
    }
    afterText(changed: true, settledTo: end)
    if stop != nil, !waiting { stopSettled = true }
  }

  // The speaker's voice was last heard at `time`, and at `noticed` they
  // had been silent long enough to count as having stopped. The
  // recogniser has just been handed more silence, and its text for what
  // they said is on its way: "pause" is printed after it.
  func speakerStopped(frame: Int64, time: Double, noticed: Double) {
    stop = (frame, time, noticed)
    stopSettled = false
    // Now and then the recogniser has settled their last words already,
    // and has nothing more to send.
    if !hasWords(draft), settledThrough >= time - 0.5 {
      waiting = false
      stopSettled = true
      pauseSoon()
    } else {
      waiting = true
    }
  }

  // Text has just been printed. Decides whether "pause" should follow it.
  private func afterText(changed: Bool, settledTo end: Double?) {
    guard let stop else { return }
    guard stillSilent else {
      // They are speaking again: this stop was a breath, and the next one
      // will be reported instead.
      waiting = false
      return
    }
    if waiting {
      // Text that reaches past the moment the stop was noticed was made
      // with the extra silence, so it has everything they said. So has
      // settled text for the stretch they stopped on, though its own
      // range ends where the voice did.
      let settledIt = end.map { $0.isFinite && $0 >= stop.time - 0.5 } ?? false
      guard settledIt || covered > stop.noticed + 0.05 else { return }
      waiting = false
    } else if !changed || (end == nil && (stopSettled || settledThrough >= stop.time - 0.5)) {
      // "pause" has been printed for this stop, and nothing is new; or
      // what they said up to it has been settled (or there was nothing to
      // settle), so this live text is somebody speaking again, too quietly
      // for the pause detector. Where they stop cannot be told from here:
      // the app's own timer tells.
      return
    }
    // Either the text for this stop has arrived, or it has changed since
    // "pause" was printed and the app should look again. Settled text is
    // the last word on a stretch: "pause" follows it at once. Live text
    // is normally followed within a few hundredths of a second by the
    // settled text, with its punctuation, so it is given a little longer
    // before "pause" is printed on the live text alone.
    pauseSoon(afterMs: end == nil ? 150 : 40)
  }

  // No text covering the stop has come in good time (the recogniser is
  // busy or behind). Report the pause with the text as it stands.
  func giveUpWaiting(forStopAt frame: Int64) {
    guard let stop, stop.frame == frame, waiting else { return }
    waiting = false
    // No words came for it at all: the sound that ended there was not
    // speech the recogniser could read, and there is nothing to settle.
    if !hasWords(draft) { stopSettled = true }
    pauseSoon()
  }

  // No more sound is coming and the recogniser has finished: whatever
  // live text still stands is final.
  func finish() {
    printFinal(draft)
    draft = ""
    emit(["type": "pause"])
  }
}

// MARK: - The recogniser

@available(macOS 26.0, *)
final class Recogniser: @unchecked Sendable {
  private let options: SpeechOptions
  private let analyzer: SpeechAnalyzer
  private let format: AVAudioFormat
  private let feed: AsyncStream<AnalyzerInput>.Continuation
  private let heard: Heard
  private var results: Task<Void, Never>?

  // Used only from the one thread that calls accept(): the audio source.
  private let chunkFrames: Int
  private var pending: [Int16] = []
  private var framesFed: Int64 = 0
  private var voicedMs = 0.0
  private var lastVoiceFrame: Int64 = 0
  private var speaking = false
  private var recentLevels: [Double] = []  // the last ten seconds, one figure per 100 ms

  // The frame at which speech last began, for readers on other threads.
  private let spokeAt = OSAllocatedUnfairLock(initialState: Int64(0))

  let sampleRate: Double

  // Loads the recogniser. Takes a second or two the first time. On the
  // main actor because several people who have shipped this recogniser
  // report crashes when it is started anywhere else.
  @MainActor
  static func start(_ options: SpeechOptions, mayDownload: Bool = false) async throws -> Recogniser {
    guard SpeechTranscriber.isAvailable else {
      throw HelperError(description: "This Mac's speech recogniser is not available.")
    }
    // Apple's guidance: take the locale from the supported list.
    guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: options.locale)) else {
      throw HelperError(description: "The speech recogniser does not support \(options.locale).")
    }
    // volatileResults gives text while the person is still speaking;
    // fastResults brings the first of it after about a second, not four.
    let transcriber = SpeechTranscriber(
      locale: locale,
      transcriptionOptions: [],
      reportingOptions: [.volatileResults, .fastResults],
      attributeOptions: [.audioTimeRange]
    )
    let modules: [any SpeechModule] = [transcriber]

    // The language model is shared by the whole Mac and lent to each app
    // that reserves it. Reserve only when needed, and never release what
    // other apps hold. Asking for it is now and then cancelled by the
    // system for no fault of ours, so it is tried three times.
    // Whether the model's files are already on this Mac. If they are,
    // "installing" below only sets them aside for this app, with no
    // download. If they are not, it would fetch them from Apple, and that
    // is done only when asked for (see the note at the top of this file).
    let onThisMac = await SpeechTranscriber.installedLocales.contains {
      $0.identifier(.bcp47) == locale.identifier(.bcp47)
    }
    let reserved = await AssetInventory.reservedLocales
    if !reserved.contains(where: { $0.identifier(.bcp47) == locale.identifier(.bcp47) }) {
      try await AssetInventory.reserve(locale: locale)
    }
    var attempts = 0
    while true {
      do {
        // Nil when the model is ready for this app already.
        if let request = try await AssetInventory.assetInstallationRequest(supporting: modules) {
          guard onThisMac || mayDownload else {
            let me = Bundle.main.executablePath ?? CommandLine.arguments[0]
            throw HelperError(
              description:
                "Apple's speech model for \(options.locale) is not on this Mac yet. To fetch it from Apple (about 140 MB, once), run this in Terminal, then press Listen again: \"\(me)\" install-speech --locale \(options.locale)"
            )
          }
          try await request.downloadAndInstall()
        }
        break
      } catch is CancellationError where attempts < 2 {
        attempts += 1
      }
    }
    guard await AssetInventory.status(forModules: modules) == .installed else {
      throw HelperError(
        description: "The speech model for \(options.locale) is not installed on this Mac. Connect to the internet once and try again.")
    }

    guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: modules) else {
      throw HelperError(description: "The speech recogniser offered no audio format.")
    }
    guard format.commonFormat == .pcmFormatInt16, format.channelCount == 1 else {
      throw HelperError(description: "The speech recogniser wants an audio format this helper does not produce: \(format).")
    }

    let analyzer = SpeechAnalyzer(
      modules: modules,
      options: SpeechAnalyzer.Options(priority: .userInitiated, modelRetention: .processLifetime)
    )
    try await analyzer.prepareToAnalyze(in: format)
    // If the recogniser ever falls behind, keep the newest five seconds of
    // sound and let the oldest go, instead of growing without limit.
    let (inputs, feed) = AsyncStream.makeStream(of: AnalyzerInput.self, bufferingPolicy: .bufferingNewest(50))

    let recogniser = Recogniser(options: options, analyzer: analyzer, format: format, feed: feed)
    // Start reading results before any sound goes in.
    recogniser.listen(to: transcriber)
    do {
      try await analyzer.start(inputSequence: inputs)
    } catch {
      // The results end with it. That is not the recogniser stopping part
      // way, and the fault is the caller's to report.
      await recogniser.heard.end()
      throw error
    }
    return recogniser
  }

  private init(
    options: SpeechOptions, analyzer: SpeechAnalyzer, format: AVAudioFormat,
    feed: AsyncStream<AnalyzerInput>.Continuation
  ) {
    self.options = options
    self.analyzer = analyzer
    self.format = format
    self.feed = feed
    self.heard = Heard(spokeAt: spokeAt)
    self.sampleRate = format.sampleRate
    self.chunkFrames = Int(format.sampleRate / 10)  // 100 ms
  }

  private func listen(to transcriber: SpeechTranscriber) {
    let heard = self.heard
    results = Task {
      var fault = "The speech recogniser stopped."
      do {
        for try await result in transcriber.results {
          let text = String(result.text.characters)
          let start = result.range.start.seconds
          let end = result.range.end.seconds
          debug("speech", "\(result.isFinal ? "settled" : "live   ") \(start) to \(end): \(text)")
          if result.isFinal {
            await heard.settled(text, start: start, end: end)
          } else {
            await heard.live(text, start: start, end: end)
          }
        }
      } catch {
        fault = "The speech recogniser stopped: \(error.localizedDescription)"
      }
      // The results end when no more sound is coming. Ending at any other
      // time means nothing more will be heard by this recogniser: say so
      // and leave with the code that has the app start a fresh helper
      // (a few times at most), instead of staying on and deaf.
      if await heard.ending { return }
      emit(["type": "error", "message": fault])
      exit(exitRestartMe)
    }
  }

  // Takes sound as 16-bit samples at `sampleRate`, one channel, in order.
  // Must always be called from the same thread.
  func accept(_ samples: UnsafeBufferPointer<Int16>) {
    pending.append(contentsOf: samples)
    var offset = 0
    while pending.count - offset >= chunkFrames {
      take(pending[offset..<(offset + chunkFrames)])
      offset += chunkFrames
    }
    if offset > 0 { pending.removeFirst(offset) }
  }

  // Stands in for sound when the source sends nothing, so that a pause is
  // still noticed. Call from the same thread as accept().
  func acceptSilence(frames: Int) {
    let quiet = [Int16](repeating: 0, count: frames)
    quiet.withUnsafeBufferPointer { accept($0) }
  }

  private func take(_ chunk: ArraySlice<Int16>) {
    guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(chunkFrames)),
      let channel = buffer.int16ChannelData?[0]
    else { return }
    buffer.frameLength = AVAudioFrameCount(chunkFrames)
    var sumSquares = 0.0
    var index = 0
    for sample in chunk {
      channel[index] = sample
      let value = Double(sample) / 32768.0
      sumSquares += value * value
      index += 1
    }
    // Each piece of sound is handed over with its place in time. Were a
    // piece ever dropped (see bufferingNewest above), the recogniser's
    // clock would otherwise slip behind this one, and the times it gives
    // for its text would no longer match the pause detector's.
    feed.yield(
      AnalyzerInput(buffer: buffer, bufferStartTime: CMTime(value: framesFed, timescale: CMTimeScale(sampleRate))))
    framesFed += Int64(chunkFrames)

    // The pause detector. A voice is sound above a set level. On a call
    // with a steady background hum the level is raised to three times the
    // quietest moment of the last ten seconds, but never beyond two and a
    // half times the set level: speech on a call is far louder than that,
    // and a detector that chased the quiet gaps between words would start
    // calling soft syllables silence. If the background is louder still,
    // no pause is found here and the app falls back on its own timer.
    let level = (sumSquares / Double(chunkFrames)).squareRoot()
    recentLevels.append(level)
    if recentLevels.count > 100 { recentLevels.removeFirst() }
    let quietest = recentLevels.min() ?? 0
    let isVoice = level >= min(max(options.voiceLevel, quietest * 3), options.voiceLevel * 2.5)
    let chunkMs = Double(chunkFrames) / sampleRate * 1000
    if isVoice {
      voicedMs += chunkMs
      lastVoiceFrame = framesFed
      if !speaking, voicedMs >= options.minSpeechMs {
        speaking = true
        let frame = framesFed
        spokeAt.withLock { $0 = frame }
      }
    } else {
      if !speaking { voicedMs = 0 }
      let silentMs = Double(framesFed - lastVoiceFrame) / sampleRate * 1000
      if speaking, silentMs >= options.endSilenceMs {
        speaking = false
        voicedMs = 0
        let frame = lastVoiceFrame
        let noticed = framesFed
        hurry()
        Task { await self.speakerStopped(atFrame: frame, noticedAtFrame: noticed) }
      }
    }
  }

  // Hands the recogniser a stretch of silence in one go. It has no notion
  // of the time on the clock, only of the sound it is given, so to it the
  // speaker has now been silent for that much longer, and it does at once
  // what it would otherwise take a second or two to do: completes its
  // live text and settles the stretch. Whatever is said next follows the
  // silence in order, so nothing is lost if the speaker carries on.
  private func hurry() {
    let frames = Int(sampleRate * options.hurryMs / 1000)
    guard frames > 0,
      let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames)),
      let channel = buffer.int16ChannelData?[0]
    else { return }
    buffer.frameLength = AVAudioFrameCount(frames)
    channel.update(repeating: 0, count: frames)
    feed.yield(
      AnalyzerInput(buffer: buffer, bufferStartTime: CMTime(value: framesFed, timescale: CMTimeScale(sampleRate))))
    framesFed += Int64(frames)
  }

  // The speaker's voice was last heard at `frame`, and they have been
  // silent long enough since to count as having stopped.
  private func speakerStopped(atFrame frame: Int64, noticedAtFrame noticed: Int64) async {
    let time = Double(frame) / sampleRate
    debug("speech", "speaker stopped; voice last heard at \(time) s of sound")
    await heard.speakerStopped(frame: frame, time: time, noticed: Double(noticed) / sampleRate)
    // The text normally follows within a tenth of a second. If the
    // recogniser is busy or behind, do not hold the answer up for it.
    try? await Task.sleep(for: .milliseconds(700))
    await heard.giveUpWaiting(forStopAt: frame)
  }

  // No more sound is coming: let the recogniser finish what it has.
  func finish() async {
    await heard.end()
    feed.finish()
    try? await analyzer.finalizeAndFinishThroughEndOfInput()
    await results?.value
    await heard.finish()
  }
}

// `fc-helper install-speech`: fetches Apple's speech model for the
// language if this Mac does not have it. The one command here that may
// use the network, and only to download that model from Apple.
@available(macOS 26.0, *)
@MainActor
func installSpeechModel(_ options: SpeechOptions) async {
  do {
    // Held until the end: letting go of it ends its results, which it
    // would report as the recogniser having stopped.
    let recogniser = try await Recogniser.start(options, mayDownload: true)
    withExtendedLifetime(recogniser) {
      print("The speech model for \(options.locale) is ready.")
      exit(0)
    }
  } catch {
    fail("\(error)")
  }
}

// `fc-helper transcribe`: speech arrives on standard input as raw 16-bit
// little-endian samples, 16,000 a second, one channel. Used to test the
// recogniser with a sound file and no capture; see scripts/test-listen.mjs.
@available(macOS 26.0, *)
@MainActor
func transcribeStandardInput(_ options: SpeechOptions) async {
  do {
    let recogniser = try await Recogniser.start(options)
    emit(["type": "ready"])
    await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
      let reader = Thread {
        var scratch = [UInt8](repeating: 0, count: 16384)
        var carry: UInt8?
        while true {
          let count = read(STDIN_FILENO, &scratch, scratch.count)
          if count <= 0 { break }
          var bytes = [UInt8]()
          bytes.reserveCapacity(count + 1)
          if let first = carry { bytes.append(first) }
          bytes.append(contentsOf: scratch[0..<count])
          carry = bytes.count % 2 == 1 ? bytes.removeLast() : nil
          bytes.withUnsafeBytes { raw in
            recogniser.accept(raw.bindMemory(to: Int16.self))
          }
        }
        continuation.resume()
      }
      reader.stackSize = 1 << 20
      reader.start()
    }
    await recogniser.finish()
  } catch {
    emit(["type": "error", "message": "\(error)"])
    exit(1)
  }
}
