// E1128: the salt view is a copy. Real rows from combo-seeding.fixture.json
// (Talrand's page); the salt scores are the shape of EDHREC's top/salt.json.
import { describe, it, expect } from 'vitest';
import type { EDHRECCard, EDHRECCommanderData } from '@/deck-builder/types';
import fixture from '../__fixtures__/combo-seeding.fixture.json';
import { saltedPool } from './saltPool';

const TALRAND = (
  fixture.commanders as Record<
    string,
    { page: Record<string, { inclusion: number; list: string }> }
  >
)['Talrand, Sky Summoner'].page;

function talrandPage(): EDHRECCommanderData {
  const rows: EDHRECCard[] = Object.entries(TALRAND).map(([name, { inclusion, list }]) => ({
    name,
    sanitized: name.toLowerCase(),
    primary_type: list,
    inclusion,
    num_decks: 0,
  }));
  const nonLand = rows.filter((r) => r.primary_type !== 'lands');
  return {
    themes: [],
    stats: {} as EDHRECCommanderData['stats'],
    cardlists: {
      // One object in its type list and in allNonLand, as the EDHREC client builds them.
      creatures: nonLand.filter((r) => r.name === 'Hullbreaker Horror'),
      instants: [],
      sorceries: [],
      artifacts: [],
      enchantments: [],
      planeswalkers: [],
      lands: rows.filter((r) => r.primary_type === 'lands'),
      allNonLand: nonLand,
    },
    similarCommanders: [],
  };
}

const salt = new Map([['Hullbreaker Horror', 2.0]]);
const saltFor = (n: string) => salt.get(n);
const hull = TALRAND['Hullbreaker Horror'].inclusion;

describe('saltedPool', () => {
  it('"Extra" bumps a salty card once, without touching the page it was given', () => {
    const page = talrandPage();
    const { page: view } = saltedPool(page, 3, saltFor, undefined);
    const inView = view.cardlists.allNonLand.find((c) => c.name === 'Hullbreaker Horror')!;
    expect(inView.inclusion).toBe(hull + 40);
    // The type list and allNonLand still share one object, bumped once.
    expect(view.cardlists.creatures[0]).toBe(inView);
    // The page as fetched is untouched, so a second build reads the same rate.
    expect(page.cardlists.creatures[0].inclusion).toBe(hull);
    const again = saltedPool(page, 3, saltFor, undefined).page;
    expect(again.cardlists.creatures[0].inclusion).toBe(hull + 40);
  });

  it('"Unsalted"/"Low" drop blocked cards from a copy and count the slots', () => {
    const page = talrandPage();
    const before = page.cardlists.allNonLand.length;
    const { page: view, trimmed } = saltedPool(page, 0, saltFor, (n) => n === 'Hullbreaker Horror');
    expect(view.cardlists.allNonLand.some((c) => c.name === 'Hullbreaker Horror')).toBe(false);
    expect(view.cardlists.creatures).toEqual([]);
    expect(trimmed).toBe(2);
    expect(page.cardlists.allNonLand).toHaveLength(before);
    expect(page.cardlists.creatures).toHaveLength(1);
  });

  it('"Neutral" is the page itself', () => {
    const page = talrandPage();
    expect(saltedPool(page, 2, saltFor, undefined).page).toBe(page);
  });
});
