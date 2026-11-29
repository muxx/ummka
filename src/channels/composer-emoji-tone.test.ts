import { expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import {
  ComposerPreferenceBusyError,
  type SavedComposerPreferences,
} from "../mattermost/saved-composer-preferences.ts";
import {
  type ComposerEmojiToneAccount,
  composerEmojiTone,
} from "./composer-emoji-tone.ts";

function snapshot(
  emojiTone?: SavedComposerPreferences["emojiTone"],
): SavedComposerPreferences {
  return {
    formattingBarHidden: { post: false, comment: null, edit: null },
    ...(emojiTone !== undefined && { emojiTone }),
  };
}

function account() {
  return {
    refreshComposerPreferences:
      vi.fn<ComposerEmojiToneAccount["refreshComposerPreferences"]>(),
    readSavedComposerPreferences:
      vi.fn<ComposerEmojiToneAccount["readSavedComposerPreferences"]>(),
    updateEmojiTonePreference:
      vi.fn<ComposerEmojiToneAccount["updateEmojiTonePreference"]>(),
  };
}

test("keeps the confirmed value while writing and discards a late older signed snapshot", async () => {
  const owner = account();
  let completeRead!: (value: SavedComposerPreferences) => void;
  let completeWrite!: (value: "confirmed") => void;
  owner.readSavedComposerPreferences
    .mockResolvedValueOnce(snapshot("1F3FB"))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          completeRead = resolve;
        }),
    );
  owner.updateEmojiTonePreference.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        completeWrite = resolve;
      }),
  );
  const tone = composerEmojiTone(owner);
  await tone.refresh();
  const stale = tone.refresh();
  const change = tone.save("1F3FF", new AbortController().signal);
  expect(tone.getSnapshot()).toBe("1F3FB");
  completeWrite("confirmed");
  await expect(change).resolves.toBe("confirmed");
  expect(tone.getSnapshot()).toBe("1F3FF");
  completeRead(snapshot("1F3FB"));
  await stale;
  expect(composerEmojiTone(owner).getSnapshot()).toBe("1F3FF");
});

test("reported refusal, busy, and unconfirmed writes preserve the signed tone until an explicit retry", async () => {
  const owner = account();
  const control = new AbortController();
  const response = new ResponseError(
    Response.json(
      { id: "permission.denied", status_code: 403 },
      { status: 403 },
    ),
  );
  owner.readSavedComposerPreferences.mockResolvedValue(snapshot("1F3FE"));
  owner.updateEmojiTonePreference
    .mockRejectedValueOnce(response)
    .mockRejectedValueOnce(new ComposerPreferenceBusyError())
    .mockRejectedValueOnce(new TypeError("Response lost"))
    .mockRejectedValueOnce("history_storage_unavailable")
    .mockResolvedValueOnce("confirmed");
  const tone = composerEmojiTone(owner);
  await tone.refresh();
  for (const [index, status] of [
    "forbidden",
    "busy",
    "unconfirmed",
    "unconfirmed",
  ].entries()) {
    await expect(tone.save("default", control.signal)).resolves.toBe(status);
    expect(tone.getSnapshot()).toBe("1F3FE");
    expect(owner.updateEmojiTonePreference).toHaveBeenCalledTimes(index + 1);
  }
  await expect(tone.save("default", control.signal)).resolves.toBe("confirmed");
  expect(tone.getSnapshot()).toBe("default");
  await expect(tone.save("default", control.signal)).resolves.toBe("confirmed");
  expect(owner.updateEmojiTonePreference).toHaveBeenCalledTimes(5);
  expect(owner.readSavedComposerPreferences).toHaveBeenCalledOnce();
});

test("unknown and absent tones remain distinct and cancellation cannot change a second owner", async () => {
  const first = account();
  const second = account();
  first.readSavedComposerPreferences.mockResolvedValue(snapshot(null));
  second.readSavedComposerPreferences.mockResolvedValue(snapshot());
  const former = composerEmojiTone(first);
  const next = composerEmojiTone(second);
  await Promise.all([former.refresh(), next.refresh()]);
  expect(former.getSnapshot()).toBeNull();
  expect(next.getSnapshot()).toBeUndefined();
  let finish!: (value: "confirmed") => void;
  const cancellation = new AbortController();
  first.updateEmojiTonePreference.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const handoff = former.save("1F3FD", cancellation.signal);
  cancellation.abort();
  await expect(former.save("default", cancellation.signal)).resolves.toBe(
    "cancelled",
  );
  // Cancellation after native handoff still returns the committed value for its owner.
  finish("confirmed");
  await expect(handoff).resolves.toBe("confirmed");
  expect(former.getSnapshot()).toBe("1F3FD");
  expect(next.getSnapshot()).toBeUndefined();
  expect(first.updateEmojiTonePreference).toHaveBeenCalledOnce();
  expect(second.updateEmojiTonePreference).not.toHaveBeenCalled();
});

