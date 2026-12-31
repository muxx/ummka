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
            "simctl get_app_container")
                mkdir -p "$PWD/$3/tmp"
                echo "$PWD/$3" ;;
            "simctl launch")
                [[ $3 == --terminate-running-process ]]
                shift
                phase=$SIMCTL_CHILD_UMMKA_IOS_SESSION_CHECK
                echo "$phase $3" >> events
                if [[ $scenario == denied && $phase == restore || $scenario == file-error && $phase == files ]]; then
                    echo failed > "$3/tmp/session-$phase"
                else
                    echo passed > "$3/tmp/session-$phase"
                fi ;;
            "simctl terminate") echo "stop $3" >> events ;;
            "simctl io") echo "capture $3" >> events ;;
            "simctl delete") echo "delete $3" >> events ;;
            "xcresulttool export")
                mkdir -p "$7"
                echo '[{"attachments":[{"suggestedHumanReadableName":"PasswordEntry_1.png","exportedFileName":"id.png"},{"suggestedHumanReadableName":"DarkPassword_1.png","exportedFileName":"dark.png"},{"suggestedHumanReadableName":"CodeEntry.png","exportedFileName":"code.png"},{"suggestedHumanReadableName":"DarkCode.png","exportedFileName":"large.png"}]}]' > "$7/manifest.json"
                touch "$7/id.png" "$7/dark.png" "$7/code.png" "$7/large.png" ;;
            "xcresulttool get")
                if [[ $scenario == empty ]]; then
                    echo '{"result":"Passed","totalTestCount":0,"passedTests":0,"skippedTests":0}'
                elif [[ $scenario == missing-test ]]; then
                    echo '{"result":"Passed","totalTestCount":3,"passedTests":3,"skippedTests":0}'
                elif [[ $scenario == skipped ]]; then
                    echo '{"result":"Passed","totalTestCount":1,"passedTests":0,"skippedTests":1}'
                else
                    echo '{"result":"Passed","totalTestCount":4,"passedTests":4,"skippedTests":0}'
                fi ;;
            *) return 2 ;;
        esac
    }
    xcodebuild() {
        [[ "$*" == *-only-testing:LaunchTests/LaunchTests/testWebViewMultilineText* ]] || return 1
        mkdir -p "$device/tmp"
        case "$scenario" in
            browser-error) echo failed > "$device/tmp/session-browser" ;;
            browser-missing) ;;
            *) echo passed > "$device/tmp/session-browser" ;;
        esac
        case "$scenario" in
            image-error) echo failed > "$device/tmp/session-image" ;;
            image-missing) ;;
            *) echo passed > "$device/tmp/session-image" ;;
        esac
        if [[ $device == *iPad* && $scenario != wrong-family ]]; then
            echo passed > "$device/tmp/session-ipad"
        else
            echo passed > "$device/tmp/session-iphone"
        fi
        if [[ $scenario != password-error ]]; then
            echo passed > "$device/tmp/session-password"
            echo passed > "$device/tmp/session-password-login"
            echo passed > "$device/tmp/session-password-switch"
        fi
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
    rm -f "$work"/new-*/tmp/session-*
    bash "$0" "$1" "$work" >"$work/log" 2>&1 || status=$?
    if [[ $status != "$2" ]] || ! diff -u <(printf '%s\n' "${@:3}") "$work/events"; then
        cat "$work/log" >&2
        echo "Unexpected launch result for $1 ($status)" >&2
        exit 1
    fi
}
phone_ok=("save $phone" "stop $phone" "restore $phone" "stop $phone" "cleanup $phone" "stop $phone" "files $phone" "stop $phone" "delete $phone")
pad_ok=("save $pad" "stop $pad" "restore $pad" "stop $pad" "cleanup $pad" "stop $pad" "files $pad" "stop $pad" "delete $pad")
verify passed 0 "${phone_ok[@]}" "${pad_ok[@]}"
verify denied 1 "save $phone" "stop $phone" "restore $phone" "capture $phone" "delete $phone"
verify file-error 1 "${phone_ok[@]:0:7}" "capture $phone" "delete $phone"
verify image-error 1 "capture $phone" "delete $phone"
verify image-missing 1 "capture $phone" "delete $phone"
verify browser-missing 1 "capture $phone" "delete $phone"
verify browser-error 1 "capture $phone" "delete $phone"
verify password-error 1 "capture $phone" "delete $phone"
verify wrong-family 1 "${phone_ok[@]}" "capture $pad" "delete $pad"
verify empty 1 "capture $phone" "delete $phone"
verify missing-test 1 "capture $phone" "delete $phone"
verify skipped 1 "capture $phone" "delete $phone"
verify failed 65 "${phone_ok[@]}" "capture $pad" "delete $pad"
