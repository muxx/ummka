import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
} from "react";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { TeamCategoryReadDenied } from "../mattermost/account-category-edits.ts";
import {
  directoryProblem,
  releaseErrorBody,
} from "../mattermost/account-directory-error.ts";
import type { ExpectedChannelMembership } from "../mattermost/own-channel-membership.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

type Connection = Pick<
  WorkspaceConnection,
  "readManagedChannelCategories" | "readTeamSidebar" | "refreshTeamSidebar"
>;
type Managed = Awaited<ReturnType<Connection["readManagedChannelCategories"]>>;
type Cause = "network" | "server" | "unavailable";
type Owner = {
  connection: Connection;
  teamId: string;
  controller: AbortController | null;
  managed: Managed | null;
  reading: boolean;
  issue: Cause | null;
};

// A signed action owns its readback through publication. A passive check waits
// for existing actions and yields its SQLite reservation when a new one starts.
export function createSidebarReadQueue() {
  let actions = Promise.resolve();
  let checks = Promise.resolve();
  let idle = new AbortController();
  function release<T>(result: Promise<T>) {
    return result.then(
      () => {},
      () => {},
    );
  }
  function action<T>(
    signal: AbortSignal,
    read: (active: AbortSignal) => Promise<T>,
  ) {
    const result = actions.then(() => {
      signal.throwIfAborted();
      return read(signal);
    });
    actions = release(result);
    idle.abort();
    idle = new AbortController();
    return result;
  }
  function passive<T>(
    signal: AbortSignal,
    read: (active: AbortSignal) => Promise<T>,
  ) {
    const result = checks.then(async () => {
      for (;;) {
        signal.throwIfAborted();
        const turn = idle.signal;
        await actions;
        if (turn.aborted) continue;
        const active = AbortSignal.any([signal, turn]);
        try {
          active.throwIfAborted();
          const value = await read(active);
          if (!turn.aborted) return value;
        } catch (error) {
          if (!turn.aborted) throw error;
          if (error instanceof ResponseError) releaseErrorBody(error);
        }
      }
    });
    checks = release(result);
    return result;
  }
  return { action, passive };
}

export function useSidebarCategoryCatalog({
  connection,
  teamId,
  online,
  snapshot,
  orderRead,
  beginRead,
  unavailable,
  access,
  publish,
  deny,
  sessionIssue,
}: {
  connection: Connection;
  teamId: string;
  online: boolean;
  snapshot: TeamSidebar | null;
  beginRead: () => number;
  orderRead: ReturnType<typeof createSidebarReadQueue>;
  unavailable: boolean;
  access: { readonly revision: number };
  publish: (sidebar: TeamSidebar, confirmation: number) => void;
  deny: () => void;
  sessionIssue: (issue: "session" | "unauthorized") => void;
}) {
  const owner = useMemo<Owner>(
    () => ({
      connection,
      teamId,
      controller: null,
      managed: null,
      reading: false,
      issue: null,
    }),
    [connection, teamId],
  );
  const [, repaint] = useReducer((n: number) => n + 1, 0);
  const current = useRef({ publish, deny, sessionIssue });
  useLayoutEffect(() => {
    current.current = { publish, deny, sessionIssue };
  });

  useLayoutEffect(() => {
    const controller = new AbortController();
    owner.controller = controller;
    return () => {
      controller.abort();
      owner.controller = null;
      owner.reading = false;
    };
  }, [owner]);

  const failure = useCallback(
    (error: unknown, signal: AbortSignal, reading = false) => {
      if (signal.aborted) {
        if (error instanceof ResponseError) directoryProblem(error);
        return "closed";
      }
      const issue = directoryProblem(error);
      if (issue === "session" || issue === "unauthorized") {
        current.current.sessionIssue(issue);
        return "closed";
      }
      if (
        (reading ||
          (error instanceof TeamCategoryReadDenied &&
            error.teamId === teamId)) &&
        error instanceof ResponseError &&
        [403, 404].includes(error.response.status)
      ) {
        current.current.deny();
        return "closed";
      }
      return issue.issue === "network" || issue.issue === "server"
        ? issue.issue
        : "unavailable";
    },
    [teamId],
  );

  const readAssignments = useCallback(() => {
    const signal = owner.controller?.signal;
    if (!signal || owner.reading || owner.managed) return;
    if (!online) {
      if (!owner.issue) {
        owner.issue = "network";
        repaint();
      }
      return;
    }
    owner.reading = true;
    void connection.readManagedChannelCategories(teamId, signal).then(
      (managed) => {
        if (signal.aborted) return;
        owner.reading = false;
        owner.managed = managed;
        owner.issue = null;
        repaint();
      },
      (error) => {
        const issue = failure(error, signal);
        if (signal.aborted) return;
        owner.reading = false;
        if (issue !== "closed") {
          owner.issue = issue;
          repaint();
        }
      },
    );
  }, [connection, teamId, owner, online, failure]);
  useEffect(() => {
    readAssignments();
  }, [readAssignments]);

  const managedRows = useMemo(
    () =>
      new Set(
        snapshot?.data.categories
          .filter((row) => row.kind === "managed")
          .flatMap((row) => row.channelIds),
      ),
    [snapshot?.data.categories],
  );
  function isManaged(channel: string) {
    return (
      managedRows.has(channel) ||
      (owner.managed?.kind === "available" &&
        owner.managed.assignments.has(channel))
    );
  }
  function movement(channelIds: readonly string[]) {
    if (!unavailable && owner.managed && channelIds.some(isManaged))
      return "managed";
    if (unavailable) return owner.issue ?? "unavailable";
    return owner.managed ? "allowed" : (owner.issue ?? "loading");
  }
  async function recheckAssignments(signal: AbortSignal) {
    if (owner.managed?.kind !== "available") return true;
    try {
      const assignments = await connection.readManagedChannelCategories(
        teamId,
        signal,
      );
      signal.throwIfAborted();
      owner.managed = assignments;
      repaint();
      return true;
    } catch (error) {
      return failure(error, signal) !== "closed";
    }
  }

  // Favorites and category writes use the same active catalog. Order their reads
  // so a later write cannot lose its readback to the preceding generation.
  function readCatalog(
    kind: "action" | "passive",
    owner: AbortSignal,
    accept: (sidebar: TeamSidebar) => boolean = () => true,
    expected?: ExpectedChannelMembership,
  ) {
    const revision = access.revision;
    return orderRead[kind](owner, async (signal) => {
      signal.throwIfAborted();
      if (revision !== access.revision) return null;
      const confirmation = beginRead();
      const refreshed = expected
        ? await connection.refreshTeamSidebar(teamId, signal, expected)
        : await connection.refreshTeamSidebar(teamId, signal);
      signal.throwIfAborted();
      if (!refreshed) return null;
      const sidebar = await connection.readTeamSidebar(teamId);
      signal.throwIfAborted();
      if (revision !== access.revision) return null;
      if (sidebar && accept(sidebar))
        current.current.publish(sidebar, confirmation);
      return sidebar;
    });
  }
  return {
    scope: owner,
    movement,
    assignmentsKnown: owner.managed !== null,
    readAssignments,
    recheckAssignments,
    refresh(
      signal: AbortSignal,
      accept?: (sidebar: TeamSidebar) => boolean,
      expected?: ExpectedChannelMembership,
    ) {
      return readCatalog("action", signal, accept, expected);
    },
    reconcile(signal: AbortSignal) {
      return readCatalog("passive", signal);
    },
    failure,
    isManaged,
  };
}

export type SidebarCategoryCatalog = ReturnType<
  typeof useSidebarCategoryCatalog
>;
