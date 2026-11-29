import type {
  PatchPostRequest,
  PostsApi,
} from "../../vendor/mattermost/index.js";
import { channelPostChange } from "./channel-post-records.ts";
import type { LocalPost } from "./local-history.ts";
import { isMattermostId } from "./model-fields.ts";

export type OwnPostTarget = Pick<
  LocalPost,
  "id" | "userId" | "channelId" | "rootId"
>;

export type OwnPostEdit =
  | string
  | { message: string; fileIds: readonly string[] };

export type ConfirmedPostHistoryRetry = {
  apply(signal?: AbortSignal): Promise<"applied" | "unavailable">;
  dispose(): Promise<void>;
};

export class ConfirmedPostHistoryError extends Error {
  override name = "ConfirmedPostHistoryError";
  readonly retry?: ConfirmedPostHistoryRetry;

  constructor(cause: unknown, retry?: ConfirmedPostHistoryRetry) {
    super("The confirmed Mattermost change could not be recorded locally.", {
      cause,
    });
    this.retry = retry;
  }
}

export function assertOwnPostTarget(
  accountId: string,
  { id, userId, channelId, rootId }: OwnPostTarget,
) {
  if (
    !isMattermostId(id) ||
    !isMattermostId(userId) ||
    userId !== accountId ||
    !isMattermostId(channelId) ||
    (rootId !== null && (!isMattermostId(rootId) || rootId === id))
  )
    throw new TypeError("Invalid published post target for this account.");
}

function requirePostConfirmation(
  response: Response,
  action: "edit" | "deletion",
) {
  if (response.status === 200) return;
  // The native transport retains the exchange until its body is read or cancelled.
  void response.body?.cancel().catch(() => {});
  throw new TypeError(`Mattermost did not confirm the post ${action}.`);
}

export function prepareOwnPostEdit(
  posts: PostsApi,
  accountId: string,
  edit: OwnPostEdit,
) {
  const message = typeof edit === "string" ? edit : edit?.message;
  if (typeof message !== "string") {
    throw new TypeError("Invalid Mattermost post text.");
  }
  const patchPostRequest: PatchPostRequest = { message };
  if (typeof edit !== "string") {
    const { fileIds } = edit;
    if (!Array.isArray(fileIds))
      throw new TypeError("Invalid Mattermost post file IDs.");
    const chosen = [...fileIds];
    if (!chosen.every(isMattermostId) || new Set(chosen).size !== chosen.length)
      throw new TypeError("Invalid Mattermost post file IDs.");
    patchPostRequest.fileIds = chosen;
  }
  return async (target: OwnPostTarget, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    assertOwnPostTarget(accountId, target);
    const { id, channelId, rootId } = target;
    const response = await posts.patchPostRaw(
      { postId: id, patchPostRequest },
      { signal },
    );
    requirePostConfirmation(response.raw, "edit");
    const row = channelPostChange(channelId, id, await response.value());
    signal?.throwIfAborted();
    if (
      row.kind !== "save" ||
      row.userId !== accountId ||
      row.rootId !== rootId
    )
      throw new TypeError("Mattermost confirmed a different published post.");
    return row;
  };
}

export async function editOwnPostMessage(
  posts: PostsApi,
  accountId: string,
  target: OwnPostTarget,
  edit: OwnPostEdit,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  return prepareOwnPostEdit(posts, accountId, edit)(target, signal);
}

export async function deleteOwnPost(
  posts: PostsApi,
  accountId: string,
  target: OwnPostTarget,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  assertOwnPostTarget(accountId, target);
  const response = await posts.deletePostRaw({ postId: target.id }, { signal });
  requirePostConfirmation(response.raw, "deletion");
  if ((await response.value())?.status !== "OK")
    throw new TypeError("Mattermost did not confirm the post deletion.");
  signal?.throwIfAborted();
}
