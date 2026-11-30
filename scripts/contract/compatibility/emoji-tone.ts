import assert from "node:assert/strict";
import { updateEmojiTonePreference } from "../../../src/mattermost/account-emoji-tone.ts";
import {
  loadAccountDirectory,
  readOwnPreferences,
} from "../../../src/mattermost/navigation-data.ts";
import { projectComposerPreferences } from "../../../src/mattermost/saved-composer-preferences.ts";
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
    // The actual pinned server applies this request. Only the client loses the response.
    const ambiguousWrite = new Configuration({
      basePath: owner.write.basePath,
      accessToken: owner.write.accessToken,
      async fetchApi(input, init) {
        assert.equal(init?.method, "PUT");
        const response = await (owner.write.fetchApi ?? fetch)(input, init);
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { status: "OK" });
        throw new TypeError("Fixture dropped the accepted response");
      },
    });
    await assert.rejects(
      updateEmojiTonePreference(ambiguousWrite, owner.id, "1F3FD"),
      { name: "FetchError" },
    );
    const checks: string[] = [];
    const checkOnly = new Configuration({
      basePath: owner.read.basePath,
      accessToken: owner.read.accessToken,
      fetchApi(input, init) {
        assert.equal(init?.method, "GET");
        assert.equal(
          String(input),
          `${owner.read.basePath}/api/v4/users/me/preferences`,
        );
        checks.push(String(input));
        return (owner.read.fetchApi ?? fetch)(input, init);
      },
    });
    const confirmed = () =>
      readOwnPreferences(checkOnly, owner.id).then(projectComposerPreferences);
    assert.deepEqual(await confirmed(), {
      formattingBarHidden: { post: false, comment: false, edit: false },
      emojiTone: "1F3FD",
      recentSchedule: null,
    });
    await assert.rejects(
      ownApi.updatePreferences({
        ...me,
        preference: [{ ...peerTone, value: "1F3FF" }],
      }),
      (error) =>
        error instanceof ResponseError && error.response.status === 403,
    );
    assert.deepEqual(rows((await readPeer()).preferences), expectedPeer);
    assert.equal((await confirmed()).emojiTone, "1F3FD");
    assert.equal(checks.length, 2);
  } finally {
    await ownApi.deletePreferences({ ...me, preference: [unknown, adjacent] });
    await peerApi.deletePreferences({ ...me, preference: [peerTone] });
  }
  console.log(
    `Mattermost ${version} verified all six single-row signed emoji tone PUTs and independent readback, unknown value, adjacent settings, peer isolation, lost accepted PUT response verified by one own GET, and foreign owner HTTP 403.`,
  );
}
