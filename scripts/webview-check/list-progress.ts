export function checkPixels(label: string, actual: number, expected: number) {
  if (Math.abs(actual - expected) > 1)
    throw Error(`${label}: expected ${expected} CSS px, got ${actual}`);
}

export function checkProgressGap(
  header: Element,
  dot: Element,
  leadingActions: boolean,
) {
  const edge = leadingActions
    ? header
    : header.querySelector(".pane-header-actions");
  if (!edge) throw Error("Missing list header actions");
  const bounds = edge.getBoundingClientRect();
  const gap =
    (leadingActions ? bounds.right : bounds.left) -
    dot.getBoundingClientRect().right;
  if (Math.abs(gap - (leadingActions ? 16 : 8)) > 0.5)
    throw Error(`Unexpected list progress spacing: ${gap}`);
}

// Exercise the real header layout without holding a request for five seconds.
export function checkListProgress(header: Element, leadingActions: boolean) {
  const progress = header.querySelector<HTMLElement>(".list-refresh");
  if (!progress) throw Error("Missing list progress slot");
  const visible = progress.hasAttribute("data-visible");
  const narrow = progress.hasAttribute("data-narrow");
  const actions = header.querySelector(".pane-header-actions");
  const left = actions?.getBoundingClientRect().left;
  try {
    progress.setAttribute("data-visible", "");
    for (const dotOnly of [true, false]) {
      progress.toggleAttribute("data-narrow", dotOnly);
      const box = progress.getBoundingClientRect();
      const bounds = header.getBoundingClientRect();
      checkPixels(
        "List progress center",
        (box.top + box.bottom) / 2,
        (bounds.top + bounds.bottom) / 2,
      );
      if (dotOnly) checkPixels("List progress dot", box.width, 6);
      if (!leadingActions && actions && left !== undefined)
        checkPixels(
          "List action position",
          actions.getBoundingClientRect().left,
          left,
        );
      checkProgressGap(header, progress, leadingActions);
    }
  } finally {
    progress.toggleAttribute("data-visible", visible);
    progress.toggleAttribute("data-narrow", narrow);
  }
}
