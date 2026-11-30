import { invoke } from "@tauri-apps/api/core";
import {
  imageFrame,
  positiveDimension,
  readPreparedImage,
} from "./image-frame.ts";
import { isMattermostId } from "./model-fields.ts";

export interface CardImageTarget {
  channelId: string;
  postId: string;
}

type CardImageRole = "authorIcon" | "thumbnail" | "image" | "footerIcon";

interface CardImageRequest {
  updateAt: number;
  card: number;
  role: CardImageRole;
  maxWidth: number;
  maxHeight: number;
}

const roles = new Set<CardImageRole>([
  "authorIcon",
  "thumbnail",
  "image",
  "footerIcon",
]);

const cardFormats = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
] as const;

// Reopen explicitly after a failed signed post read to begin a new confirmation.
export async function openCardImageView(
  rid: number,
  { channelId, postId }: CardImageTarget,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  if (!isMattermostId(channelId) || !isMattermostId(postId))
    throw new TypeError("Invalid card image target");
  const view = await invoke<number>("open_card_image_view", {
    rid,
    target: { channelId, postId },
  });
  const lifetime = new AbortController();
  let closed: Promise<void> | undefined;
  function close() {
    if (!closed) {
      signal.removeEventListener("abort", retire);
      lifetime.abort(signal.aborted ? signal.reason : "cancelled");
      closed = invoke<void>("close_card_image_view", { rid, view });
    }
    return closed;
  }
  function retire() {
    // The account may have retired the native resource already.
    void close().catch(() => {});
  }
  signal.addEventListener("abort", retire, { once: true });
  if (signal.aborted) {
    retire();
    signal.throwIfAborted();
  }

  return {
    close,
    async readFrame(
      { updateAt, card, role, maxWidth, maxHeight }: CardImageRequest,
      caller?: AbortSignal,
    ) {
      const active = caller
        ? AbortSignal.any([lifetime.signal, caller])
        : lifetime.signal;
      active.throwIfAborted();
      if (
        !Number.isSafeInteger(updateAt) ||
        updateAt <= 0 ||
        !Number.isInteger(card) ||
        card < 0 ||
        card > 0xffffffff ||
        !roles.has(role)
      )
        throw new TypeError("Invalid card image place");
      if (!positiveDimension(maxWidth) || !positiveDimension(maxHeight))
        throw new RangeError("Invalid image bounds");

      return readPreparedImage(
        {
          prepare: () =>
            invoke<number>("prepare_card_image_frame", { rid, view, updateAt }),
          read: (operation) =>
            invoke<ArrayBuffer>("read_card_image_frame", {
              rid,
              view,
              operation,
              request: { card, role, maxWidth, maxHeight },
            }),
          cancel: (operation) =>
            invoke<void>("cancel_card_image_frame", { rid, view, operation }),
        },
        (bytes) => {
          if (!bytes.byteLength) return null;
          const frame = imageFrame(bytes, maxWidth, maxHeight, 12);
          const header = new DataView(bytes, 0, 12);
          const sourceWidth = header.getUint32(0, true);
          const sourceHeight = header.getUint32(4, true);
          const format = cardFormats[header.getUint32(8, true) - 1];
          if (!format) throw new TypeError("Unknown card image format");
          if (
            sourceWidth < frame.width ||
            sourceHeight < frame.height ||
            sourceWidth * sourceHeight > 33_177_600
          )
            throw new RangeError("Invalid source image dimensions");
          return { sourceWidth, sourceHeight, format, ...frame };
        },
        active,
      );
    },
  };
}
