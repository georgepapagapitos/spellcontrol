import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useConfirm } from '@/components/overlays/use-confirm';
import {
  clearPlaytestSnapshot,
  fingerprintDeck,
  isResumeWorthy,
  loadPlaytestSnapshot,
  type PlaytestSnapshot,
} from '@/lib/playtest/session-snapshot';
import type { Deck } from '@/store/decks';
import { usePlayStore } from '@/store/play';
import { useAuth } from '@/store/auth';
import { deckToPlaytestInit } from '@/playtest/lib/deck-to-playtest';
import { useCollectionByCopyId } from '@/lib/collection/allocations';
import { usePlaytestStore, flushPendingPlaytestSnapshot, tryRecordSession } from '@/playtest/store';
import { PlaytestBoard } from '@/playtest/components/PlaytestBoard';
import { usePrintedBodies } from '@/playtest/hooks/use-printed-bodies';
import { Button } from '@/components/shared/Button';
import { EmptyState } from '@/components/shared/EmptyState';

/** The online game in which this deck holds this account's seat, if any (the
 *  same test as `useTableSeat`, read once rather than subscribed). */
function seatedGameId(deckId: string): string | null {
  const online = usePlayStore.getState().online;
  const userId = useAuth.getState().user?.id;
  const seated = online?.players.some((p) => p.userId === userId && p.deckId === deckId);
  return userId && seated ? online!.id : null;
}

export interface PlaytestBackTarget {
  label: string;
  to: string;
}

interface Props {
  /** The deck to goldfish. Either one of the viewer's own (from the decks
   *  store) or a shared/public deck adapted by `lib/social/public-deck-to-deck.ts` —
   *  this component does not care which, and must not reach into any store to
   *  find out. */
  deck: Deck;
  /**
   * True when `deck` is NOT in the viewer's decks store — a shared or public
   * deck. The playtest store otherwise resolves the deck by id for the
   * snapshot migration and the session record, and a miss silently degrades
   * both (a resumed Commander game comes back at 20 life; every land-derived
   * stat reads as if the deck had none).
   */
  external?: boolean;
  back: PlaytestBackTarget;
  /** Rendered in the "this deck has no cards" state — the owner gets an "Add
   *  cards" route, a visitor only gets the way back. */
  emptyHint: string;
}

/**
 * The playtest session itself: snapshot/resume, init, teardown, and every
 * state the board can be in. Split out of `PlaytestPage` so a shared or public
 * deck can be goldfished through the exact same machinery as your own — one
 * implementation, two deck sources. The page above decides where the deck
 * comes from, what "back" means, and what to say when it's empty.
 */
