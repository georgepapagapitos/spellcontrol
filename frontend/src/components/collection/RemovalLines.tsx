import { useEffect, useRef } from 'react';

/**
 * The copies about to go that aren't plain, named before the button is pressed
 * (E1224). It can appear at the bottom of a scrolling box, so it scrolls itself
 * into view. The caller owns the live region, which has to be there first.
 */
export function RemovalLines({ count, lines }: { count: number; lines: string[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const shown = lines.length > 0;
  const key = lines.join('\n');
  useEffect(() => {
    if (shown) ref.current?.scrollIntoView?.({ block: 'nearest' });
  }, [shown, key]);
  if (!shown) return null;
  return (
    <div className="card-edit-removes" ref={ref}>
      <span>{count === 1 ? 'Removes this copy:' : `Removes ${count} copies, including:`}</span>
      <ul>
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  );
}
