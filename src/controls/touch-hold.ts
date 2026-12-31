import { firesTouchEvents } from "./button-activation.ts";

// Android can select text in whatever replaces the held control, including
// a dialog in a portal. Block selection for the originating touch only.
export function preventSelectionDuringTouch(
  start: PointerEvent | TouchEvent,
  cancelHold: () => void,
) {
  const pointer = "pointerId" in start ? start.pointerId : undefined;
  const touch = "touches" in start ? start.touches[0].identifier : undefined;
  const target = start.target;
  let mouseTarget: Node | null = null;

  function prevent(event: Event) {
    // selectstart has no pointer ID. A separate mouse can select at its
    // own press target without ending the finger's hold.
    if (
      event.isTrusted &&
      event.target instanceof Node &&
      mouseTarget?.contains(event.target)
    )
      return;
    event.preventDefault();
  }
  function mouseDown(event: MouseEvent) {
    if (
      event.isTrusted &&
      event.button === 0 &&
      !firesTouchEvents(event) &&
      event.target instanceof Node
    )
      mouseTarget = event.target;
  }
  function mouseUp() {
    mouseTarget = null;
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
    target?.removeEventListener("ummka-edge-drag", cancelHold);
    document.removeEventListener("selectstart", prevent, true);
    window.removeEventListener("mousedown", mouseDown, true);
    window.removeEventListener("mouseup", mouseUp, true);
    window.removeEventListener("blur", release);
    window.removeEventListener("pointerdown", restart, true);
    window.removeEventListener("pointerup", pointerEnded, true);
    window.removeEventListener("pointercancel", pointerEnded, true);
    window.removeEventListener("touchstart", restart, true);
    target?.removeEventListener("touchend", touchEnded, true);
    target?.removeEventListener("touchcancel", touchEnded, true);
  }

  // Back owns this drag, but keep the selection guard until release.
  target?.addEventListener("ummka-edge-drag", cancelHold);
  document.addEventListener("selectstart", prevent, true);
  window.addEventListener("mousedown", mouseDown, true);
  window.addEventListener("mouseup", mouseUp, true);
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
