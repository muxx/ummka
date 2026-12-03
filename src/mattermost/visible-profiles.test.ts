import { expect, test, vi } from "vitest";
import { Configuration, ResponseError } from "../../vendor/mattermost/index.js";
import { createSchedulingCalendar } from "./scheduling-calendar.ts";
import { loadVisibleProfiles } from "./visible-profiles.ts";

const id = (n: number) => String(n).padStart(26, "a");
const row = (n: number) => ({
  id: id(n),
  username: "user-" + n,
  position: "Engineer",
  email: "hidden@example.test",
});
type Reply = (
  path: string,
  keys: string[],
  signal: AbortSignal | null | undefined,
) => Response | Promise<Response>;
function fixture(reply: Reply) {
  const visits: { path: string; keys: string[] }[] = [];
  const config = new Configuration({
    basePath: "https://example.test/Team/chat",
    fetchApi: async (url, init) => {
      const path = new URL(String(url)).pathname;
      const keys: string[] = JSON.parse(String(init?.body));
      expect(init?.method).toBe("POST");
      visits.push({ path, keys });
      return reply(path, keys, init?.signal);
    },
  });
  return { config, visits };
}

test("batches unique visible authors and resolves only still-missing names", async () => {
  const { config, visits } = fixture((path, keys) => {
    const numbers = keys.flatMap((k) => {
      if (k === "missing") return [];
      return [Number(k.replace(/^a+|^user-/u, ""))];
    });
    expect([
      "/Team/chat/api/v4/users/ids",
      "/Team/chat/api/v4/users/usernames",
    ]).toContain(path);
    return Response.json(numbers.reverse().map(row));
  });
  const ids = Array.from({ length: 101 }, (_, i) => id(i));
  const result = await loadVisibleProfiles(config, {
    ids: [...ids, id(1)],
    usernames: ["user-64", "user-123", "missing", "user-123"],
  });
  expect(visits).toEqual([
    { path: "/Team/chat/api/v4/users/ids", keys: ids.slice(0, 100) },
    { path: "/Team/chat/api/v4/users/ids", keys: [id(100)] },
    {
      path: "/Team/chat/api/v4/users/usernames",
      keys: ["user-123", "missing"],
    },
  ]);
  expect(new Set(result.map((p) => p.id))).toEqual(new Set([...ids, id(123)]));
  expect(result.some((p) => "email" in p)).toBe(false);
});

test("splits usernames too, makes no call for an empty query and rejects malformed keys before the first read", async () => {
  const { config, visits } = fixture(() => Response.json([]));
  expect(await loadVisibleProfiles(config, { ids: [], usernames: [] })).toEqual(
    [],
  );
  await expect(
    loadVisibleProfiles(config, { ids: [id(0)], usernames: [" "] }),
  ).rejects.toThrow(TypeError);
  await expect(
    loadVisibleProfiles(config, { ids: ["bad"], usernames: ["first"] }),
  ).rejects.toThrow(TypeError);
  expect(visits).toHaveLength(0);
  const names = Array.from({ length: 101 }, (_, i) => "user-" + i);
  expect(
    await loadVisibleProfiles(config, { ids: [], usernames: names }),
  ).toEqual([]);
  expect(visits.map((v) => v.keys.length)).toEqual([100, 1]);
});

test("rejects unrelated or repeated server identities and preserves a public response error", async () => {
  for (const [reply, query] of [
    [[row(1)], { ids: [id(2)], usernames: [] }],
    [[row(1), row(1)], { ids: [id(1)], usernames: [] }],
    [[row(1)], { ids: [], usernames: ["someone-else"] }],
    [
      [row(1), { ...row(1), username: "renamed" }],
      { ids: [], usernames: ["user-1", "renamed"] },
    ],
  ] as const) {
    const { config } = fixture(() => Response.json(reply));
    await expect(loadVisibleProfiles(config, query)).rejects.toThrow(
      "Unexpected identity",
    );
  }
  const { config } = fixture(() =>
    Response.json({ message: "private profile" }, { status: 403 }),
  );
  await expect(
    loadVisibleProfiles(config, { ids: [id(1)], usernames: [] }),
  ).rejects.toBeInstanceOf(ResponseError);
});

test("a forbidden username response identifies only its own wire batch", async () => {
  const ids = [id(0)];
  const usernames = Array.from(
    { length: 101 },
    (_, index) => `user-${index + 1}`,
  );
  const { config, visits } = fixture((path, keys) => {
    if (path.endsWith("/ids")) return Response.json([row(0)]);
    if (keys.length > 1) return Response.json([row(1)]);
    return Response.json({ message: "private profiles" }, { status: 403 });
  });
  await expect(
    loadVisibleProfiles(config, { ids, usernames }),
  ).rejects.toMatchObject({
    ids: [],
    usernames: [usernames[100]],
    response: { status: 403 },
  });
  expect(visits.map(({ keys }) => keys)).toEqual([
    ids,
    usernames.slice(0, 100),
    [usernames[100]],
  ]);
});

