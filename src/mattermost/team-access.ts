import { ResponseError, type TeamsApi } from "../../vendor/mattermost/index.js";
import { releaseErrorBody } from "./account-directory-error.ts";
import { readClientObject } from "./installation-profile.ts";
import { isMattermostId, isMattermostTime } from "./model-fields.ts";
import { mutationFailure } from "./mutation-error.ts";
import { teamInviteUrl } from "./team-invite-link.ts";

export type TeamAccessSettings = {
  allowOpenInvite: boolean;
  allowedDomains: string;
  groupConstrained: boolean;
  policyEnforced: boolean;
  invitationUrl?: string;
};
export type TeamAccessDraft = Pick<
  TeamAccessSettings,
  "allowOpenInvite" | "allowedDomains"
>;

function accessInvitationUrl(
  basePath: string,
  inviteId: unknown,
  groupConstrained: unknown,
) {
  return !groupConstrained && isMattermostId(inviteId)
    ? teamInviteUrl(basePath, inviteId)
    : undefined;
}

export async function readTeamAccess(
  teams: TeamsApi,
  basePath: string,
  teamId: string,
  signal: AbortSignal,
): Promise<TeamAccessSettings | null> {
  signal.throwIfAborted();
  if (!isMattermostId(teamId))
    throw new TypeError("Invalid Mattermost team ID.");
  try {
    const reply = await teams.getTeamRaw({ teamId }, { signal });
    const {
      id,
      delete_at: deleted,
      allow_open_invite: allowOpenInvite,
      allowed_domains: allowedDomains,
      group_constrained: groupConstrained,
      policy_enforced: policyEnforced = false,
      invite_id: inviteId,
    } = await readClientObject(reply);
    signal.throwIfAborted();
    if (
      reply.raw.status !== 200 ||
      id !== teamId ||
      !isMattermostTime(deleted, 0) ||
      typeof allowOpenInvite !== "boolean" ||
      typeof allowedDomains !== "string" ||
      (groupConstrained != null && typeof groupConstrained !== "boolean") ||
      typeof policyEnforced !== "boolean"
    )
      throw new TypeError("Unexpected Mattermost team access settings.");
    const invitationUrl = accessInvitationUrl(
      basePath,
      inviteId,
      groupConstrained,
    );
    return deleted > 0
      ? null
      : {
          allowOpenInvite,
          allowedDomains,
          groupConstrained: groupConstrained === true,
          policyEnforced,
          ...(invitationUrl && { invitationUrl }),
        };
  } catch (error) {
    if (error instanceof ResponseError) void releaseErrorBody(error);
    signal.throwIfAborted();
    throw error;
  }
}

export async function patchTeamAccess(
  teams: TeamsApi,
  basePath: string,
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
    if (
      team?.id !== teamId ||
      team.deleteAt !== 0 ||
      (openInviteChanged && team.allowOpenInvite !== allowOpenInvite) ||
      (domainsChanged && team.allowedDomains !== allowedDomains)
    )
      return { kind: "unconfirmed" } as const;
    const invitationUrl = accessInvitationUrl(
      basePath,
      team.inviteId,
      team.groupConstrained,
    );
    return {
      kind: "applied",
      ...(invitationUrl && { invitationUrl }),
    } as const;
  } catch (error) {
    signal.throwIfAborted();
    const failure = await mutationFailure(error);
    signal.throwIfAborted();
    if (failure.kind !== "refused") return failure;
    const { status, code } = failure.refusal;
    if (
      status === 400 &&
      code === "api.team.update_restricted_domains.mismatch.app_error"
    )
      return { kind: "invalid-domains" } as const;
    return status === 403 ||
      (status === 404 && code === "app.team.get.find.app_error") ||
      (status === 400 && code === "app.team.update.find.app_error")
      ? failure
      : ({ kind: "unconfirmed" } as const);
  }
}
