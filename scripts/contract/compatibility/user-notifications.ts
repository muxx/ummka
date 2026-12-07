import assert from "node:assert/strict";
import { readOwnEmailInterval } from "../../../src/mattermost/channel-notifications.ts";
import {
  Configuration,
  type Preference,
  PreferencesApi,
  UsersApi,
} from "../../../vendor/mattermost/index.js";

export async function checkUserNotifications(
  base: string,
  token: string,
  otherToken: string,
) {
  const config = new Configuration({ basePath: base, accessToken: token });
  const own = new UsersApi(config);
  const other = new UsersApi(
    new Configuration({ basePath: base, accessToken: otherToken }),
  );
  const otherBefore = await other.getUser({ userId: "me" });
  const active = await own.getUser({ userId: "me" });
  assert.ok(active.id && otherBefore.id !== active.id);
  const me = base + "/api/v4/users/me";
  const headers = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
  const rawSettings = async () => {
    const response = await fetch(me, { headers });
    assert.equal(response.status, 200);
    return (await response.json()).notify_props as Record<string, string>;
  };
  const setFixture = async (props: Record<string, string>) => {
    const response = await own.patchUserRaw({
      userId: "me",
      patchUserRequest: { notifyProps: props },
    });
    assert.equal(response.raw.status, 200);
    assert.equal((await response.value()).id, active.id);
  };
  const original = await rawSettings();
  const fresh = (await own.getUser({ userId: "me" })).notifyProps;
  assert.equal(original.desktop_threads, "all");
  assert.equal(fresh?.desktopThreads, original.desktop_threads);
  assert.equal(original.push_threads, "all");
  assert.equal(fresh?.pushThreads, original.push_threads);
  assert.equal(original.desktop_notification_sound, undefined);
  assert.equal(fresh?.desktopNotificationSound, undefined);

  try {
    const sparse: Record<string, string> = {
      ...original,
      desktop: "mention",
      push: "mention",
    };
    delete sparse.desktop_threads;
    delete sparse.push_threads;
    await setFixture(sparse);
    assert.deepEqual(await rawSettings(), sparse);
    for (const field of ["desktop_threads", "push_threads"]) {
      const current = await rawSettings();
      await setFixture({ ...current, [field]: "all" });
      assert.deepEqual(await rawSettings(), { ...current, [field]: "all" });
    }
    for (const [desktop, push] of [
      ["mention", "all"],
      ["all", "mention"],
    ]) {
      const preferences = {
        ...original,
        desktop_threads: desktop,
        push_threads: push,
        desktop_notification_sound: "Crackle",
        "plugin.fixture": "unchanged 😀",
      };
      await setFixture(preferences);
      const raw = await rawSettings();
      assert.deepEqual(raw, preferences);
      const saved = (await own.getUser({ userId: "me" })).notifyProps;
      assert.equal(saved?.desktopThreads, raw.desktop_threads);
      assert.equal(saved?.pushThreads, raw.push_threads);
      assert.equal(
        saved?.desktopNotificationSound,
        raw.desktop_notification_sound,
      );
      assert.equal(saved?.desktopSound, original.desktop_sound);
    }
    const muted = { ...(await rawSettings()), desktop_sound: "false" };
    await setFixture(muted);
    assert.deepEqual(await rawSettings(), muted);
    assert.equal((await rawSettings()).desktop_notification_sound, "Crackle");
    assert.deepEqual(
      (await other.getUser({ userId: "me" })).notifyProps,
      otherBefore.notifyProps,
    );
    assert.equal(await readOwnEmailInterval(config, active.id), null);
    for (const [interval, email] of [
      ["0", "false"],
      ["900", "true"],
    ]) {
      const preference: Preference = {
        userId: active.id,
        category: "notifications",
        name: "email_interval",
        value: interval,
      };
      const preferences = new PreferencesApi(config);
      assert.equal(
        (
          await preferences.updatePreferences({
            userId: "me",
            preference: [preference],
          })
        )?.status,
        "OK",
      );
      assert.deepEqual(
        await preferences.getPreferencesByCategoryByName({
          userId: "me",
          category: "notifications",
          preferenceName: "email_interval",
        }),
        preference,
      );
      await setFixture({ ...(await rawSettings()), email });
      assert.equal(await readOwnEmailInterval(config, active.id), interval);
      assert.deepEqual(await rawSettings(), { ...muted, email });
    }
    await setFixture({ ...original, mention_keys: "OPS,İ,ΟΣ,Ɤ" });
    assert.equal((await rawSettings()).mention_keys, "ops,i,οσ,Ɤ");
  } finally {
    await new PreferencesApi(config).deletePreferences({
      userId: "me",
      preference: [
        {
          userId: active.id,
          category: "notifications",
          name: "email_interval",
        },
      ],
    });
    await setFixture(original);
    assert.deepEqual(await rawSettings(), original);
  }
}
