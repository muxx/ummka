import { invoke } from "@tauri-apps/api/core";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import {
  ResponseError,
  type User,
  UsersApi,
} from "../../vendor/mattermost/index.js";
import { beginOwnProfileEdit } from "../mattermost/account-profile-observations.ts";
import {
  type ChannelProfile,
  channelProfile,
} from "../mattermost/channel-profiles.ts";
import { openAccountRestConnection } from "../mattermost/native-rest.ts";
import { directConversationNavigation } from "./direct-conversation-navigation.ts";
import {
  avatarsFor,
  reconcileMountedProfiles,
} from "./profile-avatar-store.ts";
import { useWorkspaceProfiles } from "./use-workspace-profiles.ts";
import { observeVisiblePerson } from "./visible-person-observation.ts";
import { authorsFor } from "./warm-author-profiles.ts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
afterEach(() => {
  vi.mocked(invoke).mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const bot = {
  id: "u".repeat(26),
  username: "sample",
  isBot: true,
  botDescription: "Synthetic bot",
  updateAt: 123,
  lastPictureUpdate: 13,
};
const known = channelProfile(bot);
const requested = { ids: [bot.id], usernames: [bot.username] };

function signed(profile: ChannelProfile) {
  return { ...profile, nameObservation: expect.stringMatching(/^[1-9]\d*$/u) };
}

function wire<T>(value: T) {
  return { raw: Response.json(value), value: async () => value };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function nativeBoundary(
  initialProfiles: ChannelProfile[] = [known],
  visibleAlias = (_owner: string, _profile: ChannelProfile) => true,
) {
  const owners = new Map<number, string>();
  const accounts = new Map<string, ChannelProfile[]>();
  const reserved = new Map<number, string | undefined>();
  const visibility = new Map<
    string,
    Map<string, { granted: number; denied: number }>
  >();
  let resources = 0;
  let delay: (() => Promise<void>) | undefined;
  let delaySavedRead: (() => Promise<void>) | undefined;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "open_rest_connection") {
      const { userId } = args as { userId: string };
      owners.set(++resources, userId);
      if (!accounts.has(userId)) {
        accounts.set(userId, initialProfiles);
        visibility.set(userId, new Map());
      }
      return resources;
    }
    const { rid, exactId, profiles, load, query } = args as {
      rid: number;
      exactId?: string;
      profiles: ChannelProfile[];
      load: number;
      query: typeof requested;
    };
    const owner = owners.get(rid);
    if (!owner) throw Error("Missing fixture account");
    const existing = accounts.get(owner) ?? [];
    if (command === "read_saved_profiles") {
      const names = new Map<string, string | undefined>();
      for (const profile of existing) {
        const { id, username } = profile;
        if (query.usernames.includes(username) && visibleAlias(owner, profile))
          names.set(username, names.has(username) ? undefined : id);
      }
      const matches = existing.filter(
        ({ id, username }) =>
          query.ids.includes(id) || names.get(username) === id,
      );
      const saved = {
        ...(query.usernames.length
          ? { ownershipRevision: String(resources) }
          : {}),
        profiles: Object.fromEntries(matches.map((p) => [p.id, p])),
        usernames: Object.fromEntries(
          [...names].filter(([, id]) => id !== undefined),
        ),
      };
      const visibilityRows = Object.fromEntries(
        query.ids.flatMap((id) => {
          const bounds = visibility.get(owner)?.get(id);
          return bounds?.denied
            ? [
                [
                  id,
                  {
                    grantedThrough: String(bounds.granted),
                    deniedThrough: String(bounds.denied),
                  },
                ],
              ]
            : [];
        }),
      );
      const paused = delaySavedRead;
      delaySavedRead = undefined;
      await paused?.();
      return Object.keys(visibilityRows).length
        ? { ...saved, visibility: visibilityRows }
        : saved;
    }
    if (command === "begin_channel_profile_load") {
      reserved.set(++resources, exactId);
      return resources;
    }
    if (command === "store_channel_profiles") {
      const exact = reserved.get(load);
      reserved.delete(load);
      const byId = new Map(existing.map((row) => [row.id, row]));
      const bounds = visibility.get(owner);
      if (!bounds) throw Error("Missing fixture account");
      const stamps = (id: string) =>
        bounds.get(id) ?? { granted: 0, denied: 0 };
      const accepted: ChannelProfile[] = [];
      if (exact && !profiles.length) {
        const last = stamps(exact);
        bounds.set(exact, { ...last, denied: Math.max(last.denied, load) });
        const current = byId.get(exact);
        if (load >= last.granted) byId.delete(exact);
        else if (current) accepted.push(current);
      }
      for (const profile of profiles) {
        const prior = byId.get(profile.id);
        const last = stamps(profile.id);
        const complete = profile.updateAt !== null;
        const acceptedNow = complete
          ? load > Math.max(last.granted, last.denied)
          : !prior && last.denied === 0 && last.granted === 0;
        if (!acceptedNow) {
          if (prior) accepted.push(prior);
          continue;
        }
        const observed = complete
          ? { ...profile, nameObservation: String(load) }
          : profile;
        if (complete) bounds.set(profile.id, { ...last, granted: load });
        byId.set(profile.id, observed);
        accepted.push(observed);
      }
      // SQLite reserves a new observation when a transaction settles name ownership.
      if (exact || profiles.length) resources++;
      accounts.set(owner, [...byId.values()]);
      const found = exact ? [exact] : profiles.map(({ id }) => id);
      const result = {
        observation: String(load),
        profiles: accepted,
        visibility: Object.fromEntries(
          found.map((id) => {
            const { granted, denied } = stamps(id);
            return [
              id,
              {
                grantedThrough: String(granted),
                deniedThrough: String(denied),
              },
            ];
          }),
        ),
      };
      const paused = delay;
      delay = undefined;
      await paused?.();
      return result;
    }
    if (command === "cancel_channel_profile_load") {
      reserved.delete(load);
      return;
    }
    if (command === "close_rest_connection") return;
    throw Error(command);
  });
  const exact = vi
    .spyOn(UsersApi.prototype, "getUserRaw")
    .mockImplementation(async () => wire<User>(bot));
  return {
    exact,
    holdPublication(next: () => Promise<void>) {
      delay = next;
    },
    holdSavedRead(next: () => Promise<void>) {
      delaySavedRead = next;
    },
    open: (id: string) =>
      openAccountRestConnection("https://chat.example.test", id.repeat(26)),
  };
}

type Account = Awaited<ReturnType<typeof openAccountRestConnection>>;
const present = (account: Account, online: boolean) =>
  observeVisiblePerson(account, bot.id, new AbortController().signal, online);
async function ready(account: Account) {
  const view = present(account, true);
  await vi.waitFor(() => expect(view.getSnapshot().status).toBe("ready"));
  expect(view.getSnapshot().value?.botDescription).toBe(bot.botDescription);
  return view;
}

test.each([true, false])(
  "a signed recipient refusal reaches its warm profile after closing: %s",
  async (closed) => {
    const { open, exact } = nativeBoundary();
    const account = await open("a");
    const changed = vi.fn();
    authorsFor(account).observeConfirmedProfiles({ changed, close: vi.fn() });
    const first = await ready(account);
    expect(changed).toHaveBeenCalledExactlyOnceWith(bot.id, signed(known));
    changed.mockClear();
    if (closed) first.close();
    exact.mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 403 })),
    );
    try {
      expect(
        await account.readConversationRecipient({
          kind: "username",
          name: bot.username,
        }),
      ).toBeNull();
      expect(await account.readSavedProfiles(requested)).toEqual({
        ownershipRevision: expect.stringMatching(/^\d+$/u),
        profiles: {},
        usernames: {},
      });
      if (!closed)
        expect(first.getSnapshot()).toEqual({
          status: "forbidden",
          value: null,
        });
      const offline = present(account, false);
      expect(offline.getSnapshot()).toEqual({
        status: "forbidden",
        value: null,
      });
      expect(changed).toHaveBeenCalledExactlyOnceWith(bot.id, null);
      exact.mockRejectedValueOnce(
        new ResponseError(new Response(null, { status: 403 })),
      );
      await account.readConversationRecipient({ kind: "user-id", id: bot.id });
      expect(changed).toHaveBeenCalledTimes(1);
      offline.close();
    } finally {
      first.close();
      await account.close();
    }
  },
);

