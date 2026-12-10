#!/bin/sh
# Verify the native Linux PDFium archive before extracting any build input.
set -eu
if [ "$(gcc-13 -dumpfullversion)" != "13.3.0" ]; then
    echo "The Linux PDFium build requires GCC 13.3.0 (gcc-13)." >&2
    exit 1
fi
supply=vendor/pdfium-android
lock=$supply/release.properties
case $(uname -m) in
    x86_64) arch=x64; cli_arch=amd64 ;;
    aarch64) arch=arm64; cli_arch=arm64 ;;
    *) echo "Unsupported PDFium test architecture: $(uname -m)" >&2; exit 1 ;;
esac
property() { awk -F= -v key="$1" '$1 == key {print $2}' "$lock"; }
version=$(property version)
recipe=$(property recipe)
verifier=$(property verifier)
cache=.check-tools/pdfium/$version
mkdir -p "$cache"
stage=${1:?private staging directory}

cli_name=gh_${verifier}_linux_${cli_arch}
sh scripts/contract/download-verified.sh "$cache/$cli_name.tar.gz" \
    "https://github.com/cli/cli/releases/download/v$verifier/$cli_name.tar.gz" "$(property "verifier.linux_$cli_arch")"
tar --no-same-owner -xzf "$cache/$cli_name.tar.gz" -C "$stage" "$cli_name/bin/gh"

engine=pdfium-linux-$arch.tgz
sh scripts/contract/download-verified.sh "$cache/$engine" \
    "https://github.com/bblanchon/pdfium-binaries/releases/download/chromium%2F$version/$engine" "$(property "linux.$arch.archive")"
archive=$cache/$engine
"$stage/$cli_name/bin/gh" attestation verify "$archive" --repo bblanchon/pdfium-binaries \
    --signer-workflow bblanchon/pdfium-binaries/.github/workflows/build-all.yml \
    --source-digest "$recipe" --bundle "$supply/provenance.jsonl" --custom-trusted-root "$supply/trusted-root.jsonl"
tar --no-same-owner -xzf "$archive" -C "$stage" include/fpdfview.h include/fpdf_text.h include/fpdf_searchex.h lib/libpdfium.so LICENSE licenses
