import {
  createContext,
  useEffect,
  useLayoutEffect,
  useSyncExternalStore,
} from "react";
import { ResponseError } from "../../vendor/mattermost/index.js";
import type { openAccountRestConnection } from "../mattermost/native-rest.ts";
import { canonicalServerUrl } from "../mattermost/server-url.ts";
import type { ServerPolicy } from "../mattermost/workspace-preferences.ts";
import { type EntryLanguage, isEntryLanguage } from "./language.ts";

type Connection = Pick<
  Awaited<ReturnType<typeof openAccountRestConnection>>,
  | "lifetime"
  | "readCachedAccountDisplayLanguage"
  | "refreshAccountDisplayLanguage"
  | "updateAccountDisplayLanguage"
>;
type Phase = "saving" | "verify" | "checking" | null;
type Acknowledge = (locale: EntryLanguage) => void;
type SaveResult = { locale: EntryLanguage; confirmed: boolean };
type Snapshot = {
  locale: string | null;
  phase: Phase;
  slow: boolean;
  result: SaveResult | null;
};
type DisplayLanguage = {
  locale: string | null;
  availableLanguages?: readonly EntryLanguage[];
  canChange: boolean;
  changing: boolean;
  slow?: boolean;
  verificationPending: boolean;
  rechecking?: boolean;
  result: SaveResult | null;
  takeResult: () => SaveResult | null;
  check: (acknowledge?: Acknowledge) => void;
  change: (
    locale: EntryLanguage,
    acknowledge?: Acknowledge,
  ) => Promise<boolean>;
};
const initialLanguage: Snapshot = {
  locale: null,
  phase: null,
  result: null,
  slow: false,
};
const readInitialLanguage = () => initialLanguage;
const noSubscription = () => () => {};
const noResult = () => null;

export const AccountDisplayLanguage = createContext<DisplayLanguage | null>(
  null,
);

