import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import os from 'os';
import path from 'path';
import fs from 'fs';
import { ScryfallCache } from '../cache';
import {
  createMarkerGate,
  lookupCardsTool,
  makeCandidateResolver,
  runTool,
  withinBudget,
} from './tools';
import type { ScryfallCard } from '../types';

function card(overrides: Partial<ScryfallCard> & { id: string; name: string }): ScryfallCard {
  return {
    rarity: 'rare',
    set: 'tst',
    set_name: 'Test',
    collector_number: '1',
    legalities: { commander: 'legal' },
    ...overrides,
  };
}

let dir: string;
let cache: ScryfallCache;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-tools-test-'));
  cache = new ScryfallCache(path.join(dir, 'cards.db'));
  cache.setMany([
    card({
      id: 'id-naturalize',
      name: 'Naturalize',
      oracle_id: 'o-nat',
      type_line: 'Instant',
      oracle_text: 'Destroy target artifact or enchantment.',
      color_identity: ['G'],
      cmc: 2,
    }),
    card({
      id: 'id-shatter',
      name: 'Shatter',
      oracle_id: 'o-shatter',
      type_line: 'Instant',
      oracle_text: 'Destroy target artifact.',
      color_identity: ['R'],
      cmc: 2,
    }),
    card({
      id: 'id-crush',
      name: 'Relic Crush',
      oracle_id: 'o-crush',
      type_line: 'Sorcery',
      oracle_text: 'Destroy target artifact or enchantment.',
      color_identity: ['G'],
      cmc: 4,
    }),
  ]);
});

afterEach(() => {
  cache.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('lookup_cards', () => {
  it('returns real cards with the text the model may quote', async () => {
    const tool = lookupCardsTool(cache, {});
    const { text, fetched } = await tool.run({ query: 'destroy target artifact' });
    expect(fetched.map((f) => f.name)).toContain('Naturalize');
    expect(text).toContain('Destroy target artifact');
    // The result carries type line and mana value, so the model never has to
    // supply those from memory.
    expect(text).toMatch(/Naturalize \(mana value 2\) — Instant:/);
  });

  it('confines results to the commander color identity', async () => {
    const tool = lookupCardsTool(cache, { colorIdentity: ['B', 'G'] });
    const names = (await tool.run({ query: 'destroy target artifact' })).fetched.map((f) => f.name);
    expect(names).toContain('Naturalize');
    expect(names).not.toContain('Shatter'); // red — not castable in Golgari
  });

  it('excludes cards the deck already runs', async () => {
    const tool = lookupCardsTool(cache, { exclude: ['Naturalize'] });
    const names = (await tool.run({ query: 'destroy target artifact' })).fetched.map((f) => f.name);
    expect(names).not.toContain('Naturalize');
    expect(names).toContain('Relic Crush');
  });

  it('filters by type line', async () => {
    const tool = lookupCardsTool(cache, {});
    const names = (
      await tool.run({ query: 'destroy target artifact', type_line: 'Sorcery' })
    ).fetched.map((f) => f.name);
    expect(names).toEqual(['Relic Crush']);
  });

  it('tells the model to rephrase rather than returning nothing useful', async () => {
    const tool = lookupCardsTool(cache, {});
    const { text, fetched } = await tool.run({ query: 'zzzzz qqqqq wwwww' });
    expect(fetched).toEqual([]);
    expect(text).toMatch(/different rules wording/);
  });

  it('handles a missing query as a message, not a crash', async () => {
    const tool = lookupCardsTool(cache, {});
    const { text, fetched } = await tool.run({});
    expect(fetched).toEqual([]);
    expect(text).toMatch(/No query given/);
  });

  it('caps the result count even when the model asks for more', async () => {
    const tool = lookupCardsTool(cache, {});
    const { fetched } = await tool.run({ query: 'destroy target artifact', limit: 9999 });
    expect(fetched.length).toBeLessThanOrEqual(20);
  });
});

describe('runTool', () => {
  it('reports an unknown tool back to the model instead of throwing', async () => {
    const out = await runTool([], 'no_such_tool', {});
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/No tool named/);
  });

  it('turns a thrown tool into an error result so the review still finishes', async () => {
    const exploding = {
      definition: { name: 'boom', description: '', input_schema: { type: 'object' as const } },
      run: () => {
        throw new Error('kaboom');
      },
    };
    const out = await runTool([exploding], 'boom', {});
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/Continue without it/);
    expect(out.fetched).toEqual([]);
  });
});

