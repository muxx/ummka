import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { ResponseError } from "../../vendor/mattermost/index.js";
import type { EntryLanguage } from "../entry/language.ts";
import type { openAccountRestConnection } from "../mattermost/native-rest.ts";
import type { ThreadPageRequest } from "../mattermost/thread-page.ts";
import type {
  AccountThreadReads,
  ThreadMarkPost,
} from "../mattermost/thread-read-coordination.ts";
import { SidebarActionIcon, SidebarActionMenu } from "./SidebarActionMenu.tsx";
import { threadInboxCopy } from "./thread-inbox-copy.ts";
import { useThreadActionState } from "./use-thread-pane-read.ts";
import type {
  ThreadInboxModel,
  ThreadInboxRow,
} from "./use-workspace-thread-inbox.ts";
import type { ReportWorkspaceFeedback } from "./WorkspaceFeedback.tsx";
import { workspaceFailure } from "./workspace-data.ts";

const inaccessiblePage = Symbol("Inaccessible thread page");

export type ThreadReadCommands = {
  account: Pick<
    Awaited<ReturnType<typeof openAccountRestConnection>>,
    "lifetime" | "readThreadPage"
  >;
  reads: AccountThreadReads;
  teamId: string;
  sessionIssue: (issue: "session" | "unauthorized") => void;
};

type Placement =
  | { placement: "header"; status: (text: string) => void }
  | { placement: "list"; status: ReportWorkspaceFeedback };