test("an ACK delivered to a closed picker does not rewind a newer durable observation", async () => {
  const owner = account();
  const lifetime = new AbortController();
  let lateAck!: (value: "confirmed") => void;
  owner.readSavedComposerPreferences.mockResolvedValue(snapshot("default"));
  owner.updateEmojiTonePreference.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        lateAck = resolve;
      }),
  );
  const former = composerEmojiTone(owner);
  await former.refresh();
  const write = former.save("1F3FD", lifetime.signal);
  lifetime.abort();
  // The native store committed the first request and released its key. A
  // different window then committed a newer choice before JS received the ACK.
  owner.readSavedComposerPreferences.mockResolvedValue(snapshot("1F3FB"));
  const reopened = composerEmojiTone(owner);
  await reopened.refresh();
  expect(reopened.getSnapshot()).toBe("1F3FB");
  lateAck("confirmed");
  await expect(write).resolves.toBe("confirmed");
  expect(reopened.getSnapshot()).toBe("1F3FB");
  expect(owner.updateEmojiTonePreference).toHaveBeenCalledOnce();
});

test("an unknown outcome is resolved only by a fresh read and a new choice is explicit", async () => {
  const owned = account();
  const origin = Symbol();
  const otherEditor = Symbol();
  const tone = composerEmojiTone(owned);
  owned.readSavedComposerPreferences.mockResolvedValue(snapshot("1F3FD"));
  owned.updateEmojiTonePreference.mockRejectedValueOnce(
    new TypeError("Lost ACK"),
  );
  owned.refreshComposerPreferences
    .mockRejectedValueOnce(new TypeError("No connection"))
    .mockResolvedValueOnce(snapshot("1F3FD"))
    .mockResolvedValueOnce(snapshot("1F3FE"));
  await tone.refresh();
  await expect(tone.choose("1F3FE", origin, true)).resolves.toBe("unknown");
  expect(tone.getSnapshot()).toBe("1F3FD");
  expect(tone.getAttempt()).toMatchObject({ kind: "unknown", source: origin });
  await expect(tone.choose("default", otherEditor, true)).resolves.toBe(
    "ignored",
  );
  await expect(tone.verify(otherEditor, false)).resolves.toBe("unreachable");
  expect(owned.refreshComposerPreferences).not.toHaveBeenCalled();
  await expect(tone.verify(otherEditor, true)).resolves.toBe("unreachable");
  await expect(tone.verify(otherEditor, true)).resolves.toBe("previous");
  expect(owned.refreshComposerPreferences).toHaveBeenCalledTimes(2);
  expect(owned.updateEmojiTonePreference).toHaveBeenCalledOnce();

  owned.updateEmojiTonePreference.mockRejectedValueOnce(
    "history_storage_unavailable",
  );
  await expect(tone.choose("1F3FE", otherEditor, true)).resolves.toBe(
    "unknown",
  );
  await expect(tone.verify(otherEditor, true)).resolves.toBe("confirmed");
  expect(owned.refreshComposerPreferences).toHaveBeenCalledTimes(3);
  expect(owned.updateEmojiTonePreference).toHaveBeenCalledTimes(2);
  expect(tone.getSnapshot()).toBe("1F3FE");
  expect(tone.getAttempt()).toBeNull();
});

test("waiting announces slowness only after a second and preserves the last confirmed tone", async () => {
  vi.useFakeTimers();
  const owned = account();
  owned.readSavedComposerPreferences.mockResolvedValue(snapshot("default"));
  let accept!: (value: "confirmed") => void;
  owned.updateEmojiTonePreference.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        accept = resolve;
      }),
  );
  try {
    const tone = composerEmojiTone(owned);
    await tone.refresh();
    const change = tone.choose("1F3FE", Symbol(), true);
    await vi.advanceTimersByTimeAsync(999);
    expect(tone.getAttempt()?.kind).toBe("saving");
    expect(tone.getSnapshot()).toBe("default");
    await vi.advanceTimersByTimeAsync(1);
    expect(tone.getAttempt()?.kind).toBe("slow");
    accept("confirmed");
    await expect(change).resolves.toBe("confirmed");
    expect(tone.getSnapshot()).toBe("1F3FE");
    expect(tone.getAttempt()).toBeNull();
    expect(owned.refreshComposerPreferences).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
