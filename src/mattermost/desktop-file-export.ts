import { invoke } from "@tauri-apps/api/core";

type Saved = "saved" | "cancelled";

type Source = "server" | "cache";
type ExportOptions = {
  source: Source;
  rid: number;
  postId: string | null;
  fileId: string;
  online: boolean;
  suggestedName?: string;
  signal: AbortSignal;
  refresh: (channel: unknown) => Promise<void>;
};
export async function saveDesktopAttachment({
  source,
  rid,
  postId,
  fileId,
  online,
  suggestedName,
  signal,
  refresh,
}: ExportOptions): Promise<Saved | "missing"> {
  if (signal.aborted) return "cancelled";
  let cancel: (() => void) | undefined;
  try {
    const operation = await invoke<number | null>("prepare_file_export", {
      rid,
      postId,
      fileId,
    });
    if (operation === null) return "cancelled";
    const address = { rid, operation };
    if (signal.aborted) {
      await invoke<void>("cancel_file_export", address);
      return "cancelled";
    }
    cancel = () => {
      // The save command owns the definitive result, including a concurrent publication.
      void invoke<void>("cancel_file_export", address).catch(() => {});
    };
    signal.addEventListener("abort", cancel, { once: true });
    const save = () =>
      invoke<Saved | "missing">("save_attachment", {
        source,
        online,
        ...address,
        suggestedName,
      });
    try {
      return await save();
    } catch (error) {
      if (
        !online ||
        !postId ||
        !error ||
        typeof error !== "object" ||
        !("kind" in error) ||
        error.kind !== "refresh_post" ||
        !("channel" in error)
      )
        throw error;
      try {
        signal.throwIfAborted();
        await refresh(error.channel);
        signal.throwIfAborted();
        return await save();
      } catch (failure) {
        await invoke<void>("cancel_file_export", address).catch(() => {});
        if (signal.aborted) return "cancelled";
        throw failure;
      }
    }
  } catch (error) {
    if (
      signal.aborted &&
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
    if (cancel) signal.removeEventListener("abort", cancel);
  }
}
