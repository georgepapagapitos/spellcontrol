import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Dices, X } from 'lucide-react';
import { Modal } from '@/components/overlays/Modal';
import { SearchPill } from '@/components/search/SearchPill';
import { TabData, Tabs } from '@/components/overlays/Tabs';
import { ManaCost } from '@/components/shared/ManaCost';
import { deckPickerLabels } from '@/lib/play/deck-picker-labels';
import { searchStarterDecks, starterDeckLocalId } from '@/lib/play/starter-decks';
import {
  colorIdentityCost,
  colorIdentityLabel,
  ensureProductCommander,
  useProductCommander,
} from '@/lib/import-export/use-product-commander';
import { userMessage } from '@/lib/util/user-error';
import { fetchFriendDecks, type FriendDeck } from '@/lib/social/friend-decks-client';
import { effectiveBracket, type Deck } from '../../store/decks';
import type { PlayerDeckFacts } from '@spellcontrol/game-core';
import { deckFactsOf, winTurnOf } from '@/lib/play/pod-sheet';
import { signatureMissesCombos } from '@/lib/deck-analysis/bracket-signature';
import { bracketTextWithEstimate } from '@/lib/deck-analysis/format-bracket-label';
import type { ProductSummary } from '../../types';
import { IconButton } from '@/components/shared/Button';
import { LoadError } from '@/components/shared/LoadError';
import { deckVersionOf } from '@/lib/deck/deck-version';
import './DeckPickerDialog.css';
import { estimatedBracket } from '@/lib/deck/bracket-scheme';

/**
 * What a seat needs to know about the deck behind it. A saved deck and a
 * starter deck agree on exactly this much, which is what lets one picker
 * offer both: the roster shows a name, a commander and the colors, and only
 * the player who owns the seat ever resolves the cards (on the way to their
 * board).
 */
export interface PickedDeck {
  id: string;
  name: string;
  commander: string | null;
  partner: string | null;
  colorIdentity: string[];
  /**
   * The deck's bracket at pick time (owner's declared `bracketOverride`, else
   * the last computed `bracketEstimation`) — see `effectiveBracket`. Null
   * when neither is known yet (a fresh deck that has never been analyzed, or
   * a starter deck, whose estimate isn't computed here). Carried through so
   * the seat can publish it to the table (board E370) without the server
   * ever needing the deck's cards or tag data.
   */
  bracket: 1 | 2 | 3 | 4 | 5 | null;
  /**
   * The list as it stands at pick time (`deckVersionOf`), so a finished game
   * can say which version of the deck played. Null for a deck whose cards this
   * device does not hold (a friend's, a starter).
   */
  version: string | null;
  /**
   * Game Changers, combos and win turn from the deck's last bracket estimate,
   * for the pod sheet. Absent for a deck this device holds no estimate for
   * (a friend's, a starter): the seat then shows nothing rather than zeros.
   */
  facts?: PlayerDeckFacts | null;
  /**
   * Times the deck's win path, which takes a moment. Absent when this device
   * does not hold the cards. The lobby publishes the seat first, then the
   * facts again with this turn once it lands.
   */
  resolveWinTurn?: () => Promise<number | null>;
}

function pickedFromDeck(deck: Deck): PickedDeck {
  return {
    id: deck.id,
    name: deck.name,
    commander: deck.commander?.name ?? null,
    // Decks already model the second commander, so a Partner pair shows both.
    partner: deck.partnerCommander?.name ?? null,
    colorIdentity: deck.commander?.color_identity ?? [],
    bracket: (effectiveBracket(deck) as 1 | 2 | 3 | 4 | 5 | undefined) ?? null,
    version: deckVersionOf(deck),
    facts: deckFactsOf(deck),
    resolveWinTurn: () => winTurnOf(deck),
  };
}

