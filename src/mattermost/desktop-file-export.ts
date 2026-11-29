import { invoke } from "@tauri-apps/api/core";

type Saved = "saved" | "cancelled";

export async function saveDesktopAttachment(
  rid: number,
  fileId: string,
  suggestedName?: string,
  signal?: AbortSignal,
): Promise<Saved> {
  if (signal?.aborted) return "cancelled";
  let cancel: (() => void) | undefined;
  try {
    const operation = await invoke<number | null>("prepare_file_export", {
      rid,
      fileId,
    });
    if (operation === null) return "cancelled";
    const address = { rid, operation };
    if (signal?.aborted) {
      await invoke<void>("cancel_file_export", address);
      return "cancelled";
    }
    cancel = () => {
      // The save command owns the definitive result, including a concurrent publication.
      void invoke<void>("cancel_file_export", address).catch(() => {});
    };
    signal?.addEventListener("abort", cancel, { once: true });
    return await invoke<Saved>("save_attachment", {
      ...address,
      suggestedName,
    });
  } catch (error) {
    if (
      signal?.aborted &&
      typeof error === "object" &&
      error !== null &&
      "kind" in error &&
      error.kind === "connection" &&
      "cause" in error &&
      (error.cause === "unknown_exchange" ||
        error.cause === "unknown_connection")
    )
      return "cancelled";
    throw error;
  } finally {
    if (cancel) signal?.removeEventListener("abort", cancel);
  }
}
