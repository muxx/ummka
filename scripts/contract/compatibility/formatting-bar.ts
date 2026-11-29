import assert from "node:assert/strict";
import { updateFormattingBarPreference } from "../../../src/mattermost/account-formatting-bar.ts";
import { loadAccountDirectory } from "../../../src/mattermost/navigation-data.ts";
import {
  Configuration,
  type Preference,
  PreferencesApi,
  ResponseError,
} from "../../../vendor/mattermost/index.js";

const contexts = ["post", "comment", "edit"] as const;
const me = { userId: "me" };
const editor = (userId: string, name: string, value: string) => ({
  userId,
  category: "advanced_text_editor",
  name,
  value,
});
const key = (row: Preference) => JSON.stringify([row.category, row.name]);
const rows = (records: Preference[]) =>
  new Map(records.map((row) => [key(row), row]));

export async function checkFormattingBarPreferences(
  owner: { write: Configuration; read: Configuration; id: string },
  peer: { config: Configuration; id: string },
  version: string,
) {
  const requests: { method: string | undefined; url: string; body: unknown }[] =
    [];
  const write = new Configuration({
    basePath: owner.write.basePath,
    accessToken: owner.write.accessToken,
    fetchApi(input, init) {
      requests.push({
        method: init?.method,
        url: String(input),
        body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
      });
      return (owner.write.fetchApi ?? fetch)(input, init);
    },
  });
  const ownerApi = new PreferencesApi(owner.write);
  const peerApi = new PreferencesApi(peer.config);
  const ownerRead = () => loadAccountDirectory(owner.read, owner.id);
  const peerRead = () => loadAccountDirectory(peer.config, peer.id);
  const previous = await ownerRead();
  const previousPeer = await peerRead();
  assert.deepEqual(previous.formattingBarHidden, {
    post: false,
    comment: false,
    edit: false,
  });
  assert.deepEqual(
    previousPeer.formattingBarHidden,
    previous.formattingBarHidden,
  );
  const ownFixture = editor(owner.id, "unrecognized-context", "untouched");
  const peerFixture = editor(peer.id, "edit", "legacy-value");
  const ownedKeys = [
    ...contexts.map((context) => editor(owner.id, context, "")),
    ownFixture,
  ];
  assert.ok(
    ownedKeys.every((row) => !rows(previous.preferences).has(key(row))),
  );
  assert.ok(!rows(previousPeer.preferences).has(key(peerFixture)));
  try {
    await ownerApi.updatePreferences({ ...me, preference: [ownFixture] });
    await peerApi.updatePreferences({ ...me, preference: [peerFixture] });
    const expectedPeer = await peerRead();
    assert.deepEqual(expectedPeer.formattingBarHidden, {
      post: false,
      comment: false,
      edit: true,
    });
    const expected = rows(previous.preferences);
    expected.set(key(ownFixture), ownFixture);
    const expectedHidden = { ...previous.formattingBarHidden };
    for (const hidden of [true, false]) {
      for (const context of contexts) {
        assert.equal(
          await updateFormattingBarPreference(write, owner.id, context, hidden),
          "confirmed",
        );
        const changed = editor(owner.id, context, String(hidden));
        assert.deepEqual(requests.shift(), {
          method: "PUT",
          url: `${owner.write.basePath}/api/v4/users/me/preferences`,
          body: [
            {
              user_id: owner.id,
              category: changed.category,
              name: changed.name,
              value: changed.value,
            },
          ],
        });
        assert.equal(requests.length, 0);
        expected.set(key(changed), changed);
        expectedHidden[context] = hidden;
        const confirmed = await ownerRead();
        assert.deepEqual(confirmed.formattingBarHidden, expectedHidden);
        assert.deepEqual(rows(confirmed.preferences), expected);
        assert.deepEqual(
          rows((await peerRead()).preferences),
          rows(expectedPeer.preferences),
        );
      }
    }
    await assert.rejects(
      ownerApi.updatePreferences({
        ...me,
        preference: [editor(peer.id, "post", "true")],
      }),
      (error) =>
        error instanceof ResponseError && error.response.status === 403,
    );
    assert.deepEqual(
      rows((await peerRead()).preferences),
      rows(expectedPeer.preferences),
    );
  } finally {
    await ownerApi.deletePreferences({ ...me, preference: ownedKeys });
    await peerApi.deletePreferences({ ...me, preference: [peerFixture] });
  }
  console.log(
    `Mattermost ${version} verified six one-row signed formatting PUTs, independent owner reads, legacy bool semantics, unchanged sibling keys, peer isolation and foreign owner HTTP 403.`,
  );
}
