import { ResponseError, type TeamsApi } from "../../vendor/mattermost/index.js";
import { releaseErrorBody } from "./account-directory-error.ts";
import { isMattermostId, isMattermostTime } from "./model-fields.ts";
import { mutationFailure } from "./mutation-error.ts";

export type TeamAccessSettings = {
  allowOpenInvite: boolean;
  allowedDomains: string;
  groupConstrained: boolean;
  policyEnforced: boolean;
};
export type TeamAccessDraft = Pick<
  TeamAccessSettings,
  "allowOpenInvite" | "allowedDomains"
>;

export async function readTeamAccess(
  teams: TeamsApi,
  teamId: string,
  signal: AbortSignal,
): Promise<TeamAccessSettings | null> {
  signal.throwIfAborted();
  if (!isMattermostId(teamId))
    throw new TypeError("Invalid Mattermost team ID.");
  try {
    const team = await teams.getTeam({ teamId }, { signal });
    signal.throwIfAborted();
    if (
      team?.id !== teamId ||
      !isMattermostTime(team.deleteAt, 0) ||
      typeof team.allowOpenInvite !== "boolean" ||
      (team.allowedDomains != null &&
        typeof team.allowedDomains !== "string") ||
      (team.groupConstrained != null &&
        typeof team.groupConstrained !== "boolean") ||
      (team.policyEnforced !== undefined &&
        typeof team.policyEnforced !== "boolean")
    )
      throw new TypeError("Unexpected Mattermost team access settings.");
    return team.deleteAt > 0
      ? null
      : {
          allowOpenInvite: team.allowOpenInvite,
          allowedDomains: team.allowedDomains ?? "",
          groupConstrained: team.groupConstrained === true,
          policyEnforced: team.policyEnforced === true,
        };
  } catch (error) {
    if (error instanceof ResponseError) void releaseErrorBody(error);
    signal.throwIfAborted();
    throw error;
  }
}

export async function patchTeamAccess(
  teams: TeamsApi,
  teamId: string,
  original: TeamAccessDraft,
  draft: TeamAccessDraft,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const { allowedDomains, allowOpenInvite } = draft;
  if (
    !isMattermostId(teamId) ||
    typeof allowOpenInvite !== "boolean" ||
    typeof allowedDomains !== "string" ||
    typeof original.allowOpenInvite !== "boolean" ||
    typeof original.allowedDomains !== "string"
  )
    throw new TypeError("Invalid Mattermost team access changes.");
  const openInviteChanged = allowOpenInvite !== original.allowOpenInvite;
  const domainsChanged = allowedDomains !== original.allowedDomains;
  if (!openInviteChanged && !domainsChanged)
    return { kind: "unchanged" } as const;
  // Sending an unchanged false regenerates the invite code on Mattermost.
  const changes = openInviteChanged
    ? { allowOpenInvite, ...(domainsChanged && { allowedDomains }) }
    : { allowedDomains };
  try {
    const result = await teams.patchTeamRaw(
      { teamId, patchTeamRequest: changes },
      { signal },
    );
    if (result.raw.status !== 200) {
      await result.raw.body?.cancel();
      return { kind: "unconfirmed" } as const;
    }
    const team = await result.value();
    signal.throwIfAborted();
    return team?.id === teamId
      ? ({ kind: "applied" } as const)
      : ({ kind: "unconfirmed" } as const);
  } catch (error) {
    signal.throwIfAborted();
    const failure = await mutationFailure(error);
    signal.throwIfAborted();
    if (failure.kind !== "refused") return failure;
    const { status, code } = failure.refusal;
    return status === 403 ||
      (status === 404 && code === "app.team.get.find.app_error") ||
      (status === 400 &&
        (code === "app.team.update.find.app_error" ||
          code === "api.team.update_restricted_domains.mismatch.app_error"))
      ? failure
      : ({ kind: "unconfirmed" } as const);
  }
}
