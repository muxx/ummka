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
type AccountInvites = {
  teams: Map<string, TeamInvites>;
  emailPolicy?: object;
  disabledEmailPolicy: object | undefined | null;
};
const pendingByAccount = new WeakMap<AbortSignal, AccountInvites>();

export function accountTeamInvites(lifetime: AbortSignal): AccountInvites {
  const existing = pendingByAccount.get(lifetime);
  if (existing) return existing;
  const account: AccountInvites = {
    teams: new Map(),
    disabledEmailPolicy: null,
  };
  if (lifetime.aborted) return account;
  pendingByAccount.set(lifetime, account);
  lifetime.addEventListener(
    "abort",
    () => {
      for (const state of account.teams.values()) {
        state.pending.clear();
        state.write = undefined;
      }
      pendingByAccount.delete(lifetime);
    },
    { once: true },
  );
  return account;
}

export function pendingTeamInvites(
  lifetime: AbortSignal,
  team: string,
): TeamInvites {
  const { teams } = accountTeamInvites(lifetime);
  let state = teams.get(team);
  if (!state) {
    state = { pending: new Map() };
    teams.set(team, state);
  }
  return state;
}
