import { invoke } from "@tauri-apps/api/core";

export async function messageMediaOperation<T>(
  rid: number,
  command: "save_message_media" | "read_message_document",
  args: Record<string, unknown>,
  signal: AbortSignal,
): Promise<T> {
  signal.throwIfAborted();
  const operation = await invoke<number>("prepare_message_media", { rid });
  const owner = { rid, operation };
  let release: Promise<void> | undefined;
  const close = () => {
    release ??= invoke<void>("close_message_media", owner).catch(() => {});
  };
  signal.addEventListener("abort", close, { once: true });
  try {
    signal.throwIfAborted();
    return await invoke<T>(command, { ...args, ...owner });
  } finally {
    signal.removeEventListener("abort", close);
    close();
    await release;
  }
}
