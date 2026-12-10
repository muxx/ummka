import {
  type PatchTeamRequest,
  ResponseError,
  type Team,
  type TeamsApi,
} from "../../vendor/mattermost/index.js";
import { releaseErrorBody } from "./account-directory-error.ts";
import { isMattermostId, isMattermostTime } from "./model-fields.ts";
import { mutationFailure } from "./mutation-error.ts";

export type TeamProfilePatch = Pick<
  PatchTeamRequest,
  "displayName" | "description"
>;

function teamProfile(team: Team, teamId: string) {
  if (
    team?.id !== teamId ||
    !isMattermostTime(team.deleteAt, 0) ||
    typeof team.displayName !== "string" ||
    typeof team.description !== "string"
  )
    throw new TypeError("Unexpected Mattermost team profile.");
  if (team.deleteAt > 0) return null;
  return { displayName: team.displayName, description: team.description };
}

export async function readTeamProfile(
  teams: TeamsApi,
  teamId: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  if (!isMattermostId(teamId))
    throw new TypeError("Invalid Mattermost team ID.");
  try {
    const team = await teams.getTeam({ teamId }, { signal });
    signal.throwIfAborted();
    return teamProfile(team, teamId);
  } catch (error) {
    if (error instanceof ResponseError && error !== signal.reason)
      await releaseErrorBody(error);
    signal.throwIfAborted();
    throw error;
  }
}

export async function patchTeamProfile(
  teams: TeamsApi,
  teamId: string,
  { displayName, description }: TeamProfilePatch,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const patchTeamRequest: PatchTeamRequest | null =
    displayName !== undefined
      ? { displayName, description }
      : description !== undefined
        ? { description }
        : null;
  if (
    !isMattermostId(teamId) ||
    patchTeamRequest === null ||
    (displayName !== undefined &&
      (typeof displayName !== "string" ||
        !displayName.trim() ||
        [...displayName].length > 64)) ||
    (description !== undefined &&
      (typeof description !== "string" ||
        new TextEncoder().encode(description).length > 255))
  )
    throw new TypeError("Invalid Mattermost team profile changes.");
  try {
    const reply = await teams.patchTeamRaw(
      { teamId, patchTeamRequest },
      { signal },
    );
    if (reply.raw.status !== 200) {
      await reply.raw.body?.cancel();
      return { kind: "unconfirmed" } as const;
    }
    const team = await reply.value();
    signal.throwIfAborted();
    const profile = teamProfile(team, teamId);
    return profile
      ? ({ kind: "applied", profile } as const)
      : ({ kind: "unconfirmed" } as const);
  } catch (error) {
    signal.throwIfAborted();
    return mutationFailure(error);
  }
}
