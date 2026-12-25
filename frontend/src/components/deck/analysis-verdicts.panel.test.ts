/**
 * The analysis audit's decks: the engine named must be backed by the deck's own
 * cards, and the checks and the Coach's first move may only say what is always
 * true. A role count, a land count or a curve against a target grades nothing.
 */
import { describe, expect, it } from 'vitest';
import { AUDIT_DECKS, type AuditDeck } from '@/lib/deck-analysis/audit-decks.fixture';
import { analyzeCastability, colorWord } from '@/lib/deck-analysis/castability';
import {
  buildValidationChecklist,
  summarizeValidation,
} from '@/deck-builder/services/deckBuilder/validationChecklist';
import { buildNextBestMoves } from '@/deck-builder/services/deckBuilder/nextBestMove';
import {
  analyzeDeckSynergy,
  axisCounts,
  namedEngine,
} from '@/deck-builder/services/synergy/deckSynergy';

function judge(deck: AuditDeck) {
  const all = [...deck.commanders, ...deck.library];
  const unsourced =
    analyzeCastability(deck.commanders, deck.library).unsourced?.map(colorWord) ?? [];
  const checks = buildValidationChecklist({
    cards: all,
    commanderIdentity: [...new Set(deck.commanders.flatMap((c) => c.color_identity ?? []))],
    unsourcedColors: unsourced,
  });
  const moves = buildNextBestMoves({
    cardCount: all.length,
    deckTarget: 100,
    unsourcedColor: unsourced[0],
  });
  return { checks, moves };
}

const commanderDecks = AUDIT_DECKS.filter((d) => d.format === 'commander' && d.library.length > 50);
const judged = new Map(commanderDecks.map((d) => [d.id, judge(d)]));

describe.each(commanderDecks)('audit deck $id', (deck) => {
  const { checks, moves } = judged.get(deck.id)!;

  it('names no engine on thin or disagreeing evidence', () => {
    const axes = axisCounts(analyzeDeckSynergy(deck.library).axes);
    for (const win of [undefined, 'go-wide', 'aristocrats', 'poison', 'voltron'] as const) {
      const engine = namedEngine(axes, win);
      if (!engine) continue;
      expect(engine.producers + engine.payoffs).toBeGreaterThanOrEqual(14);
      expect(Math.min(engine.producers, engine.payoffs)).toBeGreaterThan(0);
    }
  });

  it('checks only the rules, and leads with no target', () => {
    for (const c of checks.checks) {
      expect(['size', 'identity', 'singleton', 'colors']).toContain(c.id);
      expect(['pass', 'fail']).toContain(c.status);
    }
    for (const move of moves) {
      expect(['size-over', 'size-under', 'mana-colors']).toContain(move.id);
    }
  });
});

describe('planted flaws and healthy decks', () => {
  it('passes a color that is thin but produced', () => {
    // Every basic is a Swamp: green still comes from the deck's own creatures.
    const { checks, moves } = judged.get('flaw-onecolour')!;
    expect(checks.checks.find((c) => c.id === 'colors')?.status).toBe('pass');
    expect(moves.map((m) => m.id)).not.toContain('mana-colors');
  });

  it.each(['flaw-28lands', 'flaw-noremoval', 'flaw-nodraw', 'flaw-tapped'])(
    '%s is not graded for it',
    (id) => {
      const { checks } = judged.get(id)!;
      expect(checks.checks.map((c) => c.id)).not.toContain('lands');
      expect(summarizeValidation(checks).label).not.toMatch(/tune/);
    }
  );
});
