import assert from "node:assert/strict";
import { once } from "node:events";
import type { ServerResponse } from "node:http";
import { test } from "node:test";
import { accountScheduledPosts } from "../../src/mattermost/account-scheduled-posts.ts";
import { createRestTransport } from "../../src/mattermost/rest-transport.ts";
import { readSearchTimezone } from "../../src/mattermost/search-timezone.ts";
import { Configuration } from "../../vendor/mattermost/index.js";
import { scheduledPostsFixture } from "../native-http/scheduled-posts.ts";
import {
  checkScheduledPosts,
  scheduledDraft,
} from "../webview-check/scheduled-posts.ts";
import { listen } from "./test-server.ts";

for (const [version, repeating] of [
  ["10.10.1", false],
  ["12.1.0", true],
] as const) {
  test(`the generated schedule exchange follows Mattermost ${version} over HTTP`, async (t) => {
    const userId = "u".repeat(26);
    const token = "fixture-scheduled-posts";
    const prefix = "/Mattermost/team";
    const fixture = scheduledPostsFixture(prefix, userId, token, repeating);
    const { base } = await listen(t, (req, res) => {
      void fixture
        .handle(req, res, new URL(req.url ?? "/", "http://localhost"))
        .then(
          (handled) => {
            if (!handled) res.writeHead(404).end();
          },
          (error: unknown) => {
            t.diagnostic(String(error));
            res.destroy(error instanceof Error ? error : undefined);
          },
        );
    });
    const connectionId = "i".repeat(26);
    const config = new Configuration({
      ...createRestTransport(`${base}${prefix}`, (url, init) => {
        const headers = new Headers(init?.headers);
        headers.set("Authorization", `Bearer ${token}`);
        const method = init?.method;
        assert.equal(
          headers.get("Connection-Id"),
          method === "GET" ? null : connectionId,
        );
        return fetch(url, { ...init, headers });
      }),
    });
    const api = accountScheduledPosts(
      config,
      userId,
      (run, signal = new AbortController().signal) => run(signal),
      async () => connectionId,
    );
    await checkScheduledPosts(
      {
        ...api,
        readSearchTimezone: (signal) =>
          readSearchTimezone(config, userId, signal),
      },
      repeating,
    );
    fixture.verify();
  });
}

test("a create receipt must be a 201 for the signed owner and exact post location", async () => {
  const userId = "u".repeat(26);
  const receipt = {
    id: "s".repeat(26),
    user_id: userId,
    channel_id: scheduledDraft.channelId,
    root_id: scheduledDraft.rootId,
    message: scheduledDraft.message,
    file_ids: scheduledDraft.fileIds,
    scheduled_at: scheduledDraft.scheduledAt,
    create_at: scheduledDraft.scheduledAt - 1,
  };
  const replies = [
    [200, receipt],
    [201, { ...receipt, user_id: "v".repeat(26) }],
    [201, { ...receipt, channel_id: "w".repeat(26) }],
    [201, { ...receipt, root_id: "" }],
    [201, [{ ...receipt }]],
  ] as const;
  let sent = 0;
  const account = accountScheduledPosts(
    new Configuration({
      basePath: "https://fixture.test",
      fetchApi: async () => {
        const [status, body] = replies[sent++];
        return Response.json(body, { status });
      },
    }),
    userId,
    async (run, signal = new AbortController().signal) => run(signal),
    async () => null,
  );
  for (const [i] of replies.entries()) {
    assert.deepEqual(await account.createScheduledPost(scheduledDraft), {
      kind: "unconfirmed",
    });
    assert.equal(sent, i + 1);
  }

  const early = new AbortController();
  const cancellation = new Error("fixture cancellation");
  early.abort(cancellation);
  await assert.rejects(
    account.createScheduledPost(scheduledDraft, early.signal),
    {
      message: cancellation.message,
    },
  );
  await assert.rejects(
    account.updateScheduledPost({
      ...scheduledDraft,
      id: receipt.id,
      userId: "v".repeat(26),
      createAt: receipt.create_at,
    }),
    /identity/u,
  );
  assert.equal(sent, replies.length);
});

test("a signed schedule read aborts the HTTP request with the caller's reason", async (t) => {
  let received!: (response: ServerResponse) => void;
  const pendingRequest = new Promise<ServerResponse>((resolve) => {
    received = resolve;
  });
  const { base } = await listen(t, (_req, res) => received(res));
  const account = accountScheduledPosts(
    new Configuration(createRestTransport(base, fetch)),
    "u".repeat(26),
    async (run, signal = new AbortController().signal) => run(signal),
    async () => null,
  );
  const cancel = new AbortController();
  const reason = new Error("Fixture switched accounts");
  const result = account
    .readScheduledPosts("t".repeat(26), true, cancel.signal)
    .catch((error: unknown) => error);
  const closed = once(await pendingRequest, "close");
  cancel.abort(reason);
  assert.equal(await result, reason);
  await closed;
});
