#!/bin/bash
set -euo pipefail

# The caller supplies the unpacked CI artifact or an isolated preview build.
# Give AppKit a fresh preferences domain while exercising the same executable.
temp_dir=$(mktemp -d "${TMPDIR:-/tmp}/ummka-window-state.XXXXXXXX")
bundle="$temp_dir/Ummka Window State Check.app"
domain="io.github.muxx.ummka.window-state-check.$(uuidgen | tr '[:upper:]' '[:lower:]')"
cleanup() {
    defaults delete "$domain" 2>/dev/null || true
    rm -rf "$temp_dir"
}
trap cleanup EXIT
ditto "$1" "$bundle"
/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier $domain" "$bundle/Contents/Info.plist"
codesign --force --sign - "$bundle"
source=scripts/webview-check/macos-window-state.m
xcrun clang --analyze -Xanalyzer -analyzer-werror -Xanalyzer -analyzer-output=text \
    -fobjc-arc -Wall -Wextra -Werror "$source"
xcrun clang -fobjc-arc -Wall -Wextra -Werror -framework AppKit -framework ApplicationServices \
    "$source" -o "$temp_dir/check"
"$temp_dir/check" "$bundle"
