/**
 * What a reader of each deck's cards would say about it, pinned: how it wins,
 * what engine it is, which rules it breaks, and the Coach's first move. `null` is "say nothing", which is the right reading wherever the
 * cards don't settle it. A headline that turns up where none belongs, or the
 * wrong one, fails here even when the screen agrees with itself.
 */
import { describe, expect, it } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import raw from '@/test-fixtures/verdict-decks.json';
import { analyzeCastability, colorWord } from '@/lib/deck-analysis/castability';
import { buildValidationChecklist } from '@/deck-builder/services/deckBuilder/validationChecklist';
import { buildNextBestMoves } from '@/deck-builder/services/deckBuilder/nextBestMove';
import {
  analyzeDeckSynergy,
  axisCounts,
  namedEngine,
} from '@/deck-builder/services/synergy/deckSynergy';
import { detectWinConditions } from '@/deck-builder/services/winConditions/detect';
import type { PayoffKind } from '@/deck-builder/services/winConditions/comboPayoffs';

const CARDS = raw.cards as unknown as Record<string, ScryfallCard>;
function read(id: string) {
  const deck = raw.decks.find((d) => d.id === id)!;
  const commanders = deck.commanders.map((n) => CARDS[n]);
  const [commander, partner = null] = commanders;
  const library = deck.cards.map((n) => CARDS[n]);
  const all = [...commanders, ...library];
  const win = detectWinConditions({
    cards: library,
    commander,
    partnerCommander: partner,
    combosInDeck: deck.combos,
    deckSynergy: analyzeDeckSynergy(library),
    format: 'commander',
    payoffs: new Set(deck.payoffs as PayoffKind[]),
    forPage: true,
  }).primary?.category;
  const engine = namedEngine(axisCounts(analyzeDeckSynergy(library).axes), win)?.axis;

  const unsourced = analyzeCastability(commanders, library).unsourced.map(colorWord);
  const identity = [...new Set(commanders.flatMap((c) => c.color_identity ?? []))];
  const broken = buildValidationChecklist({
    cards: all,
    commanderIdentity: identity,
    unsourcedColors: unsourced,
  })
    .checks.filter((c) => c.status === 'fail')
    .map((c) => c.id)
    .join(' ');
  const move = buildNextBestMoves({
    cardCount: all.length,
    deckTarget: 100,
    unsourcedColor: unsourced[0],
  })[0]?.id;
  return [win ?? null, engine ?? null, broken, move ?? null];
}

type Reading = [string | null, string | null, string, string | null];

//            how it wins, engine, rules broken, first move
const COMBO = 'infinite-combo';
const READINGS: Record<string, Reading> = {
  'edh-krenko': [COMBO, 'tribal', '', null],
  'edh-kinnan': [COMBO, null, '', null],
  'edh-atraxa': ['poison', 'poison', '', null],
  'edh-kozilek': [null, null, '', null],
  'edh-najeela': [COMBO, 'tribal', '', null],
  'edh-thrasios': [null, null, 'size', 'size-under'],
  'edh-wilson': ['voltron', null, '', null],
  'edh-henzie': [null, null, '', null],
  'edh-talrand': [null, 'spellslinger', '', null],
  'edh-meren': ['aristocrats', 'sacrifice', '', null],
  'edh-lathril': [null, 'tribal', '', null],
  'edh-zada': ['go-wide', 'tokens', '', null],
  'pre-PoliticalPuppets': [null, null, '', null],
  'arch-grothama-b2': [null, null, '', null],
  'avg-urdragon': [null, 'tribal', '', null],
  'new-anhelo': [null, null, '', null],
  'new-go-shintai': ['alt-win', null, '', null],
  'arch-winota-b5': [null, null, '', null],
  'avg-isshin': ['go-wide', 'tokens', '', null],
  'pre-slivers': ['combat', 'tribal', '', null],
  'pre-ellivere-voltron-own': ['voltron', 'auras', '', null],
  'arch-rainbowdash-b1': [null, null, '', null],
  'new-doctor': [null, null, '', null],
  'pre-clavileno-vampires': ['aristocrats', 'sacrifice', '', null],
  'pre-valgavoth-budget': [null, null, '', null],
  'arch-yuriko-b5': [null, 'tribal', '', null],
  'new-neyali': ['go-wide', 'tokens', '', null],
  'new-willowdusk': [null, 'lifegain', '', null],
  'new-sefris': [null, 'sacrifice', '', null],
  'avg-windgrace': [null, 'landfall', '', null],
  'new-riku': [null, null, '', null],
  'flaw-28lands': ['aristocrats', 'sacrifice', '', null],
  'flaw-nodraw': ['aristocrats', 'sacrifice', 'identity', null],
  'flaw-onecolour': ['aristocrats', 'sacrifice', '', null],
};

describe('the reading of each deck', () => {
  it('covers the panel', () => {
    expect(Object.keys(READINGS).sort()).toEqual(raw.decks.map((d) => d.id).sort());
  });

  it.each(Object.entries(READINGS))('%s', (id, reading) => {
    expect(read(id)).toEqual(reading);
  });
});
