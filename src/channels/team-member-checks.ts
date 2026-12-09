import type { TeamMemberAction } from "../mattermost/team-membership-write.ts";

const accounts = new WeakMap<
  AbortSignal,
  Map<string, Map<string, TeamMemberAction>>
>();

export function teamMemberChecksFor(lifetime: AbortSignal, teamId: string) {
  if (lifetime.aborted) return new Map<string, TeamMemberAction>();
  let teams = accounts.get(lifetime);
  if (!teams) {
    const account = new Map<string, Map<string, TeamMemberAction>>();
    accounts.set(lifetime, account);
    lifetime.addEventListener(
      "abort",
      () => {
        for (const checks of account.values()) checks.clear();
        accounts.delete(lifetime);
      },
      { once: true },
    );
    teams = account;
  }
  let checks = teams.get(teamId);
  if (!checks) {
    checks = new Map();
    teams.set(teamId, checks);
  }
  return checks;
}
