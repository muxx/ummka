type ReplyMotion = "up" | "down" | "neutral";

type SelectionMotion =
  | { kind: "row"; offset: number }
  | { kind: "replies"; direction: ReplyMotion };

export function playThreadSelectionMotion(
  node: HTMLElement,
  motion: SelectionMotion,
) {
  if (!window.matchMedia?.("(prefers-reduced-motion: no-preference)").matches)
    return;

  const row = motion.kind === "row";
  const marker = row ? "data-selection-slide" : "data-selection-motion";
  const name = row ? "thread-row-glide" : "thread-replies-enter";
  const replies = row
    ? []
    : Array.from(
        node.querySelectorAll(
          ":scope > .timeline-day-group > :is(.timeline-day, .thread-reply)",
        ),
      );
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
