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

## Publish a version

Set the version in `package.json` and `package-lock.json` and merge the change into `master`. On the updated `master`, tag the release commit and push that tag. For version `0.1.0`, run the following.

```sh
git pull --ff-only origin master
git tag -a v0.1.0 -m 'Ummka v0.1.0'
git push origin refs/tags/v0.1.0
```

After CI passes, confirm that `ummka-android-arm64.apk` appears on the release page and install it on an ARM64 Android device. The release uses application ID `muxx.ummka`. Earlier `.dev` builds install separately. If you have a debug build of `muxx.ummka`, back up any data you need before uninstalling it to install the release APK signed with your release key.
