#!/bin/sh
set -eu
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
sh scripts/prepare-linux-pdfium.sh "$stage"
gcc-13 -std=c11 -O0 -fanalyzer -Wall -Wextra -Wconversion -Werror \
    -I "$stage/include" -I src-tauri/native/pdf -c src-tauri/native/pdf/LinuxReader.c -o "$stage/reader.o"
gcc-13 -std=c11 -Wall -Wextra -Wconversion -Werror -I "$stage/include" -I src-tauri/native/pdf \
    scripts/check-linux-pdf-source.c -Wl,--wrap=FPDF_LoadCustomDocument,--wrap=FPDF_CloseDocument \
    -L "$stage/lib" -lpdfium -o "$stage/check"
fixtures=scripts/native-http/fixtures
: > "$stage/empty.pdf"
printf 'This fixture is not a PDF.\n' > "$stage/invalid.pdf"
cp "$stage/invalid.pdf" "$stage/write-only.pdf"
LD_LIBRARY_PATH="$stage/lib" "$stage/check" "$fixtures/zero-pages.pdf" 3<"$fixtures/to-unicode.pdf" 4<"$fixtures/locked.pdf" \
    5<"$stage/empty.pdf" 6<"$stage" 7<"$stage/invalid.pdf" 8>>"$stage/write-only.pdf"
gcc-13 -std=c11 -Wall -Wextra -Werror -I src-tauri/native/pdf \
    scripts/check-linux-pdf-sandbox.c -lseccomp -o "$stage/check-sandbox"
"$stage/check-sandbox" "$stage/invalid.pdf"
