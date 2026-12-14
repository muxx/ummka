import { useSyncExternalStore } from "react";

const reduce = "(prefers-reduced-motion: reduce)";

function subscribe(change: () => void) {
  const query = window.matchMedia?.(reduce);
  query?.addEventListener("change", change);
  return () => query?.removeEventListener("change", change);
}

function prefersReducedMotion() {
  return window.matchMedia?.(reduce).matches ?? false;
}

/** The reader's reduced motion preference, updated when the system setting changes. */
export function useReducedMotion() {
  return useSyncExternalStore(subscribe, prefersReducedMotion, () => false);
}
