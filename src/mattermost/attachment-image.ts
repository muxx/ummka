import { invoke } from "@tauri-apps/api/core";
import { isMattermostId } from "./model-fields.ts";

export interface AttachmentImageRequest {
  fileId: string;
  variant: "thumbnail" | "preview";
  access: "cache" | "obtain";
  maxWidth: number;
  maxHeight: number;
}

const positiveDimension = (n: number) =>
  Number.isInteger(n) && n > 0 && n <= 0x7fffffff;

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

  const operation = await invoke<number>("prepare_attachment_image", { rid });
  let cancellation: Promise<void> | undefined;
  const cancel = () => {
    cancellation ??= invoke<void>("cancel_attachment_image", {
      rid,
      operation,
    });
    // Connection retirement can remove the resource before cancellation arrives.
    void cancellation.catch(() => {});
  };
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    signal?.throwIfAborted();
    const bytes = await invoke<ArrayBuffer>("read_attachment_image", {
      rid,
      operation,
      request,
    });
    signal?.throwIfAborted();
    if (!(bytes instanceof ArrayBuffer))
      throw new TypeError("Invalid image response");
    if (bytes.byteLength === 0 && request.access === "cache") return null;
    if (bytes.byteLength < 8) throw new RangeError("Incomplete image response");
    const header = new DataView(bytes);
    const width = header.getInt32(0, true);
    const height = header.getInt32(4, true);
    if (
      !positiveDimension(width) ||
      !positiveDimension(height) ||
      width > request.maxWidth ||
      height > request.maxHeight ||
      width * height > 1_048_576 ||
      bytes.byteLength !== 8 + width * height * 4
    )
      throw new RangeError("Invalid image response dimensions");
    return { width, height, pixels: new Uint8ClampedArray(bytes, 8) };
  } catch (error) {
    cancel();
    signal?.throwIfAborted();
    throw error;
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}
