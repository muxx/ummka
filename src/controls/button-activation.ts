import type { KeyboardEvent } from "react";

export function guardButtonActivation(
  event: KeyboardEvent<HTMLElement>,
  disabled = false,
) {
  // Held keys can follow focus between a dialog and its opener.
  if (
    (event.repeat || disabled) &&
    (event.key === "Enter" || event.key === " ")
  )
    event.preventDefault();
}

// Chromium distinguishes a mouse from compatibility events after a tap.
// Other engines can leave the source unknown.
export function firesTouchEvents(
  event: MouseEvent & {
    sourceCapabilities?: { firesTouchEvents: boolean } | null;
  },
) {
  return event.sourceCapabilities?.firesTouchEvents;
}

// An aria-disabled button stays focusable. Ignore pointer releases from
// presses that started disabled, but allow keyboard and assistive clicks.
const disabledPresses = new WeakSet<HTMLButtonElement>();
export function rememberPress(event: React.PointerEvent<HTMLButtonElement>) {
  const button = event.currentTarget;
  if (button.getAttribute("aria-disabled") === "true")
    disabledPresses.add(button);
  else disabledPresses.delete(button);
}

export function startedDisabled(event: React.MouseEvent<HTMLButtonElement>) {
  return event.detail > 0 && disabledPresses.has(event.currentTarget);
}
