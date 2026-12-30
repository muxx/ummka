import { useLayoutEffect, useState } from "react";

// A stable operation identity restarts the delay even if React batches
// cancellation and replacement without rendering an inactive frame.
export type VisibilityTrigger = boolean | object;

export function useDelayedVisibility(
  active: VisibilityTrigger,
  delayMs = 1000,
) {
  const [shown, setShown] = useState<VisibilityTrigger>(false);
  useLayoutEffect(() => {
    if (!active) {
      setShown(false);
      return;
    }
    const timer = window.setTimeout(() => setShown(() => active), delayMs);
    return () => window.clearTimeout(timer);
  }, [active, delayMs]);
  return !!active && shown === active;
}

export function useRefreshVisibility(
  active: VisibilityTrigger,
  delayMs = 5_000,
) {
  return useDelayedVisibility(active, delayMs);
}
