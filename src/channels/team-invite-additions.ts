import type { WorkspaceConnection } from "./use-workspace-read.ts";

type Profile = Awaited<
  ReturnType<WorkspaceConnection["searchTeamMemberCandidates"]>
>[number];
type TeamInvites = {
  pending: Map<string, Profile>;
  write?: {
    recipients: ReadonlyMap<string, Profile>;
    receipt: ReturnType<WorkspaceConnection["addTeamMembers"]>;
  };
};
const pendingByAccount = new WeakMap<AbortSignal, Map<string, TeamInvites>>();

export function pendingTeamInvites(
  lifetime: AbortSignal,
  team: string,
): TeamInvites {
  if (lifetime.aborted) return { pending: new Map() };
  let teams = pendingByAccount.get(lifetime);
  if (!teams) {
    const account = new Map<string, TeamInvites>();
    pendingByAccount.set(lifetime, account);
    lifetime.addEventListener(
      "abort",
      () => {
        for (const state of account.values()) {
          state.pending.clear();
          state.write = undefined;
        }
        pendingByAccount.delete(lifetime);
      },
      { once: true },
    );
    teams = account;
  }
  let state = teams.get(team);
  if (!state) {
    state = { pending: new Map() };
    teams.set(team, state);
  }
  return state;
}
