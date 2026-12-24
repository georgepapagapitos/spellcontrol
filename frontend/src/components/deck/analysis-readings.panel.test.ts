/**
 * What a reader of each deck's cards would say about it, pinned: how it wins,
 * what engine it is, whether its build health is held back, and the Coach's
 * first move. `null` is "say nothing", which is the right reading wherever the
 * cards don't settle it. A headline that turns up where none belongs, or the
 * wrong one, fails here even when the screen agrees with itself.
 */
import { describe, expect, it, vi } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import raw from '@/test-fixtures/verdict-decks.json';
import { analyzeDeck } from '@/lib/deck-analysis/deck-analysis';
import { analyzeCastability, CASTABLE_FLOOR, colorWord } from '@/lib/deck-analysis/castability';
import {
  buildValidationChecklist,
  countCounterspells,
  countTaplands,
  healthVerdict,
  TAPPED_CEILING,
} from '@/deck-builder/services/deckBuilder/validationChecklist';
import { buildNextBestMoves } from '@/deck-builder/services/deckBuilder/nextBestMove';
import {
  analyzeDeckSynergy,
  axisCounts,
  namedEngine,
} from '@/deck-builder/services/synergy/deckSynergy';
import { detectWinConditions } from '@/deck-builder/services/winConditions/detect';
import type { PayoffKind } from '@/deck-builder/services/winConditions/comboPayoffs';

const ROLES = raw.roles as unknown as Record<string, [string | null, string[], 0 | 1]>;

vi.mock('@/deck-builder/services/tagger/client', async (importOriginal) => {
  const { default: fixture } = await import('@/test-fixtures/verdict-decks.json');
  const roles = fixture.roles as unknown as Record<string, [string | null, string[], 0 | 1]>;
  return {
    ...(await importOriginal<typeof import('@/deck-builder/services/tagger/client')>()),
    getCardRole: (name: string) => roles[name]?.[0] ?? null,
    getAllCardRoles: (name: string) => roles[name]?.[1] ?? [],
    getCardDrawSubtype: (name: string) => (roles[name]?.[2] ? 'tutor' : 'card-draw'),
  };
});

const CARDS = raw.cards as unknown as Record<string, ScryfallCard>;
const isLand = (c: ScryfallCard) => (c.type_line ?? '').split('//')[0].includes('Land');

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

  const roleCounts: Record<string, number> = { ramp: 0, removal: 0, boardwipe: 0, cardDraw: 0 };
  let tutors = 0;
  for (const c of library) {
    const [role, , tutor] = ROLES[c.name] ?? [];
    if (!role || isLand(c)) continue;
    roleCounts[role] += 1;
    if (role === 'cardDraw' && tutor) tutors += 1;
  }
  const lands = analyzeDeck(
    {
      format: 'commander',
      commander,
      partnerCommander: partner,
      mainboard: library.map((card, i) => ({ slotId: String(i), card })),
      bracket: deck.bracket,
    },
    true
  ).roles.find((r) => r.key === 'lands')!;
  const castability = analyzeCastability(commanders, library);
  const taplands = countTaplands(all);
  const checks = buildValidationChecklist({
    cards: all,
    roleCounts,
    roleTargets: (deck as { targets?: Record<string, number> }).targets,
    drawTutors: tutors,
    counterspells: countCounterspells(all),
    lands: { count: lands.effective!, range: lands.range },
    castableAverage: castability.average,
    starvedColors: castability.starved.map(colorWord),
    taplands,
  });
  const starved = castability.starved[0];
  const move = buildNextBestMoves({
    roleCounts,
    drawTutors: tutors,
    counterspells: countCounterspells(all),
    roleTargets: (deck as { targets?: Record<string, number> }).targets ?? {},
    cardCount: all.length,
    deckTarget: 100,
    landAdvice:
      lands.status !== 'ok'
        ? { count: lands.effective!, suggested: lands.suggested!, basis: lands.basis }
        : undefined,
    offColor:
      starved || (castability.average ?? 1) < CASTABLE_FLOOR
        ? {
            average: castability.average!,
            color: starved && colorWord(starved),
            starved: !!starved,
          }
        : undefined,
    taplands: taplands.tapped > taplands.lands * TAPPED_CEILING ? taplands : undefined,
  })[0]?.id;
  // The score needs EDHREC; a full one shows the most the checks let through.
  const { band } = healthVerdict(100, checks);
  return [win ?? null, engine ?? null, band, move ?? null];
}

type Reading = [string | null, string | null, string | null, string | null];

//            how it wins, engine, build health at a full score, first move
const COMBO = 'infinite-combo';
const DIALED = 'Dialed in';
const WORK = 'Needs work';
const READINGS: Record<string, Reading> = {
  'edh-krenko': [COMBO, 'tribal', null, null],
  'edh-kinnan': [COMBO, null, DIALED, null],
  'edh-atraxa': ['poison', 'poison', DIALED, null],
  'edh-kozilek': [null, null, DIALED, null],
  'edh-najeela': [COMBO, 'tribal', null, null],
  'edh-thrasios': [null, null, WORK, 'size-under'],
  'edh-wilson': ['voltron', null, null, null],
  'edh-henzie': [null, null, DIALED, null],
  'edh-talrand': [null, 'spellslinger', DIALED, null],
  'edh-meren': ['aristocrats', 'sacrifice', DIALED, null],
  'edh-lathril': [null, 'tribal', null, null],
  'edh-zada': ['go-wide', 'tokens', null, null],
  'pre-PoliticalPuppets': [null, null, WORK, 'roles-ramp'],
  'arch-grothama-b2': [null, null, DIALED, null],
  'avg-urdragon': [null, 'tribal', null, null],
  'new-anhelo': [null, null, DIALED, null],
  'new-go-shintai': ['alt-win', null, null, 'mana-tapped'],
  'arch-winota-b5': [null, null, null, null],
  'avg-isshin': ['go-wide', 'tokens', DIALED, null],
  'pre-slivers': ['combat', 'tribal', null, 'mana-tapped'],
  'pre-ellivere-voltron-own': ['voltron', 'auras', null, null],
  'arch-rainbowdash-b1': [null, null, null, 'mana-tapped'],
  'new-doctor': [null, null, null, null],
  'pre-clavileno-vampires': ['aristocrats', 'sacrifice', null, null],
  'pre-valgavoth-budget': [null, null, DIALED, null],
  'arch-yuriko-b5': [null, 'tribal', null, 'land-count'],
  'new-neyali': ['go-wide', 'tokens', DIALED, null],
  'new-willowdusk': [null, 'lifegain', DIALED, null],
  'new-sefris': [null, 'sacrifice', DIALED, null],
  'avg-windgrace': [null, 'landfall', DIALED, null],
  'new-riku': [null, null, DIALED, null],
  'flaw-28lands': ['aristocrats', 'sacrifice', WORK, 'land-count'],
  'flaw-nodraw': ['aristocrats', 'sacrifice', WORK, 'roles-cardDraw'],
  'flaw-onecolour': ['aristocrats', 'sacrifice', WORK, 'mana-colors'],
};

describe('the reading of each deck', () => {
  it('covers the panel', () => {
    expect(Object.keys(READINGS).sort()).toEqual(raw.decks.map((d) => d.id).sort());
  });

  it.each(Object.entries(READINGS))('%s', (id, reading) => {
    expect(read(id)).toEqual(reading);
  });
});
