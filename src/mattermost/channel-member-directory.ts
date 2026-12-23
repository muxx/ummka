import {
  ChannelsApi,
  type Configuration,
  ResponseError,
  type User,
  UsersApi,
} from "../../vendor/mattermost/index.js";
import { releaseErrorBody } from "./account-directory-error.ts";
import { channelProfile, isDeactivated } from "./channel-profiles.ts";
import { isMattermostId } from "./model-fields.ts";

const pageSize = 100;
export type ChannelMemberQuery =
  | { kind: "page"; page: number; cursor?: string }
  | { kind: "search"; term: string };

async function readChannelProfiles(
  config: Configuration,
  channelId: string,
  query: ChannelMemberQuery,
  signal: AbortSignal | undefined,
  candidate?: { teamId: string; groupConstrained?: boolean },
) {
  signal?.throwIfAborted();
  if (!isMattermostId(channelId))
    throw TypeError("Invalid Mattermost channel ID.");
  const users = new UsersApi(config);
  let rows: User[];
  if (query.kind === "page") {
    if (
      !Number.isSafeInteger(query.page) ||
      query.page < 0 ||
      query.page >= Number.MAX_SAFE_INTEGER ||
      (query.cursor !== undefined && !isMattermostId(query.cursor))
    )
      throw RangeError("Invalid channel member page.");
    rows = await users.getUsers(
      {
        ...(candidate
          ? {
              inTeam: candidate.teamId,
              notInChannel: channelId,
              groupConstrained: candidate.groupConstrained,
              cursorId: query.cursor,
              active: true,
            }
          : { inChannel: channelId, sort: "admin" }),
        page: query.page,
        perPage: pageSize,
      },
      { signal },
    );
  } else {
    const term = query.term.trim();
    if (!term) throw TypeError("Missing channel member search term.");
    rows = await users.searchUsers(
      {
        searchUsersRequest: {
          ...(candidate
            ? {
                teamId: candidate.teamId,
                notInChannelId: channelId,
                groupConstrained: candidate.groupConstrained,
                allowInactive: false,
              }
            : { inChannelId: channelId }),
          term,
        },
      },
      { signal },
    );
  }
  signal?.throwIfAborted();
  if (!Array.isArray(rows) || (query.kind === "page" && rows.length > pageSize))
    throw TypeError("Invalid Mattermost channel profile list.");
  const profiles = rows.map(channelProfile);
  const ids = new Set(profiles.map((profile) => profile.id));
  if (ids.size !== profiles.length)
    throw TypeError("Duplicate channel member profile.");
  const nextPage =
    query.kind === "page" && profiles.length === pageSize
      ? query.page + 1
      : null;
  return {
    profiles: profiles.filter((profile) =>
      candidate ? profile.deleteAt === 0 : !isDeactivated(profile),
    ),
    ids,
    remoteIds: new Set(
      rows.filter((user) => user.remoteId).map((user) => user.id),
    ),
    nextPage,
    nextCursor:
      nextPage !== null ? profiles[profiles.length - 1].id : undefined,
  };
}

export async function readChannelMemberCandidates(
  config: Configuration,
  teamId: string,
  channelId: string,
  query: ChannelMemberQuery,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (!isMattermostId(teamId) || !isMattermostId(channelId))
    throw TypeError("Invalid Mattermost candidate scope.");
  const requested = { ...query };
  try {
    const reply = await new ChannelsApi(config).getChannelRaw(
      { channelId },
      { signal },
    );
    if (reply.raw.status !== 200) {
      await reply.raw.body?.cancel();
      throw TypeError("Mattermost did not confirm the candidate channel.");
    }
    const channel = await reply.value();
    signal?.throwIfAborted();
    if (
      channel?.id !== channelId ||
      channel.teamId !== teamId ||
      channel.deleteAt !== 0 ||
      (channel.type !== "O" && channel.type !== "P")
    )
      throw TypeError("Mattermost candidate scope does not match the channel.");
    const { profiles, nextPage, nextCursor } = await readChannelProfiles(
      config,
      channelId,
      requested,
      signal,
      { teamId, groupConstrained: channel.groupConstrained ?? undefined },
    );
    return { profiles, nextPage, ...(nextCursor && { nextCursor }) };
  } catch (error) {
    if (error instanceof ResponseError && error !== signal?.reason)
      await releaseErrorBody(error);
    signal?.throwIfAborted();
    throw error;
  }
}

export async function readChannelMemberDirectory(
  config: Configuration,
  channelId: string,
  query: ChannelMemberQuery,
  signal?: AbortSignal,
) {
  try {
    const { profiles, ids, remoteIds, nextPage } = await readChannelProfiles(
      config,
      channelId,
      { ...query },
      signal,
    );
    const roles = await readChannelRoles(config, channelId, ids, signal);
    // An account can leave after the profile query. Only return confirmed members.
    const members = profiles.flatMap((profile) => {
      const membership = roles.get(profile.id);
      return membership
        ? [
            {
              profile,
              ...membership,
              ...(remoteIds.has(profile.id) && { isRemote: true as const }),
            },
          ]
        : [];
    });
    return { members, nextPage };
  } catch (error) {
    if (error instanceof ResponseError && error !== signal?.reason)
      await releaseErrorBody(error);
    signal?.throwIfAborted();
    throw error;
  }
}

async function readChannelRoles(
  config: Configuration,
  channelId: string,
  ids: Set<string>,
  signal?: AbortSignal,
) {
  const roles = new Map<
    string,
    { roles: string; schemeAdmin: boolean; schemeGuest: boolean }
  >();
  if (ids.size) {
    const members = await new ChannelsApi(config).getChannelMembersByIds(
      { channelId, requestBody: [...ids] },
      { signal },
    );
    signal?.throwIfAborted();
    if (!Array.isArray(members))
      throw TypeError("Invalid Mattermost channel membership list.");
    for (const member of members) {
      if (
        member.channelId !== channelId ||
        !isMattermostId(member.userId) ||
        !ids.has(member.userId) ||
        roles.has(member.userId) ||
        typeof member.roles !== "string" ||
        (member.schemeAdmin !== undefined &&
          typeof member.schemeAdmin !== "boolean") ||
        (member.schemeGuest !== undefined &&
          typeof member.schemeGuest !== "boolean")
      )
        throw TypeError("Invalid Mattermost channel member.");
      roles.set(member.userId, {
        roles: member.roles,
        schemeAdmin: member.schemeAdmin === true,
        schemeGuest: member.schemeGuest === true,
      });
    }
  }

  return roles;
}

export async function readThreadMemberIds(
  config: Configuration,
  channelId: string,
  ids: string[],
  signal: AbortSignal,
) {
  if (!isMattermostId(channelId) || !ids.every(isMattermostId))
    throw TypeError("Invalid thread membership scope.");
  const confirmed = new Set<string>();
  try {
    for (let i = 0; i < ids.length; i += pageSize) {
      signal.throwIfAborted();
      const roles = await readChannelRoles(
        config,
        channelId,
        new Set(ids.slice(i, i + pageSize)),
        signal,
      );
      for (const id of roles.keys()) confirmed.add(id);
    }
    return confirmed;
  } catch (error) {
    if (error instanceof ResponseError && error !== signal.reason)
      await releaseErrorBody(error);
    signal.throwIfAborted();
    throw error;
  }
}
