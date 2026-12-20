# Release Android builds

Push a `vX.Y.Z` tag matching `package.json` to publish a signed ARM64 APK and a notarized macOS ZIP on GitHub Releases. Both platform checks and the Mattermost compatibility checks must pass. [Set up macOS signing](releasing-macos.md)

## Set up signing once

1. Use `keytool` from JDK 17. On macOS, create the release keystore outside the checkout. Enter a strong password when `keytool` prompts.

   ```sh
   (
     umask 077
     keytool -genkeypair -storetype PKCS12 -keystore "$HOME/ummka-android.p12" \
       -alias ummka -keyalg RSA -keysize 2048 -validity 10000 -dname 'CN=Ummka'
   )
   ```

2. Back up `ummka-android.p12` and its password securely. Android checks the signing key when installing an update, so use the same keystore for subsequent releases. [Android app signing](https://developer.android.com/studio/publish/app-signing)

3. Use an authenticated GitHub CLI to store the keystore and its password in Actions secrets. Enter the same password at the second command's prompt. [GitHub CLI secret setup](https://cli.github.com/manual/gh_secret_set)

   ```sh
   base64 -i "$HOME/ummka-android.p12" | gh secret set ANDROID_KEYSTORE_BASE64 --repo muxx/ummka
   gh secret set ANDROID_KEYSTORE_PASSWORD --repo muxx/ummka
   gh secret list --repo muxx/ummka
   ```

## Configure Android push

Download `google-services.json` for `muxx.ummka` from the `ummka-app` Firebase project. Store the Android client configuration in GitHub Actions. Keep service account credentials on the delivery server.

```sh
base64 -i google-services.json | gh secret set ANDROID_GOOGLE_SERVICES_BASE64 --repo muxx/ummka
```

Tag builds check the signed APK for enabled push components and matching Firebase resources before publishing. Pull requests and debug builds need no Firebase credentials.

## Verify the published APK

Follow the [release guide](releasing.md). After CI publishes the release, download `ummka-android-arm64.apk` from GitHub Releases and install it on an ARM64 Android device. The release uses application ID `muxx.ummka`. Earlier `.dev` builds install separately. If you have a debug build of `muxx.ummka`, back up any data you need before uninstalling it to install the release APK signed with your release key.

On a clean ARM64 test device with Google Play services, install the signed release APK, allow notifications and sign in to a [push-enabled Mattermost server](build-from-source.md#optional-android-push). Confirm a new device registration, put Ummka in the background and send a mention from another account in the test channel. Check that the notification arrives once and opens the expected message when tapped.

## Verify update analytics after upgrade and restore

Use a disposable emulator and a test project token. Trigger a check before and after an in-place APK upgrade and verify that the installation ID stays the same. Restore the app into a fresh installation, trigger another check and verify that it has a new installation ID. Repeat with analytics disabled before backup. The restored app should retain the disabled setting and continue checking for updates without sending events.
