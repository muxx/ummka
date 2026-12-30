import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { PublishedEmojiAccount } from "../channels/PublishedCustomEmoji.tsx";
import {
  type MembershipReceipt,
  openPostNavigation,
} from "../channels/post-navigation.ts";
import {
  type PreparedConversation,
  prepareFocusedConversation,
} from "../channels/prepare-focused-conversation.ts";
import {
  createPublishedReadingHistory,
  type PublishedLinkLanding,
  type PublishedReadingOrigin,
} from "../channels/published-reading-history.ts";
import { threadHistoryAccount } from "../channels/read-saved-thread.ts";
import {
  type ChannelReturnScope,
  readReturnAccess,
  savedLinkReturn,
  watchChannelReturn,
} from "../channels/saved-link-return.ts";
import type { OpenThreadSession } from "../channels/ThreadPane.tsx";
import {
  openThreadReplyWindow,
  type ThreadHandoffFailure,
} from "../channels/thread-reply-window.ts";
import type { TimelineRequest } from "../channels/timeline-reader.ts";
import type { TimelinePlace } from "../channels/timeline-viewport.ts";
import type { WorkspaceConnection } from "../channels/use-workspace-read.ts";
import { workspaceFailure } from "../channels/workspace-data.ts";
import {
  readSelectedVisitSidebar,
  readVisit,
  readVisitSidebar,
  type WorkspaceVisit,
} from "../channels/workspace-visit.ts";
import { directoryProblem } from "../mattermost/account-directory-error.ts";
import type { JoinedTeam, JoinedTeams } from "../mattermost/joined-teams.ts";
import type { MembershipTarget } from "../mattermost/own-membership.ts";
import { refreshNavigationSidebar } from "../mattermost/sidebar-read-queue.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import {
  type DestinationChoice,
  type DestinationConsent,
  DestinationDialog,
  type DestinationModal,
} from "./DestinationDialog.tsx";
import type { EntryLanguage } from "./language.ts";
import {
  type AccessPrompt,
  PrivateChannelAccess,
} from "./PrivateChannelAccess.tsx";
import { openPrivateChannelAccess } from "./private-channel-access-flow.ts";
import {
  type ResultStepFailure,
  useResultBrowser,
} from "./use-result-browser.ts";

import type { SystemPostRequest } from "./use-system-permalink";

type SystemOrigin = { request: SystemPostRequest; chooseTeam: () => void };
type Source = Parameters<typeof openPostNavigation>[1] & {
  onAccepted?: () => void;
  fromDialog?: "switcher" | "files";
  fromActivity?: "list" | "step";
  result?: {
    refuse?: (reason: ResultStepFailure) => void;
    arrow?: -1 | 1;
  };
};
type PostNavigation = ReturnType<typeof openPostNavigation>;
type OpenedPost = Awaited<ReturnType<PostNavigation["open"]>>;
type Outcome = OpenedPost["target"];
export type SavedCollectionOrigin = {
  teamId: string;
  teamName: string;
  channelId: string | null;
  index: number;
  scroll: number;
  offset?: number;
  reading: TimelinePlace | null;
};
type SavedCollectionReturn = {
  rid: number;
  teamId: string;
  place?: Omit<SavedCollectionOrigin, "teamId" | "teamName"> & { id: string };
  unavailableChannel?: string;
};
export type MessageSelection = {
  verify?: () => Promise<boolean>;
  channelId: string | null;
  fromTeam?: string;
};
type Position = {
  request:
    | Extract<TimelineRequest, { kind: "focus" }>
    | (Extract<TimelineRequest, { kind: "latest" }> & {
        rid: number;
        teamId: string;
        channelId: string | null;
      });
  sidebar: TeamSidebar;
  membership: string;
  reopenConversation?: boolean;
  resultFile?: string;
  resultArrow?: -1 | 1;
  fromDialog?: boolean;
  system?: SystemPostRequest;
  onShown?: () => void;
  saved?: SavedCollectionOrigin;
  savedRevoked?: { name: string; focusPost: boolean };
  choosingChannel?: boolean;
  visit?: {
    surface?: WorkspaceVisit["surface"];
    saved?: WorkspaceVisit["saved"];
    directory?: WorkspaceVisit["directory"];
    thread?: WorkspaceVisit["thread"];
    inbox?: WorkspaceVisit["inbox"];
    reading: TimelinePlace | null;
    focusId?: string;
    restore?: Extract<TimelineRequest, { kind: "restore" }>;
    root: import("../mattermost/local-history.ts").LocalPost | null;
  };
  readingReturn?: {
    origin: PublishedReadingOrigin;
    fromHistory?: boolean;
    recover?: (reason?: ThreadHandoffFailure) => void;
    savedWindow?: Pick<
      ReturnType<typeof watchChannelReturn>,
      "takeThread" | "close"
    >;
    thread?: ReturnType<typeof openThreadReplyWindow>;
    threadRoot?: import("../mattermost/local-history.ts").LocalPost;
  };
};
type ReturnFailure = "offline" | "failed" | "unavailable";
type RestoreDestination = (notice: ReturnFailure) => void;
type ReadingNotice =
  | "skipped"
  | "noPrevious"
  | "busy"
  | "offline"
  | "failed"
  | PublishedLinkLanding;
