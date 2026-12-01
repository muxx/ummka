import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter, once } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { json } from "node:stream/consumers";
import { respondToAccount } from "./account.ts";
import { respondToWorkspace } from "./workspace.ts";

export function recipientWindowFixture() {
  const own = "f".repeat(26),
    team = "Team0123456789012345678901";
  const peer = "p".repeat(26),
    second = "q".repeat(26),
    remote = "r".repeat(26),
    direct = "s".repeat(26);
  const people = [
    { id: own, username: "fixture-author", update_at: 100, delete_at: 0 },
    { id: peer, username: "north", update_at: 101, delete_at: 0 },
    { id: second, username: "south", update_at: 102, delete_at: 0 },
  ];
  const remotePerson = {
    id: remote,
    username: "remote",
    update_at: 103,
    delete_at: 0,
    remote_id: "x".repeat(26),
  };
  function fingerprint(ids: string[]) {
    return createHash("sha1")
      .update([...ids].sort().join(""))
      .digest("hex");
  }
  const source = {
    id: "g".repeat(26),
    name: fingerprint([own, peer, second]),
    display_name: "fixture-author, north, south",
    message: "Original group history",
    postId: "a".repeat(26),
    reactor: peer,
  };
  const changed = {
    id: "z".repeat(26),
    name: fingerprint([own, peer, second, remote]),
    display_name: "fixture-author, north, remote, south",
    message: "Different group history",
    postId: "b".repeat(26),
  };
  const remoteCheck = `sharedchannels/users/me/can_dm/${remote}`;
  const signals = new EventEmitter();
  const checked = once(signals, "checked");
  const eligibility = once(signals, "eligible");
  const visibility: { selfOpenedAt?: string } = {};
  const prefix = "/recipient-window/api/v4/";
  const browserToken = "fixture-recipient-window";
  const participantPath = `users/${peer}`;
  const visits: string[] = [];
  let participantStatusReads = 0;
  let created = false;
  let refreshFailed = false;
  let groupCreated = false;
  let groupRefreshFailed = false;
  let groupShown = false;
  let incompleteRoster = true;
  let expectingRosterProfiles = false;
  return {
    async confirmRemote() {
      await checked;
      signals.emit("eligible");
    },
    async waitForParticipantRead() {
      if (visits.includes(participantPath)) return;
      await once(signals, "participant-read", {
        signal: AbortSignal.timeout(5000),
      });
    },
    async serve(req: IncomingMessage, res: ServerResponse, url: URL) {
      if (!url.pathname.startsWith(prefix)) return false;
      const path = url.pathname.slice(prefix.length);
      const send = (body: unknown, status = 200) => {
        assert.equal(req.headers.authorization, `Bearer ${browserToken}`);
        assert.equal(req.headers.cookie, undefined);
        res
          .writeHead(status, { "Content-Type": "application/json" })
          .end(JSON.stringify(body));
        visits.push(path);
        return true;
      };
      if (path === "config/client" && req.headers.authorization !== undefined) {
        assert.equal(req.method, "GET");
        assert.equal(url.search, "?format=old");
        return send({
          CollapsedThreads: "always_on",
          TeammateNameDisplay: "username",
          FeatureFlagEnableSharedChannelsDMs: "true",
        });
      }
      if (path === "users/status/ids") {
        assert.equal(req.method, "POST");
        assert.equal(url.search, "");
        const ids = await json(req);
        assert(Array.isArray(ids));
        const includesPeer = ids.includes(peer);
        assert.deepEqual(
          [...ids].sort(),
          includesPeer
            ? [peer, ...(ids.includes(own) ? [own] : [])].sort()
            : [own],
        );
        if (includesPeer) participantStatusReads++;
        return send(
          ids.map((id) => ({
            user_id: id,
            status: id === peer ? "away" : created ? "ooo" : "dnd",
            manual: id === own,
            last_activity_at: 0,
            dnd_end_time: 0,
          })),
        );
      }
      if (path === participantPath) {
        assert.equal(req.method, "GET");
        assert.equal(url.search, "");
        send(people[1]);
        signals.emit("participant-read");
        return true;
      }
      if (path === "users") {
        assert.equal(req.method, "GET");
        assert.deepEqual(Object.fromEntries(url.searchParams), {
          in_team: team,
          active: "true",
          page: "0",
          per_page: "100",
        });
        return send([people[0], remotePerson, ...people.slice(1)]);
      }
      if (path === remoteCheck) {
        assert.equal(req.method, "GET");
        assert.equal(url.search, "");
        signals.emit("checked");
        await eligibility;
        return send({ can_dm: true });
      }
      if (path === "users/search") {
        assert.equal(req.method, "POST");
        assert.deepEqual(await json(req), {
          term: "south",
          team_id: team,
          allow_inactive: false,
          limit: 100,
        });
        return send([people[2]]);
      }
      if (path === `channels/${source.id}`) {
        assert.equal(req.method, "GET");
        assert.equal(url.search, "");
        return send({ ...source, team_id: "", type: "G", delete_at: 0 });
      }
      const groupStats =
        path === `channels/${source.id}/stats`
          ? { channel_id: source.id, member_count: 3 }
          : groupCreated && path === `channels/${changed.id}/stats`
            ? { channel_id: changed.id, member_count: 4 }
            : null;
      if (groupStats) {
        assert.equal(req.method, "GET");
        assert.equal(url.search, "?exclude_files_count=true");
        return send(groupStats);
      }
      if (path === `channels/${source.id}/members`) {
        assert.equal(req.method, "GET");
        assert.deepEqual(Object.fromEntries(url.searchParams), {
          page: "0",
          per_page: "9",
        });
        expectingRosterProfiles = true;
        return send(
          [own, peer, second].map((user_id) => ({
            channel_id: source.id,
            user_id,
          })),
        );
      }
      if (path === "users/ids" || path === "users/usernames") {
        assert.equal(req.method, "POST");
        assert.equal(url.search, "");
        const keys = await json(req);
        assert.ok(Array.isArray(keys));
        const field = path === "users/ids" ? "id" : "username";
        const profiles = [...people, remotePerson].filter((person) =>
          keys.includes(person[field]),
        );
        if (
          expectingRosterProfiles &&
          field === "id" &&
          keys.length === 2 &&
          keys.includes(peer) &&
          keys.includes(second)
        ) {
          expectingRosterProfiles = false;
          visits.push("group-roster-profiles");
          if (incompleteRoster) {
            incompleteRoster = false;
            return send(profiles.slice(0, 1));
          }
        }
        return send(profiles);
      }
      if (path === "channels/group") {
        assert.equal(req.method, "POST");
        assert.equal(url.search, "");
        const ids = await json(req);
        if (Array.isArray(ids) && ids.includes(remote)) {
          assert.deepEqual(ids, [own, peer, second, remote]);
          assert.equal(groupCreated, false, "Group picker replayed creation");
          groupCreated = true;
          return send(
            { ...changed, team_id: "", type: "G", delete_at: 0 },
            201,
          );
        }
        assert.deepEqual(ids, [own, peer, second]);
        return send(
          {
            id: "api.context.permissions.app_error",
            message: "Group conversations are restricted.",
            status_code: 403,
          },
          403,
        );
      }
      if (
        groupCreated &&
        path === "users/me/preferences" &&
        req.method === "PUT"
      ) {
        assert.equal(url.search, "");
        const rows = (await json(req)) as { value: string }[];
        assert.match(rows[1]?.value ?? "", /^[1-9]\d+$/u);
        assert.deepEqual(rows, [
          {
            user_id: own,
            category: "group_channel_show",
            name: changed.id,
            value: "true",
          },
          {
            user_id: own,
            category: "channel_open_time",
            name: changed.id,
            value: rows[1].value,
          },
        ]);
        groupShown = true;
        return send({ status: "OK" });
      }
      if (
        groupCreated &&
        !groupRefreshFailed &&
        path === `users/me/teams/${team}/channels`
      ) {
        assert.equal(req.method, "GET");
        groupRefreshFailed = true;
        return send(
          { id: "fixture.sidebar.unavailable", status_code: 503 },
          503,
        );
      }
      if (path === "channels/direct") {
        assert.equal(req.method, "POST");
        assert.equal(created, false, "Recipient picker posted twice");
        assert.deepEqual(await json(req), [own, own]);
        created = true;
        return send(
          {
            id: direct,
            team_id: "",
            type: "D",
            name: `${own}__${own}`,
            delete_at: 0,
          },
          201,
        );
      }
      if (
        created &&
        !refreshFailed &&
        path === `users/me/teams/${team}/channels`
      ) {
        assert.equal(req.method, "GET");
        refreshFailed = true;
        return send(
          { id: "fixture.sidebar.unavailable", status_code: 503 },
          503,
        );
      }
      const common = new URL(url);
      common.pathname = `/browser-action-check/api/v4/${path}`;
      const label =
        (await respondToWorkspace(req, res, common, own, false, {
          allowReactions: true,
          visible: created ? visibility : undefined,
          browserToken,
          groups: groupCreated
            ? [source, { ...changed, shown: groupShown }]
            : [source],
        })) ??
        respondToAccount(req, res, common, own, () => {}, { browserToken });
      assert.ok(label, `Unexpected recipient picker path ${path}`);
      visits.push(label);
      return true;
    },
    verify() {
      assert.equal(
        visits.filter((path) => path === "channels/group").length,
        2,
      );
      assert.equal(
        visits.filter((path) => path === "channels/direct").length,
        1,
      );
      assert.equal(visits.filter((path) => path === "users/search").length, 1);
      assert.equal(visits.filter((path) => path === participantPath).length, 1);
      assert.equal(
        participantStatusReads,
        1,
        "The visible profile reads its participant status once",
      );
      assert.ok(
        visits.includes(remoteCheck),
        "Recipient picker did not check the remote recipient",
      );
      assert.ok(
        refreshFailed,
        "Recipient picker did not retry reading the sidebar",
      );
      assert.ok(
        visibility.selfOpenedAt,
        "The ordinary navigation did not reopen the personal conversation",
      );
      assert.ok(visits.includes(`live-posts-${direct}`));
      for (const path of [
        `channels/${source.id}`,
        `channels/${source.id}/members`,
        "group-roster-profiles",
      ])
        assert.equal(visits.filter((visit) => visit === path).length, 4, path);
      assert.ok(groupCreated && groupRefreshFailed && groupShown);
      assert.ok(visits.includes(`live-posts-${source.id}`));
      assert.ok(visits.includes(`live-posts-${changed.id}`));
    },
  };
}
