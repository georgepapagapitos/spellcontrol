import './SeparatedList.css';
import { Children, Fragment, isValidElement, type ReactNode } from 'react';

/**
 * The line-breaking primitives for short facts (STYLE_GUIDE § Voice & copy,
 * "Separators and labels never break apart").
 *
 * `SeparatedList` joins facts with a middle dot ("Commander · 31 cards ·
 * $135.97") so the dot never opens or closes a line. Each fact is its own
 * no-wrap item, so a line can only break between two facts, and every fact
 * after the first leads with its dot. A wrapped line's first dot falls into
 * a strip the list clips off (the list starts one dot-width left of its box),
 * so the second line opens with a fact, and nothing can dangle at a line's
 * end. A written `' · '` between JSX elements gets neither guarantee: the
 * browser breaks before or after the dot wherever the line runs out
 * (`src/test/separated-list-usage.test.ts` refuses new ones).
 *
 * The dot is decorative (`aria-hidden`): a screen reader hears each fact as
 * its own piece of text, not "middle dot" between them.
 *
 * Children are the facts. `null`, `false` and empty strings are dropped and
 * fragments are flattened, so a caller writes `{cond && <a …/>}` without
 * counting separators. A fact long enough to need wrapping inside itself
 * (a sentence, a player's result) puts `white-space: normal` on its own
 * element; the item shrinks to the line and wraps there.
 *
 * `lead` sits in front of the first fact with no dot (the deck hero's color
 * pips), so it travels with that fact rather than taking a line of its own.
 */
export function SeparatedList({
  children,
  lead,
  className,
}: {
  children: ReactNode;
  lead?: ReactNode;
  className?: string;
}) {
  const items = flatten(children);
  // The lead still shows when there is no fact to lead.
  if (items.length === 0 && lead) items.push({ key: 'lead', node: null });
  return (
    <span className={`sep-list${className ? ` ${className}` : ''}`}>
      {items.map(({ key, node }, i) => (
        <span key={key} className="sep-list-item">
          {i === 0 ? (
            lead
          ) : (
            <span className="sep-list-dot" aria-hidden="true">
              {' · '}
            </span>
          )}
          {node}
        </span>
      ))}
    </span>
  );
}

/**
 * A label that never breaks inside itself: "Bracket 5 · Unlimited",
 * "Sacrifice / aristocrats", "41 swaps". For text the line may push whole to
 * the next line but must never tear. Keep it to a short phrase; a long one
 * pushes past a narrow line instead of wrapping.
 */
export function KeepTogether({
  children,
  as: Tag = 'span',
}: {
  children: ReactNode;
  /** `strong` when the label is also the emphasis ("Estimated **Bracket 3 · Clash**"). */
  as?: 'span' | 'strong';
}) {
  return <Tag className="keep-together">{children}</Tag>;
}

function flatten(children: ReactNode, prefix = ''): { key: string; node: ReactNode }[] {
  return Children.toArray(children).flatMap((child, i) => {
    const key = `${prefix}${isValidElement(child) && child.key != null ? child.key : i}`;
    if (isValidElement<{ children?: ReactNode }>(child) && child.type === Fragment) {
      return flatten(child.props.children, `${key}/`);
    }
    if (child === '') return [];
    return [{ key, node: child }];
  });
}