export function ThreadReadAction({
  commands,
  row,
  action,
  channelId,
  model,
  online,
  compact,
  locale,
  currentLastReply,
  placement,
  status,
}: {
  commands: ThreadReadCommands;
  row: Pick<ThreadInboxRow, "id"> & {
    replyCount?: number;
    lastReplyAt?: number;
  };
  action: "read" | "unread";
  currentLastReply?: () => ThreadMarkPost | undefined;
  channelId: string;
  model: ThreadInboxModel;
  online: boolean;
  compact: boolean;
  locale: EntryLanguage;
} & Placement) {
  const { account, reads, teamId, sessionIssue } = commands;
  const target = { teamId, channelId, rootId: row.id };
  const text = threadInboxCopy[locale];
  const anchor = useRef<HTMLButtonElement>(null);
  const id = useId();
  const [menu, setMenu] = useState(false);
  const [working, setWorking] = useState(false);
  const state = useThreadActionState(reads, row.id);
  const needsCheck = state === "check";
  const busy = working || state === "pending";
  const [feedback, setFeedback] = useState<{
    value: string;
    transient?: boolean;
  }>();
  const showStatus = useEffectEvent((value: string) => {
    if (placement !== "list") status(value);
  });
  useEffect(() => {
    if (!feedback) return;
    showStatus(feedback.value);
    const timer = feedback.transient
      ? setTimeout(() => setFeedback(undefined), 2600)
      : undefined;
    return () => {
      clearTimeout(timer);
      showStatus("");
    };
  }, [feedback]);
  function report(
    value: string,
    kind: "progress" | "success" | "issue" = "issue",
  ) {
    if (placement === "list") {
      if (kind !== "progress")
        status(value, {
          announcementOnly: kind === "success",
          tone: kind === "success" ? "success" : "error",
        });
    } else setFeedback({ value, transient: kind === "success" });
  }
  const unread = action === "read";
  const empty = !unread && row.replyCount === 0;
  const available = () =>
    !account.lifetime.aborted && !model.isRootUnavailable(row.id);
  async function lastReply(signal: AbortSignal) {
    const saved =
      currentLastReply?.() ??
      (row.lastReplyAt === undefined
        ? undefined
        : model.knownLastReply(channelId, row.id, row.lastReplyAt));
    if (saved) return saved;
    report(text.findingLastReply, "progress");
    let cursor: ThreadPageRequest["cursor"];
    do {
      const page = await account.readThreadPage(
        {
          channelId,
          rootId: row.id,
          collapsedThreads: true,
          direction: "up",
          cursor,
        },
        signal,
      );
      signal.throwIfAborted();
      if (!available()) return null;
      if (page.kind === "inaccessible") throw inaccessiblePage;
      const reply = page.replies[0];
      if (reply) {
        report(text.marking, "progress");
        return { id: reply.id, rootId: row.id, createAt: reply.createAt };
      }
      cursor = page.next ?? undefined;
    } while (cursor);
    return null;
  }
  async function run(button: HTMLButtonElement) {
    if (
      busy ||
      reads.actionState(row.id) === "pending" ||
      (empty && !needsCheck)
    )
      return;
    button.closest("dialog")?.close();
    setMenu(false);
    anchor.current?.focus({ preventScroll: true });
    if (!online) {
      report(text.markOffline);
      return;
    }
    if (!available()) return;
    setWorking(true);
    try {
      await reads.withManualTarget(target, async (command) => {
        const unknown = command.getUncertainty();
        if (needsCheck) {
          report(text.checkingMark, "progress");
          const mark = await command.observe(account.lifetime);
          if (!available()) return;
          if (mark) model.observeRead(mark);
          else model.observeMissingMembership(row.id);
          report(text.markChecked, "success");
          return;
        }
        if (reads.actionState(row.id) === "check") {
          report(text.markUnknown);
          return;
        }
        report(text.marking, "progress");
        const finishPreview =
          placement === "list" && !unread
            ? model.previewUnreadRow(row.id)
            : undefined;
        let refreshed: Promise<void> | undefined;
        try {
          const result = await command.manual(
            unread ? { kind: "read" } : { kind: "unread", lastPost: lastReply },
            unknown,
          );
          if (!available()) return;
          if (result.kind === "confirmed") {
            refreshed = model.confirmRead(result.mark);
            report(unread ? text.markedRead : text.markedUnread, "success");
          } else if (
            result.kind === "unknown" ||
            (result.kind === "not-sent" && result.reason === "previous-unknown")
          ) {
            report(text.markUnknown);
          } else if (result.kind === "not-sent" && result.reason === "busy") {
            setFeedback(undefined);
          } else if (result.kind === "not-sent" && result.reason === "empty") {
            report(text.noReplies);
          } else if ("error" in result && result.error) {
            throw result.error;
          } else report(text.markFailed);
        } finally {
          finishPreview?.();
        }
        await refreshed;
      });
    } catch (error) {
      if (!available()) return;
      if (error === inaccessiblePage) {
        report(text.limited);
        return;
      }
      const failure = workspaceFailure(error, "network");
      if (error instanceof ResponseError && error.response.status === 403) {
        model.revokeRoot(row.id);
        return;
      }
      if (failure === "unauthorized" || failure === "session")
        sessionIssue(failure);
      report(text.markFailed);
    } finally {
      setWorking(false);
    }
  }
  return (
    <>
      <button
        className={
          placement === "list"
            ? "inbox-actions-trigger channels-icon-action"
            : "channels-icon-action pane-header-action"
        }
        type="button"
        ref={anchor}
        aria-label={text.actions}
        aria-haspopup="dialog"
        aria-expanded={menu}
        aria-controls={menu ? id : undefined}
        onClick={() => setMenu(true)}
      >
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
        >
          <circle cx="5" cy="12" r="1.6" />
          <circle cx="12" cy="12" r="1.6" />
          <circle cx="19" cy="12" r="1.6" />
        </svg>
      </button>
      {menu && (
        <SidebarActionMenu
          id={id}
          title={text.actions}
          icon="chat"
          compact={compact}
          language={locale}
          anchor={() => anchor.current}
          dismiss={() => setMenu(false)}
        >
          <button
            type="button"
            className="collection-channel-action"
            data-sidebar-menu-option="mark"
            aria-busy={busy || undefined}
            aria-disabled={busy || (empty && !needsCheck)}
            aria-describedby={empty && !needsCheck ? id + "-empty" : undefined}
            onClick={(event) => void run(event.currentTarget)}
          >
            <SidebarActionIcon name={unread ? "check" : "chat"} />
            {needsCheck
              ? text.checkMark
              : unread
                ? text.markRead
                : text.markUnread}
          </button>
          {empty && !needsCheck && (
            <small id={id + "-empty"}>{text.noReplies}</small>
          )}
        </SidebarActionMenu>
      )}
    </>
  );
}
