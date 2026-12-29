#!/bin/sh
set -e

cd "$SRCROOT/../../.."
exec node_modules/.bin/tauri ios xcode-script \
  --platform "$PLATFORM_DISPLAY_NAME" --sdk-root "$SDKROOT" \
  --framework-search-paths "$FRAMEWORK_SEARCH_PATHS" \
  --header-search-paths "$HEADER_SEARCH_PATHS" \
  --gcc-preprocessor-definitions "$GCC_PREPROCESSOR_DEFINITIONS" \
  --configuration "$CONFIGURATION" "$ARCHS"