describe('createMarkerGate', () => {
  const MARK = '---WEAKNESS---';

  it('withholds the model thinking out loud before the review starts', () => {
    const seen: string[] = [];
    const gate = createMarkerGate(MARK, (t) => seen.push(t));
    gate.push("I'll look up some artifact removal first.");
    expect(seen).toEqual([]);
    expect(gate.text).toBe('');
    expect(gate.opened).toBe(false);
  });

  it('starts emitting at the marker and streams live after it', () => {
    const seen: string[] = [];
    const gate = createMarkerGate(MARK, (t) => seen.push(t));
    gate.push('Let me search. ');
    gate.push(`${MARK}\nYour deck`);
    gate.push(' cannot cast its spells.');

    expect(gate.opened).toBe(true);
    // Narration is gone; the first emit begins exactly at the marker.
    expect(seen[0]).toBe(`${MARK}\nYour deck`);
    // Everything after streams through as it arrives, not in one lump.
    expect(seen[1]).toBe(' cannot cast its spells.');
    expect(gate.text).toBe(`${MARK}\nYour deck cannot cast its spells.`);
  });

  it('finds the marker even when it is split across deltas', () => {
    const gate = createMarkerGate(MARK);
    gate.push('chatter ---WEAK');
    gate.push('NESS---\nThe weakness.');
    expect(gate.opened).toBe(true);
    expect(gate.text).toBe(`${MARK}\nThe weakness.`);
  });

  it('drops a discarded tool turn so it cannot leak into the answer', () => {
    const gate = createMarkerGate(MARK);
    gate.push('Searching for removal...');
    gate.endTurn(true); // the turn ended in a tool call; that text is not the review
    gate.push(`${MARK}\nThe real answer.`);
    gate.endTurn(false);
    expect(gate.text).toBe(`${MARK}\nThe real answer.`);
    expect(gate.text).not.toMatch(/Searching/);
  });

  it('keeps a section that ended in a tool call — the review spans turns', () => {
    const gate = createMarkerGate(MARK);
    gate.push(`${MARK}\nFirst half.`);
    gate.endTurn(true);
    expect(gate.text).toBe(`${MARK}\nFirst half.`);
  });

  it('reports nothing when the model never emits a marker', () => {
    const gate = createMarkerGate(MARK, vi.fn());
    gate.push('A review with no labels at all.');
    expect(gate.opened).toBe(false);
    expect(gate.text).toBe('');
  });

  it('drops narration the model emits AFTER it has started answering', () => {
    // The production bug, in its exact shape: the model wrote the weakness,
    // went back to the tools, narrated between calls, then wrote the remaining
    // sections. The old gate opened once and kept everything after it, so five
    // interjections shipped inside the review and into `ai_reviews`.
    const seen: string[] = [];
    const gate = createMarkerGate(MARK, (t) => seen.push(t));

    gate.push(`${MARK}\nThe mana base cannot support the curve.`);
    gate.endTurn(true); // → looked a card up

    gate.push('Good—Mesmeric Orb directly mills whenever a permanent untaps.');
    gate.endTurn(true); // → searched again

    gate.push('That mills to the graveyard, not exile. Let me refine:');
    gate.endTurn(true); // → searched again

    gate.push('---GAMEPLAN---\nYour deck grinds value.');
    gate.endTurn(false); // → done

    expect(gate.text).toBe(
      `${MARK}\nThe mana base cannot support the curve.---GAMEPLAN---\nYour deck grinds value.`
    );
    expect(gate.text).not.toMatch(/Mesmeric Orb directly mills/);
    expect(gate.text).not.toMatch(/Let me refine/);
    // And it never reached the reader's screen either.
    expect(seen.join('')).not.toMatch(/Let me refine/);
  });

  it('keeps a markerless FINAL turn — nothing followed it, so it is the answer', () => {
    // The asymmetry the fix rests on: narration is always followed by a tool
    // call, so a markerless turn that ENDS the loop is the answer running on.
    const seen: string[] = [];
    const gate = createMarkerGate(MARK, (t) => seen.push(t));
    gate.push(`${MARK}\nThe weakness.`);
    gate.endTurn(true);
    gate.push(' And one more paragraph about it.');
    gate.endTurn(false);

    expect(gate.text).toBe(`${MARK}\nThe weakness. And one more paragraph about it.`);
    expect(seen.join('')).toContain('And one more paragraph');
  });

  it('still drops a markerless turn that DID lead to a tool call', () => {
    const gate = createMarkerGate(MARK);
    gate.push(`${MARK}\nThe weakness.`);
    gate.endTurn(true);
    gate.push('Let me check one more thing.');
    gate.endTurn(true);
    gate.push('---WINS---\nYou win by attacking.');
    gate.endTurn(false);
    expect(gate.text).not.toMatch(/one more thing/);
  });

  it('reads correctly mid-turn, for the iteration-cap path', () => {
    // `generateReview` returns the partial answer when it runs out of
    // iterations, and gets there without closing the turn.
    const gate = createMarkerGate(MARK);
    gate.push(`${MARK}\nA partial answer`);
    expect(gate.text).toBe(`${MARK}\nA partial answer`);
  });

  it('drops a DRAFT section the model later re-labels and rewrites', () => {
    // Reported from production after #1644. The per-turn rule does not cover a
    // turn that OPENS with the marker and then trails into narration on its way
    // to another tool call — it was kept whole:
    //
    //   ---WEAKNESS--- <draft> "Let me find those specific cards:"  → tool call
    //   ---WEAKNESS--- <rewrite> ---GAMEPLAN--- …                   → done
    //
    // The reader saw the draft, the narration, and then the real section, with a
    // literal ---WEAKNESS--- sitting in the prose.
    const gate = createMarkerGate(MARK);
    gate.push(`${MARK}\nThe draft weakness.\n\nLet me find those specific cards:`);
    gate.endTurn(true);
    gate.push(`${MARK}\nThe real weakness.\n---GAMEPLAN---\nThe plan.`);
    gate.endTurn(false);

    expect(gate.text).toBe(`${MARK}\nThe real weakness.\n---GAMEPLAN---\nThe plan.`);
    expect(gate.text).not.toMatch(/draft weakness/);
    expect(gate.text).not.toMatch(/Let me find those specific cards/);
    // Exactly one marker survives — the duplicate is what leaked into the prose.
    expect(gate.text.split(MARK).length - 1).toBe(1);
  });

  it('does NOT discard earlier sections when a LATER, different marker arrives', () => {
    // The restart rule keys on re-emitting the SAME marker. A turn that moves on
    // to the next section must not wipe the one before it.
    const gate = createMarkerGate(MARK);
    gate.push(`${MARK}\nThe weakness.`);
    gate.endTurn(true);
    gate.push('---GAMEPLAN---\nThe plan.');
    gate.endTurn(false);
    expect(gate.text).toBe(`${MARK}\nThe weakness.---GAMEPLAN---\nThe plan.`);
  });

  describe('the end marker', () => {
    const END = '---END---';

    it('drops narration the model writes after finishing, in the SAME turn', () => {
      // The production leak that survived #1644. Every rule above is per-TURN,
      // and this turn opened on the marker and never called a tool — so it was
      // kept whole and the notes rendered inside "How it wins".
      const seen: string[] = [];
      const gate = createMarkerGate(MARK, (t) => seen.push(t), END);

      gate.push(`${MARK}\nThe weakness.---WINS---\nCombat damage.\n\n${END}\n`);
      gate.push('Now for the prescriptions. I need to identify which untap creatures to cut:');
      gate.endTurn(false);

      // Trailing whitespace before the terminator is the caller's to trim
      // (`generateReview` does), so the gate cuts exactly at the marker.
      expect(gate.text.trim()).toBe(`${MARK}\nThe weakness.---WINS---\nCombat damage.`);
      expect(seen.join('')).not.toMatch(/Now for the prescriptions/);
      expect(seen.join('')).not.toContain(END);
    });

    it('never half-streams a terminator split across deltas', () => {
      // Without the hold-back the reader would see a dangling "---EN" that no
      // later delta completes, because the completing delta closes the gate.
      const seen: string[] = [];
      const gate = createMarkerGate(MARK, (t) => seen.push(t), END);
      gate.push(`${MARK}\nDone.\n---EN`);
      gate.push('D---\nAnd now some notes to myself.');
      gate.endTurn(false);

      expect(seen.join('')).toBe(`${MARK}\nDone.\n`);
      expect(gate.text).toBe(`${MARK}\nDone.\n`);
    });

    it('stays shut for the rest of the conversation', () => {
      const seen: string[] = [];
      const gate = createMarkerGate(MARK, (t) => seen.push(t), END);
      gate.push(`${MARK}\nThe answer.${END}`);
      gate.endTurn(true);
      gate.push(`${MARK}\nA whole second attempt at it.`);
      gate.endTurn(false);

      expect(gate.text).toBe(`${MARK}\nThe answer.`);
      expect(seen.join('')).not.toMatch(/second attempt/);
    });

    it('closes on a terminator in a markerless continuation turn', () => {
      const gate = createMarkerGate(MARK, undefined, END);
      gate.push(`${MARK}\nThe weakness.`);
      gate.endTurn(true);
      gate.push(` And the rest.\n${END}\nnotes`);
      gate.endTurn(false);
      expect(gate.text).toBe(`${MARK}\nThe weakness. And the rest.\n`);
    });

    it('is optional — no terminator behaves exactly as before', () => {
      const seen: string[] = [];
      const gate = createMarkerGate(MARK, (t) => seen.push(t));
      gate.push(`${MARK}\nThe weakness.`);
      gate.push(' Streamed as it arrives.');
      gate.endTurn(false);
      expect(seen).toEqual([`${MARK}\nThe weakness.`, ' Streamed as it arrives.']);
      expect(gate.text).toBe(`${MARK}\nThe weakness. Streamed as it arrives.`);
    });
  });
});

