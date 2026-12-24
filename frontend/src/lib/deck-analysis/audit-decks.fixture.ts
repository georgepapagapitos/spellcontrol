/** The 35 decks of the 2026-12-23 analysis audit (EDHREC averages, precons and
 *  deliberately flawed lists), for panel tests that recompute each figure. */
import type { ScryfallCard } from '@/deck-builder/types';
import raw from '@/test-fixtures/audit-decks.json';

export interface AuditDeck {
  id: string;
  format: string;
  /** The bracket and role targets the audit's run showed for the deck. */
  bracket?: number;
  targets?: Record<string, number>;
  commanders: ScryfallCard[];
  /** Mainboard, one entry per copy. */
  library: ScryfallCard[];
}

const cards = raw.cards as unknown as Record<string, ScryfallCard>;
const card = (name: string): ScryfallCard => cards[name];

export const AUDIT_DECKS: AuditDeck[] = raw.decks.map((d) => ({
  id: d.id,
  format: d.format,
  bracket: (d as { bracket?: number }).bracket,
  targets: (d as { targets?: Record<string, number> }).targets,
  commanders: d.commanders.map(card),
  library: d.cards.map(card),
}));

/** The audit's "real decks": EDHREC averages and precons. */
export const REAL_DECKS = AUDIT_DECKS.filter((d) => /^(edh|pre)-/.test(d.id));

/** Each card's recorded tagger roles: [counted role, every role, is a tutor]. */
export const AUDIT_ROLES = raw.roles as unknown as Record<string, [string | null, string[], 0 | 1]>;
