import type { accountScheduledPosts } from "../../src/mattermost/account-scheduled-posts.ts";
import { ResponseError } from "../../vendor/mattermost/index.js";

export const scheduleTeam = "t".repeat(26);
const scheduleRoot = "r".repeat(26);
export const scheduledReply = "s".repeat(26);
export const scheduledDirect = "d".repeat(26);
export const scheduledLost = "l".repeat(26);
export const deniedTeam = "x".repeat(26);
export const scheduledTime = 1_793_000_000_000;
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
  account: ReturnType<typeof accountScheduledPosts>,
  repeating: boolean,
) {
  const empty = await account.readScheduledPosts(scheduleTeam, false);
  check(
    empty.team.length === 0 && empty.directChannels === undefined,
    "Empty schedule group",
  );

  const created = await account.createScheduledPost(scheduledDraft);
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

  const updated = await account.updateScheduledPost({
    ...post,
    scheduledAt: scheduledTime + 1000,
  });
  check(
    updated.kind === "confirmed" &&
      updated.post.id === post.id &&
      updated.post.scheduledAt === scheduledTime + 1000,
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
}
