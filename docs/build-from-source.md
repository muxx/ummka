# Build from source

Use Node.js 26.13.1 with its bundled npm 11.20.0, and install Rust through rustup. The repository selects Rust 1.95.0, rustfmt and Clippy. Install the locked JavaScript dependencies from the root of the checkout.

```sh
npm ci
```

Run `make check-js` for Biome, Knip, and the platform-independent UI and REST tests. GitHub Actions runs this target on Ubuntu in parallel with the native jobs.

The Linux reader check uses GCC 13.3.0 (Ubuntu 24.04 package `gcc-13`) and downloads the pinned GitHub CLI verifier and PDFium archive into `.check-tools/pdfium`. After the first run, `sh scripts/check-linux-pdf-source.sh` verifies the same archives, analyzes the Linux worker and its sandbox policy with GCC’s `-fanalyzer -Werror`, and opens the fixtures offline. Packaging uses the same verified archive. The deb installs the reader, PDFium and its license notices under `/usr/lib/Ummka/pdf`. The reader receives a read-only document and a private socket. It installs its seccomp policy before PDFium reads the first byte. With the test desktop disconnected from both networks, CI checks the installed reader against the same Unicode, rotated, scanned and text-limit pages used on Android. For both page rotations, it compares four rendered regions with the full page at 300% zoom. It also checks password-protected files, incomplete pixel transfers, and closing or signing out during an active read.

The Linux attachment image reader decodes PNG with libpng and JPEG with libjpeg, then uses LittleCMS for embedded color profiles. For original JPEGs it reads orientation with libexif. For original WebP files, Android and Linux share the first-frame renderer. Linux links system libwebp and libwebpdemux and converts embedded profiles with LittleCMS. Server thumbnails and previews retain their delivered orientation. It runs once per image under the PDF reader’s syscall filter. The Debian package records the codec library dependencies from the compiled executable. CI checks the installed reader offline with the shared attachment fixtures.

The Linux image reader builds libheif 1.23.7 from the pinned release archive with its built-in FFmpeg decoder. The DEB includes the replaceable shared library, upstream license, corresponding source and the color metadata patch in `/usr/lib/Ummka/image`. The distribution supplies libavcodec, libavutil and libjpeg. The reader decodes local HEIC originals on the existing image queue. The release manifest supplies the version for the build and the NVD check in `make check-linux`.

The amd64 release uses one DEB. Ubuntu 24.04 builds the application and the readers for FFmpeg 6 and libjpeg 8. Docker builds the FFmpeg 8 reader on Ubuntu 26.04 and the FFmpeg 7 and libjpeg 62 readers on Debian 13 from the same sources. The launchers select compatible readers at runtime. Development packages use the build host’s ABI.

The Linux DEB job shares downloaded Ubuntu packages across its clean containers. Each container fetches signed indexes before adding the local package mirror. Only master seeds the weekly Actions cache. To try it locally, create a dedicated directory writable by Docker and traversable by the container’s `_apt` user.

```sh
UMMKA_APT_CACHE=$(mktemp -d)
chmod 0755 "$UMMKA_APT_CACHE"
export UMMKA_APT_CACHE
```

Repeat the package check. Look for a `Get:` from `file:/ummka-apt` without a subsequent `Ign:` or HTTP download for the same package and version. Unset the variable to skip the mirror. If Ubuntu reports a hash mismatch on a cached archive, discard that cache and repeat the check with the current indexes.

Run `sh scripts/check-ubuntu-mirror-recovery.sh` to test same-size corruption and recovery on Ubuntu 24.04 and 26.04. It uses disposable mirrors and does not change your cache.

**Linux host.** On Ubuntu 24.04, install the native libraries and run the Linux build and tests.

```sh
sudo apt-get install jq patch gcc-13 g++ cmake ninja-build libavcodec-dev libavutil-dev dpkg-dev libseccomp-dev libpng-dev libjpeg-dev libexif-dev liblcms2-dev libwebp-dev libgif-dev libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev xvfb xauth weston openbox marco mate-settings-daemon-common x11-utils xdotool dbus-x11 dunst mpg123 gjs gir1.2-atspi-2.0 at-spi2-core gnome-keyring
make check-linux
```

The packaged Linux window loads the bundled interface and plays video through a temporary HTTP listener on 127.0.0.1. Playback works with a manual desktop proxy and an empty bypass list. Mattermost requests use the native Rust transport. External links open in the system browser.

Saving a file uses a GTK dialog on Linux, including on KDE. CI exercises the dialog on isolated X11 and Wayland displays. Session restoration uses the desktop Secret Service. CI checks it against a disposable keyring on a private D-Bus. A separate XDG data profile has separate sessions and cached originals.

GTK 3 can reuse one Wayland drag context for successive gestures on the same seat. To check attachment selection, drag file A over the editor until the outline appears, move outside the editor and release over the source window. Drag file B into the same editor. Wait for B to appear in the attachment list and verify the list contains only B. Repeat in an open thread.

**Linux APT checks.** Run `npm ci` for the Tauri signer, then `make check-linux-apt` on Linux with jq, GnuPG, `dpkg-dev`, `apt-utils`, `xz-utils` and the pinned Rust toolchain. Docker needs local `linux/amd64` images for `ubuntu:24.04`, `ubuntu:26.04` and `debian:13-slim`. On arm64, Docker must be able to run amd64 containers. Install the `x86_64-unknown-linux-gnu` Rust target and a compatible GNU linker. The script defaults to `x86_64-linux-gnu-gcc` on arm64.

