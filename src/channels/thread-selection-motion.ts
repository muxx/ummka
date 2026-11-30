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
  node.setAttribute(marker, row ? "" : motion.direction);
  if (row)
    node.style.setProperty("--inbox-selection-offset", `${motion.offset}px`);

  let active = true;
  const finish = () => {
    if (!active) return;
    active = false;
    node.removeAttribute(marker);
    if (row) node.style.removeProperty("--inbox-selection-offset");
  };
  const animation = node
    .getAnimations({ subtree: row })
    .find((item) => "animationName" in item && item.animationName === name);
  if (animation) void animation.finished.then(finish, finish);
  else finish();
  return finish;
}
