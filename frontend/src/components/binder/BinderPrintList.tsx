import { memo, useDeferredValue, useMemo } from 'react';
import type { BinderSection } from '@/types';
import { groupPrintRows, printFinishLabel } from '@/lib/binder/print-groups';
import { CardName } from '@/components/shared/CardName';

const NONE: BinderSection[] = [];

/**
 * Print-only checklist (name/qty/set-cn), grouped like the binder's own
 * sections, duplicate copies rolled into a quantity. Invisible on screen
 * (styles/print.css's `.print-list`); BinderExportDialog's "Print checklist"
 * action closes itself and calls window.print().
 */
// A second copy of every card in the binder. Deferred, so it renders after the
// screen has what was asked for, and memoized, so a view switch leaves it be.
export const BinderPrintList = memo(function BinderPrintList({
  name,
  sections: latest,
}: {
  name: string;
  sections: BinderSection[];
}) {
  const sections = useDeferredValue(latest, NONE);
  const groups = useMemo(
    () => sections.map((s) => ({ key: s.key, label: s.label, rows: groupPrintRows(s.cards) })),
    [sections]
  );
  return (
    <div className="print-list" aria-hidden>
      <h1 className="print-list-title">{name}</h1>
      {groups
        .filter((g) => g.rows.length > 0)
        .map((g) => (
          <section key={g.key} className="print-list-section">
            <h2 className="print-list-section-title">{g.label}</h2>
            <ul>
              {g.rows.map((row) => (
                <li key={row.key}>
                  <span className="print-list-qty">{row.qty}</span>
                  <span className="print-list-name">
                    <CardName card={row} />
                  </span>
                  <span className="print-list-printing">
                    {row.setCode.toUpperCase()} {row.collectorNumber}
                    {printFinishLabel(row.finish) && ` ${printFinishLabel(row.finish)}`}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))}
    </div>
  );
});
