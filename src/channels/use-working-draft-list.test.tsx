import { act, cleanup, render, waitFor } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import type { ComposerFiles } from "./composer-file-workspace.ts";
import {
  ChannelEventTargetContext,
  useAccountPostObserver,
} from "./use-account-post-observer.ts";
import {
  useObserveWorkingDrafts,
  useWorkingDraftList,
} from "./use-working-draft-list.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

afterEach(cleanup);

const north = "n".repeat(26);
const south = "s".repeat(26);
const channel = "c".repeat(26);
const fileChannel = "f".repeat(26);
const rootId = "r".repeat(26);
function fixtureCatalog(...channels: string[]) {
  return {
    data: { channels: channels.map((id) => ({ id, deleteAt: 0 })) },
  } as TeamSidebar;
}
const catalog = fixtureCatalog(channel, fileChannel);
type Drafts = Awaited<ReturnType<ComposerFiles["readWorkingDrafts"]>>;
type Row = Drafts["drafts"][number];
type State = ReturnType<typeof useWorkingDraftList>["state"];

function row(message: string, editedAt: number, extra: Partial<Row> = {}): Row {
  return {
    channelId: channel,
    rootId: null,
    origin: "local",
    message,
    editedAt,
    fileCount: 0,
    serverAlternative: null,
    ...extra,
  };
}

