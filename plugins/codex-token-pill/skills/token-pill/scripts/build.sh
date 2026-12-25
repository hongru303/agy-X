#!/bin/bash
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd -P)"
dest="${1:-$HOME/Applications}"
mkdir -p "$dest"
app="$dest/Codex X.app"
if [[ -e "$app" ]]; then
  echo "目标已存在，未覆盖 $app" >&2
  exit 1
fi
temp="$(mktemp -d "$dest/.token-build.XXXXXX")"
trap 'rm -rf "$temp"' EXIT
bundle="$temp/Codex X.app"
mkdir -p "$bundle/Contents/MacOS" "$bundle/Contents/Resources"
node -e 'if(Number(process.versions.node.split(".")[0])<18) process.exit(1); console.log(process.execPath)' > "$bundle/Contents/Resources/node-path"
cp -R "$here/ui" "$here/codex" "$bundle/Contents/Resources/"
cat > "$bundle/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>Codex X</string>
<key>CFBundleDisplayName</key><string>Codex X · Token 透视</string>
<key>CFBundleIdentifier</key><string>local.codexx.Inline</string>
<key>CFBundleExecutable</key><string>TokenPill</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>2</string>
<key>CFBundleShortVersionString</key><string>2.0.0</string>
<key>LSMinimumSystemVersion</key><string>13.0</string>
<key>LSUIElement</key><true/>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
/usr/bin/swiftc -swift-version 5 -target "$(uname -m)-apple-macosx13.0" -O \
    -module-cache-path "${SWIFT_MODULE_CACHE_PATH:-$temp/cache}" \
    "$here"/src/*.swift -o "$bundle/Contents/MacOS/TokenPill"
/usr/bin/plutil -lint "$bundle/Contents/Info.plist"
/usr/bin/codesign --force --sign - "$bundle"
/usr/bin/codesign --verify --strict "$bundle"
mv "$bundle" "$app"
echo "已构建 $app"
