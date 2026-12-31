#!/bin/bash
set -euo pipefail
export LC_ALL=C
[[ $# == 0 || ( $# == 1 && ${1:-} == --launch ) ]] || exit 2

project=src-tauri/gen/apple
target=aarch64-apple-ios-sim
# The simulator never needs distribution credentials, even in a release shell.
for name in "${!APPLE_@}" "${!IOS_@}" "${!ANDROID_@}" "${!TAURI_SIGNING_@}" "${!UMMKA_@}" "${!POSTHOG_@}"; do
    unset "$name"
done
unset GH_TOKEN GITHUB_TOKEN

bash scripts/test-ios-launch.sh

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
# Keep the UIKit form and the WebView on the same bundled artwork.
for name in aurora aurora-night lockup; do
    set_dir="$project/Assets.xcassets/$name.imageset"
    mkdir -p "$set_dir"
    cp "src/entry/brand/$name.svg" "$set_dir/image.svg"
    printf '%s\n' '{"images":[{"filename":"image.svg","idiom":"universal"}],"info":{"author":"xcode","version":1}}' >"$set_dir/Contents.json"
done
"$tools/xcodegen/bin/xcodegen" generate --spec "$project/project.yml"
xcrun --sdk iphonesimulator clang --analyze -target arm64-apple-ios18.0-simulator \
    -Xanalyzer -analyzer-werror -Xanalyzer -analyzer-output=text -Wall -Wextra -Werror -fobjc-arc "$project/main.m" src-tauri/native/ios/PasswordView.m

app="$project/build/arm64-sim/Ummka.app"
npm run tauri -- ios build --ci --target aarch64-sim --no-sign -- --locked

# The Tauri CLI rewrites its Xcode project and always builds into gen/apple.
# Give the probe a separate source root even if it fails midway through linking.
(
    export CARGO_TARGET_DIR
    CARGO_TARGET_DIR=$(cargo metadata --locked --format-version 1 --no-deps --manifest-path src-tauri/Cargo.toml | jq -er .target_directory)
    mkdir -p "$tools/probe/$project"
    ln -s "$PWD"/{node_modules,dist,contracts,scripts,vendor} "$tools/probe/"
    cp package.json rust-toolchain.toml "$tools/probe/"
    cp -R src-tauri/{Cargo.toml,Cargo.lock,build.rs,src,capabilities,linux,native,icons,*.json} "$tools/probe/src-tauri/"
    cp -R "$project"/{*.m,*.yml,keychain-check.plist,Assets.xcassets} "$tools/probe/$project/"
    cd "$tools/probe"
    # Allow fetch to inspect the image denial only in the isolated simulator app.
    jq '.app.security.csp |= sub("connect-src "; "connect-src ummka-image://localhost ")' \
        src-tauri/tauri.conf.json > probe.json
    mv probe.json src-tauri/tauri.conf.json
    "$tools/xcodegen/bin/xcodegen" generate --spec "$project/keychain-check.yml"
    npm run tauri -- ios build --ci --target aarch64-sim --no-sign --features ios-session-check \
        --config '{"identifier":"io.github.muxx.ummka.dev.keychain","build":{"beforeBuildCommand":""}}' -- --locked
    test "$(plutil -extract CFBundleIdentifier raw "$app/Info.plist")" = io.github.muxx.ummka.dev.keychain
    grep -aFq '<key>application-identifier</key>' "$app/Ummka"
    grep -aFq '<string>io.github.muxx.ummka.dev.keychain</string>' "$app/Ummka"
    grep -aFq UMMKA_IOS_SESSION_CHECK "$app/Ummka"
    mv "$app" "$tools/Keychain.app"
)

check_manifest() {
    plutil -convert json -o - "$1" | jq -e --arg platform "$2" --arg version "$(node -p "require('./package.json').version")" '
        .CFBundleIdentifier == "io.github.muxx.ummka.dev.ios" and
        .CFBundleExecutable == "Ummka" and .CFBundleShortVersionString == $version and
        .MinimumOSVersion == "18.0" and (.UIDeviceFamily | sort) == [1,2] and
        .CFBundleSupportedPlatforms == [$platform] and
        .UIApplicationSceneManifest.UIApplicationSupportsMultipleScenes == false and
        .CFBundleIcons.CFBundlePrimaryIcon.CFBundleIconName == "AppIcon" and
        ."CFBundleIcons~ipad".CFBundlePrimaryIcon.CFBundleIconName == "AppIcon" and
        .CFBundleURLTypes == null and .CFBundleDocumentTypes == null
    ' >/dev/null
}

check_binary() {
    local build
    build=$(xcrun vtool -show-build "$1") &&
        [[ $(xcrun lipo -archs "$1") == arm64 ]] &&
        grep -Eq "platform +${2}$" <<<"$build" &&
        grep -Eq 'minos +18\.0$' <<<"$build"
}

check_bundle() {
    local bundle=$1 platform=$2 macho=$3 entry
    check_manifest "$bundle/Info.plist" "$platform" || { echo "Invalid $platform bundle metadata" >&2; exit 1; }
    check_binary "$bundle/Ummka" "$macho" || { echo "Expected an ARM64 $macho binary" >&2; exit 1; }
    if grep -aFq UMMKA_IOS_SESSION_CHECK "$bundle/Ummka"; then
        echo "Unexpected Keychain test entry point in $bundle" >&2
        exit 1
    fi
    test -s "$bundle/Assets.car"
    test ! -e "$bundle/embedded.mobileprovision"
    # Tauri embeds the web assets in the executable under their hashed paths.
    grep -Fq 'interactive-widget=resizes-visual' dist/index.html
    entry=$(grep -Eo 'assets/index-[a-zA-Z0-9_-]+\.js' dist/index.html)
    grep -aFq "$entry" "$bundle/Ummka"
    echo "Verified $bundle"
}

check_bundle "$app" iPhoneSimulator IOSSIMULATOR

# Exercise the checks on altered copies, leaving the app installable.
cp "$app/Info.plist" "$tools/phone.plist"
plutil -replace UIDeviceFamily -json '[1]' "$tools/phone.plist"
if check_manifest "$tools/phone.plist" iPhoneSimulator; then
    echo "Accepted a phone-only package" >&2
    exit 1
fi
cp "$app/Info.plist" "$tools/legacy.plist"
plutil -remove UIApplicationSceneManifest "$tools/legacy.plist"
if check_manifest "$tools/legacy.plist" iPhoneSimulator; then
    echo "Accepted a package without the scene lifecycle" >&2
    exit 1
fi
xcrun vtool -set-build-version ios 18.0 "$sdk" -replace -output "$tools/device" "$app/Ummka"
if check_binary "$tools/device" IOSSIMULATOR || check_binary "$app/Ummka" IOS; then
    echo "Accepted the wrong Mach-O platform" >&2
    exit 1
fi

# Check the same Rust features as the packaged library. Keep existing diagnostics
# visible until the iOS file adapters start using those modules.
IPHONEOS_DEPLOYMENT_TARGET=18.0 cargo clippy --locked --manifest-path src-tauri/Cargo.toml \
    --lib --features tauri/custom-protocol --target "$target" --message-format=json \
    -- -D clippy::all > "$tools/clippy.jsonl" || {
    jq -r 'select(.reason == "compiler-message" and .message.level == "error") | .message.rendered' "$tools/clippy.jsonl" >&2
    exit 1
}
jq -r 'select(.reason == "compiler-message" and .message.level == "warning") |
    .message | [.spans[0].file_name, .code.code, .message] | join(" ")' "$tools/clippy.jsonl" |
    sort > "$tools/warnings"
diff -u scripts/ios-warnings.txt "$tools/warnings"

xcrun --sdk iphonesimulator clang --analyze -target arm64-apple-ios18.0-simulator \
    -Xanalyzer -analyzer-werror -Xanalyzer -analyzer-output=text -fobjc-arc -fmodules -Wall -Wextra -Werror \
    -F"$(xcrun --sdk iphonesimulator --show-sdk-platform-path)/Developer/Library/Frameworks" "$project/LaunchTests.m"
xcodebuild -quiet build-for-testing -project "$project/ummka.xcodeproj" -scheme LaunchTests \
    -destination 'generic/platform=iOS Simulator' -derivedDataPath "$tools/tests"
if [[ ${1:-} == --launch ]]; then
    bash scripts/check-ios-launch.sh "$app" "$tools" "$sdk"
fi

npm run tauri -- ios build --ci --target aarch64 --no-sign --archive-only -- --locked
archive="$project/build/ummka_iOS.xcarchive"
plutil -extract ApplicationProperties json -o - "$archive/Info.plist" | jq -e '
    .ApplicationPath == "Applications/Ummka.app" and
    .Architectures == ["arm64"] and (.SigningIdentity // "") == "" and (.Team // "") == ""
' >/dev/null
device_app="$archive/Products/Applications/Ummka.app"
check_bundle "$device_app" iPhoneOS IOS
if codesign -d "$device_app" 2>/dev/null; then
    echo "Expected an unsigned device archive" >&2
    exit 1
fi
