#!/bin/sh
set -eu

npm run tauri -- bundle --debug --bundles deb --ci
version=$(node -p "require('./package.json').version")
arch=$(dpkg --print-architecture)
package="${CARGO_TARGET_DIR:-src-tauri/target}/debug/bundle/deb/Ummka_${version}_${arch}.deb"
test "$(dpkg-deb -f "$package" Package)" = ummka
test "$(dpkg-deb -f "$package" Version)" = "$version"
test "$(dpkg-deb -f "$package" Architecture)" = "$arch"
mkdir -p artifacts
cp "$package" "artifacts/ummka-linux-preview-$arch.deb"
