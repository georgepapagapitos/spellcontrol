import type { ScryfallCard } from '@/deck-builder/types';
import { DECK_FORMAT_CONFIGS } from '@/deck-builder/lib/constants/archetypes';
import type { Deck } from '@/store/decks';
import { nameList } from '@/lib/util/name-list';
import { earlierTakes, lastBuildLands, lastBuildNames } from './another-take';
import { readsFormatLegal } from './card-release';
import { lockedNames } from './deck-locks';
import {
  builtInAnotherFormat,
  currentFormatSettings,
  withoutFormatOwned,
} from './format-owned-settings';
import { deckEdits } from './regenerate-edits';
import { contextTargetBracket } from './bracket-scheme';
import { legalNow } from './use-currently-legal-names';
import type { PendingAction } from '@/lib/util/pending-action';

/**
 * Router state that sends a generated deck back to the generator with its own
 * settings, themes and partner, for a Regenerate that lands on the compare
 * diff. One builder for every surface that offers it (the decks index tile and
 * the deck page), so the two can't drift on what a regenerate carries.
 *
 * The decks index loads this module, so it stays clear of the deck-builder
 * store and the generator (a guard test walks its imports).
 */
/** The saved settings, with only the locks still in the deck (deck-locks): a
 *  lock on a card the player has since cut must not bring it back. */
function liveLocksOnly(deck: Deck) {
  const saved = inTodaysScheme(deck);
  if (!saved?.lockedCards?.length) return saved;
  return { ...saved, lockedCards: [...lockedNames(deck)] };
}

/** The saved settings with their target bracket read in today's scheme (E1153),
 *  so a regenerate rebuilds for what the old number means now. */
function inTodaysScheme(deck: Deck) {
  const gc = deck.generationContext;
  const saved = gc?.customization;
  if (saved?.targetBracket === undefined) return saved;
  const targetBracket = contextTargetBracket(saved.targetBracket, gc);
  return targetBracket === saved.targetBracket ? saved : { ...saved, targetBracket };
}

function savedBuild(deck: Deck, anotherTake: boolean) {
  return {
    sourceDeckId: deck.id,
    lastBuild: lastBuildNames(deck),
    lastBuildLands: lastBuildLands(deck),
    earlierTakes: earlierTakes(deck),
    ...(anotherTake && { anotherTake }),
    format: deck.format,
    commander: deck.commander,
    partnerCommander: deck.partnerCommander,
    customization: liveLocksOnly(deck),
    edits: deckEdits(deck) ?? undefined,
    themes: (deck.generationContext?.selectedThemes ?? []).map((t) => ({
      name: t.name,
      slug: t.slug ?? '',
      count: t.deckCount ?? 0,
      url: '',
      popularityPercent: t.popularityPercent,
    })),
    targetBracket: contextTargetBracket(
      deck.generationContext?.targetBracket ?? 'all',
      deck.generationContext
    ),
    landCount: deck.generationContext?.landCount ?? 37,
    collectionMode: deck.generationContext?.collectionMode ?? false,
  };
}

type RegeneratePrefill = Omit<ReturnType<typeof savedBuild>, 'landCount'> & {
  /** Absent after a switch to a 99-card format: the EDHREC pre-fill sets it. */
  landCount?: number;
  /** Locked, must-include or hand-added cards the deck's current format doesn't
   *  allow, left out of the prefill. Absent when there are none. */
  illegalCards?: string[];
};

const switchedSinceBuild = (deck: Deck) =>
  builtInAnotherFormat(deck.generationContext?.customization, deck.format);

/** The card names a switched regenerate judges: locks, must-includes and hand additions. */
function judgedNames(prefill: RegeneratePrefill): string[] {
  return [
    ...(prefill.customization?.lockedCards ?? []),
    ...(prefill.customization?.mustIncludeCards ?? []),
    ...(prefill.edits?.added ?? []),
  ];
}

