# Release a new version

1. Start a `no-macos/release/vX.Y.Z` branch from `master`. Run `npm version X.Y.Z --no-git-tag-version` to update `package.json` and `package-lock.json`. Commit both files and open a PR into `master`.
2. Merge once all required PR checks pass. The `no-macos/` prefix skips the PR's macOS job. CI on the release tag builds and checks both macOS and Android.
3. Fetch `origin/master` and push an annotated `vX.Y.Z` tag on the PR's merge commit. The tag must match the version in `package.json` on that commit. Replace `X.Y.Z` and `MERGE_SHA` with the release version and the PR's merge SHA.

   ```sh
   git fetch origin master
   git tag -a vX.Y.Z MERGE_SHA -m 'Ummka vX.Y.Z'
   git push origin refs/tags/vX.Y.Z
   ```

4. Wait for the tag's **Native host** workflow to publish the GitHub release. Check that it includes `ummka-macos-arm64.zip`, `ummka-android-arm64.apk`, the signed macOS update archive and its `.sig`, and `latest.json`. Check that the manifest has the release version, the macOS update URL and signature, and the Android version code and APK SHA-256.
5. Edit the generated GitHub release notes in English. Describe the user-visible changes and keep the link to the full changelog.

For signing setup and platform checks, see [macOS](releasing-macos.md) and [Android](releasing-android.md).
