import {
  type ApiResponse,
  ChannelsApi,
  type Configuration,
  ResponseError,
  SystemApi,
  TeamsApi,
} from "../../vendor/mattermost/index.js";
import { readStringFields } from "./installation-profile.ts";
import { isMattermostId, isMattermostTime } from "./model-fields.ts";
import { indexOwnTeamMemberships } from "./navigation-data.ts";
import { readOwnChannelMembership } from "./own-channel-membership.ts";

function validName(value: string) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 64 &&
    !/[^a-zA-Z0-9_-]/u.test(value)
  );
}

async function okResponse<T>(request: Promise<ApiResponse<T>>) {
  const result = await request;
  if (result.raw.status !== 200) {
    await result.raw.body?.cancel().catch(() => {});
    throw new TypeError("Incomplete Mattermost link destination response.");
  }
  return result;
}

async function complete<T>(request: Promise<ApiResponse<T>>) {
  return (await okResponse(request)).value();
}

async function visible<T>(request: Promise<ApiResponse<T>>) {
  try {
    const value = await complete(request);
    if (!value) throw new TypeError("Missing Mattermost link destination.");
    return value;
  } catch (error) {
    if (
      error instanceof ResponseError &&
      (error.response.status === 403 || error.response.status === 404)
    ) {
      await error.response.body?.cancel().catch(() => {});
      return null;
    }
    throw error;
  }
}

const unavailable = { kind: "unavailable" } as const;

export async function readLinkTeamDestination(
  config: Configuration,
  userId: string,
  teamName: string,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (!isMattermostId(userId) || !validName(teamName))
    throw new TypeError("Invalid Mattermost named channel address.");
  const teamSlug = teamName.toLowerCase();
  const teams = new TeamsApi(config);
  const row = await visible(
    teams.getTeamByNameRaw({ name: teamSlug }, { signal }),
  );
  signal?.throwIfAborted();
  if (!row) return unavailable;
  if (
    !isMattermostId(row.id) ||
    row.name !== teamSlug ||
    typeof row.displayName !== "string" ||
    !row.displayName ||
    (row.type !== "O" && row.type !== "I") ||
    !isMattermostTime(row.deleteAt, 0) ||
    (row.allowOpenInvite != null && typeof row.allowOpenInvite !== "boolean") ||
    (row.groupConstrained != null && typeof row.groupConstrained !== "boolean")
  )
    throw new TypeError("Invalid Mattermost team destination.");
  if (row.deleteAt > 0) return unavailable;
  const team = { id: row.id, name: row.name, displayName: row.displayName };
  const members = await complete(
    teams.getTeamMembersForUserRaw({ userId: "me" }, { signal }),
  );
  signal?.throwIfAborted();
  if (indexOwnTeamMemberships(members, userId).get(team.id)?.deleteAt !== 0) {
    return row.type === "O" &&
      row.allowOpenInvite === true &&
      row.groupConstrained !== true
      ? ({ kind: "join-team", team } as const)
      : unavailable;
  }
  return { kind: "joined-team", team } as const;
}

export async function readNamedChannelDestination(
  config: Configuration,
  userId: string,
  teamName: string,
  channelName: string,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (!validName(channelName))
    throw new TypeError("Invalid Mattermost named channel address.");
  const destination = await readLinkTeamDestination(
    config,
    userId,
    teamName,
    signal,
  );
  signal?.throwIfAborted();
  if (destination.kind !== "joined-team") return destination;
  const { team } = destination;
  const channelSlug = channelName.toLowerCase();
  const channel = await visible(
    new ChannelsApi(config).getChannelByNameForTeamNameRaw(
      { teamName: team.name, channelName: channelSlug, includeDeleted: true },
      { signal },
    ),
  );
  signal?.throwIfAborted();
  if (!channel) return unavailable;
  if (
    !isMattermostId(channel.id) ||
    channel.teamId !== team.id ||
    channel.name !== channelSlug ||
    typeof channel.displayName !== "string" ||
    !channel.displayName ||
    (channel.type !== "O" && channel.type !== "P") ||
    !isMattermostTime(channel.deleteAt, 0)
  )
    throw new TypeError("Invalid Mattermost channel destination.");
  const membership = await readOwnChannelMembership(
    config,
    userId,
    team.id,
    channel.id,
    signal,
  );
  signal?.throwIfAborted();
  let privateAdmission: "confirm" | "request" | undefined;
  if (
    channel.type === "P" &&
    channel.deleteAt === 0 &&
    membership === "absent"
  ) {
    if (
      channel.discoverable !== undefined &&
      typeof channel.discoverable !== "boolean"
    )
      throw new TypeError("Invalid Mattermost channel discovery flag.");
    privateAdmission = "confirm";
    if (channel.discoverable) {
      const flags = await readStringFields(
        okResponse(
          new SystemApi(config).getClientConfigRaw(
            { format: "old" },
            { signal },
          ),
        ),
        ["FeatureFlagDiscoverableChannels"],
      );
      signal?.throwIfAborted();
      if (flags.FeatureFlagDiscoverableChannels === "true")
        privateAdmission = "request";
    }
  }
  return {
    kind: "channel",
    team,
    channel: {
      id: channel.id,
      name: channel.name,
      displayName: channel.displayName,
      type: channel.type,
      archived: channel.deleteAt > 0,
      membership,
      ...(privateAdmission && { privateAdmission }),
      ...(privateAdmission === "request" &&
        typeof channel.purpose === "string" &&
        channel.purpose && { purpose: channel.purpose }),
    },
  } as const;
}

export async function readGroupLinkDestination(
  config: Configuration,
  userId: string,
  teamName: string,
  groupName: string,
  knownId?: string,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (
    !validName(groupName) ||
    groupName.length !== 40 ||
    (knownId !== undefined && !isMattermostId(knownId))
  ) {
    throw new TypeError("Invalid Mattermost group conversation address.");
  }
  const destination = await readLinkTeamDestination(
    config,
    userId,
    teamName,
    signal,
  );
  signal?.throwIfAborted();
  if (destination.kind !== "joined-team") return destination;
  const { team } = destination;
  const name = groupName.toLowerCase();
  const api = new ChannelsApi(config);
  const channel = await visible(
    knownId === undefined
      ? api.getChannelByNameForTeamNameRaw(
          { teamName: team.name, channelName: name, includeDeleted: true },
          { signal },
        )
      : api.getChannelRaw({ channelId: knownId }, { signal }),
  );
  signal?.throwIfAborted();
  if (!channel) return unavailable;
  if (!isMattermostId(channel.id) || !isMattermostTime(channel.deleteAt, 0))
    throw new TypeError("Invalid Mattermost group conversation.");
  if (
    channel.type !== "G" ||
    channel.name !== name ||
    channel.teamId !== "" ||
    channel.deleteAt !== 0 ||
    (knownId !== undefined && channel.id !== knownId)
  )
    return unavailable;
  const member = await visible(
    api.getChannelMemberRaw({ channelId: channel.id, userId }, { signal }),
  );
  signal?.throwIfAborted();
  if (!member) return unavailable;
  if (member.channelId !== channel.id || member.userId !== userId)
    throw new TypeError("Invalid Mattermost group conversation member.");
  return { kind: "group", team, channelId: channel.id } as const;
}
