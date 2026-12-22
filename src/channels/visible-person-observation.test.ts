import { waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import {
  Configuration,
  ResponseError,
  UsersApi,
} from "../../vendor/mattermost/index.js";
import {
  type ChannelProfile,
  channelProfile,
} from "../mattermost/channel-profiles.ts";
import { readConversationRecipient } from "../mattermost/link-recipient.ts";
import type { SavedProfiles } from "../mattermost/native-rest.ts";
import { observeVisiblePerson } from "./visible-person-observation.ts";
import { authorsFor } from "./warm-author-profiles.ts";

type Account = Parameters<typeof observeVisiblePerson>[0];
const first = person("a", "alex-first");
const second = person("b", "alex-second");
const otherAccountPerson = person("a", "alex-another-account");

function person(id: string, username: string) {
  return channelProfile({
    id: id.repeat(26),
    username,
    firstName: "Alex",
    lastName: "Example",
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function fixture(known: ChannelProfile[] = []) {
  const login = new AbortController();
  const source = new AbortController();
  const readSavedProfiles = vi
    .fn<Account["readSavedProfiles"]>()
    .mockResolvedValue({
      profiles: Object.fromEntries(known.map((row) => [row.id, row])),
      usernames: {},
    });
  const refreshVisiblePerson = vi.fn<Account["refreshVisiblePerson"]>();
  const account = {
    lifetime: login.signal,
    readSavedProfiles,
    refreshVisiblePerson,
  };
  return {
    account,
    login,
    source,
    open: (profile: ChannelProfile, online = true) =>
      observeVisiblePerson(account, profile.id, source.signal, online),
  };
}

function publishBatch(account: Account, rows: ChannelProfile[]) {
  const ids = rows.map((row) => row.id);
  const read = authorsFor(account).begin(ids);
  read.publish(ids, (id) => rows.find((row) => row.id === id), "server");
  read.stop();
}

test("a failed username confirmation keeps cached details hidden until retry succeeds", async () => {
  const { account, source } = fixture();
  const read = authorsFor(account).begin([first.id]);
  read.publish([first.id], () => first, "saved");
  read.stop();
  account.refreshVisiblePerson
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(first);
  const card = observeVisiblePerson(
    account,
    first.id,
    source.signal,
    true,
    first.username,
  );
  expect(card.getSnapshot().value).toBeNull();
  await waitFor(() =>
    expect(card.getSnapshot()).toEqual({ status: "network", value: null }),
  );
  await card.retry(true);
  expect(card.getSnapshot()).toEqual({ status: "ready", value: first });
  source.abort();
});

test("uses the current account's known profile immediately and refreshes exactly the selected ID", async () => {
  const { account, open } = fixture();
  publishBatch(account, [first, second]);
  const changed = { ...second, username: "alex-renamed" };
  const exact = deferred<ChannelProfile>();
  account.refreshVisiblePerson.mockReturnValue(exact.promise);
  const view = open(second);
  expect(view.getSnapshot()).toEqual({ status: "refreshing", value: second });
  expect(account.readSavedProfiles).not.toHaveBeenCalled();
  expect(account.refreshVisiblePerson).toHaveBeenCalledExactlyOnceWith(
    second.id,
    expect.any(AbortSignal),
  );
  exact.resolve(changed);
  await waitFor(() =>
    expect(view.getSnapshot()).toEqual({ status: "ready", value: changed }),
  );
  view.close();
});

test("exact read applies full-name privacy at the same user version", async () => {
  const cached = { ...first, updateAt: 10, nameObservation: "10" };
  const redacted = {
    ...channelProfile({ id: first.id, username: first.username, updateAt: 10 }),
    nameObservation: "11",
  };
  const { account, open } = fixture([cached]);
  account.refreshVisiblePerson.mockResolvedValue(redacted);
  const old = authorsFor(account).begin([first.id]);
  const view = open(first);
  await waitFor(() => expect(view.getSnapshot().status).toBe("ready"));
  expect(view.getSnapshot().value).toEqual(redacted);
  old.publish([first.id], () => cached, "server");
  old.publish([first.id], () => cached, "saved");
  old.stop();
  const reloaded = authorsFor(account).begin([first.id]);
  reloaded.publish([first.id], () => ({ ...cached, updateAt: 11 }), "saved");
  reloaded.stop();
  view.close();
  const reopened = open(first, false);
  expect(reopened.getSnapshot()).toEqual({
    status: "offline",
    value: redacted,
  });
  reopened.close();
});

test("ignores a previous person and previous account after a new selection and reverse delivery", async () => {
  const old = fixture([first, second]);
  const current = fixture([otherAccountPerson]);
  const outcomes = [deferred<ChannelProfile>(), deferred<ChannelProfile>()];
  old.account.refreshVisiblePerson
    .mockReturnValueOnce(outcomes[0].promise)
    .mockReturnValueOnce(outcomes[1].promise);
  const firstView = old.open(first);
  await waitFor(() => expect(firstView.getSnapshot().value).toBe(first));
  firstView.close();
  const secondView = old.open(second);
  await waitFor(() => expect(secondView.getSnapshot().value).toBe(second));

  old.login.abort("account changed");
  current.account.refreshVisiblePerson.mockResolvedValue(otherAccountPerson);
  const currentView = current.open(otherAccountPerson);
  await waitFor(() =>
    expect(currentView.getSnapshot()).toEqual({
      status: "ready",
      value: otherAccountPerson,
    }),
  );
  outcomes[1].resolve({ ...second, position: "Late second" });
  outcomes[0].resolve({ ...first, position: "Late first" });
  await Promise.all(outcomes.map((result) => result.promise));
  expect(firstView.getSnapshot()).toEqual({ status: "closed", value: null });
  expect(secondView.getSnapshot()).toEqual({ status: "closed", value: null });
  expect(currentView.getSnapshot().value).toBe(otherAccountPerson);
  expect(
    old.account.refreshVisiblePerson.mock.calls.every(
      ([, signal]) => signal?.aborted,
    ),
  ).toBe(true);
  expect(authorsFor(old.account).select([first.id, second.id])()).toEqual(
    new Map([
      [first.id, null],
      [second.id, null],
    ]),
  );
  currentView.close();
});

test("offline returns known contents and a cold failure admits only an explicit read retry", async () => {
  const warm = fixture([first]);
  const offline = warm.open(first, false);
  await waitFor(() =>
    expect(offline.getSnapshot()).toEqual({ status: "offline", value: first }),
  );
  expect(warm.account.refreshVisiblePerson).not.toHaveBeenCalled();
  offline.close();

  const cold = fixture();
  cold.account.refreshVisiblePerson
    .mockRejectedValueOnce(new TypeError("disconnected"))
    .mockResolvedValueOnce(second);
  const view = cold.open(second);
  await waitFor(() =>
    expect(view.getSnapshot()).toEqual({ status: "network", value: null }),
  );
  expect(cold.account.refreshVisiblePerson).toHaveBeenCalledTimes(1);
  await view.retry(true);
  expect(view.getSnapshot()).toEqual({ status: "ready", value: second });
  expect(cold.account.refreshVisiblePerson).toHaveBeenCalledTimes(2);
  view.close();
});

test("transient errors preserve known details and the retry runs one exact request", async () => {
  const { account, open } = fixture([first]);
  const delayed = deferred<ChannelProfile>();
  account.refreshVisiblePerson
    .mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 503 })),
    )
    .mockReturnValueOnce(delayed.promise);
  const view = open(first);
  await waitFor(() =>
    expect(view.getSnapshot()).toEqual({ status: "network", value: first }),
  );
  const retry = view.retry(true);
  await view.retry(true);
  expect(account.refreshVisiblePerson).toHaveBeenCalledTimes(2);
  delayed.resolve(first);
  await retry;
  expect(view.getSnapshot()).toEqual({ status: "ready", value: first });
  view.close();
});

