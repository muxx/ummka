import { invoke } from "@tauri-apps/api/core";
import { expect, test, vi } from "vitest";
import { Configuration } from "../../vendor/mattermost/index.js";
import { indexChannelProfiles } from "./channel-profiles.ts";
import { prepareKnownConversationSearch } from "./known-conversation-search.ts";
import { storedConversationVisibility } from "./stored-conversation-visibility.ts";
import { projectTeamSidebar } from "./team-sidebar.ts";
import { workspacePreferences } from "./workspace-preferences.ts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const user = "a".repeat(26);
const peer = "b".repeat(26);
const direct = "d".repeat(26);
const group = "g".repeat(26);
const team = "t".repeat(26);
const signal = new AbortController().signal;

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function fixture(initiallyShown = true, kind: "D" | "G" = "G") {
  const target = kind === "D" ? direct : group;
  const disk = {
    shown: initiallyShown,
    openedAt: undefined as number | undefined,
    version: 0,
    uncertain: null as string | null,
    writable: true,
  };
  let mark = 0;
  let active: number | undefined;
  let remote = initiallyShown;
  let loseNextAnswer = false;
  const requests: { shown: boolean; openedAt?: number; ack: () => void }[] = [];
  const reads: boolean[] = [];
  let hold: ReturnType<typeof deferred> | undefined;
  let grant: ReturnType<typeof deferred> | undefined;
  vi.mocked(invoke).mockImplementation(async (name, args) => {
    const { desired, expected, observation, reservation } = args as {
      desired?: boolean;
      expected?: string;
      observation?: {
        shown: boolean;
        openedAt?: number;
        standaloneRead?: boolean;
      };
      reservation?: number;
    };
    if (name === "begin_conversation_visibility_write") {
      if (active !== undefined) return { kind: "busy" };
      const needsVerification = disk.uncertain !== null;
      if (desired && disk.shown && !needsVerification)
        return { kind: "alreadyShown" };
      active = ++mark;
      disk.uncertain = String(active);
      const start = {
        kind: "reserved",
        reservation: active,
        version: String(disk.version),
        needsVerification,
      };
      await grant?.promise;
      return start;
    }
    if (name === "end_conversation_visibility_write") {
      expect(reservation).toBe(active);
      active = undefined;
      return;
    }
    if (name === "read_conversation_visibility_version")
      return { version: String(disk.version) };
    if (name !== "store_conversation_visibility" || !observation)
      throw Error("Unexpected workspace command");
    if (!disk.writable) throw "history_storage_unavailable";
    if (String(disk.version) !== expected)
      return (
        observation.standaloneRead === true && observation.shown === disk.shown
      );
    disk.shown = observation.shown;
    if (observation.openedAt !== undefined)
      disk.openedAt = observation.openedAt;
    disk.version++;
    if (reservation !== undefined) {
      expect(reservation).toBe(active);
      expect(String(reservation)).toBe(disk.uncertain);
      disk.uncertain = null;
    }
    return true;
  });
  const config = new Configuration({
    basePath: "https://fixture.invalid/api/v4",
    fetchApi: async (_url, init) => {
      if (init?.method === "PUT") {
        const [visibility, time] = JSON.parse(String(init.body));
        const ack = deferred();
        requests.push({
          shown: visibility.value === "true",
          openedAt: time ? Number(time.value) : undefined,
          ack: ack.release,
        });
        await ack.promise;
        if (loseNextAnswer) {
          loseNextAnswer = false;
          throw TypeError("The signed PUT response was lost");
        }
        return Response.json({ status: "OK" });
      }
      const observed = remote;
      reads.push(observed);
      const reading = hold;
      hold = undefined;
      await reading?.promise;
      return Response.json({
        user_id: user,
        category: kind === "D" ? "direct_channel_show" : "group_channel_show",
        name: kind === "D" ? peer : group,
        value: String(observed),
      });
    },
  });
  const sidebar = {
    selectedChannel: null,
    data: projectTeamSidebar({
      teamId: team,
      channels: [
        { id: direct, name: `${user}__${peer}`, type: "D" },
        { id: group, name: "known", type: "G" },
      ].map((channel) => ({
        channel: { ...channel, displayName: "Known", deleteAt: 0 },
        membership: { channelId: channel.id, userId: user },
      })),
      categories: [],
    }),
  };
  const create = () =>
    storedConversationVisibility(config, user, 10, async () => sidebar);
  return {
    disk,
    requests,
    reads,
    create,
    target,
    recent(otherViewedAt: number) {
      const preferences = workspacePreferences(user, [], {}, {});
      preferences.viewTimes = {
        [target]: disk.openedAt ?? 0,
        [target === direct ? group : direct]: otherViewedAt,
      };
      const search = prepareKnownConversationSearch(
        sidebar,
        {
          userId: user,
          profiles: indexChannelProfiles([]),
          preferences,
          locale: "en",
        },
        [],
      );
      return search("").map(({ id }) => id);
    },
    apply(index: number) {
      remote = requests[index].shown;
    },
    closeElsewhere() {
      remote = false;
    },
    ack(index: number) {
      requests[index].ack();
    },
    loseNextAnswer() {
      loseNextAnswer = true;
    },
    holdGrant() {
      grant = deferred();
      return grant;
    },
    holdRead() {
      hold = deferred();
      return hold;
    },
  };
}

