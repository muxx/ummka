import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { openDraftEditor } from "./draft-editor.ts";
import { type DraftSendContext, useDraftSend } from "./use-draft-send.ts";

afterEach(cleanup);
async function fixture(message: string, signal?: AbortSignal) {
  const original = { message, revision: "one" };
  const storage = {
    readDraft: vi.fn().mockResolvedValue(original),
    saveDraft: vi.fn().mockImplementation(async ({ message }) => ({
      kind: "saved",
      draft: { message, revision: "next" },
    })),
    submitDraft: vi
      .fn()
      .mockResolvedValue({ kind: "notStaged", draft: original }),
  };
  const editor = await openDraftEditor(storage, { channelId: "c".repeat(26) });
  const account = {
    readChannelMemberCount: vi.fn().mockResolvedValue(12),
    readChannelTimezoneCount: vi.fn().mockResolvedValue(2),
    readAssociatedMentionGroups: vi.fn(),
    searchMentionGroups: vi.fn(),
    readMentionGroupCounts: vi.fn(),
  };
  const ctx: DraftSendContext = {
    signal,
    post: {
      account,
      channel: { id: "c".repeat(26) },
      team: null,
      settings: {
        maxNotificationsPerChannel: "100",
        confirmNotifications: true,
        ldapGroups: false,
        customGroups: false,
      },
      channelPermission: "allowed",
      groupPermission: "denied",
    },
    route: vi.fn().mockResolvedValue({ kind: "post" }),
    performOther: vi.fn(),
    resolveAttempt: vi.fn(),
  };
  const report = vi.fn();
  const sessionIssue = vi.fn();
  const field = createRef<HTMLTextAreaElement>();
  const initialProps: { online: boolean; writable?: boolean } = {
    online: true,
  };
  const hook = renderHook(
    ({ online, writable = true }) =>
      useDraftSend(
        editor,
        writable ? ctx : undefined,
        online,
        field,
        sessionIssue,
        report,
      ),
    { initialProps },
  );
  return { ctx, storage, editor, report, ...hook };
}
test("one accepted warning submits exactly the draft that raised it", async () => {
  const { result, storage, report } = await fixture("@here lunch");
  await act(() => result.current.begin());
  expect(result.current.confirmation).toMatchObject({
    kind: "here",
    members: 11,
  });
  expect(storage.submitDraft).not.toHaveBeenCalled();
  await act(async () => {
    await Promise.all([result.current.confirm(), result.current.confirm()]);
  });
  expect(storage.submitDraft).toHaveBeenCalledExactlyOnceWith({
    channelId: "c".repeat(26),
    revision: "one",
  });
  expect(result.current.confirmation).toBeNull();
  expect(report).not.toHaveBeenCalled();
});
test("retiring the edit surface cancels a prepared route before it can send", async () => {
  const { ctx, result, rerender, storage } = await fixture("Keep for copying");
  let finishRoute!: (route: { kind: "post" }) => void;
  vi.mocked(ctx.route).mockReturnValueOnce(
    new Promise((resolve) => {
      finishRoute = resolve;
    }),
  );
  let running!: Promise<void>;
  act(() => {
    running = result.current.begin();
  });
  await waitFor(() => expect(ctx.route).toHaveBeenCalledOnce());
  const signal = vi.mocked(ctx.route).mock.calls[0][1];
  rerender({ online: true, writable: false });
  expect(signal.aborted).toBe(true);
  expect(result.current.busy).toBe(false);
  await act(async () => {
    finishRoute({ kind: "post" });
    await running;
  });
  expect(storage.submitDraft).not.toHaveBeenCalled();
});
test("a local edit, an offline event, or cancellation invalidates an offered warning", async () => {
  for (const reason of ["edited", "offline", "cancel"]) {
    const { editor, result, storage, rerender, unmount } =
      await fixture("@all release");
    await act(() => result.current.begin());
    const confirm = result.current.confirm;
    act(() => {
      if (reason === "edited") editor.edit("updated");
      if (reason === "offline") rerender({ online: false });
      if (reason === "cancel") result.current.back();
    });
    await act(() => confirm());
    expect(result.current.confirmation).toBeNull();
    expect(storage.submitDraft).not.toHaveBeenCalled();
    unmount();
    await editor.flush();
  }
});
test("ordinary text sends immediately and slash commands never enter outgoing messages", async () => {
  const plain = await fixture("no mention");
  await act(() => plain.result.current.begin());
  expect(plain.storage.submitDraft).toHaveBeenCalledOnce();
  expect(plain.ctx.post.account.readChannelMemberCount).not.toHaveBeenCalled();
  const command = await fixture("/me @all");
  vi.mocked(command.ctx.route).mockResolvedValue({ kind: "command" });
  await act(() => command.result.current.begin());
  expect(command.ctx.performOther).toHaveBeenCalledOnce();
  expect(command.storage.submitDraft).not.toHaveBeenCalled();
  expect(
    command.ctx.post.account.readChannelMemberCount,
  ).not.toHaveBeenCalled();
});

test("a thread's lifetime invalidates a reply confirmation before the editor unmounts", async () => {
  const owner = new AbortController();
  const { result, storage, report } = await fixture(
    "@here lunch",
    owner.signal,
  );
  await act(() => result.current.begin());
  expect(result.current.confirmation?.kind).toBe("here");
  await act(async () => {
    owner.abort();
    await result.current.confirm();
    await result.current.begin();
  });
  expect(storage.submitDraft).not.toHaveBeenCalled();
  expect(report).not.toHaveBeenCalled();
});
