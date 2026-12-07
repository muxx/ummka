import { useEffect, useState } from "react";

export function useMinuteClock(active = true, wakeAt?: number | null) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const time = Date.now();
      setNow(time);
      const minute = 60_000 - (time % 60_000);
      const delay =
        wakeAt && wakeAt > time ? Math.min(wakeAt - time, minute) : minute;
      timer = setTimeout(tick, delay);
    };
    tick();
    return () => clearTimeout(timer);
  }, [active, wakeAt]);
  return now;
}
