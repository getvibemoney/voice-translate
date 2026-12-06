// macOS adapter of the conversation mode: offline system voices read the text aloud.
//   in:  say <language code> <text>
//   out: novoice <language code>
// Text is UTF-8 Base64. The adapter exits when stdin closes.
import AVFoundation

let speaker = AVSpeechSynthesizer()

func say(_ language: String, _ text: String) {
    guard let voice = AVSpeechSynthesisVoice.speechVoices().first(where: { $0.language.hasPrefix(language) }) else {
        print("novoice \(language)")
        fflush(stdout)
        return
    }
    let utterance = AVSpeechUtterance(string: text)
    utterance.voice = voice
    speaker.stopSpeaking(at: .immediate)
    speaker.speak(utterance)
}

DispatchQueue.global().async {
    while let line = readLine() {
        let parts = line.split(separator: " ").map(String.init)
        guard parts.count == 3, parts[0] == "say" else { continue }
        let text = String(decoding: Data(base64Encoded: parts[2]) ?? Data(), as: UTF8.self)
        DispatchQueue.main.async { say(parts[1], text) }
    }
    exit(0)
}
dispatchMain()
