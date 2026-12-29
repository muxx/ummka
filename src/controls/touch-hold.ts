// A new input also ends the guard if the original target disappeared.
const releaseEvents = [
  "pointerup",
  "pointercancel",
  "pointerdown",
  "touchend",
  "touchcancel",
  "keydown",
];

function prevent(event: Event) {
  event.preventDefault();
}

function release(event: Event) {
  if ("isPrimary" in event && event.isPrimary === false) return;
  if ("touches" in event && (event as TouchEvent).touches.length) return;
  // Older Android WebViews ignore the signal option on event listeners.
  document.removeEventListener("selectstart", prevent, true);
  for (const type of releaseEvents)
    window.removeEventListener(type, release, true);
  window.removeEventListener("blur", release);
}

// Android can start selecting text in whatever replaces the held control.
// Guard the gesture across the document, including dialogs opened in a portal.
export function preventSelectionDuringTouch() {
  document.addEventListener("selectstart", prevent, true);
  for (const type of releaseEvents)
    window.addEventListener(type, release, true);
  window.addEventListener("blur", release);
}
