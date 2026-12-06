// macOS adapter of the recording indicator, with the same protocol as windows.cs:
//   in:  config <key=value lines>, play [translate], armed
//   out: state on|off, done after any recording
// The system reports that the default microphone is in use, not by whom, so only a recording that follows
// the dictation keys counts. The adapter asks about these keys alone and stores nothing.
// Text is UTF-8 Base64. The adapter exits when stdin closes.
import AppKit
import Carbon.HIToolbox
import CoreAudio

func say(_ line: String) {
    FileHandle.standardOutput.write(Data((line + "\n").utf8))
}

func microphoneInUse() -> Bool {
    var device = AudioObjectID(0)
    var size = UInt32(MemoryLayout<AudioObjectID>.size)
    var address = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyDefaultInputDevice,
                                             mScope: kAudioObjectPropertyScopeGlobal,
                                             mElement: kAudioObjectPropertyElementMain)
    guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &device) == noErr else { return false }
    var running = UInt32(0)
    size = UInt32(MemoryLayout<UInt32>.size)
    address.mSelector = kAudioDevicePropertyDeviceIsRunningSomewhere
    return AudioObjectGetPropertyData(device, &address, 0, nil, &size, &running) == noErr && running != 0
}

// A signal is hits "delayMs,hertz,decayMs,level;...": a short soft noise burst rings a damped resonator, as in windows.cs.
func wave(_ signal: String, volume: Double) -> Data {
    let rate = 44100.0
    let hits: [[Double]] = signal.split(separator: ";").map { $0.split(separator: ",").compactMap { Double($0) } }.filter { $0.count == 4 }
    let count = Int((hits.map { $0[0] + $0[2] * 10 }.max() ?? 0) * rate / 1000)
    var samples = [Double](repeating: 0, count: count)
    for hit in hits {
        var ring = [Double](repeating: 0, count: count)
        let first = Int(hit[0] * rate / 1000)
        let burst = Int(rate * 0.002)
        let decay: Double = 1000 / (hit[2] * rate)
        let pull: Double = 2 * exp(-decay) * cos(2 * Double.pi * hit[1] / rate)
        let damping: Double = exp(-2 * decay)
        for i in first..<count {
            var input = 0.0
            if i - first < burst {
                let edge = sin(Double.pi * Double(i - first) / Double(burst))
                input = Double.random(in: -1...1) * edge * edge
            }
            let previous = i > 0 ? ring[i - 1] : 0
            let older = i > 1 ? ring[i - 2] : 0
            ring[i] = input + pull * previous - damping * older
        }
        let peak = ring.map { abs($0) }.max() ?? 1
        for i in first..<count { samples[i] += ring[i] / peak * hit[3] }
    }
    let loudest = samples.map { abs($0) }.max() ?? 1
    let tail = Int(rate * 0.12)
    let size = UInt32((count + tail) * 2)
    var data = Data()
    func text(_ value: String) { data.append(contentsOf: Array(value.utf8)) }
    func word(_ value: UInt16) { withUnsafeBytes(of: value.littleEndian) { data.append(contentsOf: Array($0)) } }
    func long(_ value: UInt32) { withUnsafeBytes(of: value.littleEndian) { data.append(contentsOf: Array($0)) } }
    text("RIFF")
    long(36 + size)
    text("WAVEfmt ")
    long(16)
    word(1)
    word(1)
    long(44100)
    long(88200)
    word(2)
    word(16)
    text("data")
    long(size)
    for sample in samples {
        let level: Double = 32767 * 0.5 * volume * sample / loudest
        word(UInt16(bitPattern: Int16(level)))
    }
    data.append(Data(count: tail * 2))
    return data
}

struct Chord {
    var flags: CGEventFlags = []
    var key: CGKeyCode?

    var isDown: Bool {
        guard let code = key else { return false }
        return CGEventSource.flagsState(.combinedSessionState).contains(flags) && CGEventSource.keyState(.combinedSessionState, key: code)
    }
}

