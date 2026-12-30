import {
  androidBack,
  type DraftFileOwner,
  deferred,
  mount,
  unreadInbox,
} from "./workspace-thread-mount.test-utils.tsx";

// Install the native mocks before importing Tauri.

import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, onTestFinished, test, vi } from "vitest";
import * as buildPlatform from "../build-platform";
import { isAndroid, isMobile, usesMacOSOverlay } from "../build-platform.ts";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import { sidebarReadsFor } from "../mattermost/sidebar-read-queue.ts";
import { workspaceServerPolicy } from "../mattermost/workspace-preferences.ts";
import { compactScreenMotion } from "./android-screen-motion.test-utils.ts";
import type { OpenEventTarget } from "./use-account-post-observer.ts";
import {
  simulateBarCollapse,
  watchEditSizes,
} from "./workspace-dom.test-utils.ts";
import {
  design,
  foreign,
  general,
  page,
  reply,
  root,
  secondRoot,
  team,
  userId,
} from "./workspace-thread.test-utils.ts";
import {
  invokeOwnAction,
  ownPostRights,
} from "./workspace-thread-actions.test-utils.tsx";

test.skipIf(buildPlatform.targetPlatform !== "linux")(
  "Linux opens a recovered reply from Drafts and sends its stored revision without file selection",
  async () => {
    const choose = vi.fn<DraftFileOwner["choose"]>();
    const { account, replyDraft } = mountVersionedReplyDraft(undefined, {
      choose,
    });
    account.submitDraft.mockResolvedValue({
      kind: "sending",
      draft: { message: "", revision: "sent", clearedBySubmission: true },
      completion: Promise.resolve({ kind: "confirmed" }),
    });
    fireEvent.click(await screen.findByRole("button", { name: /^Drafts/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: /Local reply draft/ }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Continue from this device" }),
    );
    const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Reply in thread…",
    });
    await waitFor(() => expect(field.value).toBe(replyDraft.message));
    const thread = screen.getByRole("complementary", { name: "Thread" });
    fireEvent.click(
      within(thread).getByRole("button", { name: "Send message" }),
    );
    await waitFor(() =>
      expect(account.submitDraft).toHaveBeenCalledExactlyOnceWith({
        channelId: general,
        rootId: root.id,
        revision: "r1",
      }),
    );
    await waitFor(() => expect(field.value).toBe(""));
    expect(choose).not.toHaveBeenCalled();
  },
);

test.skipIf(!buildPlatform.targetPlatform).each([true, false])(
  "retry a failed initial draft read from the sidebar (online: %s)",
  async (online) => {
    const readWorkingDrafts = vi
      .fn<DraftFileOwner["readWorkingDrafts"]>()
      .mockRejectedValue(Error("Read failed"));
    const account = mount(true, online, {
      workingDrafts: {
        readWorkingDrafts,
        readWorkingDraft: vi.fn(),
        adoptWorkingServerDraft: vi.fn(),
      },
    });
    const message = await screen.findByText("Couldn’t read drafts.");
    const notice = message.closest(".workspace-notice");
    if (!(notice instanceof HTMLElement))
      throw Error("Missing draft recovery notice");
    expect(screen.queryByRole("button", { name: /^Drafts/ })).toBeNull();
    readWorkingDrafts.mockResolvedValue({
      kind: "list",
      server: { kind: "available" },
      drafts: [],
    });
    const refreshes = account.refreshStoredSyncedDrafts.mock.calls.length;
    if (!online) expect(refreshes).toBe(0);
    const reads = readWorkingDrafts.mock.calls.length;
    const retry = within(notice).getByRole("button");
    fireEvent.click(retry);
    fireEvent.click(retry);
    await waitFor(() =>
      expect(screen.queryByText("Couldn’t read drafts.")).toBeNull(),
    );
    expect(account.refreshStoredSyncedDrafts).toHaveBeenCalledTimes(refreshes);
    expect(readWorkingDrafts).toHaveBeenCalledTimes(reads + 1);
    expect(screen.queryByRole("button", { name: /^Drafts/ })).toBeNull();
  },
);

type DraftList = Awaited<ReturnType<DraftFileOwner["readWorkingDrafts"]>>;
const channelDraft: DraftList["drafts"][number] = {
  channelId: general,
  rootId: null,
  origin: "local",
  message: "Channel draft",
  editedAt: 100,
  fileCount: 0,
  serverAlternative: null,
};
const draftList = (drafts: DraftList["drafts"]): DraftList => ({
  kind: "list",
  server: { kind: "available" },
  drafts,
});

const generalComposer = () =>
  screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #General…",
  });

function mountSavedChannelDraft() {
  const view = mountSidebarDrafts(Promise.resolve(draftList([channelDraft])));
  view.account.readDraft.mockResolvedValue({
    message: channelDraft.message,
    revision: "saved",
  });
  return view;
}

function mountSidebarDrafts(
  initial = Promise.resolve(draftList([])),
  options: Parameters<typeof mount>[2] = {},
) {
  const readWorkingDrafts = vi
    .fn<DraftFileOwner["readWorkingDrafts"]>()
    .mockReturnValue(initial);
  const account = mount(true, true, {
    ...options,
    workingDrafts: {
      readWorkingDrafts,
      readWorkingDraft: vi.fn(),
      adoptWorkingServerDraft: vi.fn(),
    },
  });
  const entry = () => screen.queryByRole("button", { name: /^Drafts/ });
  async function publish(drafts: DraftList["drafts"]) {
    const notify = account.subscribeToDraftChanges.mock.calls.at(-1)?.[0];
    if (!notify) throw Error("Missing draft subscription");
    readWorkingDrafts.mockResolvedValue(draftList(drafts));
    await act(async () => {
      notify();
    });
  }
  async function forgetSnapshot() {
    const notify = account.subscribeToDraftChanges.mock.calls.at(-1)?.[0];
    if (!notify) throw Error("Missing draft subscription");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    readWorkingDrafts.mockResolvedValue({
      ...draftList([]),
      server: { kind: "unloaded" },
    });
    await act(async () => {
      notify();
    });
    return notify;
  }
  return { account, entry, publish, readWorkingDrafts, forgetSnapshot };
}

test.skipIf(!isAndroid)(
  "the draft loading delay restarts when Channels closes",
  async () => {
    const { forgetSnapshot } = mountSavedChannelDraft();
    await screen.findByText(root.message);
    fireEvent.click(screen.getByRole("button", { name: "Open channels" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Drafts/ }));
    const ui = within(await screen.findByRole("region", { name: "Drafts" }));
    await ui.findByRole("button", { name: /Channel draft/ });
    await forgetSnapshot();
    act(() => vi.advanceTimersByTime(600));
    fireEvent.click(screen.getByRole("button", { name: "Open channels" }));
    act(() => vi.advanceTimersByTime(1500));
    fireEvent.click(screen.getByRole("button", { name: "Close channels" }));
    act(() => vi.advanceTimersByTime(999));
    expect(ui.queryByText("Loading drafts…")).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(ui.getByText("Loading drafts…")).toBeTruthy();
  },
);

test.skipIf(!buildPlatform.targetPlatform).each(["empty", "local", "error"])(
  "an open draft list waits for a confirmed snapshot after its last local draft disappears (%s)",
  async (answer) => {
    const { account, readWorkingDrafts, publish, forgetSnapshot } =
      mountSidebarDrafts(Promise.resolve(draftList([channelDraft])));
    fireEvent.click(await screen.findByRole("button", { name: /^Drafts/ }));
    const pane = await screen.findByRole("region", { name: "Drafts" });
    const ui = within(pane);
    await ui.findByRole("button", { name: /Channel draft/ });
    pane.focus();
    const notify = await forgetSnapshot();
    expect(ui.queryByText("No drafts")).toBeNull();
    expect(ui.queryByRole("button", { name: /Channel draft/ })).toBeNull();
    const reads = readWorkingDrafts.mock.calls.length;
    const refreshes = account.refreshStoredSyncedDrafts.mock.calls.length;
    act(() => vi.advanceTimersByTime(999));
    expect(ui.queryByText("Loading drafts…")).toBeNull();
    if (answer === "empty") {
      act(() => vi.advanceTimersByTime(1));
      expect(ui.getByText("Loading drafts…").getAttribute("role")).toBe(
        "status",
      );
      expect(ui.queryByText("No drafts")).toBeNull();
    }
    expect(readWorkingDrafts).toHaveBeenCalledTimes(reads);
    expect(account.refreshStoredSyncedDrafts).toHaveBeenCalledTimes(refreshes);
    if (answer === "error") {
      readWorkingDrafts.mockRejectedValue(new Error("Cannot read drafts"));
      await act(async () => {
        notify();
      });
      expect(ui.getByText("Couldn’t read drafts.")).toBeTruthy();
    } else {
      await publish(answer === "empty" ? [] : [channelDraft]);
      expect(
        answer === "empty"
          ? ui.getByText("No drafts")
          : ui.getByRole("button", { name: /Channel draft/ }),
      ).toBeTruthy();
    }
    act(() => vi.advanceTimersByTime(5000));
    expect(ui.queryByText("Loading drafts…")).toBeNull();
    expect(document.activeElement).toBe(pane);
  },
);

