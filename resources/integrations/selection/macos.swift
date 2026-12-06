// macOS adapter of the selection plugin, with the same protocol as windows.cs:
//   in:  config <key=value lines>      show <id> <text>
//   out: translate <id> <text>         error <message>
// Text is UTF-8 Base64. The adapter exits when stdin closes. Sending Cmd+C and Cmd+V needs the
// Accessibility permission, which macOS asks for on the first start.
import AppKit
import ApplicationServices
import Carbon.HIToolbox

func encode(_ text: String) -> String { Data(text.utf8).base64EncodedString() }

func decode(_ text: String) -> String {
    guard let data = Data(base64Encoded: text) else { return "" }
    return String(decoding: data, as: UTF8.self)
}

func send(_ line: String) {
    FileHandle.standardOutput.write(Data((line + "\n").utf8))
}

func pressWithCommand(_ key: Int) {
    let source = CGEventSource(stateID: .privateState)
    for isDown in [true, false] {
        let event = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(key), keyDown: isDown)
        event?.flags = .maskCommand
        event?.post(tap: .cghidEventTap)
    }
}

func isKeyDown(_ key: Int) -> Bool {
    CGEventSource.keyState(.combinedSessionState, key: CGKeyCode(key))
}

struct SavedPasteboard {
    let items: [[NSPasteboard.PasteboardType: Data]]

    init() {
        items = (NSPasteboard.general.pasteboardItems ?? []).map { item in
            var values: [NSPasteboard.PasteboardType: Data] = [:]
            for type in item.types {
                if let data = item.data(forType: type) { values[type] = data }
            }
            return values
        }
    }

    func restore() {
        let pasteboard = NSPasteboard.general
        pasteboard.clearContents()
        pasteboard.writeObjects(items.map { values in
            let item = NSPasteboardItem()
            for (type, data) in values { item.setData(data, forType: type) }
            return item
        })
    }
}

func setPasteboard(_ text: String) {
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(text, forType: .string)
}

final class Popup: NSObject {
    let padding: CGFloat = 12
    let width: CGFloat = 380
    let maxTextHeight: CGFloat = 300
    let panel = NSPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    let label = NSTextField(wrappingLabelWithString: "")
    var copyButton: NSButton!
    var replaceButton: NSButton!
    var config: [String: String] = [:]
    var requestId = 0
    var styles: [String] = []
    var style = ""
    var copyWasDown = false
    var lastCopy = Date.distantPast
    var mouseWasDown = false

    override init() {
        super.init()
        copyButton = NSButton(title: "", target: self, action: #selector(copyResult))
        replaceButton = NSButton(title: "", target: self, action: #selector(replaceSelection))
        panel.level = .floating
        panel.hidesOnDeactivate = false
        panel.backgroundColor = .windowBackgroundColor
        panel.hasShadow = true
        label.isSelectable = true
        panel.contentView?.addSubview(label)
        panel.contentView?.addSubview(copyButton)
        panel.contentView?.addSubview(replaceButton)
    }

    func command(_ line: String) {
        let parts = line.split(separator: " ").map(String.init)
        if parts.count == 2 && parts[0] == "config" {
            configure(decode(parts[1]))
        } else if parts.count == 3 && parts[0] == "show" && parts[1] == String(requestId) && panel.isVisible {
            show(decode(parts[2]))
        }
    }

    func configure(_ text: String) {
        for line in text.split(separator: "\n") {
            let pair = line.split(separator: "=", maxSplits: 1).map(String.init)
            if pair.count == 2 { config[pair[0]] = pair[1] }
        }
        copyButton.title = config["copyLabel"] ?? ""
        replaceButton.title = config["replaceLabel"] ?? ""
        var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        InstallEventHandler(GetApplicationEventTarget(), { _, event, _ in
            var pressed = EventHotKeyID()
            GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID),
                              nil, MemoryLayout<EventHotKeyID>.size, nil, &pressed)
            DispatchQueue.main.async { popup.hotKeyPressed(Int(pressed.id)) }
            return noErr
        }, 1, &spec, nil, nil)
        registerHotKey(config["hotkey"] ?? "", id: 1)
        styles = (config["styleKeys"] ?? "").split(separator: ",").map(String.init)
        for (index, item) in styles.enumerated() {
            registerHotKey(String(item.split(separator: ":")[1]), id: UInt32(index + 2))
        }
        Timer.scheduledTimer(withTimeInterval: 0.03, repeats: true) { [weak self] _ in self?.watch() }
    }