function accountLanguageStore() {
  const session = new AbortController();
  const { signal } = session;
  const listeners = new Set<() => void>();
  let snapshot = initialLanguage;
  let slowTimer: number | undefined;
  let connection: Connection | null = null;
  let initialized = false;
  let online = false;
  let revision = 0;
  let refreshing = false;
  let refreshQueued = false;
  let refreshAfterWrite = false;
  let acknowledge: Acknowledge | undefined;
  let resumeVerification: (() => void) | undefined;

  function publish(
    locale: string | null,
    phase: Phase,
    result = snapshot.result,
  ) {
    if (
      snapshot.locale === locale &&
      snapshot.phase === phase &&
      snapshot.result === result
    )
      return;
    if (phase !== snapshot.phase) {
      window.clearTimeout(slowTimer);
      if (phase === "saving" || phase === "checking") {
        slowTimer = window.setTimeout(() => {
          snapshot = { ...snapshot, slow: true };
          for (const listener of listeners) listener();
        }, 1000);
      }
    }
    snapshot = {
      locale,
      phase,
      result,
      slow: phase === snapshot.phase && snapshot.slow,
    };
    for (const listener of listeners) listener();
  }

  async function refresh(reconnected = false) {
    const active = connection;
    if (
      !active ||
      active.lifetime.aborted ||
      !initialized ||
      snapshot.phase ||
      signal.aborted ||
      !online
    )
      return;
    if (refreshing) {
      refreshQueued ||= reconnected;
      return;
    }
    refreshing = true;
    const request = ++revision;
    let failed = false;
    try {
      const locale = await active.refreshAccountDisplayLanguage(signal);
      if (locale !== null && request === revision && !signal.aborted)
        publish(locale, null);
    } catch {
      failed = true;
    } finally {
      refreshing = false;
      const retry = refreshQueued && (failed || request !== revision);
      refreshQueued = false;
      if (retry) void refresh();
    }
  }

  async function start(active: Connection) {
    if (snapshot.locale === null) {
      try {
        const locale = await active.readCachedAccountDisplayLanguage();
        if (
          locale !== null &&
          snapshot.locale === null &&
          connection === active &&
          !signal.aborted &&
          !active.lifetime.aborted
        )
          publish(locale, snapshot.phase);
      } catch {
        // A signed refresh can establish the language if the cache cannot open.
      }
    }
    if (connection === active) {
      initialized = true;
      if (resumeVerification) resumeVerification();
      else if (snapshot.phase) refreshAfterWrite = true;
      else await refresh(true);
    }
  }

  async function verify(locale: EntryLanguage) {
    while (!signal.aborted) {
      const active = connection;
      if (online && active && !active.lifetime.aborted) {
        refreshAfterWrite = false;
        try {
          const confirmed = await active.refreshAccountDisplayLanguage(signal);
          // Readback can arrive before Mattermost finishes the original write.
          if (confirmed === locale && !active.lifetime.aborted)
            return confirmed;
        } catch {
          // Keep the write blocked while its outcome is unknown.
        }
      }
      signal.throwIfAborted();
      if (
        online &&
        connection &&
        !connection.lifetime.aborted &&
        refreshAfterWrite
      )
        continue;
      await new Promise<void>((resolve) => {
        const resume = () => {
          resumeVerification = undefined;
          signal.removeEventListener("abort", resume);
          resolve();
        };
        resumeVerification = resume;
        signal.addEventListener("abort", resume, { once: true });
        publish(snapshot.locale, "verify");
      });
      if (!signal.aborted) publish(snapshot.locale, "checking");
    }
    return null;
  }

  return {
    get: () => snapshot,
    takeResult() {
      const result = snapshot.result;
      if (result) publish(snapshot.locale, snapshot.phase, null);
      return result;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    activate(active: Connection, value: boolean) {
      online = value;
      const replacing = connection?.lifetime !== active.lifetime;
      if (replacing) {
        connection = active;
        revision++;
        initialized = false;
        void start(active);
      }
      if (online) {
        if (resumeVerification) resumeVerification();
        else if (snapshot.phase) refreshAfterWrite = true;
        else if (!replacing) void refresh(true);
      }
    },
    close() {
      window.clearTimeout(slowTimer);
      session.abort();
    },
    refreshOnFocus() {
      void refresh();
    },
    check(onConfirmed?: Acknowledge) {
      if (!online || !resumeVerification) return;
      acknowledge = onConfirmed;
      resumeVerification();
    },
    async change(locale: EntryLanguage, onConfirmed?: Acknowledge) {
      const active = connection;
      if (
        !active ||
        active.lifetime.aborted ||
        !online ||
        signal.aborted ||
        snapshot.phase
      )
        return false;
      acknowledge = onConfirmed;
      const supersededRead = refreshing;
      revision++;
      publish(snapshot.locale, "saving", null);
      let confirmed = false;
      try {
        const saved = await active
          .updateAccountDisplayLanguage(locale, signal)
          .catch((error: unknown) => {
            signal.throwIfAborted();
            if (
              error instanceof ResponseError &&
              error.response.status < 500 &&
              error.response.status !== 408
            )
              throw error;
            return verify(locale);
          });
        if (signal.aborted) return false;
        if (saved !== null) {
          refreshAfterWrite = false;
          publish(saved, snapshot.phase);
        }
        confirmed = saved === locale;
        return confirmed;
      } catch {
        return false;
      } finally {
        if (!signal.aborted) {
          if (confirmed) acknowledge?.(locale);
          const failure = confirmed ? null : { locale, confirmed };
          publish(snapshot.locale, null, failure);
        }
        acknowledge = undefined;
        if (refreshAfterWrite || supersededRead) {
          refreshAfterWrite = false;
          void refresh(true);
        }
      }
    },
  };
}

export function createAccountDisplayLanguages() {
  const accounts = new Map<
    string,
    { user: string; store: ReturnType<typeof accountLanguageStore> }
  >();
  return {
    bind(server: string, user: string) {
      const key = canonicalServerUrl(server);
      const current = accounts.get(key);
      if (current?.user === user) return current.store;
      current?.store.close();
      const store = accountLanguageStore();
      accounts.set(key, { user, store });
      return store;
    },
    retire(server: string, user?: string) {
      const key = canonicalServerUrl(server);
      const current = accounts.get(key);
      if (!current || (user !== undefined && current.user !== user)) return;
      current.store.close();
      accounts.delete(key);
    },
    close() {
      for (const { store } of accounts.values()) store.close();
      accounts.clear();
    },
  };
}

export type AccountDisplayLanguages = ReturnType<
  typeof createAccountDisplayLanguages
>;

export function useAccountDisplayLanguage(
  connection: Connection | null,
  {
    online,
    policy,
    policyConfirmed,
  }: {
    online: boolean;
    policy: Pick<
      ServerPolicy,
      "availableDisplayLanguages" | "defaultDisplayLanguage"
    > | null;
    policyConfirmed: boolean;
  },
  onApply: ((locale: EntryLanguage | undefined) => void) | undefined,
  account: ReturnType<typeof accountLanguageStore>,
): DisplayLanguage {
  const store = connection ? account : null;
  const { locale, phase, result, slow } = useSyncExternalStore(
    store?.subscribe ?? noSubscription,
    store?.get ?? readInitialLanguage,
  );
  const availableLanguages = policy?.availableDisplayLanguages;
  const canChange = online && policyConfirmed && policy !== null;
  const preferred =
    locale === "" ? (policy?.defaultDisplayLanguage ?? "en") : locale;
  const effective =
    preferred === null
      ? undefined
      : isEntryLanguage(preferred) &&
          (!availableLanguages || availableLanguages.includes(preferred))
        ? preferred
        : "en";
  useLayoutEffect(() => onApply?.(effective), [effective, onApply]);
  useLayoutEffect(() => () => onApply?.(undefined), [onApply]);
  useEffect(() => {
    if (connection) store?.activate(connection, online);
  }, [store, connection, online]);
  useEffect(() => {
    if (!store) return;
    window.addEventListener("focus", store.refreshOnFocus);
    return () => window.removeEventListener("focus", store.refreshOnFocus);
  }, [store]);

  return {
    locale,
    availableLanguages,
    canChange,
    changing: phase !== null,
    slow,
    verificationPending: phase === "verify",
    rechecking: phase === "checking",
    result,
    takeResult: store?.takeResult ?? noResult,
    check: (acknowledge) => store?.check(acknowledge),
    change: async (locale, acknowledge) =>
      Boolean(
        store &&
          canChange &&
          (!availableLanguages || availableLanguages.includes(locale)) &&
          (await store.change(locale, acknowledge)),
      ),
  };
}
