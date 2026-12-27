import { type RefObject, useCallback } from "react";

export function useFocusOnRemoval<T extends HTMLElement = HTMLElement>(
  target: RefObject<HTMLElement | null>,
  source?: RefObject<T | null>,
) {
  return useCallback(
    (control: T | null) => {
      if (!control) return;
      if (source) source.current = control;
      return () => {
        if (control.contains(control.ownerDocument.activeElement))
          target.current?.focus({ preventScroll: true });
        if (source) source.current = null;
      };
    },
    [target, source],
  );
}

// The original control may be hidden or gone after the window changes layout.
export function returnWindowFocus(
  previous: Element | null,
  surface: Element | null,
) {
  if (previous instanceof HTMLElement && previous.isConnected) {
    previous.focus({ preventScroll: true });
    if (document.activeElement === previous) return;
  }
  const target =
    surface instanceof HTMLDialogElement
      ? surface
      : surface?.querySelector<HTMLElement>("[data-window-focus-target]");
  target?.focus({ preventScroll: true });
}
