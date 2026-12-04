import {
  type LocalChannelWindow,
  type LocalPost,
  localHistoryWindowLimit,
} from "../mattermost/local-history.ts";
import type { TimelineAccount } from "./timeline-reader.ts";

// Each SQLite read stays bounded. A visible span grows only across neighbors
// confirmed by SQLite, and uses the old window solely to identify its extent.
export async function readVisitedSpan(
  account: Pick<TimelineAccount, "readChannelWindow">,
  scope: { channelId: string; collapsedThreads: boolean },
  page: LocalChannelWindow,
  previous: LocalChannelWindow | undefined,
  signal: AbortSignal,
): Promise<LocalChannelWindow> {
  if (!previous?.posts.length || !page.posts.length) return page;
  const prior = new Map(previous.posts.map((post, i) => [post.id, i]));
  const mounted = new Set(page.posts.map((post) => post.id));
  let result = page;
  for (const direction of ["newer", "older"] as const) {
    const older = direction === "older";
    const limit = previous.posts[older ? previous.posts.length - 1 : 0].id;
    let remaining = previous.posts.length + 1;
    for (;;) {
      signal.throwIfAborted();
      const edge = result[direction];
      if (edge.kind !== "more" || mounted.has(edge.postId)) break;
      const index = prior.get(edge.postId);
      if (index === undefined) break;
      const count = older ? previous.posts.length - index : index + 1;
      if (count >= remaining) break;
      remaining = count;
      const boundary = older ? result.posts.at(-1) : result.posts[0];
      if (!boundary) break;
      const size = Math.min(count, localHistoryWindowLimit - 1);
      const slice = await account.readChannelWindow({
        ...scope,
        kind: "around",
        ...(previous.gapsBefore?.length && { includeGaps: true }),
        postId: boundary.id,
        older: older ? size : 0,
        newer: older ? 0 : size,
      });
      signal.throwIfAborted();
      if (!slice) break;
      // SQLite can return an explicitly reconfirmed post below an existing
      // cutoff. Only a *new* restriction invalidates rows read earlier.
      if (slice.firstInaccessiblePostTime > page.firstInaccessiblePostTime)
        return restrictedPage(result, slice.firstInaccessiblePostTime);
      const ordered = older ? slice.posts : [...slice.posts].reverse();
      if (ordered[0]?.id !== boundary.id || ordered[1]?.id !== edge.postId)
        break;
      const last = ordered.findIndex((post) => post.id === limit);
      const next = last > 0 ? ordered.slice(1, last + 1) : ordered.slice(1);
      const outside = last > 0 ? ordered[last + 1] : undefined;
      if (next.some((post) => mounted.has(post.id))) break;
      for (const post of next) mounted.add(post.id);
      const posts = older
        ? result.posts.concat(next)
        : next.reverse().concat(result.posts);
      const gaps = new Set([
        ...(result.gapsBefore ?? []),
        ...(slice.gapsBefore ?? []),
      ]);
      result = {
        ...result,
        ...(gaps.size && {
          gapsBefore: posts
            .slice(0, -1)
            .filter((post) => gaps.has(post.id))
            .map((post) => post.id),
        }),
        posts,
        [direction]: outside
          ? { kind: "more", postId: outside.id }
          : slice[direction],
      };
      if (last > 0) break;
    }
  }
  return result;
}

export function restrictedPage(
  page: LocalChannelWindow,
  cutoff: number,
  excludes?: (post: LocalPost) => boolean,
): LocalChannelWindow {
  if (!cutoff && !page.firstInaccessiblePostTime && !excludes) return page;
  const boundary = Math.max(cutoff, page.firstInaccessiblePostTime);
  const posts = page.posts.filter(
    (post) => post.createAt > boundary && !excludes?.(post),
  );
  if (
    posts.length === page.posts.length &&
    boundary === page.firstInaccessiblePostTime
  )
    return page;
  // Keep the gap between the remaining blocks when its first row loses access.
  let gapsBefore = page.gapsBefore;
  if (gapsBefore?.length && posts.length !== page.posts.length) {
    const gaps = new Set(gapsBefore);
    gapsBefore = [];
    let visible = 0;
    let crossed = false;
    for (const post of page.posts) {
      if (post === posts[visible]) {
        if (crossed && visible > 0) gapsBefore.push(posts[visible - 1].id);
        visible++;
        crossed = false;
      }
      if (gaps.has(post.id)) crossed = true;
    }
  }
  return {
    ...page,
    posts,
    ...(gapsBefore && { gapsBefore }),
    firstInaccessiblePostTime: boundary,
    older: page.posts.some((post) => post.createAt <= boundary)
      ? { kind: "end" }
      : page.older,
  };
}
