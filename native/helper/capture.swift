import AVFoundation
import AudioToolbox
import CoreAudio
import Foundation

// Captures the sound this Mac is playing (everything any app sends to the
// speakers or headphones: the other person on a call) with a Core Audio
// process tap, the same mechanism Chrome uses to share a tab's sound. No
// microphone is opened, what you hear is not changed, and the sound goes
// nowhere but to the recogniser in this process.
//
// macOS asks for permission the first time: "System Audio Recording Only",
// under Privacy & Security > Screen & System Audio Recording. The
// permission belongs to the app that started this helper.

// Exit codes the app looks for.
let exitRestartMe: Int32 = 75  // capture could not be rebuilt in place: start me again
let exitNoPermission: Int32 = 77  // macOS has not allowed system audio recording

private func address(
  _ selector: AudioObjectPropertySelector, scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal
) -> AudioObjectPropertyAddress {
  AudioObjectPropertyAddress(mSelector: selector, mScope: scope, mElement: kAudioObjectPropertyElementMain)
}

private func defaultOutputDevice() -> AudioDeviceID? {
  var device = AudioDeviceID(kAudioObjectUnknown)
  var size = UInt32(MemoryLayout<AudioDeviceID>.size)
  var where_ = address(kAudioHardwarePropertyDefaultOutputDevice)
  let status = AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &where_, 0, nil, &size, &device)
  return status == noErr && device != kAudioObjectUnknown ? device : nil
}

// True when some app has an output device of this Mac running: that is,
// when there could be sound to hear. Any output device, not only the
// default one: a call can play through a headset of its own.
private func outputIsRunning() -> Bool {
  var list = address(kAudioHardwarePropertyDevices)
  var size: UInt32 = 0
  let system = AudioObjectID(kAudioObjectSystemObject)
  guard AudioObjectGetPropertyDataSize(system, &list, 0, nil, &size) == noErr, size > 0 else { return false }
  var devices = [AudioDeviceID](repeating: 0, count: Int(size) / MemoryLayout<AudioDeviceID>.size)
  guard AudioObjectGetPropertyData(system, &list, 0, nil, &size, &devices) == noErr else { return false }
  return devices.contains { device in
    var outputs = address(kAudioDevicePropertyStreams, scope: kAudioObjectPropertyScopeOutput)
    var bytes: UInt32 = 0
    guard AudioObjectGetPropertyDataSize(device, &outputs, 0, nil, &bytes) == noErr, bytes > 0 else { return false }
    var running: UInt32 = 0
    var runningSize = UInt32(MemoryLayout<UInt32>.size)
    var where_ = address(kAudioDevicePropertyDeviceIsRunningSomewhere)
    return AudioObjectGetPropertyData(device, &where_, 0, nil, &runningSize, &running) == noErr && running != 0
  }
}

private func nominalRate(of device: AudioObjectID) -> Double? {
  var rate: Float64 = 0
  var size = UInt32(MemoryLayout<Float64>.size)
  var where_ = address(kAudioDevicePropertyNominalSampleRate)
  return AudioObjectGetPropertyData(device, &where_, 0, nil, &size, &rate) == noErr && rate > 0 ? rate : nil
}

// The rate the Mac's output device is running at, or 0 if it cannot be read.
private func outputRate() -> Double {
  guard let device = defaultOutputDevice() else { return 0 }
  return nominalRate(of: device) ?? 0
}

// The format of the sound a tap produces.
private func tapFormat(of tap: AudioObjectID) -> AudioStreamBasicDescription? {
  var format = AudioStreamBasicDescription()
  var size = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
  var where_ = address(kAudioTapPropertyFormat)
  return AudioObjectGetPropertyData(tap, &where_, 0, nil, &size, &format) == noErr && format.mSampleRate > 0
    ? format : nil
}

