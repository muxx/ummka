import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { type ReactNode, useLayoutEffect } from "react";
import { afterEach, expect, test, vi } from "vitest";
import {
  ResponseError,
  type ScheduledPost,
} from "../../vendor/mattermost/index.js";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import type { ChannelEventNotice } from "../mattermost/account-channel-events.ts";
import {
  ChannelEventTargetContext,
  type OpenEventTarget,
  useAccountPostObserver,
} from "./use-account-post-observer.ts";
import { useScheduledPostList } from "./use-scheduled-post-list.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

afterEach(cleanup);

const team = "a".repeat(26);
const other = "b".repeat(26);
const appointment = {
  id: "s".repeat(26),
  userId: "u".repeat(26),
  channelId: "c".repeat(26),
  rootId: "",
  message: "Rehearsal",
  scheduledAt: 1600,
  createAt: 1234,
  updateAt: 1234,
  deleteAt: 0,
  processedAt: 0,
  errorCode: "",
  props: {},
} satisfies ScheduledPost;
const moved = { ...appointment, scheduledAt: 1800 };
const change = {
  kind: "ownScheduledPostChange",
  change: "upserted",
  scheduledPostId: appointment.id,
  channelId: appointment.channelId,
  rootId: null,
} satisfies ChannelEventNotice;
const posted = { kind: "posts", changes: [] } satisfies ChannelEventNotice;
const reaction = {
  kind: "reactions",
  addresses: [],
} satisfies ChannelEventNotice;
const reconcile = { kind: "reconcile" } satisfies ChannelEventNotice;

function gate() {
  let accept!: (result: boolean) => void;
  const promise = new Promise<boolean>((resolve) => {
    accept = resolve;
  });
  return { promise, accept: () => accept(true) };
}

function EventProvider({
  account,
  history,
  sessionIssue,
  children,
}: {
  account: WorkspaceConnection;
  history: OpenEventTarget["apply"];
  sessionIssue: (issue: "session" | "unauthorized") => void;
  children: ReactNode;
}) {
  const events = useAccountPostObserver(account, sessionIssue);
  const { active } = events;
  useLayoutEffect(() => {
    const owner = new AbortController();
    active.current = {
      apply: history,
      signal: owner.signal,
      suppressDesktopNotification: () => false,
    };
    return () => {
      active.current = null;
      owner.abort();
    };
  }, [active, history]);
  return (
    <ChannelEventTargetContext.Provider value={events}>
      {children}
    </ChannelEventTargetContext.Provider>
  );
}