test("a saved username link commits a signed rename before rejecting navigation", async () => {
  const { open, exact } = nativeBoundary();
  const account = await open("a");
  exact.mockResolvedValue(wire({ ...bot, username: "renamed" }));
  try {
    await expect(
      account.readConversationRecipient({
        kind: "username",
        name: bot.username,
      }),
    ).rejects.toThrow("Unexpected Mattermost recipient identity");
    const saved = await account.readSavedProfiles({
      ids: [bot.id],
      usernames: [bot.username, "renamed"],
    });
    expect(saved.usernames).toEqual({ renamed: bot.id });
    expect(saved.profiles[bot.id]).toMatchObject({
      id: bot.id,
      username: "renamed",
    });
    expect(exact).toHaveBeenCalledOnce();
  } finally {
    await account.close();
  }
});

test("after reopening, a partial batch cannot hide the signed refusal of a saved participant", async () => {
  const { open, exact } = nativeBoundary();
  const first = await open("a");
  const saved = await first.refreshVisiblePerson(bot.id);
  await first.close();
  const reopened = await open("a");
  const started = deferred();
  const release = deferred();
  exact.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    throw new ResponseError(new Response(null, { status: 403 }));
  });
  const changed = vi.fn();
  authorsFor(reopened).observeConfirmedProfiles({ changed, close: vi.fn() });
  const card = present(reopened, true);
  try {
    await started.promise;
    expect(card.getSnapshot().value).toEqual(saved);
    vi.spyOn(UsersApi.prototype, "getUsersByIdsRaw").mockResolvedValue(
      wire([{ id: bot.id, username: bot.username }]),
    );
    await reopened.refreshSavedProfiles({ ids: [bot.id], usernames: [] });
    release.resolve();
    await vi.waitFor(() =>
      expect(card.getSnapshot()).toEqual({ status: "forbidden", value: null }),
    );
    expect(changed).toHaveBeenCalledWith(bot.id, null);
    expect(await reopened.readSavedProfiles(requested)).toEqual({
      ownershipRevision: expect.stringMatching(/^\d+$/u),
      profiles: {},
      usernames: {},
    });
  } finally {
    release.resolve();
    card.close();
    await reopened.close();
  }
});

test("a successful profile batch confirms its omissions when another batch fails", async () => {
  const { open, exact } = nativeBoundary([]);
  const account = await open("a");
  const authors = authorsFor(account);
  const ids = Array.from({ length: 101 }, (_, index) =>
    `r${index}`.padEnd(26, "r"),
  );
  const omitted = ids[0];
  const unavailable = ids[100];
  const unsubscribe = ids.map((id) => authors.subscribeStatus(id, vi.fn()));
  const onDuty = { emoji: "eye", text: "On duty", expiresAt: null };
  authors.observeStatus(omitted, 11, onDuty);
  authors.observeStatus(unavailable, 11, onDuty);
  const batch = vi
    .spyOn(UsersApi.prototype, "getUsersByIdsRaw")
    .mockImplementation(async ({ requestBody }) => {
      if (requestBody.includes(unavailable))
        throw new ResponseError(new Response(null, { status: 503 }));
      return wire(
        requestBody
          .filter((id) => id !== omitted)
          .map((id) => ({ id, username: id, updateAt: 12 })),
      );
    });
  exact.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 403 })),
  );
  try {
    await reconcileMountedProfiles(
      account,
      new AbortController().signal,
      vi.fn(),
    );
    expect(batch.mock.calls.map(([request]) => request.requestBody)).toEqual([
      ids.slice(0, 100),
      [unavailable],
    ]);
    expect(exact).toHaveBeenCalledExactlyOnceWith(
      { userId: omitted },
      expect.any(Object),
    );
    expect(authors.refused(omitted)).toBe(true);
    expect(authors.statusFor({ id: omitted })).toBeNull();
    expect(authors.statusFor({ id: unavailable })).toEqual(onDuty);
  } finally {
    for (const stop of unsubscribe) stop();
    await account.close();
  }
});

test("avatar batches keep confirmed profiles and an exact refusal clears only its account", async () => {
  const { open, exact } = nativeBoundary();
  const [first, second, peer] = await Promise.all([
    open("a"),
    open("b"),
    open("a"),
  ]);
  const [firstView, secondView] = await Promise.all([
    ready(first),
    ready(second),
  ]);
  const revoke = vi.fn();
  let images = 0;
  try {
    for (const account of [first, second])
      vi.spyOn(account, "prepareProfileImage").mockImplementation(async () => {
        const url = `ummka-image://localhost/profile-${++images}`;
        return { url, weight: 4, release: () => revoke(url) };
      });
    const [left, right] = [avatarsFor(first), avatarsFor(second)];
    left.setOnline(true);
    right.setOnline(true);
    const unsubscribe = [
      left.watch(known, vi.fn()),
      right.watch(known, vi.fn()),
    ];
    await vi.waitFor(() =>
      expect([left.snapshot(known), right.snapshot(known)]).toEqual([
        "ummka-image://localhost/profile-1",
        "ummka-image://localhost/profile-2",
      ]),
    );
    const names = vi
      .spyOn(UsersApi.prototype, "getUsersByUsernamesRaw")
      .mockResolvedValue(wire([]));
    await first.refreshSavedProfiles({ ids: [], usernames: [bot.username] });
    expect(names).toHaveBeenCalledOnce();
    expect(firstView.getSnapshot().value).toMatchObject({
      botDescription: bot.botDescription,
    });
    const batch = vi
      .spyOn(UsersApi.prototype, "getUsersByIdsRaw")
      .mockResolvedValueOnce(wire([]))
      .mockRejectedValueOnce(
        new ResponseError(new Response(null, { status: 403 })),
      );
    const source = new AbortController().signal;
    await reconcileMountedProfiles(first, source, vi.fn());
    await reconcileMountedProfiles(first, source, vi.fn());
    expect(batch).toHaveBeenCalledTimes(2);
    expect(firstView.getSnapshot().value).toEqual(signed(known));
    expect(left.snapshot(known)).toBe("ummka-image://localhost/profile-1");
    exact.mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 403 })),
    );
    await peer.refreshVisiblePerson(bot.id);
    batch.mockResolvedValueOnce(wire([]));
    await reconcileMountedProfiles(first, source, vi.fn());
    expect(firstView.getSnapshot()).toEqual({
      status: "forbidden",
      value: null,
    });
    expect(secondView.getSnapshot().value?.botDescription).toBe(
      bot.botDescription,
    );
    expect(left.snapshot(known)).toBeUndefined();
    expect(right.snapshot(known)).toBe("ummka-image://localhost/profile-2");
    expect(revoke).toHaveBeenCalledExactlyOnceWith(
      "ummka-image://localhost/profile-1",
    );
    batch.mockResolvedValueOnce(wire([bot]));
    await first.refreshSavedProfiles({ ids: [bot.id], usernames: [] });
    await vi.waitFor(() =>
      expect(left.snapshot(known)).toBe("ummka-image://localhost/profile-3"),
    );
    expect(firstView.getSnapshot().value?.botDescription).toBe(
      bot.botDescription,
    );
    expect(right.snapshot(known)).toBe("ummka-image://localhost/profile-2");
    for (const stop of unsubscribe) stop();
  } finally {
    firstView.close();
    secondView.close();
    await Promise.all([first.close(), second.close(), peer.close()]);
  }
});

test("a late partial ID response cannot undo a complete batch clear", async () => {
  const { open, holdPublication } = nativeBoundary();
  const account = await open("a");
  const card = await ready(account);
  const started = deferred();
  const finishFull = deferred();
  const partialCommitted = deferred();
  const deliverPartial = deferred();
  const cleared = { ...bot, botDescription: "" };
  vi.spyOn(UsersApi.prototype, "getUsersByIdsRaw")
    .mockImplementationOnce(async () => {
      started.resolve();
      await finishFull.promise;
      return wire([cleared]);
    })
    .mockResolvedValueOnce(wire([{ id: bot.id, username: bot.username }]));
  const full = account.refreshSavedProfiles({ ids: [bot.id], usernames: [] });
  let partial: Promise<ChannelProfile[]> | undefined;
  try {
    await started.promise;
    holdPublication(async () => {
      partialCommitted.resolve();
      await deliverPartial.promise;
    });
    partial = account.refreshSavedProfiles({ ids: [bot.id], usernames: [] });
    await partialCommitted.promise;
    finishFull.resolve();
    await full;
    expect(card.getSnapshot().value?.botDescription).toBeUndefined();
    deliverPartial.resolve();
    const [current] = await partial;
    expect(current).toBe(card.getSnapshot().value);
    expect(current).toEqual(signed(channelProfile(cleared)));
    expect(
      (await account.readSavedProfiles(requested)).profiles[bot.id]
        ?.botDescription,
    ).toBeUndefined();
    expect(card.getSnapshot().value?.botDescription).toBeUndefined();
  } finally {
    deliverPartial.resolve();
    finishFull.resolve();
    await Promise.allSettled([full, partial]);
    card.close();
    await account.close();
  }
});

