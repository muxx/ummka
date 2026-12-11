import { hasDetails, type PublishedFile } from "./post-attachment-cards.ts";
import { workspaceFailure } from "./workspace-data.ts";

// Upload receipts live in the account's workspace. Dismissing its gallery must
// not discard a newer signed decision about the same file.
class DraftPreviewAccess {
  private denied = new Set<string>();
  private reading = new Map<string, AbortSignal>();
  private listeners = new Set<() => void>();

  snapshot = () => this.denied;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private update(key: string, denied: boolean) {
    if (this.denied.has(key) === denied) return;
    this.denied = new Set(this.denied);
    if (denied) this.denied.add(key);
    else this.denied.delete(key);
    for (const listener of this.listeners) listener();
  }

  async read<T extends { file: PublishedFile }>(
    key: string,
    signal: AbortSignal,
    read: () => Promise<T | null>,
  ) {
    this.reading.set(key, signal);
    const current = () => this.reading.get(key) === signal && !signal.aborted;
    try {
      const result = await read();
      if (current())
        this.update(
          key,
          !result || !hasDetails(result.file) || !!result.file.archived,
        );
      return this.denied.has(key) ? null : result;
    } catch (error) {
      const cause = workspaceFailure(error, "network");
      if (
        current() &&
        (cause === "forbidden" ||
          cause === "session" ||
          cause === "unauthorized")
      )
        this.update(key, true);
      throw error;
    } finally {
      if (this.reading.get(key) === signal) this.reading.delete(key);
    }
  }
}

const accounts = new WeakMap<object, DraftPreviewAccess>();
const empty = new DraftPreviewAccess();

export function draftPreviewAccess(account?: object) {
  if (!account) return empty;
  let access = accounts.get(account);
  if (!access) {
    access = new DraftPreviewAccess();
    accounts.set(account, access);
  }
  return access;
}
