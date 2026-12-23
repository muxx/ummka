import { useEffect, useMemo, useState } from "react";
import {
  addGroupUsernames,
  directPartnerId,
} from "../mattermost/channel-profiles.ts";
import { conversationHistory } from "../mattermost/known-conversation-search.ts";
import type { SavedProfiles } from "../mattermost/native-rest.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";

type Account = Partial<
  Pick<WorkspaceConnection, "readSavedProfiles" | "readVisibleProfiles">
>;
export function useKnownConversationProfiles(
  connection: Account,
  channels: TeamSidebar["data"]["channels"] | undefined,
  userId: string,
  sessionIssue: (issue: "session" | "unauthorized") => void,
  history?: "recent" | "search",
) {
  const [local, setLocal] = useState<{
    channels: typeof channels;
    account: Account;
    userId: string;
    profiles: SavedProfiles | null;
  } | null>(null);

  const profileQuery = useMemo(() => {
    if (!channels) return null;
    const ids = new Set<string>();
    const usernames = new Set<string>();
    for (const row of channels) {
      if (row.kind === "D") {
        const peer = directPartnerId(row.name, userId);
        if (peer) ids.add(peer);
      } else if (row.kind === "G" && row.displayName !== row.name) {
        addGroupUsernames(usernames, row.displayName);
      }
    }
    return ids.size || usernames.size
      ? { ids: [...ids], usernames: [...usernames] }
      : null;
  }, [channels, userId]);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function read() {
      if (!profileQuery || !channels || !connection.readSavedProfiles) return;
      let profiles: SavedProfiles | null = null;
      try {
        profiles = await connection.readSavedProfiles(profileQuery);
        if (signal.aborted) return;
        setLocal({ account: connection, userId, channels, profiles });
        if (!history || !connection.readVisibleProfiles) return;
        // A hidden, read DM may never have shown up in the visible sidebar.
        // Resolve its title independently of eligibility to start a new DM.
        const ids = new Set<string>();
        for (const room of conversationHistory(
          channels,
          history === "search",
        )) {
          const peer = room.kind === "D" && directPartnerId(room.name, userId);
          if (peer && !profiles.profiles[peer]) ids.add(peer);
        }
        if (!ids.size) return;
        const people = await connection.readVisibleProfiles(
          { ids: [...ids], usernames: [] },
          signal,
        );
        if (signal.aborted) return;
        const merged = { ...profiles.profiles };
        for (const person of people)
          if (ids.has(person.id)) merged[person.id] = person;
        setLocal({
          account: connection,
          userId,
          channels,
          profiles: { ...profiles, profiles: merged },
        });
      } catch (error) {
        if (signal.aborted) return;
        const issue = workspaceFailure(error, "storage");
        if (issue === "session" || issue === "unauthorized")
          sessionIssue(issue);
        else if (!profiles)
          setLocal({ account: connection, userId, channels, profiles: null });
      }
    }
    void read();
    return () => controller.abort();
  }, [profileQuery, channels, connection, sessionIssue, history, userId]);
  const resolved =
    local?.userId === userId &&
    local.channels === channels &&
    local?.account === connection
      ? local
      : null;
  return { profileQuery, resolved };
}
