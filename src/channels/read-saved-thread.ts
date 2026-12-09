import { ResponseError } from "../../vendor/mattermost/index.js";
import type {
  LocalThreadWindow,
  ThreadWindowQuery,
} from "../mattermost/local-history.ts";
import type { ThreadReadingPlace } from "./thread-inbox.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

type Reader = Pick<WorkspaceConnection, "readThreadWindow">;
export type ThreadAddress = Pick<
  ThreadWindowQuery,
  "teamId" | "channelId" | "rootId" | "collapsedThreads"
>;
export type SavedThread = Extract<LocalThreadWindow, { kind: "ready" }>;

export async function readSavedThread(
  account: Reader,
  address: ThreadAddress,
  place: ThreadReadingPlace | undefined,
  replyId: string | undefined,
  lastViewedAt: number | undefined,
  signal: AbortSignal,
) {
  async function read(position: ThreadWindowQuery["position"]) {
    signal.throwIfAborted();
    const result = await account.readThreadWindow({
      ...address,
      position,
      limit: 120,
    });
    signal.throwIfAborted();
    return result;
  }
  if (replyId)
    return { snapshot: await read({ kind: "around", postId: replyId }) };
  if (place?.atEnd) return { snapshot: await read({ kind: "latest" }), place };
  if (place?.id) {
    for (const id of [place.id, place.nextId, place.previousId]) {
      if (!id) continue;
      const snapshot = await read({ kind: "around", postId: id });
      if (snapshot.kind === "unavailable") return { snapshot };
      if (snapshot.kind === "ready")
        return {
          snapshot,
          place: {
            ...place,
            id,
            focus: id === place.id ? place.focus : { kind: "feed" as const },
          },
        };
    }
  }
  return {
    snapshot: await read(
      lastViewedAt === undefined
        ? { kind: "latest" }
        : { kind: "unread", lastViewedAt },
    ),
  };
}

// Each UI page is signed by Mattermost and committed by the account bridge.
// Only bodies from the subsequent visible local window enter the discussion.
export function threadHistoryAccount(
  connection: WorkspaceConnection,
  teamId: string,
) {
  return {
    lifetime: connection.lifetime,
    readSavedProfiles: connection.readSavedProfiles,
    async readThreadPage(
      query: Parameters<WorkspaceConnection["readThreadPage"]>[0],
      signal?: AbortSignal,
    ): ReturnType<WorkspaceConnection["readThreadPage"]> {
      const page = await connection.readThreadPage(query, signal);
      if (page.kind !== "page") return page;
      const middle = page.replies[Math.floor(page.replies.length / 2)];
      const position: ThreadWindowQuery["position"] = middle
        ? { kind: "around", postId: middle.id }
        : query.cursor
          ? { kind: "around", postId: query.cursor.id }
          : query.fromCreateAt
            ? {
                kind: "unread",
                lastViewedAt:
                  query.fromCreateAt - (query.direction === "up" ? 1 : 0),
              }
            : query.direction === "up"
              ? { kind: "latest" }
              : { kind: "unread", lastViewedAt: 0 };
      const snapshot = await connection.readThreadWindow({
        channelId: query.channelId,
        rootId: query.rootId,
        collapsedThreads: query.collapsedThreads,
        teamId,
        position,
        limit: 120,
      });
      signal?.throwIfAborted();
      if (snapshot.kind === "unavailable")
        throw new ResponseError(
          new Response(null, { status: 403 }),
          "Thread is unavailable.",
        );
      if (snapshot.kind !== "ready")
        throw new Error("Committed thread window is no longer available.");
      const bodies = new Map(snapshot.replies.map((row) => [row.id, row]));
      return {
        ...page,
        root: { ...page.root, storedBody: snapshot.root },
        replies: page.replies.flatMap((row) => {
          const body = bodies.get(row.id);
          return body ? [{ ...row, storedBody: body }] : [];
        }),
      };
    },
  };
}
