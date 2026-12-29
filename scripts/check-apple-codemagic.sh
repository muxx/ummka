#!/bin/bash
set -euo pipefail

[[ ${CI:-} == true && -n ${CM_BUILD_ID:-} && -n ${CM_PROJECT_ID:-} ]]
[[ ${1:-} == ios || ${1:-} == macos ]]
export PATH="${CARGO_HOME:-$HOME/.cargo}/bin:$PATH"
test "$(node -p process.versions.node)" = "$(cat .node-version)"
sh scripts/contract/download-verified.sh rustup-init \
    https://static.rust-lang.org/rustup/archive/1.29.4/aarch64-apple-darwin/rustup-init \
    217d1f3386b158fa54c14e234bf59b060abfb955d511e2603e94ace0467796f8
chmod +x rustup-init
./rustup-init -y --no-modify-path --default-toolchain none
rm rustup-init
rustup show active-toolchain
npm ci

case "$1" in
    ios)
        rustup target add aarch64-apple-ios-sim aarch64-apple-ios
        make check-ios
        ;;
    macos)
        bash scripts/check-macos-ci.sh build
        bash scripts/check-macos-ci.sh archive
        ;;
    *) exit 2 ;;
esac
