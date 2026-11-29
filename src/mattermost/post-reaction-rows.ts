import type { Post, Reaction } from "../../vendor/mattermost/index.js";
import { isMattermostId, isMattermostTime } from "./model-fields.ts";

export function isReactionEmojiName(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_+-]{1,64}$/u.test(value);
}

export function activePostReaction(
  row: Reaction,
  postId: string,
  channelId?: string,
) {
  if (
    !row ||
    row.postId !== postId ||
    !isMattermostId(row.userId) ||
    !isReactionEmojiName(row.emojiName) ||
    (row.channelId !== "" &&
      (!isMattermostId(row.channelId) ||
        (channelId !== undefined && row.channelId !== channelId))) ||
    !isMattermostTime(row.createAt, 1) ||
    !isMattermostTime(row.updateAt, 1) ||
    row.deleteAt !== 0 ||
    (row.remoteId !== null && typeof row.remoteId !== "string")
  )
    throw new TypeError("Invalid active Mattermost post reaction.");
  return row;
}

/** Interpret reaction coverage only for an already validated post in complete history. */
export function historyPostReactions(
  post: Pick<Post, "hasReactions" | "metadata">,
  postId: string,
  channelId: string,
): readonly Reaction[] | undefined {
  const rows = post.metadata?.reactions;
  if (
    (post.hasReactions !== undefined &&
      typeof post.hasReactions !== "boolean") ||
    (rows !== undefined && !Array.isArray(rows))
  )
    throw new TypeError("Invalid Mattermost post reaction metadata.");
  if (rows === undefined || rows.length === 0)
    return post.hasReactions === true ? undefined : [];
  const seen = new Set<string>();
  return rows.map((row) => {
    const active = activePostReaction(row, postId, channelId);
    const identity = `${active.userId}:${active.emojiName}`;
    if (seen.has(identity))
      throw new TypeError("Duplicate active Mattermost post reaction.");
    seen.add(identity);
    return active;
  });
}
