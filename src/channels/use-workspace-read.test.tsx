import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import {
  type SavedWorkspaceSettings,
  sidebarPreferences,
  workspaceServerPolicy,
} from "../mattermost/workspace-preferences.ts";
import { useAccountPolicy, useWorkspaceRead } from "./use-workspace-read.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function snapshot(collapsedThreads: string, enabled: boolean, synced = false) {
  return {
    server: workspaceServerPolicy({ CollapsedThreads: collapsedThreads }, {}),
    preferences: {
      ...sidebarPreferences("u".repeat(26), []),
      collapsedThreads: enabled,
    },
    syncedDraftsAllowed: synced,
  };
}

function signedAccount(saved: SavedWorkspaceSettings) {
  const listeners = new Set<() => void>();
  const release = vi.fn((changed: () => void) => listeners.delete(changed));
  return {
    // Even the same RID in another wrapper is a different owner.
    rid: 17,
    readWorkspaceSettings: vi
      .fn<() => Promise<SavedWorkspaceSettings>>()
      .mockResolvedValue(saved),
    refreshWorkspaceServerPolicy: vi
      .fn<(_signal: AbortSignal) => Promise<boolean>>()
      .mockResolvedValue(true),
    subscribeToWorkspacePreferences: vi.fn((changed: () => void) => {
      listeners.add(changed);
      return () => {
        release(changed);
      };
    }),
    changed: () => {
      for (const listener of listeners) listener();
    },
    release,
  };
}

test("a preference write publishes a whole snapshot without restarting an active server refresh", async () => {
  const initial = snapshot("default_off", false);
  const local = snapshot("disabled", true, true);
  const latest = snapshot("default_on", false, true);
  const finished = deferred<boolean>();
  const former = deferred<SavedWorkspaceSettings>();
  const account = signedAccount(initial);
  account.refreshWorkspaceServerPolicy.mockReturnValue(finished.promise);
  const { result } = renderHook(() => useAccountPolicy(account, true));
  await waitFor(() => expect(result.current.server.status).toBe("refreshing"));
  expect(account.readWorkspaceSettings).toHaveBeenCalledOnce();
  expect(account.refreshWorkspaceServerPolicy).toHaveBeenCalledOnce();
  const signal = account.refreshWorkspaceServerPolicy.mock.calls[0][0];

  account.readWorkspaceSettings.mockResolvedValueOnce(local);
  act(account.changed);
  await waitFor(() => expect(result.current.user).toBe(local.preferences));
  expect(result.current.server.value).toEqual({
    ...local.server,
    syncedDraftsAllowed: true,
  });
  expect(result.current.server.status).toBe("refreshing");
  expect(signal.aborted).toBe(false);

  account.readWorkspaceSettings.mockReturnValueOnce(former.promise);
  await act(async () => finished.resolve(true));
  expect(account.readWorkspaceSettings).toHaveBeenCalledTimes(3);
  account.readWorkspaceSettings.mockResolvedValueOnce(latest);
  act(account.changed);
  await waitFor(() => expect(result.current.user).toBe(latest.preferences));
  const latestServer = result.current.server.value;
  expect(latestServer?.collapsedThreads).toBe("default_on");
  await act(async () => former.resolve(local));
  expect(result.current.server).toEqual({
    value: latestServer,
    status: "ready",
  });
  expect(result.current.server.value).toBe(latestServer);
  expect(result.current.user).toBe(latest.preferences);
  expect(account.readWorkspaceSettings).toHaveBeenCalledTimes(4);
  expect(account.refreshWorkspaceServerPolicy).toHaveBeenCalledOnce();
});

test("a signed refresh confirms the same policy again while preference reads keep its confirmation", async () => {
  const saved = snapshot("always_on", true);
  const account = signedAccount(saved);
  const { result } = renderHook(() => useAccountPolicy(account, true));
  await waitFor(() =>
    expect(result.current.confirmedServerPolicy).toBeDefined(),
  );
  const previous = result.current.confirmedServerPolicy;
  await act(async () => account.changed());
  expect(result.current.confirmedServerPolicy).toBe(previous);

  const refreshed = deferred<boolean>();
  account.refreshWorkspaceServerPolicy.mockReturnValueOnce(refreshed.promise);
  act(result.current.retry);
  expect(result.current.confirmedServerPolicy).toBe(previous);
  await act(async () => refreshed.resolve(true));
  expect(result.current.server.status).toBe("ready");
  expect(result.current.confirmedServerPolicy).toBeDefined();
  expect(result.current.confirmedServerPolicy).not.toBe(previous);
});

