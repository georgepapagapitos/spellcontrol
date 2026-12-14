// @vitest-environment node
//
// E1150 over real cards. Every card below is the Scryfall object for one
// printing (__fixtures__/pdh-rarity.fixture.json, fetched from api.scryfall.com,
// fields trimmed, values untouched). A creature may lead a Pauper Commander deck
// when it was printed at uncommon in paper or on MTGO, whichever printing the
// deck stores; the live stress matrix refused Rishkar, Peema Renegade because
// its default printing (Foundations Jumpstart) is rare.
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ScryfallCard } from '@/deck-builder/types';
import type { EnrichedCard } from '@/types/index';
import type { Deck } from '@/store/decks';
import { DECK_FORMAT_CONFIGS } from '@/deck-builder/lib/constants/archetypes';
import {
  assertCommandersEligible,
  commanderIneligibility,
} from '@/deck-builder/services/deckBuilder/commanderEligibility';
import { commanderCandidatesFor } from '@/lib/import-export/deck-import-format';
import { isPdhCommanderEligible } from './commanders';
import { isPdhCommanderCandidate } from './commander-readiness';
import { validateDeck } from './deck-validation';
import { convertDeckFormat } from './convert-deck-format';
import { hasPdhUncommonPrinting, loadPdhRarity } from './pdh-rarity';

// The app waits for the snapshot on every route that judges a PDH commander.
beforeAll(() => loadPdhRarity());

const here = dirname(fileURLToPath(import.meta.url));
const { cards } = JSON.parse(
  readFileSync(resolve(here, '__fixtures__', 'pdh-rarity.fixture.json'), 'utf8')
) as { cards: ScryfallCard[] };

function printing(name: string, set: string): ScryfallCard {
  const c = cards.find((x) => x.name === name && x.set === set);
  if (!c) throw new Error(`no fixture printing ${name} (${set})`);
  return structuredClone(c);
}

// [card, stored printing's rarity, eligible, why]
const CASES: Array<[ScryfallCard, string, boolean, string]> = [
  [
    printing('Rishkar, Peema Renegade', 'j25'),
    'rare',
    true,
    'rare default printing; uncommon in Commander Masters',
  ],
  [
    printing('Tatyova, Benthic Druid', 'sds'),
    'mythic',
    true,
    'mythic Secret Lair printing; uncommon in Dominaria',
  ],
  [
    printing('Goreclaw, Terror of Qal Sisma', 'm19'),
    'rare',
    true,
    'rare in Core Set 2019; uncommon in Commander Masters',
  ],
  [printing('Fynn, the Fangbearer', 'fdn'), 'uncommon', true, 'uncommon printing'],
  [printing('Meren of Clan Nel Toth', 'tdc'), 'mythic', false, 'never printed below rare'],
  [
    printing('Boon Satyr', 'pio'),
    'uncommon',
    false,
    'uncommon only on Arena (Pioneer Masters); rare in paper and on MTGO',
  ],
  [printing('Boon Satyr', 'c18'), 'rare', false, 'its paper printing, rare'],
];

// A card whose printing reads uncommon is told why that printing doesn't count.
const REFUSAL: Record<string, string> = {
  'Meren of Clan Nel Toth':
    "Meren of Clan Nel Toth isn't an uncommon creature, so it can't lead a Pauper Commander deck.",
  'Boon Satyr':
    'Boon Satyr was printed at uncommon only on Arena, and Pauper Commander counts only paper and MTGO printings.',
};
const FLAG: Record<string, string> = {
  'Meren of Clan Nel Toth':
    'Not a legal Pauper Commander. It must be a creature printed at uncommon',
  'Boon Satyr':
    'Not a legal Pauper Commander. It was printed at uncommon only on Arena, and only paper and MTGO printings count',
};

describe.each(CASES.map((c) => [`${c[0].name} (${c[0].set})`, ...c] as const))(
  '%s',
  (_label, card, rarity, eligible, why) => {
    it(`stores a ${rarity} printing (${why})`, () => {
      expect(card.rarity).toBe(rarity);
      // Scryfall's paupercommander key is the mainboard rule, so it can't decide this.
      expect(card.legalities?.paupercommander).toBe('not_legal');
    });

    it(`${eligible ? 'may' : 'may not'} lead a PDH deck: the shared rule`, () => {
      expect(hasPdhUncommonPrinting(card)).toBe(eligible);
      expect(isPdhCommanderEligible(card)).toBe(eligible);
    });

    it('the generator gate and the generate page agree', () => {
      const problem = commanderIneligibility(card, null, 'paupercommander');
      expect(problem?.reason ?? null).toBe(eligible ? null : 'pdh-not-uncommon-creature');
      const run = () =>
        assertCommandersEligible({
          commander: card,
          customization: { mtgFormat: 'paupercommander' },
        });
      if (eligible) expect(run).not.toThrow();
      else expect(run).toThrow(REFUSAL[card.name]);
    });

    it('deck validation flags the commander only when ineligible', () => {
      const issues = validateDeck([], [], DECK_FORMAT_CONFIGS.paupercommander, {
        commander: card,
      }).filter((i) => i.cardName === card.name && i.issue === 'not-legal');
      expect(issues.map((i) => i.detail)).toEqual(eligible ? [] : [FLAG[card.name]]);
    });

    it('import offers it as a commander candidate only when eligible', () => {
      expect(commanderCandidatesFor([card], 'paupercommander').length).toBe(eligible ? 1 : 0);
    });

    it('converting a deck to PDH keeps it in the command zone only when eligible', () => {
      const deck = {
        id: 'd1',
        name: 'x',
        format: 'commander',
        commander: card,
        partnerCommander: null,
        commanderAllocatedCopyId: null,
        partnerCommanderAllocatedCopyId: null,
        cards: [],
        sideboard: [],
        considering: [],
      } as unknown as Deck;
      expect(convertDeckFormat(deck, 'paupercommander').commander?.name ?? null).toBe(
        eligible ? card.name : null
      );
    });

    it('an owned copy of this printing counts in the PDH collection list only when eligible', () => {
      const owned = {
        name: card.name,
        rarity: card.rarity,
        typeLine: card.type_line,
      } as unknown as EnrichedCard;
      expect(isPdhCommanderCandidate(owned)).toBe(eligible);
    });
  }
);
