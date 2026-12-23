const mention = "bdi[data-mention-literal][data-copy-mention-display]";

/** Preserve literal file text and authored handles without changing the live selection. */
export function copyPublishedSelection(event: ClipboardEvent) {
  // The Android reader's capture listener has already enforced clipboard policy.
  const clipboard = event.clipboardData;
  if (event.defaultPrevented || !clipboard) return;
  if (
    event.target instanceof Element &&
    event.target.closest(
      "input, textarea, [contenteditable]:not([contenteditable=false])",
    )
  )
    return;
  const document = event.currentTarget as Document;
  const selection = document.getSelection();
  if (selection?.rangeCount !== 1 || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  const ancestor = range.commonAncestorContainer;
  const context =
    ancestor instanceof Element ? ancestor : ancestor.parentElement;
  if (context?.closest("[data-plain-document]")) {
    // The browser's rendered selection drops a final line feed.
    clipboard.setData("text/plain", range.toString());
    event.preventDefault();
    return;
  }
  const enclosing = context?.closest<HTMLElement>(mention);
  if (!enclosing && !context?.querySelector(mention)) return;

  const projection = document.createElement("template");
  projection.content.append(range.cloneContents());
  if (enclosing) {
    const literal = enclosing.dataset.mentionLiteral;
    if (
      !literal ||
      projection.content.textContent !== enclosing.dataset.copyMentionDisplay
    )
      return;
    projection.content.replaceChildren(literal);
  } else {
    let replaced = false;
    for (const label of projection.content.querySelectorAll<HTMLElement>(
      mention,
    )) {
      const literal = label.dataset.mentionLiteral;
      if (!literal || label.textContent !== label.dataset.copyMentionDisplay)
        continue;
      label.replaceWith(literal);
      replaced = true;
    }
    if (!replaced) return;
  }

  const html = projection.innerHTML;
  // Use browser text layout for line breaks and table separators. Keep the
  // projection outside the viewport and discard media before attaching it.
  for (const media of projection.content.querySelectorAll("img, svg"))
    media.remove();
  const text = document.createElement("div");
  text.inert = true;
  text.style.cssText =
    "position: fixed; inset: 0 auto auto -100000px; opacity: 0; pointer-events: none;";
  text.append(projection.content);
  document.body.append(text);
  try {
    // biome-ignore lint/performance/useDomNodeTextContent: Clipboard text preserves rendered paragraph and table boundaries.
    clipboard.setData("text/plain", text.innerText);
    clipboard.setData("text/html", html);
    event.preventDefault();
  } finally {
    text.remove();
  }
}
