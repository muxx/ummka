import { invoke } from "@tauri-apps/api/core";

type ViewerResult = "chooser_opened" | "missing" | "no_viewer" | "cancelled";

export async function openAndroidOriginal(
  rid: number,
  postId: string | null,
  fileId: string,
  signal?: AbortSignal,
): Promise<ViewerResult> {
  if (signal?.aborted) return "cancelled";
  const operation = await invoke<number>("prepare_original_viewer", {
    rid,
    postId,
    fileId,
  });
  const owner = { rid, operation };
  const cancel = () => {
    // Launching the chooser can win the race. Its native result remains authoritative.
    void invoke<void>("cancel_original_viewer", owner).catch(() => {});
  };
  try {
    if (signal?.aborted) {
      await invoke<void>("cancel_original_viewer", owner);
      return "cancelled";
    }
    signal?.addEventListener("abort", cancel, { once: true });
    return await invoke<ViewerResult>("show_original_viewer", owner);
  } catch (failure) {
    if (
      typeof failure === "object" &&
      failure !== null &&
      "kind" in failure &&
      failure.kind === "connection" &&
      "cause" in failure &&
      (failure.cause === "unknown_exchange" ||
        failure.cause === "unknown_connection")
    )
      return "cancelled";
    throw failure;
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}
