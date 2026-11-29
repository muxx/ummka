# Android PDFium supply

The Android build uses [GitHub CLI 2.106.0](https://github.com/cli/cli/releases/tag/v2.106.0) for offline attestation verification. Gradle resolves the host-specific verifier archive, checks its pinned SHA-256 and runs that executable. No GitHub account, token or system installation of `gh` is needed. Gradle resolves the selected Android ABIs
from the upstream release into its normal dependency cache. A warmed build
works with Gradle's `--offline`. After Tauri has generated its Android
project files, run `./gradlew --offline :app:prepareArm64ReleasePdfium` in
`src-tauri/gen/android` to check the warm ARM64 supply. The installed app
contains the engine and its third-party notices under `assets/licenses/pdfium`.

Build all four release variants with
`npm run tauri -- android build --ci --apk --split-per-abi -- --locked`.
Omit `--split-per-abi` for a universal APK. To verify the packaged bytes, pass
the APK and its expected Android ABI names to `sh scripts/check-pdfium-apk.sh`.
The Android HTTP fixture also verifies the selected APK and loads its bundled
engine on a disconnected emulator after removing the fixture connections.

The release is PDFium Chromium 8179, built without V8 or XFA. The lock
records both the [PDFium source](https://pdfium.googlesource.com/pdfium/+/66ed17ef8fa00526ba3e2633361b6cc312321dc9)
and the [packager workflow](https://github.com/bblanchon/pdfium-binaries/tree/02feff9f75486f5caac18147db45087b6ffbbec6).
The signed evidence identifies the packager commit and archive digests. The
packager fetches a source branch and unpinned depot_tools, so independently
rebuilding byte-identical upstream archives has not been established.

When updating, inspect the recipe and revision, build flags, Android minimum,
ELF alignment and dependencies for every ABI. Download its GitHub Actions
SLSA attestation with `gh attestation download <archive> --repo
bblanchon/pdfium-binaries` and obtain the trust roots with `gh attestation
trusted-root`. Compare the full license inventory, required acknowledgments,
public headers and artifact digests before updating release.properties and
the evidence. One signed statement covers the four archives of this release.