/**
 * The saved build replayed in the deck's CURRENT format. Every format-owned
 * setting is written from the current format (format-owned-settings), except
 * a 99-card format's land count, which is the EDHREC pre-fill's to set.
 *
 * A card the new format doesn't allow is dropped from the locks, the
 * must-includes and the hand additions, and named. Judged the way the deck
 * page judges it: the stored copy's legality (unknown or preview-only reads
 * legal, card-release readsFormatLegal), overruled by `currentlyLegal`, the
 * stored-not-legal names the current card data calls legal (a card added in
 * preview week stays `not_legal` in its stored copy). A must-include that
 * isn't in the deck has no card data to judge, so it stays; the generator's
 * own legality gate still applies to it.
 */
function inCurrentFormat(
  deck: Deck,
  prefill: RegeneratePrefill,
  currentlyLegal: ReadonlySet<string> | undefined
): RegeneratePrefill {
  const config = DECK_FORMAT_CONFIGS[deck.format];
  const key = config.legalityKey;
  const byName = new Map<string, ScryfallCard>(
    [...deck.cards, ...deck.sideboard].map((c) => [c.card.name, c.card])
  );
  const illegal = new Set<string>();
  const legalOnly = (names: string[]) =>
    names.filter((name) => {
      const card = byName.get(name);
      if (!card || readsFormatLegal(card, key) || currentlyLegal?.has(name)) return true;
      illegal.add(name);
      return false;
    });

  const { landCount, ...owned } = currentFormatSettings(deck.format);
  const saved = prefill.customization;
  const customization = {
    ...withoutFormatOwned(saved ?? {}),
    ...owned,
    ...(config.mainboardSize === 99 ? {} : { landCount }),
    ...(saved?.lockedCards && { lockedCards: legalOnly(saved.lockedCards) }),
    ...(saved?.mustIncludeCards && { mustIncludeCards: legalOnly(saved.mustIncludeCards) }),
  };
  const edits = prefill.edits && { ...prefill.edits, added: legalOnly(prefill.edits.added) };
  const { landCount: _oldFormatLands, ...rest } = prefill;
  return {
    ...rest,
    customization,
    edits: edits && edits.added.length + edits.cut.length > 0 ? edits : undefined,
    ...(illegal.size > 0 && { illegalCards: [...illegal] }),
  };
}

export interface RegenerateOptions {
  /** Opens the generator with Another take already on (the compare page's
   *  button); the generator page still lets the player turn it off. */
  anotherTake?: boolean;
  /** See {@link inCurrentFormat}; {@link openRegenerate} looks it up. */
  currentlyLegal?: ReadonlySet<string>;
}

export function regenerateState(
  deck: Deck,
  { anotherTake = false, currentlyLegal }: RegenerateOptions = {}
): { prefill: RegeneratePrefill } {
  const prefill = savedBuild(deck, anotherTake);
  return {
    prefill: switchedSinceBuild(deck) ? inCurrentFormat(deck, prefill, currentlyLegal) : prefill,
  };
}

/** The card lookup's module, loaded on the first switched regenerate and kept
 *  (the decks index doesn't load it until then); a failed load is tried again
 *  next time. */
let client: Promise<typeof import('@/deck-builder/services/scryfall/client')> | undefined;
const scryfallClient = () =>
  (client ??= import('@/deck-builder/services/scryfall/client').catch((error: unknown) => {
    client = undefined;
    throw error;
  }));

/** The regenerate waiting on its card lookup, if one is: the latest call wins. */
let waiting: PendingAction | undefined;

/** Names whose stored copy reads `not_legal` or `banned` in the format: the
 *  ones a switched regenerate asks the current card data about, so a card
 *  released or unbanned since it was stored isn't dropped. */
function storedOutNames(cards: Deck['cards'], legalityKey: string): string[] {
  const names = new Set<string>();
  for (const { card } of cards) {
    const status = card.legalities?.[legalityKey];
    if (status === 'not_legal' || status === 'banned') names.add(card.name);
  }
  return [...names].sort();
}

