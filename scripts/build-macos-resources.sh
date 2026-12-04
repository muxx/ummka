#!/bin/sh
set -eu
sh scripts/build-macos-pdf.sh
sounds=src-tauri/target/mac-notification-sounds
mkdir -p "$sounds"
for input in public/sounds/notifications/*.mp3; do
    name=$(basename "$input" .mp3)
    afconvert -f caff -d LEI16 "$input" "$sounds/$name.caf"
done
