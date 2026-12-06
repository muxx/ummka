import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  appLinkSites,
  macosAppLinkEntitlements,
  verifyAndroidAppLinks,
  withAppLinkFilters,
} from "./release-app-links.ts";

const manifest = readFileSync(
  "src-tauri/gen/android/app/src/main/AndroidManifest.xml",
  "utf8",
);

test("accepts one exact host or installation per line and rejects invalid input", () => {
  assert.deepEqual(
    appLinkSites(" chat.EXAMPLE.test\r\n\r\nchat.example.test/Chat-v2"),
    [
      { host: "chat.example.test", prefix: "" },
      { host: "chat.example.test", prefix: "/Chat-v2" },
    ],
  );
  for (const invalid of [
    "https://chat.test",
    "*.chat.test",
    "chat.test:8443",
    "chat.test/../chat",
    "chat.test/chat/.",
    "chat.test?q=1",
    "127.0.0.1",
    "chat.bad-",
  ]) {
    assert.throws(() => appLinkSites(invalid), /Invalid App Link site/u);
  }
});

test("rejects dotted prefixes that older Android versions would broaden", () => {
  assert.throws(
    () => appLinkSites("chat.example.test/mattermost.v2"),
    /Invalid App Link site/u,
  );
});

const androidFilter = (prefix: string) => `
          E: intent-filter (line=10)
            A: android:autoVerify(0x010104ee)=(type 0x12)0xffffffff
            E: action (line=11)
              A: android:name(0x01010003)="android.intent.action.VIEW"
            E: category (line=12)
              A: android:name(0x01010003)="android.intent.category.BROWSABLE"
            E: category (line=13)
              A: android:name(0x01010003)="android.intent.category.DEFAULT"
            E: data (line=14)
              A: android:scheme(0x01010027)="https"
              A: android:host(0x01010028)="chat.example.test"
${["pl/.*", "channels/.*", "messages/.*", "threads", "threads/.*"]
  .map(
    (route) => `            E: data (line=15)
              A: android:pathPattern(0x0101002c)="${prefix}/.*/${route}"`,
  )
  .join("\n")}`;

test("requires each signed MainActivity App Link filter, including flags and paths", () => {
  const sites = appLinkSites("chat.example.test\nchat.example.test/mm-v2");
  const tree = `        E: activity (line=8)
          A: android:name(0x01010003)="muxx.ummka.MainActivity"${androidFilter("")}${androidFilter("/mm-v2")}\n`;
  verifyAndroidAppLinks(tree, sites);
  assert.throws(() =>
    verifyAndroidAppLinks(tree.replace(androidFilter(""), ""), sites),
  );
  assert.throws(() =>
    verifyAndroidAppLinks(tree.replace("0xffffffff", "0x0"), sites),
  );
  assert.throws(() =>
    verifyAndroidAppLinks(tree.replace("/mm-v2/.*/pl", "/mmXv2/.*/pl"), sites),
  );
  assert.throws(() =>
    verifyAndroidAppLinks(
      tree.replace("muxx.ummka.MainActivity", "muxx.ummka.OtherActivity"),
      sites,
    ),
  );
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

test("Focus can be signed independently of Associated Domains, only when provisioned", () => {
  const app = "7HXSBL2C9S.muxx.ummka";
  const hosts = appLinkSites("chat.example.test");
  const capability = "com.apple.developer.usernotifications.communication";
  assert.ok(!macosAppLinkEntitlements(hosts, app).includes(capability));
  assert.ok(macosAppLinkEntitlements(hosts, app, true).includes(capability));
  const onlyFocus = macosAppLinkEntitlements([], app, true);
  assert.ok(onlyFocus.includes(capability));
  assert.ok(!onlyFocus.includes("associated-domains"));
});
