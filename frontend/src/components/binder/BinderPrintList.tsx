import { memo, useMemo } from 'react';
import type { BinderSection } from '@/types';
import { groupPrintRows, printFinishLabel } from '@/lib/binder/print-groups';
import { CardName } from '@/components/shared/CardName';

/**
 * Print-only checklist (name/qty/set-cn), grouped like the binder's own
 * sections, duplicate copies rolled into a quantity. Invisible on screen
 * (styles/print.css's `.print-list`); BinderExportDialog's "Print checklist"
 * action closes itself and calls window.print().
 */
// memo: every row is mounted whatever the view, so a view switch must not redo them.
export const BinderPrintList = memo(function BinderPrintList({
  name,
  sections,
}: {
  name: string;
  sections: BinderSection[];
}) {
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
