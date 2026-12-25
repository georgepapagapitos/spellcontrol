import './RemovalLines.css';
import { useEffect, useRef } from 'react';

/**
 * The copies about to go that aren't plain, named before the button is pressed
 * (E1224). It can appear at the bottom of a scrolling box, so it scrolls itself
 * into view. The caller owns the live region, which has to be there first.
 *
 * With a `title` it is a standing list instead (a trade review): its own
 * heading and styling, and it stays where it is in the page.
 */
export function RemovalLines({
  count,
  lines,
  title,
}: {
  count: number;
  lines: string[];
  title?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const shown = lines.length > 0;
  const key = lines.join('\n');
  useEffect(() => {
    if (shown && !title) ref.current?.scrollIntoView?.({ block: 'nearest' });
  }, [shown, key, title]);
  if (!shown) return null;
  return (
    <div className={title ? undefined : 'card-edit-removes'} ref={ref}>
      <span>
        {title ?? (count === 1 ? 'Removes this copy:' : `Removes ${count} copies, including:`)}
      </span>
      <ul>
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  );
}