test("remembering the exact profile can fail independently of reading it from the server", async () => {
  const { account, open } = fixture([first]);
  const accepted = { ...first, firstName: "", lastName: "" };
  account.refreshVisiblePerson
    .mockRejectedValueOnce("history_storage_unavailable")
    .mockResolvedValueOnce(accepted);
  const view = open(first);
  await waitFor(() =>
    expect(view.getSnapshot()).toEqual({ status: "storage", value: first }),
  );
  await view.retry(true);
  expect(view.getSnapshot()).toEqual({ status: "ready", value: accepted });
  view.close();
});

test("authoritative absence clears warm details and prevents a held SQLite read from restoring them", async () => {
  const { account, open } = fixture();
  const held = deferred<SavedProfiles>();
  account.readSavedProfiles.mockReturnValueOnce(held.promise);
  const older = open(first, false);
  publishBatch(account, [first, second]);
  account.refreshVisiblePerson.mockResolvedValue(null);
  const confirming = open(first);
  expect(confirming.getSnapshot().value).toBe(first);
  await waitFor(() =>
    expect(confirming.getSnapshot()).toEqual({
      status: "forbidden",
      value: null,
    }),
  );
  held.resolve({ profiles: { [first.id]: first }, usernames: {} });
  await held.promise;
  expect(older.getSnapshot()).toEqual({ status: "forbidden", value: null });
  expect(authorsFor(account).select([second.id])().get(second.id)).toBe(second);
  confirming.close();
  older.close();
  const reopened = open(first, false);
  expect(reopened.getSnapshot()).toEqual({ status: "forbidden", value: null });
  expect(account.readSavedProfiles).toHaveBeenCalledOnce();
  reopened.close();
});

