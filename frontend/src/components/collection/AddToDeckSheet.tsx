import '@/styles/card-edit-dialog.css';
import '@/components/deck/MoveToDeckSheet.css';
import './AddToDeckSheet.css';
import { ChevronRight, Minus, Plus } from 'lucide-react';
import { useId, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Sheet, type SheetHandle } from '@/components/overlays/Sheet';
import { Button, IconButton } from '@/components/shared/Button';
import { Chip } from '@/components/shared/Chip';
import { EmptyState } from '@/components/shared/EmptyState';
import { FoilBadge } from '@/components/shared/FoilBadge';
import { ColorPip } from '@/components/shared/ManaSymbol';
import { SegmentedControl } from '@/components/shared/form';
import { SearchPill } from '@/components/search/SearchPill';
import { DECK_FORMAT_CONFIGS } from '@/deck-builder/lib/constants/archetypes';
import { buildAllocationMap, useAllocations } from '@/lib/collection/allocations';
import {
  ADD_TO_DECK_ZONES,
  deckFitIssues,
  planAddCount,
  planAddToDeck,
  type AddSkipReason,
  type AddToDeckPlan,
  type AddToDeckZone,
} from '@/lib/collection/add-to-deck';
import { commitAddToDeck, resolveCopyPrintings } from '@/lib/collection/add-to-deck-commit';
import { deckCoverArt } from '@/lib/deck/deck-cover';
import { deckCardTotal } from '@/lib/deck/deck-sort';
import { effectiveDeckColors } from '@/lib/deck/deck-validation';
import { haptics } from '@/lib/util/haptics';
import { useCubeStore } from '@/store/cube';
import { useDecksStore, type Deck } from '@/store/decks';
import { useToastsStore } from '@/store/toasts';
import type { EnrichedCard } from '@/types/index';
import { PullCopiesPrompt } from './PullCopiesPrompt';

interface Props {
  /**
   * `single`: one row's copies, every copy of its printing and finish, so a
   * free twin covers for a held one. `bulk`: the selection's exact copies.
   */
  mode: 'single' | 'bulk';
  copies: EnrichedCard[];
  /** Single: the copy the player pointed at, claimed first when free. */
  preferredCopyId?: string;
  /** Single: offer a copies count (a grouped row standing for its stack). */
  showQuantity?: boolean;
  onClose: () => void;
  /** Runs once the cards are in a deck (bulk clears its selection). */
  onAdded?: () => void;
}

/** A deck list this long gets a search field. */
const SEARCH_AT = 6;

const cardsWord = (n: number) => (n === 1 ? 'card' : 'cards');

/** Where the card lands, for the toast: the deck, or a zone of it. */
function destination(deck: Deck, zone: AddToDeckZone): string {
  if (zone === 'sideboard') return `${deck.name}'s sideboard`;
  if (zone === 'considering') return `Considering in ${deck.name}`;
  return deck.name;
}

/** Why a bulk add left a card out, as the result list says it. */
function skipLabel(reason: AddSkipReason, where?: string): string {
  if (reason === 'in-deck') return 'Already in this deck';
  if (reason === 'twin') return 'Another printing was added';
  if (reason === 'limit') return 'Over the copy limit';
  return where ? `Kept in ${where}` : 'Kept where it is';
}

