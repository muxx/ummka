#!/bin/sh
set -eu

stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
platform=$(uname -s)
arch=$(uname -m)
case "$platform/$arch" in
    Darwin/arm64)
        inputs=.check-tools/macos-release-inputs
        actionlint_arch=darwin_arm64
        actionlint_sha=aba9ced2dee8d27fecca3dc7feb1a7f9a52caefa1eb46f3271ea66b6e0e6953f
        shellcheck_arch=darwin.aarch64
        shellcheck_sha=339b930feb1ea764467013cc1f72d09cd6b869ebf1013296ba9055ab2ffbd26f
        ;;
    Linux/x86_64)
        inputs=.check-tools/linux-release-inputs
        actionlint_arch=linux_amd64
        actionlint_sha=8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8
        shellcheck_arch=linux.x86_64
        shellcheck_sha=b7af85e41cc99489dcc21d66c6d5f3685138f06d34651e6d34b42ec6d54fe6f6
        ;;
    Linux/aarch64)
        inputs=.check-tools/linux-release-inputs
        actionlint_arch=linux_arm64
        actionlint_sha=325e971b6ba9bfa504672e29be93c24981eeb1c07576d730e9f7c8805afff0c6
        shellcheck_arch=linux.aarch64
        shellcheck_sha=68a8133197a50beb8803f8d42f9908d1af1c5540d4bb05fdfca8c1fa47decefc
        ;;
    *)
        echo "Unsupported check tools platform: $platform/$arch" >&2
        exit 1
        ;;
esac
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
    "https://github.com/rhysd/actionlint/releases/download/v1.7.12/actionlint_1.7.12_${actionlint_arch}.tar.gz" \
    "$actionlint_sha" actionlint
install_tool shellcheck \
    "https://github.com/koalaman/shellcheck/releases/download/v0.11.0/shellcheck-v0.11.0.${shellcheck_arch}.tar.gz" \
    "$shellcheck_sha" shellcheck-v0.11.0/shellcheck
[ "$platform" = Darwin ] || exit 0

install_tool trivy \
    https://github.com/aquasecurity/trivy/releases/download/v0.70.0/trivy_0.70.0_macOS-ARM64.tar.gz \
    68e543c51dcc96e1c344053a4fde9660cf602c25565d9f09dc17dd41e13b838a trivy
install_tool jq https://github.com/jqlang/jq/releases/download/jq-1.8.1/jq-macos-arm64 \
    a9fe3ea2f86dfc72f6728417521ec9067b343277152b114f4e98d8cb0e263603
