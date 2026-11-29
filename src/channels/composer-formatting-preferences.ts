import { createContext } from "react";
import type { FormattingBarContext } from "../mattermost/account-formatting-bar.ts";
import { mutationFailure } from "../mattermost/mutation-error.ts";
import {
  ComposerPreferenceBusyError,
  type SavedComposerPreferences,
} from "../mattermost/saved-composer-preferences.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

type Account = Pick<
  WorkspaceConnection,
  | "readSavedComposerPreferences"
  | "refreshComposerPreferences"
  | "subscribeToWorkspacePreferences"
  | "updateFormattingBarPreference"
>;

type AttemptKind =
  | "saving"
  | "slow"
  | "busy"
  | "offline"
  | "forbidden"
  | "refused"
  | "unauthorized"
  | "unknown"
  | "checking"
  | "unreachable"
  | "previous";

type Attempt = { kind: AttemptKind; hidden: boolean; source: symbol };

export type FormattingPreference = {
  hidden: boolean | null;
  attempt: Attempt | null;
  announcement?: { source: symbol; hidden: boolean };
};

export const unknownFormatting: FormattingPreference = {
  hidden: null,
  attempt: null,
};

export function formattingNeedsRead(attempt: Attempt | null) {
  return attempt?.kind === "unknown" || attempt?.kind === "unreachable";
}

export function formattingIsBusy(attempt: Attempt | null) {
  return (
    attempt?.kind === "saving" ||
    attempt?.kind === "slow" ||
    attempt?.kind === "checking"
  );
}

const keys: readonly FormattingBarContext[] = ["post", "comment", "edit"];

function retired(error: unknown) {
  return (
    error === "cancelled" ||
    error === "unknown_connection" ||
    error === "session_unavailable"
  );
}

export const ComposerFormattingPreferences = createContext<ReturnType<
  typeof observeComposerFormatting
> | null>(null);

export function observeComposerFormatting(account: Account) {
  const preferences = {
    post: unknownFormatting,
    comment: unknownFormatting,
    edit: unknownFormatting,
  };
  const confirmed = { post: 0, comment: 0, edit: 0 };
  const listeners = new Set<() => void>();
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let readVersion = 0;

  function publish(key: FormattingBarContext, snapshot: FormattingPreference) {
    if (signal.aborted) return;
    if (snapshot.hidden !== preferences[key].hidden) confirmed[key]++;
    preferences[key] = snapshot;
    for (const listener of listeners) listener();
  }

  function accept(
    received: SavedComposerPreferences,
    observed: typeof confirmed,
  ) {
    for (const key of keys) {
      const hidden = received.formattingBarHidden[key];
      if (
        hidden != null &&
        hidden !== preferences[key].hidden &&
        confirmed[key] === observed[key]
      ) {
        publish(key, { ...preferences[key], hidden });
      }
    }
  }

  async function reload() {
    const version = ++readVersion;
    const observed = { ...confirmed };
    try {
      const saved = await account.readSavedComposerPreferences();
      if (version !== readVersion || signal.aborted) return false;
      accept(saved, observed);
      return true;
    } catch {
      // A delayed or unavailable local snapshot does not prevent composing.
      return false;
    }
  }

  const unsubscribe = account.subscribeToWorkspacePreferences(() => {
    void reload();
  });
  void reload();

  async function toggle(
    key: FormattingBarContext,
    source: symbol,
    online: boolean,
  ) {
    const { hidden, attempt } = preferences[key];
    if (
      signal.aborted ||
      hidden === null ||
      formattingIsBusy(attempt) ||
      formattingNeedsRead(attempt)
    )
      return;

    const change = { hidden: !hidden, source };
    const show = (kind: AttemptKind) =>
      publish(key, {
        hidden: preferences[key].hidden,
        attempt: { ...change, kind },
      });
    if (!online) {
      show("offline");
      return;
    }
    show("saving");
    const slow = setTimeout(() => show("slow"), 1000);
    const cancelSlow = () => clearTimeout(slow);
    signal.addEventListener("abort", cancelSlow, { once: true });
    const version = readVersion;
    try {
      await account.updateFormattingBarPreference(key, change.hidden, signal);
      cancelSlow();
      // A directory publication may already have observed a newer committed
      // choice in another process. Resolve that race from the shared store.
      const reread = version !== readVersion && (await reload());
      const current = reread ? preferences[key].hidden : change.hidden;
      if (current === null) {
        show("unknown");
        return;
      }
      confirmed[key]++;
      publish(key, {
        hidden: current,
        attempt: null,
        announcement: { source, hidden: current },
      });
    } catch (error) {
      cancelSlow();
      if (signal.aborted) return;
      if (retired(error)) {
        show("unauthorized");
        return;
      }
      if (error instanceof ComposerPreferenceBusyError) {
        show("busy");
        return;
      }
      const result = await mutationFailure(error).catch((reason: unknown) => {
        return retired(reason) ? null : ({ kind: "unconfirmed" } as const);
      });
      if (result === null) show("unauthorized");
      else if (result.kind === "refused")
        show(result.refusal.status === 403 ? "forbidden" : "refused");
      else show(result.kind === "unconfirmed" ? "unknown" : result.kind);
    } finally {
      cancelSlow();
      signal.removeEventListener("abort", cancelSlow);
    }
  }

  async function verify(
    key: FormattingBarContext,
    source: symbol,
    online: boolean,
    restoreFocus: () => void,
  ) {
    const attempt = preferences[key].attempt;
    if (signal.aborted || !attempt || !formattingNeedsRead(attempt)) return;
    const show = (kind: AttemptKind) =>
      publish(key, {
        ...preferences[key],
        attempt: { ...attempt, source, kind },
      });
    show("checking");
    if (online) {
      const version = readVersion;
      try {
        const refreshed = await account.refreshComposerPreferences(signal);
        if (signal.aborted) return;
        if (refreshed.formattingBarHidden[key] != null) {
          // The native read gives the committed SQLite snapshot. A local
          // observation which overlapped it can be confirmed from that store.
          const current = refreshed.formattingBarHidden[key];
          if (version !== readVersion && (await reload())) {
            if (signal.aborted) return;
          } else {
            readVersion++;
            accept(refreshed, { ...confirmed });
          }
          if (signal.aborted) return;
          const hidden = preferences[key].hidden ?? current;
          restoreFocus();
          if (hidden === attempt.hidden)
            publish(key, {
              hidden,
              attempt: null,
              announcement: { source, hidden },
            });
          else show("previous");
          return;
        }
      } catch (error) {
        if (signal.aborted) return;
        const result = await mutationFailure(error).catch(() => null);
        if (
          !signal.aborted &&
          (retired(error) || result?.kind === "unauthorized")
        ) {
          restoreFocus();
          show("unauthorized");
          return;
        }
      }
    }
    show("unreachable");
  }

  return {
    snapshot: (key: FormattingBarContext) => preferences[key],
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    toggle,
    verify,
    close() {
      lifetime.abort("cancelled");
      unsubscribe();
      listeners.clear();
    },
  };
}
