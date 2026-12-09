import { ResponseError, type TeamsApi } from "../../vendor/mattermost/index.js";
import { releaseErrorBody } from "./account-directory-error.ts";
import { isMattermostId } from "./model-fields.ts";
import { mutationFailure, readMutationRefusal } from "./mutation-error.ts";
import { teamMemberRole } from "./team-member-directory.ts";

type Address = { teamId: string; userId: string };
export type TeamMemberAction =
  | { kind: "remove" }
  | { kind: "role"; admin: boolean };

export async function confirmedTeamRemoval(
  teams: TeamsApi,
  address: Address,
  signal?: AbortSignal,
) {
  const reply = await teams.removeTeamMemberRaw(address, { signal });
  const receipt = await reply.value();
  return reply.raw.status === 200 && receipt?.status === "OK";
}

export async function readTeamMemberState(
  teams: TeamsApi,
  { teamId, userId }: Address,
  signal?: AbortSignal,
) {
  if (!isMattermostId(teamId) || !isMattermostId(userId))
    throw new TypeError("Invalid Mattermost team member address.");
  signal?.throwIfAborted();
  try {
    const reply = await teams.getTeamMemberRaw({ teamId, userId }, { signal });
    if (reply.raw.status !== 200) {
      await reply.raw.body?.cancel();
      throw new TypeError(
        "Mattermost did not confirm the requested team member.",
      );
    }
    const member = await reply.value();
    signal?.throwIfAborted();
    if (member?.teamId !== teamId || member.userId !== userId)
      throw new TypeError("Mattermost returned a different team member.");
    const role = teamMemberRole(member);
    if (!role) return { kind: "absent" } as const;
    if (role.kind === "hidden") return role;
    return {
      kind: "member",
      admin: role.schemeAdmin,
      guest: role.schemeGuest,
    } as const;
  } catch (error) {
    if (error === signal?.reason || !(error instanceof ResponseError))
      throw error;
    if (signal?.aborted || error.response.status !== 404) {
      await releaseErrorBody(error);
      signal?.throwIfAborted();
      throw error;
    }
    const refusal = await readMutationRefusal(error.response);
    signal?.throwIfAborted();
    if (refusal?.code === "app.team.get_member.missing.app_error")
      return { kind: "absent" } as const;
    throw error;
  }
}

async function confirmedTeamRole(
  teams: TeamsApi,
  address: Address,
  admin: boolean,
  signal?: AbortSignal,
) {
  const reply = await teams.updateTeamMemberSchemeRolesRaw(
    {
      ...address,
      updateTeamMemberSchemeRolesRequest: {
        schemeUser: true,
        schemeAdmin: admin,
      },
    },
    { signal },
  );
  const receipt = await reply.value();
  return reply.raw.status === 200 && receipt?.status === "OK";
}

export async function changeTeamMember(
  teams: TeamsApi,
  accountId: string,
  { teamId, userId }: Address,
  action: TeamMemberAction,
  signal?: AbortSignal,
) {
  if (
    !isMattermostId(accountId) ||
    !isMattermostId(teamId) ||
    !isMattermostId(userId) ||
    accountId === userId ||
    !(
      action.kind === "remove" ||
      (action.kind === "role" && typeof action.admin === "boolean")
    )
  ) {
    throw new TypeError("Invalid Mattermost team member change.");
  }
  signal?.throwIfAborted();
  const address = { teamId, userId };
  try {
    const applied =
      action.kind === "role"
        ? await confirmedTeamRole(teams, address, action.admin, signal)
        : await confirmedTeamRemoval(teams, address, signal);
    signal?.throwIfAborted();
    return applied
      ? ({ kind: "applied" } as const)
      : ({ kind: "unconfirmed" } as const);
  } catch (error) {
    signal?.throwIfAborted();
    const outcome = await mutationFailure(error);
    signal?.throwIfAborted();
    if (
      action.kind === "remove" &&
      outcome.kind === "refused" &&
      outcome.refusal.status === 404 &&
      outcome.refusal.code === "app.user.missing_account.const"
    ) {
      // Mattermost may report this lookup error after committing the removal.
      return { kind: "unconfirmed" } as const;
    }
    return outcome;
  }
}
