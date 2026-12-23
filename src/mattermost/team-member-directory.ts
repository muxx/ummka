import {
  type Configuration,
  ResponseError,
  type TeamMember,
  TeamsApi,
  type User,
  UsersApi,
} from "../../vendor/mattermost/index.js";
import { releaseErrorBody } from "./account-directory-error.ts";
import { channelProfile, isDeactivated } from "./channel-profiles.ts";
import { isMattermostId, isMattermostTime } from "./model-fields.ts";

const pageSize = 100;
export type TeamMemberQuery =
  | { kind: "page"; page: number }
  | { kind: "search"; term: string };

type TeamMemberRole =
  | { kind: "known"; schemeAdmin: boolean; schemeGuest: boolean }
  | { kind: "hidden" };

export function teamMemberRole(member: TeamMember): TeamMemberRole | null {
  const {
    deleteAt,
    roles,
    explicitRoles,
    schemeAdmin,
    schemeGuest,
    schemeUser,
  } = member;
  if (
    !isMattermostTime(deleteAt, -1) ||
    typeof roles !== "string" ||
    typeof explicitRoles !== "string" ||
    typeof schemeAdmin !== "boolean" ||
    typeof schemeGuest !== "boolean" ||
    typeof schemeUser !== "boolean"
  ) {
    throw new TypeError("Invalid Mattermost team membership fields.");
  }
  if (deleteAt === -1) {
    if (roles || explicitRoles || schemeAdmin || schemeGuest || schemeUser)
      throw new TypeError("Invalid hidden Mattermost team membership.");
    return { kind: "hidden" };
  }
  if (deleteAt > 0) return null;
  return { kind: "known", schemeAdmin, schemeGuest };
}

export async function readTeamMemberDirectory(
  config: Configuration,
  teamId: string,
  query: TeamMemberQuery,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (!isMattermostId(teamId))
    throw new TypeError("Invalid Mattermost team ID.");
  const users = new UsersApi(config);
  let profiles: User[];
  let nextPage: number | null = null;
  try {
    if (query.kind === "page") {
      const { page } = query;
      if (
        !Number.isSafeInteger(page) ||
        page < 0 ||
        page >= Number.MAX_SAFE_INTEGER
      )
        throw new RangeError("Invalid team member page.");
      profiles = await users.getUsers(
        { inTeam: teamId, active: true, page, perPage: pageSize },
        { signal },
      );
      if (Array.isArray(profiles) && profiles.length === pageSize)
        nextPage = page + 1;
    } else {
      const term = query.term.trim();
      if (!term) throw new TypeError("Missing team member search term.");
      profiles = await users.searchUsers(
        { searchUsersRequest: { term, teamId, allowInactive: false } },
        { signal },
      );
    }
    signal?.throwIfAborted();
    if (!Array.isArray(profiles) || profiles.length > pageSize)
      throw new TypeError("Invalid Mattermost team profile list.");
    const ordered = profiles.map((user) => ({
      profile: channelProfile(user),
      ...(user.roles?.split(" ").includes("system_admin") && {
        systemAdmin: true as const,
      }),
    }));
    const ids = new Set(ordered.map(({ profile }) => profile.id));
    if (ids.size !== ordered.length)
      throw new TypeError("Duplicate Mattermost team profile.");
    if (!ids.size) return { members: [], nextPage };

    const members = await new TeamsApi(config).getTeamMembersByIds(
      { teamId, requestBody: [...ids] },
      { signal },
    );
    signal?.throwIfAborted();
    if (!Array.isArray(members))
      throw new TypeError("Invalid Mattermost team membership list.");
    const roles = new Map<string, TeamMemberRole | null>();
    for (const member of members) {
      if (
        member?.teamId !== teamId ||
        !isMattermostId(member.userId) ||
        !ids.has(member.userId) ||
        roles.has(member.userId)
      )
        throw new TypeError("Invalid Mattermost team member address.");
      roles.set(member.userId, teamMemberRole(member));
    }
    return {
      members: ordered.flatMap((entry) => {
        const role = roles.get(entry.profile.id);
        return role && !isDeactivated(entry.profile)
          ? [{ ...entry, role }]
          : [];
      }),
      nextPage,
    };
  } catch (error) {
    if (error instanceof ResponseError && error !== signal?.reason)
      await releaseErrorBody(error);
    signal?.throwIfAborted();
    throw error;
  }
}
