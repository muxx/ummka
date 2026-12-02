# Open Mattermost HTTPS links in Ummka

Tagged public releases read `UMMKA_APP_LINK_HOSTS` from **Settings → Secrets and variables → Actions → Variables**. Enter one hostname per line. For a Mattermost installation under a subpath, include the prefix. For example:

```text
chat.example.com
messaging.example.net/mm
```

Use exact DNS names. The list is readable from the published app packages. Only add hosts whose owners can publish the association files. A hosted Mattermost Cloud workspace normally uses `<workspace>.cloud.mattermost.com`. It requires the hosting provider's cooperation. [Mattermost Cloud URLs](https://support.mattermost.com/hc/en-us/articles/36083308956948-I-Can-t-Login-to-Mattermost)

## macOS profile and site association

1. In [Certificates, Identifiers & Profiles](https://developer.apple.com/account/resources/identifiers/list), open the `muxx.ummka` App ID under **Identifiers** and enable **Associated Domains**. Register the explicit App ID first if it is missing.
2. Under **Profiles**, add a **Developer ID** profile for `muxx.ummka` and select the Developer ID Application certificate used by the macOS release workflow. Download the profile. Upload it to the Actions secret below. [macOS capabilities](https://developer.apple.com/help/account/reference/supported-capabilities-macos/)

   ```sh
   profile="$HOME/Downloads/Ummka_App_Links.provisionprofile"
   base64 -i "$profile" | gh secret set APPLE_APP_LINKS_PROFILE_BASE64 --repo muxx/ummka
   security cms -D -i "$profile" | /usr/libexec/PlistBuddy -c 'Print :Entitlements:com.apple.application-identifier' /dev/stdin
   ```

3. Use the printed identifier in `/.well-known/apple-app-site-association` on each host. Serve the file publicly over HTTPS as `application/json`, without a redirect. Adjust `components` for any installation prefix and merge with existing association entries. [Apple Universal Links](https://developer.apple.com/documentation/xcode/supporting-associated-domains)

   ```json
   {"applinks":{"details":[{"appIDs":["APP_ID_PREFIX.muxx.ummka"],"components":[{"/":"/*/pl/*"},{"/":"/*/channels/*"},{"/":"/*/messages/*"},{"/":"/*/threads"},{"/":"/*/threads/*"}]}]}}
   ```

## Android site association

Publish `/.well-known/assetlinks.json` on each host over HTTPS as `application/json`, without redirects. Use package `muxx.ummka` and the SHA-256 fingerprint of the certificate that signs the distributed APK. The current GitHub release key has the fingerprint below. Add the statement to any existing statements. [Android App Links](https://developer.android.com/training/app-links/configure-assetlinks)

```json
[{"relation":["delegate_permission/common.handle_all_urls"],"target":{"namespace":"android_app","package_name":"muxx.ummka","sha256_cert_fingerprints":["73:48:55:DB:B8:EB:43:9C:B3:C0:D4:36:EF:A8:49:41:6B:AD:08:E4:40:27:48:76:23:DD:1F:0A:29:EC:BB:FD"]}}]
```

## Verify the release

Check that both association endpoints return JSON. After publishing and installing a new tagged release, open a real Mattermost permalink from Notes on macOS and from another app on Android. Repeat with Ummka already running. On Android 12 or later, `adb shell pm get-app-links muxx.ummka` lists verified hosts. [Apple diagnostics](https://developer.apple.com/documentation/technotes/tn3155-debugging-universal-links) · [Android diagnostics](https://developer.android.com/training/app-links/verify-applinks)
