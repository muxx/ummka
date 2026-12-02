import type { PendingPost } from "../mattermost/account-delivery.ts";
import type { LocalChannelWindow } from "../mattermost/local-history.ts";

import type { outgoingRowState } from "../mattermost/outgoing-row-state.ts";

export type OutgoingRow = PendingPost & {
  state: ReturnType<typeof outgoingRowState>;
};

type Saved = LocalChannelWindow["posts"][number];
export type TimelineMessage = { localId?: string } & (
  | (Saved & { outgoing?: never })
  | (Pick<
      Saved,
      "id" | "userId" | "createAt" | "editAt" | "message" | "isPinned"
    > & {
      outgoing: OutgoingRow;
    })
);

export type OutgoingPlacement = "timeline" | "afterGap" | "hidden";

/** Both inputs are newest first. The server owns tie order and SQLite owns the order of local attempts. */
export function conversationRows(
  history: readonly Saved[],
  pending: readonly OutgoingRow[],
  channelId: string,
  rootId: string | null,
  userId: string,
  placement: OutgoingPlacement,
  retiredKeys?: ReadonlyMap<string, string>,
) {
  const confirmed = new Map<string, PendingPost>();
  const scoped = pending.filter(
    (post) => post.channelId === channelId && post.rootId === rootId,
  );
  for (const post of scoped)
    if (post.confirmedPostId) confirmed.set(post.confirmedPostId, post);

  const attempts = new Map(scoped.map((post) => [post.pendingId, post]));
  const matched = new Set<string>();
  const matchedAttempts = new Set<string>();
  const saved: TimelineMessage[] = [];
  for (let i = history.length - 1; i >= 0; i--) {
    const post = history[i];
    const observed = post.pendingPostId
      ? attempts.get(post.pendingPostId)
      : undefined;
    const local =
      confirmed.get(post.id) ??
      (observed?.confirmedPostId === null ? observed : undefined);
    const localId = local?.pendingId ?? retiredKeys?.get(post.id);
    if (
      localId &&
      post.userId === userId &&
      post.channelId === channelId &&
      post.rootId === rootId
    ) {
      if (local) {
        matched.add(post.id);
        matchedAttempts.add(local.pendingId);
      }
      saved.push({ ...post, localId });
    } else saved.push(post);
  }
  const messages: TimelineMessage[] = [];
  const afterGap: TimelineMessage[] = [];
  let index = 0;
  if (placement !== "hidden") {
    for (let i = scoped.length - 1; i >= 0; i--) {
      const post = scoped[i];
      if (matchedAttempts.has(post.pendingId)) continue;
      if (placement === "timeline") {
        while (index < saved.length && saved[index].createAt <= post.createdAt)
          messages.push(saved[index++]);
      }
      const target = placement === "afterGap" ? afterGap : messages;
      target.push({
        id: post.pendingId,
        createAt: post.createdAt,
        editAt: 0,
        isPinned: false,
        message: post.message,
        userId,
        outgoing: post,
      });
    }
  }
  while (index < saved.length) messages.push(saved[index++]);
  return { messages, afterGap, matched: [...matched] };
}
