import { type RefObject, useCallback } from "react";

export function useFocusOnRemoval(target: RefObject<HTMLElement | null>) {
  return useCallback(
    (control: HTMLElement | null) => {
      if (control)
        return () => {
          if (document.activeElement === control)
            target.current?.focus({ preventScroll: true });
        };
    },
    [target],
  );
}