// The format of a device's one incoming stream, as it will arrive.
private func deliveredFormat(of device: AudioObjectID) -> AudioStreamBasicDescription? {
  var streamsAddress = address(kAudioDevicePropertyStreams, scope: kAudioObjectPropertyScopeInput)
  var size: UInt32 = 0
  guard AudioObjectGetPropertyDataSize(device, &streamsAddress, 0, nil, &size) == noErr,
    size >= UInt32(MemoryLayout<AudioStreamID>.size)
  else { return nil }
  var streams = [AudioStreamID](repeating: 0, count: Int(size) / MemoryLayout<AudioStreamID>.size)
  guard AudioObjectGetPropertyData(device, &streamsAddress, 0, nil, &size, &streams) == noErr,
    let stream = streams.first
  else { return nil }
  var format = AudioStreamBasicDescription()
  var formatSize = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
  var formatAddress = address(kAudioStreamPropertyVirtualFormat)
  guard AudioObjectGetPropertyData(stream, &formatAddress, 0, nil, &formatSize, &format) == noErr,
    format.mSampleRate > 0
  else { return nil }
  return format
}

private func sameFormat(_ a: AudioStreamBasicDescription, _ b: AudioStreamBasicDescription) -> Bool {
  a.mSampleRate == b.mSampleRate && a.mChannelsPerFrame == b.mChannelsPerFrame
    && a.mFormatFlags == b.mFormatFlags && a.mBitsPerChannel == b.mBitsPerChannel
}

// macOS gives no way to ask whether system audio recording is allowed;
// without it everything succeeds and the sound is all zeros. The one tell,
// which Chrome relies on too: writing a tap's description back to it fails
// when the permission is off.
@available(macOS 14.2, *)
private func tapIsPermitted(_ tapID: AudioObjectID) -> Bool {
  var descriptionAddress = address(kAudioTapPropertyDescription)
  var size = UInt32(MemoryLayout<Unmanaged<CATapDescription>?>.size)
  var reference: Unmanaged<CATapDescription>?
  var status = withUnsafeMutablePointer(to: &reference) {
    AudioObjectGetPropertyData(tapID, &descriptionAddress, 0, nil, &size, $0)
  }
  if status == noErr, let current = reference?.takeRetainedValue() {
    var value: CATapDescription = current
    status = withUnsafePointer(to: &value) {
      AudioObjectSetPropertyData(tapID, &descriptionAddress, 0, nil, size, $0)
    }
  }
  debug("audio", "permission probe returned \(status)")
  return status == noErr
}

// Tells the app that macOS has refused, and leaves. The app shows its own
// message and stops there: it does not try again (see the note on this in
// electron/Listener.ts).
private func leaveRefused() -> Never {
  emit(["type": "error", "code": "permission", "message": "macOS has not allowed system audio recording."])
  exit(exitNoPermission)
}

// One tap, the private device that carries it, and the callback receiving
// its sound, with the three figures the sound conversion was set up for.
// If any of the three changes while the capture is in use, the conversion
// no longer fits the sound and the capture has to be replaced.
private struct Capture {
  var tapID = AudioObjectID(kAudioObjectUnknown)
  var aggregateID = AudioObjectID(kAudioObjectUnknown)
  var procID: AudioDeviceIOProcID?
  var session = 0
  var tap = AudioStreamBasicDescription()  // the tap's format when this was built
  var delivered = AudioStreamBasicDescription()  // the format the conversion reads
  var outputRate = 0.0  // the rate of the Mac's output device then
}

@available(macOS 14.2, *)
final class SystemAudio: @unchecked Sendable {
  private let sampleRate: Double
  private let onSamples: (UnsafeBufferPointer<Int16>) -> Void
  private let onSilence: (Int) -> Void

  // Two queues, kept apart on purpose. Sound arrives on `soundQueue`, and
  // everything handed to the recogniser is handed over from there, so the
  // recogniser only ever hears from one thread. Building and taking down
  // a capture happens on `controlQueue`: stopping a device waits for its
  // sound callback to finish, which must not be the thing doing the
  // stopping.
  private let soundQueue = DispatchQueue(label: "free-cluely.audio.sound", qos: .userInteractive)
  private let controlQueue = DispatchQueue(label: "free-cluely.audio.control")

  // Touched only on controlQueue.
  private var current: Capture?
  private var sessionsMade = 0
  private var listeningForChanges = false
  private var stopped = false
  private var formatRebuilds: [UInt64] = []  // when a change of format last forced a rebuild
  private var probing = true  // the permission can be, and is, checked

  // Touched only on soundQueue, except `session`, which has its own lock.
  private var watchdog: DispatchSourceTimer?
  private var lastSound = DispatchTime.now()
  private var everHeard = false  // a sound other than exact silence has arrived
  private var zeroSince: DispatchTime?
  private var zeroPatience = 15.0  // seconds of exact silence before the capture is replaced
  private var ticks = 0
  private var framesThisSecond = 0  // this and the next are for the debug line only
  private var peakThisSecond: Int16 = 0
  private let sessionLock = NSLock()
  private var session = 0  // the capture whose sound is being listened to