test.each(["username", "ID"] as const)(
  "a complete batch without the ID keeps its profile even if a later %s batch fails",
  async (kind) => {
    const { open } = nativeBoundary();
    const [account, peer] = await Promise.all([open("a"), open("b")]);
    const [card, peerCard] = await Promise.all([ready(account), ready(peer)]);
    const idRead = vi
      .spyOn(UsersApi.prototype, "getUsersByIdsRaw")
      .mockResolvedValueOnce(wire([]));
    const failure = new ResponseError(new Response(null, { status: 503 }));
    const nameRead = vi.spyOn(UsersApi.prototype, "getUsersByUsernamesRaw");
    const ids =
      kind === "ID"
        ? [
            bot.id,
            ...Array.from({ length: 100 }, (_, i) =>
              String(i).padStart(26, "x"),
            ),
          ]
        : requested.ids;
    if (kind === "ID") idRead.mockRejectedValueOnce(failure);
    else nameRead.mockRejectedValueOnce(failure);
    try {
      await expect(
        account.refreshSavedProfiles({ ...requested, ids }),
      ).rejects.toBe(failure);
      expect(idRead).toHaveBeenCalledTimes(kind === "ID" ? 2 : 1);
      expect(nameRead).toHaveBeenCalledTimes(kind === "ID" ? 0 : 1);
      expect(
        (await account.readSavedProfiles(requested)).profiles[bot.id],
      ).toEqual(signed(known));
      card.close();
      const reopened = present(account, false);
      expect(reopened.getSnapshot()).toEqual({
        status: "offline",
        value: signed(known),
      });
      reopened.close();
      expect(
        (await peer.readSavedProfiles(requested)).profiles[bot.id],
      ).toEqual(signed(known));
      expect(peerCard.getSnapshot().value).toEqual(signed(known));
    } finally {
      card.close();
      peerCard.close();
      await Promise.all([account.close(), peer.close()]);
    }
  },
);

test("a complete username batch updates the open card by the returned ID", async () => {
  const { open } = nativeBoundary();
  const account = await open("a");
  const card = await ready(account);
  const names = vi
    .spyOn(UsersApi.prototype, "getUsersByUsernamesRaw")
    .mockResolvedValueOnce(wire([{ ...bot, botDescription: "" }]));
  try {
    await account.refreshSavedProfiles({ ids: [], usernames: [bot.username] });
    expect(names).toHaveBeenCalledOnce();
    expect(
      (await account.readSavedProfiles(requested)).profiles[bot.id]
        ?.botDescription,
    ).toBeUndefined();
    expect(card.getSnapshot().status).toBe("ready");
    expect(card.getSnapshot().value?.botDescription).toBeUndefined();
  } finally {
    card.close();
    await account.close();
  }
});

test("a late accepted username row cannot republish a newer exact refusal", async () => {
  const { open, exact, holdPublication } = nativeBoundary();
  const account = await open("a");
  const card = await ready(account);
  const committed = deferred();
  const deliver = deferred();
  holdPublication(async () => {
    committed.resolve();
    await deliver.promise;
  });
  vi.spyOn(UsersApi.prototype, "getUsersByUsernamesRaw").mockResolvedValueOnce(
    wire([{ ...bot, botDescription: "Older username response" }]),
  );
  const earlier = account.refreshSavedProfiles({
    ids: [],
    usernames: [bot.username],
  });
  try {
    await committed.promise;
    exact.mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 403 })),
    );
    await account.refreshVisiblePerson(bot.id);
    deliver.resolve();
    await earlier;
    expect(card.getSnapshot()).toEqual({ status: "forbidden", value: null });
    expect(await account.readSavedProfiles(requested)).toEqual({
      ownershipRevision: expect.stringMatching(/^\d+$/u),
      profiles: {},
      usernames: {},
    });
  } finally {
    deliver.resolve();
    await Promise.allSettled([earlier]);
    card.close();
    await account.close();
  }
});

test("an unrelated username 403 leaves the successfully read ID in the workspace", async () => {
  const { open } = nativeBoundary();
  const account = await open("a");
  const card = await ready(account);
  const cleared = { ...bot, botDescription: "" };
  vi.spyOn(UsersApi.prototype, "getUsersByIdsRaw").mockResolvedValueOnce(
    wire([cleared]),
  );
  const checked = deferred();
  vi.spyOn(UsersApi.prototype, "getUsersByUsernamesRaw").mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 403 })),
  );
  const refresh = account.refreshSavedProfiles;
  vi.spyOn(account, "refreshSavedProfiles").mockImplementation(
    async (...args) => {
      try {
        return await refresh(...args);
      } finally {
        checked.resolve();
      }
    },
  );
  const query = { ids: [bot.id], usernames: ["other"] };
  const sessionIssue = vi.fn();
  const view = renderHook(() =>
    useWorkspaceProfiles(account, query, true, sessionIssue),
  );
  try {
    await act(async () => checked.promise);
    expect(card.getSnapshot().status).toBe("ready");
    expect(view.result.current.profiles[bot.id]?.id).toBe(bot.id);
    expect(
      view.result.current.profiles[bot.id]?.botDescription,
    ).toBeUndefined();
  } finally {
    view.unmount();
    card.close();
    await account.close();
  }
});

test("a committed exact refusal takes precedence over a later own edit receipt", async () => {
  const { open, exact } = nativeBoundary();
  const account = await open("u");
  const own = {
    ...bot,
    isBot: false,
    botDescription: undefined,
    firstName: "Morgan",
  };
  exact.mockResolvedValueOnce(wire(own));
  const known = await account.refreshVisiblePerson(bot.id);
  expect(known?.firstName).toBe("Morgan");
  const started = deferred();
  const release = deferred();
  exact.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    throw new ResponseError(new Response(null, { status: 403 }));
  });
  const pending = account.refreshVisiblePerson(bot.id);
  try {
    await started.promise;
    beginOwnProfileEdit(account.lifetime, bot.id).confirm({
      updateAt: 200,
      values: {
        firstName: "Taylor",
        lastName: null,
        nickname: null,
        position: null,
      },
    });
    expect(authorsFor(account).select([bot.id])().get(bot.id)?.firstName).toBe(
      "Taylor",
    );
    release.resolve();
    await expect(pending).resolves.toBeNull();
    expect(authorsFor(account).select([bot.id])().get(bot.id)).toBeNull();
    expect(
      (await account.readSavedProfiles(requested)).profiles[bot.id],
    ).toBeUndefined();
  } finally {
    release.resolve();
    await Promise.allSettled([pending]);
    await account.close();
  }
});

test("an exact success committed earlier but delivered later cannot resurrect a refused warm profile", async () => {
  const { open, exact, holdPublication } = nativeBoundary();
  const account = await open("a");
  const card = await ready(account);
  const read = deferred();
  const finished = deferred();
  holdPublication(async () => {
    read.resolve();
    await finished.promise;
  });
  const earlier = account.refreshVisiblePerson(bot.id);
  const changed = vi.fn();
  authorsFor(account).observeConfirmedProfiles({ changed, close: vi.fn() });
  try {
    await read.promise;
    exact.mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 403 })),
    );
    await account.readConversationRecipient({ kind: "user-id", id: bot.id });
    expect(card.getSnapshot()).toEqual({ status: "forbidden", value: null });
    finished.resolve();
    await earlier;
    expect(card.getSnapshot()).toEqual({ status: "forbidden", value: null });
    expect(changed).toHaveBeenCalledExactlyOnceWith(bot.id, null);
  } finally {
    finished.resolve();
    card.close();
    await account.close();
  }
});

