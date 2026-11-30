import type { RecentEmoji } from "../mattermost/account-recent-emoji.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import {
  isMattermostEmojiName,
  isMattermostId,
} from "../mattermost/model-fields.ts";
import { mutationFailure } from "../mattermost/mutation-error.ts";
import { activePostReaction } from "../mattermost/post-reaction-rows.ts";
import {
  type ComposerEmojiHistoryAccount,
  composerEmojiHistory,
} from "./composer-emoji-history.ts";
import {
  type PostReactionAccess,
  postReactionBadges,
  postReactionDecision,
  resolveStandardReaction,
} from "./post-reaction-actions.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

type Account = ComposerEmojiHistoryAccount &
  Pick<
    WorkspaceConnection,
    | "readPostReactions"
    | "addOwnReaction"
    | "removeOwnReaction"
    | "readCustomEmoji"
    | "refreshAcknowledgedPostReactions"
    | "verifySelectedPostReactions"
  >;
type Context = { account: Account; channelId: string; userId: string };
type Selection = {
  post: Pick<LocalPost, "id" | "channelId" | "rootId" | "type">;
  action: "add" | "remove" | "toggle";
  /** A palette choice has an identity. A badge carries its exact server name. */
  emoji: RecentEmoji | string;
  access: PostReactionAccess;
};

export function checkSelectedReaction(
  context: Pick<Context, "account" | "userId">,
  target: { channelId: string; id: string },
  emojiName: string,
  signal?: AbortSignal,
) {
  return context.account
    .verifySelectedPostReactions(
      { channelId: target.channelId, postId: target.id },
      signal,
    )
    .then((reactions) => ({
      reactions,
      own: reactions.some(
        (row) => row.userId === context.userId && row.emojiName === emojiName,
      ),
    }));
}

const pendingByAccount = new WeakMap<Account, Set<string>>();

async function findRecentChoice(
  account: Account,
  name: string,
  signal?: AbortSignal,
): Promise<RecentEmoji | undefined> {
  const { findStandardEmoji } = await import("../mattermost/standard-emoji.ts");
  const standard = findStandardEmoji(name);
  if (standard) return { kind: "standard", name: standard.primaryName };
  signal?.throwIfAborted();
  const result = await account.readCustomEmoji(name, signal);
  if (result.kind === "found")
    return { kind: "custom", id: result.emoji.id, name };
}

/** Run on the captured account and post, using an account signal that survives pane navigation. */
export async function submitSelectedPostReaction(
  { account, channelId, userId }: Context,
  selection: Selection,
  signal?: AbortSignal,
  onReconciled?: (published: boolean) => void,
) {
  const { id, rootId, type } = selection.post;
  const target = { id, channelId, rootId };
  const address = { channelId, postId: id };
  const access = { ...selection.access };
  const { action, emoji } = selection;
  const choice = typeof emoji === "string" ? undefined : { ...emoji };
  let emojiName = typeof emoji === "string" ? emoji : emoji.name;
  signal?.throwIfAborted();
  if (
    !isMattermostId(userId) ||
    !isMattermostId(channelId) ||
    channelId !== selection.post.channelId ||
    !isMattermostId(id) ||
    (rootId !== null && (!isMattermostId(rootId) || id === rootId)) ||
    !isMattermostEmojiName(emojiName) ||
    (choice?.kind === "custom" && !isMattermostId(choice.id))
  )
    throw new TypeError("Invalid selected Mattermost reaction.");
  if (type.startsWith("system_") || type === "burn_on_read")
    return { kind: "noTarget", target } as const;
  if (!access.online) return { kind: "offline", target } as const;
  if (access.archived) return { kind: "archived", target } as const;
  let pending = pendingByAccount.get(account);
  if (!pending) {
    pending = new Set();
    pendingByAccount.set(account, pending);
  }
  if (pending.has(id)) return { kind: "busy", target } as const;
  pending.add(id);

  async function readReactions(readSignal?: AbortSignal) {
    readSignal?.throwIfAborted();
    const rows = await account.readPostReactions(id, readSignal);
    readSignal?.throwIfAborted();
    for (const row of rows) activePostReaction(row, id, channelId);
    return rows;
  }

  function refresh() {
    if (onReconciled)
      account.refreshAcknowledgedPostReactions(address, onReconciled);
    else account.refreshAcknowledgedPostReactions(address);
  }

  try {
    const badges = postReactionBadges(id, userId, await readReactions(signal));
    let recent = choice;
    if (choice?.kind === "standard") {
      const { findStandardEmoji } = await import(
        "../mattermost/standard-emoji.ts"
      );
      const selected = resolveStandardReaction(
        badges,
        choice.name,
        findStandardEmoji,
      );
      if (!selected) return { kind: "emojiUnavailable", target } as const;
      emojiName = selected.wire;
      recent = { kind: "standard", name: selected.canonical };
    }
    const decision = postReactionDecision(badges, emojiName, action, access);
    if (decision !== "add" && decision !== "remove")
      return { kind: decision, target, emojiName } as const;
    if (decision === "add") {
      if (!recent || recent.kind === "custom")
        recent = await findRecentChoice(account, emojiName, signal);
      if (
        !recent ||
        (choice?.kind === "custom" &&
          (recent.kind !== "custom" || recent.id !== choice.id))
      )
        return { kind: "emojiUnavailable", target } as const;
    }
    signal?.throwIfAborted();

    try {
      if (decision === "remove") {
        await account.removeOwnReaction(id, emojiName, signal);
        signal?.throwIfAborted();
        refresh();
        return {
          kind: "applied",
          action: "remove",
          target,
          userId,
          emojiName,
        } as const;
      }
      const reaction = activePostReaction(
        await account.addOwnReaction(id, emojiName, signal),
        id,
        channelId,
      );
      signal?.throwIfAborted();
      if (reaction.userId !== userId || reaction.emojiName !== emojiName)
        throw new TypeError(
          "Mattermost confirmed a different selected reaction.",
        );
      refresh();
      if (recent) composerEmojiHistory(account).remember(recent);
      return { kind: "applied", action: "add", target, reaction } as const;
    } catch (error) {
      signal?.throwIfAborted();
      const failure = await mutationFailure(error);
      signal?.throwIfAborted();
      if (failure.kind !== "unconfirmed")
        return { ...failure, target, action: decision, emojiName } as const;
      return {
        kind: "unconfirmed",
        target,
        action: decision,
        emojiName,
        check(checkSignal?: AbortSignal) {
          return checkSelectedReaction(
            { account, userId },
            target,
            emojiName,
            checkSignal,
          );
        },
      } as const;
    }
  } finally {
    pending.delete(id);
  }
}
