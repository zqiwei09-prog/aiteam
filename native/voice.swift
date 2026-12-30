// Turns speech into text with the recognition built into macOS. The app starts this small program while the person
// speaks and reads one JSON object from each line. "stop" on standard input ends it.
//   aiteam-voice locales               the languages this Mac can recognise
//   aiteam-voice listen zh-CN          from the microphone
//   aiteam-voice file zh-CN talk.aiff  from a recording
import AVFoundation
import Foundation
import Speech

setvbuf(stdout, nil, _IOLBF, 0)
func say(_ o: [String: Any]) {
  if let d = try? JSONSerialization.data(withJSONObject: o), let s = String(data: d, encoding: .utf8) { print(s) }
}
func fail(_ reason: String) -> Never { say(["error": reason]); exit(1) }

let args = CommandLine.arguments
guard args.count > 1 else { fail("usage") }

if args[1] == "locales" {
  say(["locales": SFSpeechRecognizer.supportedLocales().map { ["id": $0.identifier(.bcp47), "local": SFSpeechRecognizer(locale: $0)?.supportsOnDeviceRecognition ?? false] as [String: Any] }])
  exit(0)
}
guard args.count > 2, let known = SFSpeechRecognizer(locale: Locale(identifier: args[2])) else { fail("language") }

final class Listener {
  let recognizer: SFSpeechRecognizer
  init(_ r: SFSpeechRecognizer) { recognizer = r }
  let engine = AVAudioEngine()
  var request: SFSpeechAudioBufferRecognitionRequest?
  var task: SFSpeechRecognitionTask?
  var done = "" // sentences that are finished
  var current = ""
  var stopping = false
  var quiet = Date()

  func join(_ a: String, _ b: String) -> String {
    guard let x = a.last, let y = b.first else { return a + b }
    let wide = { (c: Character) -> Bool in (c.unicodeScalars.first?.value ?? 0) >= 0x2E80 }
    return wide(x) || wide(y) ? a + b : a + " " + b
  }
  func tell(final: Bool) { say(["text": join(done, current), "final": final]) }

  /** One request lasts about a minute when Apple's servers do the work, so the next one takes over without a gap. */
  func open() {
    let r = SFSpeechAudioBufferRecognitionRequest()
    r.shouldReportPartialResults = true
    r.addsPunctuation = true
    r.requiresOnDeviceRecognition = recognizer.supportsOnDeviceRecognition
    request = r
    task = recognizer.recognitionTask(with: r) { [weak self] result, error in
      guard let self, self.request === r else { return }
      if let result { self.current = result.bestTranscription.formattedString; self.tell(final: false) }
      if error != nil || result?.isFinal == true {
        self.done = self.join(self.done, self.current)
        self.current = ""
        if self.stopping { self.end() } else { self.open() }
      }
    }
  }
  func end() { tell(final: true); exit(0) }

  func start() {
    let input = engine.inputNode
    let format = input.outputFormat(forBus: 0)
    guard format.sampleRate > 0 else { fail("microphone") }
    var last = Date.distantPast
    input.installTap(onBus: 0, bufferSize: 2048, format: format) { [weak self] buffer, _ in
      self?.request?.append(buffer)
      guard let data = buffer.floatChannelData?[0], Date().timeIntervalSince(last) > 0.08 else { return }
      last = Date()
      var sum: Float = 0
      for i in 0..<Int(buffer.frameLength) { sum += data[i] * data[i] }
      say(["level": min(1, Double(sqrt(sum / Float(max(1, buffer.frameLength)))) * 9)])
    }
    open()
    engine.prepare()
    do { try engine.start() } catch { fail("microphone") }
    say(["state": "listening", "local": recognizer.supportsOnDeviceRecognition])
  }
  func stop() {
    guard !stopping else { return }
    stopping = true
    engine.stop()
    engine.inputNode.removeTap(onBus: 0)
    request?.endAudio()
    DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) { self.done = self.join(self.done, self.current); self.current = ""; self.end() }
  }
}

let recognizer: SFSpeechRecognizer = known
let listener = Listener(recognizer)
func allowed(_ then: @escaping () -> Void) {
  SFSpeechRecognizer.requestAuthorization { status in
    DispatchQueue.main.async {
      guard status == .authorized else { fail("speech-denied") }
      guard recognizer.isAvailable else { fail("unavailable") }
      then()
    }
  }
}

switch args[1] {
case "listen":
  allowed {
    AVCaptureDevice.requestAccess(for: .audio) { ok in
      DispatchQueue.main.async { if ok { listener.start() } else { fail("microphone-denied") } }
    }
  }
  DispatchQueue.global().async {
    while let line = readLine() { if line == "stop" { break } }
    DispatchQueue.main.async { listener.stop() }
  }
case "file":
  guard args.count > 3 else { fail("usage") }
  allowed {
    let r = SFSpeechURLRecognitionRequest(url: URL(fileURLWithPath: args[3]))
    r.shouldReportPartialResults = false
    r.addsPunctuation = true
    r.requiresOnDeviceRecognition = recognizer.supportsOnDeviceRecognition
    recognizer.recognitionTask(with: r) { result, error in
      if let result, result.isFinal { say(["text": result.bestTranscription.formattedString, "final": true]); exit(0) }
      if let error { fail(error.localizedDescription) }
    }
  }
default: fail("usage")
}
dispatchMain()
