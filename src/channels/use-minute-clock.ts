import { useEffect, useState } from "react";

export function useMinuteClock(active = true) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const time = Date.now();
      setNow(time);
      timer = setTimeout(tick, 60_000 - (time % 60_000));
    };
    tick();
    return () => clearTimeout(timer);
  }, [active]);
  return now;
}
