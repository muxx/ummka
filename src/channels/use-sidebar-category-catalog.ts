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
import { directoryProblem } from "../mattermost/account-directory-error.ts";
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
  catalog: Promise<unknown>;
};

export function useSidebarCategoryCatalog({
  connection,
  teamId,
  online,
  snapshot,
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
  unavailable: boolean;
  access: { readonly revision: number };
  publish: (sidebar: TeamSidebar) => void;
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
      catalog: Promise.resolve(),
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
  function refresh(
    signal: AbortSignal,
    accept: (sidebar: TeamSidebar) => boolean = () => true,
    expected?: ExpectedChannelMembership,
  ) {
    const revision = access.revision;
    const work = owner.catalog.then(async () => {
      signal.throwIfAborted();
      if (revision !== access.revision) return null;
      const refreshed = expected
        ? await connection.refreshTeamSidebar(teamId, signal, expected)
        : await connection.refreshTeamSidebar(teamId, signal);
      if (!refreshed) return null;
      const sidebar = await connection.readTeamSidebar(teamId);
      signal.throwIfAborted();
      if (revision !== access.revision) return null;
      if (sidebar && accept(sidebar)) current.current.publish(sidebar);
      return sidebar;
    });
    owner.catalog = work.then(
      () => {},
      () => {},
    );
    return work;
  }
  return {
    scope: owner,
    movement,
    assignmentsKnown: owner.managed !== null,
    readAssignments,
    recheckAssignments,
    refresh,
    failure,
    isManaged,
  };
}

export type SidebarCategoryCatalog = ReturnType<
  typeof useSidebarCategoryCatalog
>;
