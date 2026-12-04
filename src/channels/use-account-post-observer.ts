import {
  createContext,
  type RefObject,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import type {
  ChannelEventNotice,
  ChannelHistoryNotice,
  ChannelReactionNotice,
} from "../mattermost/account-channel-events.ts";
import type { ReadStateCheck } from "../mattermost/native-rest.ts";
import { reconcileReadScopes } from "../mattermost/read-reconciliation.ts";
import type { ReadCatalogView } from "../mattermost/reconcile-team-catalog.ts";
import { channelVisitsFor } from "./channel-visit.ts";
import { liveChannelAudience } from "./live-channel-audience.ts";
import {
  publishAvatarRevision,
  reconcileVisibleAvatars,
} from "./profile-avatar-store.ts";
import { createScheduledPostList } from "./scheduled-post-list.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { createWorkingDraftList } from "./working-draft-list.ts";
import { workspaceFailure } from "./workspace-data.ts";

type WorkspaceNotice =
  | ChannelHistoryNotice
  | ChannelReactionNotice
  | Extract<ChannelEventNotice, { kind: "ownReadChange" }>;

function changedChannels(notice: WorkspaceNotice) {
  if (notice.kind === "reconcile") return null;
  if (notice.kind !== "ownReadChange") return;
  if (notice.scope === "channelViews") return Object.keys(notice.channelTimes);
  if (notice.scope === "channelUnread") return [notice.channelId];
}

type CatalogTarget = { teamId: string; view: ReadCatalogView };
export type OpenEventTarget = {
  signal: AbortSignal;
  apply: (notice: WorkspaceNotice, signal: AbortSignal) => Promise<void>;
};
export const ChannelEventTargetContext = createContext<{
  active: RefObject<OpenEventTarget | null>;
  catalog: RefObject<CatalogTarget | null>;
  retry: () => void;
  scheduledPosts: ReturnType<typeof createScheduledPostList>;
  workingDrafts: ReturnType<typeof createWorkingDraftList>;
} | null>(null);

export function useAccountPostObserver(
  account: WorkspaceConnection | null,
  sessionIssue: (issue: "session" | "unauthorized") => void,
  onPolicyChanged?: () => void,
  readState?: {
    preferredTeam?: string | null;
    check: ReadStateCheck;
    report: (error: unknown) => void;
  },
) {
  const active = useRef<OpenEventTarget | null>(null);
  const catalog = useRef<CatalogTarget | null>(null);
  const [scheduledPosts] = useState(() =>
    createScheduledPostList(sessionIssue),
  );
  const [workingDrafts] = useState(() => createWorkingDraftList(sessionIssue));
  const resume = useRef<(() => void) | null>(null);
  const retry = useCallback(() => resume.current?.(), []);
  const refreshPolicy = useEffectEvent(() => onPolicyChanged?.());
  const readSettings = useEffectEvent(() => readState);
  useEffect(() => {
    if (!account) return;
    const owner = new AbortController();
    const current = account;
    const audience = liveChannelAudience(current);
    const visits = channelVisitsFor(current);
    let policyQueued = false;
    let policyGeneration = 0;
    async function apply(notice: ChannelEventNotice, delivery: AbortSignal) {
      owner.signal.throwIfAborted();
      delivery.throwIfAborted();
      if (notice.kind === "profilePicture") {
        current.lifetime.throwIfAborted();
        publishAvatarRevision(current, {
          id: notice.userId,
          lastPictureUpdate: notice.lastPictureUpdate,
        });
        return;
      }
      // Scheduling reads never gate the receipts for the shared subscription.
      if (
        notice.kind === "ownScheduledPostChange" ||
        notice.kind === "reconcile"
      )
        scheduledPosts.invalidate(current);
      if (notice.kind === "ownDraftChange" || notice.kind === "reconcile")
        workingDrafts.invalidate(current, notice.kind === "reconcile");
      if (notice.kind === "ownChannelMembership") {
        workingDrafts.membership(
          current,
          notice.channelId,
          notice.change === "joined",
        );
      }
      if (
        notice.kind !== "ownReadChange" &&
        notice.kind !== "posts" &&
        notice.kind !== "reconcile" &&
        notice.kind !== "reactions"
      )
        return;
      const signal = AbortSignal.any([owner.signal, delivery]);

      const state = readSettings();
      const team = state?.preferredTeam;
      const ids = changedChannels(notice);
      const catalogs =
        team && ids !== undefined
          ? visits.afterPending(() => {
              signal.throwIfAborted();
              return current.refreshReadSidebars(
                team,
                ids,
                signal,
                visits.publishMany,
                state.check,
                (id) => {
                  const target = catalog.current;
                  return target?.teamId === id ? target.view : undefined;
                },
              );
            })
          : undefined;
      const workspace = applyWorkspace(notice, delivery);
      if (notice.kind !== "reconcile") {
        if (!catalogs) return workspace;
        await reconcileReadScopes(signal, [catalogs, workspace]);
      } else {
        // A catalog can finish after the native queue advances to the next post.
        void catalogs?.catch((error) => {
          if (!signal.aborted) state?.report(error);
        });
        await reconcileReadScopes(signal, [
          workspace,
          reconcileVisibleAvatars(current, signal, sessionIssue),
        ]);
      }
      signal.throwIfAborted();
    }
    async function applyWorkspace(
      notice: WorkspaceNotice,
      delivery: AbortSignal,
    ) {
      while (active.current) {
        delivery.throwIfAborted();
        const target = active.current;
        const signal = AbortSignal.any([owner.signal, delivery, target.signal]);
        try {
          await target.apply(notice, signal);
          signal.throwIfAborted();
          return;
        } catch (error) {
          owner.signal.throwIfAborted();
          delivery.throwIfAborted();
          if (!target.signal.aborted || active.current === target) throw error;
          // Selecting a different channel ends only this view. Recheck the
          // delivery against the replacement before acknowledging it.
        }
      }
    }
    function start() {
      resume.current = null;
      // Replay invalidations can arrive before the signed writer is available.
      void current
        .observeChannelEvents(
          apply,
          owner.signal,
          audience.socketChanged,
          (change) => {
            switch (change.kind) {
              case "membership":
                audience.membership(change.channelId, change.own);
                break;
              case "teamDeparture":
                audience.teamDeparture(change.teamId, change.own);
                break;
              case "activeMembersChanged":
                audience.activeMembersChanged();
                break;
              case "readingPaused":
                audience.pauseReading();
                break;
              case "policyChanged":
                if (change.policyGeneration <= policyGeneration) break;
                policyGeneration = change.policyGeneration;
                if (change.freshQueue) audience.freshQueue();
                if (!policyQueued) {
                  policyQueued = true;
                  queueMicrotask(() => {
                    policyQueued = false;
                    if (!owner.signal.aborted && !current.lifetime.aborted)
                      refreshPolicy();
                  });
                }
                break;
            }
          },
        )
        .catch((error) => {
          if (owner.signal.aborted) return;
          const issue = workspaceFailure(error, "network");
          if (issue === "session" || issue === "unauthorized")
            sessionIssue(issue);
          else resume.current = start;
        });
    }
    window.addEventListener("online", retry);
    start();
    return () => {
      window.removeEventListener("online", retry);
      resume.current = null;
      owner.abort();
    };
  }, [account, sessionIssue, retry, scheduledPosts, workingDrafts]);
  return { active, catalog, retry, scheduledPosts, workingDrafts };
}