/** One deck row's hints: why it can't take the card, or what to know first. */
function rowHints(
  plan: AddToDeckPlan,
  deck: Deck,
  zone: AddToDeckZone,
  mode: 'single' | 'bulk',
  requested: number
): { blocked: string | null; notes: Array<{ text: string; warn?: boolean }> } {
  const adding = [...plan.bind, ...plan.pull.map((p) => p.copy)];
  const formatLabel = DECK_FORMAT_CONFIGS[deck.format]?.label ?? deck.format;
  const inDeck = plan.skipped.filter((s) => s.reason === 'in-deck').length;
  const overLimit = plan.skipped.filter((s) => s.reason === 'limit').length;
  const twins = plan.skipped.filter((s) => s.reason === 'twin').length;
  if (adding.length === 0) {
    const limit = overLimit > 0 && inDeck === 0;
    if (mode === 'bulk')
      return { blocked: limit ? 'All over the copy limit' : 'All already here', notes: [] };
    return { blocked: limit ? 'At the copy limit' : 'Already in this deck', notes: [] };
  }
  const notes: Array<{ text: string; warn?: boolean }> = [];
  const fit = adding.map((c) => deckFitIssues(c, deck, zone));
  const illegal = fit.filter((f) => f.illegal).length;
  const offColor = fit.filter((f) => f.offColor).length;
  if (mode === 'single') {
    if (illegal > 0) notes.push({ text: `Not legal in ${formatLabel}`, warn: true });
    if (offColor > 0) notes.push({ text: "Outside the commander's colors", warn: true });
    if (adding.length < requested) notes.push({ text: `Room for ${adding.length}` });
  } else {
    if (inDeck > 0) notes.push({ text: `${inDeck} already here` });
    if (overLimit > 0) notes.push({ text: `${overLimit} over the copy limit` });
    if (twins > 0)
      notes.push({ text: `${twins} ${twins === 1 ? 'duplicate' : 'duplicates'} left out` });
    if (illegal > 0) notes.push({ text: `${illegal} not legal in ${formatLabel}`, warn: true });
    if (offColor > 0)
      notes.push({ text: `${offColor} outside the commander's colors`, warn: true });
  }
  return { blocked: null, notes };
}

/** Copies of `name` the deck holds anywhere, commanders included. */
function heldCount(deck: Deck, name: string): number {
  let n = 0;
  if (deck.commander?.name === name) n++;
  if (deck.partnerCommander?.name === name) n++;
  for (const zone of [deck.cards, deck.sideboard, deck.considering ?? []])
    for (const c of zone) if (c.card.name === name) n++;
  return n;
}

interface BulkResult {
  deck: Deck;
  added: number;
  skipped: AddToDeckPlan['skipped'];
}

/**
 * "Add to deck" from the collection: pick a deck (most recently edited
 * first), and the zone and copies count above the list apply to the tap.
 * Each row says up front when the deck can't take the card (a singleton
 * deck that runs it already) or what to know before adding (not legal in
 * the format, outside the commander's colors), without hiding the deck.
 * The add claims the player's own copies; one held by another deck or a
 * cube moves only through PullCopiesPrompt.
 */