  init(
    sampleRate: Double,
    onSamples: @escaping (UnsafeBufferPointer<Int16>) -> Void,
    onSilence: @escaping (Int) -> Void
  ) {
    self.sampleRate = sampleRate
    self.onSamples = onSamples
    self.onSilence = onSilence
  }

  private var currentSession: Int {
    sessionLock.lock()
    defer { sessionLock.unlock() }
    return session
  }

  // Starts capturing. `onSamples` is called on one queue, in order, with
  // 16-bit samples at `sampleRate`, one channel; `onSilence` on the same
  // queue with a count of frames when macOS delivers nothing for a while,
  // so that a pause in speech is still noticed. Throws with a plain
  // message when it cannot start. `probe` false skips the permission
  // check, for testing the plumbing where permission is not available.
  func start(probe: Bool = true) throws {
    try controlQueue.sync {
      probing = probe
      let capture: Capture
      do {
        capture = try build()
      } catch let failure as HelperError where probe && failure.refused {
        // A step of the build was what macOS refused, instead of letting
        // everything through and delivering silence.
        leaveRefused()
      }
      if probe, !tapIsPermitted(capture.tapID) {
        destroy(capture)
        leaveRefused()
      }
      adopt(capture)
      watchForChanges()
    }
    soundQueue.sync { startWatchdog() }
  }

  func stop() {
    soundQueue.sync {
      watchdog?.cancel()
      watchdog = nil
    }
    controlQueue.sync {
      stopped = true
      if let current { destroy(current) }
      current = nil
    }
  }

  // Builds a tap, the private device that carries it, and the callback
  // that receives its sound, and starts it. Its sound is ignored until it
  // is adopted. On controlQueue.
  private func build() throws -> Capture {
    var capture = Capture()
    do {
      try assemble(&capture)
    } catch var failure as HelperError {
      // Whether it was macOS refusing is asked of the tap in hand. Making
      // another tap to ask with would be a second request to macOS, with
      // its question about the first perhaps still unanswered.
      if capture.tapID != kAudioObjectUnknown, !tapIsPermitted(capture.tapID) { failure.refused = true }
      destroy(capture)
      throw failure
    }
    return capture
  }