export interface OpenRegenerateOptions extends Pick<RegenerateOptions, 'anotherTake'> {
  /** False once the player has moved on from where they clicked (another
   *  route or entry): a lookup that ends then opens nothing. */
  stillHere?: () => boolean;
}

/**
 * Open the generator for a Regenerate. A deck switched to another format
 * whose judged cards' stored copies read `not_legal` or `banned` gets their
 * current legalities first (the server's card lookup, as
 * use-currently-legal-names reads it), so a card legal since then isn't
 * dropped. Everything else, a regenerate in the build format included,
 * navigates at once and returns nothing. A failed lookup falls back to the
 * stored copies, with no error shown (they still make a legal build).
 *
 * For a lookup it returns a {@link PendingAction}: the control that started it
 * reads busy ({@link REGENERATE_PENDING_LABEL}) until `done`, and cancels it
 * when the player dismisses the surface, picks something else or leaves. The
 * latest call wins: it cancels a wait still running from an earlier one, so
 * the generator opens for the deck and options of the last click, once. A
 * wait that ends after `stillHere` turns false opens nothing.
 */
export function openRegenerate(
  deck: Deck,
  navigate: (to: string, options: { state: unknown }) => void,
  { anotherTake = false, stillHere = () => true }: OpenRegenerateOptions = {}
): PendingAction | undefined {
  const go = (currentlyLegal?: ReadonlySet<string>) =>
    navigate(regenerateHref(deck), {
      state: regenerateState(deck, { anotherTake, currentlyLegal }),
    });
  const key = DECK_FORMAT_CONFIGS[deck.format].legalityKey;
  const judged = new Set(
    switchedSinceBuild(deck) ? judgedNames(savedBuild(deck, anotherTake)) : []
  );
  const stale = storedOutNames(
    [...deck.cards, ...deck.sideboard].filter((c) => judged.has(c.card.name)),
    key
  );
  waiting?.cancel();
  if (stale.length === 0) {
    go();
    return undefined;
  }
  let settle!: (ran: boolean) => void;
  let settled = false;
  const done = new Promise<boolean>((resolve) => (settle = resolve));
  const finish = (ran: boolean) => {
    if (settled) return false;
    settled = true;
    if (waiting === action) waiting = undefined;
    settle(ran);
    return true;
  };
  const action: PendingAction = { done, cancel: () => void finish(false) };
  waiting = action;
  void scryfallClient()
    // Called off before the lookup started: make no request.
    .then((m) => (settled ? new Map<string, ScryfallCard>() : m.getCurrentCardsByName(stale)))
    .then(
      (byName) => {
        const current = new Map<string, Record<string, string>>();
        for (const [name, card] of byName) if (card.legalities) current.set(name, card.legalities);
        return legalNow(current, stale, key);
      },
      () => undefined
    )
    .then((currentlyLegal) => {
      if (settled) return;
      if (!stillHere()) return void finish(false);
      finish(true);
      go(currentlyLegal);
    });
  return action;
}

/** What a Regenerate or Another take control reads while {@link openRegenerate} waits. */
export const REGENERATE_PENDING_LABEL = 'Checking cards…';

/** The generator page's line for the cards a format switch left out. */
export function illegalCardsNote(names: string[], formatLabel: string): string {
  const one = names.length === 1;
  const them = one ? 'it' : 'them';
  return `${nameList(names)} ${one ? "isn't" : "aren't"} legal in ${formatLabel}, so this build leaves ${them} out.`;
}

/** Where a regenerate lands: the generator, in the source deck's format (a
 *  PDH regenerate must stay PDH). Paired with {@link regenerateState}. */
export function regenerateHref(deck: Pick<Deck, 'format'>): string {
  return `/decks/new/generate?format=${deck.format}`;
}

/** Regenerate needs the settings a generator produced and a commander to
 *  rebuild around; a hand-built or imported deck has neither to replay. */
export function canRegenerate(deck: Pick<Deck, 'source' | 'commander'>): boolean {
  return deck.source === 'generated' && !!deck.commander;
}