export function AddToDeckSheet({
  mode,
  copies: copiesProp,
  preferredCopyId,
  showQuantity = false,
  onClose,
  onAdded,
}: Props) {
  // Held for the sheet's life: a bulk add clears the selection that fed it,
  // and the exit animation must not redraw the rows for zero cards.
  const [copies] = useState(copiesProp);
  const navigate = useNavigate();
  const decks = useDecksStore((s) => s.decks);
  const hydrated = useDecksStore((s) => s.hydrated);
  const allocations = useAllocations();
  const pushToast = useToastsStore((s) => s.push);
  const sheetRef = useRef<SheetHandle>(null);
  const errorId = useId();

  const [zone, setZone] = useState<AddToDeckZone>('cards');
  const [quantity, setQuantity] = useState(1);
  const [query, setQuery] = useState('');
  const [busyDeckId, setBusyDeckId] = useState<string | null>(null);
  const [error, setError] = useState<{ deckId: string; skipPulls: boolean } | null>(null);
  const [prompt, setPrompt] = useState<{ deck: Deck; plan: AddToDeckPlan } | null>(null);
  const [result, setResult] = useState<BulkResult | null>(null);

  const first = copies[0];
  const total = copies.length;
  const requested = mode === 'single' ? quantity : total;

  const sorted = useMemo(() => [...decks].sort((a, b) => b.updatedAt - a.updatedAt), [decks]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return sorted;
    return sorted.filter(
      (d) =>
        d.name.toLowerCase().includes(q) ||
        (d.commander?.name ?? '').toLowerCase().includes(q) ||
        (d.partnerCommander?.name ?? '').toLowerCase().includes(q)
    );
  }, [sorted, query]);

  const planFor = (deck: Deck, allocs = allocations, allDecks = decks) =>
    planAddToDeck({
      copies,
      deck,
      zone,
      decks: allDecks,
      allocations: allocs,
      quantity: mode === 'single' ? quantity : undefined,
      preferredCopyId,
    });

  // Per-deck plans for the rows. Off the search query on purpose: typing
  // filters the list and doesn't re-plan every deck.
  const plans = useMemo(
    () =>
      new Map(
        sorted.map((d) => [
          d.id,
          planAddToDeck({
            copies,
            deck: d,
            zone,
            decks,
            allocations,
            quantity: mode === 'single' ? quantity : undefined,
            preferredCopyId,
          }),
        ])
      ),
    [sorted, copies, zone, decks, allocations, mode, quantity, preferredCopyId]
  );

  /** The plan against the live stores, not the render's snapshot: a sync
   *  pull may have moved a copy since the list drew. */
  const livePlan = (deck: Deck) => {
    const live = useDecksStore.getState().decks;
    return planFor(deck, buildAllocationMap(live, useCubeStore.getState().saved), live);
  };

  /** Commit `plan` into `deck`: the pulls too unless the player skipped them. */
  const commit = async (deck: Deck, plan: AddToDeckPlan, skipPulls: boolean) => {
    const pulls = skipPulls ? [] : plan.pull;
    const adding = [...plan.bind, ...pulls.map((p) => p.copy)];
    const skipped = skipPulls
      ? [
          ...plan.skipped,
          ...plan.pull.map((p) => ({
            copy: p.copy,
            reason: 'kept' as const,
            where: p.donor.donorDeckName,
          })),
        ]
      : plan.skipped;
    setBusyDeckId(deck.id);
    setError(null);
    let printings;
    try {
      printings = await resolveCopyPrintings(adding);
    } catch {
      setBusyDeckId(null);
      setError({ deckId: deck.id, skipPulls });
      return;
    }
    const undo = commitAddToDeck({
      deckId: deck.id,
      zone,
      entries: adding.map((c) => ({ card: printings.get(c.scryfallId)!, copyId: c.copyId })),
      pulls: pulls.map((p) => p.donor),
    });
    haptics.tap();
    const n = adding.length;
    const where = destination(deck, zone);
    const what =
      mode === 'bulk'
        ? `${n} ${cardsWord(n)}`
        : n === 1
          ? first.name
          : `${n} copies of ${first.name}`;
    const verb = pulls.length > 0 && pulls.length === n ? 'Moved' : 'Added';
    pushToast({
      message: `${verb} ${what} to ${where}`,
      tone: 'success',
      actionLabel: 'Undo',
      onAction: undo,
    });
    setBusyDeckId(null);
    onAdded?.();
    // A bulk add that left cards out says which and why before it closes;
    // everything else is told by the toast.
    if (mode === 'bulk' && skipped.length > 0) setResult({ deck, added: n, skipped });
    else sheetRef.current?.close();
  };

  const handlePick = (deck: Deck) => {
    if (busyDeckId) return;
    const liveDeck = useDecksStore.getState().decks.find((d) => d.id === deck.id);
    if (!liveDeck) return;
    const plan = livePlan(liveDeck);
    if (planAddCount(plan) === 0) return;
    if (plan.pull.length > 0) {
      setPrompt({ deck: liveDeck, plan });
      return;
    }
    void commit(liveDeck, plan, false);
  };

  const liveDeckOf = (deck: Deck) =>
    useDecksStore.getState().decks.find((d) => d.id === deck.id) ?? null;

  const retry = () => {
    if (!error) return;
    const deck = useDecksStore.getState().decks.find((d) => d.id === error.deckId);
    if (!deck) return setError(null);
    const plan = livePlan(deck);
    // A copy that became held elsewhere since the first try is asked about
    // again: Retry never moves anything the player hasn't agreed to.
    if (!error.skipPulls && plan.pull.length > 0) {
      setError(null);
      setPrompt({ deck, plan });
      return;
    }
    void commit(deck, plan, error.skipPulls);
  };

  const clampQty = (n: number) => Math.max(1, Math.min(total, n));
  const errorDeck = error ? decks.find((d) => d.id === error.deckId) : null;

  // A bulk add that left cards out: the same sheet, now saying what went in
  // and what didn't, with the deck one tap away.
  const resultBody = result && (
    <div className="add-deck-result">
      <p className="add-deck-result-lead">
        Skipped {result.skipped.length} {cardsWord(result.skipped.length)}
      </p>
      <ul className="add-deck-result-list" role="list">
        {result.skipped.map(({ copy, reason, where }) => (
          <li key={copy.copyId} className="add-deck-result-row">
            <span className="truncate-name add-deck-result-name">{copy.name}</span>
            <span className="add-deck-result-reason">{skipLabel(reason, where)}</span>
          </li>
        ))}
      </ul>
    </div>
  );

  const zoneControl = (
    <div className="add-deck-controls">
      <SegmentedControl<AddToDeckZone>
        ariaLabel="Deck zone"
        value={zone}
        options={ADD_TO_DECK_ZONES.map((z) => ({ value: z.value, label: z.label }))}
        onChange={setZone}
      />
      {mode === 'single' && showQuantity && total > 1 && (
        <div className="card-edit-qty-controls add-deck-qty" role="group" aria-label="Copies">
          <IconButton
            className="card-edit-qty-btn"
            onClick={() => setQuantity((q) => clampQty(q - 1))}
            disabled={quantity <= 1}
            label="Fewer copies"
            icon={<Minus width={16} height={16} />}
          />
          <span className="add-deck-qty-value" aria-live="polite">
            {quantity} of {total}
          </span>
          <IconButton
            className="card-edit-qty-btn"
            onClick={() => setQuantity((q) => clampQty(q + 1))}
            disabled={quantity >= total}
            label="More copies"
            icon={<Plus width={16} height={16} />}
          />
        </div>
      )}
    </div>
  );

  const toolbar =
    decks.length > 0 ? (
      <>
        {zoneControl}
        {decks.length >= SEARCH_AT && (
          <SearchPill
            value={query}
            onChange={setQuery}
            placeholder="Search decks"
            ariaLabel="Search decks by name or commander"
          />
        )}
      </>
    ) : undefined;

  return (
    <>
      <Sheet
        ref={sheetRef}
        onClose={onClose}
        label="Add to deck"
        eyebrow="Add to deck"
        className="move-deck-sheet add-deck-sheet"
        title={
          result ? (
            `Added ${result.added} ${cardsWord(result.added)} to ${result.deck.name}`
          ) : mode === 'single' ? (
            <>
              {first.name}
              {first.foil ? <FoilBadge card={first} /> : null}
            </>
          ) : (
            `${total} selected ${cardsWord(total)}`
          )
        }
        description={mode === 'single' && !result ? first.setName : undefined}
        toolbar={result ? undefined : toolbar}
        footer={(close) =>
          result ? (
            <>
              <Button
                onClick={() => {
                  close();
                  navigate(`/decks/${result.deck.id}`);
                }}
              >
                Open deck
              </Button>
              <Button variant="primary" onClick={() => close()}>
                Done
              </Button>
            </>
          ) : (
            <Button onClick={() => close()}>Cancel</Button>
          )
        }
      >
        {resultBody}
        {!result && error && (
          <div className="add-deck-error" role="alert" id={errorId}>
            <span>Couldn't add to {errorDeck?.name ?? 'the deck'}. The card data didn't load.</span>
            <Button onClick={retry}>Retry</Button>
          </div>
        )}
        {result ? null : !hydrated ? (
          <ul
            className="card-picker-list move-deck-list"
            aria-busy="true"
            aria-label="Loading your decks"
          >
            {[0, 1, 2].map((i) => (
              <li key={i} className="move-deck-row add-deck-skeleton" aria-hidden>
                <span className="move-deck-row-thumb" />
                <span className="collection-list-skeleton-lines">
                  <span className="collection-list-skeleton-bar is-name" />
                  <span className="collection-list-skeleton-bar" />
                </span>
              </li>
            ))}
          </ul>
        ) : decks.length === 0 ? (
          <EmptyState
            className="add-deck-empty"
            tagline="No decks yet."
            hint="Start a deck, then add cards to it from your collection."
            actions={
              <Button
                variant="primary"
                onClick={() => {
                  sheetRef.current?.close();
                  navigate('/decks/new');
                }}
              >
                Start a deck
              </Button>
            }
          />
        ) : shown.length === 0 ? (
          <div className="card-picker-empty move-deck-no-match">
            <p>No deck matches that.</p>
            <Button variant="link" onClick={() => setQuery('')}>
              Clear search
            </Button>
          </div>
        ) : (
          <ul className="card-picker-list move-deck-list" role="list">
            {shown.map((d) => {
              const plan = plans.get(d.id) ?? planFor(d);
              const { blocked, notes } = rowHints(plan, d, zone, mode, requested);
              const busy = busyDeckId === d.id;
              const held = mode === 'single' ? heldCount(d, first.name) : 0;
              const art = deckCoverArt(d);
              const colors = Array.from(effectiveDeckColors(d));
              const cardCount = deckCardTotal(d);
              const lead = d.commander?.name ?? DECK_FORMAT_CONFIGS[d.format]?.label ?? null;
              const hintId = `${errorId}-${d.id}`;
              const heldId = `${hintId}-held`;
              const showHeld = held > 0 && !blocked && !busy;
              const describedBy =
                [blocked || notes.length > 0 ? hintId : null, showHeld ? heldId : null]
                  .filter(Boolean)
                  .join(' ') || undefined;
              const what = mode === 'single' ? first.name : `${total} ${cardsWord(total)}`;
              const disabled = !!blocked || (!!busyDeckId && !busy);
              return (
                <li key={d.id}>
                  <button
                    type="button"
                    className={`move-deck-row add-deck-row${blocked ? ' is-blocked' : ''}`}
                    style={{ ['--deck-color' as string]: d.color }}
                    onClick={() => !disabled && !busy && handlePick(d)}
                    aria-label={`Add ${what} to ${d.name}`}
                    aria-describedby={describedBy}
                    aria-disabled={disabled || busy || undefined}
                    aria-busy={busy || undefined}
                  >
                    <span className="move-deck-row-thumb" aria-hidden>
                      {art ? <img src={art} alt="" loading="lazy" /> : null}
                    </span>
                    <span className="move-deck-row-text">
                      <span className="move-deck-row-title">
                        <span className="truncate-name move-deck-row-name">{d.name}</span>
                        {colors.length > 0 && (
                          <span className="move-deck-row-pips" aria-hidden>
                            {colors.map((c) => (
                              <ColorPip key={c} color={c} />
                            ))}
                          </span>
                        )}
                      </span>
                      <span className="move-deck-row-meta">
                        {lead && <span className="move-deck-row-lead">{lead}</span>}
                        <span className="move-deck-row-count">
                          {cardCount} {cardsWord(cardCount)}
                        </span>
                      </span>
                      {(blocked || notes.length > 0) && (
                        <span className="add-deck-row-hints" id={hintId}>
                          {blocked ? (
                            <span>{blocked}</span>
                          ) : (
                            notes.map((n) => (
                              <span key={n.text} className={n.warn ? 'is-warn' : undefined}>
                                {n.text}
                              </span>
                            ))
                          )}
                        </span>
                      )}
                    </span>
                    {busy ? (
                      <span className="add-deck-row-busy">Adding…</span>
                    ) : (
                      <>
                        {showHeld && (
                          <Chip id={heldId} className="move-deck-row-held" tone="info">
                            {`Has ${held}`}
                          </Chip>
                        )}
                        {!blocked && (
                          <ChevronRight
                            className="move-deck-row-chevron"
                            width={16}
                            height={16}
                            strokeWidth={2}
                            aria-hidden
                          />
                        )}
                      </>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Sheet>

      {prompt && (
        <PullCopiesPrompt
          deckName={prompt.deck.name}
          pulls={prompt.plan.pull}
          freeCount={prompt.plan.bind.length}
          onCancel={() => setPrompt(null)}
          onSkip={() => {
            const deck = liveDeckOf(prompt.deck);
            setPrompt(null);
            if (deck) void commit(deck, livePlan(deck), true);
          }}
          onMove={() => {
            const deck = liveDeckOf(prompt.deck);
            setPrompt(null);
            if (!deck) return;
            // Re-plan against the live stores: a copy that became held while
            // the prompt was up wasn't part of what the player agreed to.
            const agreed = new Set(prompt.plan.pull.map((p) => p.copy.copyId));
            const plan = livePlan(deck);
            if (plan.pull.some((p) => !agreed.has(p.copy.copyId))) setPrompt({ deck, plan });
            else void commit(deck, plan, false);
          }}
        />
      )}
    </>
  );
}