test.each([
  ["open", "closed"],
  ["closed", "open"],
] as const)(
  "a held %s rejects competing %s before HTTP and the person can retry",
  async (first, other) => {
    const f = fixture(first === "closed");
    const writing = f.create().change(team, group, first, signal);
    await vi.waitFor(() => expect(f.requests).toHaveLength(1));
    await expect(
      f.create().change(team, group, other, signal),
    ).rejects.toMatchObject({ kind: "busy", rechecked: false });
    expect(f.requests).toHaveLength(1);
    expect(f.reads).toHaveLength(0);
    f.apply(0);
    f.ack(0);
    await expect(writing).resolves.toBe("confirmed");
    const explicit = f.create().change(team, group, other, signal);
    await vi.waitFor(() => expect(f.requests).toHaveLength(2));
    f.apply(1);
    f.ack(1);
    await expect(explicit).resolves.toBe("confirmed");
    expect(f.disk.uncertain).toBeNull();
  },
);

test("cancelled after acquiring a reservation but before sending releases the key", async () => {
  const f = fixture();
  const grant = f.holdGrant();
  const cancellation = new AbortController();
  const cancelled = f
    .create()
    .change(team, group, "closed", cancellation.signal)
    .catch((error: unknown) => error);
  await vi.waitFor(() => expect(f.disk.uncertain).not.toBeNull());
  cancellation.abort("cancelled");
  grant.release();
  expect(await cancelled).toBe("cancelled");
  expect(f.requests).toHaveLength(0);
  const explicit = f.create().change(team, group, "closed", signal);
  await vi.waitFor(() => expect(f.requests).toHaveLength(1));
  f.apply(0);
  f.ack(0);
  await expect(explicit).resolves.toBe("confirmed");
});

test("a late exact GET cannot overwrite a newer confirmed change or restart a PUT", async () => {
  const f = fixture();
  const probe = f.holdRead();
  const reading = f
    .create()
    .read(team, group, signal)
    .catch((error: unknown) => error);
  await vi.waitFor(() => expect(f.reads).toEqual([true]));
  const closing = f.create().change(team, group, "closed", signal);
  await vi.waitFor(() => expect(f.requests).toHaveLength(1));
  f.apply(0);
  f.ack(0);
  await expect(closing).resolves.toBe("confirmed");
  probe.release();
  expect(await reading).toMatchObject({ kind: "unverified", rechecked: true });
  expect(f.disk.shown).toBe(false);
  expect(f.requests).toHaveLength(1);
});

test.each([
  ["D", true, "open"],
  ["G", false, "closed"],
] as const)(
  "a second window confirms the same exact %s value without another write",
  async (kind, shown, expected) => {
    const f = fixture(shown, kind);
    const held = f.holdRead();
    const first = f.create().read(team, f.target, signal);
    const result = first.catch((error: unknown) => error);
    await vi.waitFor(() => expect(f.reads).toEqual([shown]));
    try {
      await expect(f.create().read(team, f.target, signal)).resolves.toBe(
        expected,
      );
    } finally {
      held.release();
    }
    expect(await result).toBe(expected);
    expect(f.disk.version).toBe(1);
    expect(f.reads).toEqual([shown, shown]);
    expect(f.requests).toHaveLength(0);
  },
);

