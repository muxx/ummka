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
source_files="$dest/libheif-source"
mkdir "$source_files"
cp "$cache/$archive" vendor/libheif/build.sh vendor/libheif/rgb-profile.patch "$source_files/"
sh "$source_files/build.sh" "$build"
gcc-13 -std=c11 -O0 -fanalyzer -Wall -Wextra -Wconversion -Werror -I"$build/install/include" \
    scripts/check-linux-heif-codecs.c -L"$build/install/lib" -Wl,-rpath,"$build/install/lib" \
    -lheif -o "$build/check-codecs"
"$build/check-codecs"
cp -L "$build/install/lib/libheif.so.1" "$dest/libheif.so.1"
cp "$build/libheif-$version/COPYING" "$source_files/"