describe('lookup_cards, owned-only', () => {
  it('returns only cards the player owns', async () => {
    const tool = lookupCardsTool(cache, { ownedNames: ['Relic Crush'] });
    const names = (await tool.run({ query: 'destroy target artifact' })).fetched.map((f) => f.name);
    expect(names).toEqual(['Relic Crush']);
  });

  it('matches owned names case-insensitively — the two sides are entered separately', async () => {
    const tool = lookupCardsTool(cache, { ownedNames: ['relic crush'] });
    const names = (await tool.run({ query: 'destroy target artifact' })).fetched.map((f) => f.name);
    expect(names).toEqual(['Relic Crush']);
  });

  it('restricts INSIDE the query, so an owned card ranked low still surfaces', async () => {
    // The point of doing this in SQL: 'Relic Crush' loses on rank to the two
    // instants, so a post-filter with a small limit would answer "you own
    // nothing that does this" while the collection plainly holds an answer.
    const tool = lookupCardsTool(cache, { ownedNames: ['Relic Crush'] });
    const names = (await tool.run({ query: 'destroy target artifact', limit: 1 })).fetched.map(
      (f) => f.name
    );
    expect(names).toEqual(['Relic Crush']);
  });

  it('says the collection has no answer, not that the wording was wrong', async () => {
    const tool = lookupCardsTool(cache, { ownedNames: ['Some Card They Own'] });
    const { text, fetched } = await tool.run({ query: 'destroy target artifact' });
    expect(fetched).toEqual([]);
    expect(text).toMatch(/Nothing this player owns matched/);
  });

  it('tells the model in its own description that the results are owned', () => {
    expect(lookupCardsTool(cache, { ownedNames: [] }).definition.description).toMatch(
      /ALREADY OWNS/
    );
    expect(lookupCardsTool(cache, {}).definition.description).not.toMatch(/ALREADY OWNS/);
  });
});

