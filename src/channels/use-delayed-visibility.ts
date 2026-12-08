import { useLayoutEffect, useState } from "react";

export function useDelayedVisibility(refreshing: boolean, delayMs = 1000) {
  const [visible, setVisible] = useState(false);
  useLayoutEffect(() => {
    if (!refreshing) {
      setVisible(false);
      return;
    }
    const timer = window.setTimeout(() => setVisible(true), delayMs);
    return () => window.clearTimeout(timer);
  }, [refreshing, delayMs]);
  return refreshing && visible;
}
