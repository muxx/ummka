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
  refresh: () => Promise<void>;
  refreshAfterWrite?: boolean;
  resumeVerification?: () => void;
};
type DisplayLanguage = {
  locale: string | null;
  availableLanguages?: readonly EntryLanguage[];
  canChange: boolean;
  changing: boolean;
  change: (locale: EntryLanguage) => Promise<boolean>;
};

export const AccountDisplayLanguage = createContext<DisplayLanguage | null>(
  null,
);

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
  const availableLanguages = policy?.availableDisplayLanguages;
  const canChange = online && policyConfirmed && policy !== null;
  const network = useRef(online);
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
  useLayoutEffect(() => {
    network.current = online;
  }, [online]);

  useEffect(() => {
    if (!connection) return;
    const lifetime = new AbortController();
    const current: Owner = {
      connection,
      signal: AbortSignal.any([lifetime.signal, connection.lifetime]),
      revision: 0,
      writing: false,
      refresh,
    };
    owner.current = current;
    setChanging(false);
    let initialized = false;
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
      if (
        !initialized ||
        refreshing ||
        current.writing ||
        current.signal.aborted ||
        !network.current
      )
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
      initialized = true;
      window.addEventListener("focus", refresh);
      await refresh();
    }
    void start();
    return () => {
      lifetime.abort();
      window.removeEventListener("focus", refresh);
      if (owner.current === current) owner.current = null;
    };
  }, [connection]);

  useEffect(() => {
    const current = owner.current;
    if (!online || !current) return;
    if (current.resumeVerification) current.resumeVerification();
    else if (current.writing) current.refreshAfterWrite = true;
    else void current.refresh();
  }, [online]);

  async function change(locale: EntryLanguage) {
    const current = owner.current;
    if (
      !current ||
      current.connection !== connection ||
      !canChange ||
      current.writing ||
      (availableLanguages && !availableLanguages.includes(locale))
    )
      return false;
    current.writing = true;
    current.revision++;
    setChanging(true);
    try {
      const confirmed = await current.connection
        .updateAccountDisplayLanguage(locale, current.signal)
        .catch(async (error: unknown) => {
          current.signal.throwIfAborted();
          if (error instanceof ResponseError && error.response.status < 500)
            throw error;
          if (!network.current) {
            await new Promise<void>((resolve) => {
              const resume = () => {
                current.resumeVerification = undefined;
                current.signal.removeEventListener("abort", resume);
                resolve();
              };
              current.resumeVerification = resume;
              current.signal.addEventListener("abort", resume, { once: true });
            });
            current.signal.throwIfAborted();
          }
          current.refreshAfterWrite = false;
          return current.connection.refreshAccountDisplayLanguage(
            current.signal,
          );
        });
      if (current.signal.aborted || owner.current !== current) return false;
      if (confirmed !== null) {
        current.refreshAfterWrite = false;
        setObserved({ connection: current.connection, locale: confirmed });
      }
      return confirmed === locale;
    } catch {
      return false;
    } finally {
      current.writing = false;
      if (owner.current === current) {
        setChanging(false);
        if (current.refreshAfterWrite) {
          current.refreshAfterWrite = false;
          void current.refresh();
        }
      }
    }
  }

  return { locale, availableLanguages, canChange, changing, change };
}
