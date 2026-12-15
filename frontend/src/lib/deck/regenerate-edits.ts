import type { Customization, ScryfallCard } from '@/deck-builder/types';
import { SETTING_SCOPE } from '@/deck-builder/lib/constants/setting-scope';
import type { Deck, DeckCard } from '@/store/decks';

/**
 * What a generated deck looked like the moment it was saved, so a later
 * Regenerate can tell what the player changed since. Names only: an edit is
 * "a card is in or out", so a printing swap or a quantity change never reads
 * as one, and a commander or basic-land change is not a card edit at all.
 */
export interface GeneratedList {
  /** Every non-basic card the generator seated, by name. */
  cards: string[];
  /** The commander (and partner) it was built around. */
  commanders: string[];
  /** Cards the player had kept out that this build was told to ban (a carried
   *  cut, or a toolbar one-shot ban). The generator leaves them out, so they
   *  can't show up as missing from `cards`; recording them is what lets a cut
   *  survive any number of regenerates. */
  cut?: string[];
  /** Another take (E1116): what the recent takes behind this build demoted,
   *  oldest first, and the settings they were built at (lib/deck/another-take). */
  takes?: NonNullable<Customization['tempEarlierTakes']>;
}

/**
 * The settings a Regenerate replays to rebuild like-for-like: the player's
 * settings and the format's (SETTING_SCOPE). Leaves out the one-shot temp
 * lists and the app-wide preferences (display currency, saved excluded cards
 * and ban lists, applied user lists, Arena only): those live in their own
 * stores, and a Regenerate must not roll them back to whatever they were at
 * build time.
 */
export function regenerateSettings(c: Customization): Partial<Customization> {
  const settings: Partial<Record<keyof Customization, unknown>> = {};
  for (const key of Object.keys(c) as (keyof Customization)[]) {
    const scope = SETTING_SCOPE[key];
    if (scope === 'setting' || scope === 'format') settings[key] = c[key];
  }
  return settings as Partial<Customization>;
}

/** What the player did to the list since it was generated. */
export interface DeckEdits {
  added: string[];
  cut: string[];
}

const isBasic = (card: Pick<ScryfallCard, 'type_line'>): boolean =>
  /\bBasic\b/.test(card.type_line ?? '');

const nonBasicNames = (cards: DeckCard[]): Set<string> =>
  new Set(cards.filter((c) => !isBasic(c.card)).map((c) => c.card.name));

/** Snapshot taken by saveGeneratedDeck, next to the rest of the generation context. */
export function snapshotGeneratedList(
  cards: DeckCard[],
  commander: ScryfallCard | null | undefined,
  partner: ScryfallCard | null | undefined,
  bans: readonly string[] = []
): GeneratedList {
  return {
    cut: [...new Set(bans)],
    cards: [...nonBasicNames(cards)],
    commanders: [commander?.name, partner?.name].filter((n): n is string => !!n),
  };
}

/**
 * The player's edits to a generated deck, or null when there is nothing to
 * carry: a deck saved before the snapshot existed (guessing would invent
 * edits), or one whose commander was swapped (the old list was built around
 * someone else, so every card would read as cut). Toolbar one-shot bans ride
 * along with the carried cuts on purpose: "keep my edits" keeps everything the
 * player kept out of the last build, and the label count shows it. Only the
 * main deck counts;
 * a card parked in the sideboard or the considering pile is out of the list.
 */
/** The commanders a generated list was built around are the deck's own now:
 *  a swapped commander means the list was built around someone else. */
export function builtForCommanders(
  deck: Pick<Deck, 'commander' | 'partnerCommander' | 'generationContext'>
): boolean {
  const recorded = deck.generationContext?.generatedList?.commanders ?? [];
  const now = [deck.commander?.name, deck.partnerCommander?.name].filter(Boolean);
  return now.length === recorded.length && now.every((n, i) => n === recorded[i]);
}

export function deckEdits(
  deck: Pick<Deck, 'cards' | 'commander' | 'partnerCommander' | 'generationContext'>
): DeckEdits | null {
  const baseline = deck.generationContext?.generatedList;
  if (!baseline || !builtForCommanders(deck)) return null;
  const before = new Set(baseline.cards);
  const after = nonBasicNames(deck.cards);
  // A carried cut still absent from the deck stays a cut; the player putting
  // one back has un-cut it, so it reads as neither added nor cut.
  const carried = new Set(baseline.cut ?? []);
  const added = [...after].filter((n) => !before.has(n) && !carried.has(n));
  const cut = [...new Set([...before, ...carried].filter((n) => !after.has(n)))];
  return added.length + cut.length > 0 ? { added, cut } : null;
}

/** The control's label, with the counts the player is agreeing to carry. */
export function keepEditsLabel({ added, cut }: DeckEdits): string {
  return `Keep my edits (${added.length} added, ${cut.length} cut)`;
}

/** Whether the build carries the edits right now: every cut banned for it and
 *  every addition pinned. Read from the settings rather than kept beside them,
 *  so anything that clears them (a new commander, the same one picked again)
 *  turns the switch off with them. */
export function editsKept(
  c: Pick<Customization, 'mustIncludeCards' | 'tempBannedCards'>,
  { added, cut }: DeckEdits
): boolean {
  return (
    cut.every((n) => c.tempBannedCards.includes(n)) &&
    added.every((n) => c.mustIncludeCards.includes(n))
  );
}

/**
 * The generator fields that carry the edits: added cards join the must-include
 * list, cut cards join the temporary ban list (which the generator clears once
 * it has used it, so a one-off regenerate never touches the saved ban lists).
 * A cut card the source build had pinned is unpinned, since a pin and a ban on
 * one card is a conflict. Turning it off removes exactly what turning it on
 * added, and leaves anything the player typed in since.
 */
export function keepEditsPatch(
  current: Pick<Customization, 'mustIncludeCards' | 'tempBannedCards'>,
  edits: DeckEdits,
  keep: boolean,
  original: readonly string[] = []
): Pick<Customization, 'mustIncludeCards' | 'tempBannedCards'> {
  const cut = new Set(edits.cut);
  const added = new Set(edits.added);
  if (keep) {
    return {
      mustIncludeCards: [
        ...new Set([...current.mustIncludeCards.filter((n) => !cut.has(n)), ...edits.added]),
      ],
      tempBannedCards: [...new Set([...current.tempBannedCards, ...edits.cut])],
    };
  }
  const originalSet = new Set(original);
  return {
    mustIncludeCards: [
      ...new Set([
        ...current.mustIncludeCards.filter((n) => !added.has(n) || originalSet.has(n)),
        ...original.filter((n) => cut.has(n)),
      ]),
    ],
    tempBannedCards: current.tempBannedCards.filter((n) => !cut.has(n)),
  };
}
