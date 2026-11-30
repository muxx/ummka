import assert from "node:assert/strict";
import { once } from "node:events";
import type { ServerResponse } from "node:http";
import { json } from "node:stream/consumers";
import { test } from "node:test";
import { accountScheduledPosts } from "../../src/mattermost/account-scheduled-posts.ts";
import { createRestTransport } from "../../src/mattermost/rest-transport.ts";
import { readSearchTimezone } from "../../src/mattermost/search-timezone.ts";
import { workspaceServerPolicy } from "../../src/mattermost/workspace-preferences.ts";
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
      async () => null,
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

for (const outcome of ["matching", "different", "lost", "expired"] as const) {
  test(`a signed schedule create preserves its identity: ${outcome}`, async (t) => {
    const id = "a".repeat(26);
    const otherId = "b".repeat(26);
    const userId = "u".repeat(26);
    const teamId = "t".repeat(26);
    const socketId = "i".repeat(26);
    const prefix = "/Mattermost/team";
    const mutationPath = `${prefix}/api/v4/posts/schedule`;
    const readPath = `${prefix}/api/v4/posts/scheduled/team/${teamId}?includeDirectChannels=true`;
    const draft = {
      channelId: scheduledDraft.channelId,
      rootId: scheduledDraft.rootId,
      message: "A separate scheduled attempt",
      fileIds: scheduledDraft.fileIds,
      scheduledAt: scheduledDraft.scheduledAt,
    };
    const content = {
      channel_id: draft.channelId,
      root_id: draft.rootId,
      message: draft.message,
      file_ids: draft.fileIds,
      scheduled_at: draft.scheduledAt,
    };
    const receipt = {
      ...content,
      create_at: scheduledDraft.scheduledAt - 1,
      user_id: userId,
    };
    const requests: string[] = [];
    const scheduled = [{ ...receipt, id: otherId }];
    const reply = (res: ServerResponse, status: number, body: unknown) =>
      res
        .writeHead(status, { "content-type": "application/json" })
        .end(JSON.stringify(body));
    const { base } = await listen(t, async (req, res) => {
      assert.equal(req.headers.authorization, "Bearer identity-fixture");
      requests.push(`${req.method} ${req.url}`);
      if (req.method === "POST") {
        assert.equal(req.url, mutationPath);
        assert.equal(req.headers["connection-id"], socketId);
        assert.deepEqual(await json(req), { ...content, id });
        if (outcome === "lost" || outcome === "expired") {
          scheduled.push({ ...receipt, id });
          res.destroy();
          return;
        }
        reply(res, 201, {
          ...receipt,
          id: outcome === "matching" ? id : otherId,
        });
      } else {
        assert.equal(req.method, "GET");
        assert.equal(req.url, readPath);
        assert.equal(req.headers["connection-id"], undefined);
        reply(res, 200, {
          [teamId]: outcome === "expired" ? [] : scheduled,
          directChannels: [],
        });
      }
    });
    const account = accountScheduledPosts(
      new Configuration({
        ...createRestTransport(base + prefix, fetch),
        accessToken: "identity-fixture",
      }),
      userId,
      (run, signal = new AbortController().signal) => run(signal),
      async () => socketId,
      async () => null,
    );
    await assert.rejects(
      account.createScheduledPost({ ...draft, id: "" }),
      /scheduled post ID/u,
    );
    assert.deepEqual(requests, []);

    const created = await account.createScheduledPost({ ...draft, id });
    if (outcome === "matching") {
      assert.equal(created.kind, "confirmed");
      assert.equal(created.post.id, id);
    } else {
      assert.deepEqual(created, { kind: "unconfirmed" });
    }
    assert.deepEqual(requests, [`POST ${mutationPath}`]);
    if (outcome !== "matching") {
      const rows = await account.readScheduledPosts(teamId, true);
      const expectedIds = [otherId];
      if (outcome === "lost") expectedIds.push(id);
      assert.deepEqual(
        rows.team.map((post) => post.id),
        outcome === "expired" ? [] : expectedIds,
      );
      assert.equal(
        rows.team.find((post) => post.id === id)?.id,
        outcome === "lost" ? id : undefined,
      );
      assert.deepEqual(requests, [`POST ${mutationPath}`, `GET ${readPath}`]);
    }
  });
}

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