test.each([403, 503])(
  "a failed username chunk (%i) still confirms a later mention",
  async (status) => {
    const usernames = Array.from({ length: 101 }, (_, n) => row(n).username);
    const { config, visits } = fixture((_path, keys) =>
      keys.length === 100
        ? new Response(null, { status })
        : Response.json([row(100)]),
    );
    const matched = vi.fn();
    const refused = vi.fn();
    await expect(
      loadVisibleProfiles(
        config,
        { ids: [], usernames },
        undefined,
        undefined,
        () => ({ matched, refused }),
      ),
    ).rejects.toMatchObject({ response: { status } });
    expect(visits.map((v) => v.keys)).toEqual([
      usernames.slice(0, 100),
      usernames.slice(100),
    ]);
    expect(matched).toHaveBeenCalledExactlyOnceWith(
      new Map([[usernames[100], id(100)]]),
    );
    if (status === 403)
      expect(refused).toHaveBeenCalledExactlyOnceWith(usernames.slice(0, 100));
    else expect(refused).not.toHaveBeenCalled();
  },
);

test.each([
  [
    "unreadable JSON",
    () => new Response("<html>Unavailable</html>"),
    SyntaxError,
  ],
  [
    "unexpected JSON object",
    () => Response.json({ message: "Unavailable" }),
    TypeError,
  ],
  [
    "invalid profile",
    () => Response.json([{ ...row(1), id: "broken" }]),
    TypeError,
  ],
  ["incomplete response", () => new Response(null, { status: 206 }), TypeError],
] as const)(
  "%s in a username response leaves later batches eligible",
  async (_label, firstResponse, errorType) => {
    const usernames = Array.from({ length: 101 }, (_, n) => row(n).username);
    const { config, visits } = fixture((_path, keys) =>
      keys.length === 100 ? firstResponse() : Response.json([row(100)]),
    );
    const matched = vi.fn();
    const refused = vi.fn();
    await expect(
      loadVisibleProfiles(
        config,
        { ids: [], usernames },
        undefined,
        undefined,
        () => ({ matched, refused }),
      ),
    ).rejects.toBeInstanceOf(errorType);
    expect(visits.map((v) => v.keys)).toEqual([
      usernames.slice(0, 100),
      [usernames[100]],
    ]);
    expect(matched).toHaveBeenCalledExactlyOnceWith(
      new Map([[usernames[100], id(100)]]),
    );
    expect(refused).not.toHaveBeenCalled();
  },
);

test("a local profile commit failure leaves the next username batch independent", async () => {
  const usernames = Array.from({ length: 101 }, (_, n) => row(n).username);
  const { config, visits } = fixture((_path, keys) =>
    Response.json([row(keys.length === 100 ? 0 : 100)]),
  );
  const matched = vi.fn();
  const refused = vi.fn();
  let first = true;
  await expect(
    loadVisibleProfiles(
      config,
      { ids: [], usernames },
      undefined,
      async (_ids, fetch) => {
        const profiles = await fetch();
        if (first) {
          first = false;
          throw "history_storage_unavailable";
        }
        return profiles;
      },
      () => ({ matched, refused }),
    ),
  ).rejects.toBe("history_storage_unavailable");
  expect(visits.map((v) => v.keys.length)).toEqual([100, 1]);
  expect(matched).toHaveBeenCalledExactlyOnceWith(
    new Map([[usernames[100], id(100)]]),
  );
  expect(refused).not.toHaveBeenCalled();
});

test("a native body-stream network failure leaves later username chunks eligible", async () => {
  const usernames = Array.from({ length: 101 }, (_, n) => row(n).username);
  const failure = new TypeError("response stream", { cause: "network" });
  const { config } = fixture((_path, keys) =>
    keys.length === 100
      ? new Response(
          new ReadableStream({
            start(controller) {
              controller.error(failure);
            },
          }),
        )
      : Response.json([row(100)]),
  );
  const matched = vi.fn();
  await expect(
    loadVisibleProfiles(
      config,
      { ids: [], usernames },
      undefined,
      undefined,
      () => ({ matched, refused: vi.fn() }),
    ),
  ).rejects.toBe(failure);
  expect(matched).toHaveBeenCalledExactlyOnceWith(
    new Map([[usernames[100], id(100)]]),
  );
});

test("a later full profile owns a rename while a partial response leaves the earlier full row", async () => {
  for (const [time, expected] of [
    [10, "new-name"],
    [8, "new-name"],
    [undefined, "user-0"],
  ] as const) {
    const { config } = fixture((path) =>
      Response.json([
        path.endsWith("/ids")
          ? { ...row(0), update_at: 9 }
          : { ...row(0), username: "new-name", update_at: time },
      ]),
    );
    const result = await loadVisibleProfiles(config, {
      ids: [id(0)],
      usernames: ["new-name"],
    });
    expect(result.map((p) => p.username)).toEqual([expected]);
  }
});

