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
# The URI association belongs to the distribution package and its disposable runner.
build_profile=debug
case "${1:-}" in
    '') register_links=false ;;
    --register-links) register_links=true ;;
    --release-with-links) register_links=true; build_profile=release ;;
    *) exit 2 ;;
esac
set --
if "$register_links"; then
    set -- --config '{"plugins":{"deep-link":{"desktop":{"schemes":["ummka"]}}}}'
fi
if [ "$build_profile" = debug ]; then
    set -- "$@" --debug
fi
# Check the installed executable against the exact Cargo build selected above.
npm run tauri -- bundle "$@" --no-binary-patching --bundles deb --target "${CARGO_BUILD_TARGET:?run make package-linux-preview}" --ci
version=$(node -p "require('./package.json').version")
arch=$(dpkg --print-architecture)
profile="$CARGO_TARGET_DIR/$CARGO_BUILD_TARGET/$build_profile"
package="$profile/bundle/deb/Ummka_${version}_${arch}.deb"
test "$(dpkg-deb -f "$package" Package)" = ummka
test "$(dpkg-deb -f "$package" Version)" = "$version"
test "$(dpkg-deb -f "$package" Architecture)" = "$arch"
dpkg-deb --fsys-tarfile "$package" | tar -xO usr/bin/ummka | cmp "$profile/ummka" -
launcher=$(dpkg-deb --fsys-tarfile "$package" | tar -xO usr/share/applications/Ummka.desktop)
if "$register_links"; then
    printf '%s\n' "$launcher" | grep -Fx 'MimeType=x-scheme-handler/ummka'
elif printf '%s\n' "$launcher" | grep -q '^MimeType='; then
    echo 'Local test package advertises an association' >&2
    exit 1
fi
mkdir -p artifacts
cp "$package" "artifacts/ummka-linux-preview-$arch.deb"
