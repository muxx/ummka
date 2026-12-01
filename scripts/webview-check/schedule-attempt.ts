import { invoke } from "@tauri-apps/api/core";
import type { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";

export const attemptLocation = {
  teamId: "Team0123456789012345678901",
  channelId: "c".repeat(26),
  rootId: "y".repeat(26),
};
export const originalScheduleTime = 1_940_000_000_000;
export const originalManualSelection = 1_780_000_000_123;
export const originalScheduleMessage = "Original draft for the signed schedule";
export const nextScheduleMessage = "New draft for the signed schedule";
export const presetScheduleMessage = "Preset at the same deadline";
export const interruptedScheduleMessage =
  "Handpicked deadline before reconnect";
export const delayedAckScheduleMessage =
  "Handpicked deadline whose acknowledgement is held";

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}

export async function checkScheduleAttempt(
  open: typeof openAccountRestConnection,
  base: string,
  userId: string,
  observe: (step: string, name: string) => Promise<void>,
) {
  const first = await open(base, userId);
  const second = await open(base, userId);
  const firstFiles = await first.openDraftFileWorkspace();
  const secondFiles = await second.openDraftFileWorkspace();
  const location = attemptLocation;
  function waitForRequest(name: string, operation: Promise<{ kind: string }>) {
    return Promise.race([
      observe("received", name),
      operation.then((result) => {
        throw Error(
          `Signed schedule request ${name} finished early: ${result.kind}`,
        );
      }),
    ]);
  }
  try {
    const start = await first.readDraft(location);
    const { draft: original } = await first.saveDraft({
      ...location,
      expectedRevision: start.revision,
      message: originalScheduleMessage,
    });
    const selection = {
      location,
      revision: original.revision,
      selected: [],
      scheduledAt: originalScheduleTime,
    };
    await observe("schedule-attempt", "start");
    const pending = firstFiles.scheduleDraft(selection);
    await waitForRequest("schedule-attempt-first", pending);
    const id = (await second.readScheduleAttempt(location))?.id;
    check(id, "No committed ID before first POST");
    const whileSending = await secondFiles.verifyScheduleAttempt(location, id);
    check(
      whileSending.kind === "unconfirmed" &&
        !whileSending.attempt.checkedMissing,
      "A standalone empty read released a live POST",
    );
    for (const delta of [0, 60_000]) {
      const existing = await secondFiles.scheduleDraft({
        ...selection,
        scheduledAt: selection.scheduledAt + delta,
        replaceMissingId: id,
      });
      check(
        existing.kind === "existing" && existing.attempt.id === id,
        "An explicit retry sent a second POST while the first was live",
      );
    }
    const startedWhileSending = secondFiles.verifyScheduleAttempt(location, id);
    await waitForRequest("schedule-attempt-empty", startedWhileSending);
    await observe("schedule-attempt", "first");
    const lost = await pending;
    check(
      lost.kind === "unconfirmed" && lost.attempt.id === id,
      "Lost first ID",
    );
    await firstFiles.close();
    await first.close();

    await observe("schedule-attempt", "empty");
    const delayedEmpty = await startedWhileSending;
    check(
      delayedEmpty.kind === "unconfirmed" &&
        !delayedEmpty.attempt.checkedMissing,
      "An empty read started during the first POST was treated as a fresh check",
    );

    const retained = await second.readScheduleAttempt(location);
    check(
      retained?.id === id &&
        !retained.checkedMissing &&
        retained.manualSelectedAt === null,
      "Lost attempt on reopening",
    );
    const empty = await secondFiles.verifyScheduleAttempt(location, id);
    check(
      empty.kind === "unconfirmed" && empty.attempt.checkedMissing,
      "Similar row was accepted or could not explicitly retry",
    );
    const expired = await secondFiles.scheduleDraft({
      ...selection,
      scheduledAt: 1,
      replaceMissingId: id,
    });
    check(
      expired.kind === "changed",
      "Retry at a past deadline reached dispatch",
    );
    const late = secondFiles.verifyScheduleAttempt(location, id);
    await waitForRequest("schedule-attempt-late", late);
    const { draft: next } = await second.saveDraft({
      ...location,
      expectedRevision: original.revision,
      message: nextScheduleMessage,
    });
    const replacement = secondFiles.scheduleDraft({
      ...selection,
      revision: next.revision,
      manualSelectedAt: originalManualSelection,
      replaceMissingId: id,
    });
    await waitForRequest("schedule-attempt-next", replacement);
    const nextAttempt = await second.readScheduleAttempt(location);
    check(
      nextAttempt &&
        nextAttempt.id !== id &&
        nextAttempt.scheduledAt === originalScheduleTime &&
        nextAttempt.manualSelectedAt === originalManualSelection,
      "Explicit action reused the old ID",
    );
    await observe("schedule-attempt", "late");
    check(
      (await late).kind === "changed",
      "Late old receipt completed the new attempt",
    );
    check(
      (await second.readDraft(location)).revision === next.revision &&
        (await second.readScheduleAttempt(location))?.id === nextAttempt.id,
      "Late old receipt consumed the new draft or ID",
    );
    await observe("schedule-attempt", "next");
    const result = await replacement;
    check(
      result.kind === "unconfirmed" && result.attempt.id === nextAttempt.id,
      "Lost replacement ID",
    );

    await secondFiles.close();
    await second.close();
    const restored = await open(base, userId);
    const restoredFiles = await restored.openDraftFileWorkspace();
    try {
      const verified = await restoredFiles.verifyScheduleAttempt(
        location,
        nextAttempt.id,
      );
      check(
        verified.kind === "confirmed" &&
          verified.post.id === nextAttempt.id &&
          verified.draft?.clearedBySubmission &&
          verified.recentManualChoice?.scheduledAt ===
            nextAttempt.scheduledAt &&
          verified.recentManualChoice.updatedAt === originalManualSelection &&
          (await restored.readDraft(location)).message === "" &&
          (await restored.readScheduleAttempt(location)) === null,
        "Exact receipt did not return the stored choice and release its own draft",
      );
      const { recentManualChoice: choice } = verified;
      const cold = await open(base, userId);
      try {
        const saved = (await cold.readSavedComposerPreferences())
          .recentSchedule;
        check(
          saved?.scheduledAt === choice.scheduledAt &&
            saved.updatedAt === choice.updatedAt,
          "A confirmed handpicked deadline was absent before its preference PUT",
        );
        const wrote = observe("received", "schedule-attempt-recovery-put");
        check(
          await cold.refreshJoinedTeams(),
          "Cold reconnect did not publish its signed directory",
        );
        await wrote;
      } finally {
        await cold.close();
      }
      const saved = (await restored.readSavedComposerPreferences())
        .recentSchedule;
      check(
        saved?.scheduledAt === choice.scheduledAt &&
          saved.updatedAt === choice.updatedAt,
        "A lost preference response hid the confirmed deadline",
      );
      const rechecked = (await restored.refreshComposerPreferences())
        .recentSchedule;
      check(
        rechecked?.scheduledAt === choice.scheduledAt &&
          rechecked.updatedAt === choice.updatedAt,
        "The signed preference read lost the confirmed manual selection",
      );

      const otherWindow = await open(base, userId);
      try {
        const newer = {
          scheduledAt: choice.scheduledAt + 120_000,
          updatedAt: choice.updatedAt + 2,
        };
        await otherWindow.rememberRecentManualSchedule(newer).then(
          () => {
            throw Error("Lost newest preference response appeared confirmed");
          },
          () => undefined,
        );
        check(
          (await restored.rememberRecentManualSchedule({
            scheduledAt: choice.scheduledAt + 60_000,
            updatedAt: choice.updatedAt + 1,
          })) === "superseded",
          "A stale callback did not check the newer, unacknowledged preference",
        );
        const latest = (await restored.readSavedComposerPreferences())
          .recentSchedule;
        check(
          latest?.scheduledAt === newer.scheduledAt &&
            latest.updatedAt === newer.updatedAt,
          "Newer manual preference was not shared by two windows",
        );

        const attempted = {
          scheduledAt: choice.scheduledAt + 240_000,
          updatedAt: choice.updatedAt + 4,
        };
        await otherWindow.rememberRecentManualSchedule(attempted).then(
          () => {
            throw Error("Interrupted preference response appeared confirmed");
          },
          () => undefined,
        );
        const captured = observe("received", "schedule-attempt-reconcile");
        const delayed = otherWindow.rememberRecentManualSchedule(attempted);
        await Promise.race([
          captured,
          delayed.then((result) => {
            throw Error(`Signed preference check finished early: ${result}`);
          }),
        ]);
        const removedWhileChecking = (
          await restored.refreshComposerPreferences()
        ).recentSchedule;
        check(
          removedWhileChecking?.updatedAt === attempted.updatedAt,
          "The newer empty catalog hid the pending manual choice",
        );
        await observe("schedule-attempt", "reconcile");
        check(
          (await delayed) === "unconfirmed",
          "The delayed signed preference check accepted a superseded response",
        );
        check(
          (await restored.readSavedComposerPreferences()).recentSchedule
            ?.updatedAt === attempted.updatedAt,
          "The delayed signed response replaced or retired the pending choice",
        );
        const olderOnServer = (await restored.refreshComposerPreferences())
          .recentSchedule;
        check(
          olderOnServer?.updatedAt === attempted.updatedAt,
          "An older server snapshot hid the latest confirmed choice",
        );
        const latestOnServer = (await restored.refreshComposerPreferences())
          .recentSchedule;
        check(
          latestOnServer?.updatedAt === choice.updatedAt + 5 &&
            latestOnServer.scheduledAt === choice.scheduledAt + 300_000,
          "A more recent preference from another device was not accepted",
        );
        check(
          (await restored.rememberRecentManualSchedule(attempted)) ===
            "superseded",
          "An explicit old callback could overwrite the other device",
        );
        await observe("schedule-attempt", "remove-preference");
        check(
          !(await restored.refreshComposerPreferences()).recentSchedule,
          "The exact preference removal still leaves a visible choice",
        );
        const reopened = await open(base, userId);
        try {
          check(
            (await reopened.rememberRecentManualSchedule(attempted)) ===
              "superseded" &&
              !(await reopened.readSavedComposerPreferences()).recentSchedule,
            "A delayed callback revived a retired choice after reopening",
          );
        } finally {
          await reopened.close();
        }
      } finally {
        await otherWindow.close();
      }

      const { draft: preset } = await restored.saveDraft({
        ...location,
        expectedRevision: verified.draft.revision,
        message: presetScheduleMessage,
      });
      const presetReceipt = await restoredFiles.scheduleDraft({
        ...selection,
        revision: preset.revision,
        scheduledAt: choice.scheduledAt,
      });
      check(
        presetReceipt.kind === "confirmed" &&
          presetReceipt.recentManualChoice === null &&
          presetReceipt.draft?.clearedBySubmission,
        "Preset at the same deadline was treated as a manual choice",
      );
      const { draft: interrupted } = await restored.saveDraft({
        ...location,
        expectedRevision: presetReceipt.draft.revision,
        message: interruptedScheduleMessage,
      });
      const interruptedReceipt = await restoredFiles.scheduleDraft({
        ...selection,
        revision: interrupted.revision,
        manualSelectedAt: originalManualSelection + 6,
      });
      check(
        interruptedReceipt.kind === "confirmed" &&
          interruptedReceipt.recentManualChoice?.updatedAt ===
            originalManualSelection + 6,
        "The later confirmed pending choice was not saved",
      );
    } finally {
      await restoredFiles.close();
      await restored.close();
    }
    await observe("schedule-attempt", "newer");
    const reconnected = await open(base, userId);
    try {
      check(
        await reconnected.refreshJoinedTeams(),
        "Reconnected directory was not published",
      );
      const current = (await reconnected.readSavedComposerPreferences())
        .recentSchedule;
      check(
        current?.updatedAt === originalManualSelection + 7 &&
          current.scheduledAt === originalScheduleTime + 420_000,
        "Cold recovery overwrote a newer preference from another device",
      );
      const files = await reconnected.openDraftFileWorkspace();
      try {
        const initial = await reconnected.readDraft(location);
        const { draft } = await reconnected.saveDraft({
          ...location,
          expectedRevision: initial.revision,
          message: delayedAckScheduleMessage,
        });
        const staged = await files.scheduleDraft({
          location,
          revision: draft.revision,
          selected: [],
          scheduledAt: originalScheduleTime + 480_000,
          manualSelectedAt: originalManualSelection + 8,
        });
        check(
          staged.kind === "confirmed" &&
            staged.recentManualChoice?.updatedAt ===
              originalManualSelection + 8,
          "The newest confirmed choice was not staged before its recovery PUT",
        );
      } finally {
        await files.close();
      }
    } finally {
      await reconnected.close();
    }
    const interruptedWriter = await invoke<number>("open_rest_connection", {
      basePath: base,
      userId,
    });
    try {
      const lease = await invoke<{ action: string } | null>(
        "begin_composer_preference_write",
        {
          rid: interruptedWriter,
          change: {
            kind: "recentSchedule",
            choice: {
              scheduledAt: originalScheduleTime + 480_000,
              updatedAt: originalManualSelection + 8,
            },
          },
        },
      );
      check(
        lease?.action === "write",
        "The staged choice could not reserve a normal PUT",
      );
    } finally {
      // Interrupt before the renderer enters native send. Reconnection must still dispatch.
      await invoke("close_rest_connection", { rid: interruptedWriter });
    }
    const sender = await open(base, userId);
    const observer = await open(base, userId);
    let senderClosed = false;
    try {
      const held = observe("received", "schedule-attempt-held-ack");
      await sender.refreshComposerPreferences();
      await held;
      await observe("schedule-attempt", "remove-after-write");
      check(
        (await observer.refreshComposerPreferences()).recentSchedule
          ?.updatedAt ===
          originalManualSelection + 8,
        "The written value stopped being pending before the held receipt arrived",
      );
      const reconciled = observe("received", "schedule-attempt-ack-refresh");
      await observe("schedule-attempt", "held-ack");
      await reconciled;
      const reopened = await open(base, userId);
      try {
        check(
          (await reopened.readSavedComposerPreferences()).recentSchedule
            ?.updatedAt ===
            originalManualSelection + 8,
          "A retained overlapping read displaced the acknowledged preference before successful reconciliation",
        );
        senderClosed = true;
        await sender.close();
        await observe("schedule-attempt", "ack-refresh");
        check(
          !(await reopened.refreshComposerPreferences()).recentSchedule,
          "A successful signed read after reopening failed to confirm the removal",
        );
      } finally {
        await reopened.close();
      }
    } finally {
      await observer.close();
      if (!senderClosed) await sender.close();
    }

    const writer = await open(base, userId);
    const reader = await open(base, userId);
    try {
      const next = {
        scheduledAt: originalScheduleTime + 540_000,
        updatedAt: originalManualSelection + 9,
      };
      const writing = writer.rememberRecentManualSchedule(next);
      await waitForRequest(
        "schedule-attempt-overlapping-put",
        writing.then((kind) => ({ kind })),
      );
      const old = reader.refreshComposerPreferences();
      await waitForRequest(
        "schedule-attempt-overlapping-catalog",
        old.then(() => ({ kind: "read before release" })),
      );
      await observe("schedule-attempt", "overlapping-put");
      check(
        (await writing) === "confirmed",
        "The overlapping PUT was not acknowledged",
      );
      await observe("schedule-attempt", "overlapping-catalog");
      await old;
      const cold = await open(base, userId);
      try {
        const snapshot = await cold.readSavedComposerPreferences();
        check(
          snapshot.recentSchedule?.updatedAt === next.updatedAt &&
            snapshot.recentSchedule.scheduledAt === next.scheduledAt,
          "A GET started during the confirmed PUT erased the choice after reopening",
        );
      } finally {
        await cold.close();
      }
    } finally {
      await reader.close();
      await writer.close();
    }

    for (const [mode, step] of [
      ["directory", 10],
      ["standalone", 11],
    ] as const) {
      const reconnecting = await open(base, userId);
      const otherWindow = await open(base, userId);
      try {
        const choice = {
          scheduledAt: originalScheduleTime + step * 60_000,
          updatedAt: originalManualSelection + step,
        };
        await reconnecting.rememberRecentManualSchedule(choice).then(
          () => {
            throw Error("Missing receipt appeared confirmed");
          },
          () => undefined,
        );
        await observe("schedule-attempt", `hold-stale-${mode}`);
        const reconnect =
          mode === "directory"
            ? reconnecting.refreshJoinedTeams()
            : reconnecting.refreshComposerPreferences();
        await waitForRequest(
          `schedule-attempt-stale-${mode}`,
          reconnect.then(() => ({ kind: "read before release" })),
        );
        check(
          (await otherWindow.refreshComposerPreferences()).recentSchedule
            ?.updatedAt === choice.updatedAt,
          "A newer catalog without the matching preference hid the interrupted choice",
        );
        await observe("schedule-attempt", `stale-${mode}`);
        check(
          (await reconnect) !== false,
          "The reconnect did not publish its catalog",
        );
        check(
          (await otherWindow.rememberRecentManualSchedule(choice)) ===
            "confirmed",
          `A stale ${mode} reconnect prevented a fresh check of the committed choice`,
        );
      } finally {
        await otherWindow.close();
        await reconnecting.close();
      }
    }
    await observe("schedule-attempt", "finish");
  } finally {
    await Promise.all(
      [firstFiles, secondFiles, first, second].map((owner) =>
        owner.close().catch(() => {}),
      ),
    );
  }
}
