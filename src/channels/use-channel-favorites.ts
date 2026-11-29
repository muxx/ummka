import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { ResponseError } from "../../vendor/mattermost/index.js";
import type { EntryLanguage } from "../entry/language.ts";
import { directoryProblem } from "../mattermost/account-directory-error.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import { channelFavoriteCopy } from "./channel-favorite-copy.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

type Connection = Pick<
  WorkspaceConnection,
  | "moveSidebarChannels"
  | "readManagedChannelCategories"
  | "readTeamSidebar"
  | "refreshTeamSidebar"
>;
type Managed = Awaited<ReturnType<Connection["readManagedChannelCategories"]>>;
type Cause = "network" | "server" | "unavailable";
type Operation = {
  step: "writing" | "checking" | "unknown";
  before: boolean;
  desired: boolean;
};
type Owner = {
  connection: Connection;
  teamId: string;
  controller: AbortController | null;
  managed: Managed | null;
  reading: boolean;
  issue: Cause | null;
  operations: Map<string, Operation>;
  catalog: Promise<unknown>;
};

export type FavoriteControl = {
  label: string;
  title: string;
  detail?: string;
  busy?: boolean;
  disabled?: boolean;
  waiting?: boolean;
  pressed?: boolean | "mixed";
  filled?: boolean;
  activate: () => void;
};

function categoryFor(channel: string, snapshot: TeamSidebar | null) {
  return snapshot?.data.categories.find(
    (item) => item.kind !== "managed" && item.channelIds.includes(channel),
  );
}

