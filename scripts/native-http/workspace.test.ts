import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { request } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { json } from "node:stream/consumers";
import { test } from "node:test";
import { accountFollowedThreads } from "../../src/mattermost/account-followed-threads.ts";
import { accountChannelAudience } from "../../src/mattermost/channel-audience.ts";
import { parseChannelsLink } from "../../src/mattermost/channels-link.ts";
import { accountDesktopUnread } from "../../src/mattermost/desktop-unread.ts";
import {
  readGroupLinkDestination,
  readNamedChannelDestination,
} from "../../src/mattermost/named-channel-destination.ts";
import { loadTeamDirectory } from "../../src/mattermost/navigation-data.ts";
import { readPostDestination } from "../../src/mattermost/post-destination.ts";
import { loadVisibleProfiles } from "../../src/mattermost/visible-profiles.ts";
import { Configuration, PostsApi } from "../../vendor/mattermost/index.js";
import {
  postLinks,
  systemReply as reply,
  systemRoot as root,
  systemDirect,
  systemGroup,
} from "../webview-check/link-examples.ts";
import { omittedProfileSample } from "../webview-check/profile-batch-sample.ts";
import { respondToAccount } from "./account.ts";
import { startFixture } from "./fixture.ts";
import { threadInboxWindowFixture } from "./thread-inbox-window.ts";
import {
  dockSnapshotVisits,
  releaseThreadTotalsVisit,
  respondToWorkspace,
  type WorkspaceFixtureState,
} from "./workspace.ts";

test("the signed WebView fixture distinguishes ID omission from exact refusal", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ummka-fixture-profile-batches-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fixture = await startFixture(dir);
  t.after(fixture.close);
  const base = `https://127.0.0.1:${fixture.webviewPorts[0]}/team/chat/api/v4/users/`;
  const profileRequest = (route: string, keys?: string[]) =>
    new Promise<{ status: number | undefined; body: unknown }>(
      (resolve, reject) => {
        const req = request(
          base + route,
          {
            method: keys ? "POST" : "GET",
            ca: fixture.ca,
            headers: {
              authorization: "Bearer fixture-prefixed-session",
              "content-type": "application/json",
            },
          },
          (res) =>
            void json(res).then((body) => {
              resolve({ status: res.statusCode, body });
            }, reject),
        );
        req.once("error", reject);
        req.end(keys ? JSON.stringify(keys) : undefined);
      },
    );

  const { id, username, description, unavailableUsername } =
    omittedProfileSample;
  const seed = await profileRequest("usernames", [username]);
  assert.equal(seed.status, 200);
  assert.deepEqual(seed.body, [
    {
      id,
      username,
      update_at: 123,
      is_bot: true,
      bot_description: description,
    },
  ]);
  assert.deepEqual(await profileRequest("ids", [id]), {
    status: 200,
    body: [],
  });
  assert.deepEqual(await profileRequest("usernames", [unavailableUsername]), {
    status: 503,
    body: { status_code: 503 },
  });
  assert.deepEqual(await profileRequest(id), {
    status: 403,
    body: { status_code: 403 },
  });
  const peers = ["p".repeat(26), "q".repeat(26)];
  const roster = await profileRequest("ids", peers);
  assert.equal(roster.status, 200);
  assert(Array.isArray(roster.body));
  assert.deepEqual(
    roster.body.map((profile) => profile.id),
    [...peers].reverse(),
  );
});

