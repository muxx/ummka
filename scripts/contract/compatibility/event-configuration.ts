import assert from "node:assert/strict";
import { loadWorkspaceConfiguration } from "../../../src/mattermost/workspace-server.ts";
import { Configuration } from "../../../vendor/mattermost/index.js";

export async function checkEventConfiguration(
  base: string,
  adminToken: string,
  memberToken: string,
  version: string,
) {
  const member = new Configuration({
    basePath: base,
    accessToken: memberToken,
  });
  const { eventAddress, server, typing } =
    await loadWorkspaceConfiguration(member);
  assert.equal(typeof server.notificationDelivery?.push, "boolean");
  assert.equal(typeof server.notificationDelivery?.email, "boolean");
  assert.equal(server.minimumHashtagLength, 3);
  assert.equal(typeof server.emojiPickerEnabled, "boolean");
  assert.equal(typeof server.linkPreviewsEnabled, "boolean");
  assert.deepEqual(eventAddress, { url: "", securePort: "443" });
  assert.deepEqual(typing, {
    enabled: true,
    intervalMs: "5000",
    maxMembers: "1000",
  });
  async function update(
    url: string,
    port: number,
    enabled: boolean,
    intervalMs: number,
    maxMembers: number,
  ) {
    const reply = await fetch(base + "/api/v4/config/patch", {
      method: "PUT",
      headers: {
        Authorization: "Bearer " + adminToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        ServiceSettings: {
          WebsocketURL: url,
          WebsocketSecurePort: port,
          EnableUserTypingMessages: enabled,
          TimeBetweenUserTypingUpdatesMilliseconds: intervalMs,
        },
        TeamSettings: { MaxNotificationsPerChannel: maxMembers },
      }),
    });
    assert.equal(reply.status, 200);
    await reply.arrayBuffer();
  }
  const explicit = "wss://events.example.test/installation";
  try {
    await update(explicit, 8443, false, 1375, 4);
    const fresh = await loadWorkspaceConfiguration(member);
    assert.deepEqual(fresh.eventAddress, { url: explicit, securePort: "8443" });
    assert.deepEqual(fresh.server, {
      ...server,
      ...(server.mentions && {
        mentions: { ...server.mentions, maxNotificationsPerChannel: "4" },
      }),
    });
    assert.deepEqual(fresh.typing, {
      enabled: false,
      intervalMs: "1375",
      maxMembers: "4",
    });
    await update("", 443, true, 1000, 1);
    const boundary = await loadWorkspaceConfiguration(member);
    assert.deepEqual(boundary.typing, {
      enabled: true,
      intervalMs: "1000",
      maxMembers: "1",
    });
  } finally {
    await update("", 443, true, 5000, 1000);
  }
  console.log(
    `Mattermost ${version} verified signed typing defaults (true / 5000 / 1000), disabled updates (false / 1375 / 4), and the lower bounds (true / 1000 / 1) with the event route.`,
  );
}