export function useChannelFavorites({
  connection,
  teamId,
  online,
  snapshot,
  catalogUnavailable,
  confirmedCatalog,
  language,
  publish,
  sessionIssue,
}: {
  connection: Connection;
  teamId: string;
  online: boolean;
  snapshot: TeamSidebar | null;
  catalogUnavailable: boolean;
  confirmedCatalog: TeamSidebar | null;
  language: EntryLanguage;
  publish: (sidebar: TeamSidebar) => void;
  sessionIssue: (issue: "session" | "unauthorized") => void;
}) {
  const text = channelFavoriteCopy[language];
  const { memberships, destinations, managedRows } = useMemo(() => {
    const memberships = new Map<string, string>();
    const destinations = new Map<string, string>();
    const managedRows = new Set<string>();
    for (const row of snapshot?.data.categories ?? []) {
      if (row.kind === "managed") {
        for (const channel of row.channelIds) managedRows.add(channel);
      } else {
        destinations.set(row.kind, row.id);
        for (const channel of row.channelIds)
          memberships.set(channel, row.kind);
      }
    }
    return { memberships, destinations, managedRows };
  }, [snapshot?.data.categories]);
  const owner = useMemo<Owner>(
    () => ({
      connection,
      teamId,
      controller: null,
      managed: null,
      reading: false,
      issue: null,
      operations: new Map(),
      catalog: Promise.resolve(),
    }),
    [connection, teamId],
  );
  const [, repaint] = useReducer((n: number) => n + 1, 0);
  const current = useRef({ publish, sessionIssue, online, text });
  useLayoutEffect(() => {
    current.current = { publish, sessionIssue, online, text };
  });
  const [notice, setNotice] = useState<{
    owner: Owner;
    text: string;
    success: boolean;
    shown: boolean;
    sequence: number;
  } | null>(null);
  useEffect(() => {
    if (!notice?.shown) return;
    const timer = window.setTimeout(
      () =>
        setNotice((current) =>
          current === notice ? { ...notice, shown: false } : current,
        ),
      2600,
    );
    return () => window.clearTimeout(timer);
  }, [notice]);
  const notify = useCallback(
    (message: string, success = false) => {
      setNotice((previous) => ({
        owner,
        text: message,
        success,
        shown: true,
        sequence: (previous?.sequence ?? 0) + 1,
      }));
    },
    [owner],
  );

  useLayoutEffect(() => {
    const controller = new AbortController();
    owner.controller = controller;
    return () => {
      controller.abort();
      owner.controller = null;
      owner.reading = false;
      owner.operations.clear();
    };
  }, [owner]);

  const consume = useCallback((error: unknown, signal: AbortSignal) => {
    if (signal.aborted) {
      if (error instanceof ResponseError) directoryProblem(error);
      return "closed";
    }
    const issue = directoryProblem(error);
    if (issue === "session" || issue === "unauthorized") {
      current.current.sessionIssue(issue);
      return "closed";
    }
    return issue.issue === "network" || issue.issue === "server"
      ? issue.issue
      : "unavailable";
  }, []);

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
    void owner.connection
      .readManagedChannelCategories(owner.teamId, signal)
      .then(
        (managed) => {
          if (signal.aborted) return;
          owner.reading = false;
          owner.managed = managed;
          owner.issue = null;
          repaint();
        },
        (error) => {
          const issue = consume(error, signal);
          if (signal.aborted) return;
          owner.reading = false;
          if (issue !== "closed") {
            owner.issue = issue;
            repaint();
          }
        },
      );
  }, [owner, online, consume]);
  useEffect(() => {
    readAssignments();
  }, [readAssignments]);

  useLayoutEffect(() => {
    if (!confirmedCatalog) return;
    // Reconnection can publish the result through the ordinary sidebar read.
    // Settle only a change actually present in that catalog.
    for (const [channel, op] of owner.operations) {
      if (op.step !== "unknown") continue;
      const saved = categoryFor(channel, confirmedCatalog);
      if (!saved || (saved.kind === "favorites") === op.before) continue;
      owner.operations.delete(channel);
      const t = current.current.text;
      notify(op.desired ? t.added : t.removed, true);
      repaint();
    }
  }, [owner, confirmedCatalog, notify]);

  function isManaged(channel: string) {
    return (
      (owner.managed?.kind === "available" &&
        owner.managed.assignments.has(channel)) ||
      managedRows.has(channel)
    );
  }

  // A second channel may finish a write while the previous read is in flight.
  // Start each confirmation after its write and after the preceding catalog read.
  function refreshCatalog(signal: AbortSignal) {
    const work = owner.catalog.then(async () => {
      signal.throwIfAborted();
      if (!(await connection.refreshTeamSidebar(teamId, signal))) return null;
      const sidebar = await connection.readTeamSidebar(teamId);
      signal.throwIfAborted();
      if (sidebar) current.current.publish(sidebar);
      return sidebar;
    });
    owner.catalog = work.then(
      () => {},
      () => {},
    );
    return work;
  }

  async function verify(channel: string, op: Operation, signal: AbortSignal) {
    try {
      if (!current.current.online)
        throw new TypeError("No connection.", { cause: "network" });
      const sidebar = await refreshCatalog(signal);
      signal.throwIfAborted();
      const category = categoryFor(channel, sidebar);
      if (
        sidebar?.data.channels.some(
          (room) => room.id === channel && room.deleteAt === 0,
        ) &&
        category
      ) {
        owner.operations.delete(channel);
        repaint();
        const favorite = category.kind === "favorites";
        const t = current.current.text;
        if (favorite === op.desired)
          notify(favorite ? t.added : t.removed, true);
        else notify(op.desired ? t.notAdded : t.notRemoved);
        return;
      }
    } catch (error) {
      if (consume(error, signal) === "closed") return;
    }
    op.step = "unknown";
    repaint();
    notify(current.current.text.unknown);
  }

  async function write(
    channel: string,
    target: string,
    op: Operation,
    signal: AbortSignal,
  ) {
    try {
      await connection.moveSidebarChannels(
        teamId,
        target,
        [channel],
        "menu",
        signal,
      );
    } catch (error) {
      const status =
        error instanceof ResponseError ? error.response.status : null;
      const issue = consume(error, signal);
      if (issue === "closed") return;
      if (status !== null && status >= 400 && status < 500 && status !== 408) {
        if (status === 403 && owner.managed?.kind === "available") {
          try {
            const assignments = await connection.readManagedChannelCategories(
              teamId,
              signal,
            );
            signal.throwIfAborted();
            owner.managed = assignments;
          } catch (error) {
            if (consume(error, signal) === "closed") return;
          }
        }
        owner.operations.delete(channel);
        repaint();
        const t = current.current.text;
        notify(
          isManaged(channel) ? t.managed : t.rejected(op.desired, t.server),
        );
        return;
      }
      op.step = "checking";
      repaint();
      notify(current.current.text.lost);
      await verify(channel, op, signal);
      return;
    }
    if (!signal.aborted) await verify(channel, op, signal);
  }

  function action(
    channel: string,
    kind: string,
    archived: boolean,
  ): FavoriteControl | undefined {
    if (archived || !["O", "P", "D", "G"].includes(kind)) return;
    const category = memberships.get(channel);
    const favorite = category === "favorites";
    const op = owner.operations.get(channel);
    const simple = favorite ? text.remove : text.add;
    const title = !favorite && language === "ru" ? text.addStar : simple;
    const ordinary =
      kind === "D" || kind === "G" ? "direct_messages" : "channels";
    const destination = destinations.get(favorite ? ordinary : "favorites");
    const status = presentation();
    function presentation(): Omit<FavoriteControl, "activate"> {
      if (op?.step === "unknown")
        return {
          label: text.checkMenu,
          title: text.checkStar,
          pressed: "mixed",
          filled: op.before,
        };
      if (op) {
        const label =
          op.step === "checking"
            ? text.checking
            : op.desired
              ? text.adding
              : text.removing;
        return {
          label,
          title: label,
          disabled: true,
          busy: true,
          pressed: op.before,
        };
      }
      if (owner.managed && !catalogUnavailable && isManaged(channel))
        return {
          label: simple,
          title: text.managed,
          detail: text.managed,
          disabled: true,
        };
      if (!owner.managed || !category || !destination || catalogUnavailable) {
        const cause =
          owner.issue ?? (catalogUnavailable ? "unavailable" : null);
        const label = cause ? text.failed(text[cause]) : text.loading;
        return {
          label,
          title: label,
          disabled: true,
          waiting: true,
          pressed: owner.managed && category ? favorite : undefined,
        };
      }
      return { label: simple, title, pressed: favorite };
    }
    return {
      ...status,
      activate() {
        const signal = owner.controller?.signal;
        if (status.disabled || !signal || signal.aborted) return;
        const previous = owner.operations.get(channel);
        if (previous?.step === "unknown") {
          previous.step = "checking";
          repaint();
          void verify(channel, previous, signal);
        } else if (!previous && destination) {
          if (!current.current.online) {
            const t = current.current.text;
            notify(t.rejected(!favorite, t.network));
            return;
          }
          const next: Operation = {
            step: "writing",
            before: favorite,
            desired: !favorite,
          };
          owner.operations.set(channel, next);
          repaint();
          void write(channel, destination, next, signal);
        }
      },
    };
  }
  return {
    action,
    openMenu: readAssignments,
    notice: notice?.owner === owner ? notice : null,
  };
}
