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
