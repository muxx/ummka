import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const hostLabel = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
// Older Android Simple Glob matchers treat escaped dots as wildcards.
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
      `Invalid App Link site: ${line}. Use a DNS hostname and optional path segments made of letters, digits, underscores, tildes, and hyphens.`,
    );
    return { host: match[1], prefix: match[2] ?? "" };
  });
}

const manifestMarker = "            <!-- Release App Links -->";
const action = "android.intent.action.VIEW";
const categories = [
  "android.intent.category.BROWSABLE",
  "android.intent.category.DEFAULT",
];

function pathPatterns(prefix: string) {
  const team = `${prefix}/.*`;
  return [
    "/pl/.*",
    "/channels/.*",
    "/messages/.*",
    "/threads",
    "/threads/.*",
  ].map((route) => `${team}${route}`);
}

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
                <action android:name="${action}" />
${categories.map((name) => `                <category android:name="${name}" />`).join("\n")}
                <data android:scheme="https" android:host="${host}" />
${pathPatterns(prefix)
  .map((pattern) => `                <data android:pathPattern="${pattern}" />`)
  .join("\n")}
            </intent-filter>`,
  );
  return manifest.replace(manifestMarker, filters.join("\n"));
}

export function treeElements(tree: string, name: string) {
  // aapt prints one element per line, followed by its indented attributes and children.
  const element = new RegExp(
    `^( +)E: ${name} \\(line=\\d+\\)[^\\n]*\\n((?:\\1 +[^\\n]*\\n)*)`,
    "gmu",
  );
  return [...tree.matchAll(element)].map((match) => match[2]);
}

export function stringAttributes(tree: string, attribute: string) {
  const field = new RegExp(
    `^ +A: android:${attribute}\\(0x[0-9a-f]+\\)="([^"]*)"`,
    "gmu",
  );
  return [...tree.matchAll(field)].map((match) => match[1]);
}

export function verifyAndroidAppLinks(
  tree: string,
  sites: ReturnType<typeof appLinkSites>,
) {
  const main = treeElements(tree, "activity").find(
    (activity) =>
      stringAttributes(activity, "name")[0] === "muxx.ummka.MainActivity",
  );
  assert(main, "Signed APK must contain MainActivity");
  const filters = treeElements(main, "intent-filter").filter((filter) =>
    stringAttributes(filter, "scheme").some(
      (scheme) => scheme === "https" || scheme === "http",
    ),
  );
  const actual = filters.map((filter) => {
    assert.match(
      filter,
      /^ +A: android:autoVerify\(0x[0-9a-f]+\)=\(type 0x12\)0xffffffff$/mu,
    );
    assert.deepEqual(stringAttributes(filter, "scheme"), ["https"]);
    assert.deepEqual(
      treeElements(filter, "action").flatMap((node) =>
        stringAttributes(node, "name"),
      ),
      [action],
    );
    assert.deepEqual(
      treeElements(filter, "category")
        .flatMap((node) => stringAttributes(node, "name"))
        .sort(),
      categories,
    );
    const hosts = stringAttributes(filter, "host");
    assert.equal(hosts.length, 1);
    const paths = stringAttributes(filter, "pathPattern");
    const dataAttributes = treeElements(filter, "data").flatMap((data) =>
      [...data.matchAll(/^ +A: android:(\w+)\(/gmu)].map((match) => match[1]),
    );
    assert.deepEqual(dataAttributes.sort(), [
      "host",
      ...paths.map(() => "pathPattern"),
      "scheme",
    ]);
    assert.equal(treeElements(filter, "uri-relative-filter-group").length, 0);
    return JSON.stringify([hosts[0], paths.sort()]);
  });
  const expected = sites.map(({ host, prefix }) =>
    JSON.stringify([host, pathPatterns(prefix).sort()]),
  );
  assert.deepEqual(
    actual.sort(),
    expected.sort(),
    "Signed APK has unexpected App Link filters",
  );
}

export function macosAppLinkEntitlements(
  sites: ReturnType<typeof appLinkSites>,
  appId: string,
  communicationNotifications = false,
) {
  assert.match(
    appId,
    /^[A-Z0-9]{10}\.muxx\.ummka$/u,
    "Expected the profile's macOS App ID for muxx.ummka",
  );
  const hosts = [...new Set(sites.map(({ host }) => host))];
  const domains = hosts.length
    ? `
    <key>com.apple.developer.associated-domains</key>
    <array>
${hosts.map((host) => `        <string>applinks:${host}</string>`).join("\n")}
    </array>`
    : "";
  const communication = communicationNotifications
    ? `
    <key>com.apple.developer.usernotifications.communication</key>
    <true/>`
    : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>com.apple.application-identifier</key>
    <string>${appId}</string>${domains}${communication}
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
      const [, , , scratch, appId, focus] = process.argv;
      assert(
        scratch && appId && (sites.length || focus === "true"),
        "Expected a profile App ID and a requested macOS capability",
      );
      const entitlements = join(scratch, "app-links.plist");
      writeFileSync(
        entitlements,
        macosAppLinkEntitlements(sites, appId, focus === "true"),
      );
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
      verifyAndroidAppLinks(readFileSync(0, "utf8"), sites);
      break;
    }
    default:
      throw new Error("Expected android, macos or verify-android");
  }
}
