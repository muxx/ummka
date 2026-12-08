import type { ChannelPermission } from "../mattermost/channel-permissions.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import type { PostAnchor } from "../mattermost/message-anchors.ts";
import { isMattermostId } from "../mattermost/model-fields.ts";
import {
  postEditWindow,
  type ServerPolicy,
} from "../mattermost/workspace-preferences.ts";

export type PublishedPostChannel = {
  archived: boolean;
  canPost: boolean;
  edit: ChannelPermission;
  remove: ChannelPermission;
  editOthers: ChannelPermission;
  removeOthers: ChannelPermission;
};

export function publishedPostActions(
  post: LocalPost,
  userId: string,
  room: PublishedPostChannel | undefined,
  server: ServerPolicy | null,
  now = Date.now(),
) {
  const own = post.userId === userId;
  const available =
    room &&
    !room.archived &&
    isMattermostId(post.id) &&
    isMattermostId(post.channelId) &&
    !post.type.startsWith("system_") &&
    post.type !== "burn_on_read";
  const editWindow =
    available && (own ? room.edit : room.editOthers) === "allowed"
      ? postEditWindow(server, post.createAt, now)
      : "unknown";
  return {
    own,
    edit:
      room?.canPost || server?.postEditWithoutPosting
        ? editWindow
        : ("unknown" as const),
    remove: Boolean(
      available && (own ? room.remove : room.removeOthers) === "allowed",
    ),
    history: own && editWindow === "open" && post.editAt > 0,
  };
}

export function postFileIds(post: LocalPost) {
  return (
    post.attachments?.fileIds ??
    post.attachments?.files?.map(({ id }) => id) ??
    []
  );
}

export type PostContent = { message: string; fileIds: readonly string[] };

export function postContent(post: LocalPost): PostContent {
  return { message: post.message, fileIds: postFileIds(post) };
}

export function samePostContent(left: PostContent, right: PostContent) {
  const ids = new Set(left.fileIds);
  return (
    left.message === right.message &&
    left.fileIds.length === right.fileIds.length &&
    right.fileIds.every((id) => ids.has(id))
  );
}

export function checkedOwnPostAnchor(anchor: PostAnchor, target: LocalPost) {
  if (
    anchor.postId !== target.id ||
    anchor.channelId !== target.channelId ||
    (anchor.post &&
      (anchor.post.id !== target.id ||
        anchor.post.channelId !== target.channelId ||
        anchor.post.userId !== target.userId ||
        anchor.post.rootId !== target.rootId ||
        anchor.rootId !== target.rootId))
  )
    throw new TypeError("Mattermost returned a different published post.");
  return anchor;
}
