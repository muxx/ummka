import assert from "node:assert/strict";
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
  const endpoint = `${base}/api/v4/users/${author.id}/status/custom`;
  const headers = {
    Authorization: `Bearer ${author.token}`,
    "Content-Type": "application/json",
  };
  const saved = await fetch(endpoint, {
    method: "PUT",
    headers,
    body: JSON.stringify({
      emoji: "eye",
      text: "On duty",
      duration: "date_and_time",
      expires_at: expiresAt.toISOString(),
    }),
  });
  assert.equal(saved.status, 200);
  await saved.body?.cancel();
  const read = () =>
    loadVisibleProfiles(reader, { ids: [author.id], usernames: [] });
  try {
    const [profile] = await read();
    assert.deepEqual(profile.customStatus?.status, {
      emoji: "eye",
      text: "On duty",
      expiresAt: expiresAt.getTime(),
    });
  } finally {
    const cleared = await fetch(endpoint, { method: "DELETE", headers });
    assert.equal(cleared.status, 200);
    await cleared.body?.cancel();
  }
  const [profile] = await read();
  assert.equal(profile.customStatus?.status, null);
}
