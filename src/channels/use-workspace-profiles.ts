import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { ChannelProfile } from "../mattermost/channel-profiles.ts";
import type { SavedProfiles } from "../mattermost/native-rest.ts";
import {
  ForbiddenProfileBatch,
  type VisibleProfileQuery,
} from "../mattermost/visible-profiles.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { authorsFor } from "./warm-author-profiles.ts";
import { workspaceFailure } from "./workspace-data.ts";

type ProfileConnection = Pick<
  WorkspaceConnection,
  "lifetime" | "readSavedProfiles" | "refreshSavedProfiles"
>;
export function useWorkspaceProfiles(
  connection: ProfileConnection,
  query: VisibleProfileQuery,
  online: boolean,
  sessionIssue: (issue: "session" | "unauthorized") => void,
  savedAuthorsPrepared = false,
) {
  const key = JSON.stringify([query.ids, query.usernames]);
  const keys = useMemo<VisibleProfileQuery>(() => {
    const [ids, usernames]: [string[], string[]] = JSON.parse(key);
    return { ids, usernames };
  }, [key]);
  const authors = authorsFor(connection);
  const [owner] = useState(() => ({}));
  useLayoutEffect(() => () => authors.pin(owner, []), [authors, owner]);
  const [result, setResult] = useState<{
    connection: ProfileConnection;
    aliases: ChannelProfile[];
  } | null>(null);
  const aliases = useMemo(() => {
    if (result?.connection !== connection) return [];
    const names = new Set(keys.usernames);
    return result.aliases.filter(({ username }) => names.has(username));
  }, [connection, keys, result]);
  const visibleIds = useMemo(
    () => [...keys.ids, ...aliases.map(({ id }) => id)],
    [keys, aliases],
  );
  useLayoutEffect(
    () => authors.pin(owner, visibleIds),
    [authors, owner, visibleIds],
  );
  const select = useMemo(
    () => authors.select(visibleIds),
    [authors, visibleIds],
  );
  const selected = useSyncExternalStore(authors.subscribe, select);
  const [refusal, setRefusal] = useState<{
    connection: ProfileConnection;
    keys: VisibleProfileQuery;
    online: boolean;
    ids: ReadonlySet<string>;
  } | null>(null);
  const refused =
    refusal?.connection === connection &&
    refusal.keys === keys &&
    refusal.online === online
      ? refusal.ids
      : undefined;
  const checked = useRef<{
    connection: ProfileConnection;
    online: boolean;
    ids: Set<string>;
    names: Set<string>;
  } | null>(null);
  useEffect(() => {
    if (
      !checked.current ||
      checked.current.connection !== connection ||
      checked.current.online !== online
    )
      checked.current = {
        connection,
        online,
        ids: new Set<string>(),
        names: new Set<string>(),
      };
    const seen = checked.current;
    const controller = new AbortController();
    const { signal } = controller;
    const { ids, usernames } = keys;
    const present = new Set(ids);
    for (const id of seen.ids) if (!present.has(id)) seen.ids.delete(id);
    const names = new Set(usernames);
    for (const name of seen.names)
      if (!names.has(name)) seen.names.delete(name);
    const read = authors.begin(ids);
    let stage: "storage" | "network" = "storage";

    function publishNames(rows: SavedProfiles) {
      // Only SQLite's current, unambiguous lookup can resolve a username.
      const aliases = usernames.flatMap((name) => {
        const profile = rows.profiles[rows.usernames[name]];
        return profile?.username === name ? [profile] : [];
      });
      setResult({ connection, aliases });
    }

    async function load() {
      const savedIds = savedAuthorsPrepared ? [] : ids;
      if (!savedAuthorsPrepared || usernames.length) {
        const saved = await connection.readSavedProfiles({
          ids: savedIds,
          usernames,
        });
        if (signal.aborted) return;
        read.publish(savedIds, (id) => saved.profiles[id], "saved");
        publishNames(saved);
      }
      if (!online) return;

      const missing = {
        ids: ids.filter(
          (id) => !seen.ids.has(id) && !authors.verified(id, seen),
        ),
        usernames: usernames.filter((name) => !seen.names.has(name)),
      };
      if (!missing.ids.length && !missing.usernames.length) return;
      stage = "network";
      const refreshed = await connection.refreshSavedProfiles(missing, signal);
      if (signal.aborted) return;
      const returned = new Map(
        refreshed.map((profile) => [profile.id, profile]),
      );
      read.publish(
        missing.ids.filter((id) => returned.has(id)),
        (id) => returned.get(id),
        "server",
        seen,
      );
      for (const id of missing.ids) seen.ids.add(id);
      setRefusal(null);
      stage = "storage";
      const rows = await connection.readSavedProfiles(keys);
      if (signal.aborted) return;
      // The SQLite echo may contain older fields. It can still supply a
      // newer version written by another process and resolve current aliases.
      read.publish(
        ids.filter(
          (id) => !returned.has(id) || rows.profiles[id] !== undefined,
        ),
        (id) => rows.profiles[id],
        "saved",
      );
      for (const name of missing.usernames) seen.names.add(name);
      publishNames(rows);
    }
    void load()
      .catch((error) => {
        if (signal.aborted) return;
        const issue = workspaceFailure(error, stage);
        if (issue === "forbidden") {
          // A separate username batch can fail after a completed ID response.
          const refused =
            stage === "storage"
              ? ids
              : error instanceof ForbiddenProfileBatch
                ? error.ids
                : [];
          if (stage === "network") {
            if (refused.length)
              setRefusal({ connection, keys, online, ids: new Set(refused) });
            return;
          }
          read.publish(refused, () => undefined, "server");
        } else if (issue === "unauthorized" || issue === "session") {
          authors.close();
          sessionIssue(issue);
        } else return;
        setResult(null);
      })
      .finally(read.stop);
    return () => {
      controller.abort();
      read.stop();
    };
  }, [connection, authors, keys, online, sessionIssue, savedAuthorsPrepared]);

  return useMemo(() => {
    const profiles: SavedProfiles["profiles"] = {};
    const usernames: SavedProfiles["usernames"] = {};
    for (const id of keys.ids) {
      if (refused?.has(id)) continue;
      const profile = selected.get(id);
      if (profile) profiles[id] = profile;
    }
    for (const alias of aliases) {
      if (refused?.has(alias.id)) continue;
      const selectedProfile = selected.get(alias.id);
      const profile = selectedProfile === undefined ? alias : selectedProfile;
      if (profile?.username !== alias.username) continue;
      profiles[profile.id] = profile;
      usernames[profile.username] = profile.id;
    }
    return { profiles, usernames };
  }, [keys, aliases, selected, refused]);
}
