import {
  createContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import {
  type ChannelProfile,
  isDeactivated,
} from "../mattermost/channel-profiles.ts";
import type { MentionPerson } from "../mattermost/mention-people.ts";
import { isMattermostId } from "../mattermost/model-fields.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";

export function threadAuthors(
  posts: readonly { userId: string }[],
  self: string,
  profile: (id: string) => ChannelProfile | undefined,
) {
  // History can be ready before its profiles. The order belongs to posts.
  const authors = new Map<string, ChannelProfile | undefined>();
  for (let i = posts.length - 1; i >= 0; i--) {
    const id = posts[i].userId;
    if (id !== self && isMattermostId(id) && !authors.has(id))
      authors.set(id, profile(id));
  }
  return authors;
}

type Authors = {
  id: string;
  channelId: string;
  people: () => ReadonlyMap<string, ChannelProfile | undefined>;
};
export const ThreadMentionAuthors = createContext<Authors | null>(null);

type Account = Partial<
  Pick<WorkspaceConnection, "readThreadMemberIds" | "readVisibleProfiles">
>;
type People = { users: MentionPerson[]; outOfChannel: MentionPerson[] };

// Retain the membership check for this open list only. A refined query can
// change either section; server rows always supersede local author profiles.
export function useThreadPeople(
  account: Account | undefined,
  thread: Authors | null,
  scope: object | null,
  rows: People | undefined,
  onIssue: (issue: "session" | "unauthorized") => void,
) {
  const authors = thread && rows ? thread.people() : undefined;
  const ids = authors ? [...authors.keys()] : [];
  const [checked, setChecked] = useState<{
    account: Account;
    scope: object;
    members: Map<string, ChannelProfile | null>;
  }>();
  const ready =
    checked && checked.scope === scope && checked.account === account
      ? checked.members
      : undefined;
  const channelId = thread?.channelId;
  const issue = useEffectEvent(onIssue);
  const checks = useRef<{
    controller: AbortController;
    requested: Set<string>;
  }>(null);
  useEffect(() => {
    setChecked(undefined);
    if (!account?.readThreadMemberIds || !scope || !channelId) return;
    const controller = new AbortController();
    checks.current = { controller, requested: new Set() };
    return () => {
      checks.current = null;
      controller.abort();
    };
  }, [account, scope, channelId]);

  // Refinements may return part of a pending batch. Keep the remaining
  // checks alive until this account, thread or open list changes.
  useEffect(() => {
    const current = checks.current;
    if (
      !current ||
      !channelId ||
      !scope ||
      !account?.readThreadMemberIds ||
      !rows ||
      !authors
    )
      return;
    const {
      controller: { signal },
      requested,
    } = current;
    const returned = [...rows.users, ...rows.outOfChannel];
    const known = new Set(returned.map((row) => row.id));
    const excluded = [...rows.users.filter(isDeactivated), ...rows.outOfChannel]
      .filter((p) => ready?.get(p.id) !== null)
      .map((p) => p.id);
    function record(ids: string[], confirmed?: Map<string, ChannelProfile>) {
      if (signal.aborted || !account || !scope) return;
      setChecked((previous) => {
        const members = new Map(
          previous?.scope === scope && previous.account === account
            ? previous.members
            : undefined,
        );
        for (const id of ids) {
          // A late membership reply cannot undo an explicit exclusion.
          if (members.get(id) !== null)
            members.set(id, confirmed?.get(id) ?? null);
        }
        return { account, scope, members };
      });
    }
    if (excluded.length) record(excluded);
    const batch: string[] = [];
    for (const [id, p] of authors) {
      if (
        known.has(id) ||
        requested.has(id) ||
        ready?.has(id) ||
        (p && isDeactivated(p))
      )
        continue;
      requested.add(id);
      batch.push(id);
    }
    if (!batch.length) return;
    const readProfiles = account.readVisibleProfiles;
    if (!readProfiles) return;
    void account
      .readThreadMemberIds(channelId, batch, signal)
      .then(async (members) => {
        if (signal.aborted || !members.size) return;
        // Membership can survive deactivation. Use current names and activity
        // from the account profile endpoint before enabling a mention.
        const profiles = await readProfiles(
          { ids: [...members], usernames: [] },
          signal,
        );
        record(
          batch,
          new Map(
            profiles
              .filter((p) => members.has(p.id) && p.deleteAt === 0)
              .map((p) => [p.id, p]),
          ),
        );
      })
      .catch((error) => {
        if (signal.aborted) return;
        const problem = workspaceFailure(error, "network");
        if (problem === "session" || problem === "unauthorized") issue(problem);
        if (
          problem === "forbidden" ||
          problem === "session" ||
          problem === "unauthorized"
        ) {
          current.controller.abort();
          checks.current = null;
          setChecked(undefined);
        } else record(batch);
      });
  }, [account, scope, channelId, authors, rows, ready]);
  if (!authors || !rows) return { people: rows };
  const returned = [...rows.users, ...rows.outOfChannel];
  const rank = new Map(ids.map((id, i) => [id, i]));
  const extra: MentionPerson[] = [];
  if (ready) {
    for (const [authorId, author] of authors) {
      const p = ready.get(authorId);
      if (
        !p ||
        (author && isDeactivated(author)) ||
        returned.some((r) => r.id === p.id || r.username === p.username)
      )
        continue;
      const {
        id,
        username,
        firstName,
        lastName,
        nickname,
        remoteUsername,
        lastPictureUpdate,
        customStatus,
      } = p;
      extra.push({
        id,
        username,
        firstName,
        lastName,
        nickname,
        remoteUsername,
        lastPictureUpdate: lastPictureUpdate ?? undefined,
        customStatus,
      });
    }
  }
  return {
    people: { ...rows, users: [...rows.users, ...extra] },
    authors: rank,
  };
}