const noReading = () => undefined;
const subscribeToNothing = () => () => {};
type Queue = <T>(work: () => Promise<T>) => Promise<T>;
type Modal = (AccessPrompt & { requestId: number }) | DestinationModal;
const copy = {
  en: {
    device: "Changes still need to be saved on this device.",
    missing: "It was deleted or you may not have access to its channel.",
    unavailable: "Message unavailable",
    archived: "This message is outside the available history.",
    unattached: "This file is no longer attached to a message.",
    failed: "Couldn’t open the message. Try again.",
    channelChanged: "The channel in this link has changed.",
    openChannel: "Open channel",
    openConversation: "Open conversation",
    savedReturnFailed: "Couldn’t return to saved messages. Try again.",
    resultsReturnFailed: "Couldn’t return to the results. Try again.",
    unconfirmed: "The server hasn’t confirmed membership.",
    forbidden: "The server refused access.",
    joinedTeam: "You joined the team.",
    joinedChannel: "You joined the channel.",
  },
  ru: {
    device: "Осталось сохранить изменение на этом устройстве.",
    missing: "Его удалили, или у вас нет доступа к каналу, где оно было.",
    unavailable: "Сообщение недоступно",
    archived: "Сообщение за границей доступной истории.",
    unattached: "Этот файл больше не прикреплён к сообщению.",
    failed: "Не удалось открыть сообщение. Попробуйте ещё раз.",
    channelChanged: "Теперь ссылка ведёт в другой канал.",
    openChannel: "Переход в канал",
    openConversation: "Переход в беседу",
    savedReturnFailed:
      "Не удалось вернуться к сохранённым. Попробуйте ещё раз.",
    resultsReturnFailed:
      "Не удалось вернуться к результатам. Попробуйте ещё раз.",
    unconfirmed: "Сервер не подтвердил вступление.",
    forbidden: "Сервер отказал в доступе.",
    joinedTeam: "Вы вступили в команду.",
    joinedChannel: "Вы вступили в канал.",
  },
};
export function membershipConfirmationText(
  joined: readonly MembershipReceipt[],
  language: EntryLanguage,
) {
  const text = copy[language];
  return joined
    .map(({ kind, name }) => {
      const generic = kind === "team" ? text.joinedTeam : text.joinedChannel;
      if (!name) return generic;
      return (
        generic.slice(0, -1) +
        (language === "ru" ? ` «${name}».` : ` “${name}”.`)
      );
    })
    .join(" ");
}
function failureMessage(target: Outcome, language: EntryLanguage) {
  const text = copy[language];
  switch (target.kind) {
    case "archived":
      return text.archived;
    case "unattachedFile":
      return text.unattached;
    case "membershipUnconfirmed":
      return text.unconfirmed;
    case "directFailed":
      return target.result.kind === "refused"
        ? target.result.refusal.message || text.forbidden
        : text.failed;
    case "membershipFailed":
      return target.result.kind === "refused"
        ? target.result.refusal.message || text.forbidden
        : text.unconfirmed;
    case "readFailed":
      return target.reason === "forbidden" ? text.forbidden : text.failed;
    default:
      return text.failed;
  }
}

