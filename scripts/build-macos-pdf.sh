#!/bin/sh
set -eu
source_dir=src-tauri/native/pdf/macos
bundle=src-tauri/target/pdf-reader/Reader.xpc
mkdir -p "$bundle/Contents/MacOS"
cp "$source_dir/Info.plist" "$bundle/Contents/Info.plist"
for source in "$source_dir/Service.m" "$source_dir/Client.m" "$source_dir/ImagePixels.m"; do
    xcrun clang --analyze -Xanalyzer -analyzer-werror -Xanalyzer -analyzer-output=text -fobjc-arc "$source"
done
set --
if [ -n "${UMMKA_PDF_TEST_CANARY:-}" ]; then
    test -f "$UMMKA_PDF_TEST_CANARY"
    set -- scripts/webview-check/pdf-isolation.m "-DUMMKA_PDF_CANARY=\"$UMMKA_PDF_TEST_CANARY\"" "-DUMMKA_PDF_PORT=${UMMKA_PDF_TEST_PORT:?}"
fi
xcrun clang -arch arm64 -arch x86_64 -mmacosx-version-min=10.13 -O2 -fobjc-arc \
    -Wall -Wextra -Wconversion -Werror -framework Foundation -framework PDFKit -framework CoreGraphics -framework ImageIO \
    "$source_dir/Service.m" "$source_dir/ImagePixels.m" "$@" -o "$bundle/Contents/MacOS/Reader"
codesign --force --sign "${APPLE_SIGNING_IDENTITY:--}" --options runtime \
    --entitlements "$source_dir/entitlements.plist" "$bundle"
codesign --verify --strict "$bundle"