describe("lookup_cards, cards the player doesn't own", () => {
  it('leaves out every owned card, case-insensitively', async () => {
    const tool = lookupCardsTool(cache, { notOwnedNames: ['relic crush'] });
    const names = (await tool.run({ query: 'destroy target artifact' })).fetched.map((f) => f.name);
    expect(names.length).toBeGreaterThan(0);
    expect(names).not.toContain('Relic Crush');
  });

  it('leaves them out INSIDE the query, so a limit of 1 still finds an unowned card', async () => {
    const all = (await lookupCardsTool(cache, {}).run({ query: 'destroy target artifact' }))
      .fetched;
    const owned = all.slice(0, -1).map((f) => f.name);
    const tool = lookupCardsTool(cache, { notOwnedNames: owned });
    const names = (await tool.run({ query: 'destroy target artifact', limit: 1 })).fetched.map(
      (f) => f.name
    );
    expect(names).toEqual([all[all.length - 1].name]);
  });

  it('tells the model in its own description', () => {
    expect(lookupCardsTool(cache, { notOwnedNames: [] }).definition.description).toMatch(
      /does NOT own/
    );
    expect(lookupCardsTool(cache, {}).definition.description).not.toMatch(/does NOT own/);
  });
});

describe('lookup_cards, budget', () => {
  beforeEach(() => {
    cache.setMany([
      card({
        id: 'id-budget',
        name: 'Budget Crush',
        oracle_id: 'o-budget',
        type_line: 'Sorcery',
        oracle_text: 'Destroy target artifact.',
        color_identity: ['G'],
        prices: { usd: '1.00' },
      }),
      card({
        id: 'id-pricey',
        name: 'Pricey Crush',
        oracle_id: 'o-pricey',
        type_line: 'Sorcery',
        oracle_text: 'Destroy target artifact.',
        color_identity: ['G'],
        prices: { usd: '30.00' },
      }),
    ]);
  });

  it('returns only cards at or under the ceiling — unpriced cards included in the cut', async () => {
    const tool = lookupCardsTool(cache, { maxPrice: { amount: 5, currency: 'usd' } });
    const names = (await tool.run({ query: 'destroy target artifact' })).fetched.map((f) => f.name);
    expect(names).toEqual(['Budget Crush']);
  });

  it('says nothing in budget matched, and states the ceiling in its description', async () => {
    const tool = lookupCardsTool(cache, { maxPrice: { amount: 5, currency: 'usd' } });
    expect(tool.definition.description).toMatch(/at most \$5 USD/);
    expect(
      lookupCardsTool(cache, { maxPrice: { amount: 5, currency: 'eur' } }).definition.description
    ).toMatch(/at most €5 EUR/);
    expect(lookupCardsTool(cache, {}).definition.description).not.toMatch(/at most \$/);
    const { text, fetched } = await tool.run({ query: 'counter spell' });
    expect(fetched).toEqual([]);
    expect(text).toMatch(/Nothing under \$5 USD matched/);
  });

  it('withinBudget reads the cheapest fresh USD printing and fails closed without one', () => {
    cache.setLookups([
      { key: 'ns:budget crush|tst', scryfallId: 'id-budget' },
      { key: 'ns:pricey crush|tst', scryfallId: 'id-pricey' },
      { key: 'ns:naturalize|tst', scryfallId: 'id-naturalize' },
    ]);
    const usd = { amount: 5, currency: 'usd' as const };
    expect(withinBudget(cache, 'Budget Crush', usd)).toBe(true);
    expect(withinBudget(cache, 'Pricey Crush', usd)).toBe(false);
    expect(withinBudget(cache, 'Naturalize', usd)).toBe(false); // no price
    expect(withinBudget(cache, 'Nonexistent Card', usd)).toBe(false);
    // EUR reads the Cardmarket price and fails closed without one — a USD
    // price is never a stand-in.
    cache.setMany([
      card({
        id: 'id-euro',
        name: 'Euro Crush',
        oracle_id: 'o-euro',
        prices: { usd: '30.00', eur: '1.50' },
      }),
    ]);
    cache.setLookups([{ key: 'ns:euro crush|tst', scryfallId: 'id-euro' }]);
    const eur = { amount: 5, currency: 'eur' as const };
    expect(withinBudget(cache, 'Euro Crush', eur)).toBe(true);
    expect(withinBudget(cache, 'Euro Crush', usd)).toBe(false);
    expect(withinBudget(cache, 'Budget Crush', eur)).toBe(false); // USD-only price
  });
});

