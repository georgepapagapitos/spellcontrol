/** Seeded random collections and decks for the lookup equivalence tests. */
import type { Deck } from '@/store/decks';
import type { EnrichedCard, Finish } from '@/types/index';

/** A duplicate in another case, a DFC, and a very long name. */
const NAMES = [
  'Sol Ring',
  'sol ring',
  'Delver of Secrets // Insectile Aberration',
  'Island',
  'Asmoranomardicadaistinaculdacar',
  'Counterspell',
];
const FINISHES: readonly Finish[] = ['nonfoil', 'foil', 'etched'];

export function randomScenario(seed: number) {
  let s = seed;
  const r = (n: number) => {
    s = (s * 48271) % 2147483647;
    return s % n;
  };
  const size = seed === 1 ? 0 : 4 + r(40);
  // Few prices and printings, so copies tie often.
  const collection = Array.from({ length: size }, (_, i) => {
    const name = NAMES[r(NAMES.length)];
    const finish = FINISHES[r(3)];
    return {
      copyId: `c${i}`,
      name,
      oracleId: r(5) === 0 ? undefined : `o-${name.toLowerCase()}`,
      scryfallId: `${name}-${r(3)}`,
      finish,
      foil: finish !== 'nonfoil',
      proxy: r(8) === 0,
      purchasePrice: r(3),
    } as EnrichedCard;
  });
  const slot = (i: number) => {
    const name = NAMES[r(NAMES.length)];
    return {
      slotId: `s${i}`,
      card: { id: `${name}-${r(3)}`, name },
      // Bound, unbound, or bound to a copy that has left the collection.
      allocatedCopyId: r(2) === 0 ? (size && r(6) ? `c${r(size)}` : 'gone') : null,
    };
  };
  const decks = ['deck-1', 'deck-2', 'deck-3'].map(
    (id) =>
      ({
        id,
        name: r(2) ? 'Krenko' : id,
        color: '#fff',
        format: 'commander',
        commander: null,
        partnerCommander: null,
        commanderAllocatedCopyId: null,
        partnerCommanderAllocatedCopyId: null,
        cards: Array.from({ length: r(8) }, (_, i) => slot(i)),
        sideboard: Array.from({ length: r(3) }, (_, i) => slot(20 + i)),
        considering: [],
      }) as unknown as Deck
  );
  const wants = Array.from({ length: 1 + r(20) }, () => {
    const name = NAMES[r(NAMES.length)];
    return {
      name,
      id: `${name}-${r(4)}`,
      finish: r(3) === 0 ? FINISHES[r(3)] : undefined,
    };
  });
  return { collection, decks, wants };
}
