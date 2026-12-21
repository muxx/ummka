import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { stringAttributes, treeElements } from "./release-app-links.ts";

const path = "src-tauri/gen/android/app/google-services.json";

export function firebaseResources(json: string) {
  // Never include configuration values or JSON parser excerpts in CI logs.
  try {
    const config = JSON.parse(json);
    const project = config.project_info;
    const client = config.client.find(
      (entry: {
        client_info: { android_client_info: { package_name: string } };
      }) => entry.client_info.android_client_info.package_name === "muxx.ummka",
    );
    const app = client.client_info.mobilesdk_app_id;
    const key = client.api_key[0].current_key;
    if (
      project.project_id === "ummka-app" &&
      typeof project.project_number === "string" &&
      /^\d+$/u.test(project.project_number) &&
      typeof app === "string" &&
      app.startsWith(`1:${project.project_number}:android:`) &&
      /:android:[a-f0-9]+$/u.test(app) &&
      typeof key === "string" &&
      // Firebase Installations 20.0.0, Utils.isValidApiKeyFormat.
      /^A[\w-]{38}$/u.test(key)
    ) {
      return {
        project_id: project.project_id,
        google_app_id: app,
        gcm_defaultSenderId: project.project_number,
        google_api_key: key,
      };
    }
  } catch {
    // Report the same configuration error for malformed and incomplete files.
  }
  throw new Error(
    "Expected Firebase project ummka-app and Android client muxx.ummka",
  );
}

export function verifyAndroidPush(
  tree: string,
  resources: string,
  json: string,
) {
  const expected = firebaseResources(json);
  for (const [type, name] of [
    ["receiver", "com.google.firebase.iid.FirebaseInstanceIdReceiver"],
    ["receiver", "muxx.ummka.PushBlockReceiver"],
    ["service", "muxx.ummka.PushPortraitJob"],
    ["service", "muxx.ummka.PushSyncJob"],
    ["service", "muxx.ummka.PushService"],
  ]) {
    const component = treeElements(tree, type).find(
      (element) => stringAttributes(element, "name")[0] === name,
    );
    assert(
      component &&
        /^ +A: android:enabled\(0x[0-9a-f]+\)=\(type 0x12\)0xffffffff$/mu.test(
          component,
        ),
      `Signed APK must enable ${name}`,
    );
  }
  // Android may select a qualified resource instead of the default.
  const lines = resources.split(/\r?\n/u).map((line) => line.trim());
  for (const [name, value] of Object.entries(expected)) {
    const header = new RegExp(`^resource 0x[0-9a-f]+ string/${name}$`, "u");
    const start = lines.findIndex((line) => header.test(line));
    const error = `Signed APK has missing or incorrect ${name}`;
    assert(start >= 0, error);
    let hasDefault = false;
    for (let i = start + 1; lines[i]?.startsWith("("); i++) {
      const row = /^\(([^)]*)\) "([^"]+)"$/u.exec(lines[i]);
      assert(row && row[2] === value, error);
      if (!row[1]) hasDefault = true;
    }
    assert(hasDefault, error);
  }
}

if (import.meta.main) {
  switch (process.argv[2]) {
    case "configure": {
      const encoded = process.env.ANDROID_GOOGLE_SERVICES_BASE64;
      assert(
        encoded,
        "Set ANDROID_GOOGLE_SERVICES_BASE64 for Android releases",
      );
      const json = Buffer.from(encoded, "base64").toString("utf8");
      firebaseResources(json);
      writeFileSync(path, json, { mode: 0o600, flag: "wx" });
      break;
    }
    case "verify":
      verifyAndroidPush(
        readFileSync(process.argv[3], "utf8"),
        readFileSync(process.argv[4], "utf8"),
        readFileSync(path, "utf8"),
      );
      break;
    default:
      throw new Error("Expected configure or verify");
  }
}
