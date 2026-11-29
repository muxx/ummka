#!/bin/bash
set -euo pipefail

app="$1"
archive="$2"
# Test the actual directory entry. A plain file check can match ummka.app on APFS.
if [[ ${app##*/} != Ummka.app || -z $(find "$(dirname "$app")" -maxdepth 1 -type d -name Ummka.app -print -quit) ]]; then
    echo 'Expected a bundle named Ummka.app.' >&2
    exit 1
fi
for key in CFBundleName CFBundleDisplayName; do
    if [[ $(/usr/libexec/PlistBuddy -c "Print :$key" "$app/Contents/Info.plist") != Ummka ]]; then
        echo "Expected $key to be Ummka." >&2
        exit 1
    fi
done
codesign --verify --deep --strict "$app"

archive_dir=$(dirname "$archive")
mkdir -p "$archive_dir"
scratch=$(mktemp -d "$archive_dir/.macos-package.XXXXXXXX")
trap 'rm -rf "$scratch"' EXIT

ditto -c -k --keepParent "$app" "$scratch/app.zip"
ditto -x -k "$scratch/app.zip" "$scratch/unpacked"
unpacked_app=$(find "$scratch/unpacked" -maxdepth 1 -type d -name Ummka.app -print -quit)
if [[ -z "$unpacked_app" ]]; then
    echo 'Expected Ummka.app in the ZIP.' >&2
    exit 1
fi
codesign --verify --deep --strict "$unpacked_app"

# Mutate only the disposable extraction, leaving the ZIP intact.
icon="$unpacked_app/Contents/Resources/icon.icns"
test -f "$icon"
printf '\n' >> "$icon"
if codesign --verify --deep --strict "$unpacked_app"; then
    echo 'Strict verification accepted a modified macOS resource.' >&2
    exit 1
fi

mv -f "$scratch/app.zip" "$archive"