The offline containers use synthetic DEBs with disposable repository and release keys. Test a normal upgrade and an authorized installation separately. The latter must fetch the selected DEB once, install only required dependencies and pass the verified file to dpkg. The tests invoke the installer directly inside each container. They do not exercise a graphical authorization prompt.

The unprivileged check combines a fresh, signed Ummka index with the system indexes for configured sources. Compare the effective paths and enabled package targets for `apt`, `apt-get` and `apt-cache`. APT must load both `ummka.sources` and `ummka.pref` through its active main files or fragments. Check access only to the cache builder’s targets (`Packages`, `Sources` and `Translations`) and their release metadata. APT reads the uncompressed index first. Compare the compressed fallback order across commands, including command-specific defaults inherited when the target has no explicit order.

Extend the [signed fixtures](../scripts/check-linux-apt-client.sh) when changing the private refresh configuration or which indexes a command selects. The private refresh must suppress all system APT update hooks, including `Post-Invoke-Stats` when statistics are enabled. Compare the offer with `apt -s upgrade`. Disabled optional paths and unrelated files must leave the offer intact. Unreadable active sources, preferences, indexes or release metadata must stop it.

When a DEB feature invokes a separately packaged system executable, add its provider to that feature’s dependencies. Compare `dpkg-deb -f artifacts/ummka-linux-preview-amd64.deb Depends` after each build. Only the APT-enabled build should add `pkexec`, `apt` and `util-linux`. The ordinary build must keep its existing dependencies.

**One-time GitHub transport in the Linux helper.** On an APT-enabled build the user can choose GitHub for a single transfer. The app keeps the APT installer and never switches automatically. The unprivileged `--check-github` command retries the signed index first. Only an unavailable index and a configured key checksum allow a lookup of the latest stable GitHub release. The privileged helper repeats these checks and matches the offered version and SHA256. Administrator pins still apply when the GitHub version is absent from the cached index. APT evaluates the proposed version in a temporary policy view of the configured Ummka source before the download and again before installation. This view can block the update. It never supplies packages, dependencies or signatures.

The app remembers the first digest from the signed APT index for each offered version until the app exits. A GitHub lookup must match any known APT digest. Its digest stays with the one-time offer for revalidation after authorization. To test recovery, start a fresh session with the index offline. Check GitHub, leave the offer untouched, then restore a signed index with a different digest for the same version. Check now must show the APT offer and retire the GitHub action. After a signature or identity error, a successful APT check clears the error even when no update is available. The previously recorded APT digests still apply.

Test a skipped release with 1.0.8 installed and 1.0.9 in the system APT cache. If the app has not offered 1.0.9, Check GitHub can offer 1.0.10 during an outage when the helper accepts the source and priorities. Repeat after the app has offered 1.0.9 through APT. In the same session and setup, the GitHub lookup must reject 1.0.10 with `deb-changed` before authorization or download. Restore the index and check again. A new APT offer for 1.0.10 requires a fresh click.

In the signed fixture, install 1.0.8, cache 1.0.9 and serve 1.0.10 on GitHub with the index offline. Pin 1.0.10 to -1, then to 700. Both the unprivileged check and the authorized request must reject each override before downloading the DEB. Repeat with a pin on 1.0.9, including one applied during staging. Verify that 1.0.8 stays installed. Remove the pin and confirm the upgrade succeeds.

For a live index, the `github ` prefix on the existing `--apt` request requires a failed APT download of that same archive. The helper consumes the record under the installation lock, matching the caller, setup, version and digest. A dependency error never authorizes a GitHub transfer. The caller cannot supply a URL or path. The helper downloads as `_apt`, copies the DEB into root-owned storage and uses the existing release key and archive checks before APT installs the protected copy without another download.

**Linux DEB command contract.** By default, the host omits `deb` and uses the GitHub updater. For an isolated amd64 test, run `UMMKA_DEB_APT_UPDATES=1 UMMKA_RELEASE_UPDATES=1 make package-linux-preview`. This includes the matching helper without adding a repository or a key. Test with a separate user profile and a graphical polkit agent. Check that the normal package and AppImage omit the helper. For an APT-enabled host, test both the card and Settings against these command outcomes before enabling the integration.

- `check_app_update` returns an offer with `deb: {source, id}` or null. After a transient GitHub manifest failure, return the same verified offer with `downloaded: true` and `cached: true` only if APT is still disconnected and the host still holds the archive for that ID and version. Check offline that Install works without a second download. A rejected check, null or a changed source retires the previous action. Never infer archive validity from a network error.
- `download_app_update` and `install_app_update` must validate the ID, source and version again. On `deb-changed`, discard the action and check again. Even the same version requires a fresh click. Try switching sources with a downloaded archive, then failing the replacement check.
- All three commands can refuse an action. Return `deb-unconfigured` for incomplete setup, `deb-permissions` for unsafe file access or `deb-held` for a held package. Both surfaces must remove the old action and show localized setup or recovery help. Put Ummka on hold between check and installation. Confirm that Install and Retry are absent, release the hold and use Check now to obtain a new offer.

During authorization, package checks, download, installation and verification, switch between the card and Settings. Both must show the current step and prevent a second command. Cancel the system prompt and check that only a new click requests permission again.

After a successful APT install, retire the offer. If `installed_app_update` fails or returns null, Retry and polling must read the installed version again without a second installation. Offer Restart only after confirmation. A rejected read means the installed state is unknown. A successful null read means no newer configured version was confirmed, which can also happen during package configuration. Retry and polling only read the package. Check now and the daily check may ask the host for a new offer after a successful null read. Test a failed first read followed by a rollback to the running version. The host must recheck the package state and issue a fresh ID. Installation requires another click.