test("a failed preference read cannot discard the successful refresh snapshot", async () => {
  const cached = snapshot("disabled", false);
  const refreshed = snapshot("always_on", true, true);
  const saved = deferred<SavedWorkspaceSettings>();
  const account = signedAccount(cached);
  account.readWorkspaceSettings
    .mockResolvedValueOnce(cached)
    .mockReturnValueOnce(saved.promise);
  const { result } = renderHook(() => useAccountPolicy(account, true));
  await waitFor(() =>
    expect(account.readWorkspaceSettings).toHaveBeenCalledTimes(2),
  );
  account.readWorkspaceSettings.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 503 })),
  );
  act(account.changed);
  await waitFor(() => expect(result.current.userReadFailed).toBe(true));
  expect(result.current.server).toMatchObject({
    status: "refreshing",
    value: { collapsedThreads: "disabled" },
  });

  await act(async () => saved.resolve(refreshed));
  expect(result.current.server).toEqual({
    status: "ready",
    value: { ...refreshed.server, syncedDraftsAllowed: true },
  });
  expect(result.current.user).toBe(refreshed.preferences);
  expect(result.current.userReadFailed).toBe(true);
  expect(account.readWorkspaceSettings).toHaveBeenCalledTimes(3);
  expect(account.refreshWorkspaceServerPolicy).toHaveBeenCalledOnce();
});

test("a failed preference read cannot discard the only offline startup snapshot", async () => {
  const cached = snapshot("default_off", false);
  const saved = deferred<SavedWorkspaceSettings>();
  const account = signedAccount(cached);
  account.readWorkspaceSettings
    .mockReturnValueOnce(saved.promise)
    .mockRejectedValueOnce("history_storage_unavailable");
  const { result } = renderHook(() => useAccountPolicy(account, false));
  act(account.changed);
  await waitFor(() => expect(result.current.userReadFailed).toBe(true));
  await act(async () => saved.resolve(cached));
  expect(result.current.server.status).toBe("offline");
  expect(result.current.server.value?.collapsedThreads).toBe("default_off");
  expect(result.current.user).toBe(cached.preferences);
  expect(result.current.userReadFailed).toBe(true);
  expect(account.readWorkspaceSettings).toHaveBeenCalledTimes(2);
  expect(account.refreshWorkspaceServerPolicy).not.toHaveBeenCalled();
});

test("an older settings read cannot restore a pair after a newer account denial", async () => {
  const cached = snapshot("default_off", false);
  const saved = deferred<SavedWorkspaceSettings>();
  const account = signedAccount(cached);
  account.readWorkspaceSettings
    .mockReturnValueOnce(saved.promise)
    .mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 403 })),
    );
  const { result } = renderHook(() => useAccountPolicy(account, false));
  await act(async () => account.changed());
  await act(async () => saved.resolve(cached));

  expect(result.current.server).toEqual({ value: null, status: "forbidden" });
  expect(result.current.user).toBeNull();
  expect(result.current.userReadFailed).toBe(false);
  expect(account.readWorkspaceSettings).toHaveBeenCalledTimes(2);
  expect(account.refreshWorkspaceServerPolicy).not.toHaveBeenCalled();
});

test.each([
  ["offline", false],
  ["ready", true],
] as const)(
  "a preference reread publishes session loss after the policy settles as %s",
  async (status, online) => {
    const saved = snapshot("default_on", false);
    const account = signedAccount(saved);
    const { result } = renderHook(() => useAccountPolicy(account, online));
    await waitFor(() => expect(result.current.server.status).toBe(status));
    expect(result.current.user).toBe(saved.preferences);
    account.readWorkspaceSettings.mockRejectedValueOnce("session_unavailable");
    await act(async () => account.changed());

    expect(result.current.server).toEqual({ value: null, status: "session" });
    expect(result.current.user).toBeNull();
    expect(result.current.userReadFailed).toBe(false);
    expect(account.refreshWorkspaceServerPolicy).toHaveBeenCalledTimes(
      online ? 1 : 0,
    );
  },
);