test.skipIf(!buildPlatform.targetPlatform)(
  "draft titles use the first nonempty root line only in the current channel",
  async () => {
    const unknown = "z".repeat(26);
    const drafts = draftList([
      channelDraft,
      { ...channelDraft, rootId: root.id },
      { ...channelDraft, rootId: secondRoot.id },
      { ...channelDraft, channelId: design, rootId: root.id },
      { ...channelDraft, channelId: unknown, rootId: root.id },
      { ...channelDraft, channelId: unknown },
    ]);
    mountSidebarDrafts(Promise.resolve(drafts), {
      contents: { message: "  \n  First line  \nNext line" },
    });
    await generalComposer();
    fireEvent.click(await screen.findByRole("button", { name: /^Drafts/ }));
    const titles = () =>
      [...document.querySelectorAll(".working-draft-row-button strong")].map(
        (node) => node.textContent,
      );
    await waitFor(() =>
      expect(titles()).toEqual([
        "# General",
        "First line",
        "Thread reply · # General",
        "Thread reply · # Design",
        "Thread reply",
        "Drafts",
      ]),
    );
  },
);

test.runIf(isAndroid)(
  "a refused Quick Switch keeps the new draft out of the sidebar",
  async () => {
    mockIPC(async () => undefined);
    onTestFinished(clearMocks);
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(390);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
    const { account, entry, publish } = mountSidebarDrafts();
    const read = account.readChannelWindow.getMockImplementation();
    if (!read) throw Error("Missing channel timeline fixture");
    account.readChannelWindow.mockImplementation(async (q) =>
      q.channelId === design
        ? {
            posts: [
              {
                ...root,
                channelId: design,
                id: secondRoot.id,
                rootId: null,
                messageSource: null,
                message: "Saved Design row",
              },
            ],
            older: { kind: "end" },
            newer: { kind: "end" },
            firstInaccessiblePostTime: 0,
          }
        : read(q),
    );
    await screen.findByText(root.message);
    fireEvent.click(screen.getByRole("button", { name: "Design" }));
    await screen.findByText("Saved Design row");
    fireEvent.click(screen.getByRole("button", { name: "General" }));
    const main = await generalComposer();
    fireEvent.change(main, { target: { value: channelDraft.message } });
    await publish([channelDraft]);
    expect(entry()).toBeNull();
    const save = deferred<null>();
    account.selectSidebarChannel.mockClear().mockReturnValueOnce(save.promise);
    fireEvent.click(screen.getByRole("button", { name: "Find a channel" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Find a channel" }),
    );
    fireEvent.change(dialog.getByRole("combobox"), {
      target: { value: "Design" },
    });
    fireEvent.click(await dialog.findByRole("option", { name: "Design" }));
    await waitFor(() =>
      expect(account.selectSidebarChannel).toHaveBeenCalledOnce(),
    );
    expect(entry()).toBeNull();
    await act(async () => save.resolve(null));
    expect(await generalComposer()).toBe(main);
    expect(entry()).toBeNull();
  },
);

function mountSidebarPicker(
  initial: Promise<DraftList>,
  picker?: Promise<void>,
  upload?: Promise<void>,
) {
  const file = {
    id: "selected-id",
    document: { name: "notes.txt", size: "16", mimeType: "text/plain" },
    upload: {
      kind: "ready",
      id: "a".repeat(26),
      name: "notes.txt",
      size: "16",
    },
  } as const;
  let attached = false;
  return mountSidebarDrafts(initial, {
    directoryPermissions: [...ownPostRights, "upload_file"],
    fileActions: {
      choose: async () => {
        await picker;
        attached = true;
        return [{ kind: "added", file }];
      },
      startUpload: async () => {
        await upload;
        return file;
      },
      read: async (place) => ({
        files: attached && place.channelId === general ? [file] : [],
        channelDenial: null,
      }),
    },
  });
}

test.runIf(buildPlatform.hasDocumentPicker && !isMobile)(
  "a late attachment does not expose a new draft in the next channel",
  async () => {
    const picker = deferred<void>();
    const { entry, publish } = mountSidebarPicker(
      Promise.resolve(draftList([])),
      picker.promise,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Attach a file" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Design" }));
    const main = await screen.findByRole("textbox", {
      name: "Message #Design…",
    });
    const text = { ...channelDraft, channelId: design };
    fireEvent.change(main, { target: { value: text.message } });
    await publish([text]);
    expect(entry()).toBeNull();
    await act(async () => picker.resolve());
    await publish([text, { ...channelDraft, message: "", fileCount: 1 }]);
    expect(entry()?.textContent).toBe("Drafts1");
  },
);

test.runIf(buildPlatform.hasDocumentPicker && !isMobile)(
  "attaching to a restored draft before the sidebar finishes loading keeps it visible",
  async () => {
    const list = deferred<DraftList>();
    const { account, entry } = mountSidebarPicker(list.promise);
    account.readDraft.mockResolvedValue({
      message: channelDraft.message,
      revision: "saved",
    });
    await screen.findByDisplayValue(channelDraft.message);
    fireEvent.click(
      await screen.findByRole("button", { name: "Attach a file" }),
    );
    await screen.findByRole("button", { name: "Remove notes.txt" });
    await act(async () =>
      list.resolve(draftList([{ ...channelDraft, fileCount: 1 }])),
    );
    expect(entry()?.textContent).toBe("Drafts1");
  },
);

test.runIf(buildPlatform.hasDocumentPicker && !isMobile)(
  "a selected attachment stays counted when typing after returning during upload startup",
  async () => {
    const gate = deferred<void>();
    const { entry, publish } = mountSidebarPicker(
      Promise.resolve(draftList([])),
      undefined,
      gate.promise,
    );
    const attach = await screen.findByRole("button", { name: "Attach a file" });
    await act(async () => {
      fireEvent.click(attach);
    });
    fireEvent.click(screen.getByRole("button", { name: "Design" }));
    await screen.findByRole("heading", { name: "Design" });
    await publish([{ ...channelDraft, message: "", fileCount: 1 }]);
    expect(entry()?.textContent).toBe("Drafts1");
    fireEvent.click(screen.getByRole("button", { name: "General" }));
    const main = await generalComposer();
    expect(
      screen.queryByRole("button", { name: "Remove notes.txt" }),
    ).toBeNull();
    fireEvent.change(main, { target: { value: channelDraft.message } });
    await publish([{ ...channelDraft, fileCount: 1 }]);
    await act(async () => gate.resolve());
    await screen.findByRole("button", { name: "Remove notes.txt" });
    expect(entry()?.textContent).toBe("Drafts1");
  },
);

test.skipIf(!buildPlatform.targetPlatform)(
  "a matching server draft stays counted when copied into the empty editor",
  async () => {
    const serverVersion = "a".repeat(64);
    const { entry, publish } = mountSidebarDrafts();
    const main = await generalComposer();
    await publish([{ ...channelDraft, origin: "server", serverVersion }]);
    expect(entry()?.textContent).toBe("Drafts1");
    fireEvent.change(main, { target: { value: channelDraft.message } });
    await publish([{ ...channelDraft, serverVersion }]);
    expect(entry()?.textContent).toBe("Drafts1");
  },
);

test.skipIf(!buildPlatform.targetPlatform)(
  "a saved draft stays visible when replacing its text before autosave",
  async () => {
    const { account, entry, publish } = mountSavedChannelDraft();
    const main = await screen.findByDisplayValue(channelDraft.message);
    await screen.findByRole("button", { name: /^Drafts/ });
    const updated = { ...channelDraft, message: "Replacement text" };
    fireEvent.change(main, { target: { value: "" } });
    fireEvent.change(main, { target: { value: updated.message } });
    fireEvent.blur(main);
    await waitFor(() => expect(account.saveDraft).toHaveBeenCalledOnce());
    expect(account.saveDraft.mock.calls[0][0].message).toBe(updated.message);
    await publish([updated]);
    expect(entry()?.textContent).toBe("Drafts1");
  },
);

