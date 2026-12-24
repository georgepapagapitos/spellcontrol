/**
 * The one test for "this combo is really in the deck": every named piece is
 * there (the match's `inDeck` bucket) AND any card the combo needs but doesn't
 * name ("a creature that untaps a land") is there too. The match buckets only
 * know names, so without the second half an EDHREC-average Meren listed five
 * combos when it could run one. Everything that says a combo is in the deck
 * reads this: the hero, the Combos panel, the public page, win conditions.
 *
 * The test reads the whole deck per combo and a deck can be one card away from
 * hundreds, so a surface asks only while it is showing combos, the work runs in
 * slices off the render, and each answer is kept per deck list and combo.
 */
import { useEffect, useMemo, useState } from 'react';
import {
  evaluateTemplate,
  resolveComboTemplates,
  type OracleTagLookup,
} from '@spellcontrol/deck-metrics';
import type { ScryfallCard } from '@/deck-builder/types';
import {
  ensureCardTags,
  getCardTags,
  isCardTagsReady,
  isKnownCardTag,
  useCardTagsError,
  useCardTagsReady,
} from '@/lib/cards/card-tags';
import type { ComboMatch, ComboMatchResponse } from '@/types/combos';

/** Milliseconds of checking per slice before the browser gets the thread back. */
const SLICE_MS = 6;
/** Deck lists remembered; the oldest is forgotten past this. */
const REMEMBERED_DECKS = 8;

/** Deck list → combo id → still needs a card. A list is its set of card names:
 *  a quantity change asks nothing new. */
const answersByDeck = new Map<string, Map<string, boolean>>();
const lastAnswers = new Map<string, boolean>();
const deckKeys = new WeakMap<readonly ScryfallCard[], string>();

function deckKey(deckCards: readonly ScryfallCard[]): string {
  let key = deckKeys.get(deckCards);
  if (key === undefined) {
    key = [...new Set(deckCards.map((c) => c.name))].sort().join('|');
    deckKeys.set(deckCards, key);
  }
  return key;
}

function answersFor(key: string): Map<string, boolean> {
  let answers = answersByDeck.get(key);
  if (!answers) {
    if (answersByDeck.size >= REMEMBERED_DECKS) {
      answersByDeck.delete(answersByDeck.keys().next().value as string);
    }
    answersByDeck.set(key, (answers = new Map()));
  }
  return answers;
}

/** Spellbook marks a variant with unnamed cards with "--" in its id; a row can
 *  carry the names without it, and the reverse on stale ingest data. */
function namesUnnamedCard({ combo }: ComboMatch): boolean {
  return !!combo.templates?.length || combo.id.includes('--');
}

function readsOracleTags(match: ComboMatch): boolean {
  return !!match.combo.templateQueries?.some((q) => q?.includes('otag:'));
}

const TAGS: OracleTagLookup = {
  isKnownTag: isKnownCardTag,
  hasTag: (name, tag) => getCardTags(name).includes(tag),
};

/** Deck → template query → the cards that meet it. Hundreds of combos share a
 *  few dozen queries, so each is read against the deck once. */
const fitting = new WeakMap<readonly ScryfallCard[], Map<string, ScryfallCard[]>>();

function cardsFitting(query: string, deckCards: readonly ScryfallCard[]): ScryfallCard[] {
  let byQuery = fitting.get(deckCards);
  if (!byQuery) fitting.set(deckCards, (byQuery = new Map()));
  let cards = byQuery.get(query);
  if (!cards) {
    cards = deckCards.filter((c) => evaluateTemplate(query, c, TAGS) === true);
    if (isCardTagsReady() || !query.includes('otag:')) byQuery.set(query, cards);
  }
  return cards;
}

/** How long anything waits for the tag snapshot (735 KB over the wire) before
 *  going on without it. Well inside the analysis's own 20 s limit. */
export const TAG_WAIT_MS = 5_000;

let tagWaitExpired = false;

/**
 * Wait for the tag snapshot, but never for ever: true when it is in. Once a wait
 * has run out, later callers don't sit through it again.
 */
export async function waitForCardTags(): Promise<boolean> {
  const load = ensureCardTags().catch(() => undefined);
  if (isCardTagsReady() || tagWaitExpired) return isCardTagsReady();
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    load,
    new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        tagWaitExpired = true;
        resolve();
      }, TAG_WAIT_MS);
    }),
  ]);
  clearTimeout(timer);
  return isCardTagsReady();
}

/** True when one of these combos can't be checked until the snapshot is in. */
export function hasUncheckedCombos(matches: readonly ComboMatch[] | undefined): boolean {
  return !isCardTagsReady() && !!matches?.some((m) => namesUnnamedCard(m) && readsOracleTags(m));
}