test("signed schedule commands omit preserved recurrence, encode an explicit stop, and reject a disallowed weekly request", async (t) => {
  const userId = "u".repeat(26);
  const channelId = "c".repeat(26);
  const id = "a".repeat(26);
  const scheduledAt = 1_900_000_000_000;
  const posts: {
    method?: string;
    url?: string;
    body: Record<string, unknown>;
  }[] = [];
  let allowOnServer = true;
  let persisted = { repeat_type: "", repeat_timezone: "" };
  const { base } = await listen(t, async (req, res) => {
    assert.equal(req.headers.authorization, "Bearer scheduled-test");
    assert.equal(req.headers["connection-id"], "s".repeat(26));
    const body = (await json(req)) as Record<string, unknown>;
    posts.push({ method: req.method, url: req.url, body });
    if (body.repeat_type === "weekly" && !allowOnServer) {
      res.writeHead(400, { "content-type": "application/json" }).end(
        JSON.stringify({
          status_code: 400,
          id: "app.scheduled_post.recurring_disabled.app_error",
          message: "Recurring scheduled posts are disabled.",
        }),
      );
      return;
    }
    if (Object.hasOwn(body, "repeat_type"))
      persisted = {
        repeat_type: String(body.repeat_type),
        repeat_timezone: String(body.repeat_timezone),
      };
    res.writeHead(201, { "content-type": "application/json" }).end(
      JSON.stringify({
        ...body,
        ...persisted,
        id,
        user_id: userId,
        create_at: scheduledAt - 10_000,
        root_id: body.root_id ?? "",
      }),
    );
  });
  let allowInstallation: unknown;
  let scheduledPosts = "true";
  let license = "true";
  let settingsReads = 0;
  const account = accountScheduledPosts(
    new Configuration({
      ...createRestTransport(`${base}/chat`, (url, options) => {
        const headers = new Headers(options?.headers);
        headers.set("authorization", "Bearer scheduled-test");
        return fetch(url, { ...options, headers });
      }),
    }),
    userId,
    (run, signal = new AbortController().signal) => run(signal),
    async () => "s".repeat(26),
    async () => {
      settingsReads++;
      return workspaceServerPolicy(
        {
          ScheduledPosts: scheduledPosts,
          FeatureFlagRecurringScheduledPosts: allowInstallation,
        },
        { IsLicensed: license },
      );
    },
  );
  const post = { channelId, message: "Original", scheduledAt };
  const weekly = {
    ...post,
    repeatType: "weekly",
    repeatTimezone: "Europe/Paris",
  };
  const expectedCreate = {
    channel_id: channelId,
    message: post.message,
    scheduled_at: scheduledAt,
  };
  assert.equal((await account.createScheduledPost(post)).kind, "confirmed");
  assert.deepEqual(posts.shift(), {
    method: "POST",
    url: "/chat/api/v4/posts/schedule",
    body: expectedCreate,
  });
  assert.equal(settingsReads, 0);

  assert.deepEqual(await account.createScheduledPost(weekly), {
    kind: "recurrenceUnavailable",
    reason: "recurrenceDisabled",
  });
  allowInstallation = "true";
  license = "false";
  assert.deepEqual(await account.createScheduledPost(weekly), {
    kind: "recurrenceUnavailable",
    reason: "schedulingUnavailable",
  });
  license = "true";
  scheduledPosts = "false";
  assert.deepEqual(await account.createScheduledPost(weekly), {
    kind: "recurrenceUnavailable",
    reason: "schedulingUnavailable",
  });
  scheduledPosts = "true";
  assert.deepEqual(
    await account.createScheduledPost({ ...weekly, fileIds: ["f".repeat(26)] }),
    {
      kind: "recurrenceUnavailable",
      reason: "files",
    },
  );
  assert.deepEqual(
    await account.createScheduledPost({ ...weekly, type: "burn_on_read" }),
    {
      kind: "recurrenceUnavailable",
      reason: "burnOnRead",
    },
  );
  assert.equal(posts.length, 0);

  const series = await account.createScheduledPost(weekly);
  assert.equal(series.kind, "confirmed");
  assert.deepEqual(posts.shift()?.body, {
    ...expectedCreate,
    repeat_type: "weekly",
    repeat_timezone: "Europe/Paris",
  });
  const original = { ...post, id, userId, createAt: scheduledAt - 10_000 };
  const plainEdit = {
    ...original,
    repeatType: weekly.repeatType,
    repeatTimezone: weekly.repeatTimezone,
    message: "Revised",
    scheduledAt: scheduledAt + 10_000,
  };
  const expectedEdit = {
    ...expectedCreate,
    id,
    user_id: userId,
    create_at: original.createAt,
    message: "Revised",
    scheduled_at: plainEdit.scheduledAt,
  };
  allowInstallation = "false";
  allowOnServer = false;
  const moved = await account.updateScheduledPost(plainEdit);
  assert.equal(moved.kind, "confirmed");
  if (moved.kind === "confirmed") {
    assert.equal(moved.post.repeatType, "weekly");
    assert.equal(moved.post.repeatTimezone, "Europe/Paris");
  }
  assert.deepEqual(posts.shift(), {
    method: "PUT",
    url: `/chat/api/v4/posts/schedule/${id}`,
    body: expectedEdit,
  });
  assert.equal(
    (
      await account.updateScheduledPost(plainEdit, {
        recurrence: { kind: "stop" },
      })
    ).kind,
    "confirmed",
  );
  assert.deepEqual(posts.shift()?.body, {
    ...expectedEdit,
    repeat_type: "",
    repeat_timezone: "",
  });

  const enable = {
    recurrence: { kind: "weekly", timeZone: weekly.repeatTimezone },
  } as const;
  assert.deepEqual(await account.updateScheduledPost(plainEdit, enable), {
    kind: "recurrenceUnavailable",
    reason: "recurrenceDisabled",
  });
  assert.equal(posts.length, 0);
  allowInstallation = "true";
  const refused = await account.updateScheduledPost(plainEdit, enable);
  assert.equal(refused.kind, "refused");
  if (refused.kind === "refused")
    assert.equal(
      refused.refusal.code,
      "app.scheduled_post.recurring_disabled.app_error",
    );
  assert.equal(posts.length, 1);
  assert.equal(posts[0].body.repeat_type, "weekly");
});
