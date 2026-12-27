import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { EntryLanguage } from "../entry/language.ts";
import { directPartnerId } from "../mattermost/channel-profiles.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import { startConversationCopy } from "./start-conversation-copy.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import {
  mayKeepCache,
  type WorkspaceRead,
  workspaceFailure,
} from "./workspace-data.ts";

type Destination = { channelId: string; channelKind: "D" | "G" };
type Verification =
  | (Destination & { existing?: true })
  | { recipientId: string };
type Directory = WorkspaceRead<TeamSidebar>;
type Room = TeamSidebar["data"]["channels"][number];
type Opening =
  | { kind: "pick"; problem?: string }
  | { kind: "creating" }
  | { kind: "checking"; target: Verification; before: Directory | null }
  | {
      kind: "missing";
      target: Verification;
      outcome?: "absent" | "unavailable";
    };

function confirmedRoom(
  directory: Directory,
  target: Verification,
  userId: string,
) {
  return directory.value?.data.channels.find(
    (room) =>
      room.deleteAt === 0 &&
      ("recipientId" in target
        ? room.kind === "D" &&
          directPartnerId(room.name, userId) === target.recipientId
        : room.id === target.channelId && room.kind === target.channelKind),
  );
}

/** Opens a known room or sends one explicit request to create the selected conversation. */
export function useRecipientConversationOpening({
  account,
  userId,
  directory,
  refresh,
  choose,
  sessionIssue,
  language,
  regroup = false,
  checkUnconfirmedDirect = false,
  requireConfirmation = false,
}: {
  account: Pick<WorkspaceConnection, "openRecipientConversation">;
  userId: string;
  directory: Directory;
  refresh: () => void;
  choose: (room: Room) => void;
  sessionIssue: (issue: "session" | "unauthorized") => void;
  language: EntryLanguage;
  regroup?: boolean;
  checkUnconfirmedDirect?: boolean;
  requireConfirmation?: boolean;
}) {
  const text = startConversationCopy[language];
  const creating = useRef<AbortController | null>(null);
  const active = useRef(false);
  const currentDirectory = useRef(directory);
  const [opening, setOpening] = useState<Opening>({ kind: "pick" });
  const stop = useCallback(() => {
    active.current = false;
    creating.current?.abort();
    creating.current = null;
  }, []);

  useLayoutEffect(() => {
    active.current = true;
    return stop;
  }, [stop]);
  useLayoutEffect(() => {
    currentDirectory.current = directory;
  }, [directory]);

  const accepted = useCallback(
    (room: Room) => {
      if (!active.current) return;
      stop();
      choose(room);
    },
    [stop, choose],
  );
  const finishCheck = useCallback(() => {
    if (
      !active.current ||
      opening.kind !== "checking" ||
      opening.before === directory ||
      directory.status === "loading" ||
      directory.status === "refreshing"
    )
      return;
    const { target } = opening;
    // A room already present when selected only waits for identity confirmation.
    // A directory check after a write still requires a successful refresh.
    const usable =
      directory.status === "ready" ||
      ("existing" in target &&
        opening.before === null &&
        directory.status !== "offline" &&
        mayKeepCache(directory.status));
    const room = usable && confirmedRoom(directory, target, userId);
    if (room) accepted(room);
    else
      setOpening({
        kind: "missing",
        target,
        outcome: directory.status === "ready" ? "absent" : "unavailable",
      });
  }, [directory, opening, userId, accepted]);
  useEffect(() => {
    if (!requireConfirmation) finishCheck();
  }, [finishCheck, requireConfirmation]);

  // A mention can still be renewing its identity when the room arrives.
  // Keep the original target so confirmation consults the latest sidebar.
  function found(room: Room, target: Verification) {
    if (requireConfirmation)
      setOpening({ kind: "checking", target, before: null });
    else accepted(room);
  }

  function check(target: Verification) {
    setOpening({ kind: "checking", target, before: currentDirectory.current });
    refresh();
  }

  function uncertain(ids: string[]) {
    if (checkUnconfirmedDirect && ids.length === 1)
      setOpening({ kind: "missing", target: { recipientId: ids[0] } });
    else setOpening({ kind: "pick", problem: text.unknown });
  }

  async function open(ids: string[]) {
    if (!active.current || creating.current || opening.kind === "checking")
      return;
    if (opening.kind === "missing") {
      check(opening.target);
      return;
    }
    const existing =
      ids.length === 1 &&
      confirmedRoom(currentDirectory.current, { recipientId: ids[0] }, userId);
    if (existing) {
      found(existing, {
        channelId: existing.id,
        channelKind: "D",
        existing: true,
      });
      return;
    }
    const controller = new AbortController();
    creating.current = controller;
    setOpening({ kind: "creating" });
    try {
      const result = await account.openRecipientConversation(
        ids,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (result.kind === "applied") {
        const room = confirmedRoom(currentDirectory.current, result, userId);
        if (
          room &&
          (!requireConfirmation || currentDirectory.current.status === "ready")
        )
          found(room, result);
        else check(result);
      } else if (result.kind === "unauthorized") sessionIssue("unauthorized");
      else if (result.kind === "unconfirmed") uncertain(ids);
      else {
        const refusal = result.refusal.message;
        setOpening({
          kind: "pick",
          problem: refusal
            ? regroup
              ? text.regroup.refused(refusal)
              : refusal
            : text.createFailed,
        });
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      const issue = workspaceFailure(error, "network");
      if (issue === "session" || issue === "unauthorized") sessionIssue(issue);
      else uncertain(ids);
    } finally {
      if (creating.current === controller) creating.current = null;
    }
  }
  return {
    opening,
    finishCheck,
    open,
    stop,
    reset: () => setOpening({ kind: "pick" }),
  };
}