describe('makeCandidateResolver', () => {
  /** getCheapestByName reads `card_lookups`, which the bulk ingest populates. */
  function alias(name: string, id: string, set = 'tst') {
    cache.setLookups([{ key: `ns:${name.toLowerCase()}|${set}`, scryfallId: id }]);
  }

  beforeEach(() => {
    alias('Naturalize', 'id-naturalize');
    alias('Shatter', 'id-shatter');
    alias('Relic Crush', 'id-crush');
  });

  it('accepts a real card and returns its canonical spelling', () => {
    const resolve = makeCandidateResolver(cache, {});
    expect(resolve('naturalize')).toBe('Naturalize');
  });

  it('rejects a card that does not exist — the hallucination case', () => {
    expect(makeCandidateResolver(cache, {})('Blightsteel Chancellor of Nothing')).toBeNull();
  });

  it('rejects a card outside the commander color identity', () => {
    const resolve = makeCandidateResolver(cache, { colorIdentity: ['B', 'G'] });
    expect(resolve('Naturalize')).toBe('Naturalize');
    expect(resolve('Shatter')).toBeNull();
  });

  it('rejects a card the deck already runs', () => {
    const resolve = makeCandidateResolver(cache, { exclude: ['Naturalize'] });
    expect(resolve('Naturalize')).toBeNull();
  });

  it('rejects a card the player does not own when the build is owned-only', () => {
    const resolve = makeCandidateResolver(cache, { ownedNames: ['Relic Crush'] });
    expect(resolve('Relic Crush')).toBe('Relic Crush');
    expect(resolve('Naturalize')).toBeNull();
  });

  it("rejects a card the player owns when they asked for cards they don't own", () => {
    const resolve = makeCandidateResolver(cache, { notOwnedNames: ['relic crush'] });
    expect(resolve('Relic Crush')).toBeNull();
    expect(resolve('Naturalize')).toBe('Naturalize');
  });

  it('rejects a card over the ceiling, or with no price, under a budget scope', () => {
    cache.setMany([
      card({ id: 'id-budget', name: 'Budget Crush', oracle_id: 'o-b', prices: { usd: '1.00' } }),
      card({ id: 'id-pricey', name: 'Pricey Crush', oracle_id: 'o-p', prices: { usd: '30.00' } }),
    ]);
    alias('Budget Crush', 'id-budget');
    alias('Pricey Crush', 'id-pricey');
    const resolve = makeCandidateResolver(cache, { maxPrice: { amount: 5, currency: 'usd' } });
    expect(resolve('budget crush')).toBe('Budget Crush');
    expect(resolve('Pricey Crush')).toBeNull();
    expect(resolve('Naturalize')).toBeNull();
  });

  it('rejects a card that is not Commander-legal', () => {
    cache.setMany([
      card({
        id: 'id-banned',
        name: 'Banned Thing',
        oracle_id: 'o-banned',
        type_line: 'Artifact',
        oracle_text: 'Destroy target artifact.',
        color_identity: [],
        legalities: { commander: 'banned' },
      }),
    ]);
    alias('Banned Thing', 'id-banned');
    expect(makeCandidateResolver(cache, {})('Banned Thing')).toBeNull();
  });

  it('is recomputable from the request alone — the cache-replay guarantee', () => {
    // A stored refine reply is re-verified when it is replayed, long after the
    // cards the model fetched are gone. Two resolvers built from the same
    // request must therefore agree.
    const ctx = { colorIdentity: ['G'], exclude: ['Relic Crush'] };
    expect(makeCandidateResolver(cache, ctx)('Naturalize')).toBe(
      makeCandidateResolver(cache, ctx)('Naturalize')
    );
  });
});

