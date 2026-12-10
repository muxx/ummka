#!/bin/sh
set -eu
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
sh scripts/prepare-linux-pdfium.sh "$stage"
native=src-tauri/native/pdf
mkdir "$stage/pdf"
gcc-13 -std=c11 -O2 -Wall -Wextra -Wconversion -Werror -I "$stage/include" -I "$native" \
    "$native/LinuxReader.c" -L "$stage/lib" -Wl,-z,now,-z,relro,-rpath,\$ORIGIN -lpdfium -lseccomp -o "$stage/pdf/ummka-pdf-reader"
chmod 755 "$stage/pdf/ummka-pdf-reader"
mv "$stage/lib/libpdfium.so" "$stage/LICENSE" "$stage/licenses" "$stage/pdf/"
cp vendor/pdfium-android/NOTICE.txt "$stage/pdf/"
dest=src-tauri/target/linux-pdf
mkdir -p src-tauri/target
rm -rf "$dest"
mv "$stage/pdf" "$dest"
