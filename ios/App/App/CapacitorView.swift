// Conteúdo BOALI · Boali & co — Radar SP
import SwiftUI
import Capacitor
import AVFoundation

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        RadarBridgeViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}

/// Registra o plugin de voz do próprio app.
class RadarBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(VoiceAlertPlugin())
    }
}

/// Voz dos avisos, feita para funcionar com o app em segundo plano e a tela bloqueada:
/// usa a sessão de áudio do app (modo `audio` no Info.plist), ativa só enquanto fala,
/// abaixando a música e devolvendo o volume no fim.
@objc(VoiceAlertPlugin)
public class VoiceAlertPlugin: CAPPlugin, CAPBridgedPlugin, AVSpeechSynthesizerDelegate {
    public let identifier = "VoiceAlertPlugin"
    public let jsName = "VoiceAlert"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "speak", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "voices", returnType: CAPPluginReturnPromise)
    ]
    private let synth = AVSpeechSynthesizer()

    override public func load() {
        synth.usesApplicationAudioSession = true
        synth.delegate = self
    }

    @objc func speak(_ call: CAPPluginCall) {
        let text = call.getString("text") ?? ""
        let voiceId = call.getString("voice")
        let flush = call.getBool("flush") ?? false
        let rate = Float(call.getDouble("rate") ?? 1.0)
        DispatchQueue.main.async {
            let session = AVAudioSession.sharedInstance()
            try? session.setCategory(.playback, mode: .voicePrompt, options: [.duckOthers, .interruptSpokenAudioAndMixWithOthers])
            try? session.setActive(true)
            if flush { self.synth.stopSpeaking(at: .immediate) }
            let u = AVSpeechUtterance(string: text)
            if let id = voiceId, let v = AVSpeechSynthesisVoice(identifier: id) { u.voice = v } else { u.voice = AVSpeechSynthesisVoice(language: "pt-BR") }
            u.rate = AVSpeechUtteranceDefaultSpeechRate * rate
            self.synth.speak(u)
            call.resolve()
        }
    }

    @objc func voices(_ call: CAPPluginCall) {
        let list = AVSpeechSynthesisVoice.speechVoices().map { v -> [String: Any] in
            ["id": v.identifier, "name": v.name, "lang": v.language, "quality": v.quality.rawValue]
        }
        call.resolve(["voices": list])
    }

    public func speechSynthesizer(_ s: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) { release() }
    public func speechSynthesizer(_ s: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) { release() }

    private func release() {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
            if !self.synth.isSpeaking {
                try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            }
        }
    }
}
