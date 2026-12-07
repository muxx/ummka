import assert from "node:assert/strict";
import {
  readOwnCustomStatus,
  writeOwnCustomStatus,
} from "../../../src/mattermost/own-custom-status.ts";
import { loadVisibleProfiles } from "../../../src/mattermost/visible-profiles.ts";
import { loadWorkspaceServerPolicy } from "../../../src/mattermost/workspace-server.ts";
import { Configuration } from "../../../vendor/mattermost/index.js";

export async function checkCustomUserStatus(
  base: string,
  author: { id: string; token: string },
  readerToken: string,
) {
  const reader = new Configuration({
    basePath: base,
    accessToken: readerToken,
  });
  assert.equal(
    (await loadWorkspaceServerPolicy(reader)).customUserStatusesEnabled,
    true,
  );
  const expiresAt = new Date(Date.now() + 3_600_000);
  const owner = new Configuration({
    basePath: base,
    accessToken: author.token,
  });
  await writeOwnCustomStatus(owner, {
    emoji: "eye",
    text: "On duty",
    duration: "date_and_time",
    expiresAt: expiresAt.toISOString(),
  });
  const read = () =>
    loadVisibleProfiles(reader, { ids: [author.id], usernames: [] });
  try {
    const own = await readOwnCustomStatus(owner, author.id);
    assert.equal(own.status?.duration, "date_and_time");
    assert.equal(own.status?.status.expiresAt, expiresAt.getTime());
    const [profile] = await read();
    assert.deepEqual(profile.customStatus?.status, {
      emoji: "eye",
      text: "On duty",
      expiresAt: expiresAt.getTime(),
    });
    const longName =
      "people_holding_hands_medium_light_skin_tone_medium_light_skin_tone";
    await writeOwnCustomStatus(owner, { emoji: longName, text: "" });
    assert.equal(
      (await readOwnCustomStatus(owner, author.id)).status?.status.emoji,
      longName,
    );
    assert.equal((await read())[0].customStatus?.status?.emoji, longName);
  } finally {
    await writeOwnCustomStatus(owner, null);
  }
  assert.equal((await readOwnCustomStatus(owner, author.id)).status, null);
  const [profile] = await read();
  assert.equal(profile.customStatus?.status, null);
}