test("a later same-ID refusal wins even if an earlier signed success arrives last", async () => {
  const { account, open } = fixture();
  publishBatch(account, [first]);
  const slow = deferred<ChannelProfile>();
  const denied = deferred<null>();
  account.refreshVisiblePerson
    .mockReturnValueOnce(slow.promise)
    .mockReturnValueOnce(denied.promise);
  const earlier = open(first);
  const later = open(first);
  denied.resolve(null);
  await waitFor(() =>
    expect(later.getSnapshot()).toEqual({ status: "forbidden", value: null }),
  );
  slow.resolve({ ...first, position: "Old saved data" });
  await slow.promise;
  expect(earlier.getSnapshot()).toEqual({ status: "forbidden", value: null });
  expect(later.getSnapshot()).toEqual({ status: "forbidden", value: null });
  expect(authorsFor(account).select([first.id])().get(first.id)).toBeNull();
  earlier.close();
  later.close();
});

test.each([403, 404])(
  "exact signed HTTP %s never shows an older profile again",
  async (status) => {
    const { account, open } = fixture([first]);
    const fetchApi = vi.fn<typeof fetch>(async () =>
      Response.json({ id: "hidden-user" }, { status }),
    );
    const users = new UsersApi(
      new Configuration({
        basePath: "https://example.test/mattermost",
        accessToken: "profile-fixture",
        fetchApi,
      }),
    );
    account.refreshVisiblePerson.mockImplementation((id, signal) =>
      readConversationRecipient(
        users,
        { kind: "user-id", id },
        account.readSavedProfiles,
        signal,
      ),
    );
    const view = open(first);
    await waitFor(() =>
      expect(view.getSnapshot()).toEqual({ status: "forbidden", value: null }),
    );
    expect(fetchApi).toHaveBeenCalledExactlyOnceWith(
      `https://example.test/mattermost/api/v4/users/${first.id}`,
      expect.objectContaining({ method: "GET" }),
    );
    view.close();
  },
);

test("revoked post access immediately closes a visible profile even when its GET can succeed", async () => {
  const { account, source, open } = fixture([first]);
  const exact = deferred<ChannelProfile>();
  account.refreshVisiblePerson.mockReturnValue(exact.promise);
  const view = open(first);
  const values: unknown[] = [];
  view.subscribe(() => values.push(view.getSnapshot()));
  await waitFor(() => expect(view.getSnapshot().value).toBe(first));
  source.abort("post no longer accessible");
  expect(view.getSnapshot()).toEqual({ status: "closed", value: null });
  const liveNotifications = values.length;
  exact.resolve({ ...first, position: "Must not publish" });
  await exact.promise;
  expect(values.length).toBe(liveNotifications);
  await view.retry(true);
  expect(account.refreshVisiblePerson).toHaveBeenCalledTimes(1);
});

test("an already retired account and a malformed ID perform no reads", () => {
  const { account, open, login } = fixture();
  login.abort("closed before opening");
  const view = open(first);
  expect(view.getSnapshot()).toEqual({ status: "closed", value: null });
  expect(() => open({ ...first, id: "not-an-id" })).toThrow(TypeError);
  expect(account.readSavedProfiles).not.toHaveBeenCalled();
  expect(account.refreshVisiblePerson).not.toHaveBeenCalled();
});

test.each(["clear", "deny"] as const)(
  "a versionless batch cannot hide the confirmed exact %s in either completion order",
  async (outcome) => {
    for (const partialFirst of [true, false]) {
      const bot = {
        ...first,
        isBot: true,
        updateAt: 10,
        botDescription: "Cached",
      };
      const change =
        outcome === "deny"
          ? null
          : { ...bot, botDescription: undefined, nameObservation: "31" };
      const { account, open } = fixture([bot]);
      publishBatch(account, [bot]);
      const exact = deferred<ChannelProfile | null>();
      account.refreshVisiblePerson.mockReturnValue(exact.promise);
      const card = open(bot);
      expect(card.getSnapshot()).toEqual({ status: "refreshing", value: bot });
      const batch = authorsFor(account).begin([bot.id]);
      const publishPartial = () => {
        batch.publish([bot.id], () => ({ ...bot, updateAt: null }), "server");
        batch.stop();
      };
      if (partialFirst) publishPartial();
      exact.resolve(change);
      const settled = {
        status: outcome === "deny" ? "forbidden" : "ready",
        value: change,
      };
      await waitFor(() => expect(card.getSnapshot()).toEqual(settled));
      if (!partialFirst) publishPartial();
      expect(card.getSnapshot()).toEqual(settled);
      card.close();
      const offline = open(bot, false);
      expect(offline.getSnapshot()).toEqual({
        status: outcome === "deny" ? "forbidden" : "offline",
        value: change,
      });
      offline.close();
    }
  },
);