test("an accepted batch omission delivered late cannot hide a newer complete confirmation", async () => {
  const { open, exact, holdPublication } = nativeBoundary();
  const account = await open("a");
  const card = await ready(account);
  const committed = deferred();
  const deliver = deferred();
  holdPublication(async () => {
    committed.resolve();
    await deliver.promise;
  });
  vi.spyOn(UsersApi.prototype, "getUsersByIdsRaw").mockResolvedValueOnce(
    wire([]),
  );
  const earlier = account.refreshSavedProfiles({
    ids: [bot.id],
    usernames: [],
  });
  const changed = vi.fn();
  authorsFor(account).observeConfirmedProfiles({ changed, close: vi.fn() });
  try {
    await committed.promise;
    const latest = {
      ...bot,
      updateAt: bot.updateAt + 1,
      botDescription: "New signed description",
    };
    exact.mockResolvedValueOnce(wire<User>(latest));
    await account.refreshVisiblePerson(bot.id);
    deliver.resolve();
    await earlier;
    expect(card.getSnapshot().value?.botDescription).toBe(
      latest.botDescription,
    );
    expect(changed).toHaveBeenCalledExactlyOnceWith(
      bot.id,
      signed(channelProfile(latest)),
    );
  } finally {
    deliver.resolve();
    card.close();
    await account.close();
  }
});

test.each(["ids", "usernames"] as const)(
  "an earlier %s batch with a greater revision cannot change the later full profile",
  async (kind) => {
    const { open } = nativeBoundary();
    const account = await open("a");
    const card = await ready(account);
    const started = deferred();
    const finish = deferred();
    const cleared = { ...bot, updateAt: bot.updateAt + 1, botDescription: "" };
    vi.spyOn(
      UsersApi.prototype,
      kind === "ids" ? "getUsersByIdsRaw" : "getUsersByUsernamesRaw",
    ).mockImplementationOnce(async () => {
      started.resolve();
      await finish.promise;
      return wire([cleared]);
    });
    const query = {
      ids: kind === "ids" ? [bot.id] : [],
      usernames: kind === "usernames" ? [bot.username] : [],
    };
    const earlier = account.refreshSavedProfiles(query);
    try {
      await started.promise;
      const current = await account.refreshVisiblePerson(bot.id);
      expect(current).toEqual(signed(known));
      expect(card.getSnapshot().value?.botDescription).toBe(bot.botDescription);
      finish.resolve();
      await expect(earlier).resolves.toEqual([current]);
      const saved = (await account.readSavedProfiles(requested)).profiles[
        bot.id
      ];
      expect(saved).toEqual(current);
      expect(card.getSnapshot()).toEqual({ status: "ready", value: saved });
    } finally {
      finish.resolve();
      await Promise.allSettled([earlier]);
      card.close();
      await account.close();
    }
  },
);

test.each(["user-id", "username"] as const)(
  "a delayed signed %s link cannot navigate after a newer exact refusal",
  async (kind) => {
    const { open, exact, holdPublication } = nativeBoundary();
    const account = await open("a");
    const card = await ready(account);
    const team = { id: "t".repeat(26), name: "polar", displayName: "Polar" };
    vi.spyOn(account, "readLinkTeamDestination").mockResolvedValue({
      kind: "joined-team",
      team,
    });
    const directory = vi
      .spyOn(account, "readTeamDirectory")
      .mockResolvedValue({ teamId: team.id, channels: [], categories: [] });
    const create = vi
      .spyOn(account, "openRecipientConversation")
      .mockResolvedValue({
        kind: "applied",
        channelKind: "D",
        channelId: "d".repeat(26),
      });
    const committed = deferred();
    const deliver = deferred();
    holdPublication(async () => {
      committed.resolve();
      await deliver.promise;
    });
    const scope = {};
    const route = directConversationNavigation(
      account,
      "a".repeat(26),
      team.name,
      kind === "user-id" ? { kind, id: bot.id } : { kind, name: bot.username },
      null,
      scope,
    );
    const opening = route.inspectDestination(new AbortController().signal);
    try {
      await committed.promise;
      expect(exact).toHaveBeenLastCalledWith(
        { userId: bot.id },
        expect.anything(),
      );
      exact.mockRejectedValueOnce(
        new ResponseError(new Response(null, { status: 403 })),
      );
      await expect(account.refreshVisiblePerson(bot.id)).resolves.toBeNull();
      expect(card.getSnapshot()).toEqual({ status: "forbidden", value: null });
      expect((await account.readSavedProfiles(requested)).profiles).toEqual({});
      deliver.resolve();
      await expect(opening).resolves.toEqual({ kind: "unavailable" });
      expect(scope).not.toHaveProperty("recipientId");
      expect(directory).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
    } finally {
      deliver.resolve();
      await Promise.allSettled([opening]);
      card.close();
      await account.close();
    }
  },
);

test("a delayed higher revision from before a refusal cannot replace the restored signed recipient", async () => {
  const { open, exact, holdPublication } = nativeBoundary();
  const account = await open("a");
  const card = await ready(account);
  const committed = deferred();
  const deliver = deferred();
  holdPublication(async () => {
    committed.resolve();
    await deliver.promise;
  });
  const before = {
    ...bot,
    updateAt: 125,
    botDescription: "Before access loss",
  };
  const after = {
    ...bot,
    updateAt: 124,
    botDescription: "After permission restored",
  };
  vi.spyOn(UsersApi.prototype, "getUsersByIdsRaw").mockResolvedValueOnce(
    wire([before]),
  );
  const earlier = account.refreshSavedProfiles({
    ids: [bot.id],
    usernames: [],
  });
  try {
    await committed.promise;
    exact.mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 403 })),
    );
    await expect(account.refreshVisiblePerson(bot.id)).resolves.toBeNull();
    expect(card.getSnapshot().status).toBe("forbidden");
    exact.mockResolvedValueOnce(wire(after));
    await expect(account.refreshVisiblePerson(bot.id)).resolves.toEqual(
      signed(channelProfile(after)),
    );
    deliver.resolve();
    await earlier;
    expect(card.getSnapshot()).toEqual({
      status: "ready",
      value: signed(channelProfile(after)),
    });
  } finally {
    deliver.resolve();
    await Promise.allSettled([earlier]);
    card.close();
    await account.close();
  }
});

test("an earlier exact success delivered late returns the complete snapshot already shown in the card", async () => {
  const { open, holdPublication } = nativeBoundary();
  const account = await open("a");
  const card = await ready(account);
  const exactCommitted = deferred();
  const deliverExact = deferred();
  const cleared = { ...bot, updateAt: bot.updateAt - 1, botDescription: "" };
  vi.spyOn(UsersApi.prototype, "getUsersByIdsRaw").mockResolvedValueOnce(
    wire([cleared]),
  );
  holdPublication(async () => {
    exactCommitted.resolve();
    await deliverExact.promise;
  });
  const exact = account.refreshVisiblePerson(bot.id);
  try {
    await exactCommitted.promise;
    await account.refreshSavedProfiles({ ids: [bot.id], usernames: [] });
    expect(card.getSnapshot()).toEqual({
      status: "ready",
      value: signed(channelProfile(cleared)),
    });
    deliverExact.resolve();
    await expect(exact).resolves.toEqual(signed(channelProfile(cleared)));
    expect(card.getSnapshot()).toEqual({
      status: "ready",
      value: signed(channelProfile(cleared)),
    });
  } finally {
    deliverExact.resolve();
    await Promise.allSettled([exact]);
    card.close();
    await account.close();
  }
});

test("another connection's exact refusal withdraws the warm name when SQLite returns no username owner", async () => {
  const { open, exact } = nativeBoundary();
  const first = await open("a");
  const second = await open("a");
  const query = {
    ids: [],
    usernames: [bot.username],
    mentions: [bot.username],
  };
  const issue = vi.fn();
  const names = vi
    .spyOn(UsersApi.prototype, "getUsersByUsernamesRaw")
    .mockResolvedValue(wire([bot]));
  try {
    const mounted = renderHook(() =>
      useWorkspaceProfiles(first, query, true, issue),
    );
    await waitFor(() =>
      expect(mounted.result.current.mentionUsernames?.[bot.username]).toBe(
        bot.id,
      ),
    );
    exact.mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 403 })),
    );
    await expect(second.refreshVisiblePerson(bot.id)).resolves.toBeNull();
    names.mockResolvedValue(wire([]));
    const later = renderHook(() =>
      useWorkspaceProfiles(first, query, true, issue),
    );
    await waitFor(() => expect(names).toHaveBeenCalledTimes(2));
    await waitFor(() => {
      expect(
        mounted.result.current.mentionUsernames?.[bot.username],
      ).toBeUndefined();
      expect(later.result.current.usernames[bot.username]).toBeUndefined();
    });
  } finally {
    await Promise.all([first.close(), second.close()]);
  }
});