test.skipIf(!buildPlatform.targetPlatform)(
  "a new draft after sending stays hidden while the sidebar still has the previous draft",
  async () => {
    const { account, entry, publish } = mountSavedChannelDraft();
    account.submitDraft.mockResolvedValue({
      kind: "sending",
      draft: { message: "", revision: "sent", clearedBySubmission: true },
      completion: Promise.resolve({ kind: "confirmed" }),
    });
    const main = await screen.findByDisplayValue<HTMLTextAreaElement>(
      channelDraft.message,
    );
    await screen.findByRole("button", { name: /^Drafts/ });
    fireEvent.click(
      await screen.findByRole("button", { name: "Send message" }),
    );
    await waitFor(() => expect(main.value).toBe(""));
    expect(entry()?.textContent).toBe("Drafts1");
    const next = { ...channelDraft, message: "Second note" };
    fireEvent.change(main, { target: { value: next.message } });
    await publish([next]);
    expect(entry()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Design" }));
    await screen.findByRole("heading", { name: "Design" });
    expect(entry()?.textContent).toBe("Drafts1");
  },
);

test.skipIf(!buildPlatform.targetPlatform).each([947, 1180])(
  "new drafts join the sidebar independently when leaving each composer at %i px",
  async (width) => {
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(width);
    const single = width === 947;
    const replyDraft = {
      ...channelDraft,
      rootId: root.id,
      message: "Reply draft",
    };
    const { entry, publish } = mountSidebarDrafts();
    const main = await generalComposer();
    const switcher = screen.getByRole("button", { name: "Find a channel" });
    const threads = await screen.findByRole("button", { name: /^Threads/ });
    for (const control of [switcher, threads]) {
      expect(control.closest(".channels-sidebar")).toBeTruthy();
      expect(control.closest(".channels-pane-body")).toBeNull();
    }
    fireEvent.change(main, { target: { value: channelDraft.message } });
    fireEvent.blur(main);
    await publish([channelDraft]);
    expect(entry()).toBeNull();
    // The server text continues beyond the preview. Only storage sees the full copy.
    const alternative = {
      message: " ".repeat(256),
      fileCount: 0,
      editedAt: 100,
    };
    await publish([{ ...channelDraft, serverAlternative: alternative }]);
    expect(entry()?.textContent).toBe("Drafts1");
    await publish([{ ...channelDraft, channelId: design }, channelDraft]);
    expect(entry()?.textContent).toBe("Drafts1");
    await publish([channelDraft]);
    expect(entry()).toBeNull();
    fireEvent.click(
      await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
    );
    const reply = await screen.findByRole("textbox", {
      name: "Reply in thread…",
    });
    expect(entry()?.textContent).toBe(single ? "Drafts1" : undefined);
    fireEvent.change(reply, { target: { value: replyDraft.message } });
    await publish([replyDraft, channelDraft]);
    expect(entry()?.textContent).toBe(single ? "Drafts1" : undefined);
    const name = single ? "Back to channel" : "Close thread";
    fireEvent.click(screen.getByRole("button", { name }));
    expect((await generalComposer()).value).toBe(channelDraft.message);
    expect(entry()?.textContent).toBe(single ? "Drafts2" : "Drafts1");
    fireEvent.click(screen.getByRole("button", { name: "Design" }));
    await screen.findByRole("heading", { name: "Design" });
    expect(entry()?.textContent).toBe("Drafts2");
    fireEvent.click(screen.getByRole("button", { name: "General" }));
    await generalComposer();
    expect(entry()?.textContent).toBe("Drafts2");
  },
);

test.skipIf(!buildPlatform.targetPlatform)(
  "the first working draft shows the sidebar entry and removing the last hides it",
  async () => {
    const { entry, publish } = mountSidebarDrafts();
    await generalComposer();
    expect(entry()).toBeNull();
    await publish([channelDraft]);
    expect(entry()?.textContent).toBe("Drafts1");
    await publish([]);
    expect(entry()).toBeNull();
  },
);

function mountVersionedReplyDraft(
  eventSlot?: {
    current: OpenEventTarget | null;
  },
  fileActions?: { choose: DraftFileOwner["choose"] },
) {
  const replyDraft = {
    channelId: general,
    rootId: root.id,
    origin: "local" as const,
    message: "Local reply draft",
    editedAt: 200,
    fileCount: 1,
    serverAlternative: {
      message: "Remote reply draft",
      editedAt: 201,
      fileCount: 1,
      serverVersion: "remote-a",
    },
  };
  const channelDraft = {
    channelId: general,
    rootId: null,
    origin: "local" as const,
    message: "Other local draft",
    editedAt: 100,
    fileCount: 0,
    serverAlternative: null,
  };
  const nativeRead = vi
    .fn<DraftFileOwner["readWorkingDraft"]>()
    .mockResolvedValue({
      kind: "address",
      server: { kind: "available" },
      files: [],
      draft: {
        origin: "local",
        local: { message: replyDraft.message, revision: "r1" },
        serverDraft: {
          userId,
          channelId: general,
          rootId: root.id,
          fileIds: ["f".repeat(26)],
          message: "Remote reply draft",
          createAt: 100,
          updateAt: 201,
        },
        serverVersion: "remote-a",
        serverAdoption: { kind: "ready", fileCount: 1 },
        serverComparison: null,
      },
    });
  const adopt = vi.fn<DraftFileOwner["adoptWorkingServerDraft"]>();
  const account = mount(true, true, {
    eventSlot,
    fileActions,
    workingDrafts: {
      readWorkingDrafts: async () => ({
        kind: "list",
        server: { kind: "available" },
        drafts: [replyDraft, channelDraft],
      }),
      readWorkingDraft: nativeRead,
      adoptWorkingServerDraft: adopt,
    },
  });
  account.readDraft.mockImplementation(async ({ rootId }) => ({
    message: rootId ? replyDraft.message : channelDraft.message,
    revision: "r1",
  }));
  return { account, replyDraft, adopt };
}

test.skipIf(!buildPlatform.targetPlatform)(
  "a reply draft hides its point-read root while the initial thread page is pending",
  async () => {
    const { account } = mountVersionedReplyDraft();
    const signed = {
      ...root,
      rootId: null,
      messageSource: null,
      message: "Root from a signed point read",
    };
    account.readSavedPost.mockResolvedValue(null);
    account.readPostAnchor.mockResolvedValue({
      postId: root.id,
      channelId: general,
      post: signed,
      rootId: null,
    });
    const held = deferred<typeof page>();
    account.readThreadPage.mockReturnValue(held.promise);
    const drafts = await screen.findByRole("button", { name: /^Drafts/ });
    await waitFor(() => expect(drafts.textContent).toBe("Drafts2"));
    fireEvent.click(drafts);
    fireEvent.click(
      await screen.findByRole("button", { name: /Local reply draft/ }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Continue from this device" }),
    );
    const pane = within(
      await screen.findByRole("complementary", { name: "Thread" }),
    );
    await pane.findByText(signed.message);
    await waitFor(() => expect(account.readThreadPage).toHaveBeenCalledOnce());
    await act(async () =>
      account.notifyChannelHistoryChanged(
        general,
        undefined,
        [],
        undefined,
        undefined,
        [{ kind: "body", postId: root.id }],
      ),
    );
    expect(pane.queryByText(signed.message)).toBeNull();
    await act(async () => held.resolve(page));
    expect(pane.queryByText(root.message)).toBeNull();
    expect(pane.queryByText(reply.message)).toBeNull();
  },
);

test.skipIf(!buildPlatform.targetPlatform).each(["header", "keyboard"])(
  "the sidebar Drafts entry opens a reply and %s Back restores its row and badge",
  async (via) => {
    const header = via === "header";
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(
      header || isAndroid ? 700 : 1180,
    );
    const { account, replyDraft, adopt } = mountVersionedReplyDraft();
    const draftsEntry = await screen.findByRole("button", { name: /^Drafts/ });
    await waitFor(() => expect(draftsEntry.textContent).toBe("Drafts2"));
    fireEvent.click(draftsEntry);
    expect(await screen.findByRole("heading", { name: "Drafts" })).toBeTruthy();
    const row = await screen.findByRole("button", {
      name: /Local reply draft/,
    });
    row.focus();
    fireEvent.click(row, { detail: 0 });
    const options = await screen.findByRole("group", {
      name: "Two draft versions",
    });
    expect(await within(options).findByText("Remote reply draft")).toBeTruthy();
    const local = within(options).getByRole("button", {
      name: "Continue from this device",
    });
    fireEvent.keyDown(local, { key: "Escape" });
    expect(
      screen.queryByRole("group", { name: "Two draft versions" }),
    ).toBeNull();
    expect(document.activeElement).toBe(row);
    const motion = isAndroid ? compactScreenMotion() : null;

    fireEvent.click(row, { detail: 0 });
    fireEvent.click(
      await screen.findByRole("button", { name: "Continue from this device" }),
    );
    const editor = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Reply in thread…",
    });
    expect(editor.value).toBe(replyDraft.message);
    if (motion) {
      expect(motion.mock.calls).toEqual([[editor.closest("aside"), "forward"]]);
      motion.mockClear();
    }
    expect(account.readSavedPost).toHaveBeenCalledExactlyOnceWith(
      general,
      root.id,
    );
    expect(adopt).not.toHaveBeenCalled();
    if (usesMacOSOverlay && !header) {
      const back = screen.getByRole("button", { name: "Back to drafts" });
      expect(back.closest(".channels-bar")).toBeTruthy();
      expect(
        document.querySelector(
          ".channels-conversation > .collection-result-steps",
        ),
      ).toBeNull();
    }
    if (header) {
      const pane = screen.getByRole("complementary", { name: "Thread" });
      fireEvent.click(
        within(pane).getByRole("button", { name: "Back to drafts" }),
      );
    } else if (isAndroid) {
      await waitFor(() => expect(androidBack).toBeTypeOf("function"));
      act(() => androidBack?.());
    } else fireEvent.keyDown(editor, { key: "Escape" });
    const restored = await screen.findByRole("button", {
      name: /Local reply draft/,
    });
    await waitFor(() => expect(document.activeElement).toBe(restored));
    if (motion)
      expect(motion.mock.calls).toEqual([[restored.closest("main"), "back"]]);
    expect(draftsEntry.textContent).toBe("Drafts2");
    expect(account.openDraftFileWorkspace).toHaveBeenCalledOnce();
  },
);

