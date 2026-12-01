import {
  ChannelsApi,
  type Configuration,
  type GetGroupsRequest,
  type Group,
  GroupsApi,
} from "../../vendor/mattermost/index.js";
import { isMattermostId, isMattermostTime } from "./model-fields.ts";

const pageSize = 60;

function validateGroups(rows: Group[]): (Group & { id: string })[] {
  if (
    !Array.isArray(rows) ||
    !rows.every(
      (group): group is Group & { id: string } =>
        group != null &&
        isMattermostId(group.id) &&
        typeof group.allowReference === "boolean" &&
        (group.name == null || typeof group.name === "string") &&
        typeof group.source === "string" &&
        isMattermostTime(group.deleteAt, 0),
    )
  )
    throw new TypeError("Invalid Mattermost group directory.");
  return rows;
}

async function readGroups(
  groups: GroupsApi,
  query: GetGroupsRequest,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const response = await groups
    .getGroups({ ...query, filterAllowReference: true }, { signal })
    .catch((error: unknown) => {
      signal?.throwIfAborted();
      throw error;
    });
  signal?.throwIfAborted();
  return validateGroups(response);
}

async function readGroupPages(
  groups: GroupsApi,
  q: string,
  signal?: AbortSignal,
) {
  const results = new Map<string, Group>();
  for (let page = 0; ; page++) {
    const rows = await readGroups(
      groups,
      { q, page, perPage: pageSize },
      signal,
    );
    const previous = results.size;
    for (const row of rows) results.set(row.id, row);
    if (rows.length < pageSize) return [...results.values()];
    if (results.size === previous)
      throw new TypeError("Mattermost group search page did not advance.");
  }
}

export async function readOwnMentionGroups(
  config: Configuration,
  userId: string,
  signal?: AbortSignal,
): Promise<string[]> {
  if (!isMattermostId(userId))
    throw new TypeError("Invalid Mattermost account ID.");
  // Mattermost orders only by display name, so offset pages can miss tied groups.
  const rows = await readGroups(
    new GroupsApi(config),
    { filterHasMember: userId, page: 0, perPage: 0 },
    signal,
  );
  const byId = new Map(rows.map((row) => [row.id, row]));
  return [...byId.values()].flatMap(({ name, deleteAt, allowReference }) =>
    deleteAt === 0 && allowReference && name?.trim() ? [name] : [],
  );
}

export function accountMentionGroups(
  config: Configuration,
  whileOpen: <T>(read: () => Promise<T>) => Promise<T>,
) {
  const groups = new GroupsApi(config);
  const channels = new ChannelsApi(config);
  return {
    searchMentionGroups(q: string, signal?: AbortSignal) {
      return whileOpen(async () => {
        if (!q) return readGroups(groups, { page: 0, perPage: 0 }, signal);
        return readGroupPages(groups, q, signal);
      });
    },
    readAssociatedMentionGroups(
      teamId: string,
      channelId: string | null,
      signal?: AbortSignal,
    ) {
      return whileOpen(async () => {
        signal?.throwIfAborted();
        if (
          !isMattermostId(teamId) ||
          (channelId !== null && !isMattermostId(channelId))
        )
          throw new TypeError("Invalid Mattermost group association context.");
        const params = { teamId, filterAllowReference: true, paginate: false };
        if (channelId === null) {
          const result = await groups.getGroupsByTeam(params, { signal });
          return validateGroups(result.groups);
        }
        const result = await groups.getGroupsAssociatedToChannelsByTeam(
          params,
          { signal },
        );
        if (
          !result.groups ||
          typeof result.groups !== "object" ||
          Array.isArray(result.groups)
        )
          throw new TypeError("Invalid Mattermost channel group map.");
        return Object.hasOwn(result.groups, channelId)
          ? validateGroups(result.groups[channelId])
          : [];
      });
    },
    readMentionGroupCounts(channelId: string, signal?: AbortSignal) {
      return whileOpen(async () => {
        signal?.throwIfAborted();
        if (!isMattermostId(channelId))
          throw new TypeError("Invalid Mattermost channel ID.");
        const rows = await channels.getChannelMemberCountsByGroup(
          { channelId, includeTimezones: true },
          { signal },
        );
        const counts = new Map<
          string,
          { members: number; timezones: number }
        >();
        for (const row of rows) {
          const id = row.groupId;
          const members = row.channelMemberCount;
          const timezones = row.channelMemberTimezonesCount;
          if (
            !isMattermostId(id) ||
            counts.has(id) ||
            !Number.isSafeInteger(members) ||
            members < 0 ||
            !Number.isSafeInteger(timezones) ||
            timezones < 0 ||
            timezones > members
          )
            throw new TypeError("Invalid Mattermost group member counts.");
          counts.set(id, { members, timezones });
        }
        return counts;
      });
    },
  };
}
