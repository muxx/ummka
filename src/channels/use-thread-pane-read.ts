import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { ResponseError } from "../../vendor/mattermost/index.js";
import type {
  AccountThreadReads,
  ThreadReadVisit,
} from "../mattermost/thread-read-coordination.ts";
import type {
  ThreadInboxModel,
  ThreadInboxRow,
} from "./use-workspace-thread-inbox.ts";
import { workspaceFailure } from "./workspace-data.ts";

type Mark = Pick<ThreadInboxRow, "unreadReplies" | "lastViewedAt">;

export function useThreadPaneRead(
  reads: AccountThreadReads | undefined,
  inbox: ThreadInboxModel | null | undefined,
  teamId: string,
  channelId: string,
  rootId: string,
  initial: Mark | undefined,
  online: boolean,
  sessionIssue: (issue: "session" | "unauthorized") => void,
) {
  const [visit, setVisit] = useState<ThreadReadVisit>();
  const [listed] = useState(
    () =>
      initial ??
      inbox
        ?.getSnapshot()
        .page.rows?.find(
          (row) => row.id === rootId && row.post?.channelId === channelId,
        ),
  );
  const [observation, setObservation] = useState<Mark | null>();
  const [denied, setDenied] = useState(false);
  useLayoutEffect(() => {
    if (!inbox || !reads) return;
    const active = reads.visit({ teamId, channelId, rootId });
    setVisit(active);
    return () => {
      if (inbox.isRootUnavailable(rootId)) active.revoke();
      active.detach();
    };
  }, [reads, inbox, teamId, channelId, rootId]);

  const handleError = useCallback(
    (error: unknown, active: ThreadReadVisit, onRevoked?: () => void) => {
      const issue = workspaceFailure(error, "network");
      if (issue === "session" || issue === "unauthorized") sessionIssue(issue);
      else if (
        error instanceof ResponseError &&
        error.response.status === 403
      ) {
        onRevoked?.();
        active.revoke();
        inbox?.revokeRoot(rootId);
        setDenied(true);
      }
    },
    [inbox, rootId, sessionIssue],
  );

  useEffect(() => {
    if (
      !online ||
      !visit ||
      listed ||
      observation !== undefined ||
      denied ||
      visit.getAutoReview()
    )
      return;
    const request = new AbortController();
    void visit.observe(request.signal).then(
      (mark) => {
        if (!request.signal.aborted) setObservation(mark);
      },
      (error: unknown) => {
        if (request.signal.aborted) return;
        handleError(error, visit);
        setObservation(null);
      },
    );
    return () => request.abort();
  }, [online, visit, listed, observation, denied, handleError]);

  async function confirmView(signal: AbortSignal) {
    if (!inbox || !visit || !online || inbox.isRootUnavailable(rootId)) return;
    try {
      const outcome = await visit.auto(signal);
      if (outcome.kind === "confirmed" && !inbox.isRootUnavailable(rootId))
        await inbox.confirmRead(outcome.mark);
      if (outcome.kind === "unknown") {
        if (!signal.aborted) handleError(outcome.error, visit);
      } else if ("error" in outcome && outcome.error !== undefined)
        throw outcome.error;
    } catch (error) {
      if (!signal.aborted) handleError(error, visit);
      throw error;
    }
  }

  async function checkView(signal: AbortSignal, onRevoked: () => void) {
    if (!visit?.getAutoReview() || !inbox || inbox.isRootUnavailable(rootId))
      return;
    try {
      const { following: _following, ...mark } = await visit.observe(signal);
      if (!signal.aborted && !inbox.isRootUnavailable(rootId))
        inbox.observeRead(mark);
    } catch (error) {
      if (!signal.aborted) handleError(error, visit, onRevoked);
    }
  }
  const mark = listed ?? observation;
  return {
    visit,
    denied,
    pending: Boolean(
      inbox &&
        online &&
        !listed &&
        observation === undefined &&
        !visit?.getAutoReview() &&
        !denied,
    ),
    lastViewedAt:
      mark && mark.unreadReplies > 0 ? mark.lastViewedAt : undefined,
    confirmView,
    checkView,
  };
}
