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
