import type { RecentEmoji } from "../mattermost/account-recent-emoji.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

export type ComposerEmojiHistoryAccount = Pick<
  WorkspaceConnection,
  "readRecentEmoji" | "rememberRecentEmoji"
>;

const histories = new WeakMap<
  ComposerEmojiHistoryAccount,
  ReturnType<typeof createHistory>
>();

export function composerEmojiHistory(account: ComposerEmojiHistoryAccount) {
  const existing = histories.get(account);
  if (existing) return existing;
  const history = createHistory(account);
  histories.set(account, history);
  return history;
}

function createHistory(account: ComposerEmojiHistoryAccount) {
  let entries: readonly RecentEmoji[] = [];
  let revision = 0;
  let writes = Promise.resolve();
  const listeners = new Set<() => void>();

  async function refresh() {
    const requested = ++revision;
    try {
      // A new picker can open while the preceding editor's insertion is saving.
      await writes;
      if (requested !== revision) return;
      const next = await account.readRecentEmoji();
      if (requested !== revision) return;
      entries = next;
      for (const listener of listeners) listener();
    } catch {
      // The last confirmed list remains available after a local read failure.
    }
  }

  return {
    getSnapshot: () => entries,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    refresh,
    remember(emoji: RecentEmoji) {
      // Only SQLite results update this view. An error leaves the inserted text in its editor.
      writes = writes
        .then(() => account.rememberRecentEmoji(emoji))
        .catch(() => {});
      void refresh();
    },
  };
}