test("old account data and subscriptions are discarded even when the next account uses the same RID", async () => {
  const held = deferred<SavedWorkspaceSettings>();
  const alpha = signedAccount(snapshot("default_off", false));
  const betaSettings = snapshot("disabled", true);
  const beta = signedAccount(betaSettings);
  alpha.readWorkspaceSettings.mockReturnValue(held.promise);
  const { result, rerender } = renderHook(
    ({ account }) => useAccountPolicy(account, false),
    { initialProps: { account: alpha } },
  );
  expect(alpha.readWorkspaceSettings).toHaveBeenCalledOnce();
  rerender({ account: beta });
  await waitFor(() =>
    expect(result.current.user).toBe(betaSettings.preferences),
  );
  await act(async () => held.resolve(snapshot("always_on", true)));
  expect(result.current.server.value?.collapsedThreads).toBe("disabled");
  expect(result.current.server.status).toBe("offline");
  expect(result.current.user).toBe(betaSettings.preferences);
  expect(alpha.release).toHaveBeenCalledOnce();
  act(alpha.changed);
  expect(alpha.readWorkspaceSettings).toHaveBeenCalledOnce();
  expect(beta.readWorkspaceSettings).toHaveBeenCalledOnce();
});

test("a reconnect retry can settle only for the same account", async () => {
  const cached = snapshot("default_off", false);
  const own = snapshot("disabled", true, true);
  const alpha = signedAccount(cached);
  const beta = signedAccount(own);
  const held = deferred<boolean>();
  const { result, rerender } = renderHook(
    ({ account, online }) => useAccountPolicy(account, online),
    { initialProps: { account: alpha, online: false } },
  );
  await waitFor(() => expect(result.current.server.status).toBe("offline"));

  alpha.readWorkspaceSettings.mockRejectedValueOnce(
    "history_storage_unavailable",
  );
  alpha.refreshWorkspaceServerPolicy.mockReturnValueOnce(held.promise);
  rerender({ account: alpha, online: true });
  await waitFor(() => expect(result.current.server.status).toBe("storage"));
  expect(result.current.user).toBe(cached.preferences);
  expect(alpha.refreshWorkspaceServerPolicy).not.toHaveBeenCalled();
  act(result.current.retry);
  await waitFor(() =>
    expect(alpha.refreshWorkspaceServerPolicy).toHaveBeenCalledOnce(),
  );
  const retrySignal = alpha.refreshWorkspaceServerPolicy.mock.calls[0][0];

  rerender({ account: beta, online: true });
  await waitFor(() => expect(result.current.server.status).toBe("ready"));
  expect(retrySignal.aborted).toBe(true);
  await act(async () => held.resolve(true));
  expect(result.current.user).toBe(own.preferences);
  expect(result.current.server.value).toEqual({
    ...own.server,
    syncedDraftsAllowed: true,
  });
  expect(alpha.readWorkspaceSettings).toHaveBeenCalledTimes(3);
  expect(alpha.refreshWorkspaceServerPolicy).toHaveBeenCalledOnce();
  expect(beta.readWorkspaceSettings).toHaveBeenCalledTimes(2);
  expect(beta.refreshWorkspaceServerPolicy).toHaveBeenCalledOnce();
});

test("an offline storage failure has one explicit retry and a failed local refresh retains the confirmed pair", async () => {
  const saved = snapshot("default_on", false);
  const account = signedAccount(saved);
  account.readWorkspaceSettings.mockRejectedValueOnce(
    "history_storage_unavailable",
  );
  const { result } = renderHook(() => useAccountPolicy(account, false));
  await waitFor(() => expect(result.current.server.status).toBe("storage"));
  expect(result.current.server.value).toBeNull();
  expect(result.current.userReadFailed).toBe(true);
  expect(account.readWorkspaceSettings).toHaveBeenCalledOnce();
  act(result.current.retry);
  await waitFor(() => expect(result.current.server.status).toBe("offline"));
  expect(result.current.user).toBe(saved.preferences);
  expect(result.current.userReadFailed).toBe(false);
  expect(account.readWorkspaceSettings).toHaveBeenCalledTimes(2);

  account.readWorkspaceSettings.mockRejectedValueOnce(
    "history_storage_unavailable",
  );
  act(account.changed);
  await waitFor(() => expect(result.current.userReadFailed).toBe(true));
  expect(result.current.server.value?.collapsedThreads).toBe("default_on");
  expect(result.current.user).toBe(saved.preferences);
  expect(account.refreshWorkspaceServerPolicy).not.toHaveBeenCalled();
});