describe('deck format legality (E612)', () => {
  // Sol Ring is Commander-legal and Brawl-banned; Pauper-banned too (not a common).
  beforeEach(() => {
    cache.setMany([
      card({
        id: 'id-solring',
        name: 'Sol Ring',
        oracle_id: 'o-solring',
        type_line: 'Artifact',
        oracle_text: 'T: Add CC. Destroy target artifact mana rock.',
        color_identity: [],
        cmc: 1,
        legalities: { commander: 'legal', brawl: 'banned', paupercommander: 'not_legal' },
      }),
      card({
        id: 'id-brawlok',
        name: 'Brawl Breaker',
        oracle_id: 'o-brawlok',
        type_line: 'Artifact',
        oracle_text: 'Destroy target artifact mana rock.',
        color_identity: [],
        cmc: 2,
        legalities: { commander: 'legal', brawl: 'legal', paupercommander: 'legal' },
      }),
    ]);
    cache.setLookups([
      { key: 'ns:sol ring|tst', scryfallId: 'id-solring' },
      { key: 'ns:brawl breaker|tst', scryfallId: 'id-brawlok' },
    ]);
  });

  const names = async (format?: string) => {
    const tool = lookupCardsTool(cache, { format });
    const { fetched } = await tool.run({ query: 'destroy target artifact mana rock' });
    return fetched.map((f) => f.name);
  };

  it('the lookup_cards description promises the deck format, not Commander (E614)', () => {
    const { description } = lookupCardsTool(cache, { format: 'brawl' }).definition;
    expect(description).toMatch(/legal in its format/);
    expect(description).not.toMatch(/Commander-legal|colour/);
  });

  it('lookup_cards excludes a Brawl-banned card for a brawl deck', async () => {
    const got = await names('brawl');
    expect(got).not.toContain('Sol Ring');
    expect(got).toContain('Brawl Breaker');
  });

  it('lookup_cards keeps it for a commander deck or no format', async () => {
    expect(await names('commander')).toContain('Sol Ring');
    expect(await names(undefined)).toContain('Sol Ring');
    expect(await names('not-a-format')).toContain('Sol Ring');
  });

  it('lookup_cards judges a pauper commander deck by its own key', async () => {
    const got = await names('paupercommander');
    expect(got).not.toContain('Sol Ring');
    expect(got).toContain('Brawl Breaker');
  });

  it('the resolver rejects it for brawl and accepts it for commander or no format', () => {
    expect(makeCandidateResolver(cache, { format: 'brawl' })('Sol Ring')).toBeNull();
    expect(makeCandidateResolver(cache, { format: 'brawl' })('Brawl Breaker')).toBe(
      'Brawl Breaker'
    );
    expect(makeCandidateResolver(cache, { format: 'commander' })('Sol Ring')).toBe('Sol Ring');
    expect(makeCandidateResolver(cache, {})('Sol Ring')).toBe('Sol Ring');
  });
});

