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
import type { WorkingDraftFiles } from "./working-draft-selection.ts";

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
type Prepare = ReturnType<typeof useWorkingDraftList>["prepareSelection"];
type Detail = Awaited<ReturnType<WorkingDraftFiles["readWorkingDraft"]>>;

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
  const address = vi.fn<WorkingDraftFiles["readWorkingDraft"]>();
  const adopt = vi.fn<WorkingDraftFiles["adoptWorkingServerDraft"]>();
  return {
    owner: {
      readWorkingDrafts: read,
      readWorkingDraft: address,
      adoptWorkingServerDraft: adopt,
    },
    read,
    address,
    adopt,
  };
}

type Props = {
  signed: ReturnType<typeof signed>;
  files: WorkingDraftFiles | null;
  teamId: string;
  catalog: TeamSidebar | null;
  catalogStatus?: "refreshing" | "ready";
  confirmedCatalog?: number;
  departed?: ReadonlySet<string>;
  installation?: boolean | null;
  online: boolean;
  section: boolean;
};
type Probe = {
  frame: (state: State) => void;
  observeSection: (state: State) => void;
  keepReopen: (reopen: () => void, retry: () => void) => void;
  keepPrepare: (prepare: Prepare) => void;
  keepCatalogOrder: (open: (owner?: AbortSignal) => number) => void;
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
    catalogStatus: input.catalogStatus,
    confirmedCatalog: input.confirmedCatalog,
    departed: input.departed,
    installation: input.installation,
    recheckCatalog: probe.recheckCatalog,
  });
  const source = useWorkingDraftList(account, input.teamId);
  probe.frame(source.state);
  useLayoutEffect(
    () => probe.keepReopen(source.reopen, source.retry),
    [probe, source.reopen, source.retry],
  );
  useLayoutEffect(
    () => probe.keepPrepare(source.prepareSelection),
    [probe, source.prepareSelection],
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
    observer.active.current = {
      signal: account.lifetime,
      apply: probe.apply,
      suppressDesktopNotification: () => false,
    };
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
  let retry = () => {};
  let reopen = () => {};
  let prepare: Prepare = async () => ({ kind: "cancelled" });
  let beginCatalog: (owner?: AbortSignal) => number = () => 0;
  const probe = {
    frame: vi.fn<(state: State) => void>(),
    observeSection: vi.fn<(state: State) => void>(),
    keepReopen: vi.fn((open: () => void, repeat: () => void) => {
      retry = repeat;
      reopen = open;
    }),
    keepPrepare(select: Prepare) {
      prepare = select;
    },
    keepCatalogOrder(begin: (owner?: AbortSignal) => number) {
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
    retry: () => retry(),
    prepare: (row: Row, signal = new AbortController().signal) =>
      prepare(row, signal),
    beginCatalog: (owner?: AbortSignal) => beginCatalog(owner),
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
          {
            kind: "created",
            audience: { mentioned: false, following: false },
            notification: { image: false, otherFile: false },
            channelId: channel,
            postId: rootId,
            rootId: null,
          },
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
  change({ installation: null });
  await waitFor(() => expect(state()?.status).toBe("policyUnavailable"));
  expect(account.refresh).not.toHaveBeenCalled();
  change({ installation: false });
  await waitFor(() => expect(state()?.status).toBe("ready"));
  expect(account.refresh.mock.calls[0]?.[2]?.installation).toBe(false);
  act(reopen);
  expect(account.refresh.mock.calls[1]?.[2]?.installation).toBeUndefined();
});

test.each([true, false])(
  "reconciliation shares the pending workspace policy when installation resolves to %s",
  async (installation) => {
    const { account, state, change } = open();
    await waitFor(() => expect(state()?.status).toBe("ready"));
    account.refresh.mockClear();
    change({ installation: undefined });
    const [receive, owner] = account.observe.mock.calls[0];
    await act(async () => receive({ kind: "reconcile" }, owner));
    expect(account.refresh).not.toHaveBeenCalled();
    change({ installation });
    await waitFor(() => expect(account.refresh).toHaveBeenCalledOnce());
    expect(account.refresh.mock.calls[0]?.[2]?.installation).toBe(installation);
  },
);

test("confirming the same installation policy does not reopen the signed draft list", async () => {
  const { account, state, change } = open();
  await waitFor(() => expect(state()?.status).toBe("ready"));
  expect(account.refresh).toHaveBeenCalledTimes(1);

  change({ installation: undefined });
  expect(account.refresh).toHaveBeenCalledTimes(1);
  await act(async () => change({ installation: true }));
  expect(account.refresh).toHaveBeenCalledTimes(1);

  change({ installation: undefined });
  expect(account.refresh).toHaveBeenCalledTimes(1);
  await act(async () => change({ installation: false }));
  expect(account.refresh).toHaveBeenCalledTimes(2);
  expect(account.refresh.mock.calls[1]?.[2]?.installation).toBe(false);
});

function exactDraft(
  origin: "empty" | "local" | "server",
  version?: string,
  rootId: string | null = null,
): Detail {
  return {
    kind: "address",
    server: { kind: "available" },
    files: [],
    draft: {
      origin,
      local: { message: origin === "local" ? "Here" : "", revision: "local-1" },
      serverDraft: version
        ? {
            userId: "u".repeat(26),
            channelId: channel,
            rootId,
            message: `Remote ${version}`,
            createAt: 100,
            updateAt: 200,
            fileIds: [],
          }
        : null,
      serverVersion: version ?? null,
      serverAdoption: version ? { kind: "ready", fileCount: 1 } : null,
      serverComparison: null,
    },
  };
}

test("prepares an offline file-only working copy without refreshing or writing drafts", async () => {
  const listed = row("", 10, { channelId: fileChannel, fileCount: 1 });
  const fixture = open(signed(), files(known([listed])));
  await waitFor(() => expect(fixture.state()?.status).toBe("ready"));
  fixture.change({ online: false });
  fixture.account.refresh.mockClear();
  fixture.storage.address.mockResolvedValue({
    ...exactDraft("local"),
    files: [
      {
        id: "selected-file",
        document: {
          name: "report.pdf",
          size: "20",
          mimeType: "application/pdf",
        },
        upload: { kind: "selected" },
      },
    ],
  });

  const selection = await fixture.prepare(listed);
  expect(selection).toMatchObject({
    kind: "ready",
    teamId: north,
    address: { channelId: fileChannel },
  });
  expect(fixture.storage.address).toHaveBeenCalledOnce();
  expect(fixture.storage.adopt).not.toHaveBeenCalled();
  expect(fixture.account.refresh).not.toHaveBeenCalled();
});

test("adopts only the confirmed server-only row even when the local revision has blank text", async () => {
  const candidate = row("", 10, {
    origin: "empty",
    serverAlternative: {
      message: "Remote A",
      fileCount: 0,
      editedAt: 200,
      serverVersion: "A",
    },
  });
  const fixture = open(signed(), files(known([candidate])));
  await waitFor(() => expect(fixture.state()?.status).toBe("ready"));
  const fromWindow = exactDraft("empty", "A");
  fixture.storage.address.mockResolvedValue(fromWindow);
  fixture.storage.adopt.mockResolvedValue({
    kind: "adopted",
    draft: { message: "Remote A", revision: "local-2" },
  });

  await expect(fixture.prepare(candidate)).resolves.toMatchObject({
    kind: "ready",
    address: { channelId: channel },
  });
  expect(fixture.storage.adopt).toHaveBeenCalledExactlyOnceWith(
    { channelId: channel },
    fromWindow,
    expect.any(AbortSignal),
  );
  fixture.storage.adopt.mockClear();

  const changed = exactDraft("empty", "B");
  fixture.storage.address.mockResolvedValue(changed);
  await expect(fixture.prepare(candidate)).resolves.toMatchObject({
    kind: "changed",
    detail: changed,
  });
  expect(fixture.storage.adopt).not.toHaveBeenCalled();
});

test("a thread choice rereads changed conditions and keeps both copies until a new explicit choice", async () => {
  const listed = row("Here", 30, { rootId });
  const first = exactDraft("local", "A", rootId);
  const changed = exactDraft("local", "B", rootId);
  const fixture = open(signed(), files(known([listed])));
  await waitFor(() => expect(fixture.state()?.status).toBe("ready"));
  fixture.storage.address
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(changed);
  const selection = await fixture.prepare(listed);
  if (selection.kind !== "choice")
    throw Error("Expected the exact two sources");
  expect(selection.detail).toBe(first);
  const adoption =
    deferred<
      Awaited<ReturnType<WorkingDraftFiles["adoptWorkingServerDraft"]>>
    >();
  fixture.storage.adopt
    .mockReturnValueOnce(adoption.promise)
    .mockResolvedValueOnce({
      kind: "adopted",
      draft: { message: "Remote B", revision: "2" },
    });
  const firstChoice = selection.select("server");
  await expect(selection.select("server")).resolves.toEqual({
    kind: "cancelled",
  });
  adoption.resolve({ kind: "conflict" });
  const retry = await firstChoice;
  if (retry.kind !== "changed") throw Error("Expected a fresh exact selection");
  expect(retry.detail).toBe(changed);
  expect(fixture.storage.adopt).toHaveBeenCalledExactlyOnceWith(
    { channelId: channel, rootId },
    first,
    expect.any(AbortSignal),
  );
  expect(fixture.storage.address).toHaveBeenCalledTimes(2);
  await expect(retry.select("server")).resolves.toMatchObject({
    kind: "ready",
    address: { channelId: channel, rootId },
  });
  expect(fixture.storage.adopt).toHaveBeenLastCalledWith(
    { channelId: channel, rootId },
    changed,
    expect.any(AbortSignal),
  );
});

test.each(["unsupported", "fileLimit", "commandPending"] as const)(
  "does not attempt a known %s server adoption and lets the existing local copy open",
  async (reason) => {
    const listed = row("Here", 10);
    const detail = exactDraft("local", "A");
    if (!detail.draft) throw Error("test fixture");
    detail.draft.serverAdoption =
      reason === "fileLimit"
        ? { kind: reason, fileCount: 11, limit: 10 }
        : { kind: reason };
    const fixture = open(signed(), files(known([listed])));
    await waitFor(() => expect(fixture.state()?.status).toBe("ready"));
    fixture.storage.address.mockResolvedValue(detail);
    const choice = await fixture.prepare(listed);
    if (choice.kind !== "choice") throw Error("Expected the two versions");
    await expect(choice.select("server")).resolves.toEqual({
      kind: "unavailable",
    });
    expect(fixture.storage.adopt).not.toHaveBeenCalled();
    await expect(choice.select("local")).resolves.toMatchObject({
      kind: "ready",
      address: { channelId: channel },
    });
  },
);

test.each(["row", "team", "account", "screen", "sign out"] as const)(
  "retiring the selection by %s drops a late result before adopting",
  async (leave) => {
    const listed = row("Remote A", 10, {
      origin: "server",
      serverVersion: "A",
    });
    const fixture = open(signed(), files(known([listed])));
    await waitFor(() => expect(fixture.state()?.status).toBe("ready"));
    const held = deferred<Detail>();
    fixture.storage.address.mockReturnValueOnce(held.promise);
    const screen = new AbortController();
    const old = fixture.prepare(listed, screen.signal);
    expect(fixture.storage.address).toHaveBeenCalledOnce();
    if (leave === "row") {
      fixture.storage.address.mockResolvedValueOnce(exactDraft("local"));
      await expect(
        fixture.prepare(row("Second", 10, { rootId })),
      ).resolves.toMatchObject({
        kind: "ready",
        address: { channelId: channel, rootId },
      });
    } else if (leave === "team") fixture.change({ teamId: south });
    else if (leave === "account") fixture.change({ signed: signed() });
    else if (leave === "screen") screen.abort();
    else act(() => fixture.account.close());
    held.resolve(exactDraft("server", "A"));
    await expect(old).resolves.toEqual({ kind: "cancelled" });
    expect(fixture.storage.adopt).not.toHaveBeenCalled();
  },
);

test("a confirmed leave cancels a held draft selection and blocks stale rows until recovery", async () => {
  const absent = row("Left", 20);
  const kept = row("Kept", 10, { channelId: fileChannel });
  const fixture = open(signed(), files(known([absent, kept])));
  await waitFor(() => expect(fixture.state()?.status).toBe("ready"));
  const held = deferred<Detail>();
  fixture.storage.address.mockReturnValueOnce(held.promise);
  const started = fixture.prepare(absent);
  fixture.change({ departed: new Set([channel]) });
  expect(fixture.state()?.value?.drafts).toEqual([kept]);
  held.resolve(exactDraft("local"));
  await expect(started).resolves.toEqual({ kind: "cancelled" });
  await expect(fixture.prepare(absent)).resolves.toEqual({
    kind: "unavailable",
  });
  expect(fixture.storage.address).toHaveBeenCalledOnce();
  fixture.change({ departed: new Set() });
  expect(fixture.state()?.value?.drafts).toEqual([absent, kept]);
});

test("a completed adoption from the previous row cannot open over another row", async () => {
  const remote = row("Remote A", 10, { origin: "server", serverVersion: "A" });
  const fixture = open(signed(), files(known([remote])));
  await waitFor(() => expect(fixture.state()?.status).toBe("ready"));
  const held =
    deferred<
      Awaited<ReturnType<WorkingDraftFiles["adoptWorkingServerDraft"]>>
    >();
  fixture.storage.address.mockResolvedValueOnce(exactDraft("server", "A"));
  fixture.storage.adopt.mockReturnValueOnce(held.promise);

  const pending = fixture.prepare(remote);
  await waitFor(() => expect(fixture.storage.adopt).toHaveBeenCalledOnce());
  fixture.storage.address.mockResolvedValueOnce(exactDraft("local"));
  await expect(
    fixture.prepare(row("Other thread", 10, { rootId })),
  ).resolves.toMatchObject({
    kind: "ready",
    address: { channelId: channel, rootId },
  });
  held.resolve({
    kind: "adopted",
    draft: { message: "Remote A", revision: "new" },
  });
  await expect(pending).resolves.toEqual({ kind: "cancelled" });
  expect(fixture.storage.adopt).toHaveBeenCalledOnce();
});

test.each(["local", "server"] as const)(
  "the freshly confirmed catalog retires a held %s draft after its channel disappears",
  async (origin) => {
    const listed = row("Draft", 10, { origin, serverVersion: "A" });
    const fixture = open(signed(), files(known([listed])));
    fixture.change({ confirmedCatalog: fixture.beginCatalog() });
    await waitFor(() => expect(fixture.state()?.status).toBe("ready"));
    const held = deferred<Detail>();
    fixture.storage.address.mockReturnValueOnce(held.promise);
    fixture.storage.adopt.mockResolvedValue({ kind: "conflict" });
    const selecting = fixture.prepare(listed);
    expect(fixture.storage.address).toHaveBeenCalledOnce();

    // A normal team refresh confirms that the earlier catalog member is gone.
    fixture.storage.read.mockResolvedValue(known([]));
    fixture.change({
      catalog: fixtureCatalog(fileChannel),
      confirmedCatalog: fixture.beginCatalog(),
    });
    await waitFor(() => expect(fixture.state()?.value?.drafts).toEqual([]));
    fixture.storage.address.mockResolvedValue({
      ...exactDraft("empty"),
      draft: null,
    });
    held.resolve(exactDraft(origin, origin === "server" ? "A" : undefined));
    const answer = await selecting;
    expect.soft(fixture.storage.adopt).not.toHaveBeenCalled();
    expect(answer).toEqual({ kind: "cancelled" });
  },
);

test("absence from a newly confirmed catalog does not retire a direct draft listed from another team", async () => {
  const listed = row("Direct draft", 10);
  const directory = fixtureCatalog(fileChannel);
  const fixture = open(signed(), files(known([listed])), directory);
  fixture.change({ confirmedCatalog: fixture.beginCatalog() });
  await waitFor(() => expect(fixture.state()?.status).toBe("ready"));
  const held = deferred<Detail>();
  fixture.storage.address.mockReturnValueOnce(held.promise);
  const selecting = fixture.prepare(listed);
  fixture.change({
    catalog: fixtureCatalog(fileChannel),
    confirmedCatalog: fixture.beginCatalog(),
  });
  held.resolve(exactDraft("local"));
  await expect(selecting).resolves.toMatchObject({
    kind: "ready",
    address: { channelId: channel },
  });
});

test("a server clear is not offered as an empty replacement for live local work", async () => {
  const listed = row("Here", 10, {
    serverAlternative: {
      message: "Remote A",
      fileCount: 0,
      editedAt: 200,
      serverVersion: "A",
    },
  });
  const fixture = open(signed(), files(known([listed])));
  await waitFor(() => expect(fixture.state()?.status).toBe("ready"));
  const current = exactDraft("local", "B");
  if (!current.draft?.serverDraft)
    throw Error("Expected the exact stored server row");
  current.draft.serverDraft.message = " \t\uFEFF";
  fixture.storage.address.mockResolvedValue(current);

  const answer = await fixture.prepare(listed);
  expect(answer).toMatchObject({
    kind: "changed",
    detail: { draft: { origin: "local", serverDraft: null } },
  });
  expect(fixture.storage.adopt).not.toHaveBeenCalled();
});

test("draft retries share both failed reads without swallowing later edits", async () => {
  const account = signed();
  account.refresh.mockRejectedValueOnce(Error("offline"));
  const storage = files(known([]));
  storage.read.mockRejectedValueOnce(Error("busy"));
  const { state, retry } = open(account, storage);
  await waitFor(() => expect(state()?.status).toBe("failed"));
  const local = deferred<Drafts>();
  const remote = deferred<boolean>();
  storage.read.mockReturnValueOnce(local.promise);
  account.refresh.mockReturnValueOnce(remote.promise);
  act(() => {
    retry();
    retry();
  });
  expect(storage.read).toHaveBeenCalledTimes(2);
  expect(account.refresh).toHaveBeenCalledTimes(2);
  await act(async () => local.resolve(known([])));
  expect(storage.read).toHaveBeenCalledTimes(2);
  expect(state()?.status).toBe("failed");
  act(retry);
  expect(storage.read).toHaveBeenCalledTimes(2);
  const updated = row("Committed while waiting", 2);
  storage.read.mockResolvedValue(known([updated]));
  const [receive, owner] = account.observe.mock.calls[0];
  await act(async () => {
    account.committed();
    await receive(
      {
        kind: "ownDraftChange",
        channelId: channel,
        rootId,
        change: "upserted",
      },
      owner,
    );
    retry();
  });
  expect(state()?.value?.drafts).toEqual([updated]);
  expect(account.refresh).toHaveBeenCalledTimes(2);
  await act(async () => remote.resolve(true));
  expect(account.refresh).toHaveBeenCalledTimes(3);
  expect(state()?.status).toBe("ready");
  expect(state()?.value?.drafts).toEqual([updated]);
});

test("draft retries from a previous team cannot retry a new failure", async () => {
  const account = signed();
  account.refresh.mockRejectedValue(Error("offline"));
  const { state, change, keepReopen, retry } = open(account, files(known([])));
  await waitFor(() => expect(state()?.status).toBe("failed"));
  const oldRetry = keepReopen.mock.calls[0][1];
  change({ teamId: south });
  await waitFor(() => expect(state()?.status).toBe("failed"));
  act(oldRetry);
  expect(account.refresh).toHaveBeenCalledTimes(2);
  account.refresh.mockResolvedValue(true);
  await act(async () => retry());
  expect(state()?.status).toBe("ready");
  expect(account.refresh).toHaveBeenCalledTimes(3);
});

test.each([true, false])(
  "draft retry needs a directory check newer than the departure (pending check started first: %s)",
  async (stale) => {
    const local = row("Rejoined", 10);
    const account = signed();
    account.refresh.mockRejectedValueOnce(Error("offline"));
    const { state, recheckCatalog, beginCatalog, change, retry } = open(
      account,
      files(known([local])),
      fixtureCatalog(fileChannel),
    );
    await waitFor(() => expect(state()?.status).toBe("failed"));
    const [receive, owner] = account.observe.mock.calls[0];
    const observer = new AbortController();
    const previous = stale ? beginCatalog(observer.signal) : undefined;
    await act(async () =>
      receive(
        { kind: "ownChannelMembership", change: "left", channelId: channel },
        owner,
      ),
    );
    const pending = previous ?? beginCatalog(observer.signal);
    change({ catalogStatus: "refreshing" });
    expect(recheckCatalog).not.toHaveBeenCalled();
    await act(async () => {
      retry();
      retry();
    });
    expect(account.refresh).toHaveBeenCalledTimes(2);
    expect(recheckCatalog).toHaveBeenCalledTimes(stale ? 1 : 0);
    change({
      catalog: fixtureCatalog(channel),
      confirmedCatalog: pending,
      catalogStatus: stale ? "refreshing" : "ready",
    });
    if (stale) {
      expect(state()?.value?.drafts).toEqual([]);
      change({ confirmedCatalog: beginCatalog(), catalogStatus: "ready" });
    }
    await waitFor(() => expect(state()?.value?.drafts).toEqual([local]));
  },
);

test.each(["online", "offline", "unchanged"])(
  "a local draft retry checks unresolved departures only when online (%s)",
  async (mode) => {
    const local = row("Rejoined", 10);
    const storage = files(known([local]));
    const { state, recheckCatalog, account, beginCatalog, change, retry } =
      open(signed(), storage, fixtureCatalog(fileChannel));
    await waitFor(() => expect(state()?.status).toBe("ready"));
    if (mode === "offline") change({ online: false });
    if (mode !== "unchanged") {
      const [receive, owner] = account.observe.mock.calls[0];
      await act(async () =>
        receive(
          { kind: "ownChannelMembership", change: "left", channelId: channel },
          owner,
        ),
      );
    }
    storage.read.mockRejectedValueOnce(Error("busy"));
    await act(async () => account.committed());
    expect(state()?.status).toBe("failed");
    const calls = account.refresh.mock.calls.length;
    await act(async () => {
      retry();
      retry();
    });
    expect(account.refresh).toHaveBeenCalledTimes(calls);
    expect(recheckCatalog).toHaveBeenCalledTimes(mode === "online" ? 1 : 0);
    if (mode === "unchanged") return;
    expect(state()?.value?.drafts).toEqual([]);
    if (mode === "online") {
      change({
        catalog: fixtureCatalog(channel),
        confirmedCatalog: beginCatalog(),
      });
      await waitFor(() => expect(state()?.value?.drafts).toEqual([local]));
    }
  },
);

test("a draft event already syncing does not block retrying a newer departure", async () => {
  const local = row("Rejoined", 10);
  const account = signed();
  account.refresh.mockRejectedValueOnce(Error("offline"));
  const { state, recheckCatalog, beginCatalog, change, retry } = open(
    account,
    files(known([local])),
    fixtureCatalog(fileChannel),
  );
  await waitFor(() => expect(state()?.status).toBe("failed"));
  const [receive, owner] = account.observe.mock.calls[0];
  const held = deferred<boolean>();
  account.refresh.mockReturnValueOnce(held.promise);
  await act(async () => {
    await receive(
      {
        kind: "ownDraftChange",
        channelId: channel,
        rootId,
        change: "upserted",
      },
      owner,
    );
    await receive(
      { kind: "ownChannelMembership", change: "left", channelId: channel },
      owner,
    );
  });
  expect(state()?.value?.drafts).toEqual([]);
  expect(recheckCatalog).not.toHaveBeenCalled();
  act(() => {
    retry();
    retry();
  });
  expect(recheckCatalog).toHaveBeenCalledOnce();
  const confirmedCatalog = beginCatalog();
  await act(async () => held.resolve(true));
  expect(account.refresh).toHaveBeenCalledTimes(2);
  expect(state()?.value?.drafts).toEqual([]);
  change({ catalog: fixtureCatalog(channel), confirmedCatalog });
  await waitFor(() => expect(state()?.value?.drafts).toEqual([local]));
});

test("a retained draft reports both failed sources and only the remaining failure after partial recovery", async () => {
  const account = signed();
  const saved = known([row("Draft", 10)]);
  const storage = files(saved);
  const { state, reopen, retry, change } = open(account, storage);
  await waitFor(() => expect(state()?.status).toBe("ready"));
  account.refresh.mockRejectedValueOnce(Error("network"));
  storage.read.mockRejectedValueOnce(Error("busy"));
  await act(async () => reopen());
  expect(state()?.failure).toEqual({ local: true, sync: true, busy: false });
  const local = deferred<Drafts>();
  storage.read.mockReturnValueOnce(local.promise);
  account.refresh.mockRejectedValueOnce(Error("network"));
  await act(async () => retry());
  expect(state()?.failure).toEqual({ local: true, sync: true, busy: true });
  await act(async () => local.resolve(saved));
  expect(state()?.failure).toEqual({ local: false, sync: true, busy: false });
  change({ online: false });
  expect(state()?.failure).toBeUndefined();
  expect(state()?.status).toBe("offline");
  expect(state()?.value).toEqual(saved);
});

test("a superseded draft publication still reads the newer snapshot after a sync failure", async () => {
  const account = signed();
  const storage = files(known([row("Old", 10)]));
  const { state, reopen, retry } = open(account, storage);
  await waitFor(() => expect(state()?.status).toBe("ready"));
  account.refresh.mockRejectedValueOnce(Error("network"));
  await act(async () => reopen());
  expect(state()?.failure?.sync).toBe(true);
  const updated = known([row("New", 20)]);
  storage.read.mockResolvedValueOnce(updated);
  account.refresh.mockImplementationOnce(
    async (_team, _signal, observation) => {
      observation?.superseded?.();
      return false;
    },
  );
  await act(async () => retry());
  expect(state()?.failure).toBeUndefined();
  expect(state()?.value).toEqual(updated);
});
