import {
  createContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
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
type Owner = {
  connection: Connection;
  signal: AbortSignal;
  revision: number;
  writing: boolean;
};
type DisplayLanguage = {
  locale: string | null;
  availableLanguages?: readonly EntryLanguage[] | null;
  changing: boolean;
  change: (locale: EntryLanguage) => Promise<boolean>;
};

export const AccountDisplayLanguage = createContext<DisplayLanguage | null>(
  null,
);

export function useAccountDisplayLanguage(
  connection: Connection | null,
  online: boolean,
  policy: Pick<
    ServerPolicy,
    "availableDisplayLanguages" | "defaultDisplayLanguage"
  > | null,
  onApply?: (locale: EntryLanguage | undefined) => void,
): DisplayLanguage {
  const availableLanguages =
    policy === null ? null : policy.availableDisplayLanguages;
  const owner = useRef<Owner | null>(null);
  const [observed, setObserved] = useState<{
    connection: Connection;
    locale: string;
  }>();
  const [changing, setChanging] = useState(false);
  const locale = observed?.connection === connection ? observed.locale : null;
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
    if (!connection) return;
    const lifetime = new AbortController();
    const current: Owner = {
      connection,
      signal: AbortSignal.any([lifetime.signal, connection.lifetime]),
      revision: 0,
      writing: false,
    };
    owner.current = current;
    setChanging(false);
    let refreshing = false;
    function publish(locale: string | null, revision: number) {
      if (
        locale !== null &&
        !current.signal.aborted &&
        revision === current.revision
      )
        setObserved({ connection: current.connection, locale });
    }
    async function refresh() {
      if (refreshing || current.writing || current.signal.aborted || !online)
        return;
      refreshing = true;
      const revision = ++current.revision;
      try {
        publish(
          await current.connection.refreshAccountDisplayLanguage(
            current.signal,
          ),
          revision,
        );
      } catch {
        // A failed refresh leaves the last confirmed language available offline.
      } finally {
        refreshing = false;
      }
    }
    async function start() {
      const revision = current.revision;
      try {
        publish(
          await current.connection.readCachedAccountDisplayLanguage(),
          revision,
        );
      } catch {}
      if (current.signal.aborted) return;
      window.addEventListener("focus", refresh);
      await refresh();
    }
    void start();
    return () => {
      lifetime.abort();
      window.removeEventListener("focus", refresh);
      if (owner.current === current) owner.current = null;
    };
  }, [connection, online]);

  async function change(locale: EntryLanguage) {
    const current = owner.current;
    if (
      !current ||
      current.connection !== connection ||
      !online ||
      current.writing ||
      availableLanguages === null ||
      (availableLanguages && !availableLanguages.includes(locale))
    )
      return false;
    current.writing = true;
    current.revision++;
    setChanging(true);
    try {
      const confirmed = await current.connection
        .updateAccountDisplayLanguage(locale, current.signal)
        .catch((error: unknown) => {
          current.signal.throwIfAborted();
          if (error instanceof ResponseError && error.response.status < 500)
            throw error;
          return current.connection.refreshAccountDisplayLanguage(
            current.signal,
          );
        });
      if (current.signal.aborted || owner.current !== current) return false;
      if (confirmed !== null)
        setObserved({ connection: current.connection, locale: confirmed });
      return confirmed === locale;
    } catch {
      return false;
    } finally {
      current.writing = false;
      if (owner.current === current) setChanging(false);
    }
  }

  return { locale, availableLanguages, changing, change };
}
