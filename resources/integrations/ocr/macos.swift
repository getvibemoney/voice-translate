// macOS adapter of the OCR plugin, with the same protocol as windows.cs. Reads a screen region with the
// Vision model, offline. macOS asks for the Screen Recording permission on the first capture.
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
    let source = NSTextField(wrappingLabelWithString: "")
    let translation = NSTextField(wrappingLabelWithString: "")
    var copySource: NSButton!
    var copyTranslation: NSButton!
    var config: [String: String] = [:]
    var requestId = 0

    override init() {
        super.init()
        copySource = NSButton(title: "", target: self, action: #selector(copySourceText))
        copyTranslation = NSButton(title: "", target: self, action: #selector(copyTranslationText))
        panel.level = .floating
        panel.isReleasedWhenClosed = false
        let width = 460 - padding * 2
        source.frame = NSRect(x: padding, y: 180, width: width, height: 125)
        translation.frame = NSRect(x: padding, y: 50, width: width, height: 125)
        source.isSelectable = true
        translation.isSelectable = true
        copySource.frame = NSRect(x: padding, y: 12, width: width / 2 - 4, height: 28)
        copyTranslation.frame = NSRect(x: padding + width / 2 + 4, y: 12, width: width / 2 - 4, height: 28)
        for view in [source, translation, copySource!, copyTranslation!] as [NSView] { panel.contentView?.addSubview(view) }
    }

    func command(_ line: String) {
        let parts = line.split(separator: " ").map(String.init)
        if parts.count == 2 && parts[0] == "config" {
            configure(decode(parts[1]))
        } else if parts.count == 3 && parts[0] == "show" && parts[1] == String(requestId) {
            translation.stringValue = decode(parts[2])
        }
    }

    func configure(_ text: String) {
        for line in text.split(separator: "\n") {
            let pair = line.split(separator: "=", maxSplits: 1).map(String.init)
            if pair.count == 2 { config[pair[0]] = pair[1] }
        }
        panel.title = config["title"] ?? ""
        copySource.title = config["copySourceLabel"] ?? ""
        copyTranslation.title = config["copyTranslationLabel"] ?? ""
        registerHotKey(config["hotkey"] ?? "")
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
            DispatchQueue.main.async { reader.selectRegion() }
            return noErr
        }, 1, &spec, nil, nil)
        var reference: EventHotKeyRef?
        let id = EventHotKeyID(signature: OSType(0x56544F43), id: 1)
        let status = RegisterEventHotKey(UInt32(code), UInt32(modifiers), id, GetApplicationEventTarget(), 0, &reference)
        if status != noErr { send("error " + encode(text)) }
    }

    func selectRegion() {
        let path = FileManager.default.currentDirectoryPath + "/region.png"
        let capture = Process()
        capture.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
        capture.arguments = ["-i", "-x", path]
        capture.terminationHandler = { _ in
            let text = self.recognize(path)
            try? FileManager.default.removeItem(atPath: path)
            DispatchQueue.main.async { self.show(text) }
        }
        try? capture.run()
    }

    // Any local engine can replace Vision: it gets the image path and prints the text.
    func external(_ command: String, _ path: String) -> String {
        let process = Process()
        let output = Pipe()
        process.executableURL = URL(fileURLWithPath: "/bin/sh")
        process.arguments = ["-c", command.replacingOccurrences(of: "{image}", with: "'\(path)'")]
        process.standardOutput = output
        try? process.run()
        let data = output.fileHandleForReading.readDataToEndOfFile()
        return String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    func recognize(_ path: String) -> String? {
        guard FileManager.default.fileExists(atPath: path) else { return nil }
        if let command = config["command"], !command.isEmpty { return external(command, path) }
        guard let image = NSImage(contentsOfFile: path)?.cgImage(forProposedRect: nil, context: nil, hints: nil) else { return nil }
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.recognitionLanguages = (config["languages"] ?? "").split(separator: ",").map(String.init)
        try? VNImageRequestHandler(cgImage: image).perform([request])
        return (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: "\n")
    }

    func show(_ text: String?) {
        guard let text = text else { return }
        requestId += 1
        source.stringValue = text.isEmpty ? config["emptyLabel"] ?? "" : text
        translation.stringValue = text.isEmpty ? "" : config["pendingLabel"] ?? ""
        if !text.isEmpty { send("translate \(requestId) \(encode(text))") }
        panel.center()
        panel.orderFrontRegardless()
    }

    func copy(_ text: String) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
    }

    @objc func copySourceText() { copy(source.stringValue) }
    @objc func copyTranslationText() { copy(translation.stringValue) }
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
