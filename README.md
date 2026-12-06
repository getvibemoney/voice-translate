# Voice Translate

![Voice Translate: speak in one language, type in another, offline](docs/cover.svg)

**Speak in one language, type in another. Offline, on your own PC.**

[![build](https://github.com/getvibemoney/voice-translate/actions/workflows/build.yml/badge.svg)](https://github.com/getvibemoney/voice-translate/actions/workflows/build.yml)
[![release](https://img.shields.io/github/v/release/getvibemoney/voice-translate)](https://github.com/getvibemoney/voice-translate/releases)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

Voice Translate is a desktop translator that never leaves your computer. Hold a key and speak: the translation is typed into the field you are working in. It also translates selected text in any window and text from any part of the screen.

- **Private:** no cloud, no account, no telemetry. Speech and text stay on your PC.
- **Free to run:** a local model (TranslateGemma 4B) through llama.cpp. No API keys, no per-word fees.
- **Works everywhere:** any app that accepts typing: chat, mail, IDE, browser.
- **26 interface languages:** it follows your system language.

[Русский](README.ru.md) · [简体中文](README.zh-CN.md)

```
speech → Handy (speech recognition) → llama.cpp (translation) → text in the active field
```

## Quick start (Windows)

1. Download `voice-translate-win_x64.exe` from [Releases](https://github.com/getvibemoney/voice-translate/releases) and put it in its own folder.
2. Run it. If no dictation app is found, it offers to install [Handy](https://github.com/cjpais/Handy) (17 MB, MIT). Pick a speech model in Handy's window once; after that Handy runs hidden.
3. On first launch it downloads llama.cpp (35 MB) and the model (2.8 GB). Every download is pinned by SHA-256.

macOS: the app is built in CI but has not been run on a Mac yet. See [README.ru.md](README.ru.md#сборка) for the quarantine step.

## Shortcuts

| Action | Keys |
|---|---|
| Voice translation: hold and speak, or press to start and stop | Ctrl + Shift + Space |
| Dictation without translation | Ctrl + Space |
| Translate selected text | Ctrl + Alt + T or Ctrl + C twice |
| Translate selected text in a style (formal, casual and more) | Ctrl + Alt + X, I, N, D, E, C, B |
| Translate text on the screen (OCR) | Ctrl + Alt + O |
| Read every translation aloud (conversation mode) | translation keys, mode on the home page |

All shortcuts can be changed in settings, except dictation keys, which belong to Handy or Hex.

## Hardware

A GPU with 6 GB of video memory runs TranslateGemma 4B Q5_K_M comfortably. Any other GGUF model works: put it in the models folder and press Refresh.

## Privacy and security

The app stores no texts or recordings. Handy keeps the dictation history and the app can limit how long it is kept. The only network traffic is the one-time download of Handy, llama.cpp and the model. Details: [SECURITY.md](SECURITY.md).

## Build

Requires Node.js:

    npx --yes @neutralinojs/neu@11.8.0 update
    npx --yes @neutralinojs/neu@11.8.0 build --release --embed-resources
    node --test tests/contract.test.js

Configuration, plugins and interface languages: [docs/CONFIGURATION.md](docs/CONFIGURATION.md). Contributing: [CONTRIBUTING.md](CONTRIBUTING.md). Roadmap: [docs/BACKLOG.md](docs/BACKLOG.md).

## Built on

[Handy](https://github.com/cjpais/Handy) and [Hex](https://github.com/kitlangton/Hex) for speech, [llama.cpp](https://github.com/ggml-org/llama.cpp) for translation, [Neutralinojs](https://github.com/neutralinojs/neutralinojs) for the window, [sql.js](https://github.com/sql-js/sql.js) for Handy's history. All MIT. TranslateGemma is released under the Gemma Terms of Use. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

[MIT](LICENSE). If Voice Translate saves you time, a star helps other people find it.

---

Made by [GetVibeMoney](https://getvibemoney.com): real build stories of AI projects.
