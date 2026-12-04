import {
  type Channel,
  type ChannelMember,
  ChannelsApi,
  type Configuration,
  type OrderedSidebarCategories,
  PreferencesApi,
  ResponseError,
  type SidebarCategoryWithChannels,
  type Team,
  type TeamMember,
  TeamsApi,
} from "../../vendor/mattermost/index.js";
import {
  type atDirectoryStep,
  DirectoryValueError,
  releaseErrorBody,
} from "./account-directory-error.ts";
import {
  assertAccountPreference,
  isMattermostId,
  isMattermostTime,
} from "./model-fields.ts";

import {
  ChannelMembershipChanged,
  type ExpectedChannelMembership,
  loadOwnChannelMemberships,
} from "./own-channel-membership.ts";
import { projectComposerPreferences } from "./saved-composer-preferences.ts";

export type DirectoryRequest = <T>(
  send: (options: { signal: AbortSignal }) => Promise<T>,
) => Promise<T>;

// Stop outstanding siblings on failure. The caller owns the failing response, including its body.
export async function readDirectory<T>(
  signal: AbortSignal | undefined,
  read: (request: DirectoryRequest) => Promise<T>,
): Promise<T> {
  signal?.throwIfAborted();
  const pending = new Set<AbortController>();
  let failed = false;
  function cancel(reason: unknown) {
    for (const controller of pending) controller.abort(reason);
  }
  const abort = () => cancel(signal?.reason);
  signal?.addEventListener("abort", abort, { once: true });
  const request: DirectoryRequest = async (send) => {
    signal?.throwIfAborted();
    const controller = new AbortController();
    pending.add(controller);
    try {
      return await send({ signal: controller.signal });
    } catch (error) {
      // Promise.all propagates its first rejection. No caller receives the others.
      if ((failed || signal?.aborted) && error instanceof ResponseError)
        void releaseErrorBody(error);
      failed = true;
      throw error;
    } finally {
      pending.delete(controller);
    }
  };
  try {
    const result = await read(request);
    signal?.throwIfAborted();
    return result;
  } catch (error) {
    cancel(error);
    if (signal?.aborted && error instanceof ResponseError)
      void releaseErrorBody(error);
    throw signal?.aborted ? signal.reason : error;
  } finally {
    signal?.removeEventListener("abort", abort);
  }
}

function hasTeamIdentity(
  team: Team,
): team is Team & { id: string; name: string; displayName: string } {
  return (
    isMattermostId(team?.id) &&
    typeof team.name === "string" &&
    typeof team.displayName === "string" &&
    (team.groupConstrained == null ||
      typeof team.groupConstrained === "boolean") &&
    (team.lastTeamIconUpdate === undefined ||
      isMattermostTime(team.lastTeamIconUpdate, 0))
  );
}

export function indexOwnTeamMemberships(members: TeamMember[], userId: string) {
  if (!Array.isArray(members))
    throw new DirectoryValueError(
      "memberships.row",
      "Invalid Mattermost team membership list.",
    );
  const byTeam = new Map<string, TeamMember>();
  for (const member of members) {
    if (
      !isMattermostId(member?.teamId) ||
      member.userId !== userId ||
      !isMattermostTime(member.deleteAt, 0) ||
      byTeam.has(member.teamId)
    )
      throw new DirectoryValueError(
        "memberships.row",
        "Invalid Mattermost team membership.",
      );
    byTeam.set(member.teamId, member);
  }
  return byTeam;
}

export async function readOwnPreferences(
  config: Configuration,
  userId: string,
  options?: { signal?: AbortSignal },
) {
  try {
    const rows = await new PreferencesApi(config).getPreferences(
      { userId: "me" },
      options,
    );
    const preferences = rows ?? [];
    for (const preference of preferences)
      assertAccountPreference(preference, userId);
    return preferences;
  } finally {
    // The generated runtime wraps native cancellation before response headers.
    options?.signal?.throwIfAborted();
  }
}

export function loadAccountDirectory(
  config: Configuration,
  userId: string,
  signal?: AbortSignal,
  step: typeof atDirectoryStep = async (_name, read) => read(),
) {
  return readDirectory(signal, async (request) => {
    if (!isMattermostId(userId))
      throw new TypeError("Invalid Mattermost account.");
    const api = new TeamsApi(config);
    const scope = { userId: "me" };
    const [teams, members, preferences] = await Promise.all([
      request((options) =>
        step("teams", () => api.getTeamsForUser(scope, options)),
      ),
      request((options) =>
        step("memberships", () => api.getTeamMembersForUser(scope, options)),
      ),
      request((options) =>
        step("preferences", () => readOwnPreferences(config, userId, options)),
      ),
    ]);
    const byTeam = indexOwnTeamMemberships(members, userId);
    const seen = new Set<string>();
    const joined = teams.flatMap((team) => {
      if (
        !hasTeamIdentity(team) ||
        seen.has(team.id) ||
        !isMattermostTime(team.deleteAt, 0)
      )
        throw new DirectoryValueError("teams.row", "Invalid Mattermost team.");
      seen.add(team.id);
      const membership = byTeam.get(team.id);
      return team.deleteAt === 0 && membership?.deleteAt === 0
        ? [{ team, membership }]
        : [];
    });
    return {
      teams: joined,
      preferences,
      ...projectComposerPreferences(preferences),
    };
  });
}

