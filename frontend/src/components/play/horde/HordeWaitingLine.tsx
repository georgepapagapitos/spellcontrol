import './horde-sheets.css';

/** "30 damage waits for this reveal (Ana 20, you 10)", in the reveal's callout
 *  look. `announce` makes it a polite live region; only one on screen should be. */
export function HordeWaitingLine({
  line,
  announce,
  className,
}: {
  line: string | null | undefined;
  announce?: boolean;
  className?: string;
}) {
  if (!line && !announce) return null;
  return (
    <p
      className={['horde-reveal-callout horde-waiting', className].filter(Boolean).join(' ')}
      role={announce ? 'status' : undefined}
    >
      {line}
    </p>
  );
}
