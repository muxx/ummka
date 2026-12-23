import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  accountProfilesFor,
  createWarmAuthorProfiles,
} from "../mattermost/account-profile-observations.ts";
import {
  addGroupUsernames,
  type ChannelProfile,
  directPartnerId,
  indexChannelProfiles,
  newestProfile,
  type ProfileActivity,
  withProfileActivity,
} from "../mattermost/channel-profiles.ts";
import { conversationHistory } from "../mattermost/known-conversation-search.ts";
import type { SavedProfiles } from "../mattermost/native-rest.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";

export function useProfileActivity(connection: { lifetime?: AbortSignal }) {
  const store = useMemo(
    () =>
      connection.lifetime
        ? accountProfilesFor(connection.lifetime)
        : createWarmAuthorProfiles(),
    [connection.lifetime],
  );
  const activity = useSyncExternalStore(store.subscribe, store.activity);
  return { activity, observeActivity: store.observeActivity };
}

export function conversationProfiles(
  saved: SavedProfiles | null | undefined,
  visible: SavedProfiles | undefined,
  activity: ReadonlyMap<string, ProfileActivity>,
  directory?: readonly ChannelProfile[],
) {
  const latest = new Map<string, ChannelProfile>();
  function include(person: ChannelProfile) {
    latest.set(person.id, newestProfile(latest.get(person.id), person));
  }
  for (const person of Object.values(saved?.profiles ?? {})) include(person);
  for (const person of Object.values(visible?.profiles ?? {})) include(person);
  if (directory) for (const person of directory) include(person);
  return indexChannelProfiles(
    Array.from(latest.values(), (person) =>
      withProfileActivity(person, activity),
    ),
    saved?.usernames ?? visible?.usernames,
  );
}

export type ConversationProfileAccount = Partial<
  Pick<
    WorkspaceConnection,
    "lifetime" | "readSavedProfiles" | "refreshSavedProfiles"
  >
>;
export function useKnownConversationProfiles(
  connection: ConversationProfileAccount,
  channels: TeamSidebar["data"]["channels"] | undefined,
  userId: string,
  sessionIssue: (issue: "session" | "unauthorized") => void,
  history?: "recent" | "search" | "switch",
) {
  const [local, setLocal] = useState<{
    channels: typeof channels;
    account: ConversationProfileAccount;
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
      const observation =
        history && connection.lifetime
          ? accountProfilesFor(connection.lifetime).begin(profileQuery.ids)
          : undefined;
      if (observation)
        signal.addEventListener("abort", observation.stop, { once: true });
      let profiles: SavedProfiles | null = null;
      try {
        profiles = await connection.readSavedProfiles(profileQuery);
        if (signal.aborted) return;
        observation?.publish(
          Object.keys(profiles.profiles),
          (id) => profiles?.profiles[id],
          "saved",
        );
        setLocal({ account: connection, userId, channels, profiles });
        if (!history || !connection.refreshSavedProfiles) return;
        // A hidden, read DM may never have shown up in the visible sidebar.
        // Resolve its title independently of eligibility to start a new DM.
        const ids = new Set<string>();
        const rooms =
          history === "switch"
            ? channels
            : conversationHistory(channels, history === "search");
        for (const room of rooms) {
          const peer = room.kind === "D" && directPartnerId(room.name, userId);
          if (peer && !profiles.profiles[peer]) ids.add(peer);
        }
        if (!ids.size) return;
        const people = await connection.refreshSavedProfiles(
          { ids: [...ids], usernames: [] },
          signal,
        );
        if (signal.aborted) return;
        const merged = { ...profiles.profiles };
        for (const person of people)
          if (ids.has(person.id)) merged[person.id] = person;
        // The picker unmounts on navigation. Posting access must already
        // see the peer while the destination refresh is still pending.
        observation?.publish(
          people.map((p) => p.id),
          (id) => merged[id],
          "server",
        );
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
      } finally {
        if (observation) signal.removeEventListener("abort", observation.stop);
        observation?.stop();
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
