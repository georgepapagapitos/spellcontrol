import { useId, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { IconButton } from '@/components/shared/Button';
import { useLockBodyScroll } from '@/lib/overlays/use-lock-body-scroll';
import { useSheetExit } from '@/lib/overlays/use-sheet-exit';
import { useCardThumb } from '@/lib/cards/card-thumbs';
import { paletteForIndex } from '@/lib/play/seat-palette';
import { Tabs, type TabItem } from '@/components/overlays/Tabs';
import { CardPreview } from '@/components/card/CardPreview';
import { useEnrichedListEntries } from '@/lib/collection/use-enriched-list-entries';
import type { EnrichedCard, ListEntry } from '@/types';
import type { BattlefieldCard, PlaytestCard } from '@/lib/playtest';
import type { ProjectedCard, PublicBattlefieldCard } from '@/lib/playtest/projection';
import { commanderTaxAmount } from '../lib/zones';
import { DESIGNATIONS } from '../lib/designations';
import { type OpponentSeat } from './OpponentRail';
import { useNewCardIds } from '../hooks/use-new-card-ids';
import { useOnlineSignals } from '../hooks/use-online-signals';
import { useTablePointer } from '../hooks/use-table-pointer';
import { PlaytestCardFace } from './PlaytestCardFace';
import './OpponentBoardModal.css';

/** `library` only ever appears while its owner is revealing it — see
 *  `PublicBoard.revealedLibrary`. Every other zone here is always public. */
type BoardZone = 'battlefield' | 'graveyard' | 'exile' | 'command' | 'library';

interface Props {
  opp: OpponentSeat;
  /** Whose turn it currently is at the table — highlights the header. */
  active: boolean;
  onClose(): void;
  /** While the viewer is drawing an arrow, tapping a permanent here finishes
   *  the arrow on it instead of inspecting it. Absent otherwise. */
  onArrowTarget?: (cardId: string) => void;
}

/** A resolvable card projects into a `ListEntry` so it can ride the same
 *  batch-resolution + skeleton-fallback path every other printing-reference
 *  view uses (`useEnrichedListEntries`) — no bespoke Scryfall plumbing here. */
function toListEntry(pc: ProjectedCard): ListEntry {
  return {
    id: pc.id,
    name: pc.name ?? '',
    scryfallId: pc.scryfallId ?? '',
    setCode: '',
    collectorNumber: '',
    finish: 'nonfoil',
    oracleId: pc.oracleId,
    quantity: 1,
  };
}

/**
 * The opponent-rail's "promotion" interaction (STYLE_GUIDE § Opponent rail):
 * the glance rail deliberately caps at a dozen mini tiles and never shows the
 * non-battlefield zones — this is where a tapped opponent's *entire* public
 * board actually gets read. Portaled to `document.body`: `OpponentRail` is
 * mounted inside `.opponent-entry`, which is a `container-type: inline-size`
 * container and would otherwise trap this sheet's `position: fixed` to a
 * ~300px slot instead of the viewport (same reasoning as `CardPreview`).
 *
 * Card identity resolves through `useEnrichedListEntries` — the same batch
 * `getCardsByIds` + skeleton-fallback path the collection/list views use —
 * so inspecting an opponent's card reuses the app's one `CardPreview`
 * carousel instead of a bespoke card viewer. Face-down battlefield cards are
 * never included in the resolved entry set at all (their `ProjectedCard` is
 * redacted to `{ id }` upstream in `toPublicBoard` — see projection.ts), so
 * there is no lookup, no click handler, and no path to their identity here.
 */
export function OpponentBoardModal({ opp, active, onClose, onArrowTarget }: Props) {
  const { name, board, pending } = opp;
  const labelId = useId();
  const palette = paletteForIndex(board.seat);
  const held = DESIGNATIONS.filter((d) => board[d.key]);

  useLockBodyScroll();
  const { isClosing, beginClose, onAnimationEnd, exitStyle } = useSheetExit(onClose, 'sheet-fall');

  // Pointing is online-only; `useOnlineSignals` is null in solo playtest, so
  // `point` below is a no-op there and the affordances never render.
  const linked = useOnlineSignals();
  const pointer = useTablePointer();
  const point = (cardId?: string) =>
    void linked?.sendSignal({ kind: 'point', targetSeat: board.seat, ...(cardId && { cardId }) });
  // Only a point at THIS board lights anything up in this sheet.
  const pointedCardId =
    pointer && pointer.targetSeat === board.seat ? (pointer.cardId ?? null) : null;

  const [activeZone, setActiveZone] = useState<BoardZone>('battlefield');
  // Tracked by (zone, card id) rather than a snapshot index — the board can
  // keep changing live while inspected (that's the whole point of reading it
  // mid-turn), so a card that leaves its zone while previewed should drop the
  // preview rather than silently reveal whatever card slid into its old
  // index.
  const [preview, setPreview] = useState<{ zone: BoardZone; cardId: string } | null>(null);

  const visibleBattlefield = useMemo(
    () => board.battlefield.filter((bf) => !bf.faceDown),
    [board.battlefield]
  );

  // Card-enter moment: same per-seat "seen ids" baseline as the glance
  // rail's mini tiles (`useNewCardIds`, OpponentRail.tsx) — this modal
  // mounts fresh each time it's opened, so its own baseline starts empty and
  // the whole battlefield here never floods-animates on open.
  const newBattlefieldIds = useNewCardIds(board.battlefield.map((bf) => bf.card.id));

  // Every resolvable card across the whole board, batch-resolved once. Face-
  // down permanents never enter this list (see doc comment above).
  // Absent means the library is private, which is the normal case — the one
  // read of it, so the rest of the component never has to repeat the `??`.
  const revealedLibrary = useMemo(() => board.revealedLibrary ?? [], [board.revealedLibrary]);
  const entries = useMemo(
    () => [
      ...visibleBattlefield.map((bf) => toListEntry(bf.card)),
      ...board.graveyard.map(toListEntry),
      ...board.exile.filter((c) => c.name).map(toListEntry),
      ...board.command.map(toListEntry),
      ...revealedLibrary.map(toListEntry),
    ],
    [visibleBattlefield, board.graveyard, board.exile, board.command, revealedLibrary]
  );
  const { rows } = useEnrichedListEntries(entries);
  const byId = useMemo(() => new Map(rows.map((r) => [r.entry.id, r.card])), [rows]);

  const zoneEnriched = useMemo(
    (): Record<BoardZone, EnrichedCard[]> => ({
      battlefield: visibleBattlefield
        .map((bf) => byId.get(bf.card.id))
        .filter((c): c is EnrichedCard => Boolean(c)),
      graveyard: board.graveyard
        .map((c) => byId.get(c.id))
        .filter((c): c is EnrichedCard => Boolean(c)),
      exile: board.exile.map((c) => byId.get(c.id)).filter((c): c is EnrichedCard => Boolean(c)),
      command: board.command
        .map((c) => byId.get(c.id))
        .filter((c): c is EnrichedCard => Boolean(c)),
      library: revealedLibrary
        .map((c) => byId.get(c.id))
        .filter((c): c is EnrichedCard => Boolean(c)),
    }),
    [visibleBattlefield, board.graveyard, board.exile, board.command, revealedLibrary, byId]
  );

  function inspect(zone: BoardZone, cardId: string) {
    if (zoneEnriched[zone].some((c) => c.copyId === cardId)) setPreview({ zone, cardId });
  }

  // Resolve the tracked (zone, cardId) to a live index every render, so a
  // card that leaves its zone mid-inspection (see the state doc comment)
  // closes the preview instead of showing whatever now sits at a stale index.
  const previewCards = preview ? zoneEnriched[preview.zone] : null;
  const previewIndex = preview
    ? (previewCards?.findIndex((c) => c.copyId === preview.cardId) ?? -1)
    : -1;

  const tabs: TabItem<BoardZone>[] = [
    {
      id: 'battlefield',
      label: 'Battlefield',
      count: board.battlefield.length,
      controls: 'opp-board-panel',
    },
    {
      id: 'graveyard',
      label: 'Graveyard',
      count: board.graveyard.length,
      controls: 'opp-board-panel',
    },
    { id: 'exile', label: 'Exile', count: board.exile.length, controls: 'opp-board-panel' },
    { id: 'command', label: 'Command', count: board.command.length, controls: 'opp-board-panel' },
    // Only while they are showing it. The count is what they have revealed,
    // not `libraryCount` — one card, while they play with the top face up.
    ...(revealedLibrary.length > 0
      ? [
          {
            id: 'library' as const,
            label: 'Library',
            count: revealedLibrary.length,
            controls: 'opp-board-panel',
          },
        ]
      : []),
  ];

  const zoneLabel: Record<BoardZone, string> = {
    battlefield: 'Battlefield',
    graveyard: 'Graveyard',
    exile: 'Exile',
    command: 'Command zone',
    library: 'Library',
  };

  // They can stop revealing while you are reading it, which takes the tab
  // out from under you — fall back rather than render a panel with no tab.
  const zone: BoardZone = tabs.some((t) => t.id === activeZone) ? activeZone : 'battlefield';

  return createPortal(
    <div
      className={`opponent-board-backdrop${isClosing ? ' is-closing' : ''}`}
      role="presentation"
      onClick={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) beginClose();
      }}
    >
      <section
        className={`opponent-board-sheet${isClosing ? ' is-closing' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelId}
        style={exitStyle}
        onAnimationEnd={onAnimationEnd}
      >
        <header className="opponent-board-head">
          <span className="opponent-board-handle" aria-hidden="true" />
          <div className="opponent-board-head-row">
            <span
              className="opponent-board-dot"
              aria-hidden="true"
              style={{
                ['--opp-base' as never]: palette.base,
                ['--opp-edge' as never]: palette.edge,
              }}
            />
            <div className="opponent-board-head-text">
              <h2 id={labelId} className="opponent-board-title">
                {name}
              </h2>
              <span className="opponent-board-sub">
                {board.life} life
                {!pending && ` · Hand ${board.handCount} · Library ${board.libraryCount}`}
                {active && ' · Their turn'}
              </span>
            </div>
            {held.length > 0 && (
              <span className="opponent-board-designations" aria-hidden="true">
                {held.map((d) => (
                  <span key={d.key} className="opponent-board-designation" title={d.label}>
                    <d.Icon width={12} height={12} strokeWidth={2} aria-hidden="true" />
                  </span>
                ))}
              </span>
            )}
          </div>
          {linked && (
            // Points at the seat, not a card — "you", for an attack
            // declaration or a targeted spell that isn't hitting a specific
            // permanent. The per-card version lives on the tiles below.
            <button
              type="button"
              className="opponent-board-point"
              onClick={() => point()}
              aria-label={`Point at ${name}`}
              title={`Point at ${name}`}
            >
              Point
            </button>
          )}
          <IconButton
            className="opponent-board-close"
            onClick={() => beginClose()}
            label="Close board view"
            icon={<X width={18} height={18} strokeWidth={2} />}
          />
        </header>

        {pending ? (
          <p className="opponent-board-empty">No board shared yet.</p>
        ) : (
          <>
            <Tabs
              tabs={tabs}
              value={zone}
              onChange={setActiveZone}
              ariaLabel={`${name}'s zones`}
              className="opponent-board-tabs"
            />
            <div
              id="opp-board-panel"
              role="tabpanel"
              aria-labelledby={`sc-tab-${zone}`}
              className="opponent-board-panel"
            >
              {zone === 'battlefield' ? (
                board.battlefield.length === 0 ? (
                  <p className="playtest-zone-empty">No permanents.</p>
                ) : (
                  <div className="opponent-board-battlefield">
                    {board.battlefield.map((bf) => (
                      <BattlefieldTile
                        key={bf.card.id}
                        bf={bf}
                        isNew={newBattlefieldIds.has(bf.card.id)}
                        isPointed={pointedCardId === bf.card.id}
                        onInspect={(id) => inspect('battlefield', id)}
                        onArrow={onArrowTarget ? () => onArrowTarget(bf.card.id) : undefined}
                        onPoint={linked ? () => point(bf.card.id) : undefined}
                      />
                    ))}
                  </div>
                )
              ) : (
                <ZoneGrid
                  zone={zone}
                  cards={zone === 'library' ? revealedLibrary : board[zone]}
                  commanderTax={zone === 'command' ? board.commanderTax : undefined}
                  onInspect={(id) => inspect(zone, id)}
                />
              )}
            </div>
          </>
        )}
      </section>

      {preview && previewCards && previewIndex >= 0 && (
        <CardPreview
          source="playtest"
          cards={previewCards}
          index={previewIndex}
          binderName={`${name}'s board`}
          sectionLabels={previewCards.map(() => zoneLabel[preview.zone])}
          pageNumbers={previewCards.map(() => 1)}
          totalPages={1}
          onIndexChange={(i) => {
            const next = previewCards[i];
            if (next) setPreview({ zone: preview.zone, cardId: next.copyId });
          }}
          onClose={() => setPreview(null)}
        />
      )}
    </div>,
    document.body
  );
}

