// The invariant checker's hold on a refused build (E1141 weekly): a refusal
// is checked against the deck it gave up on, clause by clause, by rendering
// every refusal the deck bears out. Kept out of deckInvariants.ts for size.
import type { ScryfallCard } from '@/deck-builder/types';
import type { InvariantCheck, InvariantContext, InvariantLevel } from './deckInvariants';
import { basicShortfallReport, basicsOf } from './basicShortfall';
import { storedStrategyFor } from './deckFilters';
import { freeBasicCopies } from './freeBasicCopies';

/**
 * A refusal (deck.buildRefusal, basicShortfallReport) states why no basic
 * could fill the deck and the deck it gave up on. The checker re-reads each
 * basic of the identity from the deck: excluded (a ban), held to its free
 * copies with every one seated, or with no copy seated, which is a failed
 * lookup or, with an exclude list on, an exclusion. A basic with room left
 * means no refusal holds. It renders every refusal those readings allow, on
 * or under the land plan, and the refusal must be one of them: every clause
 * and count, not just the first basic named. Returns the form that holds,
 * 'short' (it states the card count, so the short deck is explained) or
 * 'floor' (a full deck under the land floor), or null with a HARD finding.
 */
export function checkBuildRefusal(
  refusal: string,
  cards: readonly ScryfallCard[],
  lands: readonly ScryfallCard[],
  expected: number,
  ctx: InvariantContext,
  add: (level: InvariantLevel, check: InvariantCheck, detail: string) => void
): 'short' | 'floor' | null {
  const cz = ctx.customization;
  const bans = new Set([
    ...(cz.bannedCards ?? []),
    ...(cz.tempBannedCards ?? []),
    ...(cz.banLists ?? []).filter((l) => l.enabled).flatMap((l) => l.cards),
  ]);
  // An exclude list's cards are not on the customization, so with one on an
  // unseated basic may be excluded too.
  const listsOn = (cz.appliedExcludeLists ?? []).some((l) => l.enabled);
  const freeCopies = freeBasicCopies(
    storedStrategyFor(cz.collectionStrategy),
    ctx.collectionAvailableCounts
  );
  const unseated = basicsOf(ctx.colorIdentity).filter(
    (b) => !bans.has(b) && !lands.some((l) => l.name === b)
  );
  // Each unseated basic: failed to load, excluded by a list, or free (no refusal).
  const readings = unseated.reduce<{ failed: string[]; banned: string[] }[]>(
    (acc, b) =>
      acc.flatMap((r) => [
        r,
        { ...r, failed: [...r.failed, b] },
        ...(listsOn ? [{ ...r, banned: [...r.banned, b] }] : []),
      ]),
    [{ failed: [], banned: [] }]
  );
  const fits = new Set<string>();
  for (const r of readings) {
    for (const plannedLands of [lands.length, lands.length + 1]) {
      const out = basicShortfallReport({
        identity: ctx.colorIdentity,
        lands,
        banned: new Set([...bans, ...r.banned]),
        freeCopies,
        failed: new Set(r.failed),
        plannedLands,
        cards: cards.length,
        size: expected,
        mtgFormat: cz.mtgFormat,
      });
      if (out?.refusal) fits.add(out.refusal);
    }
  }
  if (fits.has(refusal)) return cards.length < expected ? 'short' : 'floor';
  const full = cards.length >= expected;
  add(
    'HARD',
    'build-refusal',
    `the deck (${cards.length} of ${expected} cards, ${lands.length} lands) bears out ${
      fits.size === 0
        ? `no refusal: ${full ? 'it is full and over the land floor, or ' : ''}a basic had room`
        : `only: ${[...fits].join(' | ')}`
    }; it says: ${refusal}`
  );
  return null;
}