  private func assemble(_ capture: inout Capture) throws {
    // A tap on everything every app plays, mixed to one channel. It is not
    // tied to one output device, so a call app set to its own speaker or
    // headset is heard as well.
    let description = CATapDescription(monoGlobalTapButExcludeProcesses: [])
    description.uuid = UUID()
    description.name = "Free Cluely"
    description.isPrivate = true
    description.muteBehavior = .unmuted
    var status = AudioHardwareCreateProcessTap(description, &capture.tapID)
    guard status == noErr, capture.tapID != kAudioObjectUnknown else {
      capture.tapID = AudioObjectID(kAudioObjectUnknown)
      throw HelperError(
        description: "macOS would not create the audio tap (\(status)).",
        refused: status == kAudioDevicePermissionsError)
    }
    guard let tap = tapFormat(of: capture.tapID) else {
      throw HelperError(description: "Could not read the tap's audio format.")
    }
    capture.tap = tap
    capture.outputRate = outputRate()

    // A private device that holds only the tap. Leaving the real output
    // device out of it matters: including it can open that device's
    // microphone and push Bluetooth headphones into headset mode.
    let aggregate: [String: Any] = [
      kAudioAggregateDeviceNameKey: "Free Cluely",
      kAudioAggregateDeviceUIDKey: UUID().uuidString,
      kAudioAggregateDeviceIsPrivateKey: true,
      kAudioAggregateDeviceTapAutoStartKey: false,
      kAudioAggregateDeviceTapListKey: [
        [kAudioSubTapUIDKey: description.uuid.uuidString, kAudioSubTapDriftCompensationKey: true]
      ],
    ]
    status = AudioHardwareCreateAggregateDevice(aggregate as CFDictionary, &capture.aggregateID)
    guard status == noErr else {
      capture.aggregateID = AudioObjectID(kAudioObjectUnknown)
      throw HelperError(description: "macOS would not create the listening device (\(status)).")
    }

    // Ask the device to run at the tap's own rate, then read back the
    // format it will really deliver. The two can differ, and converting
    // from the wrong one gives speech at the wrong speed and pitch, which
    // no recogniser can read. The change of rate is not instant, so the
    // format is read until it shows the rate asked for, for up to a
    // second; after that it is taken as it stands.
    var rate = tap.mSampleRate
    var rateAddress = address(kAudioDevicePropertyNominalSampleRate)
    let asked = AudioObjectSetPropertyData(
      capture.aggregateID, &rateAddress, 0, nil, UInt32(MemoryLayout<Float64>.size), &rate)
    var delivered: AudioStreamBasicDescription?
    let giveUp = DispatchTime.now().uptimeNanoseconds + 1_000_000_000
    while true {
      delivered = deliveredFormat(of: capture.aggregateID)
      if let format = delivered, asked != noErr || format.mSampleRate == rate { break }
      if DispatchTime.now().uptimeNanoseconds >= giveUp { break }
      usleep(20_000)
    }
    if delivered == nil { debug("audio", "the listening device reported no format; using the tap's") }
    capture.delivered = delivered ?? tap
    let reading = capture.delivered
    debug(
      "audio",
      "tap \(tap.mSampleRate) Hz x\(tap.mChannelsPerFrame); delivered \(reading.mSampleRate) Hz x\(reading.mChannelsPerFrame), flags \(reading.mFormatFlags); output device \(capture.outputRate) Hz"
    )

    var source = capture.delivered
    guard let inputFormat = AVAudioFormat(streamDescription: &source),
      let outputFormat = AVAudioFormat(
        commonFormat: .pcmFormatInt16, sampleRate: sampleRate, channels: 1, interleaved: true),
      let converter = AVAudioConverter(from: inputFormat, to: outputFormat)
    else {
      throw HelperError(description: "Could not set up the audio conversion.")
    }
    converter.downmix = capture.delivered.mChannelsPerFrame > 1

    sessionsMade += 1
    let mine = sessionsMade
    capture.session = mine
    let ratio = sampleRate / inputFormat.sampleRate

    status = AudioDeviceCreateIOProcIDWithBlock(&capture.procID, capture.aggregateID, soundQueue) {
      [weak self] _, input, _, _, _ in
      // Sound from a capture that has been replaced, or is not yet the one
      // in use, is ignored.
      guard let self, self.currentSession == mine,
        let inBuffer = AVAudioPCMBuffer(pcmFormat: inputFormat, bufferListNoCopy: input, deallocator: nil),
        inBuffer.frameLength > 0
      else { return }
      let capacity = AVAudioFrameCount(Double(inBuffer.frameLength) * ratio) + 64
      guard let outBuffer = AVAudioPCMBuffer(pcmFormat: outputFormat, frameCapacity: capacity) else { return }
      var given = false
      var failure: NSError?
      _ = converter.convert(to: outBuffer, error: &failure) { _, outStatus in
        if given {
          outStatus.pointee = .noDataNow
          return nil
        }
        given = true
        outStatus.pointee = .haveData
        return inBuffer
      }
      let count = Int(outBuffer.frameLength)
      guard count > 0, let channel = outBuffer.int16ChannelData?[0] else { return }
      let samples = UnsafeBufferPointer(start: channel, count: count)
      let now = DispatchTime.now()
      self.lastSound = now
      if samples.contains(where: { $0 != 0 }) {
        self.everHeard = true
        self.zeroSince = nil
        self.zeroPatience = 15
      } else if self.zeroSince == nil {
        self.zeroSince = now
      }
      if debugging {
        self.framesThisSecond += count
        for sample in samples where sample != Int16.min && abs(sample) > self.peakThisSecond {
          self.peakThisSecond = abs(sample)
        }
      }
      self.onSamples(samples)
    }
    guard status == noErr else {
      capture.procID = nil
      throw HelperError(description: "Could not attach to the listening device (\(status)).")
    }
    // On the first run this is where macOS shows its permission prompt.
    status = AudioDeviceStart(capture.aggregateID, capture.procID)
    guard status == noErr else {
      throw HelperError(description: "The listening device would not start (\(status)).")
    }
  }

