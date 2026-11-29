import assert from "node:assert/strict";
import { updateEmojiTonePreference } from "../../../src/mattermost/account-emoji-tone.ts";
import { loadAccountDirectory } from "../../../src/mattermost/navigation-data.ts";
import type { StandardEmojiTone } from "../../../src/mattermost/standard-emoji-picker.ts";
import {
  Configuration,
  type Preference,
  PreferencesApi,
  ResponseError,
} from "../../../vendor/mattermost/index.js";

const tones = [
  "1F3FB",
  "1F3FC",
  "1F3FD",
  "1F3FE",
  "1F3FF",
  "default",
] as const satisfies readonly StandardEmojiTone[];
const me = { userId: "me" };
const key = (row: Preference) => JSON.stringify([row.category, row.name]);
const rows = (preferences: Preference[]) =>
  new Map(preferences.map((row) => [key(row), row]));

export async function checkAccountEmojiTone(
  owner: { write: Configuration; read: Configuration; id: string },
  peer: { config: Configuration; id: string },
  version: string,
) {
  const requests: { method: string | undefined; url: string; body: unknown }[] =
    [];
  const signedWrite = new Configuration({
    basePath: owner.write.basePath,
    accessToken: owner.write.accessToken,
    fetchApi(input, init) {
      requests.push({
        method: init?.method,
        url: String(input),
        body: JSON.parse(String(init?.body)),
      });
      return (owner.write.fetchApi ?? fetch)(input, init);
    },
  });
  const ownApi = new PreferencesApi(owner.write);
  const peerApi = new PreferencesApi(peer.config);
  const readOwn = () => loadAccountDirectory(owner.read, owner.id);
  const readPeer = () => loadAccountDirectory(peer.config, peer.id);
  const unknown = {
    userId: owner.id,
    category: "emoji",
    name: "emoji_skintone",
    value: "future-tone",
  };
  const adjacent = {
    ...unknown,
    name: "test-adjacent-preference",
    value: "keep",
  };
  const peerTone = { ...unknown, userId: peer.id, value: "1F3FB" };
  const ownStart = await readOwn();
  const peerStart = await readPeer();
  assert.equal(ownStart.emojiTone, "default");
  assert.equal(peerStart.emojiTone, "default");
  const expectedOwn = rows(ownStart.preferences);
  const expectedPeer = rows(peerStart.preferences);
  assert.ok(
    !expectedOwn.has(key(unknown)) &&
      !expectedOwn.has(key(adjacent)) &&
      !expectedPeer.has(key(peerTone)),
  );
  try {
    await ownApi.updatePreferences({ ...me, preference: [unknown, adjacent] });
    await peerApi.updatePreferences({ ...me, preference: [peerTone] });
    expectedOwn.set(key(unknown), unknown);
    expectedOwn.set(key(adjacent), adjacent);
    expectedPeer.set(key(peerTone), peerTone);
    const unknownRead = await readOwn();
    assert.equal(unknownRead.emojiTone, null);
    assert.deepEqual(rows(unknownRead.preferences), expectedOwn);

    for (const tone of tones) {
      assert.equal(
        await updateEmojiTonePreference(signedWrite, owner.id, tone),
        "confirmed",
      );
      assert.deepEqual(requests.splice(0), [
        {
          method: "PUT",
          url: `${owner.write.basePath}/api/v4/users/me/preferences`,
          body: [
            {
              user_id: owner.id,
              category: unknown.category,
              name: unknown.name,
              value: tone,
            },
          ],
        },
      ]);
      expectedOwn.set(key(unknown), { ...unknown, value: tone });
      const confirmed = await readOwn();
      assert.equal(confirmed.emojiTone, tone);
      assert.deepEqual(rows(confirmed.preferences), expectedOwn);
      const independent = await readPeer();
      assert.equal(independent.emojiTone, peerTone.value);
      assert.deepEqual(rows(independent.preferences), expectedPeer);
    }
    await assert.rejects(
      ownApi.updatePreferences({
        ...me,
        preference: [{ ...peerTone, value: "1F3FF" }],
      }),
      (error) =>
        error instanceof ResponseError && error.response.status === 403,
    );
    assert.deepEqual(rows((await readPeer()).preferences), expectedPeer);
  } finally {
    await ownApi.deletePreferences({ ...me, preference: [unknown, adjacent] });
    await peerApi.deletePreferences({ ...me, preference: [peerTone] });
  }
  console.log(
    `Mattermost ${version} verified all six single-row signed emoji tone PUTs and independent readback, unknown value, adjacent settings, peer isolation and foreign owner HTTP 403.`,
  );
}
