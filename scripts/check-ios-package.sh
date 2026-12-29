#!/bin/bash
set -euo pipefail
export LC_ALL=C

project=src-tauri/gen/apple
target=aarch64-apple-ios-sim
# The simulator never needs distribution credentials, even in a release shell.
unset IOS_CERTIFICATE IOS_CERTIFICATE_PASSWORD IOS_MOBILE_PROVISION APPLE_DEVELOPMENT_TEAM
unset APPLE_API_KEY APPLE_API_ISSUER APPLE_API_KEY_PATH APPLE_API_PRIVATE_KEY
unset UMMKA_RELEASE_UPDATES POSTHOG_PROJECT_TOKEN

sdk=$(xcrun --sdk iphonesimulator --show-sdk-version)
if ! xcrun simctl list runtimes --json | jq -e --arg sdk "$sdk" '
    any(.runtimes[]; .isAvailable and .version == $sdk and (.name | startswith("iOS ")))
' >/dev/null; then
    echo "Install the iOS $sdk runtime for the selected Xcode with xcodebuild -downloadPlatform iOS" >&2
    exit 1
fi

mkdir -p .check-tools
tools=$(mktemp -d)
trap 'rm -rf "$tools"' EXIT
sh scripts/contract/download-verified.sh .check-tools/xcodegen.zip \
    https://github.com/yonaskolb/XcodeGen/releases/download/2.49.1/xcodegen.zip \
    85a9fc411a8d0c1679093b9cd56f6cc4d6b360758eb8a0819cc730e10730f63b
unzip -q .check-tools/xcodegen.zip -d "$tools"
# Refresh only the generated copy so removed icons cannot survive a rebuild.
rm -rf "$project/Assets.xcassets/AppIcon.appiconset"
mkdir -p "$project/Assets.xcassets"
ditto src-tauri/icons/ios/AppIcon.appiconset "$project/Assets.xcassets/AppIcon.appiconset"
"$tools/xcodegen/bin/xcodegen" generate --spec "$project/project.yml"
xcrun --sdk iphonesimulator clang --analyze -target arm64-apple-ios18.0-simulator \
    -Xanalyzer -analyzer-werror -Xanalyzer -analyzer-output=text -Wall -Wextra -Werror "$project/main.m"

npm run tauri -- ios build --ci --target aarch64-sim --no-sign -- --locked
app="$project/build/arm64-sim/Ummka.app"
binary="$app/Ummka"

check_manifest() {
    plutil -convert json -o - "$1" | jq -e --arg version "$(node -p "require('./package.json').version")" '
        .CFBundleIdentifier == "io.github.muxx.ummka.dev.ios" and
        .CFBundleExecutable == "Ummka" and .CFBundleShortVersionString == $version and
        .MinimumOSVersion == "18.0" and (.UIDeviceFamily | sort) == [1,2] and
        .CFBundleSupportedPlatforms == ["iPhoneSimulator"] and
        .CFBundleIcons.CFBundlePrimaryIcon.CFBundleIconName == "AppIcon" and
        ."CFBundleIcons~ipad".CFBundlePrimaryIcon.CFBundleIconName == "AppIcon" and
        .CFBundleURLTypes == null and .CFBundleDocumentTypes == null
    ' >/dev/null
}

check_binary() {
    local build
    build=$(xcrun vtool -show-build "$1") &&
        [[ $(xcrun lipo -archs "$1") == arm64 ]] &&
        grep -Eq 'platform +IOSSIMULATOR$' <<<"$build" &&
        grep -Eq 'minos +18\.0$' <<<"$build"
}

check_manifest "$app/Info.plist" || { echo "Invalid iOS bundle metadata" >&2; exit 1; }
check_binary "$binary" || { echo "Expected an ARM64 simulator binary" >&2; exit 1; }
test -s "$app/Assets.car"
test ! -e "$app/embedded.mobileprovision"
# Tauri embeds the web assets in the executable under their hashed paths.
entry=$(grep -Eo 'assets/index-[a-zA-Z0-9_-]+\.js' dist/index.html)
grep -aFq "$entry" "$binary"

# Exercise the checks on altered copies, leaving the app installable.
cp "$app/Info.plist" "$tools/phone.plist"
plutil -replace UIDeviceFamily -json '[1]' "$tools/phone.plist"
if check_manifest "$tools/phone.plist"; then
    echo "Accepted a phone-only package" >&2
    exit 1
fi
xcrun vtool -set-build-version ios 18.0 "$sdk" -replace -output "$tools/device" "$binary"
if check_binary "$tools/device"; then
    echo "Accepted a device binary in a simulator package" >&2
    exit 1
fi

# Check the same Rust features as the packaged library. Keep existing diagnostics
# visible until the iOS session and file adapters start using those modules.
IPHONEOS_DEPLOYMENT_TARGET=18.0 cargo clippy --locked --manifest-path src-tauri/Cargo.toml \
    --lib --features tauri/custom-protocol --target "$target" --message-format=json \
    -- -D clippy::all > "$tools/clippy.jsonl" || {
    jq -r 'select(.reason == "compiler-message" and .message.level == "error") | .message.rendered' "$tools/clippy.jsonl" >&2
    exit 1
}
# The entire schema is unreachable until the Keychain adapter opens history.
# Schema constants change independently and are checked by the other platforms.
jq -r 'select(.reason == "compiler-message" and .message.level == "warning") |
    .message | [.spans[0].file_name, .code.code, .message] | join(" ")' "$tools/clippy.jsonl" |
    sed '/^src\/history\/schema.rs dead_code constant /d' | sort > "$tools/warnings"
diff -u scripts/ios-warnings.txt "$tools/warnings"
echo "Verified $app"
