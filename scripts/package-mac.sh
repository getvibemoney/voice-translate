#!/bin/sh
# Wraps the universal macOS build into Voice Translate.app and a zip. Runs on a Mac from the repository root:
#   sh scripts/package-mac.sh [folder with voice-translate-mac_universal]
set -eu

dist=${1:-dist/voice-translate}
binary=voice-translate-mac_universal
app="$dist/Voice Translate.app"
version=$(plutil -extract version raw -o - neutralino.config.json)

rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp "$dist/$binary" "$app/Contents/MacOS/$binary"
chmod +x "$app/Contents/MacOS/$binary"

iconset=$(mktemp -d)/AppIcon.iconset
mkdir -p "$iconset"
for size in 16 32 64 128 256; do
    sips -z "$size" "$size" resources/icons/appIcon.png --out "$iconset/icon_${size}x${size}.png" >/dev/null
done
iconutil -c icns "$iconset" -o "$app/Contents/Resources/AppIcon.icns"

cat > "$app/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Voice Translate</string>
  <key>CFBundleIdentifier</key><string>local.voicebridge.app</string>
  <key>CFBundleExecutable</key><string>$binary</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$version</string>
  <key>LSMinimumSystemVersion</key><string>11.0</string>
  <key>NSHighResolutionCapable</key><true/>
</dict></plist>
EOF

codesign --force --deep --sign - "$app"
ditto -c -k --keepParent "$app" "$dist/Voice-Translate-macOS.zip"
