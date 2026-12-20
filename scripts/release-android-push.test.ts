import assert from "node:assert/strict";
import { test } from "node:test";
import {
  firebaseResources,
  verifyAndroidPush,
} from "./release-android-push.ts";

const key = `A${"x".repeat(36)}-_`;
const json = JSON.stringify({
  project_info: { project_id: "ummka-app", project_number: "123" },
  client: [
    {
      client_info: {
        android_client_info: { package_name: "muxx.ummka" },
        mobilesdk_app_id: "1:123:android:abc",
      },
      api_key: [{ current_key: key }],
    },
  ],
});

const resources = `
    resource 0x7f010001 string/google_app_id
      () "1:123:android:abc"
    resource 0x7f010002 string/project_id
      () "ummka-app"
    resource 0x7f010003 string/gcm_defaultSenderId
      () "123"
    resource 0x7f010004 string/google_api_key
      () "${key}"
`;

const components = [
  ["receiver", "com.google.firebase.iid.FirebaseInstanceIdReceiver"],
  ["receiver", "muxx.ummka.PushBlockReceiver"],
  ["service", "muxx.ummka.PushSyncJob"],
  ["service", "muxx.ummka.PushService"],
];
function manifest(disabled?: string) {
  return components
    .map(
      ([type, name]) => `    E: ${type} (line=10)
      A: android:name(0x01010003)="${name}"
      A: android:enabled(0x0101000e)=(type 0x12)${name === disabled ? "0x0" : "0xffffffff"}
`,
    )
    .join("");
}

test("requires the release Firebase project and client without echoing input", () => {
  for (const invalid of [
    "",
    "test-key",
    "{}",
    json.replace("ummka-app", "other"),
    json.replace("muxx.ummka", "muxx.ummka.test"),
    json.replace("1:123:", "1:234:"),
    json.replace("android:abc", "android:"),
    json.replace(key, ""),
    json.replace(key, "test-key"),
    json.replace(key, key.slice(1)),
    json.replace(key, key.replace("x", "!")),
  ]) {
    assert.throws(() => firebaseResources(invalid), {
      message:
        "Expected Firebase project ummka-app and Android client muxx.ummka",
    });
  }
});

test("rejects any disabled or missing push component in the signed APK", () => {
  verifyAndroidPush(manifest(), resources, json);
  for (const [, name] of components) {
    for (const tree of [manifest(name), manifest().replace(name, "Other")]) {
      assert.throws(
        () => verifyAndroidPush(tree, resources, json),
        /must enable/u,
      );
    }
  }
});

test("checks packaged Firebase values against the release configuration", () => {
  for (const value of ["ummka-app", "1:123:android:abc", '"123"', key]) {
    assert.throws(
      () =>
        verifyAndroidPush(manifest(), resources.replace(value, "other"), json),
      /missing or incorrect/u,
    );
  }
  assert.throws(
    () => verifyAndroidPush(manifest(), "", json),
    /missing or incorrect/u,
  );
});

test("requires a matching default and rejects conflicting Android variants", () => {
  const localized = (value: string) => `${resources}      (ru) "${value}"\n`;
  verifyAndroidPush(manifest(), localized(key), json);
  for (const dump of [
    localized("other"),
    resources.replace(`() "${key}"`, `(ru) "${key}"`),
    `${resources}      (night) @0x7f001234\n`,
  ]) {
    assert.throws(
      () => verifyAndroidPush(manifest(), dump, json),
      /incorrect google_api_key/u,
    );
  }
});
