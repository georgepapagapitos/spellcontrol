import { useEffect, useState } from 'react';

/** True while `waiting`, but for no longer than `ms` at a stretch. */
export function useBoundedWait(waiting: boolean, ms: number): boolean {
  const [over, setOver] = useState(false);
  if (!waiting && over) setOver(false);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setOver(true), ms);
    return () => clearTimeout(timer);
  }, [waiting, ms]);
  return waiting && !over;
}
