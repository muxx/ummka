import {
  createContext,
  useEffect,
  useLayoutEffect,
  useSyncExternalStore,
} from "react";
import { ResponseError } from "../../vendor/mattermost/index.js";
import type { openAccountRestConnection } from "../mattermost/native-rest.ts";
import type { ServerPolicy } from "../mattermost/workspace-preferences.ts";
import { type EntryLanguage, isEntryLanguage } from "./language.ts";

type Connection = Pick<
  Awaited<ReturnType<typeof openAccountRestConnection>>,
  | "lifetime"
  | "readCachedAccountDisplayLanguage"
  | "refreshAccountDisplayLanguage"
  | "updateAccountDisplayLanguage"
>;
type DisplayLanguage = {
  locale: string | null;
  availableLanguages?: readonly EntryLanguage[];
  canChange: boolean;
  changing: boolean;
  verificationPending: boolean;
  check: () => void;
  change: (locale: EntryLanguage) => Promise<boolean>;
};
type Phase = "saving" | "verify" | null;
const initialLanguage: { locale: string | null; phase: Phase } = {
  locale: null,
  phase: null,
};
const readInitialLanguage = () => initialLanguage;
const noSubscription = () => () => {};

export const AccountDisplayLanguage = createContext<DisplayLanguage | null>(
  null,
);

function accountLanguageStore(connection: Connection) {
  const signal = connection.lifetime;
  const listeners = new Set<() => void>();
  let snapshot = initialLanguage;
  let started = false;
  let initialized = false;
  let online = false;
  let revision = 0;
  let refreshing = false;
  let refreshQueued = false;
  let refreshAfterWrite = false;
  let resumeVerification: (() => void) | undefined;

  function publish(locale: string | null, phase: Phase) {
    if (snapshot.locale === locale && snapshot.phase === phase) return;
    snapshot = { locale, phase };
    for (const listener of listeners) listener();
  }

  async function refresh(reconnected = false) {
    if (!initialized || snapshot.phase || signal.aborted || !online) return;
    if (refreshing) {
      refreshQueued ||= reconnected;
      return;
    }
    refreshing = true;
    const request = ++revision;
    let failed = false;
    try {
      const locale = await connection.refreshAccountDisplayLanguage(signal);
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

  async function start() {
    const request = revision;
    try {
      const locale = await connection.readCachedAccountDisplayLanguage();
      if (locale !== null && request === revision && !signal.aborted)
        publish(locale, null);
    } catch {
      // A signed refresh can still establish the language if the cache cannot open.
    }
    initialized = true;
    await refresh();
  }

  async function verify(locale: EntryLanguage) {
    while (!signal.aborted) {
      if (online) {
        refreshAfterWrite = false;
        try {
          const confirmed =
            await connection.refreshAccountDisplayLanguage(signal);
          // Readback can arrive before Mattermost finishes the original write.
          if (confirmed === locale) return confirmed;
        } catch {
          // Keep the write blocked while its outcome is unknown.
        }
      }
      signal.throwIfAborted();
      if (online && refreshAfterWrite) continue;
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
      if (!signal.aborted) publish(snapshot.locale, "saving");
    }
    return null;
  }

  return {
    get: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setOnline(value: boolean) {
      online = value;
      if (!started) {
        started = true;
        void start();
      } else if (online) {
        if (resumeVerification) resumeVerification();
        else if (snapshot.phase) refreshAfterWrite = true;
        else void refresh(true);
      }
    },
    refreshOnFocus() {
      void refresh();
    },
    check() {
      if (online) resumeVerification?.();
    },
    async change(locale: EntryLanguage) {
      if (!online || signal.aborted || snapshot.phase) return false;
      const supersededRead = refreshing;
      revision++;
      publish(snapshot.locale, "saving");
      try {
        const confirmed = await connection
          .updateAccountDisplayLanguage(locale, signal)
          .catch((error: unknown) => {
            signal.throwIfAborted();
            if (error instanceof ResponseError && error.response.status < 500)
              throw error;
            return verify(locale);
          });
        if (signal.aborted) return false;
        if (confirmed !== null) {
          refreshAfterWrite = false;
          publish(confirmed, "saving");
        }
        return confirmed === locale;
      } catch {
        return false;
      } finally {
        publish(snapshot.locale, null);
        if (refreshAfterWrite || supersededRead) {
          refreshAfterWrite = false;
          void refresh(true);
        }
      }
    },
  };
}

const accountLanguages = new WeakMap<
  AbortSignal,
  ReturnType<typeof accountLanguageStore>
>();
function displayLanguageFor(connection: Connection) {
  let store = accountLanguages.get(connection.lifetime);
  if (!store) {
    store = accountLanguageStore(connection);
    accountLanguages.set(connection.lifetime, store);
  }
  return store;
}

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
  onApply?: (locale: EntryLanguage | undefined) => void,
): DisplayLanguage {
  const store = connection ? displayLanguageFor(connection) : null;
  const { locale, phase } = useSyncExternalStore(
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
  useEffect(() => store?.setOnline(online), [store, online]);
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
    verificationPending: phase === "verify",
    check: () => store?.check(),
    change: async (locale) =>
      Boolean(
        store &&
          canChange &&
          (!availableLanguages || availableLanguages.includes(locale)) &&
          (await store.change(locale)),
      ),
  };
}
