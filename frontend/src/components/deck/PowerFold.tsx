import { useState, type JSX, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';

/**
 * One folded row at the foot of the Power tab: a title, an optional one-line
 * summary of what is inside, closed until tapped. The body mounts on the first
 * open, so a closed row costs nothing (no fetch, no simulation).
 */
export function PowerFold({
  title,
  summary,
  children,
}: {
  title: string;
  summary?: ReactNode;
  children: ReactNode;
}): JSX.Element {
  const [opened, setOpened] = useState(false);
  return (
    <details
      className="power-fold"
      onToggle={(e) => {
        if (e.currentTarget.open) setOpened(true);
      }}
    >
      <summary className="power-fold-row">
        <div className="power-fold-text">
          <h3 className="power-fold-title">{title}</h3>
          {summary && <span className="power-fold-summary">{summary}</span>}
        </div>
        <ChevronDown className="power-fold-chevron" aria-hidden="true" />
      </summary>
      {opened && <div className="power-fold-body">{children}</div>}
    </details>
  );
}