const known = (drafts: Row[]): Drafts => ({
  kind: "list",
  server: { kind: "available" },
  drafts,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

function signed() {
  const lifetime = new AbortController();
  const locals = new Set<() => void>();
  const observe = vi.fn<WorkspaceConnection["observeChannelEvents"]>(
    async (_apply, signal) =>
      new Promise((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      ),
  );
  const refresh = vi
    .fn<WorkspaceConnection["refreshStoredSyncedDrafts"]>()
    .mockResolvedValue(true);
  const account = {
    lifetime: lifetime.signal,
    refreshStoredSyncedDrafts: refresh,
    subscribeToDraftChanges(listener: () => void) {
      locals.add(listener);
      return () => locals.delete(listener);
    },
    observeChannelEvents: observe,
  } as unknown as WorkspaceConnection;
  return {
    account,
    refresh,
    observe,
    close: () => lifetime.abort(),
    committed() {
      for (const listener of locals) listener();
    },
  };
}

function files(value: Drafts) {
  const read = vi
    .fn<ComposerFiles["readWorkingDrafts"]>()
    .mockResolvedValue(value);
  return { owner: { readWorkingDrafts: read }, read };
}

type Props = {
  signed: ReturnType<typeof signed>;
  files: Pick<ComposerFiles, "readWorkingDrafts"> | null;
  teamId: string;
  catalog: TeamSidebar | null;
  confirmedCatalog?: number;
  installation?: boolean | null;
  online: boolean;
  section: boolean;
};
type Probe = {
  frame: (state: State) => void;
  observeSection: (state: State) => void;
  keepReopen: (reopen: () => void) => void;
  keepCatalogOrder: (open: () => number) => void;
  recheckCatalog: () => void;
  apply: NonNullable<
    ReturnType<typeof useAccountPostObserver>["active"]["current"]
  >["apply"];
  sessionIssue: () => void;
};

function Section({
  account,
  teamId,
  report,
}: {
  account: WorkspaceConnection;
  teamId: string;
  report: Probe["frame"];
}) {
  report(useWorkingDraftList(account, teamId).state);
  return null;
}

function Window({ input, probe }: { input: Props; probe: Probe }) {
  const account = input.signed.account;
  useObserveWorkingDrafts(account, input.teamId, input.files, {
    online: input.online,
    catalog: input.catalog,
    confirmedCatalog: input.confirmedCatalog,
    installation: input.installation,
    recheckCatalog: probe.recheckCatalog,
  });
  const source = useWorkingDraftList(account, input.teamId);
  probe.frame(source.state);
  useLayoutEffect(
    () => probe.keepReopen(source.reopen),
    [probe, source.reopen],
  );
  return input.section ? (
    <Section
      account={account}
      teamId={input.teamId}
      report={probe.observeSection}
    />
  ) : null;
}

function App({ input, probe }: { input: Props; probe: Probe }) {
  const account = input.signed.account;
  const observer = useAccountPostObserver(account, probe.sessionIssue);
  useLayoutEffect(() => {
    observer.active.current = { signal: account.lifetime, apply: probe.apply };
    probe.keepCatalogOrder(observer.workingDrafts.beginCatalogRead);
  }, [observer.active, observer.workingDrafts, account, probe]);
  return (
    <ChannelEventTargetContext.Provider value={observer}>
      <Window input={input} probe={probe} />
    </ChannelEventTargetContext.Provider>
  );
}

function open(
  account = signed(),
  storage = files(known([])),
  initialCatalog: TeamSidebar | null = catalog,
) {
  let props: Props = {
    signed: account,
    files: storage.owner,
    teamId: north,
    catalog: initialCatalog,
    installation: true,
    online: true,
    section: false,
  };
  let reopen = () => {};
  let beginCatalog = () => 0;
  const probe = {
    frame: vi.fn<(state: State) => void>(),
    observeSection: vi.fn<(state: State) => void>(),
    keepReopen(open: () => void) {
      reopen = open;
    },
    keepCatalogOrder(begin: () => number) {
      beginCatalog = begin;
    },
    recheckCatalog: vi.fn(),
    apply: vi.fn<Probe["apply"]>().mockResolvedValue(undefined),
    sessionIssue: vi.fn(),
  };
  const view = render(<App input={props} probe={probe} />);
  return {
    ...view,
    ...probe,
    account,
    storage,
    reopen: () => reopen(),
    beginCatalog: () => beginCatalog(),
    state: () => probe.frame.mock.lastCall?.[0],
    change(next: Partial<Props>) {
      props = { ...props, ...next };
      view.rerender(<App input={props} probe={probe} />);
    },
  };
}

test("badge and section use the same scoped snapshot; local writes and section subscriptions do not fetch", async () => {
  const storage = files({
    kind: "list",
    server: { kind: "unloaded" },
    drafts: [],
  });
  const { account, change, state, observeSection, reopen } = open(
    signed(),
    storage,
    null,
  );
  await waitFor(() => expect(storage.read).toHaveBeenCalledOnce());
  expect(state()).toEqual({ status: "loading", value: null });
  expect(account.refresh).not.toHaveBeenCalled();

  storage.read.mockResolvedValue(known([]));
  change({ catalog });
  await waitFor(() =>
    expect(state()).toEqual({ status: "ready", value: known([]) }),
  );
  expect(account.refresh).toHaveBeenCalledExactlyOnceWith(
    north,
    expect.any(AbortSignal),
    expect.objectContaining({ installation: true }),
  );
  const root = row("Thread draft", 30, { rootId });
  const picked = row("", 20, { channelId: fileChannel, fileCount: 1 });
  const main = row("Channel draft", 10);
  storage.read.mockResolvedValue(known([root, picked, main]));
  act(() => account.committed());
  await waitFor(() =>
    expect(state()?.value?.drafts).toEqual([root, picked, main]),
  );
  // A delayed SQLite reread cannot replace the already-known first frame.
  const nextRead = deferred<Drafts>();
  storage.read.mockReturnValueOnce(nextRead.promise);
  change({ section: true });
  act(reopen);
  expect(observeSection.mock.calls[0]?.[0].value?.drafts).toEqual([
    root,
    picked,
    main,
  ]);
  expect(observeSection.mock.lastCall?.[0]).toBe(state());
  expect(state()?.value?.drafts.length).toBe(3);
  expect(account.refresh).toHaveBeenCalledTimes(2);
  await act(async () => nextRead.resolve(known([root, picked, main])));
  change({ section: false });

  storage.read.mockResolvedValue(known([main]));
  act(() => account.committed());
  await waitFor(() => expect(state()?.value?.drafts).toEqual([main]));
  expect(account.observe).toHaveBeenCalledOnce();
  expect(account.refresh).toHaveBeenCalledTimes(2);
});

test("many own notices coalesce while waiting and the shared observer still applies live posts", async () => {
  const storage = files(known([]));
  const account = signed();
  const held = deferred<boolean>();
  account.refresh.mockReturnValueOnce(held.promise);
  const { state, apply } = open(account, storage);
  const [receive, owner] = account.observe.mock.calls[0];
  const notice = {
    kind: "ownDraftChange",
    channelId: channel,
    rootId,
    change: "upserted",
  } as const;
  await act(async () => {
    await receive(notice, owner);
    await receive(notice, owner);
    await receive(notice, owner);
    await receive(
      {
        kind: "posts",
        changes: [
          { kind: "created", channelId: channel, postId: rootId, rootId: null },
        ],
      },
      owner,
    );
  });
  expect(apply).toHaveBeenCalledOnce();
  expect(account.refresh).toHaveBeenCalledOnce();
  const local = row("Continued typing", 400, { rootId });
  storage.read.mockResolvedValue(known([local]));
  act(() => account.committed());
  await waitFor(() => expect(state()?.value?.drafts).toEqual([local]));
  const conflict = {
    ...local,
    serverAlternative: { message: "Other device", editedAt: 401, fileCount: 0 },
  };
  account.refresh.mockImplementationOnce(async () => {
    storage.read.mockResolvedValue(known([conflict]));
    return true;
  });
  await act(async () => held.resolve(true));
  await waitFor(() =>
    expect(state()).toEqual({ status: "ready", value: known([conflict]) }),
  );
  expect(account.refresh).toHaveBeenCalledTimes(2);
  expect(account.observe).toHaveBeenCalledOnce();
});

test("an offline return shows known drafts immediately; reconciliation updates server policy without dropping local rows", async () => {
  const local = row("Local only", 50);
  const remote = row("Earlier server copy", 60, { origin: "server", rootId });
  const { account, storage, change, observeSection, state, reopen } = open(
    signed(),
    files(known([remote, local])),
  );
  await waitFor(() => expect(state()?.status).toBe("ready"));
  const held = deferred<Drafts>();
  storage.read.mockReturnValueOnce(held.promise);
  change({ online: false, section: true });
  act(reopen);
  expect(observeSection.mock.lastCall?.[0]).toEqual({
    status: "offline",
    value: known([remote, local]),
  });
  expect(account.refresh).toHaveBeenCalledOnce();
  storage.read.mockResolvedValue({
    ...known([local]),
    server: { kind: "disabled", scope: "user" },
  });
  const localOnly = deferred<boolean>();
  account.refresh.mockReturnValueOnce(localOnly.promise);
  change({ online: true });
  expect(state()?.value?.drafts).toEqual([remote, local]);
  await act(async () => localOnly.resolve(true));
  await act(async () => held.resolve(known([remote, local])));
  await waitFor(() => expect(state()?.value?.drafts).toEqual([local]));
  expect(state()?.value?.server).toEqual({ kind: "disabled", scope: "user" });
  expect(account.refresh).toHaveBeenCalledTimes(2);
});

test("revoked rows and foreign teams stay hidden after late results and a retired connection is cleared", async () => {
  const revoked = row("Revoked channel", 10);
  const survivor = row("Still available", 5, { channelId: fileChannel });
  const account = signed();
  const held = deferred<boolean>();
  account.refresh.mockReturnValueOnce(held.promise);
  const { change, state, storage, reopen } = open(
    account,
    files(known([revoked, survivor])),
  );
  await waitFor(() =>
    expect(state()?.value?.drafts).toEqual([revoked, survivor]),
  );
  const [receive, owner] = account.observe.mock.calls[0];
  await act(async () =>
    receive(
      { kind: "ownChannelMembership", change: "left", channelId: channel },
      owner,
    ),
  );
  expect(state()?.value?.drafts).toEqual([survivor]);
  await act(async () => held.resolve(true));
  await waitFor(() =>
    expect(state()).toEqual({ status: "ready", value: known([survivor]) }),
  );

  const denied = deferred<boolean>();
  account.refresh.mockReturnValueOnce(denied.promise);
  act(reopen);
  change({ files: null });
  expect(state()?.value).toBeNull();
  expect(account.refresh.mock.calls[1]?.[1]?.aborted).toBe(true);
  await act(async () => denied.resolve(true));
  expect(state()?.value).toBeNull();

  const switching = deferred<boolean>();
  account.refresh.mockReturnValueOnce(switching.promise);
  change({ files: storage.owner });
  await waitFor(() => expect(state()?.value?.drafts).toEqual([survivor]));

  const other = files(known([row("South", 40, { channelId: fileChannel })]));
  const teamRead = deferred<Drafts>();
  other.read.mockReturnValueOnce(teamRead.promise);
  change({ teamId: south, files: other.owner });
  expect(state()?.value).toBeNull();
  expect(account.refresh.mock.calls[2]?.[1]?.aborted).toBe(true);
  expect(account.refresh).toHaveBeenCalledTimes(3);
  await act(async () => switching.resolve(true));
  expect(account.refresh.mock.calls[3]?.[0]).toBe(south);
  await act(async () => teamRead.resolve(known([revoked])));
  await waitFor(() =>
    expect(state()?.value?.drafts).toEqual([
      row("South", 40, { channelId: fileChannel }),
    ]),
  );
  act(() => account.close());
  expect(state()?.value).toBeNull();
  const peer = signed();
  change({ signed: peer, files: files(known([])).owner });
  await waitFor(() =>
    expect(state()).toEqual({ status: "ready", value: known([]) }),
  );
  expect(peer.observe).toHaveBeenCalledOnce();
});

test("a committed team refusal hides old local rows during a held SQLite read and offline", async () => {
  const local = row("Stored in the private team", 10);
  const { account, storage, state, reopen, beginCatalog, change } = open(
    signed(),
    files(known([local])),
  );
  await waitFor(() => expect(state()?.status).toBe("ready"));
  const startedBeforeDenial = beginCatalog();
  const heldRead = deferred<Drafts>();
  const heldRequest = deferred<boolean>();
  storage.read.mockReturnValueOnce(heldRead.promise);
  account.refresh.mockReturnValueOnce(heldRequest.promise);
  act(reopen);
  const report = account.refresh.mock.calls[1]?.[2]?.published;
  expect(report).toBeTypeOf("function");
  act(() => report?.("forbidden"));
  expect(state()).toEqual({ status: "forbidden", value: null });

  storage.read.mockResolvedValue({
    ...known([local]),
    server: { kind: "forbidden" },
  });
  await act(async () => heldRequest.resolve(true));
  await act(async () => heldRead.resolve(known([local])));
  change({ online: false, confirmedCatalog: startedBeforeDenial });
  expect(state()).toEqual({ status: "forbidden", value: null });

  const resumed = deferred<boolean>();
  account.refresh.mockReturnValueOnce(resumed.promise);
  storage.read.mockResolvedValue(known([local]));
  change({ online: true });
  await waitFor(() => expect(account.refresh).toHaveBeenCalledTimes(3));
  expect(state()).toEqual({ status: "forbidden", value: null });
  change({
    catalog: fixtureCatalog(channel),
    confirmedCatalog: beginCatalog(),
  });
  await act(async () => {
    account.refresh.mock.calls[2]?.[2]?.published?.("available");
    resumed.resolve(true);
  });
  expect(state()).toEqual({ status: "ready", value: known([local]) });
  expect(account.refresh).toHaveBeenCalledTimes(3);
});

test("fresh catalog access queues one new server read behind a still-settling refusal", async () => {
  const local = row("Cached before the team refused access", 10);
  const { account, storage, state, reopen, beginCatalog, change, frame } = open(
    signed(),
    files(known([local])),
  );
  await waitFor(() => expect(state()?.status).toBe("ready"));
  const denied = deferred<boolean>();
  const fresh = deferred<boolean>();
  account.refresh
    .mockReturnValueOnce(denied.promise)
    .mockReturnValueOnce(fresh.promise);
  act(reopen);
  act(() => account.refresh.mock.calls[1]?.[2]?.published?.("forbidden"));
  expect(state()).toEqual({ status: "forbidden", value: null });
  frame.mockClear();

  change({
    catalog: fixtureCatalog(channel),
    confirmedCatalog: beginCatalog(),
  });
  await waitFor(() =>
    expect(state()).toEqual({ status: "refreshing", value: known([local]) }),
  );
  await act(async () =>
    change({
      catalog: fixtureCatalog(channel),
      confirmedCatalog: beginCatalog(),
    }),
  );
  expect(account.refresh).toHaveBeenCalledTimes(2);

  await act(async () => denied.resolve(true));
  expect(account.refresh).toHaveBeenCalledTimes(3);
  expect(account.refresh.mock.calls[2]?.[2]?.installation).toBe(true);
  expect(state()?.status).toBe("refreshing");
  expect(frame.mock.calls.map(([snapshot]) => snapshot.status)).not.toContain(
    "ready",
  );

  const remote = row("Read from the regained team", 20, { origin: "server" });
  storage.read.mockResolvedValue(known([remote]));
  await act(async () => {
    account.refresh.mock.calls[2]?.[2]?.published?.("available");
    fresh.resolve(true);
  });
  expect(state()).toEqual({ status: "ready", value: known([remote]) });
  await act(async () =>
    change({
      catalog: fixtureCatalog(channel),
      confirmedCatalog: beginCatalog(),
    }),
  );
  expect(account.refresh).toHaveBeenCalledTimes(3);
});

test("a missed join recovers only after directory membership is proved by a newer catalog request", async () => {
  const local = row("Returned member", 10);
  const { account, state, recheckCatalog, beginCatalog, change, reopen } = open(
    signed(),
    files(known([local])),
  );
  await waitFor(() => expect(state()?.status).toBe("ready"));
  const stale = beginCatalog();
  const [receive, owner] = account.observe.mock.calls[0];
  const left = {
    kind: "ownChannelMembership",
    change: "left",
    channelId: channel,
  } as const;
  await act(async () => receive(left, owner));
  expect(recheckCatalog).toHaveBeenCalledOnce();
  expect(state()?.value?.drafts).toEqual([]);
  change({ catalog: fixtureCatalog(channel), confirmedCatalog: stale });
  await act(async () => receive({ kind: "reconcile" }, owner));
  expect(state()?.value?.drafts).toEqual([]);
  change({
    catalog: fixtureCatalog(fileChannel),
    confirmedCatalog: beginCatalog(),
  });
  act(reopen);
  expect(state()?.value?.drafts).toEqual([]);

  // The earlier replay can still arrive after membership has been restored.
  const beganBeforeReplay = beginCatalog();
  await act(async () => receive(left, owner));
  change({
    catalog: fixtureCatalog(channel),
    confirmedCatalog: beganBeforeReplay,
  });
  expect(state()?.value?.drafts).toEqual([]);
  change({
    catalog: fixtureCatalog(channel),
    confirmedCatalog: beginCatalog(),
  });
  await waitFor(() => expect(state()?.value?.drafts).toEqual([local]));
});

test("passive opening shares the fresh workspace installation policy; an explicit reopen rechecks it", async () => {
  const { account, state, change, reopen } = open(
    signed(),
    files(known([])),
    null,
  );
  change({ installation: undefined, catalog });
  expect(account.refresh).not.toHaveBeenCalled();
  change({ installation: false });
  await waitFor(() => expect(state()?.status).toBe("ready"));
  expect(account.refresh.mock.calls[0]?.[2]?.installation).toBe(false);
  act(reopen);
  expect(account.refresh.mock.calls[1]?.[2]?.installation).toBeUndefined();
});
