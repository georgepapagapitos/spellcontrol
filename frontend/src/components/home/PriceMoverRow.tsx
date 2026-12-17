import './PriceMoversCard.css';
import { useCardThumb } from '@/lib/cards/card-thumbs';
import { thumbSrcSet } from '@/lib/cards/thumb-srcset';
import { formatMoney } from '@/lib/collection/format-money';
import type { CardMover } from '@/lib/collection/value-history';
import { Figure, SeparatedList } from '@/components/shared/SeparatedList';

/**
 * `owned` is the art of the printing the user actually holds, keyed off the
 * mover's `scryfallId` — a mover IS a printing (prices move per printing), so
 * showing a name-resolved default printing misrepresented what moved. Falls
 * back to the name lookup only for a card enriched before `imageNormal`
 * existed, or one that left the collection since the refresh that logged it.
 */
function MoverThumb({ name, owned }: { name: string; owned?: string }) {
  const art = useCardThumb(owned ? undefined : name, 'normal');
  const src = owned ?? art;
  return (
    <span className="home-thumb home-mover-thumb card-thumb-tilt" aria-hidden="true">
      {src ? (
        // The tile is at most 7.5rem wide (the wide layout); a 1x screen
        // takes Scryfall's sharper `small` there (lib/cards/thumb-srcset.ts).
        <img src={src} srcSet={thumbSrcSet(src)} sizes="7.5rem" alt="" loading="lazy" />
      ) : (
        <span className="home-thumb-skeleton" />
      )}
    </span>
  );
}

/**
 * One price mover: the thumb, the facts (name, price, copies) and the move.
 * A row in a narrow `PriceMoversCard`, a tile in a wide one (its CSS
 * container query). Split out of the card so the component catalog can
 * render it across the data variants (`pages/catalog/data-variants.ts`).
 */
export function PriceMoverRow({
  mover: m,
  ownedArt,
  onOpen,
}: {
  mover: CardMover;
  /** Art of the copy held; absent falls back to the by-name thumb. */
  ownedArt?: string;
  onOpen: () => void;
}) {
  const moveAmount = m.after - m.before;
  const up = moveAmount > 0;
  const pct = m.before !== 0 ? Math.round((moveAmount / m.before) * 100) : null;
  return (
    <button type="button" className="home-movers-row" onClick={onOpen}>
      <MoverThumb name={m.name} owned={ownedArt} />
      {/* The facts and the move share one wrapping box, so a move that
        has to drop under them starts at their edge, not the thumb's. */}
      <span className="home-movers-body">
        <span className="text-stack home-movers-info">
          <span className="home-movers-name">{m.name}</span>
          <span className="home-movers-price">
            <SeparatedList plain>
              <Figure>{formatMoney(m.after)}</Figure>
              {/* Ranked by total impact, so name the copies that make a
                small per-copy move rank high. */}
              {m.copies > 1 && <Figure>×{m.copies}</Figure>}
            </SeparatedList>
          </span>
        </span>
        <span className={`home-movers-delta home-movers-delta--${up ? 'up' : 'down'}`}>
          {/* The arrow travels with the amount; only the percent drops. */}
          <span className="home-movers-delta-move">
            <span aria-hidden="true">{up ? '▲' : '▼'}</span>
            <span className="sr-only">{up ? 'up' : 'down'}</span>
            <span className="home-movers-delta-amount">
              {up ? '+' : '−'}
              {formatMoney(Math.abs(moveAmount))}
            </span>
          </span>
          {pct !== null && (
            <span className="home-movers-delta-pct">
              ({up ? '+' : '−'}
              {Math.abs(pct)}%)
            </span>
          )}
        </span>
      </span>
    </button>
  );
}
