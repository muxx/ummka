import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { openPostCollection } from "../channels/post-collection.ts";
import { openResultTraversal } from "../channels/result-traversal.ts";
import type { SearchInput } from "../channels/SearchDialog.tsx";
import {
  type openSearchResults,
  searchRowsDenied,
  searchRowsUnauthorized,
} from "../channels/search-results-session.ts";
import type { TimelinePlace } from "../channels/timeline-viewport.ts";
import type { WorkspaceConnection } from "../channels/use-workspace-read.ts";
import { workspaceFailure } from "../channels/workspace-data.ts";
import type { JoinedTeam, JoinedTeams } from "../mattermost/joined-teams.ts";

type Search = ReturnType<typeof openSearchResults>;
type Collection = ReturnType<typeof openPostCollection>;
export type ResultSource =
  | {
      kind: "search";
      model: Search;
      query: SearchInput;
      tab: SearchInput["kind"];
      policy: string;
      reading: TimelinePlace | null;
    }
  | {
      kind: "saved" | "pins";
      model: Collection;
      title?: string;
      reading: TimelinePlace | null;
    };
type Traversal = ReturnType<typeof openResultTraversal<ResultSource>>;
type Open = Parameters<Traversal["open"]>[1];
export type ResultStepFailure =
  | "unavailable"
  | "deleted"
  | "unattached"
  | "failed";
type Step = {
  direction: -1 | 1;
  number: number;
  control: AbortController;
  failure?: ResultStepFailure;
};
type RetainedSearch = { model: Search; stopWatching: () => void };
type Activity = {
  source: ResultSource;
  initial: string;
  originTeam: JoinedTeam;
  life: AbortController;
  traversal: Traversal;
  detached?: RetainedSearch;
  confirmed?: true;
  returning?: true;
  step?: Step;
};
type Transfer = NonNullable<Awaited<ReturnType<Traversal["takeOrigin"]>>> & {
  initial: string;
  index: number;
};
type SelectTeam = (
  team: JoinedTeam,
  signal: AbortSignal,
  onAccepted: () => void,
  selection: { channelId: string | null; fromTeam?: string },
) => Promise<boolean>;
const empty = () => null;
const subscribeToNothing = () => () => {};

