import type {
  FileInfo,
  FilesApi,
  Post,
  PostsApi,
} from "../../vendor/mattermost/index.js";
import { channelPostChange } from "./channel-post-records.ts";
import type { LocalPost } from "./local-history.ts";
import { isMattermostId, isMattermostTime } from "./model-fields.ts";
import { receivedFileDetails } from "./received-file.ts";

export class PostObservationSuperseded extends Error {
  constructor() {
    super("Post observation superseded by a local history change.");
  }
}

export type PostAnchor = { postId: string; channelId: string } & (
  | {
      post: LocalPost;
      rootId: LocalPost["rootId"];
      replyCount?: number;
      deleted?: never;
    }
  | { post: null; rootId?: never; replyCount?: never; deleted?: true }
);

export async function retryPostObservation<T>(
  read: () => Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  signal.throwIfAborted();
  try {
    return await read();
  } catch (error) {
    if (!(error instanceof PostObservationSuperseded)) throw error;
    signal.throwIfAborted();
    return read();
  }
}

export async function readPostAnchor(
  posts: Pick<PostsApi, "getPost">,
  postId: string,
  signal?: AbortSignal,
  source?: (post: Post) => void,
): Promise<PostAnchor> {
  signal?.throwIfAborted();
  if (!isMattermostId(postId))
    throw new TypeError("Invalid Mattermost post ID.");
  const response = await posts.getPost({ postId }, { signal });
  signal?.throwIfAborted();
  if (!isMattermostId(response?.channelId))
    throw new TypeError("Invalid Mattermost post anchor.");
  const change = channelPostChange(response.channelId, postId, response, {
    flatReplyCounts: true,
    acknowledgementCoverage: "complete",
    reminderCoverage: "complete",
  });
  if (change.kind === "remove")
    return {
      postId,
      channelId: change.channelId,
      post: null,
      deleted: true as const,
    };
  source?.(response);
  const { kind: _kind, ...post } = change;
  const replyCount = post.rootId === null ? response.replyCount : undefined;
  if (replyCount !== undefined && !isMattermostTime(replyCount, 0))
    throw new TypeError("Invalid Mattermost post reply count.");
  return {
    postId,
    channelId: post.channelId,
    rootId: post.rootId,
    post,
    ...(replyCount !== undefined && { replyCount }),
  };
}

export async function readFileAnchor(
  files: Pick<FilesApi, "getFileInfo">,
  fileId: string,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (!isMattermostId(fileId))
    throw new TypeError("Invalid Mattermost file ID.");
  const file = await files.getFileInfo({ fileId }, { signal });
  signal?.throwIfAborted();
  return fileAddress(file, fileId);
}
function fileAddress(file: FileInfo, fileId: string) {
  if (
    file?.id !== fileId ||
    !isMattermostId(file.channelId) ||
    (file.postId !== undefined &&
      file.postId !== "" &&
      !isMattermostId(file.postId))
  )
    throw new TypeError("Invalid Mattermost file anchor.");
  return { fileId, channelId: file.channelId, postId: file.postId || null };
}

export async function readChannelFile(
  files: Pick<FilesApi, "getFileInfoRaw">,
  channelId: string | null,
  fileId: string,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (
    (channelId !== null && !isMattermostId(channelId)) ||
    !isMattermostId(fileId)
  )
    throw TypeError("Invalid Mattermost channel file address.");
  const reply = await files.getFileInfoRaw({ fileId }, { signal });
  if (reply.raw.status !== 200) {
    await reply.raw.body?.cancel();
    throw TypeError("Incomplete Mattermost file response.");
  }
  const info = await reply.value();
  signal?.throwIfAborted();
  const address = fileAddress(info, fileId);
  if (channelId !== null && address.channelId !== channelId)
    throw TypeError("Mattermost returned a file from another channel.");
  return { file: receivedFileDetails(info), postId: address.postId };
}
