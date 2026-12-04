import type { ResponseError } from "../../vendor/mattermost/index.js";
import type { JoinedTeams } from "./joined-teams.ts";
import type { ReadStateCheck } from "./native-rest.ts";
import { sidebarReadsFor } from "./sidebar-read-queue.ts";
import { personalReadReceipts, type TeamSidebar } from "./team-sidebar.ts";

export type ReadCatalogView = {
  begin: () => (snapshot: TeamSidebar) => void;
  denied: (error: ResponseError, signal: AbortSignal) => void;
};

// A mounted team can display this read. Switching teams only detaches its view.
export function reconcileTeamCatalog(
  account: {
    lifetime: AbortSignal;
    readJoinedTeams: () => Promise<JoinedTeams | null>;
    refreshTeamSidebar: (id: string, signal: AbortSignal) => Promise<boolean>;
    readTeamSidebar: (id: string) => Promise<TeamSidebar | null>;
  },
  id: string,
  delivery: AbortSignal,
  check: ReadStateCheck,
  publish: (receipts: ReturnType<typeof personalReadReceipts>) => void,
  viewFor?: (id: string) => ReadCatalogView | undefined,
) {
  return check(
    `team/${id}`,
    (signal) =>
      sidebarReadsFor(account.lifetime, id).passive(signal, async (current) => {
        const show = viewFor?.(id)?.begin();
        if (!(await account.refreshTeamSidebar(id, current))) {
          current.throwIfAborted();
          const joined = await account.readJoinedTeams();
          current.throwIfAborted();
          return !joined?.teams.some((team) => team.id === id);
        }
        const sidebar = await account.readTeamSidebar(id);
        current.throwIfAborted();
        if (sidebar) show?.(sidebar);
        publish(personalReadReceipts(sidebar));
      }),
    delivery,
    (error, signal) => viewFor?.(id)?.denied(error, signal),
  );
}