function fixture() {
  const read = vi
    .fn<WorkspaceConnection["readStoredScheduledPosts"]>()
    .mockResolvedValue({ team: null, directChannels: null });
  const refresh = vi.fn<WorkspaceConnection["refreshStoredScheduledPosts"]>();
  const observe = vi.fn<WorkspaceConnection["observeChannelEvents"]>(
    async (_, signal) =>
      new Promise((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      ),
  );
  const account = {
    readStoredScheduledPosts: read,
    refreshStoredScheduledPosts: refresh,
    observeChannelEvents: observe,
  } as unknown as WorkspaceConnection;
  const history = vi.fn().mockResolvedValue(undefined);
  const sessionIssue = vi.fn();
  const view = renderHook(
    ({
      selected,
      enabled,
      open,
      online,
    }: {
      selected: string;
      enabled: boolean;
      open: boolean;
      online: boolean;
    }) =>
      useScheduledPostList(
        {
          connection: account,
          online,
          team: { id: selected } as TeamWorkspace["team"],
          policy: {
            server: {
              value: { scheduledPostsEnabled: enabled },
            },
          } as TeamWorkspace["policy"],
        },
        open,
      ),
    {
      wrapper: ({ children }) => (
        <EventProvider
          account={account}
          history={history}
          sessionIssue={sessionIssue}
        >
          {children}
        </EventProvider>
      ),
      initialProps: {
        selected: team,
        enabled: true,
        open: false,
        online: true,
      },
    },
  );
  async function deliver(notice: ChannelEventNotice) {
    await act(async () => {
      const [apply, signal] = observe.mock.calls[0];
      await apply(notice, signal);
    });
  }
  return {
    ...view,
    read,
    refresh,
    deliver,
    history,
    sessionIssue,
    observe,
    select: (
      options: Partial<{
        selected: string;
        enabled: boolean;
        open: boolean;
        online: boolean;
      }> = {},
    ) =>
      view.rerender({
        selected: team,
        enabled: true,
        open: true,
        online: true,
        ...options,
      }),
  };
}

test("coalesces signed schedule notices during a GET without delaying the history consumer", async () => {
  const view = fixture();
  const pending = gate();
  const followup = gate();
  view.refresh
    .mockReturnValueOnce(pending.promise)
    .mockReturnValueOnce(followup.promise);

  expect(view.result.current.state.status).toBe("closed");
  await view.deliver(change);
  expect(view.refresh).not.toHaveBeenCalled();
  view.select();
  await waitFor(() => expect(view.refresh).toHaveBeenCalledOnce());
  expect(view.result.current.state).toMatchObject({
    status: "refreshing",
    team: null,
    directChannels: null,
  });
  await view.deliver(change);
  await view.deliver({ ...change, change: "deleted" });
  await view.deliver(posted);
  await view.deliver(reaction);
  expect(view.history.mock.calls.map(([notice]) => notice)).toEqual([
    posted,
    reaction,
  ]);
  expect(view.observe).toHaveBeenCalledOnce();
  expect(view.refresh).toHaveBeenCalledExactlyOnceWith(
    team,
    true,
    expect.any(AbortSignal),
  );

  view.read.mockResolvedValue({ team: [appointment], directChannels: [] });
  await act(async () => pending.accept());
  await waitFor(() => expect(view.refresh).toHaveBeenCalledTimes(2));
  expect(view.result.current.state).toMatchObject({
    status: "refreshing",
    rows: [appointment],
  });
  view.read.mockResolvedValue({ team: [moved], directChannels: [] });
  await act(async () => followup.accept());
  await waitFor(() =>
    expect(view.result.current.state).toMatchObject({
      status: "ready",
      rows: [moved],
      directChannels: [],
    }),
  );
  expect(view.refresh).toHaveBeenCalledTimes(2);

  view.refresh.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 503 })),
  );
  await view.deliver(change);
  await waitFor(() =>
    expect(view.result.current.state).toMatchObject({
      status: "failed",
      rows: [moved],
    }),
  );
  await view.deliver(posted);
  expect(view.history).toHaveBeenCalledTimes(3);
  expect(view.sessionIssue).not.toHaveBeenCalled();

  view.refresh.mockImplementationOnce(async () => {
    view.read.mockResolvedValue({ team: [], directChannels: [] });
    return true;
  });
  act(view.result.current.retry);
  await waitFor(() =>
    expect(view.result.current.state).toMatchObject({
      status: "ready",
      team: [],
      directChannels: [],
    }),
  );
  expect(view.refresh).toHaveBeenCalledTimes(4);
});

test("aborts the old team before starting another and stops disclosing rows when the policy turns off", async () => {
  const view = fixture();
  const old = gate();
  const replacement = gate();
  view.read.mockImplementation(async (selected) => ({
    team: selected === team ? [appointment] : [moved],
    directChannels: [],
  }));
  view.refresh
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(replacement.promise);
  view.select();
  await waitFor(() => expect(view.refresh).toHaveBeenCalledOnce());
  view.select({ selected: other });
  const [, , previous] = view.refresh.mock.calls[0];
  expect(previous?.aborted).toBe(true);
  await waitFor(() => expect(view.result.current.state.rows).toEqual([moved]));
  expect(view.refresh).toHaveBeenCalledOnce();

  await act(async () => old.accept());
  await waitFor(() => expect(view.refresh).toHaveBeenCalledTimes(2));
  expect(view.refresh.mock.calls[1]).toEqual([
    other,
    true,
    expect.any(AbortSignal),
  ]);
  const [, , current] = view.refresh.mock.calls[1];
  view.select({ selected: other, enabled: false });
  expect(current?.aborted).toBe(true);
  expect(view.result.current.state).toMatchObject({
    status: "closed",
    rows: [],
  });
  await view.deliver(change);
  await act(async () => replacement.accept());
  expect(view.refresh).toHaveBeenCalledTimes(2);
  expect(view.result.current.state).toMatchObject({
    status: "closed",
    rows: [],
  });
});

