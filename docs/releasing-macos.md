# Release macOS builds

The GitHub release includes `ummka-macos-arm64.zip` for Apple Silicon. The bundle ID is `muxx.ummka`. Existing development builds with `io.github.muxx.ummka.dev` keep their own application data and Keychain entries.

## Set up signing

1. As the Apple Developer Program Account Holder, create a **Developer ID Application** certificate using a signing request from Keychain Access. Import the certificate into the same Mac's **login** keychain, then export the certificate and matching private key from **My Certificates** as a password-protected `.p12`. [Developer ID certificates](https://developer.apple.com/help/account/certificates/create-developer-id-certificates/)
2. Run `security find-identity -v -p codesigning` and copy the full Developer ID Application identity from inside the quotes. Install Apple's **Developer ID - G2** intermediate certificate if the identity does not validate. CI uses a verified copy of that intermediate. [Apple intermediate certificates](https://www.apple.com/certificateauthority/)
3. In App Store Connect, create a **Team Key** with the **Developer** role. Record the **Issuer ID** and **Key ID**, and download the `.p8` private key. [App Store Connect API keys](https://developer.apple.com/help/app-store-connect/get-started/app-store-connect-api)

Set the repository's GitHub Actions secrets. Enter each value when prompted and keep the original files outside the checkout.

```sh
apple_certificate="$HOME/Downloads/ummka-developer-id.p12"
apple_notary_key="$HOME/Downloads/AuthKey_KEYID.p8"

base64 -i "$apple_certificate" | gh secret set APPLE_CERTIFICATE --repo muxx/ummka
gh secret set APPLE_CERTIFICATE_PASSWORD --repo muxx/ummka
gh secret set APPLE_SIGNING_IDENTITY --repo muxx/ummka
gh secret set APPLE_API_ISSUER --repo muxx/ummka
gh secret set APPLE_API_KEY --repo muxx/ummka
gh secret set APPLE_API_PRIVATE_KEY --repo muxx/ummka < "$apple_notary_key"
```

## Verify the published ZIP

Push a tag using the [release instructions](releasing-android.md#publish-a-version). When the run finishes, download and unpack `ummka-macos-arm64.zip` from GitHub Releases. From the directory containing the unpacked app, verify the signature and stapled ticket, then open the app.

```sh
codesign --verify --deep --strict Ummka.app
xcrun stapler validate Ummka.app
open Ummka.app
```