Check both surfaces at startup, on Check now and during the index refresh before installation. Serve an unsigned Release with previously valid system lists. APT must stop with `deb-invalid`, show a signature error and require a new check. Return HTTP 503 for InRelease. For `deb-index-unavailable`, show connection and repository availability guidance without assuming a package download started. Check GitHub sends `github: true` to `check_app_update`. If APT has recovered, show a fresh APT result. Otherwise a GitHub offer needs a separate Update from GitHub click before `install_app_update` receives `github: true`. Reserve `deb-network` for package transport errors. Neither failure should trigger automatic installation or a switch to GitHub.

For both callers, an explicit signature failure (including truncated signed data) takes precedence over storage or transport diagnostics. Show `deb-invalid` and require a new check. APT may append an unsigned InRelease summary when a fetch fails. A full disk with that summary still means `deb-space`: Retry repeats the check or, during installation, retries the existing offer after the user frees space. During index refresh, HTTP 408, 429 and 503 mean `deb-index-unavailable` and require a new check. A rejected redirect remains an APT error. Never install on a failed refresh. Check an expired or future-dated index, a wrong file size and a same-size checksum mismatch. Both surfaces should mention validity and integrity. The guide should cover checking the clock, waiting for synchronization and contacting the repository administrator.

During download, HTTP 408, 429 and 503 for the selected Ummka archive return `deb-network`. Only after recording the failed transfer does the helper also print `archive-unavailable`. With this marker, a network failure or HTTP 404 for the selected DEB becomes `deb-archive-offline`. Update from GitHub uses the same version and digest. A missing package without that marker still requires a new APT check. For a dependency URL, return `deb-dependencies` and check for a new offer instead. Repeat both index and archive requests with a server that closes the connection halfway through the declared response body. An explicit remote close should allow the same retry actions as HTTP 503.

Repeat the temporary HTTP failures through a local CONNECT proxy configured with `Acquire::https::Proxy`. A 408, 429 or 503 in the proxy status line must have the same retry behavior as a direct response. A proxy authentication refusal or proxy 404 must not be interpreted as a temporary transfer failure or a missing Ummka package. Try a proxy that accepts the connection but never answers CONNECT, then one that drops the tunnel after the first TLS record. Check for the same actions as on a direct transfer. Interrupt a GitHub download and press Retry. The app must check APT again without installing. Repeat on the card and in Settings, in both languages. Certificate verification failures must remain separate.

After `deb-busy`, `deb_installer_busy` checks kernel locks without elevated privileges. Use the archive directory selected by APT and both dpkg locks (`lock-frontend` and `lock`) beside the configured `Dir::State::status` and under `/var/lib/dpkg`. A status symlink can refer to the same database while APT uses a different lock directory. If the paths or lock state cannot be verified, report that the user should try later. The probe never authorizes or installs a package.

In a disposable system, set a custom `Dir::Cache::archives` and point `Dir::State::status` at a symlink to the system status file in another directory. Hold a POSIX write lock on the custom archive lock and each alternate dpkg lock in turn. After a busy response, verify that Retry stays disabled on the card and in Settings and Check now cannot bypass the wait. Keep a separate POSIX lock on `/var/lib/apt/lists/lock` throughout. Release only the archive or dpkg lock without deleting the file. Retry should become available without another authorization request until the user clicks it.

On a local Linux filesystem, match the lock mechanism as well as the device and inode. The helper uses `flock` on `/run/ummka-apt.lock`. APT and dpkg use POSIX record locks, which also conflict with open file description locks. Hold both a record lock and an independent `flock` on the archive lock file. Releasing just the record lock must enable Retry. A `flock` on the helper lock must still block Retry.

On both surfaces, press the disabled Retry button, release the package lock and then release the pointer over the enabled button. Repeat with a mouse and touch. The installer call count must not change until a fresh activation. Keep keyboard focus on Retry, hold Space across the transition, then release it. Only a new key press should activate Retry.

Test input across a daily check in Settings and on the card. Hold Space on Download, replace the GitHub offer with APT for the same version, then release Space. No command should run. A gesture belongs to the command, source, ID and version shown when it began. Check that an unchanged offer retains focus. On the permissions card, hold Space on Check now and let an external upgrade change the action to Restart. Releasing Space must do nothing. Activate Restart again to restart the confirmed version.

**Linux AppImage.** On x86-64, run `make package-linux-appimage` with Docker or `make package-linux-appimage CONTAINER_ENGINE=podman`. The Ubuntu 24.04 container exports an executable preview and zsync file into `artifacts/`. The preview uses its own `io.github.muxx.ummka.appimage` profile, omits URL associations and disables in-app release checks. Keep it separate from installed releases.

On x86-64 Linux, run `make check-appimage-container` with Docker or add `CONTAINER_ENGINE=podman`. CI runs the same check. Hadolint and Trivy check the Dockerfile. Trivy scans the Ubuntu toolchain stage, including its apt packages, before the application build. High and critical configuration findings and high and critical vulnerabilities with an available Ubuntu fix fail the check. The full report in `artifacts/trivy-appimage.json` includes unfixed advisories.

CI runs `sh scripts/package-linux-appimage.sh --candidate` on a disposable Ubuntu 24.04 runner with the production profile and links. Only tagged release builds enable in-app updates and embed the production update source for AppImage helpers. Preview and branch builds still generate a zsync file for local reconstruction tests. The build verifies the AppRun, linuxdeploy and embedded AppImage runtime downloads against pinned checksums.