// "option+shift+space" as modifiers and a key. An unknown name means nil: the tray then shows every recording.
func chord(_ binding: String) -> Chord? {
    let letters: [String: Int] = [
        "a": kVK_ANSI_A, "b": kVK_ANSI_B, "c": kVK_ANSI_C, "d": kVK_ANSI_D, "e": kVK_ANSI_E, "f": kVK_ANSI_F,
        "g": kVK_ANSI_G, "h": kVK_ANSI_H, "i": kVK_ANSI_I, "j": kVK_ANSI_J, "k": kVK_ANSI_K, "l": kVK_ANSI_L,
        "m": kVK_ANSI_M, "n": kVK_ANSI_N, "o": kVK_ANSI_O, "p": kVK_ANSI_P, "q": kVK_ANSI_Q, "r": kVK_ANSI_R,
        "s": kVK_ANSI_S, "t": kVK_ANSI_T, "u": kVK_ANSI_U, "v": kVK_ANSI_V, "w": kVK_ANSI_W, "x": kVK_ANSI_X,
        "y": kVK_ANSI_Y, "z": kVK_ANSI_Z, "space": kVK_Space
    ]
    var result = Chord()
    for part in binding.lowercased().split(separator: "+").map(String.init) {
        switch part {
        case "ctrl", "control": result.flags.insert(.maskControl)
        case "alt", "option": result.flags.insert(.maskAlternate)
        case "shift": result.flags.insert(.maskShift)
        case "cmd", "command", "super", "meta": result.flags.insert(.maskCommand)
        default:
            guard let code = letters[part] else { return nil }
            result.key = CGKeyCode(code)
        }
    }
    return result.key == nil ? nil : result
}

final class Indicator {
    let keyMemory = 2.0
    var settings: [String: String] = [:]
    var sounds: [String: NSSound] = [:]
    var translateKeys: Chord?
    var dictateKeys: Chord?
    var timer: Timer?
    var ticks = 0
    var pressed = Date.distantPast
    var translatePressed = Date.distantPast
    var recording = false
    var shown = false

    func command(_ line: String) {
        let parts = line.split(separator: " ").map(String.init)
        guard let name = parts.first else { return }
        if name == "armed" {
            pressed = Date()
            translatePressed = pressed
        } else if name == "play" {
            play(parts.count > 1 ? "translateStart" : "start")
        } else if name == "config" && parts.count == 2 {
            configure(String(decoding: Data(base64Encoded: parts[1]) ?? Data(), as: UTF8.self))
        }
    }

    func configure(_ text: String) {
        settings = [:]
        for line in text.split(separator: "\n") {
            let pair = line.split(separator: "=", maxSplits: 1).map(String.init)
            if pair.count == 2 { settings[pair[0]] = pair[1] }
        }
        sounds = [:]
        let volume = (Double(settings["volume"] ?? "") ?? 0) / 100
        for name in ["start", "stop", "translateStart", "translateStop"] {
            if volume > 0, settings["soundApps"] != nil, let signal = settings[name] {
                sounds[name] = NSSound(data: wave(signal, volume: volume))
            }
        }
        translateKeys = chord(settings["translateKey"] ?? "")
        dictateKeys = chord(settings["dictateKey"] ?? "")
        if timer == nil {
            timer = Timer.scheduledTimer(withTimeInterval: 0.03, repeats: true) { [weak self] _ in self?.tick() }
        }
    }

    func play(_ name: String) {
        sounds[name]?.stop()
        sounds[name]?.play()
    }

    func tick() {
        let now = Date()
        let translating = translateKeys?.isDown ?? false
        let down = translating || (dictateKeys?.isDown ?? false)
        if translating { translatePressed = now }
        if down { pressed = now }
        ticks += 1
        if ticks % 5 != 0 { return }
        let followsKeys = translateKeys == nil || now.timeIntervalSince(pressed) < keyMemory
        let active = microphoneInUse() && (recording || followsKeys)
        if active != recording {
            let was = shown
            let on = active && (translateKeys == nil || now.timeIntervalSince(translatePressed) < keyMemory)
            if on != shown { say("state \(on ? "on" : "off")") }
            shown = on
            if !active { say("done") }
            play(active ? (on ? "translateStart" : "start") : (was ? "translateStop" : "stop"))
            recording = active
        }
    }
}

let application = NSApplication.shared
application.setActivationPolicy(.accessory)
let indicator = Indicator()
DispatchQueue.global().async {
    while let line = readLine() {
        DispatchQueue.main.async { indicator.command(line) }
    }
    DispatchQueue.main.async { application.terminate(nil) }
}
application.run()