/**
 * A friend in the seat. Their own shelf (what they published or showed their
 * friends) becomes the picker's first tab, because at a real table they play
 * their own deck. Never widens the visibility ladder: a private deck of theirs
 * stays out, same as on their friend hub.
 */
export interface DeckOwner {
  id: string;
  name: string;
}

function pickedFromFriendDeck(deck: FriendDeck): PickedDeck {
  const bracket = deck.bracket ?? deck.estimatedBracket;
  return {
    id: deck.deckId,
    name: deck.name,
    commander: deck.commanderName,
    // ponytail: the shelf listing carries one commander name, so a friend's
    // Partner pair seats without the split counter. Add the partner to
    // listing-fields.ts when a friend's partner deck needs it.
    partner: null,
    colorIdentity: deck.colorIdentity,
    bracket: bracket && bracket >= 1 && bracket <= 5 ? (bracket as 1 | 2 | 3 | 4 | 5) : null,
    version: null,
  };
}

type TabId = 'owner' | 'mine' | 'starters';

/** How long to wait after a keystroke before searching the starter catalog. */
const SEARCH_DEBOUNCE_MS = 300;

interface Props {
  decks: Deck[];
  /** The currently picked deck id, so the open dialog marks it. */
  value: string | null;
  onPick: (picked: PickedDeck | null) => void;
  onClose: () => void;
  /**
   * Tab to open on. Defaults to your own decks, or the starters when you have
   * none — the empty case is the whole reason the starter tab exists.
   */
  initialTab?: TabId;
  /** Hide the "My decks" tab entirely (the Decks index' "Play a starter" door). */
  startersOnly?: boolean;
  /**
   * Offer the starter catalog. Off for a local game: everyone at that table
   * plays a deck someone physically brought, and nobody has a precon they
   * picked from a list.
   */
  showStarters?: boolean;
  /** A friend in this seat: their decks lead, yours stay one tab over. */
  owner?: DeckOwner;
}

/**
 * The deck picker every seat opens: your decks and the preconstructed starter
 * decks, in one overlay with one search field and one randomizer.
 *
 * It replaced a bare `SelectMenu` of your own decks. A select can't hold the
 * starter catalog (hundreds of precons, searched on the server) and gave a new
 * account a list with nothing in it, which is the one account that most needs
 * something to play.
 */
export function DeckPickerDialog({
  decks,
  value,
  onPick,
  onClose,
  initialTab,
  startersOnly = false,
  showStarters = true,
  owner,
}: Props) {
  const labelId = useId();
  const [tab, setTab] = useState<TabId>(
    () =>
      initialTab ??
      (owner ? 'owner' : startersOnly || (showStarters && decks.length === 0) ? 'starters' : 'mine')
  );
  const tabs = [
    ...(owner
      ? [
          {
            id: 'owner' as const,
            ariaLabel: `${owner.name}'s decks`,
            label: (
              <>
                <TabData>{owner.name}</TabData>'s decks
              </>
            ),
            controls: 'deck-picker-panel',
          },
        ]
      : []),
    { id: 'mine' as const, label: 'My decks', count: decks.length, controls: 'deck-picker-panel' },
    ...(showStarters
      ? [{ id: 'starters' as const, label: 'Starter decks', controls: 'deck-picker-panel' }]
      : []),
  ];
  const showTabs = !startersOnly && tabs.length > 1;
  const [query, setQuery] = useState('');

  const choose = (picked: PickedDeck | null) => {
    onPick(picked);
    onClose();
  };

  return (
    <Modal onClose={onClose} className="modal deck-picker-modal" labelledBy={labelId}>
      <div className="modal-header deck-picker-header">
        <h2 id={labelId}>{startersOnly ? 'Pick a starter deck' : 'Pick a deck'}</h2>
        <IconButton
          variant="quiet"
          onClick={onClose}
          label="Close"
          icon={<X width={20} height={20} strokeWidth={1.8} />}
        />
      </div>
      <div className="modal-body deck-picker-body">
        {showTabs && (
          <Tabs<TabId>
            ariaLabel="Deck source"
            value={tab}
            onChange={(next) => {
              setTab(next);
              setQuery('');
            }}
            tabs={tabs}
          />
        )}
        <div
          className="deck-picker-panel"
          id="deck-picker-panel"
          role="tabpanel"
          aria-labelledby={showTabs ? `sc-tab-${tab}` : undefined}
        >
          {tab === 'owner' && owner ? (
            <FriendDecksTab
              owner={owner}
              value={value}
              query={query}
              onQuery={setQuery}
              onChoose={choose}
            />
          ) : tab === 'mine' ? (
            <MyDecksTab
              decks={decks}
              value={value}
              query={query}
              onQuery={setQuery}
              onChoose={choose}
              starterHint={showStarters}
            />
          ) : (
            <StarterDecksTab value={value} query={query} onQuery={setQuery} onChoose={choose} />
          )}
        </div>
      </div>
    </Modal>
  );
}

