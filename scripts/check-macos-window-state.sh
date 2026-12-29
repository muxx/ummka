#!/bin/bash
set -euo pipefail

# An existing bundle can carry the production Tauri identifier in its executable.
if [[ $# -gt 1 ]] || { [[ $# -eq 1 ]] && ! node scripts/webview-check/macos-environment.ts; }; then
    echo 'Pass a packaged app only on a hosted CI Mac. Run without arguments for an isolated local build.' >&2
    exit 2
fi

temp_dir=$(mktemp -d "${TMPDIR:-/tmp}/ummka-window-state.XXXXXXXX")
bundle="$temp_dir/Ummka Window State Check.app"
domain="io.github.muxx.ummka.window-state-check.$(uuidgen | tr '[:upper:]' '[:lower:]')"
cleanup() {
    defaults delete "$domain" 2>/dev/null || true
    rm -rf "$temp_dir"
}
trap cleanup EXIT
if [[ $# -eq 0 ]]; then
    # Tauri uses the embedded identifier for its data directory and Keychain scope.
    config=$(printf '{"identifier":"%s","productName":"Ummka Window State Check","bundle":{"macOS":{"infoPlist":null}}}' "$domain")
    npm run tauri -- build --bundles app --config "$config" -- --locked
    source_bundle='src-tauri/target/release/bundle/macos/Ummka Window State Check.app'
else
    source_bundle=$1
fi
ditto "$source_bundle" "$bundle"
# Keep AppKit preferences isolated even when the disposable runner uses a release bundle.
/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier $domain" "$bundle/Contents/Info.plist"
codesign --force --sign - "$bundle"
source=scripts/webview-check/macos-window-state.m
xcrun clang --analyze -Xanalyzer -analyzer-werror -Xanalyzer -analyzer-output=text \
    -fobjc-arc -Wall -Wextra -Werror "$source"
if [[ -n ${CM_BUILD_ID:-} ]]; then
    bash scripts/check-macos-xctest.sh Window "$bundle"
    exit 0
fi
xcrun clang -fobjc-arc -Wall -Wextra -Werror -framework AppKit -framework ApplicationServices \
    "$source" -o "$temp_dir/check"
"$temp_dir/check" "$bundle"