export function useResultBrowser(
  connection: WorkspaceConnection | null,
  directory: JoinedTeams | null,
  selectTeam: SelectTeam,
  clearDestination: () => void,
  report: (origin: HTMLElement) => void,
  sessionIssue: (reason: "session" | "unauthorized") => void,
) {
  const owner = useRef<Activity | null>(null);
  const transfer = useRef<{
    ticket: Transfer;
    detached?: RetainedSearch;
  } | null>(null);
  const [activity, show] = useState<Activity | null>(null);
  const [handoff, offer] = useState<Transfer | null>(null);
  const [attempt, setAttempt] = useState<Step | null>(null);
  const [revocation, setRevocation] = useState<{
    team?: string;
    row?: boolean;
    focus: boolean;
  } | null>(null);
  const dismissRevocation = useCallback(() => setRevocation(null), []);
  const position = useSyncExternalStore(
    activity?.traversal.subscribe ?? subscribeToNothing,
    activity?.traversal.getSnapshot ?? empty,
  );
  const stop = useCallback(() => {
    const active = owner.current;
    const pending = transfer.current;
    owner.current = null;
    transfer.current = null;
    active?.life.abort();
    active?.step?.control.abort();
    for (const search of [active?.detached, pending?.detached]) {
      search?.stopWatching();
      search?.model.close();
    }
    if (active) show(null);
    if (pending) offer(null);
    setAttempt(null);
    setRevocation(null);
  }, []);
  const revoke = useCallback(
    (team?: JoinedTeam, row = false) => {
      const focus =
        owner.current?.returning === true ||
        Boolean(document.activeElement?.closest(".result-traversal"));
      stop();
      setRevocation({ team: team?.displayName || team?.name, row, focus });
    },
    [stop],
  );
  useLayoutEffect(() => {
    if (connection) return stop;
  }, [connection, stop]);
  useLayoutEffect(() => {
    if (
      position ||
      !activity?.confirmed ||
      activity.returning ||
      owner.current !== activity
    )
      return;
    const source = activity.source;
    if (source.kind === "search") {
      const snapshot = source.model.getSnapshot();
      const tab = snapshot[source.tab];
      if (snapshot.selected === source.tab && tab.status === "ready") {
        revoke(undefined, true);
        return;
      }
      if (searchRowsDenied(tab.error) && !searchRowsUnauthorized(tab.error)) {
        revoke();
        return;
      }
    }
    stop();
  }, [activity, position, revoke, stop]);
  useLayoutEffect(() => {
    const active = owner.current;
    if (!directory || active?.source.kind !== "search" || !position) return;
    if (!directory.teams.some(({ id }) => id === active.originTeam.id)) {
      revoke(active.originTeam);
      return;
    }
    const scope = active.source.query.scope;
    if (scope && !directory.teams.some(({ id }) => id === scope.id)) revoke();
  }, [directory, position, revoke]);

  const releaseSearch = useCallback(
    (model: Search) => {
      const active = owner.current;
      const pending = transfer.current;
      const holder =
        active?.source.model === model
          ? active
          : pending?.ticket.source.model === model
            ? pending
            : null;
      if (!holder) {
        model.close();
        return;
      }
      if (holder.detached) return;
      function inspect() {
        const snapshot = model.getSnapshot();
        if (searchRowsUnauthorized(snapshot[snapshot.selected].error))
          sessionIssue("unauthorized");
      }
      holder.detached = { model, stopWatching: model.subscribe(inspect) };
      inspect();
    },
    [sessionIssue],
  );
  const accept = useCallback((ticket: Transfer) => {
    if (transfer.current?.ticket !== ticket) return false;
    transfer.current.detached?.stopWatching();
    transfer.current = null;
    offer(null);
    return true;
  }, []);
  const cancelOpening = useCallback(() => {
    const active = owner.current;
    if (active && !active.traversal.getSnapshot()) stop();
  }, [stop]);

  async function start(
    source: ResultSource,
    rowId: string,
    channelId: string | null,
    scroll: number,
    open: Open,
  ) {
    const originTeam = directory?.teams.find(
      ({ id }) => id === directory.selectedTeam,
    );
    if (!connection || !originTeam) return;
    const active = owner.current;
    if (
      active &&
      active.source.model === source.model &&
      (active.traversal.getSnapshot() || active.initial === rowId)
    )
      return;
    stop();
    const life = new AbortController();
    const traversal = openResultTraversal(
      source,
      {
        rid: connection.rid,
        teamId: originTeam.id,
        channelId: channelId ?? "",
        scroll,
      },
      life.signal,
    );
    const opening: Activity = {
      source,
      initial: rowId,
      originTeam,
      life,
      traversal,
    };
    owner.current = opening;
    show(opening);
    try {
      if (await traversal.open(rowId, open)) opening.confirmed = true;
    } finally {
      if (owner.current === opening && !traversal.getSnapshot()) stop();
    }
  }

  async function back(origin: HTMLElement) {
    const active = owner.current;
    const fromTeam = directory?.selectedTeam;
    const current = active?.traversal.getSnapshot();
    if (
      !connection ||
      !fromTeam ||
      !active ||
      !current ||
      current.pending ||
      active.returning
    )
      return;
    setAttempt(null);
    active.returning = true;
    let leftOriginTeam = false;
    try {
      const ticket = await active.traversal.takeOrigin(
        connection.rid,
        async (teamId, originChannel, signal) => {
          const crossTeam = teamId !== fromTeam;
          if (crossTeam && !(await connection.refreshJoinedTeams(signal)))
            throw Error("Team refresh superseded");
          const teams = await connection.readJoinedTeams();
          signal.throwIfAborted();
          const team = teams?.teams.find(({ id }) => id === teamId);
          leftOriginTeam = Boolean(teams && !team);
          if (!team || teams?.selectedTeam !== fromTeam) return false;
          const scope =
            active.source.kind === "search" && active.source.query.scope;
          if (scope && !teams.teams.some(({ id }) => id === scope.id))
            return false;
          if (originChannel) {
            if (
              crossTeam &&
              !(await connection.refreshTeamSidebar(teamId, signal))
            )
              throw Error("Channel refresh superseded");
            const sidebar = await connection.readTeamSidebar(teamId);
            signal.throwIfAborted();
            if (!sidebar?.data.channels.some(({ id }) => id === originChannel))
              return false;
          }
          if (
            !(await selectTeam(team, signal, () => {}, {
              channelId: originChannel || null,
              fromTeam,
            }))
          )
            throw Error("Origin selection failed");
          return true;
        },
      );
      if (owner.current !== active) return;
      if (!ticket) {
        if (!active.traversal.getSnapshot()) {
          revoke(leftOriginTeam ? active.originTeam : undefined);
        }
        return;
      }
      const handoff = {
        ...ticket,
        initial: active.initial,
        index: current.number - 1,
      };
      transfer.current = { ticket: handoff, detached: active.detached };
      owner.current = null;
      active.life.abort();
      show(null);
      offer(handoff);
      clearDestination();
    } catch (error) {
      if (active.life.signal.aborted) return;
      const failure = workspaceFailure(error, "network");
      if (failure === "session" || failure === "unauthorized") {
        stop();
        sessionIssue(failure);
      } else if (failure === "forbidden") {
        revoke();
      } else report(origin);
    } finally {
      delete active.returning;
    }
  }

  function cancelStep() {
    owner.current?.step?.control.abort();
  }
  async function step(
    direction: -1 | 1,
    open: (
      target: Parameters<Open>[0],
      signal: AbortSignal,
      refuse: (reason: ResultStepFailure) => void,
    ) => Promise<boolean>,
  ) {
    const active = owner.current;
    const current = active?.traversal.getSnapshot();
    if (
      !active ||
      !current ||
      current.pending ||
      (direction < 0 ? !current.canGoBack : !current.canGoForward)
    )
      return false;
    const action = {
      direction,
      number: current.number + direction,
      control: new AbortController(),
    };
    active.step = action;
    setAttempt(action);
    try {
      return await active.traversal.step(direction, (target, signal) => {
        const ownedSignal = AbortSignal.any([signal, action.control.signal]);
        return open(target, ownedSignal, (failure) => {
          if (owner.current === active && !ownedSignal.aborted)
            setAttempt({ ...action, failure });
        });
      });
    } finally {
      if (active.step === action) delete active.step;
      setAttempt((visible) => (visible === action ? null : visible));
    }
  }

  return {
    source: activity?.source ?? null,
    position,
    handoff,
    releaseSearch,
    accept,
    cancelOpening,
    cancelStep,
    start,
    back,
    stop,
    revoke,
    revocation,
    dismissRevocation,
    attempt,
    step,
  };
}
