#!/bin/sh
# Usage: sh build.sh /absolute/path/to/empty-build-directory
set -eu
source_files=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
build=${1:?build directory}
set -- "$source_files"/libheif-*.tar.gz
[ "$#" -eq 1 ] && [ -f "$1" ] || exit 1
archive=${1##*/}
version=${archive#libheif-}
version=${version%.tar.gz}
tar --no-same-owner -xzf "$source_files/$archive" -C "$build"
source_dir="$build/libheif-$version"
patch -s -d "$source_dir" -p1 < "$source_files/rgb-profile.patch"
cmake -S "$source_dir" -B "$build/cmake" -G Ninja -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_INSTALL_PREFIX="$build/install" -DCMAKE_INSTALL_LIBDIR=lib \
    -DBUILD_TESTING=OFF -DBUILD_DOCUMENTATION=OFF -DWITH_EXAMPLES=OFF -DWITH_GDK_PIXBUF=OFF \
    -DENABLE_PLUGIN_LOADING=OFF -DENABLE_MULTITHREADING_SUPPORT=OFF \
    -DWITH_AOM_DECODER=OFF -DWITH_AOM_ENCODER=OFF -DWITH_LIBDE265=OFF -DWITH_X265=OFF \
    -DWITH_X264=OFF -DWITH_OpenH264_DECODER=OFF -DWITH_FFMPEG_DECODER=ON -DWITH_LIBSHARPYUV=OFF
cmake --build "$build/cmake" --parallel 4
cmake --install "$build/cmake" --strip