/** One battlefield permanent, reusing the same `PlaytestCardFace` the real
 *  board renders with — tapped rotation, counters, stickers, attachments,
 *  phased, and the face-down back all come for free. Art resolves through
 *  the shared CDN cache (`useCardThumb`), same as the rail's mini tiles,
 *  since `PublicBoard` never carries `imageUrl` (see projection.ts). */
function BattlefieldTile({
  bf,
  isNew,
  isPointed,
  onInspect,
  onPoint,
  onArrow,
}: {
  bf: PublicBattlefieldCard;
  isNew: boolean;
  /** Somebody at the table is currently pointing at this exact permanent. */
  isPointed: boolean;
  onInspect: (cardId: string) => void;
  /** Absent in solo playtest, where there is no table to point for. */
  onPoint?: () => void;
  /** The viewer is drawing an arrow: tapping this tile finishes it here. */
  onArrow?: () => void;
}) {
  const art = useCardThumb(bf.faceDown ? undefined : bf.card.name, 'normal');
  const card: PlaytestCard = {
    id: bf.card.id,
    name: bf.card.name ?? '',
    imageUrl: art,
    manaValue: bf.card.manaValue,
    typeLine: bf.card.typeLine,
    isToken: bf.card.isToken,
    oracleId: bf.card.oracleId,
    scryfallId: bf.card.scryfallId,
    power: bf.card.power,
    toughness: bf.card.toughness,
  };
  const adaptedBf: BattlefieldCard = {
    card,
    tapped: bf.tapped,
    counters: bf.counters,
    stickers: bf.stickers,
    x: bf.x,
    y: bf.y,
    faceDown: bf.faceDown,
    showBackFace: bf.showBackFace,
    attachedTo: bf.attachedTo,
    phased: bf.phased,
    pt: bf.pt,
  };
  const interactive = !bf.faceDown;
  // A face-down permanent can still be POINTED at — "the morph", "that one" is
  // exactly the kind of thing a table needs to indicate — even though it can
  // never be inspected (its identity is redacted upstream in `toPublicBoard`).
  // Pointing carries only the opaque instance id, so it reveals nothing.
  const label = interactive ? card.name : 'Face-down card';
  const face = (
    <PlaytestCardFace
      card={card}
      bf={adaptedBf}
      size="lg"
      className={`opponent-board-card${isNew ? ' is-entering' : ''}${
        isPointed ? ' is-pointed' : ''
      }`}
      // Rotate-AND-scale, not a bare rotate: the tile sits in a wrapping flex
      // grid, so a 90° rotation alone swings the card's long edge outside its
      // own box — an edge-column tapped card then clips off the modal's
      // scroll container (~30% of the leftmost card gone at 390px). Scaling
      // by the card aspect (488/680 ≈ 0.71) keeps the rotated bounding box
      // inside the cell: still unmistakably sideways, never cropped.
      style={{ transform: bf.tapped ? 'rotate(90deg) scale(0.71)' : undefined }}
      role={interactive ? 'button' : undefined}
      tabIndex={interactive ? 0 : undefined}
      aria-label={onArrow ? `Point the arrow at ${label}` : label}
      onClick={onArrow ?? (interactive ? () => onInspect(bf.card.id) : undefined)}
      onKeyDown={
        interactive
          ? (e) => {
              if (e.target !== e.currentTarget) return;
              if (e.key !== 'Enter' && e.key !== ' ') return;
              e.preventDefault();
              if (onArrow) onArrow();
              else onInspect(bf.card.id);
            }
          : undefined
      }
    />
  );

  // Unwrapped when there's nothing to point for, so solo playtest keeps the
  // exact flex-child it had before this feature rather than gaining a
  // wrapper that could shift the grid.
  if (!onPoint) return face;

  return (
    <div className="opponent-board-tile">
      {face}
      {/* A separate control rather than a second gesture on the card: the
          tile's own click already means "inspect", and overloading it (long
          press, modifier click) would hide pointing behind something
          undiscoverable and untouchable by a keyboard. */}
      <button
        type="button"
        className="opponent-board-tile__point"
        onClick={onPoint}
        aria-label={`Point at ${label}`}
        title={`Point at ${label}`}
      >
        <span aria-hidden>☞</span>
      </button>
    </div>
  );
}

