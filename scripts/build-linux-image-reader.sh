#!/bin/sh
set -eu
native=src-tauri/native/image
dest=src-tauri/target/linux-image
mkdir -p "$dest"
for source in "$native"/*.c; do
    gcc-13 -std=c11 -O0 -fanalyzer -Wall -Wextra -Wconversion -Werror -c "$source" -o /dev/null
done
gcc-13 -std=c11 -O2 -Wall -Wextra -Wconversion -Werror \
    "$native/LinuxImage.c" "$native/LinuxPng.c" "$native/LinuxJpeg.c" \
    -Wl,-z,now,-z,relro -lpng -ljpeg -lexif -llcms2 -lseccomp -o "$dest/ummka-image-reader"
