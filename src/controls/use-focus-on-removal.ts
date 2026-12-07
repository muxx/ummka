import { type RefObject, useCallback } from "react";

export function useFocusOnRemoval(target: RefObject<HTMLButtonElement | null>) {
  return useCallback(
    (button: HTMLButtonElement | null) => {
      if (button)
        return () => {
          if (document.activeElement === button)
            target.current?.focus({ preventScroll: true });
        };
    },
    [target],
  );
}