test("an offline observer settles when a preference reread recovers local settings", async () => {
  const saved = snapshot("default_off", false, true);
  const account = signedAccount(saved);
  account.readWorkspaceSettings.mockRejectedValueOnce(
    "history_storage_unavailable",
  );
  const { result } = renderHook(() => useAccountPolicy(account, false));
  await waitFor(() => expect(result.current.server.status).toBe("storage"));
  expect(result.current.server.value).toBeNull();
  expect(result.current.userReadFailed).toBe(true);
  const pending = deferred<SavedWorkspaceSettings>();
  account.readWorkspaceSettings.mockReturnValueOnce(pending.promise);
  act(account.changed);
  expect(result.current.server.status).toBe("refreshing");
  expect(result.current.userReadFailed).toBe(false);
  await act(async () => pending.resolve(saved));
  expect(result.current.server).toEqual({
    value: { ...saved.server, syncedDraftsAllowed: true },
    status: "offline",
  });
  expect(result.current.user).toBe(saved.preferences);
  expect(result.current.userReadFailed).toBe(false);
  expect(account.readWorkspaceSettings).toHaveBeenCalledTimes(2);
  expect(account.refreshWorkspaceServerPolicy).not.toHaveBeenCalled();
});

test("recovering the initial online settings read does not confirm the skipped signed refresh", async () => {
  const cached = snapshot("default_off", false, true);
  const confirmed = snapshot("always_on", true, false);
  const signed = deferred<boolean>();
  const account = signedAccount(cached);
  account.readWorkspaceSettings.mockRejectedValueOnce(
    "history_storage_unavailable",
  );
  account.refreshWorkspaceServerPolicy.mockReturnValueOnce(signed.promise);
  const { result } = renderHook(() => useAccountPolicy(account, true));
  await waitFor(() => expect(result.current.server.status).toBe("storage"));
  await act(async () => account.changed());
  expect(result.current.userReadFailed).toBe(false);
  expect(result.current.user).toBe(cached.preferences);
  expect(result.current.server).toEqual({
    value: { ...cached.server, syncedDraftsAllowed: true },
    status: "unconfirmed",
  });
  expect(account.refreshWorkspaceServerPolicy).not.toHaveBeenCalled();

  act(result.current.retry);
  await waitFor(() =>
    expect(account.refreshWorkspaceServerPolicy).toHaveBeenCalledOnce(),
  );
  expect(result.current.server.status).toBe("refreshing");
  expect(result.current.user).toBe(cached.preferences);
  account.readWorkspaceSettings.mockResolvedValueOnce(confirmed);
  await act(async () => signed.resolve(true));
  expect(result.current.server).toEqual({
    value: { ...confirmed.server, syncedDraftsAllowed: false },
    status: "ready",
  });
  expect(result.current.user).toBe(confirmed.preferences);
  expect(account.readWorkspaceSettings).toHaveBeenCalledTimes(4);
  expect(account.refreshWorkspaceServerPolicy).toHaveBeenCalledOnce();
});

test("a signed refresh that did not publish cannot confirm the cached policy", async () => {
  const cached = snapshot("default_off", false, true);
  const account = signedAccount(cached);
  account.refreshWorkspaceServerPolicy.mockResolvedValueOnce(false);
  const { result } = renderHook(() => useAccountPolicy(account, true));
  await waitFor(() =>
    expect(result.current.server).toEqual({
      value: { ...cached.server, syncedDraftsAllowed: true },
      status: "unconfirmed",
    }),
  );
  expect(result.current.user).toBe(cached.preferences);
  expect(result.current.userReadFailed).toBe(false);
  expect(account.readWorkspaceSettings).toHaveBeenCalledTimes(2);
  expect(account.refreshWorkspaceServerPolicy).toHaveBeenCalledOnce();
});

