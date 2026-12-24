import { useEffect, useState } from 'react';

/** True while `waiting`, but for no longer than `ms` at a stretch. A new
 *  `attempt` starts the clock again. */
export function useBoundedWait(waiting: boolean, ms: number, attempt = 0): boolean {
  const [over, setOver] = useState<number | null>(null);
  if (!waiting && over !== null) setOver(null);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setOver(attempt), ms);
    return () => clearTimeout(timer);
  }, [waiting, ms, attempt]);
  return waiting && over !== attempt;
}
