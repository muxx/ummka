#!/bin/bash
set -euo pipefail

node scripts/webview-check/macos-environment.ts
[[ -n ${CM_BUILD_ID:-} && ${CM_BUILD_DIR:-} -ef . ]] || exit 2
scratch="$PWD/.check-tools/mac-ui"
project=(-project "$scratch/MacChecks.xcodeproj" -scheme MacChecks
    -destination 'platform=macOS,arch=arm64' -parallel-testing-enabled NO
    -derivedDataPath "$scratch/derived")
case "$1" in
    build)
        mkdir -p "$scratch"
        sh scripts/contract/download-verified.sh "$scratch/xcodegen.zip" \
            https://github.com/yonaskolb/XcodeGen/releases/download/2.49.1/xcodegen.zip \
            85a9fc411a8d0c1679093b9cd56f6cc4d6b360758eb8a0819cc730e10730f63b
        unzip -q "$scratch/xcodegen.zip" -d "$scratch"
        cp scripts/macos-ui/* "$scratch/"
        "$scratch/xcodegen/bin/xcodegen" generate --spec "$scratch/project.yml"
        xcrun clang --analyze -fobjc-arc -Wall -Wextra -Werror -Xanalyzer -analyzer-werror \
            -Xanalyzer -analyzer-output=text -F"$(xcrun --sdk macosx --show-sdk-platform-path)/Developer/Library/Frameworks" "$scratch/MacChecks.m"
        xcodebuild -quiet build-for-testing "${project[@]}"
        exit 0 ;;
    Window|Offline|Pointer) ;;
    *) exit 2 ;;
esac
export TEST_RUNNER_CM_BUILD_ID="$CM_BUILD_ID" TEST_RUNNER_FIXTURE="$2"
result="$scratch/$1.xcresult"
xcodebuild test-without-building "${project[@]}" -only-testing:"MacChecks/MacChecks/test$1" -resultBundlePath "$result"
xcrun xcresulttool get test-results summary --path "$result" | \
    .check-tools/jq -e '.result == "Passed" and .totalTestCount == 1 and .passedTests == 1 and .skippedTests == 0'
