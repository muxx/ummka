#!/bin/sh
# Exercise the common reader on a real glibc PDFium build.
set -eu
[ "$#" -le 1 ] || { echo "Usage: $0 [pdfium-archive]" >&2; exit 2; }
supply=vendor/pdfium-android
lock=$supply/release.properties
case $(uname -m) in
    x86_64) arch=x64 ;;
    aarch64) arch=arm64 ;;
    *) echo "Unsupported PDFium test architecture: $(uname -m)" >&2; exit 1 ;;
esac
version=$(sed -n 's/^version=//p' "$lock")
recipe=$(sed -n 's/^recipe=//p' "$lock")
expected=$(awk -F= -v key="linux.$arch.archive" '$1 == key {print $2}' "$lock")
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
archive="$stage/pdfium-linux-$arch.tgz"
if [ "$#" -eq 1 ]; then
    cp "$1" "$archive"
else
    curl -fsSL --retry 3 "https://github.com/bblanchon/pdfium-binaries/releases/download/chromium%2F$version/pdfium-linux-$arch.tgz" -o "$archive"
fi
printf '%s  %s\n' "$expected" "$archive" | sha256sum --check --status
gh attestation verify "$archive" --repo bblanchon/pdfium-binaries \
    --signer-workflow bblanchon/pdfium-binaries/.github/workflows/build-all.yml \
    --source-digest "$recipe" --bundle "$supply/provenance.jsonl" --custom-trusted-root "$supply/trusted-root.jsonl"
tar xzf "$archive" -C "$stage" include/fpdfview.h lib/libpdfium.so
cc -std=c11 -Wall -Wextra -Wconversion -Werror -I "$stage/include" -I src-tauri/native/pdf \
    scripts/check-linux-pdf-source.c -L "$stage/lib" -lpdfium -o "$stage/check"
fixtures=scripts/native-http/fixtures
: > "$stage/empty.pdf"
LD_LIBRARY_PATH="$stage/lib" "$stage/check" 3<"$fixtures/to-unicode.pdf" 4<"$fixtures/locked.pdf" 5<"$stage/empty.pdf" 6<"$stage"
