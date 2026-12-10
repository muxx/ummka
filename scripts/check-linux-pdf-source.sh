#!/bin/sh
# Exercise the common reader on a real glibc PDFium build.
set -eu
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
stage=$(mktemp -d "$cache/run.XXXXXX")
trap 'rm -rf "$stage"' EXIT

# Keep verified archives for offline checks. Parallel runs publish complete files only.
fetch() {
    name=$1
    digest=$2
    if [ ! -f "$cache/$name" ]; then
        curl -fsSL --retry 3 "$3" -o "$stage/$name"
        printf '%s  %s\n' "$digest" "$stage/$name" | sha256sum --check --status
        mv -f "$stage/$name" "$cache/$name"
    fi
    printf '%s  %s\n' "$digest" "$cache/$name" | sha256sum --check --status
}
cli_name=gh_${verifier}_linux_${cli_arch}
fetch "$cli_name.tar.gz" "$(property "verifier.linux_$cli_arch")" \
    "https://github.com/cli/cli/releases/download/v$verifier/$cli_name.tar.gz"
tar --no-same-owner -xzf "$cache/$cli_name.tar.gz" -C "$stage" "$cli_name/bin/gh"

engine=pdfium-linux-$arch.tgz
fetch "$engine" "$(property "linux.$arch.archive")" \
    "https://github.com/bblanchon/pdfium-binaries/releases/download/chromium%2F$version/$engine"
archive=$cache/$engine
"$stage/$cli_name/bin/gh" attestation verify "$archive" --repo bblanchon/pdfium-binaries \
    --signer-workflow bblanchon/pdfium-binaries/.github/workflows/build-all.yml \
    --source-digest "$recipe" --bundle "$supply/provenance.jsonl" --custom-trusted-root "$supply/trusted-root.jsonl"
tar --no-same-owner -xzf "$archive" -C "$stage" include/fpdfview.h lib/libpdfium.so
cc -std=c11 -Wall -Wextra -Wconversion -Werror -I "$stage/include" -I src-tauri/native/pdf \
    scripts/check-linux-pdf-source.c -L "$stage/lib" -lpdfium -o "$stage/check"
fixtures=scripts/native-http/fixtures
: > "$stage/empty.pdf"
printf 'This fixture is not a PDF.\n' > "$stage/invalid.pdf"
cp "$stage/invalid.pdf" "$stage/write-only.pdf"
LD_LIBRARY_PATH="$stage/lib" "$stage/check" 3<"$fixtures/to-unicode.pdf" 4<"$fixtures/locked.pdf" \
    5<"$stage/empty.pdf" 6<"$stage" 7<"$stage/invalid.pdf" 8>>"$stage/write-only.pdf"
