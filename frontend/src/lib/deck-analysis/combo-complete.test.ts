import { describe, expect, it } from 'vitest';
import { resolveComboTemplates } from '@spellcontrol/deck-metrics';
import type { ScryfallCard } from '@/deck-builder/types';
import type { ComboMatch } from '@/types/combos';
import { comboMatchesToDetected } from '@/deck-builder/services/deckBuilder/commanderDeckAnalysis';
import { detectWinConditions } from '@/deck-builder/services/winConditions/detect';
import { analyzeDeckSynergy } from '@/deck-builder/services/synergy/deckSynergy';
import { comboStillNeedsCard, resolveCombosSliced } from './combo-complete';

const card = (name: string, type_line: string) =>
  ({ name, type_line, oracle_text: '', cmc: 2, color_identity: [] }) as unknown as ScryfallCard;

const match = (id: string, cards: string[], query?: string): ComboMatch =>
  ({
    combo: {
      id,
      cards: cards.map((c) => ({ cardName: c, oracleId: c, quantity: 1 })),
      produces: ['Infinite damage'],
      popularity: 1,
      cardCount: cards.length,
      bracket: null,
      bracketTag: null,
      templates: query ? ['A creature you can sacrifice'] : null,
      templateQueries: query ? [query] : null,
    },
    presentOracleIds: cards,
    missingOracleIds: [],
  }) as unknown as ComboMatch;

const whole = match('1-2', ['Kiki-Jiki', 'Conscripts']);
const waiting = match('3-4--7', ['Altar', 'Mikaeus'], 't:creature');

describe('a combo that needs an unnamed card', () => {
  const noCreature = [card('Altar', 'Artifact'), card('Mikaeus', 'Legendary Enchantment')];
  const resp = { inDeck: [whole, waiting] } as never;

  it('is not complete until the deck holds a card that fits', async () => {
    expect(comboStillNeedsCard(whole, noCreature)).toBe(false);
    expect(comboStillNeedsCard(waiting, noCreature)).toBe(true);
    const fed = [...noCreature, card('Bear', 'Creature — Bear')];
    const answers = await resolveCombosSliced([whole, waiting], fed);
    expect([...answers!.values()]).toEqual([false, false]);
  });

  it('is left out of the win condition, which counts only complete ones', () => {
    const detected = comboMatchesToDetected(resp, noCreature);
    expect(detected.map((c) => c.templatesSatisfied)).toEqual([true, false]);
    const wins = detectWinConditions({
      cards: noCreature,
      commander: null,
      combosInDeck: detected,
      deckSynergy: analyzeDeckSynergy(noCreature),
      format: 'commander',
    });
    expect(wins.primary?.summary).toMatch(/^1 (complete )?combo here\b/);
  });
});

describe('the per-query card cache', () => {
  const deck = [
    card('Altar', 'Artifact'),
    card('Bear', 'Creature — Bear'),
    card('Wolf', 'Creature — Wolf'),
    card('Bear', 'Creature — Bear'),
    card('Rock', 'Artifact'),
    card('Bolt', 'Instant'),
  ];
  const queries = [
    't:creature',
    't:artifact',
    't:instant',
    't:planeswalker',
    't:bear',
    'produces:U',
  ];
  const combos = queries.flatMap((a, i) =>
    queries.map((b, j) => {
      const m = match(`${i}-${j}--2`, ['Altar'], a);
      m.combo.templates = [a, b];
      m.combo.templateQueries = [a, b];
      return m;
    })
  );

  it('answers as reading the whole deck for every combo does', () => {
    for (const m of combos) {
      const whole = resolveComboTemplates(m.combo.templateQueries, ['Altar'], deck, {
        isKnownTag: () => false,
        hasTag: () => false,
      });
      expect([m.combo.id, comboStillNeedsCard(m, deck)]).toEqual([m.combo.id, !whole.satisfied]);
    }
  });
});