test("the compact subscription read belongs to the accepted thread reply", async (t) => {
  const visits: string[] = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "", "http://localhost");
    try {
      const visit = await respondToWorkspace(req, res, url, "", false, {
        acceptedThreadReply: visits.includes("live-window-send-reply"),
      });
      assert(visit);
      visits.push(visit);
    } catch (error) {
      assert(error instanceof assert.AssertionError);
      res.writeHead(400).end();
    }
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((done) => server.close(() => done())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/browser-action-check/api/v4/`;
  const headers = { Authorization: "Bearer fixture-browser-action" };
  const thread = (query: string) =>
    fetch(`${base}posts/${root}/thread?${query}`, { headers });
  const query = "collapsedThreads=true&direction=down&perPage=";
  const post = (reply: boolean) =>
    fetch(`${base}posts`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        channel_id: "c".repeat(26),
        message: reply
          ? "Posted from the thread window"
          : "Posted from the channel window",
        ...(reply && { root_id: root }),
        pending_post_id: `${"f".repeat(26)}:submitted`,
      }),
    });

  const opening = await thread("collapsedThreads=true&direction=up&perPage=60");
  assert.equal(opening.status, 200);
  const initial = await opening.json();
  assert.deepEqual(initial.order.slice(0, 2), [root, reply]);
  assert.equal(initial.order.length, 3);
  assert(
    initial.posts[initial.order[2]].create_at < initial.posts[reply].create_at,
  );
  assert.equal(initial.has_next, false);
  const beforeLast = initial.posts[initial.order[2]];
  const overlap = await thread(
    `${query}60&fromPost=${beforeLast.id}&fromCreateAt=${beforeLast.create_at}`,
  );
  assert.equal(overlap.status, 200);
  const refreshed = await overlap.json();
  assert.deepEqual(refreshed.order, [root, reply]);
  assert.deepEqual(refreshed.posts[reply], initial.posts[reply]);
  assert.equal(refreshed.has_next, false);
  for (const wrong of [
    `${query}60`,
    "collapsedThreads=true&direction=up&perPage=59",
  ])
    assert.equal((await thread(wrong)).status, 400);
  assert.equal((await thread(`${query}1`)).status, 400);
  assert.equal((await post(false)).status, 201);
  assert.equal((await thread(`${query}1`)).status, 400);
  assert.equal((await post(true)).status, 201);
  const result = await thread(`${query}1`);
  assert.equal(result.status, 200);
  const page = await result.json();
  assert.equal(page.posts[root].is_following, true);
  assert.equal(page.order.length, 2);
  assert.equal(page.has_next, true);
  for (const wrong of [
    `${query}2`,
    `${query}1&fromPost=${root}`,
    `${query}5&perPage=1`,
    `${query}1&skipFetchThreads=false`,
    "collapsedThreads=true&direction=up&perPage=1",
  ])
    assert.equal((await thread(wrong)).status, 400);
  assert.deepEqual(visits, [
    "live-window-thread",
    "live-thread-from-reply-down",
    "live-window-send",
    "live-window-send-reply",
    "live-window-follow-source",
  ]);
});

test("the native system-link fixture binds the signed named channel and its exact reply", async (t) => {
  const visits: string[] = [];
  const userId = "f".repeat(26);
  const visible: WorkspaceFixtureState = {};
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "", "http://localhost");
    try {
      const visit =
        (await respondToWorkspace(req, res, url, userId, false, {
          systemLinks: true,
          visible,
          groups: [
            {
              ...systemGroup,
              message: "",
              postId: "a".repeat(26),
              shown: false,
            },
          ],
        })) ??
        respondToAccount(req, res, url, userId, () => {}, {
          browserToken: "fixture-system-post",
        });
      assert(visit);
      visits.push(visit);
    } catch (error) {
      assert(error instanceof assert.AssertionError);
      res.writeHead(400).end();
    }
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((done) => server.close(() => done())));
  const { port } = server.address() as AddressInfo;
  const links = postLinks(port);
  const cold = parseChannelsLink(links.server, links.cold);
  assert(cold?.kind === "permalink");
  assert.equal(cold.postId, root);
  const warm = parseChannelsLink(links.server, links.warmNamedReply);
  assert(warm?.kind === "conversation" && warm.route === "channels");
  assert.equal(warm.postId, reply);

  const basePath = `http://127.0.0.1:${port}/browser-action-check`;
  const api = new Configuration({
    basePath,
    accessToken: "fixture-system-post",
  });
  const named = await readNamedChannelDestination(
    api,
    userId,
    warm.team,
    warm.identifier,
  );
  assert.equal(named.kind, "channel");
  assert.equal(named.channel.membership, "member");
  const posts = new PostsApi(api);
  const destination = await readPostDestination(posts, reply);
  assert.equal(destination.team?.id, named.team.id);
  assert.equal(destination.team?.joined, true);
  assert.equal(destination.channel.id, named.channel.id);
  assert.equal(destination.channel.joined, true);
  const post = await posts.getPost({ postId: reply });
  assert.equal(post.id, reply);
  assert.equal(post.rootId, root);
  assert.equal(post.channelId, named.channel.id);
  assert.match(post.message ?? "", /Open published root/u);
  assert.deepEqual(visits, [
    "system-named-team",
    "browser-entry-users/me/teams/members",
    "system-named-channel",
    "live-members",
    "system-reply-destination",
    "system-reply-anchor",
  ]);

  visits.length = 0;
  const group = await readGroupLinkDestination(
    api,
    userId,
    warm.team,
    systemGroup.name,
    systemGroup.id,
  );
  assert.equal(group.kind, "group");
  assert.equal(group.channelId, systemGroup.id);
  const audience = accountChannelAudience(api, (read) => read());
  assert.equal(await audience.readChannelMemberCount(group.channelId), 3);
  const profiles = await loadVisibleProfiles(api, {
    ids: [],
    usernames: ["fixture-author", "guest"],
  });
  assert.deepEqual(
    profiles.map(({ username }) => username),
    ["fixture-author", "guest"],
  );
  assert.deepEqual(visits, [
    "system-named-team",
    "browser-entry-users/me/teams/members",
    "system-group-identity",
    "system-group-membership",
    "info-channel-members",
    "system-group-profiles",
  ]);

  visits.length = 0;
  const directory = await loadTeamDirectory(api, userId, group.team.id);
  assert.ok(
    directory.channels.some(
      ({ channel, membership }) =>
        channel.id === systemDirect.id &&
        channel.type === "D" &&
        membership.userId === userId,
    ),
  );
  assert.deepEqual(visits.sort(), [
    "live-categories",
    "live-channels",
    "live-members",
  ]);

  const refresh = await fetch(
    `${basePath}/api/v4/posts/${root}/thread?direction=down&perPage=60&collapsedThreads=true`,
    { headers: { Authorization: "Bearer fixture-system-post" } },
  );
  assert.equal(refresh.status, 200);
  const terminal = await refresh.json();
  assert.deepEqual(terminal.order, [root, reply]);
  assert.equal(terminal.has_next, false);

  const nameRoute = `${basePath}/api/v4/teams/name/browser`;
  const refusedHeaders: HeadersInit[] = [
    {},
    { Authorization: "Bearer fixture-browser-action" },
    { Authorization: "Bearer fixture-system-post", Cookie: "session=wrong" },
  ];
  for (const headers of refusedHeaders)
    assert.equal((await fetch(nameRoute, { headers })).status, 400);

  const preferences = `${basePath}/api/v4/users/me/preferences`;
  const visibility = `${preferences}/group_channel_show/name/${systemGroup.id}`;
  const headers = { Authorization: "Bearer fixture-system-post" };
  const missing = await fetch(visibility, { headers });
  assert.equal(missing.status, 400);
  assert.equal((await missing.json()).id, "app.preference.get.app_error");
  const shown = {
    user_id: userId,
    category: "group_channel_show",
    name: systemGroup.id,
    value: "true",
  };
  const opened = await fetch(preferences, {
    method: "PUT",
    headers,
    body: JSON.stringify([
      shown,
      { ...shown, category: "channel_open_time", value: "123" },
    ]),
  });
  assert.equal(opened.status, 200);
  const confirmed = await fetch(visibility, { headers });
  assert.equal(confirmed.status, 200);
  assert.deepEqual(await confirmed.json(), shown);
  for (const headers of refusedHeaders)
    assert.equal((await fetch(visibility, { headers })).status, 400);
});

