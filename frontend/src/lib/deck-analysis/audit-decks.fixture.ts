/** The 35 decks of the 2026-12-23 analysis audit (EDHREC averages, precons and
 *  deliberately flawed lists), for panel tests that recompute each figure. */
import type { ScryfallCard } from '@/deck-builder/types';
import raw from '@/test-fixtures/audit-decks.json';

export interface AuditDeck {
  id: string;
  format: string;
  commanders: ScryfallCard[];
  /** Mainboard, one entry per copy. */
  library: ScryfallCard[];
}

const cards = raw.cards as unknown as Record<string, ScryfallCard>;
const card = (name: string): ScryfallCard => cards[name];

export const AUDIT_DECKS: AuditDeck[] = raw.decks.map((d) => ({
  id: d.id,
  format: d.format,
  commanders: d.commanders.map(card),
  library: d.cards.map(card),
}));

/** The audit's "real decks": EDHREC averages and precons. */
export const REAL_DECKS = AUDIT_DECKS.filter((d) => /^(edh|pre)-/.test(d.id));
