import { useEffect, useMemo, useState } from 'react';
import type { ScryfallCard } from '@/deck-builder/types';
import {
  castabilityKey,
  sharedCastability,
  type CastabilityReport,
} from '@/lib/deck-analysis/castability';

/**
 * The castability report for a deck, computed after the panel paints.
 *
 * 4,000 goldfish games take about 150 ms for a 100-card list (over half a
 * second on a mid-range phone), so they run off the render, in slices that
 * yield the main thread, once per card list (`sharedCastability`). Until then,
 * and for a deck with no spells to measure, the report is null. While an edited
 * list is being worked out, the last report for the same commanders stands in,
 * so a figure doesn't vanish and come back.
 *
 * Pass memoized arrays.
 */
export function useCastability(
  commanders: readonly ScryfallCard[],
  library: readonly ScryfallCard[]
): CastabilityReport | null {
  const key = useMemo(() => castabilityKey(commanders, library), [commanders, library]);
  const owner = commanders.map((c) => c.name).join('|');
  const [result, setResult] = useState<{
    owner: string;
    key: string;
    report: CastabilityReport;
  } | null>(null);

  useEffect(() => {
    if (library.length === 0) return;
    let cancelled = false;
    const run = () => {
      void sharedCastability(commanders, library).then((report) => {
        if (!cancelled) setResult({ owner, key, report });
      });
    };
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(run, { timeout: 1500 });
      return () => {
        cancelled = true;
        window.cancelIdleCallback(id);
      };
    }
    const id = window.setTimeout(run, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(id);
    };
  }, [key, owner, commanders, library]);

  const usable =
    library.length > 0 && (result?.key === key || (!!owner && result?.owner === owner));
  const report = usable ? result?.report : null;
  return report && (report.measured > 0 || report.leftOut) ? report : null;
}