test("a superseded local failure does not resurface while the latest preference read is pending", async () => {
  const saved = snapshot("default_on", false);
  const account = signedAccount(saved);
  const older = deferred<void>();
  const latest = deferred<void>();
  const { result } = renderHook(() => useAccountPolicy(account, false));
  await waitFor(() => expect(result.current.server.status).toBe("offline"));
  const failure = (read: Promise<void>) =>
    read.then(() => {
      throw new Error("storage");
    });
  account.readWorkspaceSettings
    .mockReturnValueOnce(failure(older.promise))
    .mockReturnValueOnce(failure(latest.promise));
  act(account.changed);
  act(account.changed);
  await act(async () => older.resolve());
  expect(result.current.userReadFailed).toBe(false);
  expect(result.current.user).toBe(saved.preferences);
  await act(async () => latest.resolve());
  expect(result.current.userReadFailed).toBe(true);
  expect(result.current.user).toBe(saved.preferences);
  expect(account.readWorkspaceSettings).toHaveBeenCalledTimes(3);
  expect(account.refreshWorkspaceServerPolicy).not.toHaveBeenCalled();
});

test("local reads cannot clear a storage failure from the signed refresh", async () => {
  const saved = snapshot("default_on", false);
  const account = signedAccount(saved);
  account.refreshWorkspaceServerPolicy.mockRejectedValueOnce(
    "history_storage_unavailable",
  );
  const { result } = renderHook(() => useAccountPolicy(account, true));
  await waitFor(() => expect(result.current.server.status).toBe("storage"));
  const pending = deferred<SavedWorkspaceSettings>();
  account.readWorkspaceSettings.mockReturnValueOnce(pending.promise);
  act(account.changed);
  expect(result.current.server.status).toBe("storage");
  await act(async () => pending.resolve(saved));
  expect(result.current.server.status).toBe("storage");
  expect(result.current.user).toBe(saved.preferences);
  expect(account.refreshWorkspaceServerPolicy).toHaveBeenCalledOnce();
});

test("local settings cannot restore a policy after the signed server refuses it", async () => {
  const cached = snapshot("default_on", false);
  const account = signedAccount(cached);
  account.refreshWorkspaceServerPolicy.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 403 })),
  );
  const { result } = renderHook(() => useAccountPolicy(account, true));
  await waitFor(() => expect(result.current.server.status).toBe("forbidden"));
  expect(result.current.server.value).toBeNull();
  act(account.changed);
  await waitFor(() =>
    expect(account.readWorkspaceSettings).toHaveBeenCalledTimes(2),
  );
  expect(result.current.server).toEqual({ value: null, status: "forbidden" });
  expect(result.current.user).toBe(cached.preferences);
  expect(account.refreshWorkspaceServerPolicy).toHaveBeenCalledOnce();
});

test.each([true, false])(
  "a confirmed policy recovers when the newer preference read finishes first: %s",
  async (newerFirst) => {
    const account = signedAccount(snapshot("disabled", false));
    const usable = snapshot("always_on", true, true);
    const localFailure = deferred<void>();
    const newest = deferred<SavedWorkspaceSettings>();
    account.readWorkspaceSettings
      .mockResolvedValueOnce(snapshot("default_off", false))
      .mockImplementationOnce(async () => {
        await localFailure.promise;
        throw new Error("storage");
      })
      .mockReturnValueOnce(newest.promise);
    const { result } = renderHook(() => useAccountPolicy(account, true));
    await waitFor(() =>
      expect(account.readWorkspaceSettings).toHaveBeenCalledTimes(2),
    );
    act(account.changed);
    expect(account.readWorkspaceSettings).toHaveBeenCalledTimes(3);
    if (newerFirst) {
      await act(async () => newest.resolve(usable));
      await act(async () => localFailure.resolve());
    } else {
      await act(async () => localFailure.resolve());
      await act(async () => newest.resolve(usable));
    }
    expect(account.refreshWorkspaceServerPolicy).toHaveBeenCalledOnce();
    expect(result.current.userReadFailed).toBe(false);
    expect(result.current.user).toBe(usable.preferences);
    expect(result.current.server).toEqual({
      value: { ...usable.server, syncedDraftsAllowed: true },
      status: "ready",
    });
  },
);