test("a lost local apply leaves a marked previous value, then a new reopen verifies once", async () => {
  const f = fixture();
  const closing = f
    .create()
    .change(team, group, "closed", signal)
    .catch((error: unknown) => error);
  await vi.waitFor(() => expect(f.requests).toHaveLength(1));
  const pending = f.disk.uncertain;
  await expect(f.create().read(team, group, signal)).resolves.toBe("open");
  expect(f.disk.uncertain).toBe(pending);
  f.apply(0);
  f.disk.writable = false;
  f.ack(0);
  expect(await closing).toMatchObject({
    kind: "notStored",
    observed: "closed",
    rechecked: false,
  });
  expect(f.disk.shown).toBe(true);
  expect(f.disk.uncertain).not.toBeNull();
  f.disk.writable = true;
  const restarted = f.create();
  const reopening = restarted.change(team, group, "open", signal);
  await vi.waitFor(() => expect(f.requests).toHaveLength(2));
  f.apply(1);
  f.ack(1);
  await expect(reopening).resolves.toBe("confirmed");
  expect(f.reads).toEqual([true, true]);
  await expect(restarted.change(team, group, "open", signal)).resolves.toBe(
    "alreadyShown",
  );
  expect(f.requests).toHaveLength(2);
});

test("an exact reopen reconciliation preserves its acknowledged open time after another publication", async () => {
  const f = fixture(false);
  const reopening = f.create().change(team, group, "open", signal);
  await vi.waitFor(() => expect(f.requests).toHaveLength(1));
  const openedAt = f.requests[0].openedAt;
  expect(openedAt).toBeGreaterThan(0);
  await expect(f.create().read(team, group, signal)).resolves.toBe("closed");
  expect(f.disk.openedAt).toBeUndefined();
  f.apply(0);
  f.ack(0);
  await expect(reopening).resolves.toBe("confirmed");
  expect(f.disk.openedAt).toBe(openedAt);
  expect(f.requests).toHaveLength(1);
  expect(f.reads).toEqual([false, true]);
});

test.each(["D", "G"] as const)(
  "an acknowledged %s open stays recent in Finder after another device closes it",
  async (kind) => {
    const f = fixture(false, kind);
    const other = f.target === direct ? group : direct;
    f.disk.openedAt = 10;
    const connection = f.create();
    const reopening = connection.change(team, f.target, "open", signal);
    await vi.waitFor(() => expect(f.requests).toHaveLength(1));
    const openedAt = f.requests[0].openedAt;
    if (openedAt === undefined) throw Error("The open must include its date");
    const otherViewedAt = openedAt - 1;
    await expect(connection.read(team, f.target, signal)).resolves.toBe(
      "closed",
    );
    expect(f.recent(otherViewedAt)).toEqual([other, f.target]);
    f.apply(0);
    f.closeElsewhere();
    f.ack(0);
    await expect(reopening).rejects.toMatchObject({
      kind: "changed",
      observed: "closed",
      rechecked: true,
    });
    expect(f.disk.shown).toBe(false);
    expect(f.disk.uncertain).toBeNull();
    expect(f.disk.openedAt).toBe(openedAt);
    expect(f.recent(otherViewedAt)).toEqual([f.target, other]);
    expect(f.requests).toHaveLength(1);
    expect(f.reads).toEqual([false, false]);
  },
);

test("an acknowledged close after another publication preserves the previous open time", async () => {
  const f = fixture();
  f.disk.openedAt = 10;
  const connection = f.create();
  const closing = connection.change(team, group, "closed", signal);
  await vi.waitFor(() => expect(f.requests).toHaveLength(1));
  await expect(connection.read(team, group, signal)).resolves.toBe("open");
  f.apply(0);
  f.ack(0);
  await expect(closing).resolves.toBe("confirmed");
  expect(f.requests[0].openedAt).toBeUndefined();
  expect(f.disk.openedAt).toBe(10);
  expect(f.disk.shown).toBe(false);
  expect(f.reads).toEqual([true, false]);
});

test("a standalone GET does not record an open time without an acknowledged PUT", async () => {
  const f = fixture(false);
  const reopening = f
    .create()
    .change(team, group, "open", signal)
    .catch((error: unknown) => error);
  await vi.waitFor(() => expect(f.requests).toHaveLength(1));
  expect(f.requests[0].openedAt).toBeGreaterThan(0);
  f.apply(0);
  f.loseNextAnswer();
  f.ack(0);
  expect(await reopening).toMatchObject({ name: "FetchError" });
  await expect(f.create().read(team, group, signal)).resolves.toBe("open");
  expect(f.disk.openedAt).toBeUndefined();
  expect(f.requests).toHaveLength(1);
});

test("a superseded /leave after acquiring the visibility reservation sends no preference write", async () => {
  const { create, requests, target } = fixture();
  const expired = new Error("draft changed");
  await expect(
    create().change(team, target, "closed", signal, async () => {
      throw expired;
    }),
  ).rejects.toBe(expired);
  expect(requests).toHaveLength(0);
  expect(vi.mocked(invoke).mock.lastCall?.[0]).toBe(
    "end_conversation_visibility_write",
  );
});
