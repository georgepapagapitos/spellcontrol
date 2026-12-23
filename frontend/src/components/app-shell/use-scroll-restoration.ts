import { useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';
import { settleLayout } from '@/lib/util/settle-layout';

/**
 * Scroll restoration for the app's scroller. The browser only restores window
 * scroll, which no longer moves, so we keep our own per-history-entry map:
 * reset to top on forward navigation (PUSH/REPLACE), restore the saved offset
 * on POP (back/forward). In-page hash links are left alone.
 */
export function useScrollRestoration(scrollEl: HTMLElement | null): void {
  const { pathname, hash, key } = useLocation();
  const navType = useNavigationType();
  const positions = useRef(new Map<string, number>());
  const currentKey = useRef(key);

  useEffect(() => {
    const el = scrollEl;
    if (!el) return;
    const onScroll = () => {
      positions.current.set(currentKey.current, el.scrollTop);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [scrollEl]);

  useLayoutEffect(() => {
    currentKey.current = key;
    const el = scrollEl;
    if (!el || hash) return;
    const top = navType === 'POP' ? (positions.current.get(key) ?? 0) : 0;
    // The page must be its final height before a saved offset means anything.
    if (top > 0) settleLayout();
    el.scrollTo({ top });
  }, [pathname, hash, navType, key, scrollEl]);
}