test("cancels during a response without requesting the next batch or returning partial data", async () => {
  const controller = new AbortController();
  const reason = new Error("switched channel");
  const onAbort = vi.fn();
  const { config, visits } = fixture((_path, _keys, signal) => {
    signal?.addEventListener("abort", onAbort);
    controller.abort(reason);
    return Response.json([row(0)]);
  });
  const query = { ids: [id(0)], usernames: ["second"] };
  await expect(
    loadVisibleProfiles(config, query, controller.signal),
  ).rejects.toBe(reason);
  await expect(
    loadVisibleProfiles(config, query, controller.signal),
  ).rejects.toBe(reason);
  expect(onAbort).toHaveBeenCalledOnce();
  expect(visits).toHaveLength(1);
});

test("reads a DM participant's optional zone in the existing batch and transfers the selected instant to the calendar", async () => {
  const zones = [
    {
      useAutomaticTimezone: "true",
      automaticTimezone: "",
      manualTimezone: "Europe/London",
    },
    {
      useAutomaticTimezone: "true",
      automaticTimezone: "Asia/Tokyo",
      manualTimezone: "Europe/London",
    },
    {
      useAutomaticTimezone: "false",
      automaticTimezone: "Asia/Tokyo",
      manualTimezone: "UTC",
    },
    { useAutomaticTimezone: "false", manualTimezone: "America/New_York" },
    { useAutomaticTimezone: "false", manualTimezone: "Mars/Olympus" },
    { useAutomaticTimezone: "false", manualTimezone: "+02:00" },
    { useAutomaticTimezone: "false", manualTimezone: 45 },
    undefined,
  ];
  const { config, visits } = fixture(() =>
    Response.json(zones.map((timezone, n) => ({ ...row(n), timezone }))),
  );
  const ids = zones.map((_, n) => id(n));
  const people = await loadVisibleProfiles(config, { ids, usernames: [] });
  expect(visits).toEqual([{ path: "/Team/chat/api/v4/users/ids", keys: ids }]);
  expect(people.map((person) => person.timeZone)).toEqual([
    undefined,
    "Asia/Tokyo",
    "UTC",
    "America/New_York",
    undefined,
    undefined,
    undefined,
    undefined,
  ]);
  expect(people[0]).not.toHaveProperty("timeZone");

  const calendar = createSchedulingCalendar("UTC");
  const selected = Date.parse("2026-07-13T17:00:00Z");
  expect(calendar.recipientTime(selected, people[0].timeZone)).toBeNull();
  expect(calendar.recipientTime(selected, people[1].timeZone)).toEqual({
    value: { year: 2026, month: 7, day: 14, hour: 2, minute: 0 },
    otherDate: true,
  });
  expect(calendar.recipientTime(selected, people[2].timeZone)?.value.hour).toBe(
    17,
  );
  const transition = ["2026-03-08T06:45Z", "2026-03-08T07:00Z"];
  const wall = transition.map(
    (at) => calendar.recipientTime(Date.parse(at), people[3].timeZone)?.value,
  );
  expect(wall).toEqual([
    { year: 2026, month: 3, day: 8, hour: 1, minute: 45 },
    { year: 2026, month: 3, day: 8, hour: 3, minute: 0 },
  ]);
});

test("rejects partial HTTP content for an exact ID batch before publishing any missing IDs", async () => {
  const { config, visits } = fixture(() => Response.json([], { status: 206 }));
  await expect(
    loadVisibleProfiles(config, { ids: [id(0)], usernames: [] }),
  ).rejects.toThrow(TypeError);
  expect(visits).toHaveLength(1);
});

test("starts each signed username observation after storage and reports its own outcome", async () => {
  const names = Array.from({ length: 101 }, (_, n) => row(n).username);
  const events: string[] = [];
  const { config } = fixture((_path, keys) => {
    events.push("request");
    return keys.length === 1
      ? new Response(null, { status: 403 })
      : Response.json([row(0)]);
  });
  let sequence = 0;
  await expect(
    loadVisibleProfiles(
      config,
      { ids: [], usernames: names },
      undefined,
      async (_ids, fetch) => {
        events.push("storage");
        return fetch();
      },
      () => {
        const order = ++sequence;
        events.push("start " + order);
        return {
          matched(aliases) {
            expect(aliases.get(names[0])).toBe(id(0));
            events.push("match " + order);
          },
          refused(aliases) {
            expect(aliases).toEqual(names.slice(100));
            events.push("refuse " + order);
          },
        };
      },
    ),
  ).rejects.toBeInstanceOf(ResponseError);
  expect(events).toEqual([
    "storage",
    "start 1",
    "request",
    "match 1",
    "storage",
    "start 2",
    "request",
    "refuse 2",
  ]);
});
