#!/bin/sh
set -eu

release=vendor/libheif/release.json
version=$(jq -er .version "$release")
archive=libheif-$version.tar.gz
sha=$(jq -er .sha256 "$release")
cache=.check-tools/heif
build=${1:?build directory}
dest=${2:?package directory}
mkdir -p "$cache"
sh scripts/contract/download-verified.sh "$cache/$archive" \
    "https://github.com/strukturag/libheif/releases/download/v$version/$archive" "$sha"
tar --no-same-owner -xzf "$cache/$archive" -C "$build"
source_dir="$build/libheif-$version"
patch -s -d "$source_dir" -p1 < vendor/libheif/rgb-profile.patch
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
cp "$source_dir/COPYING" "$cache/$archive" vendor/libheif/rgb-profile.patch "$dest/libheif-source/"
