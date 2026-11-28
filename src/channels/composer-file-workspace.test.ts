import { afterEach, expect, test, vi } from "vitest";
import {
  createComposerFileWorkspace,
  type DraftFile,
} from "./composer-file-workspace.ts";

type Native = Awaited<
  ReturnType<Parameters<typeof createComposerFileWorkspace>[0]>
>;
const channel = { channelId: "a".repeat(26) };
const thread = { ...channel, rootId: "c".repeat(26) };
const other = { channelId: "b".repeat(26) };
const allowed = { kind: "allowed", maxFileBytes: "100" } as const;

const selected: DraftFile = {
  id: "file-on-device",
  document: { name: "report.txt", size: "100", mimeType: "text/plain" },
  upload: { kind: "selected" },
};
const reading: DraftFile = {
  ...selected,
  upload: { kind: "reading", bytesRead: "50", length: "100" },
};
const failed: DraftFile = {
  ...selected,
  upload: {
    kind: "failed",
    failure: { kind: "transport", canRetry: true, status: null },
  },
};
const ready: DraftFile = {
  ...selected,
  upload: {
    kind: "ready",
    id: "file-on-server",
    name: "report.txt",
    size: "100",
  },
};

function fixture() {
  const native = {
    choose: vi
      .fn<Native["choose"]>()
      .mockResolvedValue([{ kind: "added", file: selected }]),
    startUpload: vi.fn<Native["startUpload"]>().mockResolvedValue(reading),
    read: vi
      .fn<Native["read"]>()
      .mockResolvedValue({ files: [reading], channelDenial: null }),
    remove: vi.fn<Native["remove"]>().mockResolvedValue(undefined),
    close: vi.fn<Native["close"]>().mockResolvedValue(undefined),
    stage: vi.fn<Native["stage"]>(),
    submit: vi.fn<Native["submit"]>(),
    confirmUploadPolicy: vi.fn<Native["confirmUploadPolicy"]>(),
  };
  const background = vi.fn();
  const space = createComposerFileWorkspace(async () => native, background);
  return { space, native, background };
}

afterEach(() => vi.useRealTimers());

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("polls a hidden draft in the same workspace and announces its failure only with its place", async () => {
  vi.useFakeTimers();
  const { space, native, background } = fixture();
  const draft = space.draft(channel);
  const notice = vi.fn();
  const leave = draft.observe("Design", {
    visible: () => true,
    notify: notice,
  });
  expect(await draft.choose(allowed)).toBe(true);
  leave();
  expect(space.draft(other).snapshot().files).toEqual([]);
  expect(space.draft(thread).snapshot().files).toEqual([]);
  native.read.mockResolvedValue({ files: [failed], channelDenial: null });
  await vi.advanceTimersByTimeAsync(150);
  expect(background).toHaveBeenCalledExactlyOnceWith(channel, "Design", [
    failed,
  ]);
  expect(notice).not.toHaveBeenCalled();
  expect(space.draft(channel)).toBe(draft);
  expect(draft.snapshot().files).toEqual([failed]);
  expect(draft.prepareSubmission()).toBeUndefined();
  expect(native.startUpload).toHaveBeenCalledTimes(1);
  space.close();
  await vi.runAllTimersAsync();
  expect(native.close).toHaveBeenCalledOnce();
});

test("passes the selected native IDs and preserves them when the text revision is stale", async () => {
  const { space, native } = fixture();
  const draft = space.draft(thread);
  native.read.mockResolvedValue({ files: [ready], channelDenial: null });
  const result = {
    kind: "notStaged",
    draft: { message: "changed", revision: "2" },
  } as const;
  native.submit.mockResolvedValue(result);
  await draft.choose(allowed);
  await expect(draft.prepareSubmission()?.("1")).resolves.toEqual(result);
  expect(native.submit).toHaveBeenCalledExactlyOnceWith(thread, "1", [
    selected.id,
  ]);
  expect(draft.snapshot().files).toEqual([ready]);
  space.close();
});

test("closing a team discards a late chooser result without starting a transfer", async () => {
  const { space, native } = fixture();
  const shown = deferred<void>();
  const picker = deferred<Awaited<ReturnType<Native["choose"]>>>();
  native.choose.mockImplementationOnce(() => {
    shown.resolve();
    return picker.promise;
  });
  const pending = space.draft(channel).choose(allowed);
  await shown.promise;
  space.close();
  picker.resolve([{ kind: "added", file: selected }]);
  await expect(pending).resolves.toBe(false);
  expect(native.close).toHaveBeenCalledOnce();
  expect(native.startUpload).not.toHaveBeenCalled();
  expect(native.read).not.toHaveBeenCalled();
});
