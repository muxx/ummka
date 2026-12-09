import type { WorkspaceConnection } from "./use-workspace-read.ts";

type Profile = Awaited<
  ReturnType<WorkspaceConnection["searchTeamMemberCandidates"]>
>[number];
const pendingByAccount = new WeakMap<
  AbortSignal,
  Map<string, Map<string, Profile>>
>();

export function pendingTeamInvites(lifetime: AbortSignal, team: string) {
  if (lifetime.aborted) return new Map<string, Profile>();
  let teams = pendingByAccount.get(lifetime);
  if (!teams) {
    const account = new Map<string, Map<string, Profile>>();
    pendingByAccount.set(lifetime, account);
    lifetime.addEventListener(
      "abort",
      () => {
        for (const pending of account.values()) pending.clear();
        pendingByAccount.delete(lifetime);
      },
      { once: true },
    );
    teams = account;
  }
  let pending = teams.get(team);
  if (!pending) {
    pending = new Map();
    teams.set(team, pending);
  }
  return pending;
}
