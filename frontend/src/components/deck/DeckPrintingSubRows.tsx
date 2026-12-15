import { MoreVertical } from 'lucide-react';
import { DeckCardMenuBody } from './DeckCardMenuBody';
import { hasCardActions, type DeckCardActionCtx } from './deck-card-actions';
import {
  frontFaceImage,
  frontFaceImageLarge,
  type CurrencyCode,
  type Row,
} from './deck-display-rows';
import { setSymbolTitle } from '@/lib/cards/set-symbols';
import { formatMoney } from '@/lib/collection/format-money';
import { SetSymbol } from '../shared/SetSymbol';
import { printingSubRow } from './deck-printing-row';
import { ToolbarPopover } from '../shared/ToolbarPopover';

/**
 * The expanded stack's printing rows (DeckMainboardRow). On a deck you can
 * edit, each one opens Edit printing on one copy of that printing and carries
 * the printing-scoped ⋮ and right-click menu; read-only, they only list.
 */
export function DeckPrintingSubRows({
  row,
  menuCtx,
  menuContext,
  enabled,
  deckTags,
  currency,
}: {
  row: Row;
  menuCtx?: (row: Row) => DeckCardActionCtx;
  /** The stack row's own action context, when the host gives no `menuCtx`. */
  menuContext: DeckCardActionCtx;
  /** False on a read-only deck, in select mode, or while the row leaves. */
  enabled: boolean;
  deckTags?: string[];
  currency: CurrencyCode;
}) {
  return (
    <>
      {/* One row per printing. On a deck you can edit, each is a stretched
          button (Edit printing on one copy of it) with its own ⋮, which
          ToolbarPopover's itemHost also opens on right-click, built by
          deckCardActions from the printing's slots (printingSubRow).
          Read-only, they stay informational. */}
      {row.printings.map((p) => {
        const subRow = printingSubRow(row, p);
        const subCtx: DeckCardActionCtx = menuCtx?.(subRow) ?? { ...menuContext, row: subRow };
        const interactive = enabled && hasCardActions(subCtx);
        const where = `${p.setName || (p.setCode || '').toUpperCase()} #${p.collectorNumber}`;
        const label = `${row.name}, ${where}${p.foil ? `, ${p.finish === 'etched' ? 'Etched' : 'Foil'}` : ''}, ${p.qty} ${p.qty === 1 ? 'copy' : 'copies'}`;
        return (
          <li
            key={p.key}
            className={`deck-printing-sub${interactive ? ' is-actionable' : ''}`}
            data-printing-key={p.key}
            data-peek-name={row.name}
            data-peek-img={frontFaceImageLarge(p.card) ?? frontFaceImage(p.card)}
          >
            {interactive && subCtx.onEditCard && (
              <button
                type="button"
                className="deck-printing-sub-open"
                aria-label={`Change printing: ${label}`}
                title="Change printing"
                onClick={() => subCtx.onEditCard!(p.slotIds[0], p.card, 'printing')}
              />
            )}
            {/* Per-printing count, in the same left column as the row's
                aggregate qty — so it reads as a breakdown (7 + 7 + 8 = 22). */}
            <span className="deck-printing-sub-qty">{p.qty}</span>
            <span className="deck-printing-sub-indent" aria-hidden />
            <span className="deck-printing-sub-id">
              <SetSymbol
                className="deck-printing-sub-symbol"
                setCode={p.setCode}
                rarity={p.rarity}
                title={setSymbolTitle({
                  setCode: p.setCode,
                  setName: p.setName,
                  collectorNumber: p.collectorNumber,
                  rarity: p.rarity,
                })}
              />
              <span className="deck-printing-sub-set">
                {(p.setCode || '—').toUpperCase()}
                {p.collectorNumber && (
                  <span className="deck-printing-sub-cn"> · #{p.collectorNumber}</span>
                )}
              </span>
              {p.foil && (
                <span
                  className="deck-printing-sub-foil"
                  title={p.finish === 'etched' ? 'Etched foil' : 'Foil'}
                >
                  {p.finish === 'etched' ? 'Etched' : 'Foil'}
                </span>
              )}
            </span>
            <span className="deck-printing-sub-spacer" />
            {p.price > 0 && (
              <span className="deck-printing-sub-price">
                {formatMoney(p.price - p.proxyPrice, { currency })}
              </span>
            )}
            {interactive ? (
              <ToolbarPopover
                wrapperClassName="deck-row-menu"
                triggerClassName="deck-row-menu-trigger"
                triggerAriaLabel={`Actions for ${label}`}
                haspopup="menu"
                panelClassName="deck-row-menu-popover toolbar-popover-panel--fixed"
                panelRole="menu"
                panelAriaLabel={`Actions for ${label}`}
                itemHost=".deck-printing-sub"
                triggerContent={
                  <MoreVertical
                    className="deck-row-menu-icon"
                    width={14}
                    height={14}
                    strokeWidth={1.8}
                    aria-hidden
                  />
                }
              >
                {(close) => (
                  <DeckCardMenuBody
                    row={subRow}
                    deckTags={deckTags ?? []}
                    page="root"
                    onPageChange={() => {}}
                    onClose={close}
                    ctx={subCtx}
                  />
                )}
              </ToolbarPopover>
            ) : (
              enabled && <span className="deck-row-menu" aria-hidden />
            )}
          </li>
        );
      })}
    </>
  );
}
