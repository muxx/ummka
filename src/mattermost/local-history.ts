import type { channelPostChanges } from "./channel-post-records.ts";

type Saved = Extract<
  ReturnType<typeof channelPostChanges>[number],
  { kind: "save" }
>;
// The local history IPC allows up to 200 posts in one window.
export const localHistoryWindowLimit = 200;

type ChannelScope = { channelId: string; collapsedThreads: boolean };

export type ChannelWindowQuery = ChannelScope &
  (
    | { kind: "latest"; limit: number }
    | { kind: "unread"; lastViewedAt: number; newer: number; older: number }
    | { kind: "around"; postId: string; newer: number; older: number }
    | {
        kind: "aroundFirst";
        candidates: readonly string[];
        newer: number;
        older: number;
      }
  );

type Edge = { kind: "end" | "unknown" } | { kind: "more"; postId: string };

export type LocalPost = Omit<Saved, "kind"> & {
  reactionObservation?: string;
  reminderObservation?: string;
  reminderUpdateAt?: number;
};

export interface LocalChannelWindow {
  posts: LocalPost[];
  newer: Edge;
  older: Edge;
  firstInaccessiblePostTime: number;
}

export type LiveHistoryAccess =
  | { kind: "cutoff"; time: number }
  | { kind: "unavailable"; postId: string };
