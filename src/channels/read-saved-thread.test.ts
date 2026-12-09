import { expect, test, vi } from "vitest";
import { reply, root } from "./navigation-app.test-utils.tsx";
import { readSavedThread, threadHistoryAccount } from "./read-saved-thread.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

test("a new visit rechecks a saved refusal and only displays a newly readable SQLite window", async () => {
  const account = {
    readThreadWindow: vi.fn<WorkspaceConnection["readThreadWindow"]>(),
    readThreadPage: vi.fn<WorkspaceConnection["readThreadPage"]>(),
    readPostAnchor: vi.fn<WorkspaceConnection["readPostAnchor"]>(),
    readPostDestination: vi.fn<WorkspaceConnection["readPostDestination"]>(),
  };
  account.readPostAnchor.mockResolvedValue({
    post: root,
    postId: root.id,
    channelId: root.channelId,
    rootId: null,
  });
  const ready = {
    kind: "ready",
    root,
    replies: [],
    up: { kind: "end" },
    down: { kind: "end" },
  } as const;
  account.readThreadWindow
    .mockResolvedValueOnce({ kind: "unavailable", reason: "root" })
    .mockResolvedValueOnce({ ...ready, replies: [] });
  const address = {
    teamId: "t".repeat(26),
    channelId: root.channelId,
    rootId: root.id,
    collapsedThreads: false,
  };
  const signal = new AbortController().signal;
  const read = () =>
    readSavedThread(account, address, undefined, undefined, undefined, signal);
  await expect(read()).resolves.toMatchObject({ snapshot: ready });
  expect(account.readThreadPage).toHaveBeenCalledOnce();
  account.readThreadWindow.mockResolvedValue({
    kind: "unavailable",
    reason: "root",
  });
  await expect(read()).resolves.toMatchObject({
    snapshot: { kind: "unavailable", reason: "root" },
  });
});

test("a fresh visit to a deleted root exposes no draft or saved bodies", async () => {
  const refusal = { kind: "unavailable", reason: "deleted" } as const;
  const account = {
    readThreadWindow: vi.fn().mockResolvedValue(refusal),
    readThreadPage: vi.fn(),
    readPostAnchor: vi.fn(),
    readPostDestination: vi.fn(),
  };
  expect(
    await readSavedThread(
      account,
      {
        teamId: "t".repeat(26),
        channelId: root.channelId,
        rootId: root.id,
        collapsedThreads: true,
      },
      undefined,
      undefined,
      undefined,
      new AbortController().signal,
    ),
  ).toEqual({ snapshot: refusal });
  expect(account.readPostAnchor).not.toHaveBeenCalled();
  expect(account.readThreadPage).not.toHaveBeenCalled();
});

test("an empty forward refresh reads the signed tail even when its old reply cursor disappeared", async () => {
  const account = {
    lifetime: new AbortController().signal,
    readSavedProfiles: vi.fn(),
    completeThreadHistory: vi.fn(async () => {}),
    readThreadPage: vi
      .fn()
      .mockResolvedValue({ kind: "page", root, replies: [], next: null }),
    readThreadWindow: vi.fn<WorkspaceConnection["readThreadWindow"]>(
      async ({ position }) =>
        position.kind === "latest"
          ? {
              kind: "ready",
              root,
              replies: [],
              up: { kind: "end" },
              down: { kind: "end" },
            }
          : { kind: "unavailable", reason: "reply" },
    ),
  };
  const page = await threadHistoryAccount(
    account,
    "t".repeat(26),
  ).readThreadPage({
    rootId: root.id,
    channelId: root.channelId,
    collapsedThreads: true,
    direction: "down",
    cursor: { id: reply.id, createAt: reply.createAt },
  });
  expect(account.completeThreadHistory).toHaveBeenCalledWith(
    expect.objectContaining({ rootId: root.id }),
    false,
  );
  expect(page).toMatchObject({ kind: "page", stored: { root, replies: [] } });
});

