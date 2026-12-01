#!/bin/sh
set -eu

stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
inputs=.check-tools/macos-release-inputs
mkdir -p "$inputs"

install_tool() {
    input="$inputs/${2##*/}"
    sh scripts/contract/download-verified.sh "$input" "$2" "$3"
    if [ "$#" -eq 4 ]; then
        tar -xOf "$input" "$4" > "$stage/executable"
        input="$stage/executable"
    fi
    install -m 755 "$input" ".check-tools/$1"
}

install_tool actionlint \
    https://github.com/rhysd/actionlint/releases/download/v1.7.12/actionlint_1.7.12_darwin_arm64.tar.gz \
    aba9ced2dee8d27fecca3dc7feb1a7f9a52caefa1eb46f3271ea66b6e0e6953f actionlint
install_tool shellcheck \
    https://github.com/koalaman/shellcheck/releases/download/v0.11.0/shellcheck-v0.11.0.darwin.aarch64.tar.gz \
    339b930feb1ea764467013cc1f72d09cd6b869ebf1013296ba9055ab2ffbd26f shellcheck-v0.11.0/shellcheck
install_tool trivy \
    https://github.com/aquasecurity/trivy/releases/download/v0.70.0/trivy_0.70.0_macOS-ARM64.tar.gz \
    68e543c51dcc96e1c344053a4fde9660cf602c25565d9f09dc17dd41e13b838a trivy
install_tool jq https://github.com/jqlang/jq/releases/download/jq-1.8.1/jq-macos-arm64 \
    a9fe3ea2f86dfc72f6728417521ec9067b343277152b114f4e98d8cb0e263603