/** True when the combo needs a card it doesn't name and the deck has none that fits. */
export function comboStillNeedsCard(
  match: ComboMatch,
  deckCards: readonly ScryfallCard[]
): boolean {
  if (!namesUnnamedCard(match)) return false;
  // A tag clause can't be read yet: not known to be met, and not kept.
  if (readsOracleTags(match) && !isCardTagsReady()) return true;
  const answers = answersFor(deckKey(deckCards));
  const known = answers.get(match.combo.id);
  if (known !== undefined) return known;
  const { id, templateQueries, cards } = match.combo;
  const candidates = new Set(
    templateQueries?.flatMap((q) => (q == null ? [] : cardsFitting(q, deckCards)))
  );
  const needs = !resolveComboTemplates(
    templateQueries,
    cards.map((c) => c.cardName),
    [...candidates],
    TAGS
  ).satisfied;
  answers.set(id, needs);
  return needs;
}

/** Answer each match, yielding to the browser between slices. Null once cancelled. */
export async function resolveCombosSliced(
  matches: readonly ComboMatch[],
  deckCards: readonly ScryfallCard[],
  isCancelled: () => boolean = () => false
): Promise<Map<string, boolean> | null> {
  const answers = new Map<string, boolean>();
  let until = 0;
  for (const m of matches) {
    if (performance.now() >= until) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (isCancelled()) return null;
      until = performance.now() + SLICE_MS;
    }
    answers.set(m.combo.id, comboStillNeedsCard(m, deckCards));
  }
  return answers;
}

/** The one-away combos that one card completes: not the ones also short a card
 *  they don't name. Tag clauses wait for the snapshot, as in-deck ones do. */
export async function completableOneAway(
  resp: ComboMatchResponse | null | undefined,
  deckCards: readonly ScryfallCard[]
): Promise<ComboMatch[]> {
  const oneAway = resp?.oneAway ?? [];
  if (oneAway.some(readsOracleTags)) await waitForCardTags();
  const needs = await resolveCombosSliced(oneAway, deckCards);
  return oneAway.filter((m) => !needs?.get(m.combo.id));
}

export interface CombosByCompleteness {
  /** Known: every card is in the deck. */
  complete: ComboMatch[];
  /** Known: named pieces are in, a card of a required kind is still missing. */
  needsCard: ComboMatch[];
  /** Not answered yet: a count that leaves these out is not the count. */
  pending: ComboMatch[];
  /** Can't be answered: the tag snapshot failed or is too slow. Left out, and
   *  said so; answered if it arrives. */
  unchecked: ComboMatch[];
}

/**
 * Sort `matches` by whether the deck can really run them. Nothing is checked
 * while `wanted` is false (no combo is on screen): those matches are `pending`.
 */
export function useCompleteCombos(
  matches: readonly ComboMatch[] | undefined,
  deckCards: readonly ScryfallCard[],
  wanted = true
): CombosByCompleteness {
  const unnamed = useMemo(() => (matches ?? []).filter(namesUnnamedCard), [matches]);
  const key = unnamed.length > 0 ? deckKey(deckCards) : '';
  const wantsTags = wanted && unnamed.some(readsOracleTags);
  const tagsReady = useCardTagsReady(wantsTags);
  // A snapshot that failed or never answers is not waited for past the bound.
  const tagsFailed = useCardTagsError();
  const [gaveUp, setGaveUp] = useState(false);
  useEffect(() => {
    if (!wantsTags || tagsReady) return;
    let cancelled = false;
    void waitForCardTags().then((ready) => {
      if (!cancelled && !ready) setGaveUp(true);
    });
    return () => {
      cancelled = true;
    };
  }, [wantsTags, tagsReady]);
  const givenUp = !tagsReady && (gaveUp || tagsFailed);
  const waiting = useMemo(() => {
    const kept = answersByDeck.get(key);
    return unnamed.filter((m) => !kept?.has(m.combo.id) && (tagsReady || !readsOracleTags(m)));
  }, [unnamed, key, tagsReady]);

  const [solved, setSolved] = useState<{ key: string; answers: Map<string, boolean> } | null>(null);
  useEffect(() => {
    if (!wanted || waiting.length === 0) return;
    let cancelled = false;
    void resolveCombosSliced(waiting, deckCards, () => cancelled).then((answers) => {
      if (answers) setSolved({ key, answers });
    });
    return () => {
      cancelled = true;
    };
  }, [wanted, waiting, deckCards, key]);

  const commander = deckCards[0]?.name ?? '';
  return useMemo(() => {
    const out: CombosByCompleteness = { complete: [], needsCard: [], pending: [], unchecked: [] };
    const kept = answersByDeck.get(key);
    for (const m of matches ?? []) {
      if (!namesUnnamedCard(m)) {
        out.complete.push(m);
        continue;
      }
      // The last answer for this commander stands in while an edit's new one is
      // worked out, so a count doesn't blank for those few milliseconds.
      const lastId = `${commander}|${m.combo.id}`;
      const needs =
        kept?.get(m.combo.id) ??
        (solved?.key === key ? solved.answers.get(m.combo.id) : undefined) ??
        lastAnswers.get(lastId);
      if (needs === undefined) {
        (givenUp && readsOracleTags(m) ? out.unchecked : out.pending).push(m);
        continue;
      }
      lastAnswers.set(lastId, needs);
      (needs ? out.needsCard : out.complete).push(m);
    }
    return out;
  }, [matches, key, solved, commander, givenUp]);
}