test("a cold omitted username cannot use a saved owner delivered after a newer empty lookup", async () => {
  const { open, exact, holdSavedRead } = nativeBoundary();
  const first = await open("a");
  const second = await open("a");
  const query = {
    ids: [],
    usernames: [bot.username],
    mentions: [bot.username],
  };
  const issue = vi.fn();
  const captured = deferred(),
    release = deferred();
  vi.spyOn(UsersApi.prototype, "getUsersByUsernamesRaw").mockImplementation(
    async () => {
      holdSavedRead(async () => {
        captured.resolve();
        await release.promise;
      });
      return wire([]);
    },
  );
  const pane = renderHook(() =>
    useWorkspaceProfiles(first, query, true, issue),
  );
  try {
    await captured.promise;
    exact.mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 403 })),
    );
    expect(await second.refreshVisiblePerson(bot.id)).toBeNull();
    await act(async () => {
      expect((await first.readSavedProfiles(query)).usernames).toEqual({});
    });
    await act(async () => release.resolve());
    expect(
      pane.result.current.mentionUsernames?.[bot.username],
    ).toBeUndefined();
    expect(pane.result.current.usernames[bot.username]).toBeUndefined();
  } finally {
    release.resolve();
    await Promise.all([first.close(), second.close()]);
  }
});

test("a delayed empty read cannot remove a warm username confirmed by a newer saved lookup", async () => {
  const { open, exact, holdSavedRead } = nativeBoundary();
  const first = await open("a");
  const second = await open("a");
  const query = {
    ids: [],
    usernames: [bot.username],
    mentions: [bot.username],
  };
  const issue = vi.fn();
  const denying = deferred(),
    deny = deferred();
  const restoring = deferred(),
    restore = deferred();
  const captured = deferred(),
    release = deferred();
  vi.spyOn(UsersApi.prototype, "getUsersByUsernamesRaw").mockResolvedValue(
    wire([bot]),
  );
  const pane = renderHook(() =>
    useWorkspaceProfiles(first, query, true, issue),
  );
  try {
    await waitFor(() =>
      expect(pane.result.current.mentionUsernames?.[bot.username]).toBe(bot.id),
    );
    exact
      .mockImplementationOnce(async () => {
        denying.resolve();
        await deny.promise;
        throw new ResponseError(new Response(null, { status: 403 }));
      })
      .mockImplementationOnce(async () => {
        restoring.resolve();
        await restore.promise;
        return wire(bot);
      });
    const refusal = second.refreshVisiblePerson(bot.id);
    await denying.promise;
    const grant = second.refreshVisiblePerson(bot.id);
    await restoring.promise;
    deny.resolve();
    expect(await refusal).toBeNull();
    holdSavedRead(async () => {
      captured.resolve();
      await release.promise;
    });
    const empty = first.readSavedProfiles(query);
    await captured.promise;
    restore.resolve();
    await grant;
    await act(async () => {
      expect(
        (await first.readSavedProfiles(query)).usernames[bot.username],
      ).toBe(bot.id);
    });
    await act(async () => {
      release.resolve();
      await empty;
    });
    expect(pane.result.current.mentionUsernames?.[bot.username]).toBe(bot.id);
    expect(pane.result.current.usernames[bot.username]).toBe(bot.id);
  } finally {
    deny.resolve();
    restore.resolve();
    release.resolve();
    await Promise.all([first.close(), second.close()]);
  }
});

test.each([true, false])(
  "another connection's newer saved snapshot settles an earlier exact reply (explicit ID: %s)",
  async (includeId) => {
    const { open, exact, holdPublication } = nativeBoundary();
    const account = await open("a");
    const otherWindow = await open("a");
    const card = await ready(account);
    const entered = deferred();
    const release = deferred();
    holdPublication(async () => {
      entered.resolve();
      await release.promise;
    });
    const earlier = account.refreshVisiblePerson(bot.id);
    const current = {
      ...bot,
      username: "current-build",
      position: "Only from the new response",
      botDescription: "",
      lastPictureUpdate: -12,
      updateAt: bot.updateAt - 1,
    };
    try {
      await entered.promise;
      exact.mockResolvedValueOnce(wire(current));
      const stored = await otherWindow.refreshVisiblePerson(bot.id);
      expect(stored).toEqual(signed(channelProfile(current)));
      const sessionIssue = vi.fn();
      const workspace = renderHook(() =>
        useWorkspaceProfiles(
          account,
          {
            ids: includeId ? [bot.id] : [],
            usernames: [bot.username, current.username],
          },
          false,
          sessionIssue,
        ),
      );
      await waitFor(() =>
        expect(workspace.result.current).toEqual({
          profiles: { [bot.id]: stored },
          usernames: { [current.username]: bot.id },
        }),
      );
      expect(card.getSnapshot()).toEqual({ status: "ready", value: stored });
      release.resolve();
      await expect(earlier).resolves.toEqual(stored);
      expect(card.getSnapshot()).toEqual({ status: "ready", value: stored });
    } finally {
      release.resolve();
      await Promise.allSettled([earlier]);
      card.close();
      await Promise.all([account.close(), otherWindow.close()]);
    }
  },
);

test("a saved refusal from another connection supersedes a held batch receipt", async () => {
  const { open, exact, holdPublication } = nativeBoundary();
  const left = await open("a");
  const right = await open("a");
  const card = await ready(left);
  const started = deferred(),
    release = deferred();
  holdPublication(async () => {
    started.resolve();
    await release.promise;
  });
  vi.spyOn(UsersApi.prototype, "getUsersByIdsRaw").mockResolvedValue(
    wire([{ id: bot.id, username: bot.username }]),
  );
  const batch = left.refreshSavedProfiles({ ids: [bot.id], usernames: [] });
  try {
    await started.promise;
    exact.mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 403 })),
    );
    await right.refreshVisiblePerson(bot.id);
    expect((await left.readSavedProfiles(requested)).profiles).toEqual({});
    release.resolve();
    await batch;
    expect(card.getSnapshot()).toEqual({ status: "forbidden", value: null });
    expect(authorsFor(left).refused(bot.id)).toBe(true);
  } finally {
    release.resolve();
    await Promise.allSettled([batch]);
    card.close();
    await Promise.all([left.close(), right.close()]);
  }
});

test("a stamped regrant saved by another connection restores a refused warm profile", async () => {
  const { open, exact } = nativeBoundary();
  const account = await open("a");
  const otherWindow = await open("a");
  const card = await ready(account);
  try {
    exact.mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 403 })),
    );
    await expect(account.refreshVisiblePerson(bot.id)).resolves.toBeNull();
    expect(card.getSnapshot()).toEqual({ status: "forbidden", value: null });
    const restored = {
      ...bot,
      firstName: "Restored",
      updateAt: bot.updateAt - 1,
    };
    exact.mockResolvedValueOnce(wire(restored));
    const stored = await otherWindow.refreshVisiblePerson(bot.id);
    expect(stored).toEqual(signed(channelProfile(restored)));
    const sessionIssue = vi.fn();
    const workspace = renderHook(() =>
      useWorkspaceProfiles(account, requested, false, sessionIssue),
    );
    await waitFor(() =>
      expect(workspace.result.current.profiles[bot.id]).toEqual(stored),
    );
    expect(card.getSnapshot()).toEqual({ status: "ready", value: stored });
  } finally {
    card.close();
    await Promise.all([account.close(), otherWindow.close()]);
  }
});

