#!/bin/sh
set -eu

version=1.23.7
archive=libheif-$version.tar.gz
sha=f7483e818503ea6224c8863e4a56ac02c7089021a98472c811c12aa19faf2475
cache=.check-tools/heif
build=${1:?build directory}
dest=${2:?package directory}
mkdir -p "$cache"
sh scripts/contract/download-verified.sh "$cache/$archive" \
    "https://github.com/strukturag/libheif/releases/download/v$version/$archive" "$sha"
tar --no-same-owner -xzf "$cache/$archive" -C "$build"
source_dir="$build/libheif-$version"
cmake -S "$source_dir" -B "$build/cmake" -G Ninja -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_INSTALL_PREFIX="$build/install" -DCMAKE_INSTALL_LIBDIR=lib \
    -DBUILD_TESTING=OFF -DBUILD_DOCUMENTATION=OFF -DWITH_EXAMPLES=OFF -DWITH_GDK_PIXBUF=OFF \
    -DENABLE_PLUGIN_LOADING=OFF -DENABLE_MULTITHREADING_SUPPORT=OFF \
    -DWITH_AOM_DECODER=OFF -DWITH_AOM_ENCODER=OFF -DWITH_LIBDE265=OFF -DWITH_X265=OFF \
    -DWITH_X264=OFF -DWITH_OpenH264_DECODER=OFF -DWITH_FFMPEG_DECODER=ON -DWITH_LIBSHARPYUV=OFF
cmake --build "$build/cmake" --parallel 4
cmake --install "$build/cmake" --strip
gcc-13 -std=c11 -O0 -fanalyzer -Wall -Wextra -Wconversion -Werror -I"$build/install/include" \
    scripts/check-linux-heif-codecs.c -L"$build/install/lib" -Wl,-rpath,"$build/install/lib" \
    -lheif -o "$build/check-codecs"
"$build/check-codecs"
cp -L "$build/install/lib/libheif.so.1" "$dest/libheif.so.1"
mkdir -p "$dest/libheif-source"
cp "$source_dir/COPYING" "$cache/$archive" "$dest/libheif-source/"