/** Graveyard / exile / command — always fully public (no redaction), so
 *  every card here is browsable and inspectable. Reuses the same
 *  `.playtest-zone-*` grid ZoneViewerModal already established for exactly
 *  this "browse a pile of face-up cards" shape. */
function ZoneGrid({
  zone,
  cards,
  commanderTax,
  onInspect,
}: {
  zone: BoardZone;
  cards: ProjectedCard[];
  commanderTax?: Record<string, number>;
  onInspect: (cardId: string) => void;
}) {
  if (cards.length === 0) {
    return <p className="playtest-zone-empty">No cards in {zoneNoun(zone)}.</p>;
  }
  return (
    <ul className="playtest-zone-grid" aria-label={zoneNoun(zone)}>
      {cards.map((c) => (
        <ZoneTile
          key={c.id}
          card={c}
          tax={commanderTax ? commanderTaxAmount(commanderTax, c.id) : 0}
          onInspect={onInspect}
        />
      ))}
    </ul>
  );
}

function zoneNoun(zone: BoardZone): string {
  return zone === 'command' ? 'the command zone' : zone === 'library' ? 'the library' : zone;
}

function ZoneTile({
  card,
  tax,
  onInspect,
}: {
  card: ProjectedCard;
  tax: number;
  onInspect: (cardId: string) => void;
}) {
  const art = useCardThumb(card.name, 'normal');
  // A projected card with no name is a redacted one — exiled face down (see
  // `PlaytestState.faceDownExile`). It is a card that is visibly THERE and
  // has nothing to inspect, so it renders as a back and is not a button.
  if (!card.name) {
    return (
      <li className="playtest-zone-card">
        <div className="playtest-zone-card__facedown" aria-hidden />
        <div className="playtest-zone-card__name">Face down</div>
      </li>
    );
  }
  return (
    <li className="playtest-zone-card">
      <button
        type="button"
        className="opponent-board-zone-trigger"
        onClick={() => onInspect(card.id)}
        aria-label={`Inspect ${card.name}`}
      >
        {art ? (
          <img src={art} alt="" loading="lazy" decoding="async" />
        ) : (
          <div className="playtest-zone-card__placeholder">{card.name}</div>
        )}
        {tax > 0 && (
          <span className="opponent-board-zone-tax" aria-hidden>
            Tax +{tax}
          </span>
        )}
      </button>
      <div className="playtest-zone-card__name">{card.name}</div>
    </li>
  );
}
