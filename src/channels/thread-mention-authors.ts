import { createContext, useEffect, useEffectEvent, useState } from "react";
import {
  type ChannelProfile,
  isDeactivated,
} from "../mattermost/channel-profiles.ts";
import type { MentionPerson } from "../mattermost/mention-people.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";

type Authors = {
  id: string;
  channelId: string;
  people: () => ReadonlyMap<string, ChannelProfile>;
};
export const ThreadMentionAuthors = createContext<Authors | null>(null);

type Account = Partial<Pick<WorkspaceConnection, "readThreadMemberIds">>;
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
    members: Map<string, boolean>;
  }>();
  const ready =
    checked && checked.scope === scope && checked.account === account
      ? checked.members
      : undefined;
  const returned = rows ? [...rows.users, ...rows.outOfChannel] : [];
  const known = new Set(returned.map((row) => row.id));
  // An omitted row on the next keystroke must not undo an explicit
  // deactivation or move a non-member into the channel from cached history.
  const excluded =
    rows && authors
      ? [...rows.users.filter(isDeactivated), ...rows.outOfChannel]
          .filter((p) => authors.has(p.id) && ready?.get(p.id) !== false)
          .map((p) => p.id)
          .join(",")
      : "";
  const missing = authors
    ? [...authors.values()]
        .filter(
          (p) => !known.has(p.id) && !ready?.has(p.id) && !isDeactivated(p),
        )
        .map((p) => p.id)
        .sort()
        .join(",")
    : "";
  const channelId = thread?.channelId;
  const issue = useEffectEvent(onIssue);
  useEffect(() => {
    if (!channelId || !scope || !account?.readThreadMemberIds) {
      setChecked(undefined);
      return;
    }
    if (excluded) {
      const members = new Map(ready);
      for (const id of excluded.split(",")) members.set(id, false);
      setChecked({ account, scope, members });
      return;
    }
    if (!missing) return;
    const request = new AbortController();
    const { signal } = request;
    const batch = missing.split(",");
    const publish = (confirmed: Set<string>) => {
      if (signal.aborted) return;
      const members = new Map(ready);
      for (const id of batch) members.set(id, confirmed.has(id));
      setChecked({ account, scope, members });
    };
    void account
      .readThreadMemberIds(channelId, batch, signal)
      .then(publish, (error) => {
        if (signal.aborted) return;
        const problem = workspaceFailure(error, "network");
        if (problem === "session" || problem === "unauthorized") issue(problem);
        publish(new Set());
      });
    return () => request.abort();
  }, [account, excluded, missing, scope, ready, channelId]);
  if (!authors || !rows) return { people: rows };
  const rank = new Map(ids.map((id, i) => [id, i]));
  const extra: MentionPerson[] = [];
  if (ready) {
    for (const p of authors.values()) {
      if (
        !ready.get(p.id) ||
        isDeactivated(p) ||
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