describe('lookup_cards, role filter (E1028)', () => {
  // Tagger sets as the file ships them: tag slug → card names. Relic Crush is
  // deliberately in NO set: a card the tagger has never filed.
  const roleTags: Record<string, string[]> = {
    removal: ['Naturalize', 'Shatter', 'Cheap Smash', 'Dear Smash'],
    ramp: ['Some Mana Rock'],
    draw: [],
    'mass-land-denial': ['Naturalize'],
  };

  beforeEach(() => {
    cache.setMany([
      card({
        id: 'id-cheap-smash',
        name: 'Cheap Smash',
        oracle_id: 'o-cheap-smash',
        type_line: 'Instant',
        oracle_text: 'Destroy target artifact.',
        color_identity: ['R'],
        prices: { usd: '1.00' },
        legalities: { commander: 'legal', brawl: 'legal' },
      }),
      card({
        id: 'id-dear-smash',
        name: 'Dear Smash',
        oracle_id: 'o-dear-smash',
        type_line: 'Instant',
        oracle_text: 'Destroy target artifact.',
        color_identity: ['R'],
        prices: { usd: '30.00' },
        legalities: { commander: 'legal', brawl: 'banned' },
      }),
    ]);
  });

  const search = async (
    context: Parameters<typeof lookupCardsTool>[1],
    input: Record<string, unknown>
  ) => {
    const out = await lookupCardsTool(cache, context).run({
      query: 'destroy target artifact',
      ...input,
    });
    return { ...out, names: out.fetched.map((f) => f.name).sort() };
  };

  it('pins the schema: no tag data means exactly the tool the review was evaluated with', () => {
    const { input_schema, name } = lookupCardsTool(cache, {}).definition;
    expect(name).toBe('lookup_cards');
    expect(input_schema).toEqual({
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description:
            'The effect, in rules wording. E.g. "destroy target artifact or enchantment".',
        },
        type_line: {
          type: 'string',
          description:
            'Optional. Restrict to a card type, e.g. "Instant", "Land", "Artifact Creature".',
        },
        limit: { type: 'integer', description: 'Optional. Max cards to return (default 8).' },
      },
      required: ['query'],
    });
    expect(lookupCardsTool(cache, {}).definition.description).not.toMatch(/`role`/);
  });

  it('pins the schema with tag data: role is an optional enum of the roles that have cards', () => {
    const { input_schema, description } = lookupCardsTool(cache, { roleTags }).definition;
    const props = input_schema.properties as Record<string, unknown>;
    expect(Object.keys(props)).toEqual(['query', 'type_line', 'limit', 'role']);
    // Offered in LOOKUP_ROLES order; `draw` has no cards so it is not offered,
    // and `mass-land-denial` is never offered even when the data has it.
    expect(props.role).toEqual({
      type: 'string',
      enum: ['ramp', 'removal'],
      description: 'Optional. Only cards the tagger files under this role, e.g. "removal".',
    });
    expect(input_schema.required).toEqual(['query']);
    expect(description).toMatch(/Pass `role`/);
  });

  it('keeps results to cards carrying the role, and leaves out a card with no role data', async () => {
    const { names } = await search({ roleTags }, { role: 'removal' });
    expect(names).toEqual(['Cheap Smash', 'Dear Smash', 'Naturalize', 'Shatter']);
    // Without the role the untagged card is a perfectly good result.
    expect((await search({ roleTags }, {})).names).toContain('Relic Crush');
  });

  it('matches the role case-insensitively', async () => {
    expect((await search({ roleTags }, { role: 'Removal' })).names).toContain('Naturalize');
  });

  it('answers an unknown role with the roles it knows, instead of searching unfiltered', async () => {
    const out = await search({ roleTags }, { role: 'flicker' });
    expect(out.fetched).toEqual([]);
    expect(out.text).toMatch(/not a role this search knows/);
    expect(out.text).toMatch(/ramp, removal/);
  });

  it('refuses a role left out on purpose, and one with no cards', async () => {
    expect((await search({ roleTags }, { role: 'mass-land-denial' })).fetched).toEqual([]);
    expect((await search({ roleTags }, { role: 'draw' })).fetched).toEqual([]);
  });

  it('says role filtering is unavailable when the tool was built without tag data', async () => {
    const out = await search({}, { role: 'removal' });
    expect(out.fetched).toEqual([]);
    expect(out.text).toMatch(/Role filtering is not available/);
  });

  it('names the role as the reason when the same words find cards outside it', async () => {
    const out = await search({ roleTags }, { role: 'ramp' });
    expect(out.fetched).toEqual([]);
    expect(out.text).toMatch(/none the tagger files under ramp/);
    expect(out.text).toMatch(/without `role`/);
  });

  it('gives the scope as the reason, in one turn, when nothing in scope matches either way', async () => {
    // Dropping the role would only buy a second empty search, so the model is
    // told the true reason: the collection, or the ceiling.
    const owned = await search(
      { roleTags, ownedNames: ['Some Card They Own'] },
      { role: 'removal' }
    );
    expect(owned.fetched).toEqual([]);
    expect(owned.text).toMatch(/Nothing this player owns matched/);
    expect(owned.text).not.toMatch(/role/);

    const budget = { amount: 0.5, currency: 'usd' as const };
    const cheap = await search({ roleTags, maxPrice: budget }, { role: 'removal' });
    expect(cheap.fetched).toEqual([]);
    expect(cheap.text).toMatch(/Nothing under \$0\.5 USD matched/);
  });

  it('with a role, returns no loose any-word matches', async () => {
    // Naturalize shares "destroy" and "target" with the query and nothing else.
    // Without a role the any-word fallback still offers it; with one, it must
    // not come back looking like an answer.
    const query = 'destroy target creature at instant speed';
    const ctx = { roleTags, colorIdentity: ['G'] };
    const roled = await search(ctx, { query, role: 'removal' });
    expect(roled.fetched).toEqual([]);
    expect(roled.text).toMatch(/No cards matched/);
    expect((await search(ctx, { query })).names).toContain('Naturalize');
  });

  it('refuses a role of the wrong type instead of searching unfiltered', async () => {
    for (const role of [42, ['removal'], { role: 'removal' }, true, '  ']) {
      const out = await search({ roleTags }, { role });
      expect(out.fetched).toEqual([]);
      expect(out.text).toMatch(/not a role this search knows/);
    }
    // null is how a model leaves an optional field out: no role, a normal search.
    expect((await search({ roleTags }, { role: null })).names).toContain('Relic Crush');
  });

  it('stays inside the color identity', async () => {
    expect((await search({ roleTags, colorIdentity: ['G'] }, { role: 'removal' })).names).toEqual([
      'Naturalize',
    ]);
  });

  it('intersects with the owned-only scope', async () => {
    const ctx = { roleTags, ownedNames: ['shatter', 'Relic Crush'] };
    // Relic Crush is owned but untagged; Naturalize is tagged but not owned.
    expect((await search(ctx, { role: 'removal' })).names).toEqual(['Shatter']);
  });

  it('intersects with the not-owned scope', async () => {
    const ctx = { roleTags, notOwnedNames: ['naturalize', 'shatter', 'dear smash'] };
    expect((await search(ctx, { role: 'removal' })).names).toEqual(['Cheap Smash']);
  });

  it('intersects with the budget scope', async () => {
    const ctx = { roleTags, maxPrice: { amount: 5, currency: 'usd' as const } };
    // Unpriced Naturalize/Shatter fail the ceiling, Dear Smash is over it.
    expect((await search(ctx, { role: 'removal' })).names).toEqual(['Cheap Smash']);
  });

  it("intersects with the deck format's legality", async () => {
    expect((await search({ roleTags, format: 'brawl' }, { role: 'removal' })).names).toEqual([
      'Cheap Smash',
    ]);
  });

  it('still excludes cards the deck already runs', async () => {
    const ctx = { roleTags, exclude: ['Naturalize'] };
    expect((await search(ctx, { role: 'removal' })).names).not.toContain('Naturalize');
  });
});

