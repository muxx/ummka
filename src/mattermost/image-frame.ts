export const positiveDimension = (n: number) =>
  Number.isInteger(n) && n > 0 && n <= 0x7fffffff;

export function imageFrame(
  bytes: ArrayBuffer,
  maxWidth: number,
  maxHeight: number,
  offset = 0,
) {
  const pixelOffset = offset + 8;
  if (bytes.byteLength < pixelOffset)
    throw new RangeError("Incomplete image response");
  const header = new DataView(bytes, offset, 8);
  const width = header.getInt32(0, true);
  const height = header.getInt32(4, true);
  if (
    !positiveDimension(width) ||
    !positiveDimension(height) ||
    width > maxWidth ||
    height > maxHeight ||
    width * height > 1_048_576 ||
    bytes.byteLength !== pixelOffset + width * height * 4
  )
    throw new RangeError("Invalid image response dimensions");
  return { width, height, pixels: new Uint8ClampedArray(bytes, pixelOffset) };
}

export async function readPreparedImage<T>(
  operation: {
    prepare: () => Promise<number>;
    read: (operation: number) => Promise<ArrayBuffer>;
    cancel: (operation: number) => Promise<void>;
  },
  decode: (bytes: ArrayBuffer) => T,
  signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted();
  const id = await operation.prepare();
  let cancellation: Promise<void> | undefined;
  const cancel = () => {
    cancellation ??= operation.cancel(id);
    // The connection can remove the resource before cancellation arrives.
    void cancellation.catch(() => {});
  };
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    signal?.throwIfAborted();
    const bytes = await operation.read(id);
    signal?.throwIfAborted();
    if (!(bytes instanceof ArrayBuffer))
      throw new TypeError("Invalid image response");
    return decode(bytes);
  } catch (error) {
    cancel();
    signal?.throwIfAborted();
    throw error;
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}
