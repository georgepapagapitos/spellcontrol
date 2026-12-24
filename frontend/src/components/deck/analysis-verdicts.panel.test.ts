/**
 * The analysis audit's decks, judged: the engine named, the land advice, the
 * deck checks and the Coach's moves must follow from each deck's own numbers
 * and agree with each other. The planted flaws must be caught, and the healthy
 * precons and average decks must mostly stay quiet.
 */
import { describe, expect, it, vi } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import {
  AUDIT_DECKS,
  AUDIT_ROLES,
  REAL_DECKS,
  type AuditDeck,
} from '@/lib/deck-analysis/audit-decks.fixture';
import { analyzeDeck } from '@/lib/deck-analysis/deck-analysis';
import { analyzeCastability } from '@/lib/deck-analysis/castability';
import {
  buildValidationChecklist,
  countCounterspells,
  countTaplands,
  healthHeldBack,
  healthVerdict,
  summarizeValidation,
} from '@/deck-builder/services/deckBuilder/validationChecklist';
import { buildNextBestMoves } from '@/deck-builder/services/deckBuilder/nextBestMove';
import {
  analyzeDeckSynergy,
  axisCounts,
  namedEngine,
} from '@/deck-builder/services/synergy/deckSynergy';

vi.mock('@/deck-builder/services/tagger/client', async (importOriginal) => {
  const { AUDIT_ROLES: roles } = await import('@/lib/deck-analysis/audit-decks.fixture');
  return {
    ...(await importOriginal<typeof import('@/deck-builder/services/tagger/client')>()),
    getCardRole: (name: string) => roles[name]?.[0] ?? null,
    getAllCardRoles: (name: string) => roles[name]?.[1] ?? [],
    getCardDrawSubtype: (name: string) => (roles[name]?.[2] ? 'tutor' : 'card-draw'),
  };
});

const front = (c: ScryfallCard) => (c.type_line ?? '').split('//')[0];
const isLand = (c: ScryfallCard) => front(c).includes('Land');

function judge(deck: AuditDeck) {
  const commander = deck.commanders[0];
  const partner = deck.commanders[1] ?? null;
  const roleCounts: Record<string, number> = { ramp: 0, removal: 0, boardwipe: 0, cardDraw: 0 };
  let tutors = 0;
  for (const c of deck.library) {
    const [role, , tutor] = AUDIT_ROLES[c.name] ?? [];
    if (!role || isLand(c)) continue;
    roleCounts[role] += 1;
    if (role === 'cardDraw' && tutor) tutors += 1;
  }
  const lands = analyzeDeck(
    {
      format: 'commander',
      commander,
      partnerCommander: partner,
      mainboard: deck.library.map((card, i) => ({ slotId: String(i), card })),
      bracket: deck.bracket,
    },
    true
  ).roles.find((r) => r.key === 'lands')!;
  const all = [...deck.commanders, ...deck.library];
  const checks = buildValidationChecklist({
    cards: all,
    roleCounts,
    roleTargets: deck.targets,
    drawTutors: tutors,
    counterspells: countCounterspells(all),
    lands: lands.suggested != null ? { count: lands.effective!, range: lands.range } : undefined,
    castableAverage: analyzeCastability(deck.commanders, deck.library).average,
    taplands: countTaplands(all),
  });
  const moves = buildNextBestMoves({
    roleCounts,
    drawTutors: tutors,
    counterspells: countCounterspells(all),
    roleTargets: deck.targets ?? {},
    cardCount: all.length,
    deckTarget: 100,
    landAdvice:
      lands.suggested != null && lands.status !== 'ok'
        ? { count: lands.effective!, suggested: lands.suggested, basis: lands.basis }
        : undefined,
  });
  return { lands, checks, moves, roleCounts, tutors };
}

const commanderDecks = AUDIT_DECKS.filter((d) => d.format === 'commander' && d.library.length > 50);
const judged = new Map(commanderDecks.map((d) => [d.id, judge(d)]));

