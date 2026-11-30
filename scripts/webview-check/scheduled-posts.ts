import type { accountScheduledPosts } from "../../src/mattermost/account-scheduled-posts.ts";
import { readSchedulingCalendar } from "../../src/mattermost/scheduling-calendar.ts";
import { ResponseError } from "../../vendor/mattermost/index.js";

export const scheduleTeam = "t".repeat(26);
const scheduleRoot = "r".repeat(26);
export const scheduledReply = "s".repeat(26);
export const scheduledDirect = "d".repeat(26);
export const scheduledLost = "l".repeat(26);
export const deniedTeam = "x".repeat(26);
export const scheduledTime = Date.UTC(2026, 10, 1, 6, 30);
export const disconnectedMessage = "Written before disconnect";
const scheduledFile = "f".repeat(26);

export const scheduledDraft = {
  channelId: "c".repeat(26),
  rootId: scheduleRoot,
  message: "",
  scheduledAt: scheduledTime,
  fileIds: [scheduledFile],
  props: { keep: [0, false, null, { flag: ["x"] }] },
  metadata: {
    files: [
      { id: scheduledFile, name: "sample.txt", future_field: { length: 5 } },
    ],
  },
  priority: { priority: "important", requested_ack: false },
};

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}

export async function checkScheduledPosts(
  account: ReturnType<typeof accountScheduledPosts> &
    Parameters<typeof readSchedulingCalendar>[0],
  repeating: boolean,
) {
  const empty = await account.readScheduledPosts(scheduleTeam, false);
  check(
    empty.team.length === 0 && empty.directChannels === undefined,
    "Empty schedule group",
  );

  const calendar = await readSchedulingCalendar(account);
  check(calendar.timeZone === "America/New_York", "Wrong signed clock");
  const now = Date.UTC(2026, 9, 31, 12);
  const civil = { year: 2026, month: 11, day: 1, hour: 1, minute: 30 };
  const fold = calendar.resolve(civil, now);
  check(
    fold.kind === "ambiguous" &&
      fold.instants.length === 2 &&
      fold.instants[0].scheduledAt === Date.UTC(2026, 10, 1, 5, 30) &&
      fold.instants[1].scheduledAt === scheduledTime,
    "Both autumn occurrences must reach the chooser",
  );
  const chosen = calendar.resolve(civil, now, fold.instants[1].scheduledAt);
  check(chosen.kind === "ready", "The explicit occurrence must be available");
  const created = await account.createScheduledPost({
    ...scheduledDraft,
    scheduledAt: chosen.instant.scheduledAt,
  });
  check(created.kind === "confirmed", "Missing creation receipt");
  const { post } = created;
  check(
    post.id === scheduledReply &&
      post.rootId === scheduleRoot &&
      post.message === "",
    "Wrong creation receipt",
  );
  check(
    post.fileIds?.[0] === scheduledFile &&
      post.metadata?.files[0].future_field.length === 5,
    "Lost attachment metadata",
  );
  check(
    post.priority?.requested_ack === false &&
      post.props?.keep[3].flag[0] === "x",
    "Lost draft properties",
  );

  const groups = await account.readScheduledPosts(scheduleTeam, true);
  check(
    groups.team[0]?.id === post.id && groups.team[0].createAt === post.createAt,
    "Wrong team list",
  );
  const dm = groups.directChannels?.[0];
  check(
    dm?.id === scheduledDirect &&
      dm.rootId === "" &&
      dm.scheduledAt === scheduledTime,
    "Wrong personal list",
  );
  check(
    dm.repeatType === (repeating ? "weekly" : undefined),
    "Changed recurrence on read",
  );
  if (repeating) {
    // No repeat_type is a reschedule of the existing series. "" stops it.
    const { repeatType: _type, repeatTimezone: _zone, ...reschedule } = dm;
    const retained = await account.updateScheduledPost({
      ...reschedule,
      scheduledAt: scheduledTime + 9000,
    });
    check(
      retained.kind === "confirmed" && retained.post.repeatType === "weekly",
      "Omission ended the series",
    );
    const stopped = await account.updateScheduledPost({
      ...retained.post,
      repeatType: "",
      repeatTimezone: "",
    });
    check(
      stopped.kind === "confirmed" && stopped.post.repeatType === "",
      "Explicit one-time schedule did not end the series",
    );
  }

  const reopened = calendar.restore(post.scheduledAt);
  check(reopened, "The confirmed time must reopen");
  const selection = calendar.resolve(reopened.value, now, reopened.chosenAt);
  check(
    selection.kind === "ready",
    "Reopening must keep the chosen occurrence",
  );
  const updated = await account.updateScheduledPost({
    ...post,
    scheduledAt: selection.instant.scheduledAt,
  });
  check(
    updated.kind === "confirmed" &&
      updated.post.id === post.id &&
      updated.post.scheduledAt === scheduledTime,
    "Missing update receipt",
  );
  const removed = await account.deleteScheduledPost(post.id);
  check(
    removed.kind === "confirmed" && removed.post.rootId === scheduleRoot,
    "Missing delete receipt",
  );
  const disconnected = await account.createScheduledPost({
    channelId: post.channelId,
    message: disconnectedMessage,
    scheduledAt: scheduledTime,
  });
  check(
    disconnected.kind === "unconfirmed",
    "Disconnected create was reported as a receipt",
  );
  const readBack = await account.readScheduledPosts(scheduleTeam, true);
  check(
    readBack.team.length === 1 && readBack.team[0].id === scheduledLost,
    "Read after disconnect did not see the server record",
  );

  const foreign = await account
    .readScheduledPosts(deniedTeam, false)
    .catch((error: unknown) => error);
  check(
    foreign instanceof ResponseError && foreign.response.status === 403,
    "The server must decide view_team for the selected team",
  );
  const denied = await account.deleteScheduledPost(deniedTeam);
  check(
    denied.kind === "refused" && denied.refusal.status === 403,
    "The server must decide whether the scheduled post belongs to the owner",
  );
  console.log(
    "Signed schedule calendar retained the second New York occurrence for creation and rescheduling.",
  );
}