test("retains cached scopes offline, then reconciles missed events using the same subscription", async () => {
  const view = fixture();
  view.read.mockResolvedValue({ team: null, directChannels: [appointment] });
  view.select({ online: false });
  await waitFor(() =>
    expect(view.result.current.state).toMatchObject({
      status: "offline",
      team: null,
      rows: [appointment],
    }),
  );
  await view.deliver(reconcile);
  expect(view.refresh).not.toHaveBeenCalled();

  const first = { ...appointment, id: "a".repeat(26) };
  const earlier = { ...appointment, id: "z".repeat(26), createAt: 1233 };
  const later = { ...appointment, id: "b".repeat(26), scheduledAt: 1800 };
  view.read.mockResolvedValue({
    team: [first, later],
    directChannels: [earlier, appointment],
  });
  view.refresh.mockResolvedValue(true);
  view.select();
  await waitFor(() =>
    expect(view.result.current.state).toMatchObject({
      status: "ready",
      rows: [earlier, first, appointment, later],
    }),
  );
  expect(view.refresh).toHaveBeenCalledOnce();
  const pending = gate();
  view.refresh.mockReturnValueOnce(pending.promise);
  await view.deliver(reconcile);
  expect(view.refresh).toHaveBeenCalledTimes(2);
  expect(view.history).toHaveBeenCalledTimes(2);
  expect(view.observe).toHaveBeenCalledOnce();
  view.select({ online: false });
  expect(view.refresh.mock.calls[1][2]?.aborted).toBe(true);
  expect(view.result.current.state).toMatchObject({
    status: "offline",
    rows: [earlier, first, appointment, later],
  });
  await view.deliver(change);
  await act(async () => pending.accept());
  expect(view.refresh).toHaveBeenCalledTimes(2);
  view.select();
  await waitFor(() => expect(view.result.current.state.status).toBe("ready"));
  expect(view.refresh).toHaveBeenCalledTimes(3);
  view.select({ open: false });
  await view.deliver(change);
  expect(view.refresh).toHaveBeenCalledTimes(3);
  expect(view.result.current.state).toMatchObject({
    status: "closed",
    rows: [],
  });
});

test.each([true, false])(
  "retains rows and the correct first-frame status with online=%s while SQLite is held",
  async (online) => {
    const view = fixture();
    const stored = { team: [appointment], directChannels: [] };
    view.read.mockResolvedValue(stored);
    view.refresh.mockResolvedValue(true);
    view.select({ online });
    const settled = online ? "ready" : "offline";
    await waitFor(() =>
      expect(view.result.current.state).toMatchObject({
        status: settled,
        rows: [appointment],
      }),
    );
    view.select({ open: false });
    const before = view.refresh.mock.calls.length;
    const reads = view.read.mock.calls.length;

    let finish!: (value: typeof stored) => void;
    view.read.mockReturnValueOnce(
      new Promise<typeof stored>((resolve) => {
        finish = resolve;
      }),
    );
    view.select({ online });
    expect(view.read).toHaveBeenCalledTimes(reads + 1);
    expect(view.result.current.state).toMatchObject({
      status: online ? "refreshing" : "offline",
      rows: [appointment],
    });
    expect(view.refresh).toHaveBeenCalledTimes(before);

    await act(async () => finish(stored));
    await waitFor(() =>
      expect(view.result.current.state).toMatchObject({
        status: settled,
        rows: [appointment],
      }),
    );
    expect(view.refresh).toHaveBeenCalledTimes(before + Number(online));
  },
);