test("a snapshot started before server confirmation cannot release a failed reread", async () => {
  const cached = snapshot("default_off", false);
  const confirmed = snapshot("always_on", true, true);
  const account = signedAccount(cached);
  const stored = deferred<boolean>();
  const older = deferred<SavedWorkspaceSettings>();
  account.refreshWorkspaceServerPolicy.mockReturnValueOnce(stored.promise);
  account.readWorkspaceSettings
    .mockResolvedValueOnce(cached)
    .mockReturnValueOnce(older.promise)
    .mockRejectedValueOnce("history_storage_unavailable")
    .mockResolvedValueOnce(confirmed);
  const { result } = renderHook(() => useAccountPolicy(account, true));
  await waitFor(() =>
    expect(account.refreshWorkspaceServerPolicy).toHaveBeenCalledOnce(),
  );
  act(account.changed);
  await act(async () => stored.resolve(true));
  expect(result.current.server.status).toBe("storage");
  await act(async () => older.resolve(cached));
  expect(result.current.server.status).toBe("storage");
  await act(async () => account.changed());
  expect(result.current.server).toEqual({
    value: { ...confirmed.server, syncedDraftsAllowed: true },
    status: "ready",
  });
  expect(account.readWorkspaceSettings).toHaveBeenCalledTimes(4);
  expect(account.refreshWorkspaceServerPolicy).toHaveBeenCalledOnce();
});

test.each([true, false])(
  "a signed pair recovered from SQLite stays confirmed when the next preference read fails (starts first: %s)",
  async (startsFirst) => {
    const cached = snapshot("default_off", false);
    const confirmed = snapshot("always_on", true, true);
    const account = signedAccount(cached);
    const recovered = deferred<SavedWorkspaceSettings>();
    const failed = deferred<void>();
    account.readWorkspaceSettings
      .mockResolvedValueOnce(cached)
      .mockRejectedValueOnce("history_storage_unavailable")
      .mockReturnValueOnce(recovered.promise)
      .mockImplementationOnce(async () => {
        await failed.promise;
        throw "history_storage_unavailable";
      });
    const { result } = renderHook(() => useAccountPolicy(account, true));
    await waitFor(() => expect(result.current.server.status).toBe("storage"));
    act(account.changed);
    if (startsFirst) act(account.changed);
    await act(async () => recovered.resolve(confirmed));
    if (!startsFirst) act(account.changed);

    const confirmedPolicy = {
      status: "ready",
      value: { ...confirmed.server, syncedDraftsAllowed: true },
    };
    expect(result.current.server).toEqual(confirmedPolicy);
    expect(result.current.userReadFailed).toBe(false);
    await act(async () => failed.resolve());
    expect(result.current.server).toEqual(confirmedPolicy);
    expect(result.current.userReadFailed).toBe(true);
    expect(result.current.user).toBe(confirmed.preferences);
    expect(account.readWorkspaceSettings).toHaveBeenCalledTimes(4);
    expect(account.refreshWorkspaceServerPolicy).toHaveBeenCalledOnce();
  },
);

test("revocation hides a confirmed pair and the next account cannot recover it from an old read", async () => {
  const previous = snapshot("always_on", true, true);
  const next = snapshot("disabled", false);
  const alpha = signedAccount(previous);
  const beta = signedAccount(next);
  const delayed = deferred<SavedWorkspaceSettings>();
  const { result, rerender } = renderHook(
    ({ account }) => useAccountPolicy(account, true),
    { initialProps: { account: alpha } },
  );
  await waitFor(() => expect(result.current.server.status).toBe("ready"));
  alpha.readWorkspaceSettings
    .mockReturnValueOnce(delayed.promise)
    .mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 403 })),
    );
  act(alpha.changed);
  await act(async () => alpha.changed());
  expect(result.current.server).toEqual({ value: null, status: "forbidden" });
  expect(result.current.user).toBeNull();

  rerender({ account: beta });
  await waitFor(() =>
    expect(result.current.server).toEqual({
      value: { ...next.server, syncedDraftsAllowed: false },
      status: "ready",
    }),
  );
  await act(async () => delayed.resolve(previous));
  expect(result.current.server.value?.collapsedThreads).toBe("disabled");
  expect(result.current.user).toBe(next.preferences);
  expect(alpha.refreshWorkspaceServerPolicy).toHaveBeenCalledOnce();
  expect(beta.refreshWorkspaceServerPolicy).toHaveBeenCalledOnce();
  expect(alpha.release).toHaveBeenCalledOnce();
});

