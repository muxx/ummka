import type { accountMentionGroups } from "../mattermost/mention-group-reads.ts";
import { isMattermostId } from "../mattermost/model-fields.ts";
import {
  type DirectoryRequest,
  readDirectory,
} from "../mattermost/navigation-data.ts";
import {
  groupMentionScope,
  matchGroupMentions,
  referenceableGroups,
} from "./group-mention-scope.ts";

type GroupContext = { id: string; groupConstrained?: boolean };
type GroupPolicy = Parameters<typeof groupMentionScope>[0];
type Policy = GroupPolicy & { confirmNotifications: boolean };
type MentionGroups = ReturnType<typeof accountMentionGroups>;
type ReferencedGroups =
  | { kind: "ready"; groups: ReturnType<typeof matchGroupMentions> }
  | { kind: "refresh-channel" | "refresh-team" };
type Audience =
  | {
      kind: "ready";
      groups: { handle: string; members: number; timezones: number }[];
    }
  | { kind: "refresh-channel" | "refresh-team" };

type GroupRows =
  | { kind: "ready"; rows: Parameters<typeof matchGroupMentions>[2] | null }
  | { kind: "refresh-channel" | "refresh-team" };

/**
 * Reads the directory rows a viewer may reference in this channel. Custom groups
 * come from the directory search. Synced groups follow the channel or team constraint.
 */
async function readGroupRows(
  account: MentionGroups,
  channel: GroupContext,
  team: GroupContext | null,
  queries: readonly string[],
  policy: GroupPolicy,
  request: DirectoryRequest,
): Promise<GroupRows> {
  const scope = groupMentionScope(policy, channel, team);
  if (scope === "none") return { kind: "ready", rows: null };
  if (
    !isMattermostId(channel.id) ||
    (team !== null && !isMattermostId(team.id))
  )
    throw new TypeError("Invalid group mention context.");
  if (scope === "refresh-channel" || scope === "refresh-team")
    return { kind: scope };

  async function search() {
    if (scope !== "directory" && !policy.customGroups) return [];
    const rows = [];
    for (let i = 0; i < queries.length; i += 4) {
      const pages = await Promise.all(
        queries
          .slice(i, i + 4)
          .map((q) =>
            request(({ signal }) => account.searchMentionGroups(q, signal)),
          ),
      );
      for (const page of pages) for (const row of page) rows.push(row);
    }
    return rows;
  }

  if (scope !== "directory" && !team)
    throw new TypeError("A synced channel requires its owning team.");
  const [directory, associated] = await Promise.all([
    search(),
    scope !== "directory" && team
      ? request(({ signal }) =>
          account.readAssociatedMentionGroups(
            team.id,
            scope === "channel" ? channel.id : null,
            signal,
          ),
        )
      : [],
  ]);
  return {
    kind: "ready",
    rows:
      scope === "directory"
        ? { scope, directory }
        : { scope, directory, associated },
  };
}

export function readVisibleMentionGroups(
  account: MentionGroups,
  channel: GroupContext,
  team: GroupContext | null,
  candidates: readonly string[],
  policy: GroupPolicy,
  signal?: AbortSignal,
  surface: "published" | "composer" = "published",
): Promise<ReferencedGroups> {
  return readDirectory(signal, async (request) => {
    if (!candidates.length) return { kind: "ready", groups: [] };
    const terms = new Set<string>();
    for (const candidate of candidates) {
      let end = candidate.length;
      while (end > 1 && ".-_:".includes(candidate.charAt(end - 1))) end--;
      if (end > 0 && end <= 64)
        terms.add(candidate.slice(0, end).toLowerCase());
    }
    const queries =
      surface === "published" && terms.size > 1 ? [""] : [...terms];
    const read = await readGroupRows(
      account,
      channel,
      team,
      queries,
      policy,
      request,
    );
    if (read.kind !== "ready") return read;
    const groups = read.rows
      ? matchGroupMentions(candidates, policy, read.rows)
      : [];
    return { kind: "ready", groups };
  });
}

export type SuggestedMentionGroup = {
  id: string;
  name: string;
  displayName: string;
};

/**
 * Groups offered after @ use the same license, permission and channel or team
 * constraint as group mentions in sent posts. An unknown constraint offers none.
 */
export function readSuggestedMentionGroups(
  account: MentionGroups,
  channel: GroupContext,
  team: GroupContext | null,
  term: string,
  policy: GroupPolicy,
  signal?: AbortSignal,
): Promise<SuggestedMentionGroup[]> {
  return readDirectory(signal, async (request) => {
    const read = await readGroupRows(
      account,
      channel,
      team,
      [term.toLowerCase()],
      policy,
      request,
    );
    if (read.kind !== "ready" || !read.rows) return [];
    return [...referenceableGroups(policy, read.rows).values()].map((group) => {
      if (!isMattermostId(group.id))
        throw new TypeError("Invalid Mattermost group ID.");
      return {
        id: group.id,
        name: group.name,
        displayName:
          typeof group.displayName === "string" ? group.displayName : "",
      };
    });
  });
}

export async function readGroupMentionAudience(
  account: MentionGroups,
  channel: GroupContext,
  team: GroupContext | null,
  candidates: readonly string[],
  policy: Policy,
  signal?: AbortSignal,
): Promise<Audience> {
  if (!policy.confirmNotifications) {
    signal?.throwIfAborted();
    return { kind: "ready", groups: [] };
  }
  const matched = await readVisibleMentionGroups(
    account,
    channel,
    team,
    candidates,
    policy,
    signal,
    "composer",
  );
  if (matched.kind !== "ready") return matched;
  if (!matched.groups.length) return { kind: "ready", groups: [] };
  return readDirectory(signal, async (request) => {
    const counts = await request(({ signal }) =>
      account.readMentionGroupCounts(channel.id, signal),
    );
    return {
      kind: "ready",
      groups: matched.groups.map(({ id, handle }) => ({
        handle,
        ...(counts.get(id) ?? { members: 0, timezones: 0 }),
      })),
    };
  });
}
