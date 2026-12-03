#!/usr/bin/env bash
set -euo pipefail

apk=${1:?Pass the path to the signed APK}
apksigner="${ANDROID_HOME:?}/build-tools/36.0.0/apksigner"
association="$(dirname "$0")/../docs/assetlinks.json"
expected=$(jq -er '.[0].target | select(.package_name == "muxx.ummka")
  | .sha256_cert_fingerprints | select(length == 1) | .[0]
  | gsub(":"; "") | ascii_downcase | select(test("^[0-9a-f]{64}$"))' "$association")
actual=$("$apksigner" verify --print-certs "$apk" |
  awk -F ': ' '/^Signer #[0-9]+ certificate SHA-256 digest:/ { print tolower($2) }')
if [[ "$actual" != "$expected" ]]; then
  echo "APK signer differs from the published Ummka release certificate." >&2
  exit 3
fi