type ActiveInbox = OpenThreadSession & {
  teamId: string;
};
export type MessageNavigation = {
  readonly requestId: number;
  dialogOpen: boolean;
  position: Position | null;
  publishedReading: ReturnType<typeof createPublishedReadingHistory> | null;
  readingReturn?: {
    previous?: PublishedReadingOrigin;
    visit?: WorkspaceVisit;
    notice?: ReadingNotice;
    back: (
      collapsedThreads: boolean,
      inbox?: ActiveInbox,
      scope?: ChannelReturnScope,
    ) => void;
    landed: (requestId: number, notice?: PublishedLinkLanding) => void;
  };
  open: (
    source: Source,
    signal: AbortSignal,
    origin: HTMLElement | SystemOrigin,
    saved?: SavedCollectionOrigin,
  ) => Promise<void>;
  savedReturn: SavedCollectionReturn | null;
  browser: ReturnType<typeof useResultBrowser>;
  returnToSaved: (control: HTMLElement | null) => Promise<void>;
  endSaved: () => void;
  completeChannelChoice: (id: number, accepted: boolean) => void;
  closeSavedSurface: (teamId: string) => void;
  enqueue: Queue;
  cancelPending: () => void;
  clear: () => void;
};
export function useMessageNavigation(
  connection: WorkspaceConnection | null,
  directory: JoinedTeams | null,
  online: boolean,
  language: EntryLanguage,
  sessionIssue: (issue: "session" | "unauthorized") => void,
  enqueue: Queue,
  selectTeam: (
    team: JoinedTeam,
    signal: AbortSignal,
    commit: () => void,
    selection: MessageSelection,
  ) => Promise<boolean>,
) {
  const [position, setPosition] = useState<Position | null>(null);
  const publishedReading = useMemo(
    () => connection && createPublishedReadingHistory(connection),
    [connection],
  );
  const previousReading = useSyncExternalStore(
    publishedReading?.subscribe ?? subscribeToNothing,
    publishedReading?.currentPlace ?? noReading,
  );
  const [readingNotice, setReadingNotice] = useState<ReadingNotice>();
  const readingThread = position?.readingReturn?.thread;
  const savedWindow = position?.readingReturn?.savedWindow;
  useLayoutEffect(() => () => readingThread?.close(), [readingThread]);
  useLayoutEffect(() => () => savedWindow?.close(), [savedWindow]);
  const [savedReturn, setSavedReturn] = useState<SavedCollectionReturn | null>(
    null,
  );
  const [modal, setModal] = useState<Modal | null>(null);
  const current = useRef<{
    controller: AbortController;
    kind: "open" | "return" | "reading" | "saved-history";
    restoreOnFailure?: RestoreDestination;
  } | null>(null);
  const counter = useRef(0);
  const beginRequest = () => ++counter.current;
  const savedSurfaces = useRef(new Set<string>());
  const external = useRef<SystemPostRequest | null>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const clearDestination = useCallback(() => setPosition(null), []);
  const browser = useResultBrowser(
    connection,
    directory,
    selectTeam,
    clearDestination,
    beginRequest,
    (origin) =>
      setModal({
        kind: "error",
        text: copy[language].resultsReturnFailed,
        close: () => {
          returnFocus.current = origin;
          setModal(null);
        },
      }),
    sessionIssue,
  );
  const stopBrowser = browser.stop;
  useLayoutEffect(() => {
    if (modal || !returnFocus.current) return;
    if (returnFocus.current.isConnected)
      returnFocus.current.focus({ preventScroll: true });
    returnFocus.current = null;
  }, [modal]);
  const abortRequest = useCallback((connection?: "offline") => {
    external.current?.stop("paused", connection);
    external.current = null;
    current.current?.controller.abort();
    current.current = null;
    returnFocus.current = null;
    setModal(null);
    setReadingNotice(undefined);
  }, []);
  const clear = useCallback(
    (connection?: "offline") => {
      stopBrowser();
      abortRequest(connection);
      setPosition(null);
      setSavedReturn(null);
      publishedReading?.interrupt();
    },
    [abortRequest, publishedReading, stopBrowser],
  );
  function cancelPending() {
    browser.cancelPending();
    if (current.current) abortRequest();
    publishedReading?.interrupt();
  }
  function captureTeamChange(teamId: string) {
    publishedReading?.interrupt();
    const leaving =
      directory?.selectedTeam && directory.selectedTeam !== teamId
        ? publishedReading?.leave()
        : undefined;
    const previous = counter.current;
    return () => {
      stopBrowser();
      if (counter.current === previous) {
        leaving?.shown();
        clear();
      } else {
        if (current.current?.kind === "return") {
          current.current.controller.abort();
          current.current = null;
        }
        setPosition((visible) => (visible === position ? null : visible));
      }
      setSavedReturn(
        connection && savedSurfaces.current.has(teamId)
          ? { rid: connection.rid, teamId }
          : null,
      );
    };
  }
  useLayoutEffect(() => {
    if (!connection) return;
    return () => {
      current.current?.controller.abort();
      savedSurfaces.current.clear();
      publishedReading?.close();
    };
  }, [connection, publishedReading]);
  const revokeSaved = useCallback(
    (currentPosition: Position, activated: boolean) => {
      const saved = currentPosition.saved;
      if (!saved) return;
      const returning = current.current?.kind === "return";
      const inReturnBar = Boolean(
        document.activeElement?.closest(
          ".collection-result-steps[data-cross-team]",
        ),
      );
      if (returning) {
        current.current?.controller.abort();
        current.current = null;
      }
      savedSurfaces.current.delete(saved.teamId);
      setPosition((visible) => {
        if (visible?.request !== currentPosition.request || !visible.saved)
          return visible;
        const { saved: _saved, ...destination } = visible;
        return {
          ...destination,
          savedRevoked: {
            name: saved.teamName,
            focusPost: activated || returning || inReturnBar,
          },
        };
      });
    },
    [],
  );
  useLayoutEffect(() => {
    if (!directory) return;
    for (const id of savedSurfaces.current)
      if (!directory.teams.some((team) => team.id === id))
        savedSurfaces.current.delete(id);
    const source = position?.saved;
    if (source && !directory.teams.some(({ id }) => id === source.teamId))
      revokeSaved(position, false);
  }, [directory, position, revokeSaved]);
  useEffect(() => {
    if (
      online ||
      !current.current ||
      current.current.kind === "saved-history" ||
      modal?.kind === "access" ||
      modal?.kind === "waiting"
    )
      return;
    if (current.current.kind === "reading") {
      const { controller, restoreOnFailure } = current.current;
      current.current = null;
      controller.abort();
      if (restoreOnFailure) restoreOnFailure("offline");
      else setReadingNotice("offline");
    } else if (current.current.kind === "return") {
      current.current.controller.abort();
      current.current = null;
    } else if (browser.position) {
      current.current.controller.abort();
      current.current = null;
      setModal(null);
    } else clear("offline");
  }, [online, browser.position, clear, modal?.kind]);
  function endSaved() {
    if (current.current?.kind === "return") {
      current.current.controller.abort();
      current.current = null;
    }
    setPosition((visible) => {
      if (!visible?.saved) return visible;
      const { saved: _saved, ...destination } = visible;
      return destination;
    });
  }
  async function open(
    input: Source | ((signal: AbortSignal) => Promise<Source>),
    originSignal: AbortSignal,
    origin: HTMLElement | SystemOrigin,
    saved?: SavedCollectionOrigin,
  ) {
    const system = origin instanceof HTMLElement ? undefined : origin;
    if (!connection || !directory || originSignal.aborted) return;
    const resolve = typeof input === "function" ? input : undefined;
    let source = typeof input === "function" ? undefined : input;
    if (!source?.result) stopBrowser();
    // A permalink may have waited for a local window since this render.
    if (!navigator.onLine) {
      system?.request.stop("paused", "offline");
      return;
    }
    if (current.current) {
      if (!system) return;
      current.current.controller.abort();
      setModal(null);
    }
    if (!system) publishedReading?.interrupt();
    setReadingNotice(undefined);
    const requestId = beginRequest();
    external.current = system?.request ?? null;
    const task = new AbortController(),
      { signal } = task;
    current.current = { controller: task, kind: "open" };
    const abort = () => {
      task.abort();
      if (current.current?.controller === task) {
        current.current = null;
        setModal(null);
      }
    };
    originSignal.addEventListener("abort", abort, { once: true });
    const restore = () => {
      if (origin instanceof HTMLElement) returnFocus.current = origin;
      else origin.request.dismiss();
      setModal(null);
    };
    const text = copy[language];
    const bareLink = system?.request.target.postId === null;
    let joined: MembershipTarget[] = [];
    const incomingPost = system && !system.request.published && !bareLink;
    let acceptedConsent: DestinationConsent | undefined;
    let localSave: DestinationChoice | undefined;
    let presented = false;
    function membershipDetail() {
      return membershipConfirmationText(
        system?.request.confirmedMembership ?? joined,
        language,
      );
    }
    function error(
      message: string,
      reason?: ResultStepFailure,
      details?: {
        heading?: string;
        consent?: DestinationConsent;
      },
    ) {
      if (reason && source?.result?.refuse && !joined.length) {
        source.result.refuse(reason);
        return;
      }
      if (bareLink && system && !presented && !membershipDetail()) {
        setModal(null);
        system.request.stop(
          reason === "unavailable" ? "unavailable" : "failed",
        );
        return;
      }
      setModal({
        kind: "error",
        text: [membershipDetail(), message].filter(Boolean).join(" "),
        close: restore,
        ...(bareLink && {
          heading:
            source?.kind === "direct" || source?.kind === "group"
              ? text.openConversation
              : text.openChannel,
        }),
        ...(system && !system.request.published && { closeLabel: true }),
        ...details,
      });
    }
    function reportDestination(reason: "failed" | "unavailable" | "deleted") {
      if (bareLink && system) {
        setModal(null);
        system.request.stop(reason === "failed" ? "failed" : "unavailable");
      } else if (reason === "failed") error(text.failed, reason);
      else error(text.missing, reason, { heading: text.unavailable });
    }
    function ask(choice: DestinationChoice) {
      return new Promise<boolean>((resolve) => {
        let settled = false;
        const onAbort = () => resolve(false);
        signal.addEventListener("abort", onAbort, { once: true });
        presented = true;
        setModal({
          ...choice,
          answer: (yes: boolean) => {
            if (settled || signal.aborted) return;
            settled = true;
            signal.removeEventListener("abort", onAbort);
            if (yes) {
              if (choice.kind === "consent") acceptedConsent = choice;
              else localSave = choice;
              setModal(null);
            }
            resolve(yes);
          },
        });
      });
    }
    let route: PostNavigation | undefined;
    try {
      // A previous manual or dismissed link may still be committing the account's team.
      // Resolve team-relative links against the resulting device selection.
      const sourceDirectory = system
        ? await enqueue(async () => {
            signal.throwIfAborted();
            return connection.readJoinedTeams();
          })
        : directory;
      signal.throwIfAborted();
      if (!sourceDirectory) {
        reportDestination("failed");
        return;
      }
      if (resolve) source = await resolve(signal);
      signal.throwIfAborted();
      if (!source) return;
      const hasPost =
        !("inspectDestination" in source) || source.postId !== null;
      route = openPostNavigation(
        connection,
        source,
        sourceDirectory.selectedTeam,
        (step) =>
          ask({
            kind: "consent",
            step,
            hasPost,
            previousMembership: membershipDetail(),
          }),
        signal,
        system?.request.rememberMembership,
        (operation) => {
          const choice = operation === "save" ? localSave : acceptedConsent;
          if (!operation) setModal(null);
          else if (choice) setModal({ kind: "waiting", choice });
        },
      );
      let result: { target: Outcome; joined: MembershipTarget[] } =
        await route.open();
      signal.throwIfAborted();
      joined = result.joined;
      while (result.target.kind === "membershipLocalPending") {
        signal.throwIfAborted();
        if (
          !(await ask({
            kind: "localPending",
            text: [membershipDetail(), text.device].join(" "),
          }))
        ) {
          result = { target: { kind: "cancelled" }, joined };
          break;
        }
        signal.throwIfAborted();
        result = await route.retryLocal();
      }
      if (result.target.kind === "requestAccess" && source.kind === "channel") {
        presented = true;
        const access = await openPrivateChannelAccess(
          source,
          result.target,
          membershipDetail(),
          signal,
          (prompt) =>
            setModal({
              ...prompt,
              requestId,
              handoffPublishedLink: system?.request.handoffPublishedLink,
            }),
          () => {
            task.abort();
            restore();
          },
          incomingPost ? () => setModal(null) : undefined,
        );
        if (access === "unauthorized") {
          setModal(null);
          sessionIssue("unauthorized");
          return;
        }
        result = { target: access, joined };
      }
      signal.throwIfAborted();
      const target = result.target;
      if (target.kind !== "ready" && target.kind !== "channelReady") {
        if (target.kind === "unsupported" && system) {
          setModal(null);
          system.request.stop("unsupported");
          return;
        }
        if (target.kind === "selectTeam" && system) {
          system.chooseTeam();
          return;
        }
        if (
          ((target.kind === "readFailed" && target.reason !== "forbidden") ||
            ((target.kind === "membershipFailed" ||
              target.kind === "directFailed") &&
              target.result.kind === "unconfirmed")) &&
          system
        ) {
          setModal(null);
          system.request.stop("failed");
          return;
        }
        if (target.kind === "cancelled") {
          restore();
        } else if (
          (target.kind === "membershipFailed" ||
            target.kind === "directFailed") &&
          target.result.kind === "unauthorized"
        ) {
          setModal(null);
          sessionIssue("unauthorized");
        } else if (target.kind === "deleted" || target.kind === "unavailable") {
          reportDestination(target.kind);
        } else {
          const reason =
            target.kind === "unattachedFile"
              ? "unattached"
              : target.kind === "archived" ||
                  target.kind === "destinationChanged" ||
                  (target.kind === "directFailed" &&
                    target.result.kind === "refused")
                ? "unavailable"
                : undefined;
          const step = acceptedConsent?.step;
          const failed =
            target.kind === "membershipFailed" ? target.membership : null;
          const sameConsent =
            failed &&
            step &&
            (failed.kind === "team"
              ? step.kind === "joinTeam" && step.team.id === failed.id
              : step.kind === "confirmPrivateChannel" &&
                step.channel.id === failed.id);
          const channelChanged =
            source.kind === "channel" &&
            source.postId === null &&
            target.kind === "destinationChanged";
          error(
            channelChanged
              ? text.channelChanged
              : failureMessage(target, language),
            reason,
            {
              consent: sameConsent ? acceptedConsent : undefined,
            },
          );
        }
        return;
      }
      let teams = sourceDirectory;
      if (!teams.teams.some((row) => row.id === target.teamId)) {
        await connection.refreshJoinedTeams(signal);
        signal.throwIfAborted();
        const published = await connection.readJoinedTeams();
        signal.throwIfAborted();
        if (!published) {
          reportDestination("failed");
          return;
        }
        teams = published;
      }
      const team = teams.teams.find((row) => row.id === target.teamId);
      if (!team) {
        reportDestination("unavailable");
        return;
      }
      const joinedRoom =
        connection.needsChannelJoinCheck(team.id, target.channelId) ||
        joined.some(
          (item) => item.kind === "channel" && item.id === target.channelId,
        );
      let sidebar = joinedRoom
        ? null
        : await connection.readTeamSidebar(team.id);
      signal.throwIfAborted();
      if (!sidebar?.data.channels.some((row) => row.id === target.channelId)) {
        const refreshed = await refreshNavigationSidebar(
          connection,
          team.id,
          signal,
        );
        signal.throwIfAborted();
        sidebar =
          !joinedRoom || refreshed
            ? await connection.readTeamSidebar(team.id)
            : null;
        signal.throwIfAborted();
      }
      if (!sidebar) {
        reportDestination("failed");
        return;
      }
      const room = sidebar.data.channels.find(
        (row) => row.id === target.channelId,
      );
      if (
        !room ||
        (source.kind === "direct" && !source.matchesRoom(room)) ||
        (source.kind === "group" &&
          (room.kind !== "G" ||
            room.name !== source.groupName ||
            room.deleteAt !== 0))
      ) {
        reportDestination("unavailable");
        return;
      }
      const link = system?.request.inboxLink;
      if (
        link &&
        system &&
        target.kind === "ready" &&
        target.post.id === system.request.target.postId &&
        team.id === system.request.publishedFromTeam &&
        team.id === sourceDirectory.selectedTeam &&
        target.channelId === link.channelId &&
        (target.post.rootId ?? target.post.id) === link.rootId
      ) {
        setModal(null);
        if (await link.open(system.request, target.post)) return;
        signal.throwIfAborted();
      }
      const acceptedSource = source;
      // Keep the conversation if later navigation drops the local row navigator.
      // Only a return to the list consumes that visit.
      const localActivity =
        source.fromActivity && team.id === sourceDirectory.selectedTeam;
      const leaving =
        !system?.request.published &&
        !source.result &&
        !(localActivity && source.fromActivity === "step") &&
        !saved &&
        source.fromDialog !== "files"
          ? publishedReading?.leave(localActivity ? "activity" : undefined, {
              teamId: team.id,
              channelId: target.channelId,
              postId: target.kind === "ready" ? target.post.id : undefined,
            })
          : undefined;
      const destination: Position = {
        request: {
          ...(target.kind === "ready"
            ? { kind: "focus" as const, post: target.post }
            : { kind: "latest" as const, channelId: target.channelId }),
          requestId,
          rid: connection.rid,
          teamId: team.id,
        },
        sidebar,
        membership: membershipDetail(),
        ...((source.kind === "group" || source.kind === "direct") && {
          reopenConversation: true,
        }),
        ...(source.kind === "file" &&
          source.result && { resultFile: source.id }),
        ...(source.result?.arrow && { resultArrow: source.result.arrow }),
        ...(source.fromDialog && { fromDialog: true }),
        ...(system && { system: system.request, onShown: leaving?.shown }),
        ...(saved &&
          !system &&
          saved.teamId !== team.id && { saved, choosingChannel: true }),
      };
      const channelId = target.channelId;
      function commit() {
        signal.throwIfAborted();
        if (acceptedSource.result && current.current?.controller === task)
          current.current = null;
        setModal(null);
        system?.request.positioned(channelId);
        savedSurfaces.current.delete(destination.request.teamId);
        if (destination.saved)
          savedSurfaces.current.add(destination.saved.teamId);
        setSavedReturn(null);
        if (!system) leaving?.shown();
        setPosition(destination);
        acceptedSource.onAccepted?.();
      }
      if (
        !(await selectTeam(team, signal, commit, {
          channelId: destination.choosingChannel ? null : target.channelId,
          fromTeam:
            saved?.teamId ??
            system?.request.publishedFromTeam ??
            (source.result || "inspectDestination" in source
              ? (sourceDirectory.selectedTeam ?? undefined)
              : undefined),
        })) &&
        !signal.aborted
      )
        reportDestination("failed");
    } catch (cause) {
      if (signal.aborted) return;
      const issue = workspaceFailure(cause, "network");
      if (issue === "session" || issue === "unauthorized") {
        setModal(null);
        sessionIssue(issue);
      } else if (system && issue !== "forbidden") {
        setModal(null);
        system.request.stop("failed");
      } else
        error(
          issue === "forbidden" ? text.forbidden : text.failed,
          issue === "forbidden" ? "unavailable" : "failed",
        );
    } finally {
      route?.close();
      originSignal.removeEventListener("abort", abort);
      if (current.current?.controller === task) current.current = null;
    }
  }
  // The pane can miss after selection already replaced the linked channel.
  // Restore the address through the normal guarded writes, never its old page.
  async function restoreDestination(
    fromTeam: string,
    team: JoinedTeam,
    post: Extract<TimelineRequest, { kind: "focus" }>["post"],
    userId: string,
    notice: ReturnFailure,
  ) {
    if (!connection) return;
    const controller = new AbortController();
    const { signal } = controller;
    current.current = { kind: "saved-history", controller };
    setReadingNotice("busy");
    let sidebar: TeamSidebar | undefined;
    try {
      const restored = await selectTeam(
        team,
        signal,
        () => {
          if (!sidebar) return;
          setPosition({
            request: {
              kind: "focus",
              rid: connection.rid,
              teamId: team.id,
              requestId: beginRequest(),
              post,
            },
            sidebar,
            membership: "",
          });
          setReadingNotice(notice);
        },
        {
          fromTeam,
          channelId: post.channelId,
          async verify() {
            const access = await readSelectedVisitSidebar(
              connection,
              { teamId: team.id, channelId: post.channelId, userId },
              signal,
            );
            if (access.kind !== "ready") return false;
            sidebar = access.sidebar;
            return true;
          },
        },
      );
      if (!restored && !signal.aborted) setReadingNotice(notice);
    } catch (error) {
      if (signal.aborted) return;
      const issue = workspaceFailure(error, "storage");
      if (issue === "session" || issue === "unauthorized") sessionIssue(issue);
      else setReadingNotice("failed");
    } finally {
      if (current.current?.controller === controller) current.current = null;
    }
  }

  // Either reader can lose its prepared window. Recover against the
  // selected team at mount, which may differ from the team we left.
  const retrySigned = useEffectEvent(
    (
      origin: PublishedReadingOrigin,
      collapsedThreads: boolean,
      scope?: ChannelReturnScope,
      restoreOnFailure?: RestoreDestination,
    ) => {
      if (!navigator.onLine || !online) {
        if (restoreOnFailure) return restoreOnFailure("offline");
        setReadingNotice("offline");
        return;
      }
      const team = directory?.teams.find(({ id }) => id === origin.teamId);
      if (!team) {
        setReadingNotice("unavailable");
        return;
      }
      if (current.current?.kind === "saved-history") current.current = null;
      void returnToReading(
        collapsedThreads,
        undefined,
        scope,
        team,
        restoreOnFailure,
      );
    },
  );
  async function returnToReading(
    collapsedThreads: boolean,
    inbox?: ActiveInbox,
    scope?: ChannelReturnScope,
    signedFallback?: JoinedTeam,
    restoreOnFailure?: RestoreDestination,
  ): Promise<void> {
    if (
      !connection ||
      !directory?.selectedTeam ||
      !publishedReading?.currentPlace() ||
      current.current
    )
      return;
    const previous = publishedReading.getSnapshot();
    const local =
      inbox?.feed?.current &&
      previous?.inbox &&
      previous.teamId === directory.selectedTeam &&
      previous.teamId === inbox.teamId &&
      previous.channelId === inbox.reader.channelId &&
      previous.rootId === inbox.reader.rootId
        ? inbox
        : undefined;
    const feed = local?.feed?.current;
    feed?.beginLink();
    const snapshot = local?.reader.getSnapshot();
    const mounted =
      local && feed && snapshot?.root && !snapshot.unavailable
        ? {
            root: snapshot.root,
            async restoreSaved(id: string, signal: AbortSignal) {
              const result = await local.reader.jumpToPost(
                { id, lookup: "return" },
                signal,
                feed.holdLinkEnd,
              );
              if (result !== "missing" || signal.aborted) return result;
              // Connectivity can change during the SQLite read. Only a
              // miss needs a network task that the offline effect cancels.
              if (!navigator.onLine) return "offline" as const;
              if (current.current?.controller === task)
                current.current.kind = "reading";
              return result;
            },
            post:
              snapshot.root.id === previous?.postId
                ? snapshot.root
                : snapshot.replies.find((row) => row.id === previous?.postId),
          }
        : undefined;
    const channel =
      previous &&
      scope &&
      scope.teamId === directory.selectedTeam &&
      !mounted &&
      !previous.collection &&
      (scope.channelId || previous.inbox) &&
      (previous.rootId ||
        scope.teamId !== previous.teamId ||
        scope.channelId !== previous.channelId)
        ? scope
        : undefined;
    if (previous && !online && !mounted && !channel) {
      setReadingNotice("offline");
      return;
    }
    const requestId = beginRequest();
    const fromTeam = directory.selectedTeam;
    const task = new AbortController();
    current.current = {
      controller: task,
      restoreOnFailure,
      kind:
        !signedFallback && (channel || (mounted && !mounted.post))
          ? "saved-history"
          : "reading",
    };
    setReadingNotice("busy");
    let thread: ReturnType<typeof openThreadReplyWindow> | undefined;
    let presented = false;
    let watch: ReturnType<typeof watchChannelReturn> | undefined;
    // A refusal consumes the unavailable origin. A retryable failure keeps
    // it. Both must leave the linked message visible unless navigation moved on.
    function fail(notice: ReturnFailure) {
      if (current.current?.controller !== task || task.signal.aborted) return;
      if (
        restoreOnFailure &&
        !presented &&
        counter.current === requestId &&
        (notice === "unavailable" ||
          publishedReading?.getSnapshot() === previous)
      )
        restoreOnFailure(
          navigator.onLine || notice === "unavailable" ? notice : "offline",
        );
      else setReadingNotice(notice);
    }
    let attemptSignal = task.signal;
    let consume: (() => boolean) | undefined;
    try {
      let skipped = false;
      if (!previous) {
        for (;;) {
          const step = publishedReading.beginVisit(task.signal);
          if (!step) {
            if (!skipped) return;
            if (!publishedReading.getSnapshot()) {
              setReadingNotice("noPrevious");
              return;
            }
            if (!online) {
              setReadingNotice("offline");
              return;
            }
            // The first surviving step is a published link.
            break;
          }
          const { origin, signal, commit } = step;
          attemptSignal = signal;
          consume = commit;
          const team = directory.teams.find(
            (item) => item.id === origin.teamId,
          );
          const result =
            team &&
            (await readVisit(
              connection,
              origin,
              signal,
              online ? undefined : { collapsedThreads },
            ));
          if (!step.current()) return;
          if (!team || !result || result.kind === "unavailable") {
            if (!commit()) return;
            skipped = true;
            continue;
          }
          if (result.kind === "failed" || result.kind === "offline") {
            setReadingNotice(result.kind);
            return;
          }
          const { sidebar, root, anchors } = result;
          const accepted = await selectTeam(
            team,
            signal,
            () => {
              if (!commit()) return;
              stopBrowser();
              setSavedReturn(null);
              setPosition({
                request: {
                  kind: "latest",
                  channelId: origin.channelId,
                  teamId: team.id,
                  rid: connection.rid,
                  requestId,
                },
                sidebar,
                membership: "",
                visit: {
                  surface: origin.surface,
                  saved: origin.saved,
                  directory: origin.directory,
                  thread: origin.thread,
                  inbox: origin.inbox,
                  reading: origin.reading,
                  focusId: origin.focusId,
                  root,
                  restore: anchors?.length
                    ? { kind: "restore", requestId, position: anchors }
                    : undefined,
                },
              });
              setReadingNotice(skipped ? "skipped" : undefined);
            },
            { fromTeam, channelId: origin.channelId },
          );
          if (!accepted && step.current()) setReadingNotice("failed");
          return;
        }
      }
      let sourceTeam = signedFallback;
      const result = await publishedReading.prepareReturn(
        task.signal,
        mounted,
        local?.reader.signal,
        channel && !signedFallback
          ? async (origin, signal, commit) => {
              attemptSignal = signal;
              watch = watchChannelReturn(connection, origin, () => {
                if (commit()) setReadingNotice("unavailable");
                task.abort();
              });
              const saved = await savedLinkReturn(
                connection,
                origin,
                channel,
                collapsedThreads,
                signal,
                watch.retryMiss,
              );
              if ("team" in saved) sourceTeam = saved.team;
              if (saved.kind === "missing") {
                if (!navigator.onLine) return { kind: "offline" as const };
                watch.close();
                watch = undefined;
                if (current.current?.controller === task)
                  current.current.kind = "reading";
              }
              return saved;
            }
          : undefined,
      );
      if (task.signal.aborted) return;
      if (result.kind === "restored") {
        if (!result.signal.aborted && result.commit())
          feed?.restoreLink(result.origin, result.signal, setReadingNotice);
        return;
      }
      if (result.kind !== "ready") {
        if (result.kind === "offline") fail("offline");
        else if (result.kind === "unavailable") fail("unavailable");
        else if (result.kind === "superseded" && restoreOnFailure)
          fail("failed");
        else if (result.kind === "failed") {
          if (result.reason === "unauthorized") sessionIssue(result.reason);
          else fail("failed");
        }
        return;
      }
      const { origin, signal, commit } = result;
      let { post, threadRoot } = result;
      attemptSignal = signal;
      consume = commit;
      function unavailable() {
        if (commit()) fail("unavailable");
      }
      if (local && mounted && feed) {
        if (!mounted.post || (post.id === origin.rootId && !feed.hasRoot())) {
          const loaded = await local.reader.jumpToPost(
            navigator.onLine ? post : { id: post.id, lookup: "return" },
            signal,
            feed.holdLinkEnd,
          );
          if (loaded === "unavailable") return unavailable();
          if (signal.aborted) return;
          if (loaded !== true) {
            setReadingNotice(
              loaded === "missing" && !navigator.onLine ? "offline" : "failed",
            );
            return;
          }
        }
        if (signal.aborted || !commit()) return;
        feed.restoreLink(origin, signal, setReadingNotice);
        return;
      }
      const team =
        sourceTeam ?? directory.teams.find(({ id }) => id === origin.teamId);
      if (!team) return unavailable();
      const cached = "cached" in result ? result.cached : undefined;
      let sidebar =
        cached?.sidebar ?? (await connection.readTeamSidebar(team.id));
      signal.throwIfAborted();
      if (!sidebar?.data.channels.some(({ id }) => id === origin.channelId)) {
        const refreshed = await refreshNavigationSidebar(
          connection,
          team.id,
          signal,
        );
        signal.throwIfAborted();
        if (!refreshed) {
          fail("failed");
          return;
        }
        sidebar = await connection.readTeamSidebar(team.id);
        signal.throwIfAborted();
      }
      if (!sidebar) {
        fail("failed");
        return;
      }
      if (!cached && channel && sourceTeam) {
        const access = await readVisitSidebar(
          connection,
          {
            teamId: team.id,
            channelId: origin.channelId,
            userId: channel.userId,
          },
          signal,
          sidebar,
        );
        signal.throwIfAborted();
        if (access.kind === "unavailable") return unavailable();
        if (access.kind !== "ready") {
          fail("failed");
          return;
        }
      } else if (
        !sidebar.data.channels.some(({ id }) => id === origin.channelId)
      )
        return unavailable();
      // Inbox returns only carry the thread window. The channel behind
      // the list keeps its own reading position.
      const channelWindow = (window?: PreparedConversation) =>
        window && { ...window, takeSaved: watch?.take };
      let prepared: PreparedConversation | undefined = channelWindow(
        cached?.prepared,
      );
      if (!prepared && !origin.inbox) {
        const result = await prepareFocusedConversation(
          connection,
          post,
          collapsedThreads,
          signal,
          true,
          { root: threadRoot },
        );
        if (result.status === "unavailable" || result.status === "inaccessible")
          return unavailable();
        if (result.status !== "ready") {
          fail(result.status === "offline" ? "offline" : "failed");
          return;
        }
        prepared = result;
      }
      if (threadRoot && !cached) {
        const reader = openThreadReplyWindow(
          threadHistoryAccount(connection, team.id),
          {
            channelId: origin.channelId,
            rootId: threadRoot.id,
            collapsedThreads,
          },
          post.rootId ? post : undefined,
          threadRoot,
        );
        thread = reader;
        signal.addEventListener("abort", reader.close, { once: true });
        try {
          await reader.open();
        } finally {
          signal.removeEventListener("abort", reader.close);
        }
        signal.throwIfAborted();
        const { unavailable: reason, up, down } = reader.getSnapshot();
        if (reason === "unauthorized" || reason === "session") {
          sessionIssue(reason);
          return;
        }
        if (
          reason === "forbidden" ||
          reason === "limited" ||
          (origin.inbox &&
            (reason === "deleted" || reader.isPostRestricted(post)))
        )
          return unavailable();
        if (
          up.status === "error" ||
          down.status === "error" ||
          (origin.inbox && !reader.hasPost(post.id))
        ) {
          fail("failed");
          return;
        }
      }
      // Selecting the sidebar and the team are separate writes. A newer
      // sidebar can withdraw access between them without a history event.
      let refused = false;
      let lostInterval = false;
      let acceptedSidebar = sidebar;
      const verifyTeam =
        channel && team.id !== fromTeam
          ? async () => {
              const access = await readSelectedVisitSidebar(
                connection,
                {
                  teamId: team.id,
                  channelId: origin.channelId,
                  userId: channel.userId,
                },
                signal,
              );
              if (access.kind !== "ready") {
                refused = access.kind === "unavailable";
                return false;
              }
              acceptedSidebar = access.sidebar;
              return true;
            }
          : undefined;
      // Before consuming Back, replace both windows if a publication
      // overtook the sidebar write. A root address alone opens the channel.
      const verify =
        channel && cached?.seed && watch
          ? async () => {
              if (verifyTeam && !(await verifyTeam())) return false;
              if (watch?.retryMiss()) {
                const fresh = await savedLinkReturn(
                  connection,
                  origin,
                  { ...channel, teamId: team.id },
                  collapsedThreads,
                  signal,
                  watch.retryMiss,
                );
                if (fresh.kind !== "ready" || !fresh.seed) {
                  refused = fresh.kind === "unavailable";
                  lostInterval = fresh.kind === "missing";
                  return false;
                }
                post = fresh.post;
                threadRoot = fresh.seed.root;
                acceptedSidebar = fresh.sidebar;
                prepared = channelWindow(fresh.prepared);
                watch.holdThread(fresh.seed);
                // Membership can change during the replacement read. Leave
                // any further edits visible to the timeline handoff.
                if (verifyTeam) return verifyTeam();
              }
              return true;
            }
          : verifyTeam;
      if (cached?.seed) watch?.holdThread(cached.seed);
      if (
        !(await selectTeam(
          team,
          signal,
          () => {
            if (!commit()) return;
            presented = true;
            if (current.current?.controller === task)
              current.current.restoreOnFailure = undefined;
            const destination =
              origin.inbox &&
              scope &&
              position?.request.kind === "focus" &&
              position.request.teamId === fromTeam &&
              position.request.post.channelId === scope.channelId
                ? position.request.post
                : undefined;
            const previousTeam =
              destination && directory.teams.find(({ id }) => id === fromTeam);
            const rearm = cached?.seed && publishedReading.prepareRetry(origin);
            const recover =
              rearm &&
              ((reason: ThreadHandoffFailure = "missing") => {
                if (counter.current !== requestId) return;
                if (reason !== "refused") {
                  rearm();
                  if (publishedReading.getSnapshot() !== origin) return;
                }
                setPosition(null);
                const restore: RestoreDestination | undefined =
                  destination && previousTeam && scope
                    ? (notice) => {
                        void restoreDestination(
                          team.id,
                          previousTeam,
                          destination,
                          scope.userId,
                          notice,
                        );
                      }
                    : undefined;
                if (reason !== "missing") {
                  const notice =
                    reason === "refused" ? "unavailable" : "failed";
                  if (restore) restore(notice);
                  else setReadingNotice(notice);
                } else retrySigned(origin, collapsedThreads, scope, restore);
              });
            setPosition({
              request: {
                kind: "focus",
                requestId,
                rid: connection.rid,
                teamId: team.id,
                post,
                prepared:
                  prepared && recover
                    ? { ...prepared, onSavedMiss: recover }
                    : prepared,
              },
              sidebar: acceptedSidebar,
              membership: "",
              readingReturn: {
                origin,
                thread,
                threadRoot,
                fromHistory: !!cached,
                recover,
                savedWindow: watch,
              },
              ...(origin.collection?.kind === "saved-team" && {
                saved: origin.collection.source,
              }),
            });
            setReadingNotice(skipped ? "skipped" : undefined);
          },
          {
            fromTeam,
            verify,
            channelId: origin.inbox
              ? (sidebar.data.channels.find(
                  ({ id }) => id === origin.inbox?.channelId,
                )?.id ?? null)
              : origin.channelId,
          },
        )) &&
        !signal.aborted
      ) {
        if (refused) return unavailable();
        if (
          lostInterval &&
          !signedFallback &&
          current.current?.controller === task
        ) {
          if (!navigator.onLine) {
            fail("offline");
            return;
          }
          // The tentative selection has rolled back. The Back step remains
          // current, so retry once through the ordinary signed path.
          watch?.close();
          current.current = null;
          return returnToReading(collapsedThreads, inbox, scope, team);
        }
        if (channel && team.id !== fromTeam) {
          const access = await readReturnAccess(
            connection,
            origin,
            channel,
            signal,
          );
          if (access.kind === "unavailable") return unavailable();
        }
        fail("failed");
      }
    } catch (cause) {
      if (!attemptSignal.aborted && current.current?.controller === task) {
        const issue = workspaceFailure(cause, "network");
        if (issue === "unauthorized" || issue === "session")
          sessionIssue(issue);
        else if (issue === "forbidden" && consume?.()) fail("unavailable");
        else fail("failed");
      }
    } finally {
      if (!presented) {
        watch?.close();
        thread?.close();
      }
      if (current.current?.controller === task) {
        current.current = null;
        setReadingNotice((value) => (value === "busy" ? undefined : value));
      }
    }
  }
  async function returnToSaved(control: HTMLElement | null) {
    const saved = position?.saved;
    const savedPost =
      position?.request.kind === "focus" ? position.request.post.id : undefined;
    const fromTeam = directory?.selectedTeam;
    if (
      !saved ||
      !savedPost ||
      !fromTeam ||
      !connection ||
      !online ||
      current.current
    )
      return;
    const task = new AbortController();
    const { signal } = task;
    current.current = { controller: task, kind: "return" };
    publishedReading?.interrupt();
    beginRequest();
    const text = copy[language];
    const sourceTeam = saved.teamId;
    function fail(message: string) {
      setModal({
        kind: "error",
        text: message,
        close: () => {
          if (control?.isConnected) returnFocus.current = control;
          setModal(null);
        },
      });
    }
    try {
      let refreshed: boolean;
      try {
        refreshed = await connection.refreshJoinedTeams(signal);
      } catch (cause) {
        if (signal.aborted) return;
        const problem = directoryProblem(cause);
        if (typeof problem === "string") sessionIssue(problem);
        else fail(text.savedReturnFailed);
        return;
      }
      signal.throwIfAborted();
      if (!refreshed) {
        fail(text.savedReturnFailed);
        return;
      }
      const teams = await connection.readJoinedTeams();
      signal.throwIfAborted();
      if (!teams) {
        fail(text.savedReturnFailed);
        return;
      }
      const team = teams.teams.find(({ id }) => id === sourceTeam);
      if (!team) {
        if (position?.saved) revokeSaved(position, true);
        else setReadingNotice("unavailable");
        return;
      }
      if (teams.selectedTeam !== fromTeam) return;
      let channelId = saved.channelId;
      if (channelId) {
        try {
          const refreshedSidebar = await refreshNavigationSidebar(
            connection,
            team.id,
            signal,
          );
          signal.throwIfAborted();
          const sidebar = refreshedSidebar
            ? await connection.readTeamSidebar(team.id)
            : null;
          signal.throwIfAborted();
          if (!sidebar) {
            fail(text.savedReturnFailed);
            return;
          }
          if (!sidebar.data.channels.some(({ id }) => id === channelId))
            channelId = null;
        } catch (cause) {
          signal.throwIfAborted();
          if (workspaceFailure(cause, "network") !== "forbidden") throw cause;
          channelId = null;
        }
      }
      const accepted = await selectTeam(
        team,
        signal,
        () => {
          signal.throwIfAborted();
          setSavedReturn({
            rid: connection.rid,
            teamId: saved.teamId,
            ...(saved.channelId &&
              !channelId && { unavailableChannel: saved.channelId }),
            place: {
              channelId,
              reading: channelId ? saved.reading : null,
              scroll: saved.scroll,
              offset: saved.offset,
              id: savedPost,
              index: saved.index,
            },
          });
          publishedReading?.interrupt();
          setReadingNotice(undefined);
          setPosition(null);
        },
        { channelId: null, fromTeam },
      );
      signal.throwIfAborted();
      if (!accepted) {
        const currentTeams = await connection.readJoinedTeams();
        signal.throwIfAborted();
        const revoked =
          currentTeams &&
          !currentTeams.teams.some(({ id }) => id === sourceTeam);
        if (revoked && position?.saved) revokeSaved(position, true);
        else if (revoked) setReadingNotice("unavailable");
        else fail(text.savedReturnFailed);
      }
    } catch (cause) {
      if (signal.aborted) return;
      const issue = workspaceFailure(cause, "network");
      if (issue === "session" || issue === "unauthorized") sessionIssue(issue);
      else fail(text.savedReturnFailed);
    } finally {
      if (current.current?.controller === task) current.current = null;
    }
  }
  return {
    navigation: {
      get requestId() {
        return counter.current;
      },
      position,
      publishedReading,
      ...(publishedReading && {
        readingReturn: {
          previous:
            previousReading && "link" in previousReading
              ? previousReading
              : undefined,
          visit:
            previousReading && !("link" in previousReading)
              ? previousReading
              : undefined,
          notice: readingNotice,
          back: returnToReading,
          landed(requestId: number, notice?: PublishedLinkLanding) {
            if (position?.request.requestId !== requestId) return;
            if (notice) setReadingNotice(notice);
            // The mounted reader owns the opening. A later mount must consult SQLite.
            if (
              position.readingReturn?.fromHistory &&
              position.request.kind === "focus" &&
              position.request.prepared
            ) {
              setPosition((current) =>
                current === position && current.request.kind === "focus"
                  ? {
                      ...current,
                      request: { ...current.request, prepared: undefined },
                    }
                  : current,
              );
            }
          },
        },
      }),
      savedReturn,
      browser,
      returnToSaved,
      endSaved,
      completeChannelChoice: (id, accepted) => {
        setPosition((visible) =>
          visible?.request.requestId === id
            ? accepted
              ? { ...visible, choosingChannel: false }
              : null
            : visible,
        );
      },
      closeSavedSurface: (teamId) => {
        savedSurfaces.current.delete(teamId);
      },
      open,
      cancelPending,
      clear,
      enqueue,
      dialogOpen: Boolean(modal),
    } satisfies MessageNavigation,
    captureTeamChange,
    dialog:
      modal?.kind === "access" ? (
        <PublishedEmojiAccount value={connection}>
          <PrivateChannelAccess
            key={modal.requestId}
            prompt={modal}
            language={language}
            online={online}
          />
        </PublishedEmojiAccount>
      ) : (
        modal && <DestinationDialog modal={modal} language={language} />
      ),
  };
}