describe('lookup_cards, real card names (E1028)', () => {
  // Real oracle data, as the bulk ingest stores it. Éowyn's name opens on an
  // accented capital, which SQLite's ASCII-only lower() never folded, so the
  // owned, not-owned and role lists (all lowered in JS) never matched her.
  // Invasion of Alara is a transform card: its name joins both faces and its
  // rules text lives only on the faces.
  const EOWYN = 'Éowyn, Fearless Knight';
  const INVASION = 'Invasion of Alara // Awaken the Maelstrom';
  const roleTags = { removal: [EOWYN, INVASION] };

  beforeEach(() => {
    cache.setMany([
      card({
        id: 'id-eowyn',
        name: EOWYN,
        oracle_id: 'o-eowyn',
        type_line: 'Legendary Creature — Human Knight',
        oracle_text:
          "Haste\nWhen Éowyn enters, exile target creature an opponent controls with greater power. Legendary creatures you control gain protection from each of that creature's colors until end of turn.",
        color_identity: ['R', 'W'],
        cmc: 4,
      }),
      card({
        id: 'id-invasion-alara',
        name: INVASION,
        oracle_id: 'o-invasion-alara',
        type_line: 'Battle — Siege // Sorcery',
        color_identity: ['B', 'G', 'R', 'U', 'W'],
        cmc: 5,
        card_faces: [
          {
            name: 'Invasion of Alara',
            type_line: 'Battle — Siege',
            oracle_text:
              'When this Siege enters, exile cards from the top of your library until you exile two nonland cards with mana value 4 or less. You may cast one of those two cards without paying its mana cost. Put one of them into your hand. Then put the other cards exiled this way on the bottom of your library in a random order.',
          },
          {
            name: 'Awaken the Maelstrom',
            type_line: 'Sorcery',
            oracle_text:
              "Awaken the Maelstrom is all colors.\nTarget player draws two cards. You may put an artifact card from your hand onto the battlefield. Create a token that's a copy of a permanent you control. Distribute three +1/+1 counters among one, two, or three creatures you control. Destroy target permanent an opponent controls.",
          },
        ],
      }),
    ]);
  });

  const names = async (
    context: Parameters<typeof lookupCardsTool>[1],
    input: Record<string, unknown>
  ) => (await lookupCardsTool(cache, context).run(input)).fetched.map((f) => f.name);

  const exileQuery = { query: 'exile target creature an opponent controls' };

  it('finds an accented name under its role', async () => {
    expect(await names({ roleTags }, { ...exileQuery, role: 'removal' })).toEqual([EOWYN]);
  });

  it('finds an owned accented name under owned-only, however the collection cases it', async () => {
    expect(await names({ ownedNames: [EOWYN] }, exileQuery)).toEqual([EOWYN]);
    expect(await names({ ownedNames: ['éowyn, fearless knight'] }, exileQuery)).toEqual([EOWYN]);
  });

  it('leaves an owned accented name out of "cards I don\'t own"', async () => {
    // Excluded, so the all-words search is empty and the any-word fallback
    // answers instead: Éowyn must not be among what it finds.
    expect(await names({ notOwnedNames: [EOWYN] }, exileQuery)).not.toContain(EOWYN);
    expect(await names({}, exileQuery)).toEqual([EOWYN]);
  });

  it('finds a double-faced card under its role by its full name and back-face text', async () => {
    const got = await names(
      { roleTags },
      { query: 'destroy target permanent an opponent controls', role: 'removal' }
    );
    expect(got).toEqual([INVASION]);
  });
});