test.skipIf(!isAndroid).each(["row", "version", "channel"] as const)(
  "a retained channel save and draft root lookup honor the newer %s choice",
  async (latest) => {
    const height = vi
      .spyOn(Element.prototype, "clientHeight", "get")
      .mockImplementation(function (this: Element) {
        return this.classList.contains("timeline-scroll") ? 600 : 0;
      });
    onTestFinished(() => height.mockRestore());
    const { account, replyDraft } = mountVersionedReplyDraft();
    await screen.findByText(root.message);
    fireEvent.click(screen.getByRole("button", { name: "Open channels" }));
    fireEvent.click(screen.getByRole("button", { name: "Design" }));
    await screen.findByRole("main", { name: "Design" });
    fireEvent.click(screen.getByRole("button", { name: "Open channels" }));
    fireEvent.click(screen.getByRole("button", { name: /^Drafts/ }));
    const row = await screen.findByRole("button", {
      name: /Local reply draft/,
    });
    const stored = deferred<LocalPost | null>();
    account.readSavedPost.mockReturnValueOnce(stored.promise);
    const openVersion = async () => {
      fireEvent.click(
        await screen.findByRole("button", {
          name: "Continue from this device",
        }),
      );
      await waitFor(() =>
        expect(account.readSavedPost).toHaveBeenCalledWith(general, root.id),
      );
    };
    if (latest !== "row") fireEvent.click(row);
    if (latest === "channel") await openVersion();
    const save = deferred<{
      version: string;
      previous: { kind: "channel"; channelId: string };
    }>();
    account.selectSidebarChannel.mockReturnValueOnce(save.promise);
    fireEvent.keyDown(document, { code: "KeyK", key: "k", ctrlKey: true });
    const picker = within(
      await screen.findByRole("dialog", { name: "Find a channel" }),
    );
    fireEvent.change(picker.getByRole("combobox"), {
      target: { value: "General" },
    });
    fireEvent.click(await picker.findByRole("option", { name: /General/ }));
    await waitFor(() =>
      expect(account.selectSidebarChannel).toHaveBeenLastCalledWith(
        team.id,
        general,
      ),
    );
    expect(row.isConnected).toBe(true);
    if (latest === "row") fireEvent.click(row);
    if (latest === "version") await openVersion();
    const releaseRoot = () =>
      act(async () =>
        stored.resolve({ ...root, rootId: null, messageSource: null }),
      );
    if (latest === "channel") await releaseRoot();
    await act(async () =>
      save.resolve({
        version: "3".repeat(32),
        previous: { kind: "channel", channelId: design },
      }),
    );
    if (latest === "channel") {
      await screen.findByRole("main", { name: "General" });
      expect(
        screen.queryByRole("textbox", { name: "Reply in thread…" }),
      ).toBeNull();
      return;
    }
    expect(row.isConnected).toBe(true);
    expect(account.replaceSidebarSelection).toHaveBeenCalledExactlyOnceWith(
      team.id,
      "3".repeat(32),
      { kind: "channel", channelId: design },
      "restorePrevious",
    );
    if (latest === "row") await openVersion();
    await releaseRoot();
    const editor = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Reply in thread…",
    });
    expect(editor.value).toBe(replyDraft.message);
  },
);

test.skipIf(!buildPlatform.targetPlatform)(
  "draft navigation does not open a hidden direct conversation in the sidebar",
  async () => {
    const direct = {
      channelId: design,
      rootId: null,
      origin: "local" as const,
      message: "Private draft",
      editedAt: 200,
      fileCount: 0,
      serverAlternative: null,
    };
    const account = mount(true, true, {
      directDesign: true,
      workingDrafts: {
        readWorkingDrafts: async () => ({
          kind: "list",
          server: { kind: "available" },
          drafts: [direct],
        }),
        readWorkingDraft: async () => ({
          kind: "address",
          server: { kind: "available" },
          files: [],
          draft: {
            origin: "local",
            local: { message: direct.message, revision: "d1" },
            serverDraft: null,
            serverVersion: null,
            serverAdoption: null,
            serverComparison: "missing",
          },
        }),
        adoptWorkingServerDraft: vi.fn(),
      },
    });
    const peer = channelProfile({ id: foreign, username: "hidden-peer" });
    account.readSavedProfiles.mockImplementation(async ({ ids }) =>
      ids.includes(foreign)
        ? {
            profiles: { [foreign]: peer },
            usernames: { "hidden-peer": foreign },
          }
        : { profiles: {}, usernames: {} },
    );
    account.refreshSavedProfiles.mockImplementation(async ({ ids }) =>
      ids.includes(foreign) ? [peer] : [],
    );
    account.readDraft.mockImplementation(async ({ channelId }) => ({
      message: channelId === design ? direct.message : "",
      revision: "d1",
    }));
    const navigation = within(
      await screen.findByRole("region", { name: "Channel categories" }),
    );
    expect(navigation.getByRole("button", { name: "General" })).toBeTruthy();
    expect(
      navigation.queryByRole("button", { name: "hidden-peer" }),
    ).toBeNull();
    const draftsEntry = await screen.findByRole("button", { name: /^Drafts/ });
    await waitFor(() => expect(draftsEntry.textContent).toBe("Drafts1"));
    fireEvent.click(draftsEntry);
    expect(
      account.refreshSavedProfiles.mock.calls.some(([query]) =>
        query.ids.includes(foreign),
      ),
    ).toBe(false);
    const draftRow = await screen.findByRole("button", {
      name: /hidden-peer.*Private draft/,
    });
    const motion = isAndroid ? compactScreenMotion() : null;
    fireEvent.click(draftRow);
    expect(account.refreshSavedProfiles).toHaveBeenCalledWith(
      expect.objectContaining({ ids: expect.arrayContaining([foreign]) }),
      expect.any(AbortSignal),
    );
    const opened = await screen.findByDisplayValue("Private draft");
    expect(opened.tagName).toBe("TEXTAREA");
    expect(account.selectSidebarChannel).not.toHaveBeenCalled();
    expect(
      navigation.queryByRole("button", { name: "hidden-peer" }),
    ).toBeNull();
    if (motion) {
      expect(motion.mock.calls).toEqual([[opened.closest("main"), "forward"]]);
      motion.mockClear();
      expect(androidBack).toBeTypeOf("function");
      await act(async () => androidBack?.());
    } else fireEvent.keyDown(opened, { key: "Escape" });
    const restored = await screen.findByRole("button", {
      name: /Private draft/,
    });
    if (motion)
      expect(motion.mock.calls).toEqual([[restored.closest("main"), "back"]]);
    expect(
      navigation.queryByRole("button", { name: "hidden-peer" }),
    ).toBeNull();
  },
);

