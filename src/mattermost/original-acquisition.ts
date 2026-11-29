import { Channel, invoke } from "@tauri-apps/api/core";

export type OriginalProgress = {
  writtenBytes: bigint;
  totalBytes: bigint | null;
};
export type OriginalAcquisitionOptions = {
  signal?: AbortSignal;
  onProgress?: (update: OriginalProgress) => void;
};
type Count = { writtenBytes: string; totalBytes: string | null };
type WireResult =
  | { status: "ready"; size: string }
  | { status: "cancelled" | "busy" };

function missing(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "kind" in error &&
    error.kind === "connection" &&
    "cause" in error &&
    (error.cause === "unknown_exchange" || error.cause === "unknown_connection")
  );
}

export async function acquireAccountOriginal(
  rid: number,
  fileId: string,
  accountLifetime: AbortSignal,
  options: OriginalAcquisitionOptions = {},
) {
  const { signal, onProgress } = options;
  const cancelled = { status: "cancelled" } as const;
  const active = signal
    ? AbortSignal.any([signal, accountLifetime])
    : accountLifetime;
  if (active.aborted) return cancelled;
  let operation: number;
  try {
    operation = await invoke<number>("prepare_original_acquisition", {
      rid,
      fileId,
    });
  } catch (error) {
    if (active.aborted) return cancelled;
    throw error;
  }
  const owner = { rid, operation };
  const cancel = async () => {
    try {
      await invoke<void>("cancel_original_acquisition", owner);
    } catch (error) {
      if (!missing(error)) throw error;
    }
  };
  if (active.aborted) {
    await cancel();
    return cancelled;
  }
  let finished = false;
  const stop = () => {
    void cancel().catch(() => {});
  };
  active.addEventListener("abort", stop, { once: true });
  const progress = onProgress
    ? new Channel<Count>((event) => {
        if (!finished && !active.aborted)
          onProgress({
            writtenBytes: BigInt(event.writtenBytes),
            totalBytes:
              event.totalBytes === null ? null : BigInt(event.totalBytes),
          });
      })
    : null;
  try {
    const outcome = await invoke<WireResult>("receive_original_acquisition", {
      ...owner,
      progress,
    });
    if (accountLifetime.aborted) return cancelled;
    return outcome.status === "ready"
      ? { status: "ready" as const, size: BigInt(outcome.size) }
      : outcome;
  } catch (error) {
    // Preparation succeeded. Closing either owner before receive consumes its operation.
    if (accountLifetime.aborted || missing(error)) return cancelled;
    throw error;
  } finally {
    finished = true;
    active.removeEventListener("abort", stop);
  }
}
