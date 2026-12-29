#!/bin/bash
set -euo pipefail

node scripts/webview-check/macos-environment.ts
[[ -n ${CM_BUILD_ID:-} && ${CM_BUILD_DIR:-} -ef . ]] || exit 2
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
sh scripts/contract/download-verified.sh .check-tools/xcodegen.zip \
    https://github.com/yonaskolb/XcodeGen/releases/download/2.49.1/xcodegen.zip \
    85a9fc411a8d0c1679093b9cd56f6cc4d6b360758eb8a0819cc730e10730f63b
unzip -q .check-tools/xcodegen.zip -d "$scratch"
cp scripts/macos-ui/* "$scratch/"
"$scratch/xcodegen/bin/xcodegen" generate --spec "$scratch/project.yml"
export TEST_RUNNER_CHECK_PATH="$PATH"
for key in CI CM_BUILD_DIR CM_PROJECT_ID CM_BUILD_ID CARGO_HOME RUSTUP_HOME; do
    export "TEST_RUNNER_$key=${!key}"
done
xcodebuild test -project "$scratch/MacChecks.xcodeproj" -scheme MacChecks \
    -destination 'platform=macOS,arch=arm64' -parallel-testing-enabled NO \
    -resultBundlePath "$scratch/Checks.xcresult"
xcrun xcresulttool get test-results summary --path "$scratch/Checks.xcresult" | \
    jq -e '.result == "Passed" and .totalTestCount == 1 and .passedTests == 1 and .skippedTests == 0'
