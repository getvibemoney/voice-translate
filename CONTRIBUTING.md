# Contributing

Voice Translate intentionally keeps integration logic small and config-driven.

1. Change translation metadata in resources/profiles/voice-translate.json.
2. Change JavaScript only for behavior that cannot be represented in config.
   Every word of the interface is a key in resources/locales: add it to all languages.
   Colours and sizes live in themes and design of the profile: compact.css and the native windows only refer to them.
3. Run:

       node --test tests/contract.test.js
       node scripts/eval-prompt.js        (needs a running server and its key in VOICE_TRANSLATE_KEY)
       npx --yes @neutralinojs/neu@11.8.0 update
       npm install --prefix . --no-save rcedit@5.0.2
       node_modules/rcedit/bin/rcedit-x64.exe bin/neutralino-win_x64.exe --set-icon resources/icons/appIcon.ico
       npx --yes @neutralinojs/neu@11.8.0 build --release --embed-resources

Do not duplicate audio, ASR, history, shortcuts, or paste logic.
Handy and Hex remain the source of truth for those features.
New integrations are plugins: see docs/CONFIGURATION.md.
