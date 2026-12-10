export function revealInForm(
  body: HTMLElement,
  target: HTMLElement,
  start = target,
) {
  const viewport = body.getBoundingClientRect();
  const targetBounds = target.getBoundingClientRect();
  // Keep the preceding field visible as space permits. A long message starts
  // at the top of the scroll area so its first line can still be read.
  const top = Math.min(
    targetBounds.top,
    Math.max(
      start.getBoundingClientRect().top,
      targetBounds.bottom - viewport.height,
    ),
  );
  const bottom = Math.min(targetBounds.bottom, top + viewport.height);
  if (top < viewport.top) body.scrollTop += top - viewport.top;
  else if (bottom > viewport.bottom) body.scrollTop += bottom - viewport.bottom;
}
