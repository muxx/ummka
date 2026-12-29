#!/bin/bash
set -euo pipefail

node scripts/webview-check/macos-environment.ts
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT

if [[ ${1:-} == build ]]; then
    make .check-tools/installed
    sh scripts/test-macos-check-tool-cache.sh
    sh scripts/contract/download-verified.sh "$scratch/chrome.zip" \
        https://storage.googleapis.com/chrome-for-testing-public/158.0.8127.88/mac-arm64/chrome-headless-shell-mac-arm64.zip \
        69320f6869c4defbbdac8b8fa83aef65dc63975e83bbd06899b75dbea5c464b3
    unzip -q "$scratch/chrome.zip" -d "$scratch"
    export CHROME_BIN="$scratch/chrome-headless-shell-mac-arm64/chrome-headless-shell"
    npm run test:reaction-surfaces
    UMMKA_CHECK_MACOS_OFFLINE=1 UMMKA_CHECK_EXTERNAL_HANDOFF=1 make check-macos
    exit 0
fi

[[ ${1:-} == archive ]] || exit 2
ditto -x -k artifacts/ummka-macos-arm64.zip "$scratch/install"
app="$scratch/install/Ummka.app"
codesign --verify --deep --strict "$app"
if [[ ${GITHUB_REF_TYPE:-} == tag ]]; then
    xcrun stapler validate "$app"
fi
test "$(plutil -extract CFBundleIdentifier raw "$app/Contents/Info.plist")" = muxx.ummka
registry="$HOME/Library/Application Support/muxx.ummka/installations.sqlite"
test ! -e "$registry"
if [[ -n ${CM_BUILD_ID:-} ]]; then
    bash scripts/with-macos-offline.sh bash scripts/check-macos-xctest.sh Offline "$app"
else
    bash scripts/with-macos-offline.sh bash scripts/smoke-macos.sh "$app"
fi
test ! -e "$registry"
