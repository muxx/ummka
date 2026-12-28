import { motionPreference } from "../appearance/motion.ts";

type ReplyMotion = "up" | "down" | "neutral";

type SelectionMotion =
  | { kind: "row"; offset: number }
  | { kind: "replies"; direction: ReplyMotion; replyIds: readonly string[] };

function replyEntranceRows(feed: HTMLElement, ids: readonly string[]) {
  const wanted = new Set(ids);
  const targets: Element[] = [];
  for (const day of feed.querySelectorAll(":scope > .timeline-day-group")) {
    const replies = [
      ...day.querySelectorAll<HTMLElement>(":scope > .thread-reply"),
    ].filter((row) => {
      const id =
        row.querySelector<HTMLElement>("[data-post-id]")?.dataset.postId;
      return id !== undefined && wanted.has(id);
    });
    if (!replies.length) continue;
    const label = day.querySelector(":scope > .timeline-day");
    if (label) targets.push(label);
    targets.push(...replies);
  }
  return targets;
}

export function threadReplyEntranceY(row: HTMLElement) {
  const animated = row.closest(".thread-reply[data-selection-enter]");
  if (!animated) return 0;
  // The keyframe uses only pixel translations. Park the layout, not the paint offset.
  return (
    Number.parseFloat(
      getComputedStyle(animated).translate?.split(" ")[1] ?? "",
    ) || 0
  );
}

export function playThreadSelectionMotion(
  node: HTMLElement,
  motion: SelectionMotion,
) {
  if (!motionPreference()?.matches) return;

  const row = motion.kind === "row";
  const marker = row ? "data-selection-slide" : "data-selection-motion";
  const name = row ? "thread-row-glide" : "thread-replies-enter";
  const replies = row ? [] : replyEntranceRows(node, motion.replyIds);
  if (!row && !replies.length) return;
  node.setAttribute(marker, row ? "" : motion.direction);
  for (const reply of replies) reply.setAttribute("data-selection-enter", "");
  if (row)
    node.style.setProperty("--inbox-selection-offset", `${motion.offset}px`);

  let active = true;
  const finish = () => {
    if (!active) return;
    active = false;
    node.removeAttribute(marker);
    for (const reply of replies) reply.removeAttribute("data-selection-enter");
    if (row) node.style.removeProperty("--inbox-selection-offset");
  };
  const animations = node
    .getAnimations({ subtree: true })
    .filter((item) => "animationName" in item && item.animationName === name);
  if (animations.length)
    void Promise.allSettled(animations.map(({ finished }) => finished)).then(
      finish,
    );
  else finish();
  return finish;
}