describe.each(commanderDecks)('audit deck $id', (deck) => {
  const { lands, checks, moves, roleCounts } = judged.get(deck.id)!;

  it('names no engine on thin or disagreeing evidence', () => {
    const axes = axisCounts(analyzeDeckSynergy([...deck.commanders, ...deck.library]).axes);
    for (const win of [undefined, 'go-wide', 'aristocrats', 'poison', 'voltron'] as const) {
      const engine = namedEngine(axes, win);
      if (!engine) continue;
      expect(engine.producers + engine.payoffs).toBeGreaterThanOrEqual(10);
      expect(Math.min(engine.producers, engine.payoffs)).toBeGreaterThan(0);
    }
  });

  it('gives land advice only outside the range, and never past it', () => {
    const move = moves.find((m) => m.id === 'land-count');
    if (lands.status === 'ok') expect(move).toBeUndefined();
    const check = checks.checks.find((c) => c.id === 'lands');
    if (lands.suggested == null) return;
    expect(check?.status).toBe(lands.status === 'ok' ? 'pass' : 'warn');
    if (move && deck.bracket) {
      const target = Number(/~(\d+)/.exec(move.detail)![1]);
      expect(target).toBeGreaterThanOrEqual(lands.range[0]);
      expect(target).toBeLessThanOrEqual(lands.range[1]);
    }
  });

  it('states one draw count, with tutors beside it', () => {
    const draw = checks.checks.find((x) => x.id === 'cardDraw');
    if (!draw) return;
    // The count the Roles panel shows, and the same pass or miss.
    expect(Number(draw.detail.split(' / ')[0])).toBe(roleCounts.cardDraw);
    expect(draw.status).toBe(roleCounts.cardDraw >= deck.targets!.cardDraw ? 'pass' : 'warn');
  });

  it('never words a verdict its own checks deny', () => {
    for (const overall of [40, 75, 95]) {
      const { band, headline } = healthVerdict(overall, checks);
      if (healthHeldBack(checks)) {
        expect([band, headline]).toEqual(['Needs work', null]);
      } else if (checks.hardFails + checks.softWarns > 0) {
        expect(headline).not.toBe("Your deck's dialed in.");
      }
    }
  });
});

describe('an unfinished check', () => {
  const pending = buildValidationChecklist({ cards: [], castablePending: true });

  it('holds its row, and is neither a pass nor clear', () => {
    expect(pending.checks.find((c) => c.id === 'castable')?.status).toBe('pending');
    expect(pending.total).toBe(pending.checks.length - 1);
    expect(summarizeValidation({ ...pending, hardFails: 0, softWarns: 0 }).label).toBe('Checking…');
    expect(healthVerdict(95, { ...pending, hardFails: 0, softWarns: 0 })).toEqual({
      band: null,
      headline: null,
    });
  });
});

describe('planted flaws and healthy decks', () => {
  it.each([
    ['flaw-28lands', 'lands'],
    ['flaw-nodraw', 'cardDraw'],
    ['flaw-onecolour', 'castable'],
  ])('%s is not dialed in, because of %s', (id, check) => {
    const { checks } = judged.get(id)!;
    expect(checks.checks.find((c) => c.id === check)).toMatchObject({
      status: 'warn',
      blocksDialedIn: true,
    });
    expect(healthHeldBack(checks)).toBe(true);
  });

  // Healthy precons sit as near their targets as these two do, so neither is
  // "Needs work": the row warns, and "Dialed in" is not said over it.
  it.each([
    ['flaw-noremoval', 'removal'],
    ['flaw-tapped', 'tapped'],
  ])('%s warns on %s', (id, check) => {
    const { checks } = judged.get(id)!;
    expect(checks.checks.find((c) => c.id === check)).toMatchObject({ status: 'warn' });
    expect(healthVerdict(97, checks).band).not.toBe('Dialed in');
  });

  it('tells the Coach about missing draw and missing lands', () => {
    const ids = (id: string) => judged.get(id)!.moves.map((m) => m.id);
    expect(ids('flaw-nodraw')).toContain('roles-cardDraw');
    expect(ids('flaw-28lands')).toContain('land-count');
  });

  it('holds back only the healthy decks that are really short somewhere', () => {
    const held = REAL_DECKS.filter((d) => healthHeldBack(judged.get(d.id)!.checks)).map((d) => {
      const why = judged
        .get(d.id)!
        .checks.checks.filter((c) => c.blocksDialedIn || c.status === 'fail');
      return `${d.id}: ${why.map((c) => `${c.id} ${c.detail}`).join('; ')}`;
    });
    // Read one by one: a 97-card list, 5 ramp of 14. Najeela's two removal
    // spells sit beside four counterspells.
    expect(held).toEqual([
      'edh-thrasios: size 97 / 100 cards',
      'pre-PoliticalPuppets: ramp 5 / 14',
    ]);
  });
});
