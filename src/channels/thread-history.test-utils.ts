import type { Mock } from "vitest";
import { channelPostChange } from "../mattermost/channel-post-records.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

// Workspace tests mock the HTTP page and its native transaction together.
// Model committed rows independently of the React reader's lifetime.
export function threadHistoryFixture(
  read: Mock<WorkspaceConnection["readThreadPage"]>,
): WorkspaceConnection["readThreadWindow"] {
  const committed = new Map<
    string,
    { root: LocalPost; replies: Map<string, LocalPost> }
  >();
  const applied = new WeakSet<object>();
  return async (query) => {
    for (const result of read.mock.settledResults) {
      if (
        result.type !== "fulfilled" ||
        result.value.kind !== "page" ||
        applied.has(result.value)
      )
        continue;
      const page = result.value;
      applied.add(page);
      const local = (post: typeof page.root) => {
        if (post.storedBody) return post.storedBody;
        if (!post.channelId) throw Error("Missing fixture channel");
        const change = channelPostChange(post.channelId, post.id, post, {
          collapsedThreads: query.collapsedThreads,
          cardObservation: post,
        });
        if (change.kind !== "save") throw Error("Invalid fixture row");
        return {
          ...change,
          ...(post.reactions && { reactions: post.reactions }),
          acknowledgements: post.acknowledgements,
        };
      };
      const root = local(page.root);
      const replies = committed.get(root.id)?.replies ?? new Map();
      for (const row of page.replies) replies.set(row.id, local(row));
      committed.set(root.id, { root, replies });
    }
    const current = committed.get(query.rootId);
    if (!current) return { kind: "missing" };
    return {
      kind: "ready",
      root: current.root,
      replies: [...current.replies.values()].sort(
        (a, b) => a.createAt - b.createAt || a.id.localeCompare(b.id),
      ),
      up: { kind: "end" },
      down: { kind: "end" },
    };
  };
}
