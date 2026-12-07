#!/bin/sh
set -eu

# Cargo resolves relative target directories from the caller; Tauri bundles from src-tauri.
CARGO_TARGET_DIR=$(cargo metadata --manifest-path src-tauri/Cargo.toml --locked --format-version 1 --no-deps |
  node -p "JSON.parse(require('node:fs').readFileSync(0, 'utf8')).target_directory")
export CARGO_TARGET_DIR
npm run tauri -- bundle --debug --bundles deb --ci
version=$(node -p "require('./package.json').version")
arch=$(dpkg --print-architecture)
package="${CARGO_TARGET_DIR}/debug/bundle/deb/Ummka_${version}_${arch}.deb"
test "$(dpkg-deb -f "$package" Package)" = ummka
test "$(dpkg-deb -f "$package" Version)" = "$version"
test "$(dpkg-deb -f "$package" Architecture)" = "$arch"
mkdir -p artifacts
cp "$package" "artifacts/ummka-linux-preview-$arch.deb"
