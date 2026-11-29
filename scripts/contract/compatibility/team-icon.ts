import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { readTeamImage } from "../../../src/mattermost/account-team-image.ts";
import { projectJoinedTeams } from "../../../src/mattermost/joined-teams.ts";
import { loadAccountDirectory } from "../../../src/mattermost/navigation-data.ts";
import {
  Configuration,
  ResponseError,
  TeamsApi,
} from "../../../vendor/mattermost/index.js";

// The server scales these solid RGB fixtures to 128 × 128 and re-encodes them.
const blue =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGOUiN3MwMDAxAAGAA1vASxjS38pAAAAAElFTkSuQmCC";
const red =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGPcY+XHwMDAxAAGAA/IAUg2pi+WAAAAAElFTkSuQmCC";

function iconColor(bytes: Buffer) {
  assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.equal(bytes.toString("ascii", 12, 16), "IHDR");
  assert.equal(bytes.readUInt32BE(16), 128);
  assert.equal(bytes.readUInt32BE(20), 128);
  assert.equal(bytes[24], 8);
  assert.ok(bytes[25] === 2 || bytes[25] === 6);
  assert.equal(bytes[28], 0);
  const image: Buffer[] = [];
  for (let offset = 8; offset + 12 <= bytes.length; ) {
    const next = offset + 12 + bytes.readUInt32BE(offset);
    assert.ok(next <= bytes.length);
    if (bytes.toString("ascii", offset + 4, offset + 8) === "IDAT")
      image.push(bytes.subarray(offset + 8, next - 4));
    offset = next;
  }
  // The first pixel of the first scanline has no filter neighbors.
  return [...inflateSync(Buffer.concat(image)).subarray(1, 4)];
}

export async function checkTeamIcon(
  version: string,
  admin: Configuration,
  adminToken: string,
  member: { id: string; token: string },
  outsiderToken: string,
  create: (route: string, body: object, token?: string) => Promise<Response>,
) {
  const base = admin.basePath;
  const prefix = "/mattermost/fixture";
  const wire: URL[] = [];
  const { id: teamId }: { id: string } = await (
    await create(
      "teams",
      { name: "icon-fixture", display_name: "Icon Fixture", type: "I" },
      adminToken,
    )
  ).json();
  await new TeamsApi(admin).addTeamMember({
    teamId,
    addTeamMemberRequest: { teamId, userId: member.id },
  });
  function connection(token?: string) {
    return new Configuration({
      basePath: base + prefix,
      accessToken: token,
      fetchApi(input, init) {
        const url = new URL(String(input));
        assert.equal(url.origin, new URL(base).origin);
        assert.ok(url.pathname.startsWith(prefix + "/api/v4/"));
        assert.equal(init?.method, "GET");
        assert.equal(init?.body, undefined);
        assert.ok(
          new Headers(init?.headers).get("authorization") ===
            (token ? `Bearer ${token}` : null),
        );
        wire.push(url);
        // The fixture server is mounted at /, behind this installation prefix.
        return fetch(
          base + url.pathname.slice(prefix.length) + url.search,
          init,
        );
      },
    });
  }
  const memberConfig = connection(member.token);
  const account = new TeamsApi(memberConfig);
  const iconPath = `/api/v4/teams/${teamId}/image`;
  const headers = { Authorization: `Bearer ${adminToken}` };
  function expectRequest(path: string, u?: number) {
    const url = wire.pop() ?? assert.fail("Missing signed team request");
    assert.equal(url.pathname, prefix + path);
    assert.equal(url.search, u === undefined ? "" : `?_=${u}`);
    assert.equal(wire.length, 0);
  }
  async function iconVersion() {
    const rows = projectJoinedTeams(
      await loadAccountDirectory(memberConfig, member.id),
    );
    const requested = wire.splice(0);
    assert.deepEqual(
      requested.map((url) => url.pathname).sort(),
      ["preferences", "teams", "teams/members"].map(
        (path) => `${prefix}/api/v4/users/me/${path}`,
      ),
    );
    assert.ok(requested.every((url) => url.search === ""));
    const team = rows.find((row) => row.id === teamId);
    assert.ok(team);
    return team.lastTeamIconUpdate;
  }
  async function upload(png: string) {
    const body = new FormData();
    body.set(
      "image",
      new Blob([Buffer.from(png, "base64")], { type: "image/png" }),
      "icon.png",
    );
    const response = await fetch(base + iconPath, {
      method: "POST",
      headers,
      body,
    });
    assert.equal(response.status, 200);
  }
  async function icon(u: number, etag: number, color: number[]) {
    const result = await account.getTeamIconRaw({ teamId, u });
    expectRequest(iconPath, u);
    assert.equal(result.raw.status, 200);
    assert.equal(result.raw.headers.get("content-type"), "image/png");
    assert.equal(result.raw.headers.get("etag"), String(etag));
    const blob = await result.value();
    assert.equal(blob.type, "image/png");
    const bytes = Buffer.from(await blob.arrayBuffer());
    assert.deepEqual(iconColor(bytes), color);
    return bytes;
  }
  async function verifiedIcon(u: number, color: number[]) {
    const blob = await readTeamImage(memberConfig, {
      id: teamId,
      lastTeamIconUpdate: u,
    });
    expectRequest(iconPath, u);
    assert.equal(blob?.type, "image/png");
    const bytes = Buffer.from(await blob.arrayBuffer());
    assert.deepEqual(iconColor(bytes), color);
    return bytes;
  }
  async function changed(u: number) {
    await assert.rejects(
      readTeamImage(memberConfig, { id: teamId, lastTeamIconUpdate: u }),
      /team icon version changed/,
    );
    expectRequest(iconPath, u);
  }
  async function denied(config: Configuration, status: number, u: number) {
    await assert.rejects(
      readTeamImage(config, { id: teamId, lastTeamIconUpdate: u }),
      (error) =>
        error instanceof ResponseError && error.response.status === status,
    );
    expectRequest(iconPath, u);
  }

  assert.equal(await iconVersion(), undefined);
  assert.equal(await readTeamImage(memberConfig, { id: teamId }), null);
  assert.equal(wire.length, 0);
  await denied(memberConfig, 404, 1);
  await upload(blue);
  const first = await iconVersion();
  assert.ok(first && Number.isSafeInteger(first) && first > 0);
  const original = await verifiedIcon(first, [24, 93, 179]);
  await denied(connection(outsiderToken), 403, first);
  await denied(connection(), 401, first);

  await upload(red);
  const next = await iconVersion();
  assert.ok(next && Number.isSafeInteger(next) && next > first);
  const replacement = await verifiedIcon(next, [188, 58, 78]);
  assert.notDeepEqual(original, replacement);
  // The version in the URL is a cache key and does not address old bytes.
  assert.deepEqual(await icon(first, next, [188, 58, 78]), replacement);
  await changed(first);

  const removed = await fetch(base + iconPath, { method: "DELETE", headers });
  assert.equal(removed.status, 200);
  assert.equal(await iconVersion(), undefined);
  // The server clears the revision and leaves the last file on disk.
  assert.deepEqual(await icon(next, 0, [188, 58, 78]), replacement);
  await changed(next);
  assert.equal(
    await readTeamImage(memberConfig, { id: teamId, lastTeamIconUpdate: 0 }),
    null,
  );
  assert.equal(wire.length, 0);
  console.log(
    `Mattermost ${version} verified account-scoped 128×128 PNG pixels, dedicated signed read accepts only the matching ETag, absent version does not request, replacement and removal discard stale ETags, and HTTP 401/403/404.`,
  );
}
