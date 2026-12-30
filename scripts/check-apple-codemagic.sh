#!/bin/bash
set -euo pipefail

# Bash 3.2 does not reliably apply errexit to a compound [[ ... ]] condition.
[[ ${CI:-} == true && -n ${CM_BUILD_ID:-} && -n ${CM_PROJECT_ID:-} ]] || exit 2
[[ ${1:-} == ios || ${1:-} == macos ]] || exit 2
[[ ${CM_BUILD_DIR:-} -ef . && ! -L node_modules ]] || exit 2
# Codemagic clones master from origin and merges the PR from source.
# Keep both required checks. Fall back to the full suite on any mismatch.
if [[ ${CM_PULL_REQUEST:-} == true && ${CM_PULL_REQUEST_DEST:-} == master && ${CM_BRANCH:-} == release/* ]] &&
    origin=$(git remote get-url origin) && source_url=$(git remote get-url source) &&
    [[ "$source_url" == "$origin" ]] &&
    git show refs/remotes/origin/master:scripts/release-pr.ts |
        node --input-type=module-typescript - "$CM_BRANCH" refs/remotes/origin/master; then
    exit 0
fi

export CARGO_HOME="$PWD/.check-tools/cargo" RUSTUP_HOME="$PWD/.check-tools/rustup"
export PATH="$CARGO_HOME/bin:$PATH"
mkdir -p .check-tools
test "$(node -p process.versions.node)" = "$(cat .node-version)"
sh scripts/contract/download-verified.sh .check-tools/rustup-init \
    https://static.rust-lang.org/rustup/archive/1.29.4/aarch64-apple-darwin/rustup-init \
    217d1f3386b158fa54c14e234bf59b060abfb955d511e2603e94ace0467796f8
chmod +x .check-tools/rustup-init
./.check-tools/rustup-init -y --no-modify-path --default-toolchain none
rm .check-tools/rustup-init
rustup show active-toolchain
npm ci

case "$1" in
    ios)
        rustup target add aarch64-apple-ios-sim aarch64-apple-ios
        make check-ios
        ;;
    macos)
        bash scripts/check-macos-xctest.sh build
        bash scripts/check-macos-ci.sh build
        bash scripts/check-macos-ci.sh archive
        ;;
    *) exit 2 ;;
esac
