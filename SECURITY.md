# Security

Please report vulnerabilities privately through GitHub: Security, then "Report a vulnerability". Do not open a public issue.

## How the app is protected

- **Offline.** Text, audio and screenshots stay on the computer. The only network use is the one-time download of llama.cpp, the model and, if no dictation app is found and you agree, the Handy installer, all pinned by SHA-256 and fetched over HTTPS only, redirects included. Links in the app open only if they are HTTPS. There is no telemetry.
- **Local server.** llama-server listens on 127.0.0.1 only, needs a key generated on first run, allows no browser origin except localhost, and runs without its web UI and slots endpoint. The app refuses to run if another program holds its port.
- **App shell.** Neutralino uses a one-time token, a list of allowed commands and native methods, and a strict Content-Security-Policy. No text from models, history or the screen reaches HTML or a shell.
- **Untrusted text.** Selected text, image text and speech are data for the model: prompt delimiters are removed before translation, and the result is only shown or pasted, never run. Handy substitutes the text itself, so this cleanup does not cover it.
- **Clipboard.** Text marked private by password managers is ignored, the previous clipboard is restored, and Replace pastes only into the window the text came from.

## Known limits

- A program running as the same user can read the key and replace the adapters. This is outside the threat model. The same key also sits in plain text in the settings of Handy and Hex, and stays there after you turn the plugin off. On Windows the key file is closed to other accounts, and the app warns if that fails (for example on a FAT or exFAT drive); on macOS it relies on the home folder permissions.
- Release binaries are not signed yet: check them against SHA256SUMS.txt.
- A local web page that finds the app's random port can read its public files, including the install path. It cannot get the token or call native methods.
- Selected text passes through the clipboard for a moment, so Windows clipboard history can see it if you turned that on, and clipboard cloud sync can carry it off the computer.
- The app sends its key to whatever answers on the server port. On a shared computer another account could take that port first: the app then refuses to run, but that account has seen the key.
- The list of allowed commands includes the .NET compiler, curl, tar and reg, and the app may write its own login item in ~/Library/LaunchAgents on macOS, so it does not stop code that already runs inside the app page. The protection is that no text reaches the page as HTML.
- Prompt delimiters are removed, but a model can still be steered by the text it translates.
- A translation is the output of a small model. Text on screen can steer it, so check a translation before you act on it.
- Models found in LM Studio folders are not hashed: use files you trust.
- Keep the portable EXE in its own folder, not in Downloads: Windows may load DLLs placed next to it.
- The clipboard and Replace protections above are in the Windows adapter only. macOS has not been run yet, and the app is signed ad hoc, not notarized.
