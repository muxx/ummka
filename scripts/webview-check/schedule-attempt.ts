import type { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";

export const attemptLocation = {
  teamId: "Team0123456789012345678901",
  channelId: "c".repeat(26),
  rootId: "y".repeat(26),
};
export const originalScheduleTime = 1_940_000_000_000;
export const originalScheduleMessage = "Original draft for the signed schedule";
export const nextScheduleMessage = "New draft for the signed schedule";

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
    for (const delta of [60_000, 120_000]) {
      const existing = await secondFiles.scheduleDraft({
        ...selection,
        scheduledAt: selection.scheduledAt + delta,
        replaceMissingId: id,
      });
      check(
        existing.kind === "existing" && existing.attempt.id === id,
        "A different deadline invented a second POST while the first was live",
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
      retained?.id === id && !retained.checkedMissing,
      "Lost attempt on reopening",
    );
    const empty = await secondFiles.verifyScheduleAttempt(location, id);
    check(
      empty.kind === "unconfirmed" && empty.attempt.checkedMissing,
      "Similar row was accepted or could not explicitly choose a new time",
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
      scheduledAt: selection.scheduledAt + 60_000,
      replaceMissingId: id,
    });
    await waitForRequest("schedule-attempt-next", replacement);
    const nextAttempt = await second.readScheduleAttempt(location);
    check(
      nextAttempt && nextAttempt.id !== id,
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

    const verified = await secondFiles.verifyScheduleAttempt(
      location,
      nextAttempt.id,
    );
    check(
      verified.kind === "confirmed" &&
        verified.post.id === nextAttempt.id &&
        verified.draft?.clearedBySubmission &&
        (await second.readDraft(location)).message === "" &&
        (await second.readScheduleAttempt(location)) === null,
      "Exact receipt did not release its own draft",
    );
    await observe("schedule-attempt", "finish");
  } finally {
    await Promise.all(
      [firstFiles, secondFiles, first, second].map((owner) =>
        owner.close().catch(() => {}),
      ),
    );
  }
}
