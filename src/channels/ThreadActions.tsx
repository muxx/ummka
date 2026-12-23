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
import type { openAccountRestConnection } from "../mattermost/native-rest.ts";
import type { ThreadPageRequest } from "../mattermost/thread-page.ts";
import {
  type AccountThreadReads,
  hasEndMention,
  type ThreadMarkPost,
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
import {
  observeThreadFollowWrite,
  type openThreadFollowControl,
} from "./thread-follow-control.ts";
import { hasThreadReadPreview } from "./thread-inbox.ts";
import { threadInboxCopy } from "./thread-inbox-copy.ts";
import { useThreadActionState } from "./use-thread-pane-read.ts";
import type { ThreadInboxModel } from "./use-workspace-thread-inbox.ts";
import type { ReportWorkspaceFeedback } from "./WorkspaceFeedback.tsx";
import { workspaceFailure } from "./workspace-data.ts";

const noSubscription = () => () => {};
const noFollowing = () => undefined;
const inaccessiblePage = Symbol("Inaccessible thread page");

export function threadSubscriptionFeedbackKey(
  rootId: string,
  following: boolean,
) {
  return `thread-subscription:${rootId}:${following}`;
}

export type ThreadReadCommands = {
  account: Pick<
    Awaited<ReturnType<typeof openAccountRestConnection>>,
    "lifetime" | "readThreadPage" | "readThreadWindow"
  >;
  reads: AccountThreadReads;
  teamId: string;
  sessionIssue: (issue: "session" | "unauthorized") => void;
};

type Placement =
  | {
      placement: "header";
      status: (text: string) => void;
      openFollowing?: never;
    }
  | {
      placement: "list";
      status: ReportWorkspaceFeedback;
      openFollowing?: OpenListThreadFollowing;
    };

export type OpenListThreadFollowing = (
  rootId: string,
  channelId: string,
) => ReturnType<typeof openThreadFollowControl>;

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
  openFollowing,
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
  const [following, setFollowing] =
    useState<ReturnType<typeof openThreadFollowControl>>();
  const subscription = useSyncExternalStore(
    following?.subscribe ?? noSubscription,
    following?.getSnapshot ?? noFollowing,
  );
  const checking = subscription?.phase === "unknown";
  const unavailableUnfollow =
    !online ||
    subscription?.value === false ||
    subscription?.phase === "saving" ||
    subscription?.phase === "checking";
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
  const [working, setWorking] = useState(false);
  const state = useThreadActionState(reads, rootId);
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
    key?: string,
  ) {
    if (placement === "list") {
      if (kind !== "progress")
        status(value, {
          announcementOnly: kind === "success",
          tone: kind === "success" ? "success" : "error",
          ...(key && { key }),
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
  async function unfollow() {
    if (!following || unavailableUnfollow || !available()) return;
    const checkingFollow = checking && subscription?.wanted === true;
    const key = threadSubscriptionFeedbackKey(rootId, checkingFollow);
    closeMenu();
    if (checking) await following.check();
    else await following.toggle();
    if (!available()) return;
    const result = following.getSnapshot();
    if (result.phase === "refused" || result.refused)
      report(
        checkingFollow ? text.followFailed : text.unfollowFailed,
        "issue",
        key,
      );
    else if (result.phase === "unknown")
      report(
        checkingFollow ? text.followUnknown : text.unfollowUnknown,
        "issue",
        key,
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
          const mark = model.latestMembership(rootId);
          const mention = unread && mark && hasEndMention(mark);
          const readAt = () => {
            const current = model.currentMembership(rootId);
            return current && hasEndMention(current)
              ? current.lastViewedAt + 1
              : undefined;
          };
          const send = () =>
            command.manual(
              unread
                ? { kind: "read", readAt: mention ? readAt : undefined }
                : { kind: "unread", lastPost: lastReply },
              unknown,
            );
          let result = await send();
          // A newer total can expire the row during native preparation.
          // Only repeat an unsent command after verifying the same mention.
          if (
            mention &&
            result.kind === "not-sent" &&
            result.reason === "cancelled" &&
            available() &&
            !model.currentMembership(rootId)
          ) {
            const accept = model.beginMembershipRead();
            const observed = await command.observe(account.lifetime);
            if (!available()) return;
            if (observed) {
              const current = accept(observed);
              if (
                current &&
                !current.unreadReplies &&
                !current.unreadMentions
              ) {
                refreshed = model.confirmRead(current);
                report(text.markedRead, "success");
                await refreshed;
                return;
              }
              if (readAt() === mark.lastViewedAt + 1) result = await send();
            } else model.observeMissingMembership(rootId);
          }
          if (result.kind === "confirmed" && placement === "list" && !unread)
            observeThreadFollowWrite(account, rootId, true);
          if (!available()) return;
          if (result.kind === "confirmed") {
            refreshed = model.confirmRead(result.mark);
            if (
              unread &&
              (result.mark.unreadReplies || result.mark.unreadMentions)
            )
              report(text.markFailed);
            else
              report(unread ? text.markedRead : text.markedUnread, "success");
          } else if (
            result.kind === "unknown" ||
            (result.kind === "not-sent" && result.reason === "previous-unknown")
          ) {
            report(text.markUnknown);
          } else if (
            unread &&
            result.kind === "not-sent" &&
            result.reason === "cancelled"
          ) {
            const latest = model.currentMembership(rootId);
            if (latest && !latest.unreadReplies && !latest.unreadMentions)
              report(text.markedRead, "success");
            else report(text.markFailed);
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
  if (!markAction && !canCopy && !openFollowing) {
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
        onClick={() => {
          if (openFollowing && !following)
            setFollowing(openFollowing(rootId, channelId));
          setMenu(true);
        }}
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
          {openFollowing && (
            <SidebarMenuItem
              icon="bellOff"
              label={checking ? text.checkSubscription : text.unfollow}
              option="unfollow"
              destructive={!checking}
              unavailable={unavailableUnfollow}
              onClick={() => void unfollow()}
            />
          )}
        </SidebarActionMenu>
      )}
    </>
  );
}
