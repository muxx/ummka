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