test.each([
  "refusal first",
  "old batch first",
  "old batch already published",
] as const)(
  "the restored profile rejects a pre-refusal commit with %s",
  async (order) => {
    const { open, exact, holdPublication } = nativeBoundary();
    const account = await open("a");
    const card = await ready(account);
    const companion = present(account, false);
    const otherAccount = await open("b");
    const otherCard = await ready(otherAccount);
    const sessionIssue = vi.fn();
    const pane = renderHook(
      (connection: Account) =>
        useWorkspaceProfiles(connection, requested, false, sessionIssue),
      { initialProps: account },
    );
    const batchCommitted = deferred();
    const deliverBatch = deferred();
    const refusalCommitted = deferred();
    const deliverRefusal = deferred();
    const before = {
      ...bot,
      updateAt: 125,
      botDescription: "Pre-refusal details",
    };
    const after = { ...bot, updateAt: 124, botDescription: "" };
    vi.spyOn(UsersApi.prototype, "getUsersByIdsRaw").mockResolvedValueOnce(
      wire([before]),
    );
    holdPublication(async () => {
      batchCommitted.resolve();
      await deliverBatch.promise;
    });
    const batch = account.refreshSavedProfiles({
      ids: [bot.id],
      usernames: [],
    });
    let refusal: Promise<ChannelProfile | null> | undefined;
    try {
      await batchCommitted.promise;
      if (order === "old batch already published") {
        deliverBatch.resolve();
        await batch;
        expect(card.getSnapshot().value).toMatchObject(channelProfile(before));
        expect(companion.getSnapshot().value).toMatchObject(
          channelProfile(before),
        );
      }
      exact.mockRejectedValueOnce(
        new ResponseError(new Response(null, { status: 403 })),
      );
      holdPublication(async () => {
        refusalCommitted.resolve();
        await deliverRefusal.promise;
      });
      refusal = account.refreshVisiblePerson(bot.id);
      await refusalCommitted.promise;
      expect((await account.readSavedProfiles(requested)).profiles).toEqual({});
      exact.mockResolvedValueOnce(wire(after));
      const restored = await account.refreshVisiblePerson(bot.id);
      const saved = (await account.readSavedProfiles(requested)).profiles[
        bot.id
      ];
      expect(saved).toMatchObject(channelProfile(after));
      expect(saved?.botDescription).toBeUndefined();
      expect(restored?.botDescription).toBeUndefined();
      expect(restored).toMatchObject(channelProfile(after));
      expect(card.getSnapshot()).toMatchObject({
        status: "ready",
        value: channelProfile(after),
      });
      expect(card.getSnapshot().value?.botDescription).toBeUndefined();
      expect(companion.getSnapshot().value?.botDescription).toBeUndefined();
      pane.rerender(otherAccount);
      if (order === "refusal first") {
        deliverRefusal.resolve();
        await refusal;
      }
      deliverBatch.resolve();
      await batch;
      expect(card.getSnapshot().value).toMatchObject(channelProfile(after));
      expect(companion.getSnapshot().value).toMatchObject(
        channelProfile(after),
      );
      expect(otherCard.getSnapshot().value).toMatchObject(known);
      deliverRefusal.resolve();
      await refusal;
      expect(
        (await account.readSavedProfiles(requested)).profiles[bot.id],
      ).toMatchObject(channelProfile(after));
      expect(card.getSnapshot()).toMatchObject({
        status: "ready",
        value: channelProfile(after),
      });
      expect(pane.result.current.profiles[bot.id]).toMatchObject(known);
      expect(sessionIssue).not.toHaveBeenCalled();
    } finally {
      deliverBatch.resolve();
      deliverRefusal.resolve();
      await Promise.allSettled([refusal, batch]);
      pane.unmount();
      card.close();
      companion.close();
      otherCard.close();
      await Promise.all([account.close(), otherAccount.close()]);
    }
  },
);

test("a refused ID batch hides only its workspace labels and cannot veto an exact direct link", async () => {
  const { open, holdPublication } = nativeBoundary();
  const account = await open("a");
  const card = await ready(account);
  const team = { id: "t".repeat(26), name: "polar", displayName: "Polar" };
  vi.spyOn(account, "readLinkTeamDestination").mockResolvedValue({
    kind: "joined-team",
    team,
  });
  const directory = vi
    .spyOn(account, "readTeamDirectory")
    .mockResolvedValue({ teamId: team.id, channels: [], categories: [] });
  const create = vi
    .spyOn(account, "openRecipientConversation")
    .mockResolvedValue({
      kind: "applied",
      channelKind: "D",
      channelId: "d".repeat(26),
    });
  const committed = deferred();
  const deliver = deferred();
  holdPublication(async () => {
    committed.resolve();
    await deliver.promise;
  });
  const link = directConversationNavigation(
    account,
    "a".repeat(26),
    team.name,
    { kind: "user-id", id: bot.id },
    null,
    {},
  );
  const opening = link.inspectDestination(new AbortController().signal);
  try {
    await committed.promise;
    const refused = vi
      .spyOn(UsersApi.prototype, "getUsersByIdsRaw")
      .mockRejectedValueOnce(
        new ResponseError(new Response(null, { status: 403 })),
      );
    const sessionIssue = vi.fn();
    const pane = renderHook(() =>
      useWorkspaceProfiles(
        account,
        { ids: [bot.id], usernames: [] },
        true,
        sessionIssue,
      ),
    );
    try {
      await vi.waitFor(() => expect(refused).toHaveBeenCalledOnce());
      expect(pane.result.current.profiles).toEqual({});
      expect(
        (await account.readSavedProfiles(requested)).profiles[bot.id],
      ).toEqual(signed(known));
      deliver.resolve();
      await expect(opening).resolves.toEqual({
        kind: "channelReady",
        teamId: team.id,
        channelId: "d".repeat(26),
      });
      expect(card.getSnapshot()).toEqual({
        status: "ready",
        value: signed(known),
      });
      expect(directory).toHaveBeenCalledOnce();
      expect(create).toHaveBeenCalledOnce();
    } finally {
      pane.unmount();
    }
  } finally {
    deliver.resolve();
    await Promise.allSettled([opening]);
    card.close();
    await account.close();
  }
});

test("an omitted shared-DM profile stays visible after the restricted ID batch", async () => {
  const { open, exact } = nativeBoundary();
  const account = await open("a");
  const card = await ready(account);
  const batch = vi
    .spyOn(UsersApi.prototype, "getUsersByIdsRaw")
    .mockResolvedValueOnce(wire([]));
  try {
    expect(
      await account.refreshSavedProfiles({ ids: [bot.id], usernames: [] }),
    ).toEqual([]);
    expect(batch).toHaveBeenCalledOnce();
    expect(exact).toHaveBeenCalledOnce();
    expect(
      (await account.readSavedProfiles(requested)).profiles[bot.id],
    ).toEqual(signed(known));
    expect(card.getSnapshot()).toEqual({
      status: "ready",
      value: signed(known),
    });
    expect(await account.refreshVisiblePerson(bot.id)).toEqual(signed(known));
    expect(exact).toHaveBeenCalledTimes(2);
  } finally {
    card.close();
    await account.close();
  }
});

test.each([false, true])(
  "a newer saved owner reconciles a held exact commit (signed username refusal: %s)",
  async (refused) => {
    const replacement = {
      ...bot,
      id: "n".repeat(26),
      firstName: "Replacement",
    };
    let owner = bot.id;
    const { open, exact, holdPublication } = nativeBoundary(
      [known],
      (_, profile) => profile.id === owner,
    );
    const account = await open("a");
    const query = {
      ids: [],
      usernames: [bot.username],
      mentions: [bot.username],
    };
    const names = vi
      .spyOn(UsersApi.prototype, "getUsersByUsernamesRaw")
      .mockResolvedValueOnce(wire([bot]))
      .mockRejectedValue(
        refused
          ? new ResponseError(new Response(null, { status: 403 }))
          : new Error("offline"),
      );
    const issue = vi.fn();
    const mount = () =>
      renderHook(() => useWorkspaceProfiles(account, query, true, issue));
    const warm = mount();
    const committed = deferred(),
      deliver = deferred();
    try {
      await waitFor(() =>
        expect(warm.result.current.mentionUsernames?.[bot.username]).toBe(
          bot.id,
        ),
      );
      warm.unmount();
      const pane = mount();
      await waitFor(() => expect(names).toHaveBeenCalledTimes(2));
      exact.mockResolvedValueOnce(wire(replacement));
      holdPublication(async () => {
        owner = replacement.id;
        committed.resolve();
        await deliver.promise;
      });
      const exactRead = account.refreshVisiblePerson(replacement.id);
      await committed.promise;
      await act(async () => {
        expect(
          (await account.readSavedProfiles(query)).usernames[bot.username],
        ).toBe(replacement.id);
      });
      await act(async () => {
        deliver.resolve();
        expect((await exactRead)?.id).toBe(replacement.id);
      });
      expect(pane.result.current.mentionUsernames?.[bot.username]).toBe(
        refused ? undefined : replacement.id,
      );
      expect(pane.result.current.usernames[bot.username]).toBe(
        refused ? undefined : replacement.id,
      );
      expect(
        (await account.readSavedProfiles({ ids: [bot.id], usernames: [] }))
          .profiles[bot.id]?.id,
      ).toBe(bot.id);
    } finally {
      deliver.resolve();
      await account.close();
    }
  },
);