  // Makes `capture` the one whose sound is listened to, and takes down the
  // one it replaces. The new one is already running, so no sound is
  // missed in between. On controlQueue.
  private func adopt(_ capture: Capture) {
    let old = current
    current = capture
    sessionLock.lock()
    session = capture.session
    sessionLock.unlock()
    if let old { destroy(old) }
  }

  // Takes a capture down. Safe to call with any part of it missing. On
  // controlQueue.
  private func destroy(_ capture: Capture) {
    if let procID = capture.procID, capture.aggregateID != kAudioObjectUnknown {
      AudioDeviceStop(capture.aggregateID, procID)
      AudioDeviceDestroyIOProcID(capture.aggregateID, procID)
    }
    if capture.aggregateID != kAudioObjectUnknown { AudioHardwareDestroyAggregateDevice(capture.aggregateID) }
    if capture.tapID != kAudioObjectUnknown { AudioHardwareDestroyProcessTap(capture.tapID) }
  }

  // Replaces the capture with a fresh one, keeping the recogniser and what
  // it has heard. If that fails the helper exits and the app starts
  // another. On controlQueue.
  private func rebuild(because reason: String, takingDownFirst: Bool = false) {
    if stopped { return }
    let began = DispatchTime.now().uptimeNanoseconds
    do {
      if takingDownFirst, let old = current {
        current = nil
        destroy(old)
      }
      let fresh = try build()
      // The permission can have been taken away while listening (switched
      // off in System Settings, or reset): then this is a refusal, which
      // the app reports and does not try again. Exit 75 would have it start
      // a new helper, which would ask macOS again.
      if probing, !tapIsPermitted(fresh.tapID) {
        destroy(fresh)
        leaveRefused()
      }
      adopt(fresh)
      debug("audio", "rebuilt in \((DispatchTime.now().uptimeNanoseconds - began) / 1_000_000) ms: \(reason)")
    } catch {
      debug("audio", "rebuild failed (\(reason)): \(error)")
      if probing, (error as? HelperError)?.refused == true { leaveRefused() }
      exit(exitRestartMe)
    }
  }

  // When the Mac's sound moves to another device (headphones plugged in)
  // the tap's format can change under it.
  private func watchForChanges() {
    if listeningForChanges { return }
    listeningForChanges = true
    var defaultOutput = address(kAudioHardwarePropertyDefaultOutputDevice)
    AudioObjectAddPropertyListenerBlock(AudioObjectID(kAudioObjectSystemObject), &defaultOutput, controlQueue) {
      [weak self] _, _ in
      self?.rebuild(because: "the output device changed")
    }
  }

  // The format can also change with the device staying the same: a
  // Bluetooth headset dropping to its lower-quality call mode when a call
  // starts. Nothing announces that reliably, so twice a second the three
  // figures the conversion was built on are read again. On controlQueue.
  private func checkFormat() {
    guard !stopped, let capture = current else { return }
    let tapNow = tapFormat(of: capture.tapID)
    let deliveredNow = deliveredFormat(of: capture.aggregateID)
    let rateNow = outputRate()
    let changed =
      (tapNow.map { !sameFormat($0, capture.tap) } ?? false)
      || (deliveredNow.map { !sameFormat($0, capture.delivered) } ?? false)
      || (rateNow > 0 && capture.outputRate > 0 && rateNow != capture.outputRate)
    guard changed else { return }
    // A format that will not hold still cannot be followed: stop, and let
    // the app start again or say that listening has stopped.
    let now = DispatchTime.now().uptimeNanoseconds
    formatRebuilds = formatRebuilds.filter { now - $0 < 60_000_000_000 }
    if formatRebuilds.count >= 5 {
      debug("audio", "the sound format has changed six times in a minute; giving up")
      exit(exitRestartMe)
    }
    formatRebuilds.append(now)
    rebuild(
      because:
        "the sound format changed (tap \(tapNow?.mSampleRate ?? 0) Hz, delivered \(deliveredNow?.mSampleRate ?? 0) Hz, output device \(rateNow) Hz)"
    )
  }

