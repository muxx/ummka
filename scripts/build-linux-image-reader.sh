#!/bin/sh
set -eu
native=src-tauri/native/image
dest=src-tauri/target/linux-image
mkdir -p "$dest"
for source in "$native"/*.c; do
    gcc-13 -std=c11 -O0 -fanalyzer -Wall -Wextra -Wconversion -Werror -c "$source" -o /dev/null
done
gcc-13 -std=c11 -O2 -Wall -Wextra -Wconversion -Werror \
    "$native"/*.c \
    -Wl,-z,now,-z,relro -lpng -lgif -ljpeg -lexif -llcms2 -lwebpdemux -lwebp -lm -lseccomp -o "$dest/ummka-image-reader"