test("publishes a changed server policy after retaining an equivalent local reread", async () => {
  const initial = snapshot("default_off", false);
  const account = signedAccount(initial);
  const { result } = renderHook(() => useAccountPolicy(account, true));
  await waitFor(() => expect(result.current.server.status).toBe("ready"));
  const confirmed = result.current.server;

  const samePolicy = snapshot("default_off", true);
  account.readWorkspaceSettings.mockResolvedValueOnce(samePolicy);
  await act(async () => account.changed());
  expect(result.current.server).toBe(confirmed);
  expect(result.current.user).toBe(samePolicy.preferences);

  const changedPolicy = snapshot("default_off", true, true);
  changedPolicy.server.lockNameFormat = true;
  account.readWorkspaceSettings.mockResolvedValueOnce(changedPolicy);
  await act(async () => account.changed());
  expect(result.current.server).not.toBe(confirmed);
  expect(result.current.server).toMatchObject({
    status: "ready",
    value: { lockNameFormat: true, syncedDraftsAllowed: true },
  });
});

test("an identical policy is confirmed separately for a new connection to the same account", async () => {
  const settings = snapshot("default_off", false);
  const alpha = signedAccount(settings);
  const beta = signedAccount(structuredClone(settings));
  const signed = deferred<boolean>();
  beta.refreshWorkspaceServerPolicy.mockReturnValue(signed.promise);
  const { result, rerender } = renderHook(
    ({ account }) => useAccountPolicy(account, true),
    { initialProps: { account: alpha } },
  );
  await waitFor(() => expect(result.current.server.status).toBe("ready"));
  const earlier = result.current.server;
  rerender({ account: beta });
  await waitFor(() => expect(result.current.server.status).toBe("refreshing"));
  expect(result.current.server).not.toBe(earlier);
  await act(async () => signed.resolve(true));
  expect(result.current.server).toEqual(earlier);
  expect(result.current.server).not.toBe(earlier);
  expect(beta.refreshWorkspaceServerPolicy).toHaveBeenCalledOnce();
});

test("a late forbidden server refresh cannot hide a retired session", async () => {
  const account = signedAccount(snapshot("disabled", true));
  const response = deferred<void>();
  account.refreshWorkspaceServerPolicy.mockImplementationOnce(async () => {
    await response.promise;
    throw new ResponseError(new Response(null, { status: 403 }));
  });
  const { result } = renderHook(() => useAccountPolicy(account, true));
  await waitFor(() =>
    expect(account.refreshWorkspaceServerPolicy).toHaveBeenCalledOnce(),
  );
  account.readWorkspaceSettings.mockRejectedValueOnce("session_unavailable");
  await act(async () => {
    account.changed();
    await Promise.resolve();
    response.resolve();
  });
  expect(result.current.server).toEqual({ value: null, status: "session" });
});

test("a confirmed disable hides custom status while account policy refreshes and a new signed snapshot can restore it", async () => {
  const initial = snapshot("always_on", true);
  const enabled = {
    ...initial,
    server: { ...initial.server, customUserStatusesEnabled: true },
  };
  const disabled = {
    ...initial,
    server: { ...initial.server, customUserStatusesEnabled: false },
  };
  const account = signedAccount(enabled);
  const { result } = renderHook(() => useAccountPolicy(account, true));
  await waitFor(() =>
    expect(result.current.server.value?.customUserStatusesEnabled).toBe(true),
  );
  const refresh = deferred<boolean>();
  account.refreshWorkspaceServerPolicy.mockReturnValue(refresh.promise);
  account.readWorkspaceSettings.mockResolvedValue(disabled);
  act(() => result.current.disableCustomStatuses());
  expect(result.current.server.value?.customUserStatusesEnabled).toBe(false);
  await waitFor(() =>
    expect(account.refreshWorkspaceServerPolicy).toHaveBeenCalledTimes(2),
  );
  account.readWorkspaceSettings.mockResolvedValue(enabled);
  await act(async () => refresh.resolve(true));
  await waitFor(() =>
    expect(result.current.server.value?.customUserStatusesEnabled).toBe(true),
  );
});