test("the inbox window serves signed memberships and the created channel’s history", async (t) => {
  const unexpected = async () => {
    throw Error("Unexpected native input");
  };
  const serve = threadInboxWindowFixture(
    () => false,
    unexpected,
    unexpected,
    unexpected,
    unexpected,
    unexpected,
  );
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      if (!(await serve(req, res, url))) res.writeHead(404).end();
    } catch (error) {
      res.writeHead(400).end(String(error));
    }
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const basePath = `http://127.0.0.1:${(server.address() as AddressInfo).port}/inbox-window`;
  const base = `${basePath}/api/v4`;
  const init = { headers: { Authorization: "Bearer fixture-browser-action" } };
  const id = "c".repeat(26);
  assert.equal(
    (await (await fetch(`${base}/channels/${id}`, init)).json()).id,
    id,
  );
  const member = await (
    await fetch(`${base}/channels/${id}/members/me`, init)
  ).json();
  assert.equal(member.channel_id, id);
  assert.equal(member.user_id, "f".repeat(26));

  const team = "Team0123456789012345678901";
  const created = await fetch(`${base}/channels`, {
    ...init,
    method: "POST",
    body: JSON.stringify({
      team_id: team,
      type: "P",
      name: "release-rehearsal-2",
      display_name: "Release rehearsal",
      header: "Weekly status",
      purpose: "Release team",
    }),
  });
  assert.equal(created.status, 201);
  const channel = (await created.json()).id;
  const api = new Configuration({
    basePath,
    accessToken: "fixture-browser-action",
  });
  await loadTeamDirectory(api, member.user_id, team);
  assert.equal(
    (await fetch(`${base}/system/ping?step=directory-create-release`)).status,
    204,
  );
  await loadTeamDirectory(api, member.user_id, team);
  const posts = `${base}/channels/${channel}/posts`;
  const delta = (since: number) =>
    fetch(
      `${posts}?since=${since}&skipFetchThreads=true&collapsedThreads=false&collapsedThreadsExtended=false`,
      init,
    );
  const head = await fetch(
    `${posts}?page=0&per_page=60&skipFetchThreads=false&collapsedThreads=true&collapsedThreadsExtended=false`,
    init,
  );
  assert.equal(head.status, 200);
  const latest = await head.json();
  assert.equal(latest.order.length, 1);
  const before = await delta(562);
  assert.equal(before.status, 200);
  assert.deepEqual(await before.json(), latest);
  const at = await delta(563);
  assert.equal(at.status, 200);
  assert.deepEqual(await at.json(), { ...latest, order: [], posts: {} });
});

