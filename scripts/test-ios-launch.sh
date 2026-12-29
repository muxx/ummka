#!/bin/bash
# Test selection and cleanup without starting a simulator.
set -euo pipefail

root=$PWD
if [[ $# == 2 ]]; then
    scenario=$1
    cd "$2"
    xcrun() {
        case "$1 $2" in
            "simctl list")
                echo '{"runtimes":[{"identifier":"test","name":"iOS 27","version":"27","isAvailable":true,
                    "supportedDeviceTypes":[{"identifier":"com.apple.CoreSimulator.SimDeviceType.iPhone-17"},
                    {"identifier":"com.apple.CoreSimulator.SimDeviceType.iPad-A16"}]}]}' ;;
            "simctl create") echo "new-$4" ;;
            "simctl bootstatus"|"simctl install"|"simctl shutdown") [[ $3 == new-* ]] ;;
            "simctl io") echo "capture $3" >> events ;;
            "simctl delete") echo "delete $3" >> events ;;
            "xcresulttool get")
                if [[ $scenario == empty ]]; then
                    echo '{"result":"Passed","totalTestCount":0,"passedTests":0,"skippedTests":0}'
                elif [[ $scenario == skipped ]]; then
                    echo '{"result":"Passed","totalTestCount":1,"passedTests":0,"skippedTests":1}'
                else
                    echo '{"result":"Passed","totalTestCount":1,"passedTests":1,"skippedTests":0}'
                fi ;;
            *) return 2 ;;
        esac
    }
    xcodebuild() {
        if [[ $scenario == failed && "$*" == *iPad* ]]; then return 65; fi
    }
    # shellcheck source=scripts/check-ios-launch.sh
    source "$root/scripts/check-ios-launch.sh" mock.app "$PWD" 27
    exit
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/tests/Build/Products"
touch "$work/tests/Build/Products/LaunchTests_mock.xctestrun"
phone=new-com.apple.CoreSimulator.SimDeviceType.iPhone-17
pad=new-com.apple.CoreSimulator.SimDeviceType.iPad-A16
verify() {
    local status=0
    : >"$work/events"
    bash "$0" "$1" "$work" >"$work/log" 2>&1 || status=$?
    if [[ $status != "$2" ]] || ! diff -u <(printf '%s\n' "${@:3}") "$work/events"; then
        cat "$work/log" >&2
        echo "Unexpected launch result for $1 ($status)" >&2
        exit 1
    fi
}
verify passed 0 "delete $phone" "delete $pad"
verify empty 1 "capture $phone" "delete $phone"
verify skipped 1 "capture $phone" "delete $phone"
verify failed 65 "delete $phone" "capture $pad" "delete $pad"
