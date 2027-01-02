import {
  type Configuration,
  ReactionsApi,
} from "../../vendor/mattermost/index.js";
import { isMattermostId } from "./model-fields.ts";
import type { NativeRequestInit } from "./native-fetch.ts";
import {
  activePostReaction,
  isReactionEmojiName,
} from "./post-reaction-rows.ts";

function checkTarget(postId: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (!isMattermostId(postId))
    throw new TypeError("Invalid Mattermost post ID.");
}

export function accountPostReactions(
  config: Configuration,
  userId: string,
  whileOpen: <T>(operation: () => Promise<T>) => Promise<T>,
) {
  const api = new ReactionsApi(config);
  return {
    readPostReactions(
      postId: string,
      signal?: AbortSignal,
      validateBeforeSend?: NativeRequestInit["validateBeforeSend"],
    ) {
      return whileOpen(async () => {
        checkTarget(postId, signal);
        const options: NativeRequestInit = { signal };
        if (validateBeforeSend) options.validateBeforeSend = validateBeforeSend;
        const rows = await api.getReactions({ postId }, options);
        signal?.throwIfAborted();
        return rows === null
          ? []
          : rows.map((row) => activePostReaction(row, postId));
      });
    },
    addOwnReaction(postId: string, emojiName: string, signal?: AbortSignal) {
      return whileOpen(async () => {
        checkTarget(postId, signal);
        if (!isReactionEmojiName(emojiName))
          throw new TypeError("Invalid Mattermost emoji name.");
        const row = await api.saveReaction(
          { saveReactionRequest: { postId, userId, emojiName } },
          { signal },
        );
        signal?.throwIfAborted();
        activePostReaction(row, postId);
        if (row.userId !== userId || row.emojiName !== emojiName)
          throw new TypeError("Mattermost confirmed a different reaction.");
        return row;
      });
    },
    removeOwnReaction(postId: string, emojiName: string, signal?: AbortSignal) {
      return whileOpen(async () => {
        checkTarget(postId, signal);
        if (!isReactionEmojiName(emojiName))
          throw new TypeError("Invalid Mattermost emoji name.");
        const result = await api.deleteReaction(
          { postId, userId: "me", emojiName },
          { signal },
        );
        signal?.throwIfAborted();
        if (result?.status !== "OK")
          throw new TypeError("Mattermost did not confirm reaction removal.");
      });
    },
  };
}
