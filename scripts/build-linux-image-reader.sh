#!/bin/sh
set -eu
native=src-tauri/native/image
dest=src-tauri/target/linux-image
mkdir -p "$dest"
build=$(mktemp -d)
trap 'rm -rf "$build"' EXIT
sh scripts/build-linux-heif.sh "$build" "$dest"
for source in "$native"/*.c; do
    gcc-13 -I"$build/install/include" -std=c11 -O0 -fanalyzer -Wall -Wextra -Wconversion -Werror -c "$source" -o /dev/null
done
set -- -std=c11 -O2 -Wall -Wextra -Wconversion -Werror -Wl,-z,now,-z,relro
gcc-13 "$@" "$native/LinuxImage.c" "$native/LinuxPictures.c" "$native/LinuxPng.c" \
    "$native/LinuxJpeg.c" "$native/LinuxGif.c" "$native/LinuxExif.c" "$native/LinuxWebp.c" \
    "$native/WebpFrame.c" -lpng -lgif -ljpeg -lexif -llcms2 -lwebpdemux -lwebp -lm -lseccomp \
    -o "$dest/ummka-image-reader"
gcc-13 "$@" -I"$build/install/include" "$native/LinuxImage.c" "$native/LinuxHeif.c" \
    -L"$build/install/lib" -Wl,-rpath,\$ORIGIN -lheif -lavutil -llcms2 -lm -lseccomp -o "$dest/ummka-heif-reader"
