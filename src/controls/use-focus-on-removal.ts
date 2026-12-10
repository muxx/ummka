import { type RefObject, useCallback } from "react";

export function useFocusOnRemoval(target: RefObject<HTMLElement | null>) {
  return useCallback(
    (control: HTMLElement | null) => {
      if (control)
        return () => {
          if (control.contains(control.ownerDocument.activeElement))
            target.current?.focus({ preventScroll: true });
        };
    },
    [target],
  );
}
