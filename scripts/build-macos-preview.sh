#!/bin/sh
set -eu
revision=$(git rev-parse --short=12 HEAD)
identifier="muxx.ummka.preview.r$revision"
config=$(printf '{"identifier":"%s","productName":"Ummka Preview","bundle":{"macOS":{"infoPlist":null}},"plugins":{"updater":{"endpoints":[]}}}' "$identifier")
npm run tauri -- build --config "$config" --bundles app -- --locked
bundle="${CARGO_TARGET_DIR:-src-tauri/target}/release/bundle/macos/Ummka Preview.app"
test "$(plutil -extract CFBundleIdentifier raw "$bundle/Contents/Info.plist")" = "$identifier"
if plutil -extract CFBundleURLTypes json -o - "$bundle/Contents/Info.plist" >/dev/null 2>&1; then
    echo "Preview unexpectedly registered a URL scheme" >&2
    exit 1
fi
codesign --verify --deep --strict "$bundle"
