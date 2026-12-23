import { mutationFailure } from "../mattermost/mutation-error.ts";
import { ComposerPreferenceBusyError } from "../mattermost/saved-composer-preferences.ts";
import type { StandardEmojiTone } from "../mattermost/standard-emoji-picker.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

export type ComposerEmojiToneAccount = Pick<
  WorkspaceConnection,
  | "readSavedComposerPreferences"
  | "refreshComposerPreferences"
  | "updateEmojiTonePreference"
>;

type ConfirmedTone = StandardEmojiTone | null | undefined;
export type ToneAttempt = {
  source: symbol;
  requested: StandardEmojiTone;
  previous: ConfirmedTone;
  kind:
    | "saving"
    | "slow"
    | "busy"
    | "forbidden"
    | "refused"
    | "unauthorized"
    | "offline"
    | "unknown"
    | "checking"
    | "unreachable"
    | "previous"
    | "different";
};

export function toneNeedsVerification(attempt: ToneAttempt | null) {
  return attempt?.kind === "unknown" || attempt?.kind === "unreachable";
}

export function toneIsSaving(attempt: ToneAttempt | null) {
  return attempt?.kind === "saving" || attempt?.kind === "slow";
}

const choices = new WeakMap<
  ComposerEmojiToneAccount,
  ReturnType<typeof createTone>
>();

export function composerEmojiTone(account: ComposerEmojiToneAccount) {
  const existing = choices.get(account);
  if (existing) return existing;
  const choice = createTone(account);
  choices.set(account, choice);
  return choice;
}

function retired(error: unknown) {
  return (
    error === "cancelled" ||
    error === "unknown_connection" ||
    error === "session_unavailable"
  );
}

function createTone(account: ComposerEmojiToneAccount) {
  let confirmed: ConfirmedTone;
  let initialized = false;
  let attempt: ToneAttempt | null = null;
  let revision = 0;
  const listeners = new Set<() => void>();

  function notify() {
    for (const listener of listeners) listener();
  }

  function publish(tone: ConfirmedTone) {
    if (initialized && tone === confirmed) return;
    initialized = true;
    confirmed = tone;
    notify();
  }

  function show(next: ToneAttempt | null) {
    attempt = next;
    notify();
  }

  async function refresh() {
    const requested = ++revision;
    try {
      const saved = await account.readSavedComposerPreferences();
      if (requested === revision) publish(saved.emojiTone);
    } catch {
      // A failed local read leaves the most recent confirmed value usable.
      if (requested === revision) publish(confirmed);
    }
  }

  async function save(tone: StandardEmojiTone, signal?: AbortSignal) {
    if (signal?.aborted) return "cancelled";
    if (tone === confirmed) return "confirmed";
    const started = revision;

    try {
      await account.updateEmojiTonePreference(tone, signal);
    } catch (error) {
      if (retired(error)) return "cancelled";
      if (error instanceof ComposerPreferenceBusyError)
        return signal?.aborted ? "cancelled" : "busy";
      const failure = await mutationFailure(error).catch((reason) => ({
        kind: retired(reason)
          ? ("cancelled" as const)
          : ("unconfirmed" as const),
      }));
      if (signal?.aborted) return "cancelled";
      if (failure.kind === "refused" && failure.refusal.status === 403)
        return "forbidden";
      return failure.kind;
    }

    // A picker may have reopened after SQLite accepted the write and observed
    // a still newer value before JavaScript received this acknowledgement.
    if (revision !== started) await refresh();
    else {
      revision++;
      publish(tone);
    }
    return "confirmed";
  }

  async function choose(
    requested: StandardEmojiTone,
    source: symbol,
    online: boolean,
  ) {
    if (
      toneIsSaving(attempt) ||
      toneNeedsVerification(attempt) ||
      attempt?.kind === "checking"
    )
      return "ignored";
    if (requested === confirmed) {
      show(null);
      return "same";
    }
    const change = { source, requested, previous: confirmed };
    if (!online) {
      show({ ...change, kind: "offline" });
      return "offline";
    }
    show({ ...change, kind: "saving" });
    const slow = setTimeout(() => show({ ...change, kind: "slow" }), 1000);
    const result = await save(requested);
    clearTimeout(slow);
    if (result === "confirmed" || result === "cancelled") {
      show(null);
      return result;
    }
    const kind = result === "unconfirmed" ? "unknown" : result;
    show({ ...change, kind });
    return kind;
  }

  async function verify(source: symbol, online: boolean) {
    if (!attempt || !toneNeedsVerification(attempt)) return "ignored";
    const choice = { ...attempt, source };
    show({ ...choice, kind: "checking" });
    try {
      if (online) {
        const current = await account.refreshComposerPreferences();
        if (current.emojiTone !== undefined) {
          revision++;
          publish(current.emojiTone);
          if (current.emojiTone === choice.requested) {
            show(null);
            return "confirmed";
          }
          const kind =
            choice.previous != null && choice.previous === current.emojiTone
              ? "previous"
              : "different";
          show({ ...choice, kind });
          return kind;
        }
      }
    } catch (error) {
      if (retired(error)) {
        show(null);
        return "cancelled";
      }
      await mutationFailure(error).catch(() => null);
    }
    show({ ...choice, kind: "unreachable" });
    return "unreachable";
  }

  return {
    getSnapshot: () => confirmed,
    // Preserve the distinction between absent and unknown preferences in the picker.
    getSuggestionTone: () =>
      initialized ? (confirmed ?? "default") : undefined,
    getAttempt: () => attempt,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    refresh,
    save,
    choose,
    verify,
  };
}
