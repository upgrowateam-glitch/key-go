import { useEffect, useState } from 'react';

/** Time left until `until` (an ISO date), updated every second: `left` is in ms (0 when over), `text` is "29:41". */
export function useCountdown(until: string | undefined) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!until) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [until]);
  const left = until ? Math.max(0, new Date(until).getTime() - now) : 0;
  const secs = Math.ceil(left / 1000);
  const text = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
  return { left, text };
}
