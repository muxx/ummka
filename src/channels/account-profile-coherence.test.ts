import { invoke } from "@tauri-apps/api/core";
import { afterEach, expect, test, vi } from "vitest";
import {
  ResponseError,
  type User,
  UsersApi,
} from "../../vendor/mattermost/index.js";
import {
  type ChannelProfile,
  channelProfile,
} from "../mattermost/channel-profiles.ts";
import { openAccountRestConnection } from "../mattermost/native-rest.ts";
import { avatarsFor } from "./profile-avatar-store.ts";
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

function nativeBoundary() {
  const accounts = new Map<number, ChannelProfile[]>();
  const reserved = new Map<number, string[]>();
  let resources = 0;
  let delay: (() => Promise<void>) | undefined;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "open_rest_connection") {
      accounts.set(++resources, [known]);
      return resources;
    }
    const { rid, ids, exactId, profiles, load, query } = args as {
      rid: number;
      ids?: string[];
      exactId?: string;
      profiles: ChannelProfile[];
      load: number;
      query: typeof requested;
    };
    const existing = accounts.get(rid) ?? [];
    if (command === "read_saved_profiles") {
      const matches = existing.filter(
        ({ id, username }) =>
          query.ids.includes(id) || query.usernames.includes(username),
      );
      return {
        profiles: Object.fromEntries(matches.map((p) => [p.id, p])),
        usernames: Object.fromEntries(
          matches
            .filter((p) => query.usernames.includes(p.username))
            .map((p) => [p.username, p.id]),
        ),
      };
    }
    if (command === "begin_channel_profile_load") {
      reserved.set(++resources, exactId ? [exactId] : (ids ?? []));
      return resources;
    }
    if (command === "store_channel_profiles") {
      const scope = reserved.get(load) ?? [];
      reserved.delete(load);
      accounts.set(rid, [
        ...existing.filter(({ id }) => !scope.includes(id)),
        ...profiles,
      ]);
      const paused = delay;
      delay = undefined;
      await paused?.();
      return profiles;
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
    expect(changed).toHaveBeenCalledExactlyOnceWith(bot.id, known);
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

test("a complete ID batch forgets the warm avatar and profile only for its account", async () => {
  const { open } = nativeBoundary();
  const [first, second] = await Promise.all([open("a"), open("b")]);
  const [firstView, secondView] = await Promise.all([
    ready(first),
    ready(second),
  ]);
  const revoke = vi.fn();
  let images = 0;
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = () => `blob:profile-${++images}`;
      static revokeObjectURL = revoke;
    },
  );
  vi.stubGlobal("Image", function syntheticImage() {
    const image = document.createElement("img");
    image.decode = async () => {};
    return image;
  });
  try {
    for (const account of [first, second])
      vi.spyOn(account, "readProfileImage").mockResolvedValue(
        new Blob(["synthetic portrait"]),
      );
    const [left, right] = [avatarsFor(first), avatarsFor(second)];
    left.setOnline(true);
    right.setOnline(true);
    const unsubscribe = [
      left.watch(known, vi.fn()),
      right.watch(known, vi.fn()),
    ];
    await vi.waitFor(() =>
      expect([left.snapshot(known), right.snapshot(known)]).toEqual([
        "blob:profile-1",
        "blob:profile-2",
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
      .mockResolvedValue(wire([]));
    await first.refreshSavedProfiles({ ids: [bot.id, bot.id], usernames: [] });
    expect(batch).toHaveBeenCalledOnce();
    expect(firstView.getSnapshot()).toEqual({
      status: "forbidden",
      value: null,
    });
    expect(secondView.getSnapshot().value?.botDescription).toBe(
      bot.botDescription,
    );
    expect(left.snapshot(known)).toBeUndefined();
    expect(right.snapshot(known)).toBe("blob:profile-2");
    expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:profile-1");
    batch.mockResolvedValueOnce(wire([bot]));
    await first.refreshSavedProfiles({ ids: [bot.id], usernames: [] });
    await vi.waitFor(() => expect(left.snapshot(known)).toBe("blob:profile-3"));
    expect(firstView.getSnapshot().value?.botDescription).toBe(
      bot.botDescription,
    );
    expect(right.snapshot(known)).toBe("blob:profile-2");
    for (const stop of unsubscribe) stop();
  } finally {
    firstView.close();
    secondView.close();
    await Promise.all([first.close(), second.close()]);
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
      channelProfile(latest),
    );
  } finally {
    deliver.resolve();
    card.close();
    await account.close();
  }
});