test("uses a saved neighbor before trying to revalidate a deleted reading anchor", async () => {
  const account = {
    readThreadWindow: vi
      .fn<WorkspaceConnection["readThreadWindow"]>()
      .mockResolvedValueOnce({ kind: "unavailable", reason: "reply" })
      .mockResolvedValueOnce({
        kind: "ready",
        root,
        replies: [reply],
        up: { kind: "end" },
        down: { kind: "end" },
      }),
    readThreadPage: vi.fn(),
    readPostAnchor: vi.fn(() => new Promise<never>(() => {})),
    readPostDestination: vi.fn(),
  };
  const id = "x".repeat(26);
  const address = {
    teamId: "t".repeat(26),
    channelId: root.channelId,
    rootId: root.id,
    collapsedThreads: true,
  };
  const result = await readSavedThread(
    account,
    address,
    { id, nextId: reply.id, top: 123, offset: 8, atEnd: false },
    undefined,
    undefined,
    new AbortController().signal,
  );
  expect(result).toMatchObject({
    snapshot: { kind: "ready", replies: [reply] },
    place: { id: reply.id, top: 123, offset: 8 },
  });
  expect(account.readPostAnchor).not.toHaveBeenCalled();
});

test("restores the visible reply after a delayed signed page expands a 120-row window", async () => {
  const rows = Array.from({ length: 180 }, (_, i) => ({
    ...reply,
    id: String(i + 1).padStart(26, "p"),
    createAt: i + 1,
  }));
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const account = {
    lifetime: new AbortController().signal,
    readSavedProfiles: vi.fn(),
    completeThreadHistory: vi.fn(async () => {}),
    readThreadPage: vi.fn(async () => {
      await held;
      return {
        kind: "page" as const,
        root: { ...root, rootId: "", messageSource: undefined },
        replies: rows
          .slice(120)
          .map((r) => ({ ...r, rootId: root.id, messageSource: undefined })),
        next: null,
      };
    }),
    readThreadWindow: vi.fn<WorkspaceConnection["readThreadWindow"]>(
      async ({ position }) => ({
        kind: "ready",
        root,
        replies:
          position.kind === "around" && position.postId === rows[11].id
            ? rows.slice(0, 120)
            : rows.slice(60),
        up: { kind: "end" },
        down: { kind: "local", cursor: rows[119] },
      }),
    ),
  };
  const adapter = threadHistoryAccount(account, "t".repeat(26), () => ({
    id: rows[11].id,
    top: 32,
    atEnd: false,
  }));
  const read = adapter.readThreadPage(
    {
      rootId: root.id,
      channelId: root.channelId,
      collapsedThreads: true,
      direction: "down",
      cursor: rows[119],
    },
    undefined,
    true,
  );
  expect(account.readThreadWindow).not.toHaveBeenCalled();
  release();
  const result = await read;
  expect(result).toMatchObject({
    kind: "page",
    stored: { replies: rows.slice(0, 120), down: { status: "ready" } },
  });
});

test("restores the pixel position within a root and selects its adjacent reply window", async () => {
  const snapshot = {
    kind: "ready",
    root,
    replies: [reply],
    up: { kind: "end" },
    down: { kind: "end" },
  } as const;
  const account = {
    readThreadWindow: vi.fn().mockResolvedValue(snapshot),
    readThreadPage: vi.fn(),
    readPostAnchor: vi.fn(),
    readPostDestination: vi.fn(),
  };
  const place = { top: 43, atEnd: false, nextId: reply.id };
  const address = {
    teamId: "t".repeat(26),
    channelId: root.channelId,
    rootId: root.id,
    collapsedThreads: true,
  };
  const result = await readSavedThread(
    account,
    address,
    place,
    undefined,
    undefined,
    new AbortController().signal,
  );
  expect(result).toEqual({ snapshot, place });
  expect(account.readThreadWindow).toHaveBeenCalledWith({
    ...address,
    limit: 120,
    position: { kind: "around", postId: reply.id },
  });
  expect(
    await readSavedThread(
      account,
      address,
      { top: 43, atEnd: false },
      undefined,
      undefined,
      new AbortController().signal,
    ),
  ).toEqual({ snapshot, place: { top: 43, atEnd: false } });
});
