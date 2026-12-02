import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const hostLabel = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const sitePattern = new RegExp(
  `^(${hostLabel}(?:\\.${hostLabel})*\\.[a-z][a-z0-9-]*)(/[a-zA-Z0-9_~-]+(?:/[a-zA-Z0-9_~-]+)*)?$`,
  "u",
);

export function appLinkSites(input: string) {
  return [
    ...new Set(
      input
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter(Boolean),
    ),
  ].map((line) => {
    const pathStart = line.indexOf("/");
    const normalized =
      pathStart === -1
        ? line.toLowerCase()
        : line.slice(0, pathStart).toLowerCase() + line.slice(pathStart);
    const match = sitePattern.exec(normalized);
    assert(
      match &&
        match[1].length <= 253 &&
        match[1]
          .split(".")
          .every((label) => label.length <= 63 && !label.endsWith("-")),
      `Invalid App Link site: ${line}`,
    );
    return { host: match[1], prefix: match[2] ?? "" };
  });
}

const manifestMarker = "            <!-- Release App Links -->";

export function withAppLinkFilters(
  manifest: string,
  sites: ReturnType<typeof appLinkSites>,
) {
  if (!sites.length) return manifest;
  assert.equal(
    manifest.split(manifestMarker).length,
    2,
    "Expected one App Links placeholder",
  );
  const filters = sites.map(
    ({ host, prefix }) => `            <intent-filter android:autoVerify="true">
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="https" android:host="${host}" />
                <data android:pathPattern="${prefix}/.*/pl/.*" />
                <data android:pathPattern="${prefix}/.*/channels/.*" />
                <data android:pathPattern="${prefix}/.*/messages/.*" />
                <data android:pathPattern="${prefix}/.*/threads" />
                <data android:pathPattern="${prefix}/.*/threads/.*" />
            </intent-filter>`,
  );
  return manifest.replace(manifestMarker, filters.join("\n"));
}

export function macosAppLinkEntitlements(
  sites: ReturnType<typeof appLinkSites>,
  appId: string,
) {
  assert.match(
    appId,
    /^[A-Z0-9]{10}\.muxx\.ummka$/u,
    "Expected the profile's macOS App ID for muxx.ummka",
  );
  const hosts = [...new Set(sites.map(({ host }) => host))];
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>com.apple.application-identifier</key>
    <string>${appId}</string>
    <key>com.apple.developer.associated-domains</key>
    <array>
${hosts.map((host) => `        <string>applinks:${host}</string>`).join("\n")}
    </array>
</dict>
</plist>
`;
}

if (import.meta.main) {
  const sites = appLinkSites(process.env.UMMKA_APP_LINK_HOSTS ?? "");
  switch (process.argv[2]) {
    case "android": {
      const manifest = "src-tauri/gen/android/app/src/main/AndroidManifest.xml";
      if (sites.length)
        writeFileSync(
          manifest,
          withAppLinkFilters(readFileSync(manifest, "utf8"), sites),
        );
      break;
    }
    case "macos": {
      const [, , , scratch, appId] = process.argv;
      assert(
        scratch && appId && sites.length,
        "Expected a profile App ID and at least one App Link host",
      );
      const entitlements = join(scratch, "app-links.plist");
      writeFileSync(entitlements, macosAppLinkEntitlements(sites, appId));
      writeFileSync(
        join(scratch, "app-links.json"),
        JSON.stringify({
          bundle: {
            macOS: {
              entitlements,
              files: {
                "embedded.provisionprofile": join(
                  scratch,
                  "app-links.provisionprofile",
                ),
              },
            },
          },
        }),
      );
      break;
    }
    case "verify-android": {
      const manifest = readFileSync(0, "utf8");
      const actual = new Set(
        [
          ...manifest.matchAll(/A: android:host\(0x[0-9a-f]+\)="([^"]+)"/gu),
        ].map((match) => match[1]),
      );
      assert.deepEqual(
        actual,
        new Set(sites.map(({ host }) => host)),
        "Signed APK has unexpected App Link hosts",
      );
      break;
    }
    default:
      throw new Error("Expected android, macos or verify-android");
  }
}