/** The search pill and the randomizer, which every tab puts in the same place. */
function PickerSearch({
  query,
  onQuery,
  placeholder,
  onRandom,
  randomDisabled,
}: {
  query: string;
  onQuery: (next: string) => void;
  placeholder: string;
  onRandom: () => void;
  randomDisabled: boolean;
}) {
  return (
    <div className="deck-picker-search">
      <SearchPill
        value={query}
        onChange={onQuery}
        placeholder={placeholder}
        ariaLabel={placeholder}
        className="deck-picker-search-pill"
      />
      <IconButton
        variant="secondary"
        className="deck-picker-random"
        onClick={onRandom}
        disabled={randomDisabled}
        label="Pick a random deck"
        icon={<Dices width={18} height={18} strokeWidth={2} />}
      />
    </div>
  );
}

function MyDecksTab({
  decks,
  value,
  query,
  onQuery,
  onChoose,
  starterHint,
}: {
  decks: Deck[];
  value: string | null;
  query: string;
  onQuery: (next: string) => void;
  onChoose: (picked: PickedDeck | null) => void;
  /** Point an empty account at the starter tab, when there is one. */
  starterHint: boolean;
}) {
  // Same-named decks behind the same commander are the common case for
  // generated decks — the labels are made distinct in deckPickerLabels.
  const labels = useMemo(() => deckPickerLabels(decks), [decks]);
  const needle = query.trim().toLowerCase();
  const shown = decks
    .map((deck, i) => ({ deck, label: labels[i] }))
    .filter(
      ({ deck, label }) =>
        !needle ||
        label.toLowerCase().includes(needle) ||
        (deck.commander?.name ?? '').toLowerCase().includes(needle)
    );

  return (
    <>
      <PickerSearch
        query={query}
        onQuery={onQuery}
        placeholder="Search by deck name"
        onRandom={() =>
          onChoose(pickedFromDeck(shown[Math.floor(Math.random() * shown.length)].deck))
        }
        randomDisabled={shown.length < 2}
      />
      {decks.length === 0 ? (
        <p className="deck-picker-empty">
          {starterHint
            ? 'You have no decks yet. The starter decks are ready to play without building one.'
            : 'You have no decks yet.'}
        </p>
      ) : shown.length === 0 ? (
        <p className="deck-picker-empty">No deck of yours matches that.</p>
      ) : (
        <ul className="deck-picker-list">
          {value && (
            <li>
              <button
                type="button"
                className="deck-picker-row deck-picker-row-clear"
                onClick={() => onChoose(null)}
              >
                <span className="deck-picker-row-name">No deck</span>
              </button>
            </li>
          )}
          {shown.map(({ deck, label }) => {
            const bracket = effectiveBracket(deck);
            // A stated bracket that differs from the estimate carries the
            // estimate alongside it — this list is what shows up when a
            // teammate/opponent chooses a deck for the table (2026-09-24
            // ruling). On Auto, bracket already IS the estimate.
            const estimate = estimatedBracket(deck);
            const bracketText =
              bracket !== undefined
                ? deck.bracketOverride != null && estimate != null && estimate !== bracket
                  ? bracketTextWithEstimate(
                      bracket,
                      estimate,
                      signatureMissesCombos(deck.gradeBracketSignature)
                    )
                  : `Bracket ${bracket}`
                : undefined;
            return (
              <li key={deck.id}>
                <button
                  type="button"
                  className="deck-picker-row"
                  aria-current={deck.id === value || undefined}
                  onClick={() => onChoose(pickedFromDeck(deck))}
                >
                  <span className="text-stack">
                    <span className="deck-picker-row-name">{deck.name}</span>
                    {deck.commander && (
                      <span className="deck-picker-row-meta">{deck.commander.name}</span>
                    )}
                  </span>
                  {label !== deck.name && <span className="sr-only">{label}</span>}
                  {bracketText && <span className="deck-picker-row-bracket">{bracketText}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

function FriendDecksTab({
  owner,
  value,
  query,
  onQuery,
  onChoose,
}: {
  owner: DeckOwner;
  value: string | null;
  query: string;
  onQuery: (next: string) => void;
  onChoose: (picked: PickedDeck | null) => void;
}) {
  const [decks, setDecks] = useState<FriendDeck[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetchFriendDecks(owner.id);
        if (!cancelled) setDecks(res.decks);
      } catch (e) {
        if (!cancelled) setError(userMessage(e, `Couldn't load ${owner.name}'s decks.`));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [owner.id, owner.name, attempt]);

  const retry = () => {
    setError(null);
    setDecks(null);
    setAttempt((n) => n + 1);
  };

  const needle = query.trim().toLowerCase();
  const shown = (decks ?? []).filter(
    (deck) =>
      !needle ||
      deck.name.toLowerCase().includes(needle) ||
      (deck.commanderName ?? '').toLowerCase().includes(needle)
  );

  return (
    <>
      <PickerSearch
        query={query}
        onQuery={onQuery}
        placeholder="Search by deck name"
        onRandom={() =>
          onChoose(pickedFromFriendDeck(shown[Math.floor(Math.random() * shown.length)]))
        }
        randomDisabled={shown.length < 2}
      />
      {error ? (
        <LoadError message={error} onRetry={retry} />
      ) : decks === null ? (
        <p className="deck-picker-empty">
          <span className="spinner" aria-hidden="true" /> Loading {owner.name}'s decks…
        </p>
      ) : decks.length === 0 ? (
        <p className="deck-picker-empty">
          {owner.name} has no decks shared with friends. A deck they publish or share with friends
          shows up here.
        </p>
      ) : shown.length === 0 ? (
        <p className="deck-picker-empty">No deck of {owner.name}'s matches that.</p>
      ) : (
        <ul className="deck-picker-list">
          {value && (
            <li>
              <button
                type="button"
                className="deck-picker-row deck-picker-row-clear"
                onClick={() => onChoose(null)}
              >
                <span className="deck-picker-row-name">No deck</span>
              </button>
            </li>
          )}
          {shown.map((deck) => {
            const bracket = deck.bracket ?? deck.estimatedBracket;
            return (
              <li key={deck.deckId}>
                <button
                  type="button"
                  className="deck-picker-row"
                  aria-current={deck.deckId === value || undefined}
                  onClick={() => onChoose(pickedFromFriendDeck(deck))}
                >
                  <span className="text-stack">
                    <span className="deck-picker-row-name">{deck.name}</span>
                    {deck.commanderName && (
                      <span className="deck-picker-row-meta">{deck.commanderName}</span>
                    )}
                  </span>
                  {bracket != null && (
                    <span className="deck-picker-row-bracket">Bracket {bracket}</span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

function StarterDecksTab({
  value,
  query,
  onQuery,
  onChoose,
}: {
  value: string | null;
  query: string;
  onQuery: (next: string) => void;
  onChoose: (picked: PickedDeck) => void;
}) {
  const [results, setResults] = useState<ProductSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const debounceRef = useRef<number | null>(null);

  // Debounced catalog search. An empty query lists the newest precons, so the
  // tab is browsable rather than a blank box demanding a name.
  useEffect(() => {
    let cancelled = false;
    if (debounceRef.current) window.clearTimeout(debounceRef.current);
    debounceRef.current = window.setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        const products = await searchStarterDecks(query.trim());
        if (!cancelled) setResults(products);
      } catch (e) {
        if (!cancelled) {
          setError(userMessage(e, "Couldn't load the starter decks. Check your connection."));
          setResults([]);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      if (debounceRef.current) window.clearTimeout(debounceRef.current);
    };
  }, [query, attempt]);

  // A starter's commander is what the roster shows the rest of the table, so
  // it is resolved before the pick lands — cache-first, so a row that already
  // enriched itself picks without a round-trip.
  const pick = async (product: ProductSummary) => {
    setPicking(product.fileName);
    const summary = await ensureProductCommander(product.fileName);
    onChoose({
      id: starterDeckLocalId(product.fileName),
      name: product.name,
      commander: summary?.name ?? null,
      // MTGJSON gives a precon one commander; a Partner precon plays its
      // second commander out of the 99, which is wrong at a table and not
      // ours to guess.
      partner: null,
      colorIdentity: summary?.colorIdentity ?? [],
      // A starter's bracket isn't estimated here (no owned Deck record to
      // hang a persisted estimate off of) — never a guess, so it's absent.
      bracket: null,
      version: null,
    });
  };

  return (
    <>
      <PickerSearch
        query={query}
        onQuery={onQuery}
        placeholder="Search by deck name"
        onRandom={() => void pick(results[Math.floor(Math.random() * results.length)])}
        randomDisabled={loading || results.length < 2}
      />
      {error ? (
        <LoadError
          message={error}
          onRetry={() => {
            setError(null);
            setLoading(true);
            setAttempt((n) => n + 1);
          }}
        />
      ) : loading ? (
        <p className="deck-picker-empty">
          <span className="spinner" aria-hidden="true" /> Loading the starter decks…
        </p>
      ) : results.length === 0 ? (
        <p className="deck-picker-empty">No starter deck matches that.</p>
      ) : (
        <ul className="deck-picker-list">
          {results.map((product) => (
            <StarterRow
              key={product.fileName}
              product={product}
              picked={starterDeckLocalId(product.fileName) === value}
              busy={picking === product.fileName}
              onPick={pick}
            />
          ))}
        </ul>
      )}
    </>
  );
}

function StarterRow({
  product,
  picked,
  busy,
  onPick,
}: {
  product: ProductSummary;
  picked: boolean;
  busy: boolean;
  onPick: (product: ProductSummary) => void;
}) {
  const { summary, ref } = useProductCommander<HTMLLIElement>(product.fileName);
  const cost = colorIdentityCost(summary);

  return (
    <li ref={ref}>
      <button
        type="button"
        className="deck-picker-row"
        aria-current={picked || undefined}
        onClick={() => onPick(product)}
        disabled={busy}
      >
        <span className="text-stack">
          <span className="deck-picker-row-name">{product.name}</span>
          <span className="deck-picker-row-meta">
            {summary?.name ??
              (product.releaseDate ? product.releaseDate.slice(0, 4) : product.code)}
          </span>
        </span>
        {busy ? (
          <span className="spinner" aria-label="Picking that deck" role="img" />
        ) : (
          summary &&
          cost && (
            <span
              className="deck-picker-row-colors"
              role="img"
              aria-label={colorIdentityLabel(summary)}
            >
              <ManaCost cost={cost} />
            </span>
          )
        )}
      </button>
    </li>
  );
}