When upgrading [type2-runtime](https://github.com/AppImage/type2-runtime), update the commit and SHA-256 next to `LDAI_RUNTIME_FILE` in `scripts/package-linux-appimage.sh`. Check the new runtime’s section offsets with `readelf -SW runtime-x86_64` and adjust the two `cmp` ranges if the layout changed. Run `make package-linux-appimage` to verify that the executable prefix matches the staged runtime before the build runs the image. Only the digest and update metadata sections are excluded from the comparison. Recheck the extracted directory naming convention used for restart with `sh scripts/check-appimage-upgrade.sh OLD.AppImage NEW.AppImage` on Linux with squashfs-tools, Xvfb, xdotool and a session bus. Repeat with a third argument of `fuse` on a host with FUSE 3 and access to `/dev/fuse` to verify that restart releases the old mount.

**Linux preview package.** On Debian or Ubuntu, run `make package-linux-preview` after installing the Linux build dependencies above. The Linux targets use the Rust host triple for both Cargo and Tauri. The package under `artifacts/` contains the checked development binary, embedded web assets and a desktop launcher. For a disposable desktop or CI, `make package-linux-preview-with-links` also registers `ummka://` in the packaged launcher. The ordinary developer package leaves system URL handlers alone.

For the release candidate, run `make package-linux-candidate`. On Ubuntu 24.04 amd64, your user must have access to a running Docker daemon. Docker needs `ubuntu:26.04` and `debian:13-slim` with access to their package archives. Run `sh scripts/check-linux-codecs.sh artifacts/ummka-linux-candidate-amd64.deb` to install that same package in disposable Ubuntu 24.04, Ubuntu 26.04 and Debian 13 containers. The checks open rotated JPEG and HEIC photos and repeat the test with libraries left over from another release.

The candidate uses the stable profile `muxx.ummka`. On the first launch after a development preview, sign in once. The preview account, history and drafts stay in the separate `io.github.muxx.ummka.dev` profile. CI builds the executable with Cargo’s release profile, checks that the package contains that executable and installs it with links on Ubuntu 24.04 amd64 and opens it through the launcher before uploading the artifact for seven days. Password sign-in requires a running, unlocked desktop Secret Service. The preview recommends GNOME Keyring. If your desktop already provides Secret Service, use its existing wallet. On a minimal Debian or Ubuntu installation without a provider, install `gnome-keyring` and unlock the login keyring in your desktop session. The .deb depends on the system CA certificates for HTTPS and the GTK SVG loader for its artwork.

To check HEIC support in the installed candidate, run `sh scripts/check-minimal-linux-preview.sh --heic artifacts/ummka-linux-candidate-amd64.deb`. This uses Docker Compose to start a private Mattermost server and a disposable Ubuntu 26.04 desktop. The check pauses uploads and verifies the orientation of the local thumbnail and the open photo.

Linux CI checks the GTK fields and their keyboard and pointer states against an in-memory test store. It separately installs the .deb without recommended packages on clean Ubuntu with a desktop keyring, signs in to the Mattermost fixture and restarts the application. The same channel must reopen without entering credentials. The password form supports a second factor when the server requests one. On Mattermost 10.10.3 and 12.1.0 with GitLab enabled, the Linux GitLab button opens a separate window. The preview labels other browser providers as unavailable.

Check the GitLab flow against a test installation with the [return address enabled](server-setup.md#allow-the-return-to-ummka). Compare the user's active Mattermost sessions before and after each cancellation.

1. Cancel at the authenticator prompt. The session count should stay the same.
2. Retry, complete GitLab sign-in and wait for the return link. Close the window before selecting it. Ummka should return to the method picker without saving an account. Mattermost has already created one mobile session. It stays active until revoked or expired under the server's session policy.
3. Retry and select the link on the Mattermost page. Open a message, disconnect the network and reopen the same message after restarting Ummka.

**Linux notification checks.** Sign in to two test servers with the same Mattermost site name. Minimize Ummka and have another user mention both recipients in a test channel. On GNOME and Plasma, check that each banner shows its server address. Click one and verify the account, channel and post that opens. In the account's notification settings, choose a melody. After the three-second sound interval, send another mention and compare it with the settings preview. Repeat with the desktop's Do Not Disturb enabled and check for silence. The Linux audio test also changes the policy during track decoding and checks both playback and silence at the moment the audio source would start.

On GNOME Flashback, disable Show Banners while Ummka is minimized. A subsequent mention should produce neither a popup nor sound. Re-enable the setting without focusing Ummka. The next eligible mention should appear. Linux CI also uses a private D-Bus service that accepts new cards while withholding replies to withdrawal requests, to check that startup recovers within one time budget.

Only the availability check may activate the desktop notification service. Discovery and policy requests have a one-second deadline. Delivery looks up the current owner without activating a replacement, so a service transition leaves the worker available to withdraw the previous owner's cards. The [private-bus checks](../scripts/check-linux-notifications.sh) exercise this with a service that releases its name immediately after posting.

Sign out and sign back in to the same account while the service is refusing withdrawals. Once it responds, the old cards should disappear before that account delivers new ones. Other recipients should continue to receive notifications throughout. While a single channel’s read withdrawal keeps timing out, send a mention in another channel of the same account. That mention should appear before the service recovers. Repeat after deleting a post. The retry keeps the original selection and excludes deliveries made since the first attempt, including reminders for the same post that reuse its system notification ID. The private-bus suite exercises that replacement against Dunst. The [coordinator tests](../src/mattermost/desktop-notifications.test.ts) exercise this ordering. In Plasma the application plays the melody on its own stream. Do Not Disturb silences it, while muting only the separate Notification Sounds stream can leave it audible.

Close Ummka normally with unread cards in the notification center. They should disappear. Then repeat with a forced stop after delivery, dismiss one card while Ummka is stopped and relaunch the same profile. Its remaining cards should disappear and other applications’ cards should stay. A crash while the daemon is still assigning an ID can leave the pending card until manual dismissal.

Withhold the next Notify reply on a private session bus and click an earlier card. Its message should open while the reply is held. When replacing an existing card, click the replacement and an unrelated card before releasing the reply. The unrelated message opens immediately. The replacement opens once its ID is confirmed. Repeat with Quit during delivery: release the pending reply, check that the daemon received both IDs for withdrawal and that the receipt store is empty after exit. `make check-linux` runs these gated scenarios and also checks replacement, reading and clicking against Dunst.

**macOS on Apple Silicon.** Install Xcode with the macOS SDK. CI uses Xcode 26.6. GitHub Actions checks both Apple platforms on regular pull requests and pushes to `master`. Tags also build and sign the macOS release. Run the checks and open the release bundle.

```sh
make check-macos
install_dir=$(mktemp -d)
ditto -x -k artifacts/ummka-macos-arm64.zip "$install_dir"
open "$install_dir/Ummka.app"
```

The first run downloads pinned versions of actionlint, ShellCheck, Trivy and jq into `.check-tools/`. To keep the locally built app, move the extracted `Ummka.app` to Applications in Finder. For live frontend editing, run `npm run tauri -- dev`.
To test the native PDF reader, launch the signed application bundle. macOS starts the PDFKit service in its `Contents/XPCServices` directory.

```sh
npm run tauri -- build --bundles app -- --locked
open src-tauri/target/release/bundle/macos/Ummka.app
```

The pull request ZIP is a development build. Tauri signs the bundle ad hoc by default. To use an Apple signing identity configured on your Mac, set `APPLE_SIGNING_IDENTITY` before building. For an internet release outside the App Store, Gatekeeper expects a Developer ID–signed, notarized app. [Apple notarization requirements](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution)

GitHub-hosted macOS runners test window restoration, fullscreen pointer events and two offline launches of the unpacked ZIP. The offline checks temporarily disable the runner's network interface.

The Codemagic configuration is a fallback. Its webhook is paused. If re-enabled, its XCUITest driver runs the window and offline checks. A temporary packet filter blocks new outbound TCP and UDP connections for the build user while preserving the control connection.

For the local window restoration check, grant your terminal or test runner access in **System Settings → Privacy & Security → Accessibility**. The check uses Accessibility to resize and move the window, invoke Zoom, and switch fullscreen modes. [Apple Accessibility settings](https://support.apple.com/en-ie/guide/mac-help/mh43185/27/mac/27)

Run `bash scripts/check-macos-window-state.sh` from the repository root. It builds a test app with its own embedded Tauri identifier and AppKit preferences domain, which isolates the installation registry, history database and Keychain sessions. The local test app leaves the `ummka://` scheme to the installed app. Run packaged-app checks that use the production identifier or associations on a disposable macOS user or runner. The window restoration script accepts an existing bundle only on disposable GitHub-hosted and Codemagic runners.

**iOS on Apple Silicon.** Use Xcode 27.2 (CI) or 27.3 with its matching iOS Simulator runtime. Install the runtime from Xcode Settings → Components or run `xcodebuild -downloadPlatform iOS`. The app targets iPhone and iPad on iOS 18 or later.

```sh
rustup target add aarch64-apple-ios-sim aarch64-apple-ios
make check-ios-package
```

The package check verifies the XcodeGen 2.49.1 download and generates the project from `src-tauri/gen/apple/project.yml`. Edit this specification instead of the generated Xcode files. It builds the UI test runner and checks the packages from the locked Tauri CLI without launching the app.

- `src-tauri/gen/apple/build/arm64-sim/Ummka.app` runs in the simulator.
- `src-tauri/gen/apple/build/ummka_iOS.xcarchive` contains an unsigned ARM64 app for physical devices. The check needs no Apple account or signing credentials and does not export an IPA.

Use `make check-ios-package` for local validation. GitHub Actions runs `make check-ios` on the `xcode-27` runner. It adds an interactive XCTest before building the device archive. It creates temporary iPhone 17 and iPad (A16) simulators in sequence, installs the verified app and types a test address before and after a process restart. It never submits the form.

On each simulator the check also installs a separate ad hoc app with its own bundle identifier. XCTest opens the system GitLab prompt against loopback, checks the presenting window and cancels without entering credentials. It checks concurrent requests and late callbacks. A separate test enters synthetic credentials in the native password form, checks rejection and Back, then signs in on a fresh launch. The simulator intercepts the HTTP response for this test client. The WKWebView test types two lines in an isolated editor and checks keyboard clearance and dismissal. On iPhone it checks the safe edges after rotation. On both devices it backgrounds the app and checks that the same document sees both visibility changes and retains both lines. The driver requires all four tests to pass before starting the storage checks.

1. `save` reopens the password draft offline, exercises a synthetic browser return and saves a channel draft and a thread reply on each of two test servers.
2. `restore` reads all four drafts offline in a fresh process, checks that the outgoing queues are empty, replaces a login, rejects stale sign-out, signs out of one server and interrupts cleanup in a separate profile.
3. `cleanup` checks isolation, finishes cleanup and verifies Keychain protection.

The probe requires the simulator-only `ios-session-check` feature. The package check rejects the probe in the regular simulator app and device archive. On failure it tries to save the simulator screen under `artifacts/ios-launch/` before deleting the temporary device.

**Android ARM64.** Install Temurin 17.0.21.1+2 and the Android SDK command-line tools. Set `ANDROID_HOME` to your SDK and `JAVA_HOME` to this JDK for the build. Install the SDK packages and the Rust target before building the APK.

```sh
"$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" \
  'platforms;android-37.0' 'platforms;android-36' 'build-tools;36.0.0' \
  'ndk;28.2.13676358' 'platform-tools'
export NDK_HOME="$ANDROID_HOME/ndk/28.2.13676358"
rustup target add aarch64-linux-android
make check-android-package
"$ANDROID_HOME/platform-tools/adb" install -r artifacts/ummka-android-arm64-debug.apk
```

Gradle downloads the pinned GitHub CLI verifier and the selected PDFium archives into its dependency cache during the first Android build. Signature verification uses the checked-in evidence and works without a GitHub account. A warmed cache supports offline verification. [Android PDFium supply](../vendor/pdfium-android/README.md)

The APK uses Gradle's local debug signing key. Open **Ummka** from the launcher on an ARM64 device or emulator.

### Optional Android push

Before building, put the Firebase Android configuration for `muxx.ummka` in `src-tauri/gen/android/app/google-services.json`. This file is ignored. Never place service account credentials in the client. A normal source build without the file skips registration and the permission prompt. The native HTTP fixture always skips Firebase configuration.

Run [Ummka Push 0.1.0](https://github.com/muxx/ummka-push/tree/v0.1.0/service) behind HTTPS with credentials for the same Firebase project. Install [Mattermost plugin 0.2.0](https://github.com/muxx/ummka-push/tree/829ad08674c9e031b26fd4dae8b110d396583668/plugin), set the gateway URL and matching delivery secret, then enable it. Keep mobile push enabled and leave the official Mattermost push server URL unchanged.

On a device with Google Play services, open Ummka from the launcher, allow notifications and sign in to each server. Ummka registers the installation with each plugin using the current login. It retries temporary failures. The plugin and service use FCM registration tokens. The token stays out of the WebView.

Each change reads the registry ETag and sends it back in If-Match. A confirmed DELETE prevents older requests from restoring a binding. A timeout alone leaves the result unknown. The client keeps a pending flag until it reconciles the registration or removes the local login. It never keeps old credentials on disk for cleanup after sign-out. Local removal without connectivity can leave a remote registration active.

Before removing a binding for a login still on disk, Ummka requires confirmation that Android has scheduled recovery. If scheduling fails, a replacement must commit before removal. A stopped worker checks cancellation after blocking preparation and before sending a write. Sign-out interrupts an active refresh on that server. A local cleanup that outlives the three-second deadline keeps sync from replacing the registration until the write finishes.

Before a release, check the following on a test server.

1. With Ummka in the background, send a mention from another account. Check both Ummka and the official app. Tap the Ummka notification and verify the signed conversation and message. Repeat with a thread reply after the app process has stopped.
2. With the UI closed on Android 9 or later, block and unblock notifications in system settings. Check the registration is removed and restored without rotating the token. On older Android versions, resume the app after changing settings.
3. Sign out online. Verify the plugin receives an authenticated DELETE before Mattermost revokes the session. If logout is unconfirmed and you stay signed in, verify delivery resumes. Local-only sign-out drops the local binding even when the plugin is offline.
4. Interrupt local sign-out just after the credential transaction commits. Restart Ummka and verify that the signed-out login’s previews disappear while another login’s cards remain.
5. Keep the app closed and change notification permission while offline. Reboot and reconnect. Verify the registration matches the new permission without launching the UI. The network job uses Android’s boot permission to survive the reboot.
6. With two saved servers, hold the first registration request and disable notifications in Settings. Release the request. Verify the stopped job never registers on the second server and the next job reconciles both logins using the current permission.
7. Replace a saved login while sync is visiting another server. Check that the bounded attempt to remove the previous registration finishes before the replacement can register with a different token.
8. Hold a PUT beyond the client timeout. Confirm DELETE and let the delayed PUT finish. Check that the plugin refuses the stale revision and the device stays unregistered.
9. Hold an old logout response, start sync on that server and replace the saved login. Verify that sign-in completes before releasing the old response and sync retries with the new login.
10. Reject GET or DELETE with 405 after a successful registration or a lost PUT response. Restore access and verify that disabling notifications removes the binding.
11. Stop the worker while it saves the first pending marker. Verify that no PUT leaves the device.
12. Hold a refresh PUT on the server being signed out. Verify that DELETE reaches the plugin before logout and the delayed PUT fails its version check.
13. Confirm DELETE, delay the SQLite write past the deadline and refuse logout. Verify that sync waits for cleanup and then restores the surviving login. Repeat with a failed replacement sign-in.
14. On a clean install, decline notifications, sign in and close the activity. Grant notifications in Android Settings. Verify that Firebase automatic token refresh starts and a later token change updates the registration without opening Ummka.
15. In flat history, read a channel locally and on another device while the membership endpoint is unavailable. Check that the signed receipt clears covered replies and leaves newer ones. In collapsed mode, check that an unread thread stays visible.
16. With no pending sync, replace a login and stop the process after the plugin confirms DELETE but before SQLite commits. Keep the activity closed. Check that the persisted job registers the original login again. Repeat with an empty queue, scheduler refusal and a failed replacement commit. Verify the original binding never leaves the server.

### Android checks

`make check-android` builds the APK and verifies the native HTTP client on a disposable Android API 36 emulator. The network tests use the system OpenSSL CLI to generate temporary certificates. Install the emulator and its system image, replacing `arm64-v8a` with `x86_64` on an x86_64 host. The check packages all four Android ABIs in one release APK and verifies its PDFium libraries and licenses before installing it on the selected emulator.

```sh
"$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" 'emulator' 'system-images;android-36;default;arm64-v8a'
rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android
make check-android
```

Run `make check-android-unit` for the Android editor, native harness, push parser and picker acknowledgment unit tests. Pull requests run this target with the pinned JDK and Android compile SDK. PRs changing `src-tauri/gen/android` also run `make check-android-package` to compile the app and run Android Lint without Firebase credentials. The companion JVM tests run directly from a clean checkout and do not require an emulator or a generated Tauri app.

For Android push checks, send a downgraded normal-priority message through the manifest receiver and verify it performs no portrait reads. Check registration once before an ordinary delivery. Recheck before posting only after a portrait lookup. After posting, cancel only on confirmed retirement. For a high-priority message, verify the first alert uses the conversation settings even with a stalled profile image. Check the posted notification record for the expected key and low importance. While the portrait request is held, queue another message, confirm a read covering both and return to the launcher. Repeat with a submitted notification that Android has yet to list. Check the channel and collapsed thread read boundaries independently. Only a newer unread post should alert. Dismiss or tap the alert and check it stays gone. A failed registration read must preserve posted alerts and cached conversations. A confirmed logout or token rotation must clear both for that registration only.

The target selects UI tests by path, including every `src/channels/ChannelsWorkspace.*.test.tsx` suite. When moving or splitting tests with Android-specific cases, check the paths in `Makefile`. Use `make -n check-android-unit` to see the Vitest commands. For discovery, keep `TAURI_ENV_PLATFORM=android` and the filters, and replace `vitest run` with `vitest list --staticParse=false`.

The network test builds a separate optimized APK and installs its temporary TLS root on that emulator. The same APK uses Android WebView to read a binary HTTPS response, cancel in-flight requests and check cleanup across a reload. Run `make check-android-http` to repeat both checks. On macOS, `make check-macos` exercises the same page in WKWebView and closes a hidden window with a pending request. The test root is limited to the test client on macOS. For the offline Android startup check, open the distributable APK twice in airplane mode, stopping its process between launches.

The native test app writes its terminal receipt to stdout. On failure, the receipt includes the operation and diagnostic in the same line so both platform launchers can report the cause on their first read.

The macOS check validates the actual window that anchors AuthenticationServices. The hosted macOS job also opens the native file picker and starts and cancels a browser session.

The reaction surface check drives the ordinary channel and thread views in both palettes. It verifies the composited fills and the contrast of the selected count at rest, on hover and while pressed. The macOS CI job downloads Chrome Headless Shell 158.0.8127.88 and verifies the arm64 archive checksum. Download the same `chrome-headless-shell` release for your platform and set `CHROME_BIN` to its executable to run that check locally. [Chrome for Testing downloads](https://googlechromelabs.github.io/chrome-for-testing/)

```sh
CHROME_BIN="/path/to/chrome-headless-shell" npm run test:reaction-surfaces
```

The frontend and its REST tests use the generated ES modules and TypeScript declarations in `vendor/mattermost/`. A native connection supplies the generated client's `basePath` and `fetchApi`. The platform checks call `SystemApi.getPing` over HTTPS at the server root and under a path prefix. After `npm ci`, run `npm test` or `npm run build`.

When changing an HTTP cache policy, exercise mixed-case directives, expiry with and without an Age header, and eviction at the byte and entry limits with buffers that have spare capacity. Hold an older response body until a newer response for the same URL is cached, then verify the next read returns the newer bytes. For server-selected routes, switch routes while the previous response is fresh and verify the preview and original export.

The caller owns each signed native REST response body, including the body on a generated `ResponseError`. Read it to EOF, pass ownership to a caller that needs the payload, or cancel it before returning. When propagating only an HTTP refusal status, await `releaseErrorBody(error)` and rethrow the original error to preserve its status.

For signed writes that use `mutationFailure` to tell a confirmed refusal from an unknown outcome, set `errorBody` to `confirmMutationRefusal` in the operation catalog. Test the signed native projection with a Mattermost 4xx body whose status matches HTTP and with bodies that omit the status or return a different one.

A successful Mattermost ID batch can omit a restricted profile. The native batch writer commits the returned profiles. When reconciling data for a mounted profile, check an omitted ID through the ordered exact-profile lookup. A confirmed refusal withdraws the profile data. A failed request leaves visibility unknown.

A mention may show an unambiguous, accessible SQLite label while its first username lookup is pending. The label alone cannot open a card. The account reuses signed matches and eligible omissions for six hours on access or resume. An SQLite reread does not extend that window. Explicit access changes, refusals and profile events take precedence.

Check mention recovery on a channel and a thread.

- Hold the SQLite read on resume. A name learned only from an earlier local read stays passive until confirmed. At 320, 360 and 390 px, compare a multiword name on startup, after confirmation, offline and on resume. The label and surrounding text must wrap identically.
- Disconnect and resume within six hours. A group omitted from the username batch should need no new lookup. Check again after six hours. Hold a new pane’s SQLite response while going offline and verify that the permitted name stays visible until an access change.
- End a sentence with `@vera.`. Looking up Vera by ID cannot rule out a new owner of `vera.`. After a gap, hold the longer spelling’s lookup. The shorter profile must wait. Repeat with a new owner and with a newer refusal while the ID response is pending. Neither response should enable the shorter profile.
- Replace the queue during an ID read and again after the card is ready. Test both `@vera` and `@vera.`. The details and actions must wait for checks started after the latest gap. Repeat with a failed read while offline and verify automatic recovery on resume. Revoke directory access and check that the open card loses its actions immediately.
- Repeat before the event reader starts. The card can use its own signed omission if ownership and the gap are unchanged. The same pane can keep the punctuated label offline while the action is unavailable. Other views cannot inherit that local decision.

To verify the bindings, set `JAVA_HOME` to Temurin 17 and run `make check-contract`. It selects operations from the pinned Mattermost 10.10.1 sources, applies the verified history corrections, compares the generated files and tests requests against a local HTTP server. The native connection checks each request against `contracts/mattermost/operations.json`. The verified document is written to `artifacts/mattermost-v10.10.1.openapi.json`. When updating the contract, run `make generate-bindings` with rsync installed and review the generated changes. [History corrections](../scripts/contract/history-corrections.ts)

When extending the TypeScript workspace server policy, either declare the stored field in the Rust policy or keep it in the live account overlay. Test the `store_workspace_policy` payload and `readWorkspaceSettings` after signed refreshes that enable and disable the setting.

For constrained request codecs, declare the actual Mattermost wire keys as the serializer's return type. Runtime predicates must check the field types they narrow to. Cover the declarations under strict TypeScript and capture the resulting HTTP body in the contract tests.

On a Mac with both native toolchains and Docker Compose, `make check` runs the JavaScript checks, both native builds, and the contract and compatibility checks used in CI. To test channel history on Mattermost 10.10.1 and 12.1.0, run `make -j2 check-mattermost` with Docker running. These compatibility probes and the native test scripts load TypeScript directly with Node. Use erasable TypeScript syntax in the modules they import. Each run creates its own private network, test accounts and sample messages. The dependency scan covers npm, Cargo and Gradle and writes its report to `artifacts/trivy.json`.

### WebView compatibility

For desktop shortcuts that depend on key translation or native editing, configure the system layout and press the keys through the OS. Check the selection and text in the focused editor. For plain paste, copy different HTML and plain text from another application and verify that only the plain text replaces the selection. The installed Linux check runs this scenario with a Russian XKB layout.

Ummka supports **macOS 14 Sonoma and later on Apple Silicon**. Develop and review against the system WKWebView in Sonoma ([Safari 17.0](https://webkit.org/blog/14445/webkit-features-in-safari-17-0/)). Earlier macOS versions are outside the support window even when the binary can launch there.

We support the current stable macOS release and the three preceding generations. Check [Apple’s version list](https://support.apple.com/en-us/109033) after each major release and review the minimum before the next Ummka release. Keep the README, AGENTS.md and product requirements in sync. Before raising the binary deployment target, verify that installed clients on older systems cannot replace their working copy with an incompatible update.

Android keeps `minSdk` at 24. The installed [WebView provider](https://developer.android.com/about/versions/nougat/android-7.0#webview) supplies the rendering engine. Android 7 can use Chrome 51 or a compatible standalone provider. The Android native HTTP fixture exercises API 36.

Run the following checks on both minimum supported engines, Sonoma’s Safari 17.0 WKWebView and Android 7’s Chrome 51 WebView.

- Verify initial rendering and the interaction that opens each browser-provided form control. When the engine presents a text field, show an example in the format it accepts.
- Check the events the installed WebView sends to custom touch controls and overlays. Exercise a tap with only `touchstart`, `touchend` and the synthesized click. Verify that scrolling and cancellation suppress the action and that dismissing an overlay does not activate a control underneath.
- Expose supplemental choice labels through `aria-label` or `aria-describedby` and verify the accessible name or description.
- Exercise the JavaScript options used by shared utilities such as timezone formatters.
- Verify the production CSS after minification. Use selectors supported by both WebViews for enabled, disabled and keyboard-focus states.
- Use layout primitives available at both engine floors to center first-read captions, paint their dots and reserve space for page actions.
- For spacing that must stay stable during a request, use units supported at the WebView floor and check the transition on the oldest available engine.

### Desktop updater signing key

Desktop release builds trust updater key `5118FE05B5C82278` in `src-tauri/tauri.conf.json`. Install manually to start receiving updates on macOS before v0.1.5 and Linux through v0.1.42. The tag job signs the notarized Mac archive and Linux deb separately with `TAURI_SIGNING_PRIVATE_KEY`. It includes the release version in each signature. Before publishing, the Tauri updater downloads each staged file and verifies the signature and version with the shipped public key. To check a transition, install the preceding supported release, check for updates, download and restart, then check the version in Settings. On Linux, confirm installation in the system installer before restarting.

The release owner keeps a copy in macOS Keychain under service `io.github.muxx.ummka.release-updater`, account `tauri-signing-key`, and in the private workspace directory `.keys/`. Rotation requires a manual installation. Publish a Developer ID signed and notarized release containing the next public key, sign its update archive with that key and record its version and key ID here. Link the manual installer and explain the key change on the release page. Existing clients that trust the previous key keep their current installation. The same procedure applies if every copy of the active key is lost.

### Android release signing certificate

Before publishing the APK and update manifest, the tag workflow verifies the APK signature and compares the SHA-256 digest of its signer with the [release association file](assetlinks.json). A mismatch stops publication. Before changing this fingerprint, verify an in-place upgrade from the previous public APK on the supported Android versions. The current updater requires the installed and downloaded APKs to have the same signer.
