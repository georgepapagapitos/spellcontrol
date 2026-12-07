/**
 * E1016: ramp whose mana carries a spend restriction counts toward the ramp
 * role, and toward the goldfish, only as far as this deck can spend it. Real
 * Oracle text from the mana-sim spend fixture.
 */
import { describe, expect, it } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import fixture from '@/lib/mana-sim/__fixtures__/spend.fixture.json';
import { createObjectiveContext } from './context';
import { rolesTerm } from './terms/roles';
import { simulateDeckMana } from './terms/mana';
import type { ObjectiveDeck } from './types';

const byName = new Map(
  (fixture.cards as unknown as ScryfallCard[]).map((c) => [c.name, c] as const)
);
const card = (name: string): ScryfallCard => {
  const c = byName.get(name);
  if (!c) throw new Error(`no fixture card named ${name}`);
  return c;
};
const copies = (name: string, n: number): ScryfallCard[] =>
  Array.from({ length: n }, () => card(name));

const RAMP = new Set(['Myr Reservoir', 'Sol Ring', 'Humble Naturalist']);
const ctx = createObjectiveContext({
  colorIdentity: ['R', 'G'],
  customization: { deckFormat: 99, currency: 'USD' },
  edhrec: new Map(),
  roleTargets: { ramp: 2 },
  roleOf: (c) => (RAMP.has(c.name) ? 'ramp' : null),
  manaSim: { games: 300, seed: 11 },
});

const goblins = (extra: string[]): ObjectiveDeck => ({
  commanders: [card('Krenko, Mob Boss')],
  cards: [
    ...copies('Mountain', 18),
    ...copies('Forest', 18),
    ...extra.map(card),
    ...copies('Goblin Matron', 30),
    ...copies('Lightning Bolt', 29),
  ],
});

describe('restricted ramp in the objective', () => {
  it('Myr Reservoir in a goblin deck is no ramp; Sol Ring is', () => {
    expect(rolesTerm(goblins(['Myr Reservoir', 'Sol Ring']), ctx).summary).toMatch(/ramp 1\/2/);
  });

  it('a creature-only dork among creatures counts by the share it can pay for', () => {
    const summary = rolesTerm(goblins(['Humble Naturalist', 'Sol Ring']), ctx).summary;
    const ramp = Number(/ramp ([\d.]+)\/2/.exec(summary)?.[1]);
    expect(ramp).toBeGreaterThan(1);
    expect(ramp).toBeLessThan(2);
  });

  it('the goldfish reads Myr Reservoir in a goblin deck as a card that makes no mana', () => {
    // Nothing else in the deck makes mana and every land enters untapped, so
    // the mana each turn is exactly the lands in play. Read as unrestricted,
    // the Reservoir's two {C} would add to it.
    const sim = simulateDeckMana(goblins(['Myr Reservoir', 'Myr Reservoir']), ctx);
    expect(sim.mana.average).toEqual(sim.landDrops.avgLandsInPlay);
    const rock = simulateDeckMana(goblins(['Sol Ring', 'Sol Ring']), ctx);
    expect(rock.mana.average[4]).toBeGreaterThan(rock.landDrops.avgLandsInPlay[4]);
  });
});
