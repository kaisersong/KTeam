import AVFoundation
import ExpoModulesCore

public final class KTeamVoiceModule: Module {
  private var engine: AVAudioEngine?
  private let speech = AVSpeechSynthesizer()
  private var active: String?
  private var observer: NSObjectProtocol?

  public func definition() -> ModuleDefinition {
    Name("KTeamVoice")
    Events("pcm", "interrupted")

    AsyncFunction("start") { (id: String) in
      self.end()
      do {
        try self.begin(id)
      } catch {
        self.end()
        throw error
      }
    }.runOnQueue(.main)
    AsyncFunction("stop") { (id: String) in
      if self.active == id { self.end() }
    }.runOnQueue(.main)
    AsyncFunction("interrupt") { (id: String) in
      if self.active == id { self.speech.stopSpeaking(at: .immediate) }
    }.runOnQueue(.main)
    AsyncFunction("speak") { (id: String, text: String) in
      guard self.active == id else { return }
      self.speech.stopSpeaking(at: .immediate)
      let line = AVSpeechUtterance(string: text)
      line.voice = AVSpeechSynthesisVoice(language: "zh-CN")
      self.speech.speak(line)
    }.runOnQueue(.main)
    OnAppEntersBackground { self.end() }
    OnDestroy { self.end() }
  }

  private func begin(_ id: String) throws {
    let session = AVAudioSession.sharedInstance()
    guard session.recordPermission == .granted else { throw NSError(domain: "microphone", code: 1) }
    active = id
    try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker, .allowBluetooth])
    try session.setActive(true)
    let audio = AVAudioEngine()
    let input = audio.inputNode
    try input.setVoiceProcessingEnabled(true)
    let source = input.outputFormat(forBus: 0)
    guard source.sampleRate > 0, source.channelCount > 0,
          let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: false),
          let converter = AVAudioConverter(from: source, to: format) else {
      throw NSError(domain: "microphone", code: 2)
    }
    var pending = Data()
    input.installTap(onBus: 0, bufferSize: 1024, format: source) { [weak self] buffer, _ in
      let capacity = AVAudioFrameCount(ceil(Double(buffer.frameLength) * 16000 / source.sampleRate)) + 32
      guard let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return }
      var supplied = false
      var error: NSError?
      let status = converter.convert(to: output, error: &error) { _, flag in
        if supplied { flag.pointee = .noDataNow; return nil }
        supplied = true
        flag.pointee = .haveData
        return buffer
      }
      guard status != .error, let samples = output.int16ChannelData else { return }
      pending.append(Data(bytes: samples[0], count: Int(output.frameLength) * 2))
      while pending.count >= 3200 {
        let pcm = pending.prefix(3200).base64EncodedString()
        pending.removeFirst(3200)
        DispatchQueue.main.async { [weak self] in
          guard let self, self.active == id else { return }
          self.sendEvent("pcm", ["id": id, "pcm": pcm, "playing": self.speech.isSpeaking])
        }
      }
    }
    engine = audio
    observer = NotificationCenter.default.addObserver(forName: AVAudioSession.interruptionNotification,
      object: session, queue: .main) { [weak self] _ in
      guard let self, self.active == id else { return }
      self.end()
      self.sendEvent("interrupted", ["id": id])
    }
    try audio.start()
  }

  private func end() {
    guard active != nil else { return }
    active = nil
    if let observer { NotificationCenter.default.removeObserver(observer) }
    observer = nil
    speech.stopSpeaking(at: .immediate)
    engine?.stop()
    engine?.inputNode.removeTap(onBus: 0)
    engine = nil
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }
}
