// Two real fetch lands for the color-source tests (E1142): Evolving Wilds as
// land-budget.fixture.json recorded it from a live panel (2026-10-05), and
// Polluted Delta from the Coach fixture (Scryfall oracle_cards bulk, 2026-09-29).
// Real oracle text matters here: the source count reads what a fetch can find.
import type { ScryfallCard } from '@/deck-builder/types';
import landBudget from './land-budget.fixture.json';
import { COACH_CARDS } from './coach-cards.fixtures';

function recorded(name: string): ScryfallCard {
  const find = (o: unknown): Record<string, unknown> | null => {
    if (Array.isArray(o)) {
      for (const v of o) {
        const hit = find(v);
        if (hit) return hit;
      }
    } else if (o && typeof o === 'object') {
      const rec = o as Record<string, unknown>;
      if (rec.name === name) return rec;
      for (const v of Object.values(rec)) {
        const hit = find(v);
        if (hit) return hit;
      }
    }
    return null;
  };
  const row = find(landBudget);
  if (!row) throw new Error(`${name} is not in land-budget.fixture.json`);
  return {
    id: `id-${name}`,
    oracle_id: `oracle-${name}`,
    name,
    mana_cost: '',
    cmc: 0,
    type_line: row.type_line as string,
    oracle_text: row.oracle_text as string,
    colors: [],
    color_identity: row.color_identity as string[],
    keywords: [],
    rarity: row.rarity as string,
    set: row.set as string,
    prices: { usd: row.price_usd as string },
    legalities: { commander: 'legal' },
  } as unknown as ScryfallCard;
}

export const FETCH_LANDS = {
  'Evolving Wilds': recorded('Evolving Wilds'),
  'Polluted Delta': COACH_CARDS['Polluted Delta'],
};
