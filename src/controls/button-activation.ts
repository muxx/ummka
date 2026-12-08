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
