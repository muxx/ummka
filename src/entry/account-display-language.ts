import {
  createContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { openAccountRestConnection } from "../mattermost/native-rest.ts";
import { type EntryLanguage, isEntryLanguage } from "./language.ts";

type Connection = Awaited<ReturnType<typeof openAccountRestConnection>>;
type Owner = {
  connection: Connection;
  signal: AbortSignal;
  revision: number;
  writing: boolean;
};
type DisplayLanguage = {
  locale: string | null;
  changing: boolean;
  change: (locale: EntryLanguage) => Promise<boolean>;
};

export const AccountDisplayLanguage = createContext<DisplayLanguage | null>(
  null,
);

export function useAccountDisplayLanguage(
  connection: Connection | null,
  online: boolean,
  onApply?: (locale: EntryLanguage | undefined) => void,
): DisplayLanguage {
  const owner = useRef<Owner | null>(null);
  const [observed, setObserved] = useState<{
    connection: Connection;
    locale: string;
  }>();
  const [changing, setChanging] = useState(false);
  const locale = observed?.connection === connection ? observed.locale : null;
  const effective =
    locale === null ? undefined : isEntryLanguage(locale) ? locale : "en";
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
    function publish(locale: string | null, revision: number) {
      if (locale && !current.signal.aborted && revision === current.revision)
        setObserved({ connection: current.connection, locale });
    }
    async function refresh() {
      if (current.writing || current.signal.aborted || !online) return;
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
      await refresh();
    }
    void start();
    window.addEventListener("focus", refresh);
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
      current.writing
    )
      return false;
    current.writing = true;
    current.revision++;
    setChanging(true);
    try {
      const confirmed = await current.connection.updateAccountDisplayLanguage(
        locale,
        current.signal,
      );
      if (current.signal.aborted || owner.current !== current) return false;
      setObserved({ connection: current.connection, locale: confirmed });
      return confirmed === locale;
    } catch {
      return false;
    } finally {
      current.writing = false;
      if (owner.current === current) setChanging(false);
    }
  }

  return { locale, changing, change };
}
