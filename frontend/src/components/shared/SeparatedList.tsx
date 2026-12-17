import './SeparatedList.css';
import { Children, Fragment, isValidElement, type ReactNode } from 'react';

/**
 * The line-breaking primitives for short facts (STYLE_GUIDE § Voice & copy,
 * "Separators and labels never break apart").
 *
 * `SeparatedList` joins facts with a middle dot ("Commander · 31 cards ·
 * $135.97") so the dot never opens or closes a line. Each fact is its own
 * inline-block, so a line breaks between two facts and a fact that fits stays
 * whole; a fact wider than the line is capped at the line and wraps inside
 * itself instead of running past it. Every fact after the first leads with
 * its dot. A wrapped line's first dot falls into a strip the list clips off
 * (the list starts one dot-width left of its box), so the second line opens
 * with a fact, and nothing can dangle at a line's end. A written `' · '`
 * between JSX elements gets neither guarantee: the browser breaks before or
 * after the dot wherever the line runs out
 * (`src/test/separated-list-usage.test.ts` refuses new ones).
 *
 * It is a list of facts to assistive tech (`role="list"`, one `listitem` per
 * fact) and the dot is decorative (`aria-hidden`), so a screen reader hears
 * the facts, not "middle dot". Copied text still reads "Commander · 31 cards".
 *
 * Children are the facts. `null`, `false` and empty strings are dropped and
 * fragments are flattened, so a caller writes `{cond && <a …/>}` without
 * counting separators. With no fact left (and no `lead`) it renders nothing.
 *
 * `lead` sits in front of the first fact with no dot (the deck hero's color
 * pips), so it travels with that fact rather than taking a line of its own.
 *
 * `truncate` is the single-line form, for a host that cuts its text with an
 * ellipsis ("Alice · Bob · Car…"). The list is a block, so a host's own
 * `text-overflow` never reaches the facts inside it; in this form the list
 * keeps to one line and draws the ellipsis itself.
 *
 * `plain` drops the list roles, for facts that together make one name: a
 * heading, a button or a link label. A list inside a heading or a link is
 * announced as a list in the middle of the name, and inside a button the
 * roles are discarded anyway. The facts still break between each other on
 * screen. `src/test/separated-list-host.test.ts` asks for both props where
 * they apply.
 */
export function SeparatedList({
  children,
  lead,
  className,
  truncate = false,
  plain = false,
}: {
  children: ReactNode;
  lead?: ReactNode;
  className?: string;
  truncate?: boolean;
  plain?: boolean;
}) {
  const items = flatten(children);
  // The lead still shows when there is no fact to lead.
  if (items.length === 0 && lead) items.push({ key: 'lead', node: null });
  // No facts and no lead: nothing at all. An empty list is a `role="list"`
  // with no items to assistive tech, and a block that a gapped host still
  // spaces as a line (board E1165).
  if (items.length === 0) return null;
  const classes = ['sep-list', truncate && 'is-truncate', className].filter(Boolean).join(' ');
  return (
    <span className={classes} role={plain ? undefined : 'list'}>
      {items.map(({ key, node }, i) => (
        <span key={key} className="sep-list-item" role={plain ? undefined : 'listitem'}>
          {i === 0 ? (
            lead
          ) : (
            // The dot hangs from an empty anchor at the start of the fact
            // (SeparatedList.css): out of the flow, it sits on the text's
            // line and can't be left alone on a line above the fact.
            <span className="sep-list-anchor">
              <span className="sep-list-dot" aria-hidden="true">
                {'\u00A0·\u00A0'}
              </span>
            </span>
          )}
          {node}
        </span>
      ))}
    </span>
  );
}

/**
 * A label that stays in one piece when it fits: "Bracket 5 · Unlimited",
 * "Sacrifice / aristocrats", "41 swaps". It is an inline-block capped at the
 * line, so the line moves it whole to the next line rather than tearing it,
 * and it wraps inside itself only when it is wider than the whole line (a
 * 320px phone at 200% text). It never runs past its box.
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

/**
 * A figure (price, delta, percent, count) that never breaks inside itself.
 * Use it for any number a row prints next to text that may wrap; the row
 * makes room for it (see `src/test/row-data-variants.test.tsx`).
 */
export function Figure({ children }: { children: ReactNode }) {
  return <span className="figure">{children}</span>;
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
