import type { JSX } from 'react';
import type { ArchetypeCheckFinding } from '@/deck-builder/services/deckBuilder/archetypeChecks';

/** "A, B, C and 2 more": a few names, never a wall of them. */
function nameList(names: readonly string[], max = 3): string {
  if (names.length <= max) return names.join(', ');
  return `${names.slice(0, max).join(', ')} and ${names.length - max} more`;
}

/** "This one has 1." / "This one has none." */
const hasLine = (count: number): string => `This one has ${count === 0 ? 'none' : count}.`;

export function ArchetypeCheckList({ checks }: { checks: ArchetypeCheckFinding[] }): JSX.Element {
  return (
    <ul className="list-stack power-checks">
      {checks.map((c) => (
        <li key={c.id}>
          <p className="power-checks-head">
            <span>{c.title}</span>
            <span className="power-checks-count">{c.count}</span>
          </p>
          <p>
            {c.claim} {hasLine(c.count)}
          </p>
          <p className="power-checks-basis">{c.basis}</p>
          {c.names.length > 0 && <p className="power-checks-basis">{nameList(c.names)}</p>}
        </li>
      ))}
    </ul>
  );
}
