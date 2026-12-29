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

check_device() (
    # Keep the device ID in the subshell until the EXIT trap runs.
    type=$1
    result="$tools/$type.xcresult"
    device=$(xcrun simctl create "Ummka-$type" "$type" "$runtime")
    trap 'cleanup "$?" "$device" "$type"' EXIT
    trap 'exit 1' HUP INT TERM
    xcrun simctl bootstatus "$device" -b
    xcrun simctl install "$device" "$app"
    xcodebuild test-without-building -xctestrun "${runs[0]}" \
        -destination "platform=iOS Simulator,id=$device" -parallel-testing-enabled NO \
        -only-testing:LaunchTests/LaunchTests/testServerAddressAfterRelaunch \
        -resultBundlePath "$result"
    # xcodebuild may succeed with an empty selection. Require the selected test to run.
    xcrun xcresulttool get test-results summary --path "$result" | jq -e '
        .result == "Passed" and .totalTestCount == 1 and .passedTests == 1 and .skippedTests == 0
    ' >/dev/null || { echo "Missing or unsuccessful launch test on $type" >&2; exit 1; }
    echo "Verified server address before and after relaunch on $type"
)

for type in "${types[@]}"; do
    check_device "$type"
done