test.skipIf(!buildPlatform.targetPlatform).each([true, false])(
  "a late draft thread lookup cannot replace a manually opened channel (cached: %s)",
  async (cached) => {
    const message = "Stay with the old draft";
    const stored = deferred<LocalPost | null>();
    const account = mount(true, true, {
      workingDrafts: {
        readWorkingDrafts: async () => ({
          kind: "list",
          server: { kind: "available" },
          drafts: [
            {
              channelId: general,
              rootId: root.id,
              origin: "local",
              message,
              editedAt: 100,
              fileCount: 0,
              serverAlternative: null,
            },
          ],
        }),
        readWorkingDraft: async () => ({
          kind: "address",
          server: { kind: "available" },
          files: [],
          draft: {
            origin: "local",
            local: { message, revision: "r1" },
            serverDraft: null,
            serverVersion: null,
            serverComparison: null,
            serverAdoption: null,
          },
        }),
        adoptWorkingServerDraft: vi.fn(),
      },
    });
    account.readSavedPost.mockReturnValueOnce(stored.promise);
    const entry = await screen.findByRole("button", { name: /^Drafts/ });
    await waitFor(() => expect(entry.textContent).toBe("Drafts1"));
    fireEvent.click(entry);
    fireEvent.click(
      await screen.findByRole("button", { name: new RegExp(message) }),
    );
    await waitFor(() =>
      expect(account.readSavedPost).toHaveBeenCalledExactlyOnceWith(
        general,
        root.id,
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Design" }));
    await act(async () =>
      stored.resolve(
        cached ? { ...root, rootId: null, messageSource: null } : null,
      ),
    );
    expect(
      await screen.findByRole("textbox", { name: "Message #Design…" }),
    ).toBeTruthy();
    expect(account.selectSidebarChannel).toHaveBeenCalledExactlyOnceWith(
      team.id,
      design,
    );
    expect(
      screen.queryByRole("textbox", { name: "Reply in thread…" }),
    ).toBeNull();
    expect(account.readPostAnchor).not.toHaveBeenCalled();
    expect(entry.textContent).toBe("Drafts1");
  },
);

test.skipIf(!usesMacOSOverlay)(
  "the reading address follows a parked Threads view when returning from Drafts",
  async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const slot = { current: null as OpenEventTarget | null };
    const { account } = mountVersionedReplyDraft(slot);
    const source = unreadInbox(account);
    const address = {
      account: account.accountConnection,
      teamId: team.id,
      channelId: source.channelId,
      rootId: source.id,
    };
    const reading = () =>
      slot.current?.suppressDesktopNotification(address) ?? false;
    const threads = await screen.findByRole("button", { name: /^Threads/ });
    fireEvent.click(threads);
    fireEvent.click(
      await screen.findByRole("button", { name: /Review this build/ }),
    );
    async function setViewport() {
      const feed = await screen.findByRole("region", { name: "Replies" });
      vi.spyOn(feed, "getBoundingClientRect").mockReturnValue(
        new DOMRect(420, 50, 350, 600),
      );
    }
    await setViewport();
    expect(reading()).toBe(true);
    const draft = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Reply in thread…",
    });
    fireEvent.input(draft, { target: { value: "A parked reply draft" } });
    fireEvent.click(await screen.findByRole("button", { name: /^Drafts/ }));
    await screen.findByRole("heading", { name: "Drafts" });
    expect(reading()).toBe(false);
    fireEvent.click(threads);
    await setViewport();
    expect(reading()).toBe(true);
    expect(
      (
        await screen.findByRole<HTMLTextAreaElement>("textbox", {
          name: "Reply in thread…",
        })
      ).value,
    ).toBe("A parked reply draft");
  },
);

test.skipIf(!buildPlatform.targetPlatform)(
  "a signed retry in Drafts does not queue a second refresh on double activation",
  async () => {
    const { account, readWorkingDrafts } = mountSavedChannelDraft();
    const enter = await screen.findByRole("button", { name: /^Drafts/ });
    const refresh = account.refreshStoredSyncedDrafts;
    refresh.mockRejectedValueOnce(Error("offline"));
    fireEvent.click(enter);
    const ui = within(await screen.findByRole("region", { name: "Drafts" }));
    expect(ui.queryByText("Couldn’t read drafts.")).toBeNull();
    fireEvent.click(
      await screen.findByRole("button", { name: "Couldn’t sync drafts" }),
    );
    const details = screen.getByRole("dialog");
    expect(details.textContent).toContain(
      "Versions from other devices may be out of date.",
    );
    const retry = within(details).getByRole("button", { name: "Try again" });
    const held = deferred<boolean>();
    const attempts = refresh.mock.calls.length;
    const localReads = readWorkingDrafts.mock.calls.length;
    refresh.mockReturnValueOnce(held.promise);
    fireEvent.click(retry);
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(retry);
    await act(async () => held.resolve(true));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(
      screen.getByRole("region", { name: "Drafts" }),
    );
    expect(refresh).toHaveBeenCalledTimes(attempts + 1);
    expect(readWorkingDrafts).toHaveBeenCalledTimes(localReads + 1);
    expect(ui.getByRole("button", { name: /Channel draft/ })).toBeTruthy();
    expect(account.submitDraft).not.toHaveBeenCalled();
  },
);

async function failedDraftSync(
  accountEvents = false,
  drafts: DraftList["drafts"] = [],
) {
  const readWorkingDrafts = vi
    .fn<DraftFileOwner["readWorkingDrafts"]>()
    .mockResolvedValue({
      kind: "list",
      server: { kind: "available" },
      drafts,
    });
  const account = mount(true, true, {
    accountEvents,
    serverPolicy: {
      status: "ready",
      value: { ...workspaceServerPolicy({}, {}), syncedDraftsAllowed: true },
    },
    workingDrafts: {
      readWorkingDrafts,
      readWorkingDraft: vi.fn(),
      adoptWorkingServerDraft: vi.fn(),
    },
  });
  const refresh = account.refreshStoredSyncedDrafts;
  await screen.findByRole("textbox", { name: "Message #General…" });
  await act(async () => account.setOnline(false));
  refresh.mockRejectedValue(Error("offline"));
  await act(async () => account.setOnline(true));
  if (!drafts.length) await screen.findByText("Couldn’t read drafts.");
  return { account, refresh };
}
test.skipIf(!buildPlatform.targetPlatform)(
  "draft retry can restart a failed prerequisite after the directory loses its snapshot",
  async () => {
    const { account, refresh } = await failedDraftSync();
    const directory = account.readTeamSidebar;
    directory
      .mockRejectedValueOnce("history_storage_unavailable")
      .mockRejectedValueOnce("history_storage_unavailable");
    await act(async () => account.setOnline(false));
    await act(async () => account.setOnline(true));
    const attempts = refresh.mock.calls.length;
    refresh.mockResolvedValue(true);
    const message = await screen.findByText("Couldn’t read drafts.");
    const retry = within(
      message.closest(".workspace-notice") as HTMLElement,
    ).getByRole("button");
    const reads = directory.mock.calls.length;
    const held = deferred<never>();
    directory.mockReturnValueOnce(held.promise);
    fireEvent.click(retry);
    await waitFor(() => expect(directory).toHaveBeenCalledTimes(reads + 1));
    fireEvent.click(retry);
    await act(async () => held.reject("history_storage_unavailable"));
    expect(directory).toHaveBeenCalledTimes(reads + 1);
    expect(refresh).toHaveBeenCalledTimes(attempts);
    await act(async () => {
      fireEvent.click(retry);
    });
    expect(refresh).toHaveBeenCalledTimes(attempts + 1);
    expect(screen.queryByText("Couldn’t read drafts.")).toBeNull();
  },
);

test.skipIf(!buildPlatform.targetPlatform)(
  "draft retry shares the active membership check with a retained catalog",
  async () => {
    const { account, refresh } = await failedDraftSync(true);
    const reads = account.refreshTeamSidebar;
    const before = reads.mock.calls.length;
    const held = deferred<boolean>();
    reads.mockReturnValueOnce(held.promise);
    await act(async () =>
      account.deliverAccountNotice({
        kind: "ownChannelMembership",
        channelId: design,
        change: "left",
      }),
    );
    await waitFor(() => expect(reads).toHaveBeenCalledTimes(before + 1));
    const attempts = refresh.mock.calls.length;
    const message = await screen.findByText("Couldn’t read drafts.");
    const retry = within(
      message.closest(".workspace-notice") as HTMLElement,
    ).getByRole("button");
    await act(async () => {
      fireEvent.click(retry);
    });
    expect(refresh).toHaveBeenCalledTimes(attempts + 1);
    expect(reads).toHaveBeenCalledTimes(before + 1);
    await act(async () => held.reject(Error("offline")));
    refresh.mockResolvedValue(true);
    await act(async () => {
      fireEvent.click(retry);
    });
    expect(reads).toHaveBeenCalledTimes(before + 2);
    expect(refresh).toHaveBeenCalledTimes(attempts + 2);
    expect(screen.queryByText("Couldn’t read drafts.")).toBeNull();
  },
);

