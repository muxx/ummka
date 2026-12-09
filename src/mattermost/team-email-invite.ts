import { ResponseError, type TeamsApi } from "../../vendor/mattermost/index.js";
import { isMattermostId } from "./model-fields.ts";
import { mutationFailure, readMutationRefusal } from "./mutation-error.ts";

export function teamInviteEmail(value: string) {
  const email = value.trim().toLowerCase();
  return /^[^\s,@<>]+@[^\s,@<>]+$/u.test(email) ? email : null;
}

type EmailResult = "accepted" | "refused" | "unconfirmed";

export async function inviteTeamEmails(
  teams: TeamsApi,
  teamId: string,
  addresses: readonly string[],
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const requested = new Set<string>();
  if (!isMattermostId(teamId) || !addresses.length)
    throw new TypeError("Invalid team email invitation.");
  for (const address of addresses) {
    const email = teamInviteEmail(address);
    if (!email || requested.has(email))
      throw new TypeError("Invalid or repeated invitation address.");
    requested.add(email);
  }
  try {
    const reply = await teams.inviteUsersToTeamRaw(
      {
        teamId,
        graceful: true,
        inviteUsersToTeamRequest: { emails: [...requested] },
      },
      { signal },
    );
    if (reply.raw.status !== 200) {
      void reply.raw.body?.cancel().catch(() => {});
      return { kind: "unconfirmed" } as const;
    }
    const rows = await reply.value();
    signal.throwIfAborted();
    if (!Array.isArray(rows) || rows.length !== requested.size)
      return { kind: "unconfirmed" } as const;
    const results = new Map<string, EmailResult>();
    for (const row of rows) {
      const email =
        typeof row?.email === "string" && teamInviteEmail(row.email);
      if (!email || !requested.has(email) || results.has(email))
        return { kind: "unconfirmed" } as const;
      const code = row.error?.id;
      const denied =
        row.error?.statusCode === 400 &&
        (code === "api.team.invite_members.invalid_email.app_error" ||
          code === "api.team.invite_members.account_deactivated.app_error");
      // A null error is an acceptance receipt even when SMTP was skipped.
      results.set(
        email,
        row.error === null ? "accepted" : denied ? "refused" : "unconfirmed",
      );
    }
    return { kind: "results", results } as const;
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof ResponseError && error.response.status === 501) {
      const refusal = await readMutationRefusal(error.response);
      signal.throwIfAborted();
      return refusal?.code === "api.team.invite_members.disabled.app_error"
        ? ({ kind: "disabled" } as const)
        : ({ kind: "unconfirmed" } as const);
    }
    const result = await mutationFailure(error);
    signal.throwIfAborted();
    // The endpoint may fail while scheduling a reminder after sending the mail.
    if (result.kind === "refused") {
      const { status, code } = result.refusal;
      if (
        (status === 403 && code === "api.context.permissions.app_error") ||
        (status === 404 &&
          code === "app.team.get_by_invite_id.finding.app_error") ||
        (status === 413 && code === "app.email.rate_limit_exceeded.app_error")
      )
        return result;
      return { kind: "unconfirmed" } as const;
    }
    return result;
  }
}