test("a committed alias owns online and cold mentions while displaced bodies remain readable by ID", async () => {
  const replacement = { ...bot, id: "n".repeat(26), firstName: "New owner" };
  let aliasA = known.id;
  const { open, exact } = nativeBoundary([known], (owner, { id }) =>
    owner === "a".repeat(26) ? id === aliasA : id === known.id,
  );
  const [account, other] = await Promise.all([open("a"), open("b")]);
  const lookup = {
    ids: [],
    usernames: [bot.username],
    mentions: [bot.username],
  };
  const read = { ids: [], usernames: lookup.usernames };
  const signed = vi
    .spyOn(UsersApi.prototype, "getUsersByUsernamesRaw")
    .mockImplementationOnce(async () => {
      aliasA = replacement.id;
      return wire([replacement]);
    })
    .mockResolvedValueOnce(wire([]))
    .mockResolvedValueOnce(wire([]));
  const delivered = deferred();
  const omission = deferred();
  const saved = account.readSavedProfiles;
  const calls = vi
    .spyOn(account, "readSavedProfiles")
    .mockImplementation(async (query) => {
      const rows = await saved(query);
      if (calls.mock.calls.length === 2) delivered.resolve();
      if (calls.mock.calls.length === 4) omission.resolve();
      return rows;
    });
  const sessionIssue = vi.fn();
  const mount = (connection: Account) =>
    renderHook(() =>
      useWorkspaceProfiles(connection, lookup, true, sessionIssue),
    );
  const pane = mount(account);
  try {
    await act(() => delivered.promise);
    expect((await saved(read)).usernames).toEqual({
      [bot.username]: replacement.id,
    });
    expect(
      (await saved({ ids: [bot.id, replacement.id], usernames: [] })).profiles,
    ).toMatchObject({
      [bot.id]: { username: bot.username },
      [replacement.id]: { username: bot.username, firstName: "New owner" },
    });
    expect(pane.result.current.mentionUsernames).toEqual({
      [bot.username]: replacement.id,
    });
    expect(calls.mock.calls.map(([query]) => query)).toEqual([read, read]);
    const omitted = mount(account);
    try {
      await act(() => omission.promise);
      expect(calls).toHaveBeenCalledTimes(4);
      expect(omitted.result.current.mentionUsernames).toEqual({
        [bot.username]: replacement.id,
      });
    } finally {
      omitted.unmount();
    }
    const reopened = await open("a");
    aliasA = "";
    exact.mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 403 })),
    );
    await account.refreshVisiblePerson(replacement.id);
    const cold = renderHook(() =>
      useWorkspaceProfiles(
        reopened,
        { ...lookup, ids: [bot.id] },
        false,
        sessionIssue,
      ),
    );
    try {
      await vi.waitFor(() =>
        expect(cold.result.current.profiles[bot.id]).toBeDefined(),
      );
      expect(cold.result.current.mentionUsernames).toEqual({});
    } finally {
      cold.unmount();
      await reopened.close();
    }
    const separate = mount(other);
    try {
      await vi.waitFor(() =>
        expect(separate.result.current.mentionUsernames).toEqual({
          [bot.username]: bot.id,
        }),
      );
      expect(signed).toHaveBeenCalledTimes(3);
      expect(exact).toHaveBeenCalledOnce();
    } finally {
      separate.unmount();
    }
  } finally {
    pane.unmount();
    await Promise.all([account.close(), other.close()]);
  }
});

test.each([
  [undefined, true],
  [-9, true],
  [0, true],
  [9, true],
  [9, false],
] as const)(
  "a signed restored profile replaces the prior interval's avatar at revision %s, held reply %s",
  async (lastPictureUpdate, held) => {
    const { open, exact, holdPublication } = nativeBoundary();
    const account = await open("a");
    const avatar = avatarsFor(account);
    const card = await ready(account);
    const release = vi.fn();
    let created = 0;
    const images = vi
      .spyOn(account, "prepareProfileImage")
      .mockImplementation(async () => {
        const url = `ummka-image://localhost/authority-${++created}`;
        return { url, weight: 4, release: () => release(url) };
      });
    const unwatch = avatar.watch(known, vi.fn());
    avatar.setOnline(true);
    const refused = deferred();
    const deliverRefusal = deferred();
    let denial: Promise<ChannelProfile | null> | undefined;
    try {
      await vi.waitFor(() =>
        expect(avatar.snapshot(known)).toBe(
          "ummka-image://localhost/authority-1",
        ),
      );
      if (held)
        holdPublication(async () => {
          refused.resolve();
          await deliverRefusal.promise;
        });
      exact.mockRejectedValueOnce(
        new ResponseError(new Response(null, { status: 403 })),
      );
      denial = account.refreshVisiblePerson(bot.id);
      await (held ? refused.promise : denial);
      exact.mockResolvedValueOnce(
        wire<User>({
          ...bot,
          lastPictureUpdate,
          updateAt: 100,
        }),
      );
      const restored = await account.refreshVisiblePerson(bot.id);
      if (!restored) throw Error("The new grant did not restore the card");
      expect(restored.lastPictureUpdate).toBe(lastPictureUpdate ?? null);
      expect(card.getSnapshot().value).toBe(restored);
      deliverRefusal.resolve();
      await denial;
      expect(release).toHaveBeenCalledWith(
        "ummka-image://localhost/authority-1",
      );
      expect(avatar.snapshot(restored)).not.toBe(
        "ummka-image://localhost/authority-1",
      );
      avatar.project(known);
      const stopStaleView = avatar.watch(known, vi.fn());
      stopStaleView();
      if (lastPictureUpdate !== undefined && lastPictureUpdate > 0) {
        await vi.waitFor(() =>
          expect(images.mock.calls.at(-1)?.[0].lastPictureUpdate).toBe(
            lastPictureUpdate,
          ),
        );
      } else {
        expect(images).toHaveBeenCalledOnce();
        expect(avatar.snapshot(restored)).toBeUndefined();
      }
    } finally {
      deliverRefusal.resolve();
      await Promise.allSettled([denial]);
      unwatch();
      card.close();
      await account.close();
    }
  },
);

test.each([false, true])(
  "a saved username stays refused under cache pressure (first read held: %s)",
  async (held) => {
    const { open, exact, holdSavedRead } = nativeBoundary();
    const account = await open("a");
    const names = vi
      .spyOn(UsersApi.prototype, "getUsersByUsernamesRaw")
      .mockResolvedValue(wire([bot]));
    const rows = new Map(
      Array.from({ length: 385 }, (_, index) => {
        const id = `n${index.toString().padStart(25, "0")}`;
        return [
          id,
          { id, username: `neighbor-${index}`, updateAt: index + 10 },
        ] as const;
      }),
    );
    vi.spyOn(UsersApi.prototype, "getUsersByIdsRaw").mockImplementation(
      async ({ requestBody }) =>
        wire(
          requestBody.map((id) => {
            const row = rows.get(id);
            if (!row) throw Error("Unexpected profile ID in fixture batch");
            return row;
          }),
        ),
    );
    const query = { ids: [], usernames: [bot.username] };
    const issues = vi.fn();
    const started = deferred(),
      release = deferred();
    if (held)
      holdSavedRead(async () => {
        started.resolve();
        await release.promise;
      });
    const pane = renderHook(() =>
      useWorkspaceProfiles(account, query, !held, issues),
    );
    try {
      if (held) await started.promise;
      else
        await vi.waitFor(() => {
          expect(names).toHaveBeenCalledOnce();
          expect(pane.result.current.usernames).toEqual({
            [bot.username]: bot.id,
          });
        });
      exact.mockRejectedValueOnce(
        new ResponseError(new Response(null, { status: 403 })),
      );
      await act(async () =>
        expect(await account.refreshVisiblePerson(bot.id)).toBeNull(),
      );
      expect(pane.result.current).toEqual({ profiles: {}, usernames: {} });
      await act(async () => {
        const refreshed = await account.refreshSavedProfiles({
          ids: [...rows.keys()],
          usernames: [],
        });
        expect(refreshed).toHaveLength(rows.size);
      });
      if (held) {
        expect(authorsFor(account).knows(bot.id)).toBe(false);
        await act(async () => release.resolve());
      }
      expect(await account.readSavedProfiles(requested)).toEqual({
        ownershipRevision: expect.stringMatching(/^\d+$/u),
        profiles: {},
        usernames: {},
      });
      expect(pane.result.current).toEqual({ profiles: {}, usernames: {} });
    } finally {
      release.resolve();
      pane.unmount();
      await account.close();
    }
  },
);

