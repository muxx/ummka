import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  type AutocompleteUsersRequest,
  Configuration,
  PostsApi,
  ResponseError,
  type User,
  UsersApi,
} from "../../../vendor/mattermost/index.js";

export async function checkChannelAutocomplete(
  basePath: string,
  token: string,
  version: string,
  create: (route: string, body: object, token?: string) => Promise<Response>,
) {
  const prefix = "acscope";
  const password = `${randomBytes(18).toString("hex")}aA7!`;
  async function person(name: string) {
    const username =
      name === "viewer" ? "autocomplete-viewer" : `${prefix}-${name}`;
    const profile: { id: string; username: string } = await (
      await create(
        "users",
        { username, email: `${username}@example.test`, password },
        token,
      )
    ).json();
    assert.equal(profile.username, username);
    return profile;
  }
  const viewer = await person("viewer");
  const alpha = await person("a");
  const outside = await person("m");
  const zulu = await person("z");
  const remote = await person("remote");
  const unrelated = await person("unrelated");

  async function login(username: string) {
    const reply = await create("users/login", { login_id: username, password });
    return (
      reply.headers.get("token") ?? assert.fail("Unsigned fixture account")
    );
  }
  const signed = await login(viewer.username);
  const nonMember = await login(outside.username);
  async function team(name: string, users: readonly { id: string }[]) {
    const { id }: { id: string } = await (
      await create("teams", { name, display_name: name, type: "I" }, token)
    ).json();
    for (const user of users)
      await create(
        `teams/${id}/members`,
        { team_id: id, user_id: user.id },
        token,
      );
    return id;
  }
  const currentTeam = await team("autocomplete-team", [
    viewer,
    alpha,
    outside,
    zulu,
  ]);
  await team("autocomplete-other-team", [remote, unrelated]);
  async function channel(
    name: string,
    type: "O" | "P",
    users: readonly { id: string }[],
  ) {
    const { id }: { id: string } = await (
      await create(
        "channels",
        { name, display_name: name, team_id: currentTeam, type },
        token,
      )
    ).json();
    for (const user of users)
      await create(`channels/${id}/members`, { user_id: user.id }, token);
    return id;
  }
  const open = await channel("autocomplete-open", "O", [viewer, alpha, zulu]);
  const closed = await channel("autocomplete-private", "P", [viewer, alpha]);
  const { id: direct }: { id: string } = await (
    await create("channels/direct", [viewer.id, remote.id], signed)
  ).json();
  const { id: group }: { id: string } = await (
    await create("channels/group", [viewer.id, alpha.id, remote.id], signed)
  ).json();

  type RequestQuery = [url: URL, headers: Headers, method?: string];
  const wire: RequestQuery[] = [];
  const users = new UsersApi(
    new Configuration({
      basePath,
      accessToken: signed,
      fetchApi(input, init) {
        wire.push([
          new URL(String(input)),
          new Headers(init?.headers),
          init?.method,
        ]);
        return fetch(input, init);
      },
    }),
  );
  const query = (
    inChannel: string,
    name = prefix,
    limit = 25,
  ): AutocompleteUsersRequest => ({
    inChannel,
    inTeam: currentTeam,
    name,
    limit,
  });
  const ids = (rows: User[] | undefined) => rows?.map((row) => row.id);
  const expectedIds = (rows: readonly { id: string }[]) =>
    rows.map((row) => row.id);
  async function autocomplete(
    target: AutocompleteUsersRequest,
    inside: readonly { id: string }[],
    other: readonly { id: string }[] | undefined,
  ) {
    const request = await users.autocompleteUsersRaw(target);
    assert.equal(request.raw.status, 200);
    const [url, headers, method] =
      wire.pop() ?? assert.fail("Autocomplete did not issue a request");
    assert.equal(url.pathname, "/api/v4/users/autocomplete");
    assert.equal(method, "GET");
    assert.ok(
      headers.get("authorization") === `Bearer ${signed}`,
      "Autocomplete did not use the signed fixture session",
    );
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      in_team: target.inTeam,
      ...(target.inChannel && { in_channel: target.inChannel }),
      name: target.name,
      limit: String(target.limit),
    });
    const raw = await request.raw.clone().json();
    assert.ok(Array.isArray(raw.users));
    if (!other) assert.ok(!Object.hasOwn(raw, "out_of_channel"));
    const body = await request.value();
    assert.deepEqual(ids(body.users), expectedIds(inside));
    assert.deepEqual(ids(body.outOfChannel), other && expectedIds(other));
    assert.ok(
      ![...body.users, ...(body.outOfChannel ?? [])].some(
        (row) => row.id === unrelated.id,
      ),
    );
  }

  await autocomplete(
    { inTeam: currentTeam, name: prefix, limit: 25 },
    [alpha, outside, zulu],
    undefined,
  );
  await autocomplete(query(open), [alpha, zulu], [outside]);
  await autocomplete(query(closed), [alpha], [outside, zulu]);
  await autocomplete(query(direct), [remote], [alpha, outside, zulu]);
  await autocomplete(query(group), [alpha, remote], [outside, zulu]);
  await autocomplete(query(open, prefix, 1), [alpha], [outside]);
  await autocomplete(
    query(open, "missing-user-in-both-sections"),
    [],
    undefined,
  );
  const unfiltered = await users.autocompleteUsers(query(open, ""));
  const emptyName = wire.pop()?.[0].searchParams;
  assert.equal(emptyName?.get("name"), "");
  assert.equal(emptyName?.get("in_team"), currentTeam);
  assert.equal(emptyName?.get("in_channel"), open);
  assert.ok(unfiltered.users.some((row) => row.id === viewer.id));
  assert.ok(unfiltered.outOfChannel?.some((row) => row.id === outside.id));
  const status = (code: number) => (error: unknown) =>
    error instanceof ResponseError && error.response.status === code;
  const outsider = new UsersApi(
    new Configuration({ basePath, accessToken: nonMember }),
  );
  await assert.rejects(outsider.autocompleteUsers(query(open)), status(403));
  await assert.rejects(outsider.autocompleteUsers(query(closed)), status(403));
  const anonymous = new UsersApi(new Configuration({ basePath }));
  await assert.rejects(anonymous.autocompleteUsers(query(open)), status(401));

  const posts = new PostsApi(
    new Configuration({ basePath, accessToken: signed }),
  );
  const marker = "ummkaconversationsearch";
  const expected = new Map<string, string>();
  for (const id of [direct, group]) {
    const post = await posts.createPost({
      createPostRequest: { channelId: id, message: marker },
    });
    assert.ok(post.id);
    expected.set(id, post.id);
  }
  for (const [id, postId] of expected) {
    const result = await posts.searchPosts({
      teamId: currentTeam,
      searchPostsRequest: { terms: `in:${id} ${marker}`, isOrSearch: false },
    });
    assert.deepEqual(result.order, [postId]);
  }
  console.log(
    `Mattermost ${version} verified signed scoped user autocomplete for open/private/D/G, ordered in/out buckets, absent and empty fields, per-bucket limit and denied access, plus searches scoped to the exact direct and group conversation IDs.`,
  );
}
