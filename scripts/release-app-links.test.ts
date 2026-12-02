import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  appLinkSites,
  macosAppLinkEntitlements,
  withAppLinkFilters,
} from "./release-app-links.ts";

const manifest = readFileSync(
  "src-tauri/gen/android/app/src/main/AndroidManifest.xml",
  "utf8",
);

test("accepts one exact host or installation per line and rejects invalid input", () => {
  assert.deepEqual(
    appLinkSites(" chat.EXAMPLE.test\r\n\r\nchat.example.test/Chat"),
    [
      { host: "chat.example.test", prefix: "" },
      { host: "chat.example.test", prefix: "/Chat" },
    ],
  );
  for (const invalid of [
    "https://chat.test",
    "*.chat.test",
    "chat.test:8443",
    "chat.test/../chat",
    "chat.test?q=1",
    "127.0.0.1",
    "chat.bad-",
  ]) {
    assert.throws(() => appLinkSites(invalid), /Invalid App Link site/u);
  }
});

test("scopes Android HTTPS filters to each configured installation", () => {
  assert.equal(withAppLinkFilters(manifest, appLinkSites("\n")), manifest);
  const updated = withAppLinkFilters(
    manifest,
    appLinkSites("root.example.test\nchat.example.test/work/mm"),
  );
  const [root, prefixed] = [
    ...updated.matchAll(
      /<intent-filter android:autoVerify="true">.*?<\/intent-filter>/gsu,
    ),
  ].map((match) => match[0]);
  assert.match(
    root,
    /android:scheme="https" android:host="root.example.test"/u,
  );
  assert.match(root, /android:pathPattern="\/\.\*\/pl\/\.\*"/u);
  assert.match(
    prefixed,
    /android:scheme="https" android:host="chat.example.test"/u,
  );
  assert.match(
    prefixed,
    /android:pathPattern="\/work\/mm\/\.\*\/channels\/\.\*"/u,
  );
  assert.doesNotMatch(prefixed, /root\.example\.test/u);
  assert.match(updated, /android:scheme="ummka"/u);
  assert.throws(
    () => withAppLinkFilters(updated, appLinkSites("root.example.test")),
    /placeholder/u,
  );
});

test("requests the signed macOS identifier and one associated domain per host", () => {
  const sites = appLinkSites(
    "chat.example.test\nchat.example.test/Chat\nroot.example.test",
  );
  const plist = macosAppLinkEntitlements(sites, "7HXSBL2C9S.muxx.ummka");
  assert.match(
    plist,
    /<key>com\.apple\.application-identifier<\/key>\s+<string>7HXSBL2C9S\.muxx\.ummka<\/string>/u,
  );
  assert.deepEqual(
    [...plist.matchAll(/<string>applinks:([^<]+)<\/string>/gu)].map(
      (match) => match[1],
    ),
    ["chat.example.test", "root.example.test"],
  );
  assert.throws(
    () => macosAppLinkEntitlements(sites, "7HXSBL2C9S.muxx.ummka.dev"),
    /macOS App ID/u,
  );
});
