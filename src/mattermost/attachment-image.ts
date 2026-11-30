import { invoke } from "@tauri-apps/api/core";
import {
  imageFrame,
  positiveDimension,
  readPreparedImage,
} from "./image-frame.ts";
import { isMattermostId } from "./model-fields.ts";

export interface AttachmentImageRequest {
  fileId: string;
  variant: "thumbnail" | "preview";
  access: "cache" | "obtain";
  maxWidth: number;
  maxHeight: number;
}

export async function readAttachmentImage(
  rid: number,
  request: AttachmentImageRequest,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (
    !isMattermostId(request.fileId) ||
    !(request.variant === "thumbnail" || request.variant === "preview") ||
    !(request.access === "cache" || request.access === "obtain")
  )
    throw new TypeError("Invalid attachment image request");
  if (
    !positiveDimension(request.maxWidth) ||
    !positiveDimension(request.maxHeight)
  )
    throw new RangeError("Invalid image bounds");

  return readPreparedImage(
    {
      prepare: () => invoke<number>("prepare_attachment_image", { rid }),
      read: (operation) =>
        invoke<ArrayBuffer>("read_attachment_image", {
          rid,
          operation,
          request,
        }),
      cancel: (operation) =>
        invoke<void>("cancel_attachment_image", { rid, operation }),
    },
    (bytes) => {
      if (bytes.byteLength === 0 && request.access === "cache") return null;
      return imageFrame(bytes, request.maxWidth, request.maxHeight);
    },
    signal,
  );
}