test
  .skipIf(!buildPlatform.targetPlatform)
  .each(["success", "initial read", "reservation", "repeated reservation"])(
  "draft retry shares reconnect or recovers one local failure (%s)",
  async (stage) => {
    const channelId = "x".repeat(26);
    const { account, refresh } = await failedDraftSync(true, [
      { ...channelDraft, channelId },
    ]);
    await act(async () => account.setOnline(false));
    const directory = account.readTeamSidebar;
    const saved = await directory(team.id);
    const held = deferred<typeof saved>();
    directory.mockReturnValueOnce(held.promise);
    const signed = account.refreshTeamSidebar.mock.calls.length;
    await act(async () => account.setOnline(true));
    await act(async () =>
      account.deliverAccountNotice({
        kind: "ownChannelMembership",
        channelId,
        change: "left",
      }),
    );
    const message = await screen.findByText("Couldn’t read drafts.");
    const retry = within(
      message.closest(".workspace-notice") as HTMLElement,
    ).getByRole("button");
    const initial = directory.mock.calls.length;
    const attempts = refresh.mock.calls.length;
    refresh.mockResolvedValue(true);
    await act(async () => {
      fireEvent.click(retry);
    });
    expect(refresh).toHaveBeenCalledTimes(attempts + 1);
    expect(directory).toHaveBeenCalledTimes(initial);
    expect(account.refreshTeamSidebar).toHaveBeenCalledTimes(signed);
    expect(screen.queryByRole("button", { name: /^Drafts/ })).toBeNull();
    if (!saved) throw Error("Missing team");
    const reservation = stage.endsWith("reservation");
    const repeated = stage === "repeated reservation";
    account.refreshTeamSidebar.mockResolvedValue(true);
    if (reservation)
      account.refreshTeamSidebar.mockRejectedValueOnce(
        "history_storage_unavailable",
      );
    if (repeated)
      account.refreshTeamSidebar.mockRejectedValueOnce(
        "history_storage_unavailable",
      );
    directory.mockResolvedValue({
      ...saved,
      data: {
        ...saved.data,
        channels: [
          ...saved.data.channels,
          { ...saved.data.channels[0], id: channelId, name: "restored" },
        ],
      },
    });
    await act(async () =>
      stage !== "initial read"
        ? held.resolve(saved)
        : held.reject("history_storage_unavailable"),
    );
    expect(account.refreshTeamSidebar).toHaveBeenCalledTimes(
      signed + (reservation ? 2 : 1),
    );
    expect(Boolean(screen.queryByRole("button", { name: /^Drafts/ }))).toBe(
      !repeated,
    );
  },
);

test.skipIf(!buildPlatform.targetPlatform)(
  "a draft retry shares the queued replacement after a foreground directory read interrupts the signed check",
  async () => {
    const { account, refresh } = await failedDraftSync(true);
    await act(async () => account.setOnline(false));
    const reads = account.refreshTeamSidebar;
    const before = reads.mock.calls.length;
    const held = deferred<boolean>();
    reads.mockReturnValueOnce(held.promise);
    await act(async () => account.setOnline(true));
    await waitFor(() => expect(reads).toHaveBeenCalledTimes(before + 1));
    const foreground = deferred<void>();
    const queue = sidebarReadsFor(account.lifetime, team.id);
    const action = queue.action(account.lifetime, () => foreground.promise);
    try {
      await act(async () => {
        held.resolve(true);
        await account.deliverAccountNotice({
          kind: "ownChannelMembership",
          channelId: "x".repeat(26),
          change: "left",
        });
      });
      const message = await screen.findByText("Couldn’t read drafts.");
      const retry = within(
        message.closest(".workspace-notice") as HTMLElement,
      ).getByRole("button");
      const initial = account.readTeamSidebar.mock.calls.length;
      const attempts = refresh.mock.calls.length;
      refresh.mockResolvedValue(true);
      await act(async () => {
        fireEvent.click(retry);
      });
      expect(refresh).toHaveBeenCalledTimes(attempts + 1);
      expect(account.readTeamSidebar).toHaveBeenCalledTimes(initial);
      expect(reads).toHaveBeenCalledTimes(before + 1);
    } finally {
      await act(async () => {
        foreground.resolve();
        await action;
      });
    }
    await waitFor(() => expect(reads).toHaveBeenCalledTimes(before + 2));
  },
);

test.skipIf(!buildPlatform.targetPlatform)(
  "a local failure in open Drafts can recover offline without moving the row or checking the server",
  async () => {
    const { account, readWorkingDrafts } = mountSavedChannelDraft();
    fireEvent.click(await screen.findByRole("button", { name: /^Drafts/ }));
    const pane = await screen.findByRole("region", { name: "Drafts" });
    const row = await within(pane).findByRole("button", {
      name: /Channel draft/,
    });
    row.focus();
    pane.scrollTop = 137;
    await act(async () => account.setOnline(false));
    expect(
      screen
        .getByText("Offline. Showing the last saved drafts.")
        .closest(".working-drafts-list"),
    ).toBeNull();
    const refreshes = account.refreshStoredSyncedDrafts.mock.calls.length;
    const notify = account.subscribeToDraftChanges.mock.calls.at(-1)?.[0];
    if (!notify) throw Error("Missing draft subscription");
    readWorkingDrafts.mockRejectedValueOnce(Error("busy"));
    await act(async () => {
      notify();
    });
    const trigger = screen.getByRole("button", {
      name: "Couldn’t read drafts on this device",
    });
    expect(document.activeElement).toBe(row);
    expect(pane.contains(trigger)).toBe(false);
    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog");
    const retry = within(dialog).getByRole("button", { name: "Try again" });
    const held = deferred<DraftList>();
    readWorkingDrafts.mockReturnValueOnce(held.promise);
    fireEvent.click(retry);
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    await act(async () => held.resolve(draftList([channelDraft])));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(pane.scrollTop).toBe(137);
    expect(within(pane).getByRole("button", { name: /Channel draft/ })).toBe(
      row,
    );
    expect(account.refreshStoredSyncedDrafts).toHaveBeenCalledTimes(refreshes);
    expect(account.submitDraft).not.toHaveBeenCalled();
  },
);

test.skipIf(!buildPlatform.targetPlatform)(
  "a disabled sync policy changes the Drafts caption while the focused row remains readable",
  async () => {
    const { account, readWorkingDrafts } = mountSavedChannelDraft();
    fireEvent.click(await screen.findByRole("button", { name: /^Drafts/ }));
    const pane = await screen.findByRole("region", { name: "Drafts" });
    const row = await within(pane).findByRole("button", {
      name: /Channel draft/,
    });
    row.focus();
    readWorkingDrafts.mockResolvedValue({
      ...draftList([channelDraft]),
      server: { kind: "disabled", scope: "user" },
    });
    const notify = account.subscribeToDraftChanges.mock.calls.at(-1)?.[0];
    if (!notify) throw Error("Missing draft subscription");
    await act(async () => {
      notify();
    });
    expect(
      screen.getByText("Draft syncing is off").closest("header"),
    ).toBeTruthy();
    expect(
      screen
        .getByText("Draft syncing is off. Drafts stay on this device.")
        .getAttribute("role"),
    ).toBe("status");
    expect(within(pane).queryByRole("status")).toBeNull();
    expect(document.activeElement).toBe(row);
    expect(account.submitDraft).not.toHaveBeenCalled();
  },
);
test
  .skipIf(!buildPlatform.targetPlatform)
  .each(["release", "reread", "never", "later failure"])(
  "a signed Drafts retry keeps the original dialog through the local reread (disconnect during %s)",
  async (stage) => {
    const disconnect = stage !== "never";
    const { account, readWorkingDrafts } = mountSidebarDrafts(
      Promise.resolve(draftList([channelDraft])),
      { accountEvents: true },
    );
    const enter = await screen.findByRole("button", { name: /^Drafts/ });
    const refresh = account.refreshStoredSyncedDrafts;
    refresh.mockRejectedValueOnce(Error("offline"));
    fireEvent.click(enter);
    fireEvent.click(
      await screen.findByRole("button", { name: "Couldn’t sync drafts" }),
    );
    const dialog = screen.getByRole("dialog");
    const retry = within(dialog).getByRole("button", { name: "Try again" });
    const local = deferred<DraftList>();
    readWorkingDrafts.mockReturnValueOnce(local.promise);
    const attempts = refresh.mock.calls.length;
    const release = deferred<boolean>();
    if (stage === "release") refresh.mockReturnValueOnce(release.promise);
    else refresh.mockResolvedValueOnce(true);
    retry.focus();
    await act(async () => {
      fireEvent.click(retry);
    });
    if (stage === "release")
      act(() => refresh.mock.calls.at(-1)?.[2]?.published("available"));
    const later = stage === "later failure";
    if (later) {
      refresh.mockRejectedValueOnce(Error("unavailable"));
      await act(async () => {
        await account.deliverAccountNotice({
          kind: "ownDraftChange",
          channelId: general,
          rootId: null,
          change: "upserted",
        });
      });
      expect(refresh).toHaveBeenCalledTimes(attempts + 2);
    }
    if (disconnect) await act(async () => account.setOnline(false));
    if (stage === "release") await act(async () => release.resolve(true));
    expect(dialog.isConnected).toBe(true);
    expect(document.activeElement).toBe(retry);
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    expect(retry.textContent).toBe("Checking…");
    fireEvent.click(retry);
    await act(async () => local.reject(Error("busy")));
    expect(within(dialog).getByRole("heading").textContent).toBe(
      "Couldn’t read drafts on this device",
    );
    if (disconnect) {
      expect(within(dialog).getByRole("status").textContent).toBe(
        "Offline. Showing the last saved drafts.",
      );
    }
    if (later) {
      expect(
        within(dialog).queryByText("Draft sync check completed"),
      ).toBeNull();
    } else
      expect(
        within(dialog)
          .getByText("Draft sync check completed")
          .getAttribute("aria-live"),
      ).toBe("polite");
    expect(document.activeElement).toBe(retry);
    expect(retry.hasAttribute("aria-disabled")).toBe(false);
    await act(async () => {
      fireEvent.click(retry);
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(refresh).toHaveBeenCalledTimes(attempts + (later ? 2 : 1));
    expect(account.submitDraft).not.toHaveBeenCalled();
  },
);

test.skipIf(!buildPlatform.targetPlatform)(
  "recovering local drafts announces partial success once while sync still fails",
  async () => {
    const { account, readWorkingDrafts } = mountSavedChannelDraft();
    const enter = await screen.findByRole("button", { name: /^Drafts/ });
    account.refreshStoredSyncedDrafts.mockRejectedValue(Error("offline"));
    readWorkingDrafts.mockRejectedValueOnce(Error("busy"));
    fireEvent.click(enter);
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Couldn’t read or sync drafts",
      }),
    );
    const dialog = screen.getByRole("dialog");
    const updated = { ...channelDraft, message: "New local version" };
    readWorkingDrafts.mockResolvedValueOnce(draftList([updated]));
    fireEvent.click(within(dialog).getByRole("button", { name: "Try again" }));
    await within(dialog).findByRole("heading", {
      name: "Couldn’t sync drafts",
    });
    expect(screen.getByText("New local version")).toBeTruthy();
    const success = "Drafts on this device updated";
    expect(within(dialog).getByText(success).getAttribute("aria-live")).toBe(
      "polite",
    );
    expect(screen.getAllByText(success)).toHaveLength(1);
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByText(success)).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Couldn’t sync drafts" }),
    );
    expect(screen.queryByText(success)).toBeNull();
    expect(account.submitDraft).not.toHaveBeenCalled();
  },
);

