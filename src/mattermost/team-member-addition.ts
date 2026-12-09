import {
  type Configuration,
  ResponseError,
  TeamsApi,
  UsersApi,
} from "../../vendor/mattermost/index.js";
import { releaseErrorBody } from "./account-directory-error.ts";
import { channelProfile } from "./channel-profiles.ts";
import { isMattermostId } from "./model-fields.ts";
import { type MutationRefusal, mutationFailure } from "./mutation-error.ts";

const candidateLimit = 100;
const teamBatchLimit = 256;

export async function searchTeamMemberCandidates(
  config: Configuration,
  teamId: string,
  query: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const term = query.trim().replace(/^@/u, "").trim();
  if (!isMattermostId(teamId) || !term)
    throw new TypeError("Invalid team candidate search.");
  try {
    const team = await new TeamsApi(config).getTeam({ teamId }, { signal });
    signal.throwIfAborted();
    if (
      team?.id !== teamId ||
      team.deleteAt !== 0 ||
      typeof team.allowOpenInvite !== "boolean" ||
      (team.policyEnforced !== undefined &&
        typeof team.policyEnforced !== "boolean") ||
      (team.groupConstrained != null &&
        typeof team.groupConstrained !== "boolean")
    )
      throw new TypeError(
        "Mattermost returned an invalid team candidate scope.",
      );
    const users = new UsersApi(config);
    const rows =
      team.policyEnforced && !team.allowOpenInvite
        ? await users.getUsers(
            {
              notInTeam: teamId,
              term,
              abacMatchOnly: true,
              perPage: candidateLimit,
            },
            { signal },
          )
        : await users.searchUsers(
            {
              searchUsersRequest: {
                term,
                notInTeamId: teamId,
                groupConstrained: team.groupConstrained ?? false,
                allowInactive: false,
                limit: candidateLimit,
              },
            },
            { signal },
          );
    signal.throwIfAborted();
    if (!Array.isArray(rows) || rows.length > candidateLimit)
      throw new TypeError("Invalid Mattermost team candidate list.");
    const profiles = rows.map(channelProfile);
    if (new Set(profiles.map(({ id }) => id)).size !== profiles.length)
      throw new TypeError("Duplicate Mattermost team candidate.");
    return profiles.filter(
      ({ isGuest, deleteAt }) => !isGuest && deleteAt === 0,
    );
  } catch (error) {
    if (error instanceof ResponseError && error !== signal.reason)
      await releaseErrorBody(error);
    signal.throwIfAborted();
    throw error;
  }
}

type MemberAddition =
  | { kind: "added" | "unconfirmed" }
  | { kind: "refused"; refusal: MutationRefusal };

export async function addTeamMembers(
  teams: TeamsApi,
  viewer: string,
  teamId: string,
  userIds: readonly string[],
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const requested = new Set(userIds);
  if (
    !isMattermostId(teamId) ||
    !isMattermostId(viewer) ||
    !requested.size ||
    requested.size > teamBatchLimit ||
    requested.size !== userIds.length ||
    [...requested].some((id) => !isMattermostId(id) || id === viewer)
  )
    throw new TypeError("Invalid Mattermost team addition batch.");
  const results = new Map<string, MemberAddition>();
  try {
    const reply = await teams.addTeamMembersRaw(
      {
        teamId,
        graceful: true,
        addTeamMemberRequest: [...requested].map((userId) => ({
          teamId,
          userId,
        })),
      },
      { signal },
    );
    if (reply.raw.status !== 201) {
      await reply.raw.body?.cancel();
      return { kind: "unconfirmed" } as const;
    }
    const rows = await reply.value();
    signal.throwIfAborted();
    if (!Array.isArray(rows) || rows.length !== requested.size)
      return { kind: "unconfirmed" } as const;
    for (const { userId, member, error } of rows) {
      if (!requested.has(userId) || results.has(userId))
        return { kind: "unconfirmed" } as const;
      const { id: code, message, statusCode: status } = error ?? {};
      if (
        error === null &&
        member?.teamId === teamId &&
        member.userId === userId &&
        (member.deleteAt === 0 || member.deleteAt === -1)
      ) {
        results.set(userId, { kind: "added" });
      } else if (
        member === null &&
        typeof code === "string" &&
        code.trim() &&
        typeof status === "number" &&
        Number.isInteger(status) &&
        status >= 400 &&
        status < 500
      ) {
        results.set(userId, {
          kind: "refused",
          refusal: {
            status,
            code,
            message: typeof message === "string" ? message : null,
          },
        });
      } else {
        results.set(userId, { kind: "unconfirmed" });
      }
    }
    return { kind: "results", results } as const;
  } catch (error) {
    signal.throwIfAborted();
    const failure = await mutationFailure(error);
    signal.throwIfAborted();
    return failure;
  }
}
