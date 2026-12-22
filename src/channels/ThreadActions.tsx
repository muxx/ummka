import {
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { guardButtonActivation } from "../controls/button-activation.ts";
import { LinkIcon } from "../controls/LinkIcon.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import { mutationFailure } from "../mattermost/mutation-error.ts";
import type { openAccountRestConnection } from "../mattermost/native-rest.ts";
import type { ThreadPageRequest } from "../mattermost/thread-page.ts";
import type {
  AccountThreadReads,
  ThreadMarkPost,
} from "../mattermost/thread-read-coordination.ts";
import {
  canUsePublishedPostActions,
  PostActionScope,
} from "./post-action-scope.ts";
import {
  SidebarActionIcon,
  SidebarActionMenu,
  SidebarMenuItem,
} from "./SidebarActionMenu.tsx";
import { hasThreadReadPreview } from "./thread-inbox.ts";
import { threadInboxCopy } from "./thread-inbox-copy.ts";
import { threadSubscriptionWrites } from "./thread-subscription-writes.ts";
import { useThreadActionState } from "./use-thread-pane-read.ts";
import type { ThreadInboxModel } from "./use-workspace-thread-inbox.ts";
import type { ReportWorkspaceFeedback } from "./WorkspaceFeedback.tsx";
import { workspaceFailure } from "./workspace-data.ts";

const noSubscription = () => () => {};
const inaccessiblePage = Symbol("Inaccessible thread page");

export type ThreadReadCommands = {
  account: Pick<
    Awaited<ReturnType<typeof openAccountRestConnection>>,
    "lifetime" | "readThreadPage" | "readThreadWindow"
  >;
  reads: AccountThreadReads;
  teamId: string;
  sessionIssue: (issue: "session" | "unauthorized") => void;
};

export type ThreadUnfollowCommands = {
  write: (rootId: string) => Promise<void>;
  report: ReportWorkspaceFeedback;
};

type Placement =
  | { placement: "header"; status: (text: string) => void; unfollow?: never }
  | {
      placement: "list";
      status: ReportWorkspaceFeedback;
      unfollow: ThreadUnfollowCommands;
    };

export function ThreadActions({
  commands,
  root,
  replyCount,
  lastReplyAt,
  action,
  model,
  online,
  compact,
  locale,
  currentLastReply,
  placement,
  status,
  unfollow,
}: {
  commands: ThreadReadCommands;
  root: LocalPost;
  replyCount?: number;
  lastReplyAt?: number;
  action?: "read" | "unread";
  currentLastReply?: () => ThreadMarkPost | undefined;
  model: ThreadInboxModel | null;
  online: boolean;
  compact: boolean;
  locale: EntryLanguage;
} & Placement) {
  const { account, reads, teamId, sessionIssue } = commands;
  const { id: rootId, channelId } = root;
  const target = { teamId, channelId, rootId };
  const text = threadInboxCopy[locale];
  const anchor = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const pendingCopy = useRef<(() => boolean) | null>(null);
  const id = useId();
  const scope = useContext(PostActionScope);
  const canCopy =
    scope?.allowed &&
    root.rootId === null &&
    canUsePublishedPostActions(root, scope.userId);
  const [menu, setMenu] = useState(false);
  const previewRead = useSyncExternalStore(
    model?.subscribe ?? noSubscription,
    () => {
      const snapshot = model?.getSnapshot();
      if (!snapshot?.previewReads.length || action !== "read") return false;
      const listed = snapshot.page.rows?.find((row) => row.id === rootId);
      return hasThreadReadPreview(
        snapshot.previewReads,
        rootId,
        Math.max(lastReplyAt ?? 0, listed?.lastReplyAt ?? 0),
      );
    },
  );
  const markAction = previewRead ? "unread" : model ? action : undefined;
  const writes = threadSubscriptionWrites(account.lifetime);
  const subscriptionWrite = useSyncExternalStore(writes.subscribe, () =>
    writes.state(rootId),
  );
  const [working, setWorking] = useState(false);
  const state = useThreadActionState(reads, rootId);
  const needsCheck = state === "check";
  const busy =
    working || subscriptionWrite === "pending" || state === "pending";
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
  const unread = markAction === "read";
  const empty = !unread && replyCount === 0;
  const available = () =>
    !account.lifetime.aborted && !model?.isRootUnavailable(rootId);
  async function lastReply(signal: AbortSignal) {
    const current = currentLastReply?.();
    if (current) return current;
    if (lastReplyAt !== undefined) {
      const saved = await account.readThreadWindow(
        {
          ...target,
          collapsedThreads: true,
          position: { kind: "latest" },
          limit: 1,
        },
        { signal },
      );
      signal.throwIfAborted();
      if (!available()) return null;
      if (saved.kind === "unavailable") throw inaccessiblePage;
      if (saved.kind === "ready" && saved.down.kind === "end") {
        const last = saved.replies.at(-1);
        if (last?.createAt === lastReplyAt)
          return { id: last.id, rootId, createAt: last.createAt };
      }
    }
    report(text.findingLastReply, "progress");
    let cursor: ThreadPageRequest["cursor"];
    do {
      const page = await account.readThreadPage(
        {
          channelId,
          rootId,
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
        return { id: reply.id, rootId, createAt: reply.createAt };
      }
      cursor = page.next ?? undefined;
    } while (cursor);
    return null;
  }
  function closeMenu() {
    dialog.current?.close();
    setMenu(false);
    anchor.current?.focus({ preventScroll: true });
  }
  async function copyLink() {
    const origin = anchor.current;
    const menuDialog = dialog.current;
    if (!scope || !canCopy || !origin || !menuDialog || pendingCopy.current?.())
      return;
    const ownsCopy = scope.copyGuard(origin);
    const isCurrent = () =>
      dialog.current === menuDialog &&
      menuDialog.open &&
      available() &&
      ownsCopy();
    pendingCopy.current = isCurrent;
    let copied: boolean;
    try {
      copied = await scope.copyLink(rootId, isCurrent);
    } catch {
      copied = false;
    } finally {
      if (pendingCopy.current === isCurrent) pendingCopy.current = null;
    }
    if (!isCurrent()) return;
    closeMenu();
    scope.notify(
      origin,
      copied ? text.linkCopied : scope.text.failed,
      copied ? "success" : "error",
    );
  }
  async function stopFollowing() {
    if (!unfollow || !model || busy || !available()) return;
    closeMenu();
    if (!online) {
      report(text.unfollowOffline);
      return;
    }
    const retry = writes.retryUnfollow(rootId);
    if (retry) {
      await retry;
      return;
    }
    let acknowledged = false;
    const notify = (message: string, tone: "error" | "success" = "error") =>
      unfollow.report(message, { scope: "account", tone });

    await writes.run(
      rootId,
      async (check, revision) => {
        const beforeWrite = revision();
        if (!check) {
          try {
            await unfollow.write(rootId);
            acknowledged = true;
          } catch (error) {
            if (account.lifetime.aborted) return;
            const mutation = await mutationFailure(error).catch(
              () => undefined,
            );
            if (account.lifetime.aborted) return;
            const failure = workspaceFailure(error, "network");
            if (failure === "unauthorized" || failure === "session") {
              sessionIssue(failure);
              notify(text.unfollowFailed);
              return;
            }
            if (mutation?.kind === "refused") {
              notify(text.unfollowFailed);
              return;
            }
          }
        }
        if (account.lifetime.aborted) return;
        let following = false;
        try {
          if (check || !acknowledged || revision() !== beforeWrite) {
            let previous: number;
            do {
              previous = revision();
              const page = await account.readThreadPage(
                {
                  channelId,
                  rootId,
                  collapsedThreads: true,
                  direction: "down",
                  perPage: 1,
                },
                account.lifetime,
              );
              if (account.lifetime.aborted) return;
              if (page.kind === "inaccessible") {
                notify(text.limited);
                return "check";
              }
              if (typeof page.root.isFollowing !== "boolean")
                throw new TypeError("Missing collapsed thread subscription.");
              following = page.root.isFollowing;
            } while (revision() !== previous);
          }
        } catch (error) {
          if (account.lifetime.aborted) return;
          const failure = workspaceFailure(error, "network");
          if (failure === "unauthorized" || failure === "session")
            sessionIssue(failure);
          notify(text.unfollowUnknown);
          return "check";
        }
        if (following && !acknowledged) {
          notify(text.unfollowUnknown);
          return "check";
        }
        const refreshed = writes.confirm(rootId, following);
        if (!following) notify(text.unfollowed, "success");
        await refreshed;
      },
      true,
    );
  }
  async function run() {
    if (
      !model ||
      busy ||
      reads.actionState(rootId) === "pending" ||
      (empty && !needsCheck)
    )
      return;
    closeMenu();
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
          else model.observeMissingMembership(rootId);
          report(text.markChecked, "success");
          return;
        }
        if (reads.actionState(rootId) === "check") {
          report(text.markUnknown);
          return;
        }
        report(text.marking, "progress");
        const finishPreview =
          placement === "list" && !unread
            ? model.previewUnreadRow(rootId)
            : undefined;
        let refreshed: Promise<void> | undefined;
        try {
          const result = await command.manual(
            unread
              ? { kind: "read" }
              : {
                  kind: "unread",
                  lastPost: lastReply,
                },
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
        model.revokeRoot(rootId);
        return;
      }
      if (failure === "unauthorized" || failure === "session")
        sessionIssue(failure);
      report(text.markFailed);
    } finally {
      setWorking(false);
    }
  }
  if (!markAction && !canCopy && !unfollow) {
    if (menu) setMenu(false);
    return null;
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
        onKeyDown={guardButtonActivation}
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
          dialogRef={dialog}
          dismiss={() => setMenu(false)}
        >
          {markAction && (
            <button
              type="button"
              className="collection-channel-action"
              data-sidebar-menu-option="mark"
              aria-busy={busy || undefined}
              aria-disabled={busy || (empty && !needsCheck)}
              aria-describedby={
                empty && !needsCheck ? `${id}-empty` : undefined
              }
              onClick={() => void run()}
            >
              <SidebarActionIcon name={unread ? "check" : "chat"} />
              {needsCheck
                ? text.checkMark
                : unread
                  ? text.markRead
                  : text.markUnread}
            </button>
          )}
          {markAction && empty && !needsCheck && (
            <small id={`${id}-empty`}>{text.noReplies}</small>
          )}
          {canCopy && (
            <SidebarMenuItem
              icon={<LinkIcon size={16} />}
              label={scope.text.copy}
              option="copy-link"
              onClick={() => void copyLink()}
            />
          )}
          {unfollow && (
            <SidebarMenuItem
              icon={subscriptionWrite === "check" ? "bell" : "bellOff"}
              label={
                subscriptionWrite === "check"
                  ? text.checkSubscription
                  : text.unfollow
              }
              option="unfollow"
              destructive={subscriptionWrite !== "check"}
              unavailable={busy}
              onClick={() => void stopFollowing()}
            />
          )}
        </SidebarActionMenu>
      )}
    </>
  );
}
