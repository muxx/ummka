#!/bin/bash
set -euo pipefail

app=$1
tools=$2
sdk=$3
types=(com.apple.CoreSimulator.SimDeviceType.iPhone-17 com.apple.CoreSimulator.SimDeviceType.iPad-A16)
runtime=$(xcrun simctl list runtimes -j | jq -er --arg sdk "$sdk" --args '
    first(.runtimes[] | select(.isAvailable and .version == $sdk and (.name | startswith("iOS ")))
        | select(($ARGS.positional - [.supportedDeviceTypes[].identifier]) == [])
        | .identifier) // error("iOS \($sdk) must support both \($ARGS.positional)")
' "${types[@]}")

# A fresh build-for-testing directory must contain exactly one standalone test runner.
runs=("$tools"/tests/Build/Products/LaunchTests_*.xctestrun)
[[ ${#runs[@]} == 1 && -f ${runs[0]} ]]

cleanup() {
    local status=$1 device=$2 type=$3
    if ((status != 0)); then
        if mkdir -p artifacts/ios-launch; then
            xcrun simctl io "$device" screenshot "artifacts/ios-launch/$type.png" || true
        fi
    fi
    xcrun simctl shutdown "$device" || true
    xcrun simctl delete "$device"
    exit "$status"
}

check_sessions() {
    local i device=$1 id=io.github.muxx.ummka.dev.keychain data phase receipt
    data=$(xcrun simctl get_app_container "$device" "$id" data)
    [[ -d "$data/tmp" ]] || return 1
    grep -Fxq passed "$data/tmp/session-browser" || return 1
    for phase in save restore cleanup files; do
        receipt="$data/tmp/session-$phase"
        [[ ! -e "$receipt" ]] || return 1
        SIMCTL_CHILD_UMMKA_IOS_SESSION_CHECK=$phase xcrun simctl launch --terminate-running-process "$device" "$id"
        for ((i=0; i<360; ++i)); do
            if [[ -f "$receipt" ]]; then break; fi
            sleep 0.25
        done
        if ! grep -Fxq passed "$receipt"; then
            echo "Session check $phase failed on $type" >&2
            return 1
        fi
        xcrun simctl terminate "$device" "$id"
    done
    echo "Verified signed document denial, retry and offline read on $type"
    echo "Verified Keychain, offline channel and thread drafts, empty outgoing queues and system browser cancellation on $type"
}

check_device() (
    # Keep the device ID in the subshell until the EXIT trap runs.
    type=$1
    result="$tools/$type.xcresult"
    device=$(xcrun simctl create "Ummka-$type" "$type" "$runtime")
    trap 'cleanup "$?" "$device" "$type"' EXIT
    trap 'exit 1' HUP INT TERM
    xcrun simctl bootstatus "$device" -b
    xcrun simctl install "$device" "$app"
    xcrun simctl install "$device" "$tools/Keychain.app"
    xcodebuild test-without-building -xctestrun "${runs[0]}" \
        -destination "platform=iOS Simulator,id=$device" -parallel-testing-enabled NO \
        -only-testing:LaunchTests/LaunchTests/testServerAddressAfterRelaunch \
        -only-testing:LaunchTests/LaunchTests/testWebViewMultilineText \
        -only-testing:LaunchTests/LaunchTests/testSystemBrowser \
        -only-testing:LaunchTests/LaunchTests/testNativePassword \
        -resultBundlePath "$result"
    # xcodebuild may succeed with an empty selection. Require the selected test to run.
    xcrun xcresulttool get test-results summary --path "$result" | jq -e '
        .result == "Passed" and .totalTestCount == 4 and .passedTests == 4 and .skippedTests == 0
    ' >/dev/null || { echo "Missing or unsuccessful launch test on $type" >&2; exit 1; }
    echo "Verified multiline text, keyboard clearance, dismissal and background return in WKWebView on $type"
    echo "Verified server address before and after relaunch on $type"
    local data
    data=$(xcrun simctl get_app_container "$device" io.github.muxx.ummka.dev.keychain data)
    grep -Fxq passed "$data/tmp/session-image" || { echo "Missing or failed WebKit image handoff on $type" >&2; return 1; }
    echo "Verified main-thread WebKit image denial on $type"
    local family=iphone
    if [[ $type == *iPad* ]]; then family=ipad; fi
    grep -Fxq passed "$data/tmp/session-$family" || return 1
    echo "Verified $family channel header mode in WKWebView"
    grep -Fxq passed "$data/tmp/session-password" || return 1
    grep -Fxq passed "$data/tmp/session-password-login" || return 1
    grep -Fxq passed "$data/tmp/session-password-switch" || return 1
    echo "Verified native password, one-time code, retry, Back and sign-in on $type"
    xcrun xcresulttool export attachments --path "$result" --output-path "$tools/$type-images"
    mkdir -p artifacts/ios-launch
    local image name
    for name in PasswordEntry DarkPassword CodeEntry DarkCode; do
        image=$(jq -er --arg name "$name" 'first(.[].attachments[] | select(.suggestedHumanReadableName | startswith($name))
            | .exportedFileName)' "$tools/$type-images/manifest.json")
        cp "$tools/$type-images/$image" "artifacts/ios-launch/$type-$name.png"
    done
    check_sessions "$device"
)

for type in "${types[@]}"; do
    check_device "$type"
done
