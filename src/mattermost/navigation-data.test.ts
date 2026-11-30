import { expect, test } from "vitest";
import { Configuration, ResponseError } from "../../vendor/mattermost/index.js";
import {
  atDirectoryStep,
  directoryProblem,
} from "./account-directory-error.ts";
import { projectJoinedTeams } from "./joined-teams.ts";
import { loadAccountDirectory } from "./navigation-data.ts";

const user = "u".repeat(26);
const teamId = (letter: string) => letter.repeat(26);
const team = (id: string, deleted = 0) => ({
  id,
  name: id,
  display_name: "Room",
  delete_at: deleted,
});
const member = (id: string, deleted = 0) => ({
  team_id: id,
  user_id: user,
  roles: "team_user",
  delete_at: deleted,
});
const pref = { user_id: user, category: "teams_order", name: "", value: "" };

function configuration(fetchApi: typeof fetch) {
  return new Configuration({ basePath: "https://fixture.test/sub", fetchApi });
}

function directory(
  teams: unknown[],
  members: unknown[],
  preferences: unknown[] | null,
) {
  const routes = new Map([
    ["/sub/api/v4/users/me/teams", teams],
    ["/sub/api/v4/users/me/teams/members", members],
    ["/sub/api/v4/users/me/preferences", preferences],
  ]);
  return configuration(async (input) => {
    const route = new URL(String(input)).pathname;
    if (!routes.has(route)) throw Error("Unexpected directory route");
    return Response.json(routes.get(route));
  });
}

test("joins active teams by ID in server order, independently from membership or preferences order", async () => {
  const [a, b, c, d, e] = ["a", "b", "c", "d", "e"].map(teamId);
  const config = directory(
    [team(b), team(c, 10), team(a), team(d), team(e)],
    [member(teamId("f")), member(c), member(a), member(e, 3), member(b)],
    [
      pref,
      { ...pref, category: "direct_channel_show", name: user, value: "false" },
    ],
  );
  const result = await loadAccountDirectory(config, user);
  expect(
    result.teams.map(({ team, membership }) => [team.id, membership.teamId]),
  ).toEqual([
    [b, b],
    [a, a],
  ]);
  expect(result.preferences.map(({ name, value }) => [name, value])).toEqual([
    ["", ""],
    [user, "false"],
  ]);
  await expect(
    loadAccountDirectory(directory([], [], []), user),
  ).resolves.toEqual({
    teams: [],
    preferences: [],
    formattingBarHidden: { post: false, comment: false, edit: false },
    emojiTone: "default",
    recentSchedule: null,
  });
});

test("projects only positive icon versions from the signed team list", async () => {
  const [a, b, c] = ["a", "b", "c"].map(teamId);
  const stamp = 1700000000123;
  const result = await loadAccountDirectory(
    directory(
      [
        { ...team(a), last_team_icon_update: stamp },
        { ...team(b), last_team_icon_update: 0 },
        team(c),
      ],
      [member(c), member(b), member(a)],
      [],
    ),
    user,
  );
  const rows = projectJoinedTeams(result);
  expect(rows.map((row) => row.id)).toEqual([a, b, c]);
  expect(rows[0]?.lastTeamIconUpdate).toBe(stamp);
  expect(rows[1]).not.toHaveProperty("lastTeamIconUpdate");
  expect(rows[2]).not.toHaveProperty("lastTeamIconUpdate");
});

test.each([-1, 1.5, Number.MAX_SAFE_INTEGER + 1, "123"])(
  "rejects a malformed team icon version %j before publishing the directory",
  async (version) => {
    const id = teamId("a");
    const config = directory(
      [{ ...team(id), last_team_icon_update: version }],
      [member(id)],
      [],
    );
    const problem = await loadAccountDirectory(config, user).then(
      () => null,
      directoryProblem,
    );
    expect(problem).toEqual({ issue: "data", code: "teams.row" });
  },
);

test("keeps joined teams when Mattermost returns null for an empty preference store", async () => {
  const id = teamId("a");
  const result = await loadAccountDirectory(
    directory([team(id)], [member(id)], null),
    user,
  );
  expect(result.teams.map(({ team }) => team.id)).toEqual([id]);
  expect(result.preferences).toEqual([]);
  expect(result.emojiTone).toBe("default");
  expect(result.formattingBarHidden).toEqual({
    post: false,
    comment: false,
    edit: false,
  });
});

