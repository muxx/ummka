export type PostNotificationMetadata = {
  shouldAck?: boolean;
  channelKind?: "O" | "P" | "D" | "G";
  channelDisplayName?: string;
  senderName?: string;
  image?: boolean;
  otherFile?: boolean;
};

export const channelPostEventBatchSize = 32;

export type ChannelPostChange = {
  channelId: string;
  postId: string;
  rootId: string | null;
} & (
  | {
      kind: "created";
      authorId?: string;
      audience: {
        mentioned: boolean | null;
        following: boolean | null;
      };
      notification: PostNotificationMetadata;
    }
  | {
      kind: "edited" | "deleted";
      audience?: never;
      notification?: never;
      authorId?: never;
    }
);

/** The sidebar needs addresses and server counters, never historical post bodies. */
export function postActivity(changes: readonly ChannelPostChange[]) {
  const channels = new Set<string>();
  let deletedReply = false;
  for (const change of changes) {
    if (change.kind === "created") channels.add(change.channelId);
    if (change.kind === "deleted" && change.rootId) deletedReply = true;
  }
  return {
    kind: "postActivity" as const,
    channelIds: [...channels],
    deletedReply,
  };
}