export function PlaytestSession({ deck, external: isExternal, back, emptyHint }: Props) {
  const navigate = useNavigate();
  // Passed to the store so it never has to look this deck up by id.
  const external = isExternal ? deck : undefined;
  const state = usePlaytestStore((s) => s.state);
  const init = usePlaytestStore((s) => s.init);
  const hydrate = usePlaytestStore((s) => s.hydrate);
  const teardown = usePlaytestStore((s) => s.teardown);
  const storeDeckId = usePlaytestStore((s) => s.deckId);
  const phase = usePlaytestStore((s) => s.phase);
  const setTableGameId = usePlaytestStore((s) => s.setTableGameId);
  const { confirm, dialog: confirmDialog } = useConfirm();
  // Backfills printed power/toughness the deck's own cards are missing, so a
  // creature on the board shows a P/T box whatever era the deck was built in.
  usePrintedBodies(deck);
  // Your collection by copy id, so each allocated slot is dealt as the
  // printing you own — the one the deck view shows. Undefined while the
  // collection loads; the session waits for it rather than dealing one
  // printing and swapping to another. A shared or public deck's allocations
  // point into its OWNER's collection, so it never waits and never looks.
  const collectionById = useCollectionByCopyId();
  const awaitingCollection = !isExternal && collectionById === undefined;
  const ownedCopies = isExternal ? undefined : collectionById;

  // The deck id a resume-vs-fresh prompt is currently open for. It gates only
  // the prompt: while the confirm dialog is up the effect below can re-run
  // (deps churn) and must not stack a second dialog. It is NOT a "done this
  // deck" latch — an earlier version latched on the deck id, and React's
  // StrictMode remount (mount → teardown → mount) then left the page on
  // "Shuffling…" forever: the teardown cleared the store, the re-run saw the
  // latch and bailed, and nothing ever called init() again. Whether a
  // session exists is answered by `storeDeckId`, so that is the only latch.
  const promptingForRef = useRef<string | null>(null);
  // A deck whose cards can't be turned into a playable session (a malformed
  // entry, a corrupt snapshot) used to leave the "Shuffling…" spinner up
  // forever with no way out but the browser's back button.
  const [initFailed, setInitFailed] = useState(false);

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (storeDeckId === deck.id) return;
    if (awaitingCollection) return;
    if (promptingForRef.current === deck.id) return; // resume prompt already open
    // Commit any still-debounced write for whatever deck was previously
    // loaded before we touch the store for this one (route can swap decks
    // without unmounting the page).
    flushPendingPlaytestSnapshot();

    // Both entry points funnel through here so a throw anywhere in
    // deck→session conversion surfaces as a real error state, not a spinner
    // that never resolves.
    function startSession(run: () => void) {
      try {
        run();
        setTableGameId(seatedGameId(deck.id));
      } catch {
        setInitFailed(true);
      }
    }

    // Declining a resume-worthy snapshot in favor of a fresh game is a session
    // boundary the live store never saw (it never loaded this state) — capture
    // it into the deck's history (E141) before discarding.
    function startFresh(forDeck: Deck, snap: PlaytestSnapshot) {
      tryRecordSession(
        forDeck.id,
        snap.state,
        snap.gameLog ?? [],
        snap.mulliganCount,
        snap.resistanceLevel !== 'off',
        forDeck
      );
      clearPlaytestSnapshot(forDeck.id);
      startSession(() =>
        init(forDeck.id, deckToPlaytestInit(forDeck, { collectionById: ownedCopies }), external)
      );
    }

    async function offerResume(forDeck: Deck, snap: PlaytestSnapshot) {
      promptingForRef.current = forDeck.id;
      let resume: boolean;
      try {
        if (snap.tableGameId) {
          // A rematch made while this tab was closed is only known to the
          // server: the table kept from last time still names the old game.
          await usePlayStore.getState().refreshOnline();
          if (!mounted.current) return;
          // The game before a rematch is over: there is nothing to resume into.
          const tableGame = seatedGameId(forDeck.id);
          if (tableGame && snap.tableGameId !== tableGame) {
            startFresh(forDeck, snap);
            return;
          }
        }
        resume = await confirm({
          title: 'Resume game?',
          body: `Turn ${snap.state.turn} is still in progress. Starting fresh discards that game.`,
          confirmLabel: 'Resume',
          cancelLabel: 'Start fresh',
        });
      } finally {
        promptingForRef.current = null;
      }
      if (resume) {
        startSession(() => hydrate(forDeck.id, snap, external));
      } else {
        startFresh(forDeck, snap);
      }
    }

    const snapshot = loadPlaytestSnapshot(deck.id, fingerprintDeck(deck));
    if (snapshot && isResumeWorthy(snapshot)) {
      void offerResume(deck, snapshot);
      return;
    }
    startSession(() =>
      init(deck.id, deckToPlaytestInit(deck, { collectionById: ownedCopies }), external)
    );
  }, [
    deck,
    external,
    storeDeckId,
    init,
    hydrate,
    confirm,
    awaitingCollection,
    ownedCopies,
    setTableGameId,
  ]);

  // A board reset from the game menu is a new deal too. Never restamped when
  // only the table's id changes: after a rematch the board still holds the
  // old game until it is dealt again.
  const lastPhase = useRef(phase);
  useEffect(() => {
    const dealt = phase === 'opening' && lastPhase.current !== 'opening';
    lastPhase.current = phase;
    if (dealt && storeDeckId === deck.id) setTableGameId(seatedGameId(deck.id));
  }, [phase, storeDeckId, deck.id, setTableGameId]);

  useEffect(
    () => () => {
      flushPendingPlaytestSnapshot();
      teardown();
    },
    [teardown]
  );

  if (deck.cards.length === 0) {
    return (
      <EmptyState
        tagline="Nothing to playtest yet."
        hint={emptyHint}
        actions={
          <Button variant="primary" to={back.to}>
            {back.label}
          </Button>
        }
      />
    );
  }
  if (initFailed) {
    return (
      <EmptyState
        tagline="Couldn't start this playtest."
        hint="Something in this deck couldn't be dealt. Retry, or go back and check the list."
        actions={
          <>
            <Button
              variant="primary"
              onClick={() => {
                // Clear any snapshot that might itself be the problem, and let
                // the effect re-run from scratch for this deck.
                clearPlaytestSnapshot(deck.id);
                promptingForRef.current = null;
                setInitFailed(false);
              }}
            >
              Retry
            </Button>
            <Button to={back.to}>{back.label}</Button>
          </>
        }
      />
    );
  }
  if (!state) {
    return (
      <>
        <div className="page-loader page-loader--message" role="status" aria-live="polite">
          <span className="spinner" aria-hidden="true" />
          <span className="page-loader-message">Shuffling…</span>
        </div>
        {confirmDialog}
      </>
    );
  }

  return (
    <div className="playtest-page">
      <PlaytestBoard state={state} backLabel={back.label} onBack={() => navigate(back.to)} />
      {confirmDialog}
    </div>
  );
}
