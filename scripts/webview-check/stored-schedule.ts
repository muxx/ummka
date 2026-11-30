import { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";
import { ResponseError } from "../../vendor/mattermost/index.js";

const team = "m".repeat(26);
const other = "n".repeat(26);

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}

export async function checkStoredSchedule(
  origin: string,
  userId: string,
  observe: (step: string, name: string) => Promise<void>,
) {
  const base = `${origin}/schedule-storage`;
  const peerBase = `${origin}/schedule-storage-peer`;
  const peerId = "b".repeat(26);
  const owner = await openAccountRestConnection(base, userId);
  const sameOwner = await openAccountRestConnection(base, userId);
  const peer = await openAccountRestConnection(peerBase, peerId);
  try {
    const blank = await owner.readStoredScheduledPosts(team);
    check(
      blank.team === null && blank.directChannels === null,
      "Unloaded schedule was shown as empty",
    );

    const older = owner.refreshStoredScheduledPosts(team, true);
    await observe("received", "schedule-old-team");
    check(
      await sameOwner.refreshStoredScheduledPosts(other, true),
      "New team schedule was not accepted",
    );
    await observe("release-schedule-team-a", "");
    check(
      await older,
      "The older direct response could not publish its distinct team",
    );
    const current = await owner.readStoredScheduledPosts(team);
    check(
      current.team?.length === 2 &&
        current.team[0].id === "v".repeat(26) &&
        current.team[1].id === "w".repeat(26) &&
        current.team[0].rootId === current.team[1].rootId &&
        current.team[0].errorCode === "no_channel_member" &&
        current.team[0].props?.nested[1].preserved === true &&
        current.directChannels?.[0].message === "Newer direct" &&
        current.directChannels[0].repeatTimezone === "Europe/Paris",
      "The journal lost a thread record, dropped a left channel or reverted the global scope",
    );
    const error = await owner
      .refreshStoredScheduledPosts(team, false)
      .catch((error: unknown) => error);
    check(
      error instanceof ResponseError && error.response.status === 403,
      "Refresh did not preserve the signed refusal",
    );
    await error.response.body?.cancel();
    const afterRefusal = await owner.readStoredScheduledPosts(team);
    check(
      JSON.stringify(afterRefusal) === JSON.stringify(current),
      "A refusal changed committed data",
    );

    const controller = new AbortController();
    const pending = owner
      .refreshStoredScheduledPosts(team, false, controller.signal)
      .catch((error: unknown) => error);
    await observe("received", "schedule-cancelled");
    controller.abort("schedule-cancelled-by-fixture");
    await observe("closed", "schedule-cancelled");
    check(
      (await pending) === "schedule-cancelled-by-fixture",
      "The retired read resolved instead of cancelling",
    );
    const afterAbort = await owner.readStoredScheduledPosts(team);
    check(
      JSON.stringify(afterAbort) === JSON.stringify(current),
      "A cancelled read changed committed data",
    );

    check(
      await owner.refreshStoredScheduledPosts(team, false),
      "Could not publish confirmed empty",
    );
    const empty = await sameOwner.readStoredScheduledPosts(team);
    check(
      empty.team?.length === 0 &&
        empty.directChannels?.[0].message === "Newer direct",
      "Omitted direct group was cleared",
    );
    check(
      await peer.refreshStoredScheduledPosts(team, true),
      "Could not seed the second login",
    );
  } finally {
    await Promise.all(
      [owner, sameOwner, peer].map((account) => account.close()),
    );
  }
}

export async function checkRetainedSchedule(origin: string, userId: string) {
  const base = `${origin}/schedule-storage`;
  const owner = await openAccountRestConnection(base, userId);
  const sameOwner = await openAccountRestConnection(base, userId);
  const peer = await openAccountRestConnection(
    `${origin}/schedule-storage-peer`,
    "b".repeat(26),
  );
  try {
    const stored = await owner.readStoredScheduledPosts(other);
    const empty = await owner.readStoredScheduledPosts(team);
    check(
      stored.team?.[0].message === "Other team" &&
        stored.directChannels?.[0].message === "Newer direct" &&
        empty.team?.length === 0 &&
        empty.directChannels?.[0].id === stored.directChannels[0].id,
      "Fresh connection failed to load the signed snapshots",
    );
    const independent = await peer.readStoredScheduledPosts(team);
    check(
      independent.team?.[0].message === "Separate login" &&
        independent.directChannels?.length === 0,
      "Fresh peer returned another owner's schedule",
    );
    check(
      (await owner.signOutOnDevice()) === "removed",
      "Could not retire the owner",
    );
    const retired = await sameOwner
      .readStoredScheduledPosts(team)
      .catch((error: unknown) => error);
    check(
      retired === "session_unavailable" || retired === "cancelled",
      "The other window kept the retired account data",
    );
    check(
      JSON.stringify(await peer.readStoredScheduledPosts(team)) ===
        JSON.stringify(independent),
      "Retiring one login changed the other",
    );
  } finally {
    await Promise.all(
      [owner, sameOwner, peer].map((account) =>
        account.close().catch(() => {}),
      ),
    );
  }
}