test("projects the formatting bar from the same signed directory preferences", async () => {
  const setting = (name: string, value: string) => ({
    user_id: user,
    category: "advanced_text_editor",
    name,
    value,
  });
  const routes: string[] = [];
  const rows = [
    setting("post", "false"),
    setting("comment", "true"),
    setting("edit", "0"),
    setting("unknown", "true"),
    { ...pref, category: "irrelevant", name: "post", value: "true" },
  ];
  const config = configuration(async (input, init) => {
    const path = new URL(String(input)).pathname;
    routes.push(path);
    expect(init?.method).toBe("GET");
    return Response.json(path.endsWith("/preferences") ? rows : []);
  });
  await expect(loadAccountDirectory(config, user)).resolves.toMatchObject({
    formattingBarHidden: { post: false, comment: true, edit: true },
  });
  expect(routes.sort()).toEqual([
    "/sub/api/v4/users/me/preferences",
    "/sub/api/v4/users/me/teams",
    "/sub/api/v4/users/me/teams/members",
  ]);
  for (const value of ["", "False", "legacy"]) {
    await expect(
      loadAccountDirectory(directory([], [], [setting("post", value)]), user),
    ).resolves.toMatchObject({
      formattingBarHidden: { post: true, comment: false, edit: false },
    });
  }
  await expect(
    loadAccountDirectory(
      directory([], [], [{ ...rows[0], user_id: teamId("x") }]),
      user,
    ),
  ).rejects.toMatchObject({ field: "preferences.owner" });
});

test("projects the exact tone with the same signed directory read and preserves unknown rows", async () => {
  const adjacent = {
    ...pref,
    category: "advanced_text_editor",
    name: "edit",
    value: "true",
  };
  const row = {
    ...pref,
    category: "emoji",
    name: "emoji_skintone",
    value: "future-tone",
  };
  const routes: string[] = [];
  const config = configuration(async (input, init) => {
    const path = new URL(String(input)).pathname;
    routes.push(path);
    expect(init?.method).toBe("GET");
    return Response.json(path.endsWith("/preferences") ? [row, adjacent] : []);
  });
  const snapshot = await loadAccountDirectory(config, user);
  expect(snapshot.emojiTone).toBeNull();
  expect(snapshot.formattingBarHidden.edit).toBe(true);
  expect(snapshot.preferences).toContainEqual({
    userId: user,
    category: row.category,
    name: row.name,
    value: row.value,
  });
  expect(routes.sort()).toEqual([
    "/sub/api/v4/users/me/preferences",
    "/sub/api/v4/users/me/teams",
    "/sub/api/v4/users/me/teams/members",
  ]);
  await expect(
    loadAccountDirectory(
      directory([], [], [{ ...row, name: "other", value: "1F3FC" }]),
      user,
    ),
  ).resolves.toMatchObject({ emojiTone: "default" });
  await expect(
    loadAccountDirectory(directory([], [], [{ ...row, value: "1F3FC" }]), user),
  ).resolves.toMatchObject({ emojiTone: "1F3FC" });
  await expect(
    loadAccountDirectory(
      directory([], [], [{ ...row, user_id: teamId("b") }]),
      user,
    ),
  ).rejects.toMatchObject({ field: "preferences.owner" });
  await expect(
    loadAccountDirectory(
      configuration(async (input) =>
        String(input).endsWith("/preferences")
          ? new Response(null, { status: 503 })
          : Response.json([]),
      ),
      user,
    ),
  ).rejects.toMatchObject({ response: { status: 503 } });
  await expect(
    loadAccountDirectory(
      configuration(async (input) =>
        String(input).endsWith("/preferences")
          ? new Response(null, { status: 204 })
          : Response.json([]),
      ),
      user,
    ),
  ).rejects.toThrow(SyntaxError);
});

test("rejects duplicate identities, another account and malformed navigation data", async () => {
  const id = teamId("a");
  const cases = [
    directory([team(id), team(id)], [member(id)], []),
    directory([team(id)], [member(id), member(id)], []),
    directory([team(id)], [{ ...member(id), user_id: teamId("b") }], []),
    directory([team(id)], [member(id, -1)], []),
    directory([team("invalid")], [], []),
    directory([], [], [{ ...pref, user_id: teamId("b") }]),
    directory([], [], [{ ...pref, value: false }]),
  ];
  for (const config of cases)
    await expect(loadAccountDirectory(config, user)).rejects.toBeInstanceOf(
      TypeError,
    );
});

