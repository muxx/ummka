// Android can select text in whatever replaces the held control, including
// a dialog in a portal. Block selection for the originating touch only.
export function preventSelectionDuringTouch(start: PointerEvent | TouchEvent) {
  const pointer = "pointerId" in start ? start.pointerId : undefined;
  const touch = "touches" in start ? start.touches[0].identifier : undefined;
  const target = start.target;

  function prevent(event: Event) {
    event.preventDefault();
  }
  function pointerEnded(event: PointerEvent) {
    if (event.pointerId === pointer) release();
  }
  function touchEnded(event: Event) {
    const { touches } = event as TouchEvent;
    for (let i = 0; i < touches.length; i++) {
      if (touches[i].identifier === touch) return;
    }
    release();
  }
  // Recover from a missed release on the next independent touch.
  function restart(event: PointerEvent | TouchEvent) {
    if (
      "pointerId" in event
        ? event.pointerType === "touch" && event.isPrimary
        : event.touches.length === 1
    )
      release();
  }
  function release() {
    // Older Android WebViews ignore the signal option on event listeners.
    document.removeEventListener("selectstart", prevent, true);
    window.removeEventListener("blur", release);
    window.removeEventListener("pointerdown", restart, true);
    window.removeEventListener("pointerup", pointerEnded, true);
    window.removeEventListener("pointercancel", pointerEnded, true);
    window.removeEventListener("touchstart", restart, true);
    target?.removeEventListener("touchend", touchEnded, true);
    target?.removeEventListener("touchcancel", touchEnded, true);
  }

  document.addEventListener("selectstart", prevent, true);
  window.addEventListener("blur", release);
  if (pointer !== undefined) {
    window.addEventListener("pointerdown", restart, true);
    window.addEventListener("pointerup", pointerEnded, true);
    window.addEventListener("pointercancel", pointerEnded, true);
  } else {
    // Touch Events keep dispatching to the original target after its removal.
    window.addEventListener("touchstart", restart, true);
    target?.addEventListener("touchend", touchEnded, true);
    target?.addEventListener("touchcancel", touchEnded, true);
  }
}
