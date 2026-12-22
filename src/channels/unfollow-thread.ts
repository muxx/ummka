import type { EntryLanguage } from "../entry/language.ts";
import { mutationFailure } from "../mattermost/mutation-error.ts";
import type { openAccountRestConnection } from "../mattermost/native-rest.ts";
import { threadInboxCopy } from "./thread-inbox-copy.ts";
import { threadSubscriptionWrites } from "./thread-subscription-writes.ts";
import type { ReportWorkspaceFeedback } from "./WorkspaceFeedback.tsx";
import { workspaceFailure } from "./workspace-data.ts";

export async function unfollowThread({
  account,
  teamId,
  rootId,
  channelId,
  locale,
  report,
  sessionIssue,
}: {
  account: Pick<
    Awaited<ReturnType<typeof openAccountRestConnection>>,
    "lifetime" | "setThreadFollowing" | "readThreadPage"
  >;
  teamId: string;
  rootId: string;
  channelId: string;
  locale: EntryLanguage;
  report: ReportWorkspaceFeedback;
  sessionIssue: (issue: "session" | "unauthorized") => void;
}) {
  const writes = threadSubscriptionWrites(account.lifetime);
  const text = threadInboxCopy[locale];
  const retry = writes.retryUnfollow(rootId);
  if (retry) {
    await retry;
    return;
  }
  if (writes.isUnfollowed(rootId)) return;
  let acknowledged = false;
  const notify = (message: string, tone: "error" | "success" = "error") =>
    report(message, { scope: "account", tone });

  await writes.run(
    rootId,
    async (check, observation) => {
      const beforeWrite = observation();
      if (!check) {
        try {
          await account.setThreadFollowing(
            teamId,
            { id: rootId, rootId: null },
            false,
            account.lifetime,
          );
          acknowledged = true;
        } catch (error) {
          if (account.lifetime.aborted) return;
          const mutation = await mutationFailure(error).catch(() => undefined);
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
        if (
          check ||
          !acknowledged ||
          (observation() !== beforeWrite && observation().following === true)
        ) {
          let previous: ReturnType<typeof observation>;
          do {
            previous = observation();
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
          } while (observation() !== previous);
        }
      } catch (error) {
        if (account.lifetime.aborted) return;
        const failure = workspaceFailure(error, "network");
        if (failure === "unauthorized" || failure === "session")
          sessionIssue(failure);
        notify(text.unfollowUnknown);
        return "check";
      }
      if (
        (!acknowledged && following) ||
        (observation().following === true && !following)
      ) {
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
