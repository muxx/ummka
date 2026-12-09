#!/bin/sh
set -eu

# Cargo resolves relative target directories from the caller; Tauri bundles from src-tauri.
CARGO_TARGET_DIR=$(cargo metadata --manifest-path src-tauri/Cargo.toml --locked --format-version 1 --no-deps |
  node -p "JSON.parse(require('node:fs').readFileSync(0, 'utf8')).target_directory")
export CARGO_TARGET_DIR
# The desktop sound service reads PCM WAV, including on libcanberra desktops.
sounds=src-tauri/target/linux-notification-sounds
mkdir -p "$sounds"
for input in public/sounds/notifications/*.mp3; do
    name=$(basename "$input" .mp3)
    mpg123 -q -w "$sounds/$name.wav" "$input"
done
# The preview has no updater. Keep the executable byte-identical to the tested host.
npm run tauri -- bundle --no-binary-patching --debug --bundles deb --target "${CARGO_BUILD_TARGET:?run make package-linux-preview}" --ci
version=$(node -p "require('./package.json').version")
arch=$(dpkg --print-architecture)
profile="$CARGO_TARGET_DIR/$CARGO_BUILD_TARGET/debug"
package="$profile/bundle/deb/Ummka_${version}_${arch}.deb"
test "$(dpkg-deb -f "$package" Package)" = ummka
test "$(dpkg-deb -f "$package" Version)" = "$version"
test "$(dpkg-deb -f "$package" Architecture)" = "$arch"
dpkg-deb --fsys-tarfile "$package" | tar -xO usr/bin/ummka | cmp "$profile/ummka" -
mkdir -p artifacts
cp "$package" "artifacts/ummka-linux-preview-$arch.deb"