function joinedChannels(
  teamId: string,
  channels: Channel[],
  byChannel: ReadonlyMap<string, ChannelMember>,
) {
  const seen = new Set<string>();
  const joined = new Map<
    string,
    { channel: Channel; membership: ChannelMember }
  >();
  for (const channel of channels) {
    const inTeam =
      (channel.type === "O" || channel.type === "P") &&
      channel.teamId === teamId;
    const direct =
      (channel.type === "D" || channel.type === "G") && channel.teamId === "";
    if (
      !isMattermostId(channel.id) ||
      seen.has(channel.id) ||
      (!inTeam && !direct) ||
      !isMattermostTime(channel.deleteAt, 0) ||
      typeof channel.name !== "string" ||
      typeof channel.displayName !== "string"
    )
      throw new TypeError("Invalid Mattermost channel in team directory.");
    seen.add(channel.id);
    const membership = byChannel.get(channel.id);
    if (membership) joined.set(channel.id, { channel, membership });
  }
  return joined;
}

export function checkedSidebarCategory(
  userId: string,
  teamId: string,
  category: SidebarCategoryWithChannels,
): Required<SidebarCategoryWithChannels> {
  if (
    typeof category?.id !== "string" ||
    !category.id ||
    category.userId !== userId ||
    category.teamId !== teamId ||
    typeof category.displayName !== "string" ||
    typeof category.type !== "string" ||
    typeof category.sorting !== "string" ||
    !Number.isSafeInteger(category.sortOrder) ||
    typeof category.muted !== "boolean" ||
    typeof category.collapsed !== "boolean" ||
    !Array.isArray(category.channelIds) ||
    !category.channelIds.every(isMattermostId)
  )
    throw new TypeError("Invalid Mattermost sidebar category.");
  return category as Required<SidebarCategoryWithChannels>;
}

export function orderedSidebarCategories(
  userId: string,
  teamId: string,
  sidebar: OrderedSidebarCategories,
) {
  if (
    !Array.isArray(sidebar?.order) ||
    !Array.isArray(sidebar.categories) ||
    sidebar.categories.length !== sidebar.order.length
  )
    throw new TypeError("Invalid Mattermost sidebar order.");
  const categories = new Map<string, Required<SidebarCategoryWithChannels>>();
  for (const row of sidebar.categories) {
    const category = checkedSidebarCategory(userId, teamId, row);
    if (categories.has(category.id))
      throw new TypeError("Invalid Mattermost sidebar order.");
    categories.set(category.id, category);
  }
  return sidebar.order.map((id) => {
    const category = categories.get(id);
    if (!category) throw new TypeError("Invalid Mattermost sidebar order.");
    categories.delete(id);
    return category;
  });
}

// This endpoint uses a specific AppError for zero rows, including when the team is visible.
async function emptyChannelList(error: unknown): Promise<Channel[]> {
  if (error instanceof ResponseError && error.response.status === 404) {
    const body = await error.response
      .clone()
      .json()
      .catch(() => null);
    if (body?.id === "app.channel.get_channels.not_found.app_error") {
      void releaseErrorBody(error);
      return [];
    }
  }
  throw error;
}

export function loadTeamDirectory(
  config: Configuration,
  userId: string,
  teamId: string,
  signal?: AbortSignal,
  expected?: ExpectedChannelMembership,
) {
  return readDirectory(signal, async (request) => {
    if (!isMattermostId(userId) || !isMattermostId(teamId))
      throw new TypeError("Invalid Mattermost account or team.");
    const api = new ChannelsApi(config);
    const scope = { userId: "me", teamId };
    const [channels, members, sidebar] = await Promise.all([
      request((options) =>
        api
          .getChannelsForTeamForUser(
            { ...scope, includeDeleted: true },
            options,
          )
          .catch(emptyChannelList),
      ),
      request(({ signal }) =>
        loadOwnChannelMemberships(config, userId, teamId, signal),
      ),
      request((options) =>
        api.getSidebarCategoriesForTeamForUser(scope, options),
      ),
    ]);
    const joined = joinedChannels(teamId, channels, members);
    if (expected) {
      const observed = members.has(expected.channelId) ? "member" : "absent";
      if (observed !== expected.state)
        throw new ChannelMembershipChanged(observed);
      if (observed === "member" && !joined.has(expected.channelId))
        throw new TypeError("Channel data and membership are inconsistent.");
    }
    return {
      teamId,
      channels: Array.from(joined.values()),
      categories: orderedSidebarCategories(
        userId,
        teamId,
        sidebar,
      ).map<SidebarCategoryWithChannels>((category) => ({
        ...category,
        channelIds: category.channelIds.filter((id) => joined.has(id)),
      })),
    };
  });
}
