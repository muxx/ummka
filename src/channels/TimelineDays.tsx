import { Component, type ReactNode, useContext, useMemo } from "react";
import { isAndroid } from "../build-platform.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import type { TimelineMessage } from "./conversation-rows.ts";
import type { TimelineAuthor } from "./TimelinePost.tsx";

import {
  OwnPublishedPost,
  type PostSurface,
  timelinePostPresentation,
} from "./use-own-published-post.ts";

type Props = {
  surface?: PostSurface;
  messages: readonly TimelineMessage[];
  locale: string;
  timeZone?: string;
  author: TimelineAuthor;
  boundary?: { index: number; node: ReactNode };
  unknownDate: string;
  children: (post: TimelineMessage, continuation: boolean) => ReactNode;
};

function separatesGroup(post: Pick<LocalPost, "fromWebhook" | "type">) {
  return (
    post.fromWebhook !== false ||
    post.type.startsWith("system_") ||
    post.type === "burn_on_read"
  );
}

// A plain composer submission already has enough information to group it.
// Failed attempts retain their own heading and recovery controls.
function groupMember(row: TimelineMessage) {
  const local = row.outgoing;
  if (!local) return row;
  if (
    (local.state.kind !== "sending" && local.state.kind !== "delivered") ||
    local.publication?.priority ||
    local.publication?.props
  )
    return undefined;
  return {
    ...row,
    channelId: local.channelId,
    rootId: local.rootId,
    displayPriority: "standard",
    fromWebhook: false,
    type: "",
    aiAttribution: { kind: "none" } as const,
  };
}

function continues(
  previous: ReturnType<typeof groupMember>,
  post: ReturnType<typeof groupMember>,
  author: TimelineAuthor,
) {
  if (
    !previous ||
    !post ||
    previous.channelId !== post.channelId ||
    previous.rootId !== post.rootId ||
    previous.userId !== post.userId ||
    post.createAt < previous.createAt ||
    post.createAt - previous.createAt >= 300_000 ||
    post.editAt > 0 ||
    post.displayPriority !== "standard" ||
    previous.displayPriority === undefined ||
    separatesGroup(previous) ||
    separatesGroup(post)
  )
    return false;
  const before = previous.aiAttribution;
  const current = post.aiAttribution;
  if (
    !before ||
    !current ||
    (isAndroid && author(post.userId)?.isBot !== false)
  )
    return false;
  return current.kind === "none"
    ? before.kind === "none"
    : !current.hasUsername &&
        before.kind === "source" &&
        before.userId === current.userId;
}

type Day = {
  key: string;
  calendar: string;
  full: string;
  label: string;
  iso?: string;
  rows: ReactNode[];
};

function messageLinks(row: HTMLElement, href: string) {
  return Array.from(
    row.querySelectorAll<HTMLAnchorElement>(
      ".published-post a[data-published-link]",
    ),
  ).filter((anchor) => anchor.href === href);
}

class TimelineDayGroups extends Component<{ days: readonly Day[] }> {
  private firstDay: HTMLDivElement | null = null;
  private rememberFirstDay = (element: HTMLDivElement | null) => {
    this.firstDay = element;
  };

  // The canonical timestamp can move the row under another date header.
  getSnapshotBeforeUpdate() {
    const anchor = this.firstDay?.ownerDocument.activeElement;
    if (
      !(anchor instanceof HTMLAnchorElement) ||
      !anchor.hasAttribute("data-published-link")
    )
      return null;
    const row = anchor.closest<HTMLElement>("[data-post-id][data-outgoing]");
    const pane = this.firstDay?.parentElement;
    if (!row?.dataset.postId || !pane?.contains(row)) return null;
    const links = messageLinks(row, anchor.href);
    const index = links.indexOf(anchor);
    return index < 0
      ? null
      : { anchor, pendingId: row.dataset.postId, index, count: links.length };
  }

  componentDidUpdate(
    _previous: Readonly<{ days: readonly Day[] }>,
    _state: unknown,
    snapshot: ReturnType<TimelineDayGroups["getSnapshotBeforeUpdate"]>,
  ) {
    if (!snapshot || snapshot.anchor.isConnected) return;
    const pane = this.firstDay?.parentElement;
    if (!pane || pane.ownerDocument.activeElement !== pane.ownerDocument.body)
      return;
    const row = pane.querySelector<HTMLElement>(
      `[data-local-id="${CSS.escape(snapshot.pendingId)}"]:not([data-outgoing])`,
    );
    if (!row) return;
    const links = messageLinks(row, snapshot.anchor.href);
    if (links.length === snapshot.count)
      links[snapshot.index]?.focus({ preventScroll: true });
  }

  render() {
    return this.props.days.map(({ key, full, label, iso, rows }, index) => (
      <div
        key={key}
        className="timeline-day-group"
        ref={index === 0 ? this.rememberFirstDay : undefined}
      >
        <div className="timeline-day">
          {iso ? (
            <time dateTime={iso} aria-description={full} data-tooltip={full}>
              {label}
            </time>
          ) : (
            <span>{label}</span>
          )}
        </div>
        {rows}
      </div>
    ));
  }
}

export function TimelineDays({
  messages,
  surface = "channel",
  locale,
  timeZone,
  author,
  boundary,
  unknownDate,
  children,
}: Props) {
  const own = useContext(OwnPublishedPost);
  const formats = useMemo(
    () => ({
      key: new Intl.DateTimeFormat("sv-SE", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        timeZone,
      }),
      full: new Intl.DateTimeFormat(locale, { dateStyle: "full", timeZone }),
      label: new Intl.DateTimeFormat(locale, {
        weekday: "long",
        month: "long",
        day: "numeric",
        timeZone,
      }),
    }),
    [locale, timeZone],
  );
  const days: Day[] = [];
  const occurrences = new Map<string, number>();
  let day: Day | undefined;
  let previous: ReturnType<typeof groupMember>;
  for (const [index, post] of messages.entries()) {
    if (index === boundary?.index) {
      day?.rows.push(boundary.node);
      previous = undefined;
    }
    const date = new Date(post.createAt);
    const valid = Number.isFinite(date.getTime());
    const calendar = valid ? formats.key.format(date) : "unknown";
    if (day?.calendar !== calendar) {
      previous = undefined;
      const full = valid ? formats.full.format(date) : unknownDate;
      const occurrence = occurrences.get(calendar) ?? 0;
      occurrences.set(calendar, occurrence + 1);
      day = {
        key: `${calendar}-${occurrence}`,
        calendar,
        full,
        iso: valid ? date.toISOString() : undefined,
        label: valid ? formats.label.format(date) : unknownDate,
        rows: [],
      };
      days.push(day);
    }
    const member = groupMember(
      own ? timelinePostPresentation(post, own, surface).post : post,
    );
    day.rows.push(children(post, continues(previous, member, author)));
    previous = valid ? member : undefined;
  }
  return (
    <>
      {boundary?.index === 0 && boundary.node}
      <TimelineDayGroups days={days} />
      {boundary &&
        boundary.index > 0 &&
        boundary.index === messages.length &&
        boundary.node}
    </>
  );
}
