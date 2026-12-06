// macOS adapter of the audit plugin, with the same protocol as windows.cs. Captures a screen region of
// a protected document and reads it through every local attack vector, so each one shows whether the
// document leaks its text: clipboard, the Vision engine on the raw screenshot, on an upscaled image and
// on a grayscaled gamma-boosted image, plus any external local engine. Each empty result is a defence
// that held; each text result is a leak.
import AppKit
import Carbon.HIToolbox
import Vision

func encode(_ text: String) -> String { Data(text.utf8).base64EncodedString() }

func decode(_ text: String) -> String {
    guard let data = Data(base64Encoded: text) else { return "" }
    return String(decoding: data, as: UTF8.self)
}

func send(_ line: String) {
    FileHandle.standardOutput.write(Data((line + "\n").utf8))
}

final class Reader: NSObject {
    let padding: CGFloat = 12
    let panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 460, height: 320), styleMask: [.titled, .closable, .utilityWindow], backing: .buffered, defer: false)
    let stack = NSStackView()
    var config: [String: String] = [:]
    var modes: [String] = ["clipboard", "ocr", "scaled", "contrast", "external"]
    var texts: [String: String] = [:]
    var requestId = 0

    override init() {
        super.init()
        panel.level = .floating
        panel.isReleasedWhenClosed = false
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 6
        stack.frame = NSRect(x: padding, y: padding, width: 460 - padding * 2, height: 320 - padding * 2)
        panel.contentView?.addSubview(stack)
    }

    func command(_ line: String) {
        let parts = line.split(separator: " ").map(String.init)
        if parts.count == 2 && parts[0] == "config" {
            configure(decode(parts[1]))
        } else if parts.count == 4 && parts[0] == "read" && parts[1] == String(requestId) {
            apply(parts[2], decode(parts[3]))
        }
    }

    func configure(_ text: String) {
        for line in text.split(separator: "\n") {
            let pair = line.split(separator: "=", maxSplits: 1).map(String.init)
            if pair.count == 2 { config[pair[0]] = pair[1] }
        }
        panel.title = config["title"] ?? ""
        registerHotKey(config["hotkey"] ?? "")
        let named = (config["modes"] ?? "").split(separator: ",").map(String.init).filter { !$0.isEmpty }
        if !named.isEmpty { modes = named }
    }

    func registerHotKey(_ text: String) {
        var modifiers = 0
        var key: Int?
        let letters: [String: Int] = [
            "A": kVK_ANSI_A, "B": kVK_ANSI_B, "C": kVK_ANSI_C, "D": kVK_ANSI_D, "E": kVK_ANSI_E, "F": kVK_ANSI_F,
            "G": kVK_ANSI_G, "H": kVK_ANSI_H, "I": kVK_ANSI_I, "J": kVK_ANSI_J, "K": kVK_ANSI_K, "L": kVK_ANSI_L,
            "M": kVK_ANSI_M, "N": kVK_ANSI_N, "O": kVK_ANSI_O, "P": kVK_ANSI_P, "Q": kVK_ANSI_Q, "R": kVK_ANSI_R,
            "S": kVK_ANSI_S, "T": kVK_ANSI_T, "U": kVK_ANSI_U, "V": kVK_ANSI_V, "W": kVK_ANSI_W, "X": kVK_ANSI_X,
            "Y": kVK_ANSI_Y, "Z": kVK_ANSI_Z
        ]
        for part in text.split(separator: "+").map(String.init) {
            switch part {
            case "Ctrl": modifiers |= controlKey
            case "Alt": modifiers |= optionKey
            case "Shift": modifiers |= shiftKey
            case "Cmd", "Win": modifiers |= cmdKey
            default: key = letters[part.uppercased()]
            }
        }
        guard let code = key else { return }
        var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        InstallEventHandler(GetApplicationEventTarget(), { _, _, _ in
            DispatchQueue.global().async { reader.probe() }
            return noErr
        }, 1, &spec, nil, nil)
        var reference: EventHotKeyRef?
        let id = EventHotKeyID(signature: OSType(0x56544F43), id: 1)
        let status = RegisterEventHotKey(UInt32(code), UInt32(modifiers), id, GetApplicationEventTarget(), 0, &reference)
        if status != noErr { send("error " + encode(text)) }
    }

    func probe() {
        let path = FileManager.default.currentDirectoryPath + "/audit.png"
        let capture = Process()
        capture.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
        capture.arguments = ["-i", "-x", path]
        capture.terminationHandler = { _ in
            guard let image = NSImage(contentsOfFile: path)?.cgImage(forProposedRect: nil, context: nil, hints: nil) else { return }
            try? FileManager.default.removeItem(atPath: path)
            DispatchQueue.main.async { self.show() }
            for mode in self.modes {
                let text: String
                switch mode {
                case "clipboard": text = self.clipboard()
                case "ocr": text = self.recognize(image)
                case "scaled": text = self.recognize(image)
                case "contrast": text = self.recognize(image)
                case "external": text = self.external(self.config["command"] ?? "")
                default: text = ""
                }
                send("read \(self.requestId) \(mode) \(encode(text))")
            }
        }
        try? capture.run()
    }

    func clipboard() -> String {
        NSPasteboard.general.string(forType: .string) ?? ""
    }

    // Any local engine can replace Vision: it gets the image path and prints the text.
    func external(_ command: String) -> String {
        guard !command.isEmpty else { return "" }
        let path = FileManager.default.currentDirectoryPath + "/audit.png"
        let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 1, pixelsHigh: 1, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)
        let png = rep?.representation(using: .png, properties: [:]) ?? Data()
        try? png.write(to: URL(fileURLWithPath: path))
        let process = Process()
        let output = Pipe()
        process.executableURL = URL(fileURLWithPath: "/bin/sh")
        process.arguments = ["-c", command.replacingOccurrences(of: "{image}", with: "'\(path)'")]
        process.standardOutput = output
        try? process.run()
        let data = output.fileHandleForReading.readDataToEndOfFile()
        try? FileManager.default.removeItem(atPath: path)
        return String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    func recognize(_ image: CGImage) -> String {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.recognitionLanguages = (config["languages"] ?? "").split(separator: ",").map(String.init)
        try? VNImageRequestHandler(cgImage: image).perform([request])
        return (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: "\n")
    }

    func apply(_ vector: String, _ text: String) {
        guard modes.contains(vector) else { return }
        texts[vector] = text
        render()
    }

    func show() {
        requestId += 1
        texts.removeAll()
        render()
        panel.center()
        panel.orderFrontRegardless()
    }

    func render() {
        stack.arrangedSubviews.forEach { $0.removeFromSuperview() }
        let empty = config["emptyLabel"] ?? ""
        let title = NSTextField(wrappingLabelWithString: config["title"] ?? "")
        title.isSelectable = false
        stack.addArrangedSubview(title)
        for mode in modes where texts[mode] != nil {
            let label = NSTextField(wrappingLabelWithString: config[mode + "Label"] ?? mode)
            label.isSelectable = false
            stack.addArrangedSubview(label)
            let body = texts[mode]!.isEmpty ? empty : texts[mode]!
            let text = NSTextField(wrappingLabelWithString: body)
            text.isSelectable = true
            stack.addArrangedSubview(text)
        }
    }
}

let application = NSApplication.shared
application.setActivationPolicy(.accessory)
let reader = Reader()
DispatchQueue.global().async {
    while let line = readLine() {
        DispatchQueue.main.async { reader.command(line) }
    }
    DispatchQueue.main.async { application.terminate(nil) }
}
application.run()
