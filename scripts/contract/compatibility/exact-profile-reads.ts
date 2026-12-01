import assert from "node:assert/strict";
import { observeVisiblePerson } from "../../../src/channels/visible-person-observation.ts";
import { channelProfile } from "../../../src/mattermost/channel-profiles.ts";
import { readConversationRecipient } from "../../../src/mattermost/link-recipient.ts";
import { loadVisibleProfiles } from "../../../src/mattermost/visible-profiles.ts";
import {
  Configuration,
  ResponseError,
  UsersApi,
} from "../../../vendor/mattermost/index.js";

export async function checkExactProfileReads(
  basePath: string,
  adminToken: string,
  memberToken: string,
  person: { id: string; username: string; email: string },
  version: string,
) {
  assert.equal(person.email, "history+lookup?#%42@example.test");
  const signed = new Configuration({ basePath, accessToken: memberToken });
  const users = new UsersApi(signed);
  const anonymous = new UsersApi(new Configuration({ basePath }));
  const headers = {
    Authorization: `Bearer ${adminToken}`,
    "Content-Type": "application/json",
  };
  const config = await fetch(`${basePath}/api/v4/config`, { headers });
  assert.equal(config.status, 200);
  const original = (await config.json()).PrivacySettings;
  const { ShowEmailAddress, ShowFullName } = original;
  assert.equal(typeof ShowEmailAddress, "boolean");
  assert.equal(typeof ShowFullName, "boolean");
  async function setPrivacy(settings: {
    ShowEmailAddress?: boolean;
    ShowFullName?: boolean;
  }) {
    const response = await fetch(`${basePath}/api/v4/config/patch`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ PrivacySettings: settings }),
    });
    assert.equal(response.status, 200);
  }
  const status = (expected: number) => (error: unknown) =>
    error instanceof ResponseError && error.response.status === expected;
  try {
    await setPrivacy({ ShowEmailAddress: true });
    const confirmed = channelProfile(
      await users.getUser({ userId: person.id }),
    );
    assert.notEqual(confirmed.updateAt, null);
    const empty = async () => ({ usernames: {}, profiles: {} });
    const saved = async () => ({
      usernames: { [person.username]: person.id },
      profiles: { [person.id]: confirmed },
    });
    const byName = { kind: "username", name: person.username } as const;
    const byEmail = { kind: "email", email: person.email } as const;
    for (const [target, directory] of [
      [{ kind: "user-id", id: person.id }, empty],
      [byName, empty],
      [byName, saved],
      [byEmail, empty],
    ] as const) {
      assert.deepEqual(
        await readConversationRecipient(users, target, directory),
        confirmed,
      );
    }
    assert.equal(
      await readConversationRecipient(
        users,
        { kind: "username", name: "fixture:remote" },
        empty,
      ),
      null,
    );
    assert.equal(
      (await users.getUserByUsername({ username: person.username })).id,
      person.id,
    );
    assert.equal(
      (await users.getUserByEmail({ email: person.email })).id,
      person.id,
    );
    await assert.rejects(
      users.getUserByUsername({ username: "absent-exact-profile" }),
      status(404),
    );
    await assert.rejects(
      users.getUserByEmail({ email: "absent-exact@example.test" }),
      status(404),
    );
    await assert.rejects(
      users.getUserByUsername({ username: "fixture:remote" }),
      status(404),
    );
    await assert.rejects(
      anonymous.getUserByUsername({ username: person.username }),
      status(401),
    );
    await assert.rejects(
      anonymous.getUserByEmail({ email: person.email }),
      status(401),
    );
    await setPrivacy({ ShowEmailAddress: false });
    assert.equal(await readConversationRecipient(users, byEmail, empty), null);
    assert.deepEqual(
      await readConversationRecipient(users, byName, empty),
      confirmed,
    );
    await assert.rejects(
      users.getUserByEmail({ email: person.email }),
      status(403),
    );
    await assert.rejects(
      users.getUserByEmail({ email: "absent-exact@example.test" }),
      status(403),
    );
    const stillVisible = await users.getUserByUsername({
      username: person.username,
    });
    assert.equal(stillVisible.id, person.id);
    assert.ok(!stillVisible.email);
    await checkVisiblePersonObservation(signed, person.id, version, (enabled) =>
      setPrivacy({ ShowFullName: enabled }),
    );
  } finally {
    await setPrivacy({ ShowEmailAddress, ShowFullName });
  }
  console.log(
    `Mattermost ${version} verified exact username and an email containing +?# and literal %42, hidden email, missing profiles and unsigned access.`,
  );
  console.log(
    `Mattermost ${version} verified the signed recipient by ID, known and unknown names, and email.`,
  );
}

async function checkVisiblePersonObservation(
  signed: Configuration,
  personId: string,
  version: string,
  showFullName: (enabled: boolean) => Promise<void>,
) {
  await showFullName(true);
  const ids = [personId];
  const [profile] = await loadVisibleProfiles(signed, { ids, usernames: [] });
  assert.equal(profile.id, personId);
  assert.equal(profile.firstName, "Profile");
  assert.equal(profile.lastName, "Fixture");
  const cached = { ...profile, nameObservation: "1" };
  await showFullName(false);
  const users = new UsersApi(signed);
  const login = new AbortController();
  const source = new AbortController();
  let exactReads = 0;
  const account: Parameters<typeof observeVisiblePerson>[0] = {
    lifetime: login.signal,
    async readSavedProfiles({ ids }) {
      return {
        usernames: {},
        profiles: ids.includes(personId) ? { [personId]: cached } : {},
      };
    },
    async refreshVisiblePerson(id, signal) {
      // The stock HTTP fixture stands in for the account's SQLite commit.
      const nameObservation = String(++exactReads + 1);
      const profile = await readConversationRecipient(
        users,
        { kind: "user-id", id },
        this.readSavedProfiles,
        signal,
      );
      return profile && { ...profile, nameObservation };
    },
  };
  const open = (id: string) =>
    observeVisiblePerson(account, id, source.signal, true);
  function settle(view: ReturnType<typeof open>) {
    return new Promise<void>((resolve) => {
      const unsubscribe = view.subscribe(() => {
        if (["loading", "refreshing"].includes(view.getSnapshot().status))
          return;
        unsubscribe();
        resolve();
      });
    });
  }
  const visible = open(personId);
  await settle(visible);
  assert.equal(visible.getSnapshot().status, "ready");
  const selected = visible.getSnapshot().value;
  assert.equal(selected?.id, personId);
  assert.equal(selected.nameObservation, "2");
  assert.equal(selected.updateAt, profile.updateAt);
  assert.equal(selected.firstName, "");
  assert.equal(selected.lastName, "");
  const missing = open("z".repeat(26));
  await settle(missing);
  assert.deepEqual(missing.getSnapshot(), { status: "forbidden", value: null });
  assert.equal(exactReads, 2);
  source.abort();
  assert.deepEqual(visible.getSnapshot(), { status: "closed", value: null });
  assert.deepEqual(missing.getSnapshot(), { status: "closed", value: null });
  console.log(
    `Mattermost ${version} verified a signed open profile by exact ID, full-name privacy at the same profile version, absent ID and source revocation.`,
  );
}