  // Runs ten times a second on soundQueue. Three jobs. First, some devices
  // deliver nothing at all while nothing is playing: the pause detector
  // counts silence, so it is fed silence for the gap. Second, the format
  // check above. Third, a fault reported on macOS 26 where a tap keeps
  // running but delivers only zeros while sound is plainly playing, until
  // it is replaced: after 15 s of exact zeros, or of nothing delivered at
  // all, with an output device in use, replace it. A call that has simply
  // gone quiet looks the same, so the wait doubles with each replacement,
  // up to a minute, until sound is heard again. The first replacement is
  // running before the old capture is taken down, so a question that
  // starts at that moment loses nothing. The cure reported for the fault,
  // though, was taking the tap down and then making another, so if zeros
  // are still all there is 30 s later, the second replacement is done that
  // way round.
  //
  // A capture that has never delivered a sound is also what one without
  // permission looks like, and replacing it would be a second request to
  // macOS that nobody made, perhaps with its question still unanswered. So
  // it is never replaced; switching Listen off and on again replaces it.
  private func startWatchdog() {
    let timer = DispatchSource.makeTimerSource(queue: soundQueue)
    timer.schedule(deadline: .now() + .milliseconds(300), repeating: .milliseconds(100))
    timer.setEventHandler { [weak self] in
      guard let self else { return }
      let now = DispatchTime.now()
      let starved = Double(now.uptimeNanoseconds - self.lastSound.uptimeNanoseconds) / 1e9 > 0.25
      if starved {
        self.onSilence(Int(self.sampleRate / 10))
        if self.zeroSince == nil { self.zeroSince = now }
      }
      self.ticks += 1
      if self.ticks % 5 == 0 {
        self.controlQueue.async { self.checkFormat() }
      }
      if debugging, self.ticks % 10 == 0 {
        debug(
          "audio",
          "last second: \(self.framesThisSecond) frames from the tap, loudest \(self.peakThisSecond) of 32767\(starved ? ", feeding silence" : "")"
        )
        self.framesThisSecond = 0
        self.peakThisSecond = 0
      }
      if let since = self.zeroSince,
        Double(now.uptimeNanoseconds - since.uptimeNanoseconds) / 1e9 > self.zeroPatience
      {
        let waited = self.zeroPatience
        let heardBefore = self.everHeard
        self.zeroSince = now
        self.controlQueue.async {
          if self.stopped { return }
          guard outputIsRunning(), heardBefore else {
            // Nothing is playing, so silence is all there is to hear, or
            // nothing has ever been heard. Nothing was replaced: keep
            // checking every 15 s.
            self.soundQueue.async { self.zeroPatience = 15 }
            return
          }
          self.rebuild(
            because: "only silence for \(Int(waited)) s while sound is playing", takingDownFirst: waited == 30)
          self.soundQueue.async { self.zeroPatience = min(waited * 2, 60) }
        }
      }
    }
    timer.resume()
    watchdog = timer
  }
}

// `fc-helper listen`: capture the Mac's sound and print what is said.
// Runs until standard input closes (the app going away) or it is told to
// stop.
@available(macOS 26.0, *)
@MainActor
func listenToSystemAudio(_ options: SpeechOptions, probe: Bool) async {
  let recogniser: Recogniser
  do {
    recogniser = try await Recogniser.start(options)
  } catch {
    emit(["type": "error", "message": "\(error)"])
    exit(1)
  }

  let audio = SystemAudio(
    sampleRate: recogniser.sampleRate,
    onSamples: { recogniser.accept($0) },
    onSilence: { recogniser.acceptSilence(frames: $0) }
  )
  do {
    try audio.start(probe: probe)
  } catch {
    emit(["type": "error", "message": "\(error)"])
    exit(1)
  }
  emit(["type": "ready"])

  // Leave cleanly when asked to, so the tap and its device are removed.
  signal(SIGPIPE, SIG_IGN)
  var sources: [DispatchSourceSignal] = []
  for number in [SIGINT, SIGTERM] {
    signal(number, SIG_IGN)
    let source = DispatchSource.makeSignalSource(signal: number, queue: .global())
    source.setEventHandler {
      audio.stop()
      exit(0)
    }
    source.resume()
    sources.append(source)
  }

  // The app keeps this pipe open and never writes to it. When the app
  // goes, however it goes, the pipe closes and so does the helper.
  await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
    DispatchQueue.global().async {
      var scratch = [UInt8](repeating: 0, count: 64)
      while read(STDIN_FILENO, &scratch, scratch.count) > 0 {}
      continuation.resume()
    }
  }
  audio.stop()
  withExtendedLifetime(sources) {}
  exit(0)
}