test("the Dock can read the other team advertised by the workspace Back fixture", async (t) => {
  const who = "f".repeat(26);
  const visits: string[] = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      const visit =
        (await respondToWorkspace(req, res, url, who, false, {
          visible: {},
        })) ??
        respondToAccount(req, res, url, who, () => {}, {
          multipleBrowserTeams: true,
        });
      assert(visit);
      visits.push(visit);
    } catch (error) {
      res.writeHead(400).end(String(error));
    }
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((done) => server.close(() => done())));
  const basePath = `http://127.0.0.1:${(server.address() as AddressInfo).port}/browser-action-check`;
  const api = new Configuration({
    basePath,
    accessToken: "fixture-browser-action",
  });
  const threads = accountFollowedThreads(api, (read) => read());
  const unread = accountDesktopUnread(api, who, threads);
  await unread.read(null, new AbortController().signal);
  assert.deepEqual(
    visits.sort(),
    [...dockSnapshotVisits, "background-thread-totals"].sort(),
  );
  const release = "b".repeat(26);
  await loadTeamDirectory(api, who, release);
  assert.equal(
    visits.filter((name) => name === releaseThreadTotalsVisit).length,
    1,
  );
  assert.equal(
    visits.filter(
      (name) => name === `browser-entry-users/me/teams/${release}/channels`,
    ).length,
    2,
  );
});
