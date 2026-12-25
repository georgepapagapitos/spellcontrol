import { type JSX, useMemo } from 'react';
import { CoachRow } from './CoachRow';
import { useCardCarousel } from './useCardCarousel';
import { rowReason, type RowCopyContext } from '@/lib/coach/coach-row-copy';
import { formatMoney } from '@/lib/collection/format-money';
import { useCardPriceLookup } from './use-missing-prices';
import { rankBuys } from '@/lib/coach/coach-buys';
import type { BuyState } from '@/lib/coach/use-cut-swaps';
import type { Change } from '@/lib/coach/deck-change';

const BASIS = ['Best gain per dollar', 'Next best gain per dollar'];

/**
 * The buys under the Cuts lane (E1038 4.2): for the weakest slots, the cards you
 * do not own that the deck's objective rates best per dollar. The lane's rows
 * above already hold the best card you own for each slot, so this only ever
 * answers "is a purchase worth it?". Cards with no price are counted, not ranked.
 */
export function CutsBuys({
  buys,
  deckNames,
  commanderName,
  onAct,
  busy,
}: {
  buys: BuyState;
  /** Lowercased names in the deck: a buy whose cut or card has since moved is dropped. */
  deckNames: ReadonlySet<string>;
  commanderName?: string;
  onAct: (change: Change) => void;
  busy: (change: Change) => boolean;
}): JSX.Element | null {
  const candidates = useMemo(
    () =>
      buys.status === 'ready'
        ? buys.buys.filter(
            (b) =>
              deckNames.has(b.cutName.toLowerCase()) && !deckNames.has(b.change.name.toLowerCase())
          )
        : [],
    [buys, deckNames]
  );
  const names = useMemo(() => candidates.map((b) => b.change.name), [candidates]);
  const { prices, loaded } = useCardPriceLookup(names);
  const ranking = useMemo(
    () => rankBuys(candidates, (n) => prices.get(n.toLowerCase())),
    [candidates, prices]
  );

  if (buys.status === 'idle' || buys.status === 'error') return null;
  const waiting = buys.status === 'loading' || (candidates.length > 0 && !loaded);
  if (waiting) {
    return (
      <p className="coach-feed-note" role="status">
        Looking for buys worth the money.
      </p>
    );
  }
  const { ranked, unpriced } = ranking;
  return (
    <>
      {ranked.length === 0 ? (
        <p className="coach-feed-note">
          {unpriced > 0
            ? `${unpriced} card${unpriced === 1 ? '' : 's'} would help, but ${unpriced === 1 ? 'has' : 'have'} no price yet, so none is ranked.`
            : "Nothing you'd have to buy beats what you own for these slots."}
        </p>
      ) : (
        <>
          <p className="coach-feed-note">Ranked by how much the deck gains per dollar.</p>
          <CoachBuyRows
            rows={ranked}
            ctx={{ commander: commanderName }}
            onAct={onAct}
            busy={busy}
          />
          {unpriced > 0 && (
            <p className="coach-feed-note">
              {unpriced} more {unpriced === 1 ? 'has' : 'have'} no price yet and{' '}
              {unpriced === 1 ? "isn't" : "aren't"} ranked.
            </p>
          )}
        </>
      )}
    </>
  );
}

/** The ranked buys as Coach rows, each stating its price and why it ranks there. */
function CoachBuyRows({
  rows,
  ctx,
  onAct,
  busy,
}: {
  rows: ReturnType<typeof rankBuys>['ranked'];
  ctx: RowCopyContext;
  onAct: (change: Change) => void;
  busy: (change: Change) => boolean;
}): JSX.Element {
  const carousel = useCardCarousel('Coach');
  const entries = rows.map((b) => ({ name: b.change.name, label: 'Worth buying' }));
  return (
    <>
      <ul className="coach-rows" aria-label="Best buys">
        {rows.map((b, i) => {
          const change: Change = { ...b.change, id: `buy:${b.change.id}` };
          const verb = change.type === 'add' ? 'Add' : 'Swap';
          return (
            <CoachRow
              key={change.id}
              changeId={change.id}
              name={change.name}
              imageUrl={change.imageUrl}
              reason={rowReason(change, ctx)}
              facts={[
                { text: `Costs ${formatMoney(b.price)}` },
                { text: BASIS[i] ?? 'Gain per dollar' },
              ]}
              actionLabel={verb}
              actionName={`${verb} ${change.name}`}
              primary={change.type === 'add'}
              acting={busy(change)}
              onAct={() => onAct(change)}
              onOpen={() => carousel.open(entries, change.name)}
            />
          );
        })}
      </ul>
      {carousel.preview}
    </>
  );
}