test.each(["same", "other team", "new connection", "default"] as const)(
  "a first local failure can reuse only this directory observation (%s)",
  async (change) => {
    const account = { rid: 7 };
    const read = vi
      .fn<() => Promise<string | null>>()
      .mockResolvedValueOnce("saved")
      .mockResolvedValueOnce("confirmed")
      .mockRejectedValue(Error("storage"));
    const refresh = vi.fn(async () => 1);
    const { result, rerender, unmount } = renderHook(
      ({ connection, scope, online }) =>
        useWorkspaceRead(connection, scope, online, read, refresh, {
          retainOnStorageFailure: change !== "default",
        }),
      { initialProps: { connection: account, scope: "team", online: true } },
    );
    await waitFor(() => expect(result.current.confirmation).toBe(1));
    rerender({
      connection: change === "new connection" ? { ...account } : account,
      scope: change === "other team" ? "other" : "team",
      online: false,
    });
    if (change === "other team" || change === "new connection")
      expect(result.current.state.value).toBeNull();
    await waitFor(() => expect(result.current.state.status).toBe("storage"));
    expect(result.current.state.value).toBeNull();
    expect(result.current.storageFallback).toBe(
      change === "same" ? "confirmed" : null,
    );
    expect(result.current.confirmation).toBeUndefined();
    expect(refresh).toHaveBeenCalledTimes(1);
    unmount();
  },
);

test("an empty read replaces the retained directory even if the subsequent read fails", async () => {
  const account = { rid: 7 };
  const read = vi
    .fn<() => Promise<string | null>>()
    .mockResolvedValueOnce("visible")
    .mockResolvedValueOnce(null)
    .mockRejectedValue(Error("storage"));
  const refresh = vi.fn(async () => true);
  const { result, rerender, unmount } = renderHook(
    (online) =>
      useWorkspaceRead(account, "team", online, read, refresh, {
        retainOnStorageFailure: true,
      }),
    { initialProps: false },
  );
  await waitFor(() => expect(result.current.state.value).toBe("visible"));
  rerender(true);
  await waitFor(() => expect(result.current.state.status).toBe("storage"));
  expect(result.current.state.value).toBeNull();
  expect(result.current.storageFallback).toBeNull();
  expect(result.current.confirmation).toBeUndefined();
  unmount();
});

test("a denial invalidates a prior directory even after another observer restores access", async () => {
  const account = { rid: 7 };
  const read = vi
    .fn<() => Promise<string | null>>()
    .mockResolvedValueOnce("visible")
    .mockRejectedValue(Error("storage"));
  const refresh = vi.fn(async () => true);
  const { result, unmount } = renderHook(() =>
    useWorkspaceRead(account, "team", false, read, refresh, {
      retainOnStorageFailure: true,
    }),
  );
  await waitFor(() => expect(result.current.state.value).toBe("visible"));
  act(() => result.current.deny());
  expect(result.current.state).toEqual({ status: "forbidden", value: null });
  act(() => result.current.retry());
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  act(() => result.current.access.observe(null));
  await waitFor(() => expect(result.current.state.status).toBe("storage"));
  expect(result.current.state.value).toBeNull();
  expect(result.current.storageFallback).toBeNull();
  unmount();
});

test("a replacement directory wins over an older device read", async () => {
  const account = { rid: 7 };
  const held = deferred<string>();
  const read = vi
    .fn<() => Promise<string | null>>()
    .mockResolvedValueOnce("visible")
    .mockReturnValueOnce(held.promise)
    .mockRejectedValue(Error("storage"));
  const refresh = vi.fn(async () => 1);
  const { result, unmount } = renderHook(() =>
    useWorkspaceRead(account, "team", false, read, refresh, {
      retainOnStorageFailure: true,
    }),
  );
  await waitFor(() => expect(result.current.state.value).toBe("visible"));
  act(() => result.current.retry());
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  act(() => result.current.publish("verified", 2));
  await act(async () => held.resolve("stale"));
  expect(result.current.state).toEqual({ status: "ready", value: "verified" });
  expect(result.current.confirmation).toBe(2);
  act(() => result.current.retry());
  await waitFor(() => expect(result.current.state.status).toBe("storage"));
  expect(result.current.state.value).toBeNull();
  expect(result.current.storageFallback).toBe("verified");
  expect(result.current.confirmation).toBeUndefined();
  unmount();
});
