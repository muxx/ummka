import { useEffect, useMemo, useState } from "react";
import {
  addGroupUsernames,
  directPartnerId,
} from "../mattermost/channel-profiles.ts";
import type { SavedProfiles } from "../mattermost/native-rest.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";

type Account = Partial<Pick<WorkspaceConnection, "readSavedProfiles">>;
export function useKnownConversationProfiles(
  connection: Account,
  channels: TeamSidebar["data"]["channels"] | undefined,
  userId: string,
  sessionIssue: (issue: "session" | "unauthorized") => void,
) {
  const [local, setLocal] = useState<{
    channels: typeof channels;
    account: Account;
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
    if (!profileQuery || !connection.readSavedProfiles) return;
    let active = true;
    void connection.readSavedProfiles(profileQuery).then(
      (profiles) => {
        if (active) setLocal({ account: connection, channels, profiles });
      },
      (error) => {
        if (!active) return;
        const issue = workspaceFailure(error, "storage");
        if (issue === "session" || issue === "unauthorized")
          sessionIssue(issue);
        else setLocal({ account: connection, channels, profiles: null });
      },
    );
    return () => {
      active = false;
    };
  }, [profileQuery, channels, connection, sessionIssue]);
  const resolved =
    local?.channels === channels && local?.account === connection
      ? local
      : null;
  return { profileQuery, resolved };
}