test("rejects a malformed group constraint in a server team", async () => {
  const id = teamId("a");
  const config = directory(
    [{ ...team(id), group_constrained: "false" }],
    [member(id)],
    [],
  );
  await expect(loadAccountDirectory(config, user)).rejects.toThrow(
    "Invalid Mattermost team",
  );
});

test("stops sibling requests on error, preserving the original HTTP failure", async () => {
  const stopped: string[] = [];
  const config = configuration(async (input, init) => {
    const route = new URL(String(input)).pathname;
    if (route.endsWith("/preferences"))
      return new Response(null, { status: 503 });
    const signal = init?.signal;
    if (!signal) throw Error("Missing directory cancellation");
    return new Promise((_resolve, reject) =>
      signal.addEventListener(
        "abort",
        () => {
          stopped.push(route);
          reject(signal.reason);
        },
        { once: true },
      ),
    );
  });
  const failure = await loadAccountDirectory(config, user).catch(
    (error: unknown) => error,
  );
  expect(failure).toBeInstanceOf(ResponseError);
  expect((failure as ResponseError).response.status).toBe(503);
  expect(stopped.sort()).toEqual([
    "/sub/api/v4/users/me/teams",
    "/sub/api/v4/users/me/teams/members",
  ]);
});

test("propagates cancellation before network and while three reads are pending", async () => {
  const controller = new AbortController();
  const reason = new Error("left account");
  let started = 0;
  let allStarted!: () => void;
  const ready = new Promise<void>((resolve) => {
    allStarted = resolve;
  });
  const config = configuration(async (_input, init) => {
    const signal = init?.signal;
    if (!signal) throw Error("Missing directory cancellation");
    if (++started === 3) allStarted();
    return new Promise((_resolve, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason), {
        once: true,
      }),
    );
  });
  const read = loadAccountDirectory(config, user, controller.signal);
  await ready;
  controller.abort(reason);
  await expect(read).rejects.toBe(reason);
  await expect(
    loadAccountDirectory(config, user, controller.signal),
  ).rejects.toBe(reason);
  await expect(loadAccountDirectory(config, "invalid")).rejects.toBeInstanceOf(
    TypeError,
  );
  expect(started).toBe(3);
});

test.each([
  ["teams", "teams", 403],
  ["teams/members", "memberships", 502],
  ["preferences", "preferences", 503],
] as const)(
  "identifies the %s request using only its step and HTTP status",
  async (path, step, status) => {
    const config = configuration(async (input) =>
      new URL(String(input)).pathname.endsWith(`/me/${path}`)
        ? new Response("private diagnostic", { status })
        : Response.json([]),
    );
    const caught = await loadAccountDirectory(
      config,
      user,
      undefined,
      atDirectoryStep,
    ).then(() => null, directoryProblem);
    expect(caught).toEqual({ issue: "server", code: `${step}.http-${status}` });
  },
);

test.each([
  ["{private", "preferences.json"],
  ['{"private":true}', "preferences.format"],
  [JSON.stringify([{ ...pref, user_id: teamId("x") }]), "preferences.owner"],
])(
  "diagnoses invalid account data without rendering the response",
  async (body, code) => {
    const config = configuration(async (input) =>
      new URL(String(input)).pathname.endsWith("/preferences")
        ? new Response(body)
        : Response.json([]),
    );
    const caught = await loadAccountDirectory(
      config,
      user,
      undefined,
      atDirectoryStep,
    ).then(() => null, directoryProblem);
    expect(caught).toEqual({ issue: "data", code });
  },
);

test.each([
  ["teams.row", directory([null], [], [])],
  ["memberships.row", directory([], [null], [])],
  ["preferences.fields", directory([], [], [null])],
] as const)("identifies an empty row as %s", async (code, config) => {
  const caught = await loadAccountDirectory(
    config,
    user,
    undefined,
    atDirectoryStep,
  ).then(() => null, directoryProblem);
  expect(caught).toEqual({ issue: "data", code });
});

test("releases every HTTP error body from parallel account reads", async () => {
  const released: string[] = [];
  const config = configuration(async (input) => {
    const route = new URL(String(input)).pathname;
    return new Response(
      new ReadableStream({
        cancel() {
          released.push(route);
        },
      }),
      { status: 403 },
    );
  });
  await expect(
    loadAccountDirectory(config, user, undefined, atDirectoryStep),
  ).rejects.toThrow();
  await expect
    .poll(() => released.sort())
    .toEqual([
      "/sub/api/v4/users/me/preferences",
      "/sub/api/v4/users/me/teams",
      "/sub/api/v4/users/me/teams/members",
    ]);
});