test.each([100, 300])(
  "the latest signed profile replaces the whole open card and avatar at updateAt %s",
  async (updateAt) => {
    const { open, exact, holdPublication } = nativeBoundary();
    const account = await open("a");
    const avatar = avatarsFor(account);
    const card = await ready(account);
    const held = deferred();
    const deliver = deferred();
    const revoked = vi.fn();
    const url = "ummka-image://localhost/previous-portrait";
    const images = vi
      .spyOn(account, "prepareProfileImage")
      .mockResolvedValue({ url, weight: 4, release: () => revoked(url) });
    const stop = avatar.watch(known, vi.fn());
    avatar.setOnline(true);
    let earlier: Promise<ChannelProfile | null> | undefined;
    try {
      await vi.waitFor(() =>
        expect(avatar.snapshot(known)).toBe(
          "ummka-image://localhost/previous-portrait",
        ),
      );
      holdPublication(async () => {
        held.resolve();
        await deliver.promise;
      });
      exact.mockResolvedValueOnce(
        wire<User>({ ...bot, updateAt: 300, username: "stale-alias" }),
      );
      earlier = account.refreshVisiblePerson(bot.id);
      await held.promise;
      const newRow = {
        ...bot,
        username: "current-alias",
        firstName: "Current",
        position: "New position",
        botDescription: undefined,
        lastPictureUpdate: 0,
        updateAt,
      };
      exact.mockResolvedValueOnce(wire<User>(newRow));
      const latest = await account.refreshVisiblePerson(bot.id);
      expect(latest).toEqual({
        ...channelProfile(newRow),
        nameObservation: expect.any(String),
      });
      deliver.resolve();
      await expect(earlier).resolves.toEqual(latest);
      expect(card.getSnapshot().value).toBe(latest);
      expect(
        await account.readSavedProfiles({
          ids: [bot.id],
          usernames: [bot.username, "stale-alias", "current-alias"],
        }),
      ).toEqual({
        ownershipRevision: expect.stringMatching(/^\d+$/u),
        profiles: { [bot.id]: latest },
        usernames: { "current-alias": bot.id },
      });
      expect(revoked).toHaveBeenCalledWith(
        "ummka-image://localhost/previous-portrait",
      );
      avatar.project(known);
      if (!latest) throw Error("Missing confirmed profile");
      expect(avatar.snapshot(latest)).toBeUndefined();
      expect(images).toHaveBeenCalledOnce();
    } finally {
      deliver.resolve();
      await Promise.allSettled([earlier]);
      stop();
      card.close();
      await account.close();
    }
  },
);

test("a partial username response preserves an open saved card without confirming it", async () => {
  const { open } = nativeBoundary();
  const account = await open("a");
  const card = present(account, false);
  const usernameBatch = vi
    .spyOn(UsersApi.prototype, "getUsersByUsernamesRaw")
    .mockResolvedValue(wire([{ id: bot.id, username: bot.username }]));
  try {
    await vi.waitFor(() =>
      expect(card.getSnapshot()).toEqual({ status: "offline", value: known }),
    );
    const query = { ids: [], usernames: [bot.username] };
    await expect(account.refreshSavedProfiles(query)).resolves.toEqual([]);
    expect(usernameBatch).toHaveBeenCalledOnce();
    expect(
      (await account.readSavedProfiles(requested)).profiles[bot.id],
    ).toEqual(known);
    expect(card.getSnapshot()).toEqual({ status: "offline", value: known });

    const confirmed = await account.refreshVisiblePerson(bot.id);
    expect(confirmed).toEqual(signed(known));
    await expect(account.refreshSavedProfiles(query)).resolves.toEqual([
      confirmed,
    ]);
    expect(usernameBatch).toHaveBeenCalledTimes(2);
    expect(card.getSnapshot()).toEqual({ status: "offline", value: confirmed });
  } finally {
    card.close();
    await account.close();
  }
});

test("an inconclusive exact read cannot hide a retained migrated profile", async () => {
  const { open, exact } = nativeBoundary();
  exact.mockResolvedValue(wire({ id: bot.id, username: bot.username }));
  const account = await open("a");
  const card = present(account, true);
  try {
    await vi.waitFor(() =>
      expect(card.getSnapshot()).toEqual({ status: "network", value: known }),
    );
    expect((await account.readSavedProfiles(requested)).profiles[bot.id]).toBe(
      known,
    );
    await expect(
      account.readConversationRecipient({ kind: "user-id", id: bot.id }),
    ).rejects.toThrow("did not confirm");
    expect(card.getSnapshot().value).toBe(known);
    expect(exact).toHaveBeenCalledTimes(2);
  } finally {
    card.close();
    await account.close();
  }
});

test("evicting a dormant profile cannot let an older committed receipt revive its old fields", async () => {
  const { open, exact, holdPublication } = nativeBoundary();
  const account = await open("a");
  const held = deferred();
  const release = deferred();
  const store = authorsFor(account);
  const old = { ...bot, botDescription: "Older committed response" };
  const current = { ...bot, botDescription: "Latest committed response" };
  holdPublication(async () => {
    held.resolve();
    await release.promise;
  });
  exact.mockResolvedValueOnce(wire(old));
  const earlier = account.refreshVisiblePerson(bot.id);
  try {
    await held.promise;
    exact.mockResolvedValueOnce(wire(current));
    expect(await account.refreshVisiblePerson(bot.id)).toEqual(
      signed(channelProfile(current)),
    );
    const ids = Array.from(
      { length: 384 },
      (_, index) => `d${String(index).padStart(25, "0")}`,
    );
    vi.spyOn(UsersApi.prototype, "getUsersByIdsRaw").mockImplementation(
      async ({ requestBody }) =>
        wire(
          requestBody.map((id) => ({
            id,
            username: `person-${id}`,
            updateAt: 1,
          })),
        ),
    );
    await account.refreshSavedProfiles({ ids, usernames: [] });
    expect(store.knows(bot.id)).toBe(false);
    release.resolve();
    const [result] = await Promise.allSettled([earlier]);
    expect(store.knows(bot.id)).toBe(false);
    expect(result).toEqual({
      status: "rejected",
      reason: expect.any(TypeError),
    });
    const card = present(account, false);
    try {
      await vi.waitFor(() =>
        expect(card.getSnapshot()).toEqual({
          status: "offline",
          value: signed(channelProfile(current)),
        }),
      );
    } finally {
      card.close();
    }
  } finally {
    release.resolve();
    await Promise.allSettled([earlier]);
    await account.close();
  }
});

test("a delayed saved miss cannot clear a signed profile accepted while the read was active", async () => {
  const { open, exact, holdSavedRead } = nativeBoundary([]);
  const account = await open("a");
  const signedReached = deferred();
  const deliverSigned = deferred();
  const savedMiss = deferred();
  const deliverSaved = deferred();
  exact.mockImplementationOnce(async () => {
    signedReached.resolve();
    await deliverSigned.promise;
    return wire(bot);
  });
  const request = account.refreshVisiblePerson(bot.id);
  let cached: ReturnType<typeof present> | undefined;
  let openView: ReturnType<typeof present> | undefined;
  try {
    await signedReached.promise;
    holdSavedRead(async () => {
      savedMiss.resolve();
      await deliverSaved.promise;
    });
    cached = present(account, false);
    await savedMiss.promise;
    deliverSigned.resolve();
    const accepted = await request;
    expect(accepted).toEqual(signed(known));
    openView = present(account, false);
    expect(openView.getSnapshot()).toEqual({
      status: "offline",
      value: accepted,
    });
    deliverSaved.resolve();
    await vi.waitFor(() =>
      expect(cached?.getSnapshot().status).toBe("offline"),
    );
    expect(cached.getSnapshot().value).toBe(accepted);
    expect(openView.getSnapshot().value).toBe(accepted);
    expect(exact).toHaveBeenCalledOnce();
  } finally {
    deliverSaved.resolve();
    deliverSigned.resolve();
    await Promise.allSettled([request]);
    cached?.close();
    openView?.close();
    await account.close();
  }
});

test("a later saved read still clears a profile removed by a confirmed refusal in another connection", async () => {
  const { open, exact } = nativeBoundary();
  const account = await open("a");
  const otherWindow = await open("a");
  const card = await ready(account);
  const sessionIssue = vi.fn();
  exact.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 403 })),
  );
  try {
    await expect(otherWindow.refreshVisiblePerson(bot.id)).resolves.toBeNull();
    expect(await account.readSavedProfiles(requested)).toEqual({
      ownershipRevision: expect.stringMatching(/^\d+$/u),
      profiles: {},
      usernames: {},
    });
    const pane = renderHook(() =>
      useWorkspaceProfiles(
        account,
        { ids: [bot.id], usernames: [] },
        false,
        sessionIssue,
      ),
    );
    try {
      await vi.waitFor(() => expect(card.getSnapshot().value).toBeNull());
      expect(pane.result.current.profiles).toEqual({});
      expect(exact).toHaveBeenCalledTimes(2);
    } finally {
      pane.unmount();
    }
  } finally {
    card.close();
    await otherWindow.close();
    await account.close();
  }
});