test.skipIf(!buildPlatform.targetPlatform)(
  "a signed draft retry waits for the catalog and becomes available again on storage failure",
  async () => {
    const { account } = mountSavedChannelDraft();
    const enter = await screen.findByRole("button", { name: /^Drafts/ });
    const refresh = account.refreshStoredSyncedDrafts;
    refresh.mockRejectedValue(Error("offline"));
    fireEvent.click(enter);
    const warning = { name: "Couldn’t sync drafts" };
    await screen.findByRole("button", warning);
    const directory = account.readTeamSidebar;
    const saved = await directory(team.id);
    directory.mockRejectedValue(Error("busy"));
    await act(async () => account.setOnline(false));
    await act(async () => account.setOnline(true));
    fireEvent.click(await screen.findByRole("button", warning));
    const details = screen.getByRole("dialog");
    const retry = within(details).getByRole("button", { name: "Try again" });
    const held = deferred<typeof saved>();
    directory.mockReturnValueOnce(held.promise);
    const attempts = refresh.mock.calls.length;
    const reads = directory.mock.calls.length;
    await act(async () => {
      fireEvent.click(retry);
    });
    expect(directory).toHaveBeenCalledTimes(reads + 1);
    expect(refresh).toHaveBeenCalledTimes(attempts);
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    expect(retry.textContent).toBe("Checking…");
    fireEvent.click(retry);
    await act(async () => held.reject(Error("busy")));
    expect(directory).toHaveBeenCalledTimes(reads + 1);
    expect(retry.hasAttribute("aria-disabled")).toBe(false);
    expect(retry.textContent).toBe("Try again");
    directory.mockResolvedValue(saved);
    refresh.mockResolvedValue(true);
    await act(async () => {
      fireEvent.click(retry);
    });
    expect(refresh).toHaveBeenCalledTimes(attempts + 1);
    expect(details.isConnected).toBe(false);
  },
);

test.skipIf(!buildPlatform.targetPlatform)(
  "an open local draft warning announces connection loss inside the active dialog",
  async () => {
    const { account, readWorkingDrafts } = mountSavedChannelDraft();
    fireEvent.click(await screen.findByRole("button", { name: /^Drafts/ }));
    await screen.findByRole("button", { name: /Channel draft/ });
    const notify = account.subscribeToDraftChanges.mock.calls.at(-1)?.[0];
    if (!notify) throw Error("Missing draft subscription");
    readWorkingDrafts.mockRejectedValue(Error("busy"));
    await act(async () => {
      notify();
    });
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Couldn’t read drafts on this device",
      }),
    );
    const details = screen.getByRole("dialog");
    await act(async () => account.setOnline(false));
    const offline = "Offline. Showing the last saved drafts.";
    expect(within(details).getByRole("status").textContent).toBe(offline);
    expect(screen.getAllByText(offline)).toHaveLength(1);
    await act(async () => account.setOnline(true));
    expect(within(details).getByRole("status").textContent).toBe("");
    expect(
      within(details).getByText("Back online.").getAttribute("aria-live"),
    ).toBe("polite");
    expect(screen.getAllByText("Back online.")).toHaveLength(1);
    expect(
      within(details)
        .getByRole("button", { name: "Try again" })
        .hasAttribute("aria-disabled"),
    ).toBe(false);
  },
);

test.skipIf(!buildPlatform.targetPlatform)(
  "losing the connection hides a failed draft sync without announcing a successful check",
  async () => {
    const { account, readWorkingDrafts } = mountSavedChannelDraft();
    const enter = await screen.findByRole("button", { name: /^Drafts/ });
    account.refreshStoredSyncedDrafts.mockRejectedValue(Error("offline"));
    readWorkingDrafts.mockRejectedValue(Error("busy"));
    fireEvent.click(enter);
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Couldn’t read or sync drafts",
      }),
    );
    const dialog = screen.getByRole("dialog");
    await act(async () => account.setOnline(false));
    expect(within(dialog).getByRole("heading").textContent).toBe(
      "Couldn’t read drafts on this device",
    );
    expect(screen.queryByText("Draft sync check completed")).toBeNull();
    await act(async () => account.setOnline(true));
    expect(within(dialog).getByText("Back online.")).toBeTruthy();
    expect(screen.queryByText("Draft sync check completed")).toBeNull();
  },
);

test.skipIf(!buildPlatform.targetPlatform)(
  "a retry without a ticket keeps the sync failure even when the local reread fails",
  async () => {
    const { account, readWorkingDrafts } = mountSavedChannelDraft();
    const enter = await screen.findByRole("button", { name: /^Drafts/ });
    const refresh = account.refreshStoredSyncedDrafts;
    refresh.mockRejectedValueOnce(Error("offline"));
    fireEvent.click(enter);
    fireEvent.click(
      await screen.findByRole("button", { name: "Couldn’t sync drafts" }),
    );
    const dialog = screen.getByRole("dialog");
    const retry = within(dialog).getByRole("button", { name: "Try again" });
    refresh.mockResolvedValueOnce(false);
    readWorkingDrafts.mockRejectedValueOnce(Error("busy"));
    await act(async () => {
      fireEvent.click(retry);
    });
    expect(within(dialog).getByRole("heading").textContent).toBe(
      "Couldn’t read or sync drafts",
    );
    expect(screen.queryByText("Draft sync check completed")).toBeNull();
    const attempts = refresh.mock.calls.length;
    await act(async () => {
      fireEvent.click(retry);
    });
    expect(refresh).toHaveBeenCalledTimes(attempts + 1);
    expect(screen.queryByRole("dialog")).toBeNull();
  },
);

