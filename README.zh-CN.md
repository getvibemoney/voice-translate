[English](README.md) · [Русский](README.ru.md) · 简体中文

# Voice Translate

![Voice Translate：说一种语言，输出另一种语言，完全离线](docs/cover.svg)

**说一种语言，打出另一种语言。离线运行，全在你自己的电脑上。**

[![build](https://github.com/getvibemoney/voice-translate/actions/workflows/build.yml/badge.svg)](https://github.com/getvibemoney/voice-translate/actions/workflows/build.yml)
[![release](https://img.shields.io/github/v/release/getvibemoney/voice-translate)](https://github.com/getvibemoney/voice-translate/releases)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

Voice Translate 是一款开源、免费的离线语音翻译桌面软件，数据不出你的电脑。按住快捷键说话，译文会直接输入到你当前正在使用的输入框里。它也支持划词翻译（选中任意窗口里的文字即可翻译），以及屏幕任意区域的截图翻译（OCR 翻译）。

- **隐私：** 无云端、无需账号、无遥测。语音和文字都只留在你的电脑上。
- **免费使用：** 通过 llama.cpp 运行本地大模型（TranslateGemma 4B），不需要 API Key，也不按字数计费。
- **随处可用：** 任何能打字的程序都行：聊天软件、邮箱、IDE、浏览器。
- **26 种界面语言：** 自动跟随系统语言。

```
语音 → Handy（语音识别） → llama.cpp（翻译） → 文字输入到当前输入框
```

## 快速开始（Windows）

1. 从 [Releases](https://github.com/getvibemoney/voice-translate/releases) 下载 `voice-translate-win_x64.exe`，放进单独的文件夹。
2. 运行它。如果没有找到语音输入软件，它会提示安装 [Handy](https://github.com/cjpais/Handy)（17 MB，MIT 协议）。在 Handy 的窗口里选一次语音识别模型即可，之后 Handy 会在后台隐藏运行。
3. 首次启动时会下载 llama.cpp（35 MB）和翻译模型（2.8 GB）。所有下载内容都用 SHA-256 校验。

macOS：应用已在 CI 中构建，但还没有在 Mac 上实际运行过。隔离（quarantine）步骤见 [README.ru.md](README.ru.md#сборка)。

## 快捷键

| 功能 | 按键 |
|---|---|
| 实时语音翻译：按住说话，或按一下开始、再按一下停止 | Ctrl + Shift + Space |
| 只做语音输入，不翻译 | Ctrl + Space |
| 翻译选中的文字（划词翻译） | Ctrl + Alt + T 或连按两次 Ctrl + C |
| 按语气风格翻译选中文字（正式、口语等） | Ctrl + Alt + X、I、N、D、E、C、B |
| 翻译屏幕上的文字（截图翻译 / OCR 翻译） | Ctrl + Alt + O |
| 朗读每一条译文（对话模式） | 使用翻译快捷键，模式在主页开启 |

所有快捷键都可以在设置里修改，语音输入的按键除外，它们由 Handy 或 Hex 管理。

## 硬件要求

6 GB 显存的显卡即可流畅运行 TranslateGemma 4B Q5_K_M。其他 GGUF 模型也能用：放进 models 文件夹，点一下“刷新”即可。

## 隐私与安全

应用不保存任何文本或录音。语音输入的历史记录由 Handy 保存，应用可以限制保存时长。唯一的网络流量是一次性下载 Handy、llama.cpp 和模型。详情见 [SECURITY.md](SECURITY.md)。

## 构建

需要 Node.js：

    npx --yes @neutralinojs/neu@11.8.0 update
    npx --yes @neutralinojs/neu@11.8.0 build --release --embed-resources
    node --test tests/contract.test.js

配置、插件和界面语言：[docs/CONFIGURATION.md](docs/CONFIGURATION.md)。参与贡献：[CONTRIBUTING.md](CONTRIBUTING.md)。路线图：[docs/BACKLOG.md](docs/BACKLOG.md)。

## 基于以下项目

语音部分用 [Handy](https://github.com/cjpais/Handy) 和 [Hex](https://github.com/kitlangton/Hex)，翻译用 [llama.cpp](https://github.com/ggml-org/llama.cpp)，窗口用 [Neutralinojs](https://github.com/neutralinojs/neutralinojs)，读取 Handy 历史记录用 [sql.js](https://github.com/sql-js/sql.js)。以上均为 MIT 协议。TranslateGemma 采用 Gemma 使用条款发布。详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 许可证

[MIT](LICENSE)。如果 Voice Translate 帮你节省了时间，点个 Star 能让更多人发现它。

---

由 [GetVibeMoney](https://getvibemoney.com) 制作：AI 项目的真实创业故事。