    func hotKeyPressed(_ id: Int) {
        style = id > 1 ? String(styles[id - 2].split(separator: ":")[0]) : ""
        translateSelection()
    }

    func registerHotKey(_ text: String, id: UInt32) {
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
        var reference: EventHotKeyRef?
        let hotKey = EventHotKeyID(signature: OSType(0x56545353), id: id)
        let status = RegisterEventHotKey(UInt32(code), UInt32(modifiers), hotKey, GetApplicationEventTarget(), 0, &reference)
        if status != noErr { send("error " + encode(text)) }
    }

    func watch() {
        let copy = isKeyDown(kVK_ANSI_C) && CGEventSource.flagsState(.combinedSessionState).contains(.maskCommand)
        if copy && !copyWasDown { copyPressed() }
        copyWasDown = copy

        let mouse = NSEvent.pressedMouseButtons & 1 != 0
        if mouse && !mouseWasDown && panel.isVisible && !panel.frame.contains(NSEvent.mouseLocation) { panel.orderOut(nil) }
        mouseWasDown = mouse
        if panel.isVisible && isKeyDown(kVK_Escape) { panel.orderOut(nil) }
    }

    func copyPressed() {
        let doublePress = Date().timeIntervalSince(lastCopy) < 0.5
        lastCopy = Date()
        guard doublePress, config["doubleCopy"] == "on" else { return }
        lastCopy = .distantPast
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) {
            self.request(NSPasteboard.general.string(forType: .string) ?? "")
        }
    }

    func translateSelection() {
        let saved = SavedPasteboard()
        let before = NSPasteboard.general.changeCount
        pressWithCommand(kVK_ANSI_C)
        waitForCopy(before: before, saved: saved, attempts: 50)
    }

    func waitForCopy(before: Int, saved: SavedPasteboard, attempts: Int) {
        let copied = NSPasteboard.general.changeCount != before
        let text = copied ? NSPasteboard.general.string(forType: .string) ?? "" : ""
        if !text.isEmpty || attempts == 0 {
            if copied { saved.restore() }
            request(text)
        } else {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.02) {
                self.waitForCopy(before: before, saved: saved, attempts: attempts - 1)
            }
        }
    }

    func request(_ text: String) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        requestId += 1
        show(config[trimmed.isEmpty ? "emptyLabel" : "pendingLabel"] ?? "")
        if !trimmed.isEmpty { send("translate \(requestId) \(encode(text)) \(style)") }
        style = ""
    }

    func show(_ text: String) {
        label.stringValue = text
        let textWidth = width - padding * 2
        let measured = label.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: textWidth, height: .greatestFiniteMagnitude)).height ?? 40
        let textHeight = min(ceil(measured), maxTextHeight)
        let buttonHeight: CGFloat = 28
        let height = padding * 3 + textHeight + buttonHeight
        copyButton.frame = NSRect(x: padding, y: padding, width: 110, height: buttonHeight)
        replaceButton.frame = NSRect(x: padding + 118, y: padding, width: 110, height: buttonHeight)
        label.frame = NSRect(x: padding, y: padding * 2 + buttonHeight, width: textWidth, height: textHeight)
        let anchor = panel.isVisible ? NSPoint(x: panel.frame.minX, y: panel.frame.maxY) : NSEvent.mouseLocation
        let area = NSScreen.screens.first { $0.frame.contains(anchor) }?.visibleFrame ?? NSRect(origin: .zero, size: NSSize(width: 1280, height: 800))
        let x = max(area.minX, min(anchor.x + 8, area.maxX - width))
        let y = max(area.minY, min(anchor.y - height - 12, area.maxY - height))
        panel.setFrame(NSRect(x: x, y: y, width: width, height: height), display: true)
        panel.orderFrontRegardless()
    }

    @objc func copyResult() {
        setPasteboard(label.stringValue)
        panel.orderOut(nil)
    }

    @objc func replaceSelection() {
        let saved = SavedPasteboard()
        setPasteboard(label.stringValue)
        panel.orderOut(nil)
        pressWithCommand(kVK_ANSI_V)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { saved.restore() }
    }
}

let application = NSApplication.shared
application.setActivationPolicy(.accessory)
let prompt = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
_ = AXIsProcessTrustedWithOptions([prompt: true] as CFDictionary)
let popup = Popup()
DispatchQueue.global().async {
    while let line = readLine() {
        DispatchQueue.main.async { popup.command(line) }
    }
    DispatchQueue.main.async { application.terminate(nil) }
}
application.run()