test.skipIf(!buildPlatform.targetPlatform)(
  "closing and reopening an offline draft warning preserves the explanation without another live update",
  async () => {
    const { account, readWorkingDrafts } = mountSavedChannelDraft();
    const enter = await screen.findByRole("button", { name: /^Drafts/ });
    readWorkingDrafts.mockRejectedValue(Error("busy"));
    fireEvent.click(enter);
    const button = await screen.findByRole("button", {
      name: "Couldn’t read drafts on this device",
    });
    fireEvent.click(button);
    await act(async () => account.setOnline(false));
    const offline = "Offline. Showing the last saved drafts.";
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("status").textContent).toBe(offline);
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(
      screen.getByText(offline).closest('[role="status"],[aria-live="polite"]'),
    ).toBeNull();
    fireEvent.click(button);
    expect(
      within(screen.getByRole("dialog"))
        .getByText(offline)
        .closest('[role="status"],[aria-live="polite"]'),
    ).toBeNull();
  },
);

test.skipIf(!buildPlatform.targetPlatform)(
  "a sync-only draft warning announces the disconnect in the surviving heading",
  async () => {
    const { account } = mountSavedChannelDraft();
    const enter = await screen.findByRole("button", { name: /^Drafts/ });
    account.refreshStoredSyncedDrafts.mockRejectedValueOnce(Error("offline"));
    fireEvent.click(enter);
    fireEvent.click(
      await screen.findByRole("button", { name: "Couldn’t sync drafts" }),
    );
    expect(screen.getByRole("dialog")).toBeTruthy();
    await act(async () => account.setOnline(false));
    expect(screen.queryByRole("dialog")).toBeNull();
    const notice = screen.getByText("Offline. Showing the last saved drafts.");
    expect(notice.closest("header")).toBeTruthy();
    expect(notice.getAttribute("role")).toBe("status");
  },
);

test.skipIf(buildPlatform.targetPlatform !== "ios").each([375, 750, 1180])(
  "iOS keeps Back to drafts in the conversation heading at %ipx",
  async (size) => {
    const collapse = simulateBarCollapse();
    vi.stubGlobal("__UMMKA_IPAD__", size !== 750);
    const width = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockReturnValue(size);
    onTestFinished(() => {
      width.mockRestore();
      vi.unstubAllGlobals();
    });
    const local = { message: channelDraft.message, revision: "saved" };
    const account = mount(true, true, {
      workingDrafts: {
        readWorkingDrafts: async () => draftList([channelDraft]),
        readWorkingDraft: async () => ({
          kind: "address",
          server: { kind: "available" },
          files: [],
          draft: {
            origin: "local",
            local,
            serverDraft: null,
            serverVersion: null,
            serverAdoption: null,
            serverComparison: "missing",
          },
        }),
        adoptWorkingServerDraft: vi.fn(),
      },
    });
    account.readDraft.mockResolvedValue(local);
    fireEvent.click(await screen.findByRole("button", { name: /^Drafts/ }));
    const row = { name: /Channel draft/ };
    fireEvent.click(await screen.findByRole("button", row));
    const back = { name: "Back to drafts" };
    const editor = await screen.findByDisplayValue(channelDraft.message);
    if (size > 740) {
      collapse(true);
      const pane = editor.closest<HTMLElement>(".channels-conversation");
      if (!pane) throw Error("Missing draft conversation");
      const button = await within(pane).findByRole("button", back);
      expect(button.closest(".channels-pane-head")).toBeTruthy();
      fireEvent.click(button);
      await screen.findByRole("button", row);
      return;
    }
    await screen.findByRole("button", back);
    const opener = screen.getByRole("button", { name: "Channels" });
    const keyboard = userEvent.setup();
    fireEvent.click(opener);
    const close = await screen.findByRole("button", { name: "Close channels" });
    expect(document.activeElement).toBe(close);
    await keyboard.keyboard("{Enter}");
    expect(document.activeElement).toBe(opener);
    expect(screen.getByDisplayValue(channelDraft.message)).toBe(editor);
    fireEvent.click(screen.getByRole("button", back));
    await screen.findByRole("button", row);
  },
);

test.skipIf(buildPlatform.targetPlatform !== "ios").each(["channel", "thread"])(
  "iOS Command+Enter sends only the focused %s draft",
  async (where) => {
    const account = mount(true, true);
    account.submitDraft.mockResolvedValue({
      kind: "sending",
      draft: { message: "", revision: "sent", clearedBySubmission: true },
      completion: Promise.resolve({ kind: "confirmed" }),
    });
    const main = await generalComposer();
    fireEvent.click(
      await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
    );
    const reply = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Reply in thread…",
    });
    const [input, other] = where === "thread" ? [reply, main] : [main, reply];
    fireEvent.change(other, { target: { value: "Other draft" } });
    const user = userEvent.setup();
    await user.click(input);
    const send = { key: "Enter", metaKey: true };
    await act(async () => {
      fireEvent.keyDown(input, send);
    });
    expect(account.submitDraft).not.toHaveBeenCalled();
    await user.type(input, "First{Enter}Second");
    expect(input.value).toBe("First\nSecond");
    const now = performance.now();
    const clock = vi.spyOn(performance, "now").mockReturnValue(now + 600);
    try {
      fireEvent.compositionStart(input);
      fireEvent.keyDown(input, send);
      fireEvent.compositionEnd(input);
      fireEvent.keyDown(input, { ...send, repeat: true });
      expect(account.submitDraft).not.toHaveBeenCalled();
      expect(input.value).toBe("First\nSecond");
      expect(fireEvent.keyDown(input, send)).toBe(false);
      fireEvent.keyDown(input, { ...send, repeat: true });
    } finally {
      clock.mockRestore();
    }
    await waitFor(() => expect(input.value).toBe(""));
    expect(account.submitDraft).toHaveBeenCalledTimes(1);
    const location = account.submitDraft.mock.calls[0][0];
    expect(location.channelId).toBe(general);
    expect(location.rootId).toBe(where === "thread" ? root.id : undefined);
    expect(other.value).toBe("Other draft");
  },
);

test.skipIf(buildPlatform.targetPlatform !== "ios")(
  "iOS Command+Enter saves the inline edit without sending the channel draft",
  async () => {
    const account = mount(true, true, { directoryPermissions: ownPostRights });
    const main = await generalComposer();
    fireEvent.change(main, { target: { value: "Unsent" } });
    await invokeOwnAction(root.message, "Edit");
    const edit = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Edit message",
    });
    fireEvent.change(edit, { target: { value: "Updated\ntext" } });
    expect(fireEvent.keyDown(edit, { key: "Enter" })).toBe(true);
    expect(account.editPublishedPostMessage).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(edit, { key: "Enter", metaKey: true })).toBe(
      false,
    );
    expect(account.editPublishedPostMessage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: root.id }),
      "Updated\ntext",
      expect.any(AbortSignal),
    );
    expect(account.submitDraft).not.toHaveBeenCalled();
    expect(main.value).toBe("Unsent");
  },
);

test
  .skipIf(buildPlatform.targetPlatform !== "ios")
  .each(["selection", "Home", "End", "tap"])(
  "a shorter reply editor reveals the active line after %s",
  async (move) => {
    const fits = watchEditSizes();
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    mount(true, true);
    fireEvent.click(
      await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
    );
    const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Reply in thread…",
    });
    const pane = field.closest<HTMLElement>(".channels-thread");
    if (!pane) throw Error("Missing thread");
    let height = 600;
    pane.style.paddingBottom = "0px";
    field.style.lineHeight = "31px";
    Object.defineProperty(pane, "clientHeight", { get: () => height });
    Object.defineProperties(field, {
      clientWidth: { value: 470 },
      clientHeight: { get: () => Math.min(height, 62) },
      scrollHeight: { value: 62 },
    });
    vi.spyOn(field, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 0, 470, field.clientHeight),
    );
    const rects = vi
      .spyOn(HTMLSpanElement.prototype, "getClientRects")
      .mockImplementation(function (this: HTMLSpanElement) {
        const y = move === "selection" || this.previousSibling ? 31 : 0;
        return [
          move === "tap"
            ? new DOMRect(0, y + 3, 50, 25)
            : new DOMRect(0, y, 50, 31),
        ] as unknown as DOMRectList;
      });
    onTestFinished(() => rects.mockRestore());
    act(() => field.focus());
    fireEvent.change(field, { target: { value: "Wrapped second line" } });
    if (move === "selection") field.setSelectionRange(8, 11, "backward");
    else {
      if (move === "tap") fireEvent.pointerDown(field, { clientY: 32 });
      else fireEvent.keyDown(field, { key: move });
      field.setSelectionRange(8, 8, "forward");
    }
    field.scrollTop = move === "End" ? 31 : 0;
    height = 31;
    fits.get(field)?.();
    const expected = move === "End" ? 0 : move === "tap" ? 28 : 31;
    await waitFor(() => expect(field.scrollTop).toBe(expected));
    expect([
      field.selectionStart,
      field.selectionEnd,
      field.selectionDirection,
    ]).toEqual(move === "selection" ? [8, 11, "backward"] : [8, 8, "forward"]);
  },
);
