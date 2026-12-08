import { invoke } from "@tauri-apps/api/core";

export const MEDIA_OPEN_TIMEOUT_MS = 30_000;

export async function messageMediaOperation<T>(
  rid: number,
  command: "save_message_media" | "read_message_document",
  args: Record<string, unknown>,
  signal: AbortSignal,
): Promise<T> {
  return withMessageMediaOperation(rid, signal, (owner) =>
    invoke<T>(command, { ...args, ...owner }),
  );
}

export async function withMessageMediaOperation<T>(
  rid: number,
  signal: AbortSignal,
  run: (owner: { rid: number; operation: number }) => Promise<T>,
): Promise<T> {
  const lease = await prepareMessageMedia(rid, signal);
  try {
    signal.throwIfAborted();
    return await run(lease.owner);
  } finally {
    await lease.close();
  }
}

export async function prepareMessageMedia(rid: number, signal: AbortSignal) {
  signal.throwIfAborted();
  const operation = await invoke<number>("prepare_message_media", { rid });
  const owner = { rid, operation };
  let release: Promise<void> | undefined;
  const close = () => {
    signal.removeEventListener("abort", close);
    release ??= invoke<void>("close_message_media", owner).catch(() => {});
    return release;
  };
  if (signal.aborted) {
    await close();
    signal.throwIfAborted();
  }
  signal.addEventListener("abort", close, { once: true });
  return { owner, close };
}
