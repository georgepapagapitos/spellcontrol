import { describe, it, expect } from 'vitest';
import { parseDeckReviewRequest } from './deck-review';
import { LOOKUP_ROLES } from './tools';
import {
  DECK_REFINE_SYSTEM_PROMPT,
  MAX_TWEAKS,
  STRATEGY_MARK,
  TWEAKS_DELIMITER,
  buildRefineMessage,
  hashRefineInput,
  parseRefineOutput,
  parseRefineRequest,
  suggestedAsDeck,
  withTweaks,
  type RefineRequest,
} from './deck-refine';

const card = (name: string, qty = 1) => ({ name, oracleId: `o-${name}`, qty });

const REQ: RefineRequest = {
  deckId: 'd1',
  commander: 'Kaalia of the Vast',
  cards: [card('Sol Ring'), card('Lightning Greaves'), card('Swamp', 11)],
  pool: [card('Boros Signet'), card('Orzhov Signet'), card('Burnished Hart')],
  scope: 'any',
  currency: 'usd',
  format: 'commander',
  ownedOnly: false,
  analysis: { totalNonCommander: 13 },
};

/** Assemble a model reply in the shape the prompt asks for. */
const reply = (prose: string, tweaks: unknown) =>
  `${prose}\n\n${TWEAKS_DELIMITER}\n${JSON.stringify(tweaks)}`;

describe('parseRefineOutput — the model curates, it never invents', () => {
  it('keeps a well-formed tweak and splits the prose off', () => {
    const out = parseRefineOutput(
      reply('Your deck cheats fatties into play.', [
        {
          add: 'Boros Signet',
          cut: 'Lightning Greaves',
          why: 'You need mana, not haste enablers.',
        },
      ]),
      REQ
    );
    expect(out.strategy).toBe('Your deck cheats fatties into play.');
    expect(out.tweaks).toEqual([
      { add: 'Boros Signet', cut: 'Lightning Greaves', why: 'You need mana, not haste enablers.' },
    ]);
    expect(out.rejected).toEqual([]);
  });

  it('DROPS a card that is not in the pool, however famous', () => {
    // The single most important assertion in this file: a staple the model
    // "knows" is good, but the engine never offered, must not reach the user.
    const out = parseRefineOutput(
      reply('Prose.', [
        { add: 'Mana Crypt', cut: 'Lightning Greaves', why: 'Fast mana.' },
        { add: 'Boros Signet', cut: null, why: 'Fixes and ramps on curve.' },
      ]),
      REQ
    );
    expect(out.tweaks.map((t) => t.add)).toEqual(['Boros Signet']);
    expect(out.rejected).toEqual(['Mana Crypt']);
  });

  it('drops a cut that is not in the decklist', () => {
    const out = parseRefineOutput(
      reply('Prose.', [{ add: 'Boros Signet', cut: 'Mana Vault', why: 'Swap the rock.' }]),
      REQ
    );
    expect(out.tweaks).toEqual([]);
    expect(out.rejected).toEqual(['Mana Vault']);
  });

  it('refuses to cut a land doing the deck plan, and keeps it out of the prompt (E1031)', () => {
    // Refine proposed cutting Evolving Wilds from a landfall deck; the Coach's
    // cut lanes already protect plan lands (landPlan.ts), refine did not.
    const req = {
      ...REQ,
      cards: [card('Evolving Wilds'), card('Lightning Greaves')],
      analysis: { planLands: ['Evolving Wilds', 42] },
    };
    const out = parseRefineOutput(
      reply('Prose.', [
        { add: 'Boros Signet', cut: 'evolving wilds', why: 'Enters tapped.' },
        { add: 'Burnished Hart', cut: 'Lightning Greaves', why: 'Ramp over haste.' },
      ]),
      req
    );
    expect(out.tweaks.map((t) => t.cut)).toEqual(['Lightning Greaves']);
    expect(out.protectedCuts).toEqual(['Evolving Wilds']);
    expect(buildRefineMessage(req, [])).not.toMatch(/planLands|plan land/i);
  });

  it('refuses to cut a source or payoff of an invested engine (T112 residual)', () => {
    // The live failure: refine cut Celebr-8000, a Mr. House deck's best free
    // roll source, while the review's own engine line listed it. The engine
    // inventory arrives in `analysis.engines`; every name on it is protected.
    const req = {
      ...REQ,
      cards: [card('Celebr-8000'), card('Barbarian Class'), card('Lightning Greaves')],
      analysis: {
        engines: [
          { label: 'Dice rolling', sources: ['Celebr-8000'], payoffs: ['Barbarian Class'] },
          { bogus: true },
        ],
      },
    };
    const out = parseRefineOutput(
      reply('Prose.', [
        { add: 'Boros Signet', cut: 'celebr-8000', why: 'Slow artifact.' },
        { add: 'Orzhov Signet', cut: 'Barbarian Class', why: 'Low impact.' },
        { add: 'Burnished Hart', cut: 'Lightning Greaves', why: 'Ramp over haste.' },
      ]),
      req
    );
    expect(out.tweaks).toEqual([
      { add: 'Burnished Hart', cut: 'Lightning Greaves', why: 'Ramp over haste.' },
    ]);
    expect(out.protectedCuts).toEqual(['Celebr-8000', 'Barbarian Class']);
    expect(out.rejected).toEqual([]);
    // Without an inventory nothing is protected — old clients keep working.
    expect(
      parseRefineOutput(
        reply('Prose.', [{ add: 'Boros Signet', cut: 'Celebr-8000', why: 'Slow artifact.' }]),
        { ...req, analysis: {} }
      ).tweaks
    ).toHaveLength(1);
  });

  it('never lets the commander be cut', () => {
    const out = parseRefineOutput(
      reply('Prose.', [{ add: 'Boros Signet', cut: 'Kaalia of the Vast', why: 'Too slow.' }]),
      REQ
    );
    expect(out.tweaks).toEqual([]);
  });

  it('accepts a case-slipped name but resolves it to the pool spelling', () => {
    const out = parseRefineOutput(
      reply('Prose.', [{ add: 'boros signet', cut: 'sol ring', why: 'A deliberate downgrade.' }]),
      REQ
    );
    expect(out.tweaks[0]).toMatchObject({ add: 'Boros Signet', cut: 'Sol Ring' });
  });

  it('rejects a no-op: adding a card the deck already runs', () => {
    const withDup = { ...REQ, pool: [...REQ.pool, card('Sol Ring')] };
    const out = parseRefineOutput(
      reply('Prose.', [{ add: 'Sol Ring', cut: 'Lightning Greaves', why: 'More ramp.' }]),
      withDup
    );
    expect(out.tweaks).toEqual([]);
  });

  it('refuses to spend one cut twice, or add one card twice', () => {
    const out = parseRefineOutput(
      reply('Prose.', [
        { add: 'Boros Signet', cut: 'Lightning Greaves', why: 'Ramp over haste.' },
        { add: 'Orzhov Signet', cut: 'Lightning Greaves', why: 'Ramp over haste again.' },
        { add: 'Boros Signet', cut: null, why: 'And once more.' },
      ]),
      REQ
    );
    expect(out.tweaks).toHaveLength(1);
    expect(out.tweaks[0].add).toBe('Boros Signet');
  });

  it(`caps at ${MAX_TWEAKS} however many the model returns`, () => {
    const pool = Array.from({ length: 9 }, (_, i) => card(`Filler ${i}`));
    const out = parseRefineOutput(
      reply(
        'Prose.',
        pool.map((c) => ({ add: c.name, cut: null, why: 'A perfectly good reason.' }))
      ),
      { ...REQ, pool }
    );
    expect(out.tweaks).toHaveLength(MAX_TWEAKS);
  });

  it('drops an entry with no reason — an unexplained swap is not a suggestion', () => {
    const out = parseRefineOutput(
      reply('Prose.', [
        { add: 'Boros Signet', cut: null, why: '   ' },
        { add: 'Orzhov Signet', cut: null, why: 'Fixes your heaviest colour pair.' },
      ]),
      REQ
    );
    expect(out.tweaks.map((t) => t.add)).toEqual(['Orzhov Signet']);
  });

  it('keeps the prose when the JSON tail is malformed', () => {
    // A broken tail costs the tweaks, never the strategy read.
    const out = parseRefineOutput(`Your deck is fine.\n\n${TWEAKS_DELIMITER}\n[{oops`, REQ);
    expect(out.strategy).toBe('Your deck is fine.');
    expect(out.tweaks).toEqual([]);
  });

  it('handles a reply with no delimiter at all as pure prose', () => {
    const out = parseRefineOutput('Just the prose, no tail.', REQ);
    expect(out.strategy).toBe('Just the prose, no tail.');
    expect(out.tweaks).toEqual([]);
  });

  it('digs the array out of a code fence', () => {
    const out = parseRefineOutput(
      `Prose.\n\n${TWEAKS_DELIMITER}\n\`\`\`json\n[{"add":"Burnished Hart","cut":null,"why":"Fetches lands and fixes."}]\n\`\`\``,
      REQ
    );
    expect(out.tweaks.map((t) => t.add)).toEqual(['Burnished Hart']);
  });

  it('an empty array is a valid, meaningful answer', () => {
    const out = parseRefineOutput(reply('This deck is already coherent.', []), REQ);
    expect(out.strategy).toBe('This deck is already coherent.');
    expect(out.tweaks).toEqual([]);
  });
});

describe('suggestedAsDeck — the strategy describes the deck as it stands (v7)', () => {
  // From a real Haiku 5.5 fixture-8 run: "Sol Ring, Mind Stone and the other
  // ramp pieces" where Mind Stone was only an engine suggestion.
  it('flags a pool or looked-up card the strategy names, and only those', () => {
    const strategy =
      'Your Sol Ring and Boros Signet ramp into Kaalia, and Burnished Hart smooths the curve.';
    expect(suggestedAsDeck(strategy, REQ, [{ name: 'Burnished Hart' }])).toEqual([
      'Boros Signet',
      'Burnished Hart',
    ]);
  });

  it('ignores deck cards, the commander, and partial-word matches', () => {
    const req = { ...REQ, pool: [card('Sol'), card('Orzhov Signet')] };
    expect(suggestedAsDeck('Kaalia and Sol Ring carry the deck.', req, undefined)).toEqual([]);
  });
});

describe('hashRefineInput', () => {
  it('is stable under reordering of deck and pool', () => {
    const flipped: RefineRequest = {
      ...REQ,
      cards: [...REQ.cards].reverse(),
      pool: [...REQ.pool].reverse(),
    };
    expect(hashRefineInput(REQ)).toBe(hashRefineInput(flipped));
  });

  it('changes when the POOL changes — a different pool is a different question', () => {
    const other = { ...REQ, pool: [...REQ.pool, card('Fellwar Stone')] };
    expect(hashRefineInput(REQ)).not.toBe(hashRefineInput(other));
  });

  it('changes when owned-only flips, since the answer must differ', () => {
    expect(hashRefineInput(REQ)).not.toBe(hashRefineInput({ ...REQ, ownedOnly: true }));
  });
});

describe('parseRefineRequest', () => {
  const body = () => ({
    deckId: 'd1',
    commander: 'Kaalia of the Vast',
    cards: [{ name: 'Sol Ring', oracleId: 'o', qty: 1 }],
    pool: [{ name: 'Boros Signet', oracleId: 'o', qty: 1 }],
    analysis: {},
  });

  it('derives ownedOnly from the scope, honoring the legacy boolean (T112)', () => {
    const body = {
      deckId: 'd1',
      commander: 'Kaalia of the Vast',
      cards: [card('Sol Ring')],
      pool: [],
      analysis: {},
    };
    const legacy = parseRefineRequest({ ...body, ownedOnly: true });
    expect(legacy.ok && legacy.value).toMatchObject({ scope: 'owned', ownedOnly: true });
    const uncommitted = parseRefineRequest({ ...body, scope: 'uncommitted' });
    expect(uncommitted.ok && uncommitted.value).toMatchObject({
      scope: 'uncommitted',
      ownedOnly: true,
    });
    // An owned reading keeps the key it was written under; uncommitted is a
    // different question.
    const owned = { ...REQ, scope: 'owned' as const, ownedOnly: true };
    expect(hashRefineInput(owned)).toBe(hashRefineInput({ ...owned, scope: undefined as never }));
    expect(hashRefineInput({ ...owned, scope: 'uncommitted' })).not.toBe(hashRefineInput(owned));
    expect(buildRefineMessage({ ...owned, scope: 'uncommitted' }, [])).toMatch(
      /OWNED ONLY .*not already in another of their decks/
    );
  });

  it('budget is a price scope, not a collection one: ownedOnly stays false, its own key', () => {
    const budget = parseRefineRequest({
      deckId: 'd1',
      commander: 'Kaalia of the Vast',
      cards: [card('Sol Ring')],
      pool: [],
      analysis: {},
      scope: 'budget',
    });
    expect(budget.ok && budget.value).toMatchObject({ scope: 'budget', ownedOnly: false });
    // `any` readings keep their key; budget is a different question.
    expect(hashRefineInput(REQ)).toBe(hashRefineInput({ ...REQ, scope: undefined as never }));
    expect(hashRefineInput({ ...REQ, scope: 'budget' })).not.toBe(hashRefineInput(REQ));
    const msg = buildRefineMessage({ ...REQ, scope: 'budget' }, []);
    expect(msg).toMatch(/ENGINE SUGGESTIONS — BUDGET .*under \$5/);
    expect(msg).not.toMatch(/OWNED ONLY/);
    // EUR: its own key under budget only, and the header follows the currency.
    const eurBudget = { ...REQ, scope: 'budget' as const, currency: 'eur' as const };
    expect(hashRefineInput(eurBudget)).not.toBe(hashRefineInput({ ...REQ, scope: 'budget' }));
    expect(hashRefineInput({ ...REQ, currency: 'eur' })).toBe(hashRefineInput(REQ));
    expect(buildRefineMessage(eurBudget, [])).toMatch(/BUDGET .*under €5/);
  });

  it("cards the player doesn't own: its own key and its own pool header", () => {
    const unowned = { ...REQ, scope: 'unowned' as const };
    expect(hashRefineInput(unowned)).not.toBe(hashRefineInput(REQ));
    const msg = buildRefineMessage(unowned, []);
    expect(msg).toMatch(/ENGINE SUGGESTIONS — NOT OWNED/);
    expect(msg).not.toMatch(/OWNED ONLY/);
  });

  it('accepts a well-formed body and defaults ownedOnly to false', () => {
    const res = parseRefineRequest(body());
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value.ownedOnly).toBe(false);
  });

  it('accepts an empty pool — nothing to offer is a valid state', () => {
    const res = parseRefineRequest({ ...body(), pool: [] });
    expect(res.ok).toBe(true);
  });

  it.each([
    ['missing deckId', { deckId: '' }],
    ['blank commander', { commander: '  ' }],
    ['no cards', { cards: [] }],
    ['pool that is not an array', { pool: 'nope' }],
    ['a card with a bad qty', { cards: [{ name: 'x', oracleId: 'o', qty: 0 }] }],
    ['analysis that is an array', { analysis: [] }],
  ])('rejects %s', (_label, override) => {
    expect(parseRefineRequest({ ...body(), ...override }).ok).toBe(false);
  });
});

describe('buildRefineMessage', () => {
  it('labels the pool as owned-only so the prompt rule can bind', () => {
    const msg = buildRefineMessage({ ...REQ, ownedOnly: true }, []);
    expect(msg).toContain('OWNED ONLY');
    expect(msg).toContain('Boros Signet');
  });

  it('points an empty engine list at the search tool instead of at silence', () => {
    // Several coach lanes need live network calls and soft-fail to nothing, so
    // an empty list is routine — it must not read as "this deck needs no work".
    const msg = buildRefineMessage({ ...REQ, pool: [] }, []);
    expect(msg).toContain('lookup_cards');
    expect(msg).not.toContain('propose nothing');
  });
});

describe('parseRefineOutput — candidates the model looked up (v4)', () => {
  it('still rejects an unknown name when no resolver is supplied', () => {
    const out = parseRefineOutput(
      reply('Prose.', [{ add: 'Smothering Tithe', cut: 'Sol Ring', why: 'Taxes.' }]),
      REQ
    );
    expect(out.tweaks).toEqual([]);
    expect(out.rejected).toEqual(['Smothering Tithe']);
  });

  it('accepts an off-pool card the resolver vouches for', () => {
    const out = parseRefineOutput(
      reply('Prose.', [{ add: 'Smothering Tithe', cut: 'Sol Ring', why: 'Taxes.' }]),
      REQ,
      (name) => (name === 'Smothering Tithe' ? 'Smothering Tithe' : null)
    );
    expect(out.tweaks).toEqual([{ add: 'Smothering Tithe', cut: 'Sol Ring', why: 'Taxes.' }]);
    expect(out.rejected).toEqual([]);
  });

  it('still rejects what the resolver refuses', () => {
    const out = parseRefineOutput(
      reply('Prose.', [{ add: 'Black Lotus', cut: 'Sol Ring', why: 'Fast.' }]),
      REQ,
      () => null
    );
    expect(out.tweaks).toEqual([]);
    expect(out.rejected).toEqual(['Black Lotus']);
  });

  it('prefers the pool spelling over the resolver — engine evidence wins', () => {
    const resolver = () => 'SOMETHING ELSE';
    const out = parseRefineOutput(
      reply('Prose.', [{ add: 'boros signet', cut: null, why: 'Fixing.' }]),
      REQ,
      resolver
    );
    expect(out.tweaks[0].add).toBe('Boros Signet');
  });

  it('takes the resolver canonical spelling, so the apply path gets a real name', () => {
    const out = parseRefineOutput(
      reply('Prose.', [{ add: 'smothering tithe', cut: null, why: 'Taxes.' }]),
      REQ,
      () => 'Smothering Tithe'
    );
    expect(out.tweaks[0].add).toBe('Smothering Tithe');
  });
});

describe('parseRefineOutput — the research narration never reaches the reader', () => {
  it('drops everything before the strategy marker', () => {
    const raw = `I should look for ramp first.\n${STRATEGY_MARK}\nYour deck cheats fatties in.\n\n${TWEAKS_DELIMITER}\n[]`;
    const out = parseRefineOutput(raw, REQ);
    expect(out.strategy).toBe('Your deck cheats fatties in.');
    expect(out.strategy).not.toMatch(/look for ramp/);
    expect(out.strategy).not.toContain(STRATEGY_MARK);
  });

  it('reads a reply with no marker unchanged — cached v3 rows still render', () => {
    const out = parseRefineOutput(reply('Your deck cheats fatties in.', []), REQ);
    expect(out.strategy).toBe('Your deck cheats fatties in.');
  });
});

describe('deck format on the AI request schemas (E612)', () => {
  it('keys the refine hash by a non-commander format only', () => {
    expect(hashRefineInput({ ...REQ, format: 'brawl' })).not.toBe(hashRefineInput(REQ));
    expect(hashRefineInput({ ...REQ, format: 'commander' })).toBe(hashRefineInput(REQ));
  });

  const base = {
    deckId: 'd1',
    commander: 'Kaalia of the Vast',
    cards: [{ name: 'Sol Ring', oracleId: 'o', qty: 1 }],
    pool: [],
    analysis: {},
  };

  it('defaults to commander, accepts a known format, rejects an unknown one', () => {
    for (const parse of [parseRefineRequest, parseDeckReviewRequest]) {
      const none = parse(base);
      expect(none.ok && none.value.format).toBe('commander');
      const brawl = parse({ ...base, format: 'brawl' });
      expect(brawl.ok && brawl.value.format).toBe('brawl');
      expect(parse({ ...base, format: 'duel-commander' }).ok).toBe(false);
      expect(parse({ ...base, format: 5 }).ok).toBe(false);
    }
  });
});

describe('withTweaks — the stored row replays the checked lines', () => {
  it('replaces only the tail, and the result parses back to the new list', () => {
    const raw = `thinking
${STRATEGY_MARK}
${reply('Your deck ramps.', [
  { add: 'Boros Signet', cut: 'Sol Ring', why: 'Wrong.' },
  { add: 'Orzhov Signet', cut: null, why: 'Also wrong.' },
])}`;
    const checked = [{ add: 'Boros Signet', cut: 'Sol Ring', why: 'Fixes both colors.' }];
    const stored = withTweaks(raw, checked);
    expect(
      stored.startsWith(`thinking
${STRATEGY_MARK}
Your deck ramps.`)
    ).toBe(true);
    expect(parseRefineOutput(stored, REQ)).toMatchObject({
      strategy: 'Your deck ramps.',
      tweaks: checked,
    });
  });

  it('leaves a reply with no tail alone', () => {
    expect(withTweaks('Just prose.', [])).toBe('Just prose.');
  });

  it('rebuilds the reply around checked prose, so a replay serves only what passed (E1029)', () => {
    const raw = `thinking
${STRATEGY_MARK}
${reply("Your deck burns. Lands and Zo-Zu's trigger turn each land drop into damage.", [])}`;
    const stored = withTweaks(raw, [], 'Your deck burns.');
    expect(stored).not.toContain('thinking');
    expect(parseRefineOutput(stored, REQ)).toMatchObject({
      strategy: 'Your deck burns.',
      tweaks: [],
    });
    // A truncated reply with no tail still stores as a whole reply.
    expect(parseRefineOutput(withTweaks('Cut off', [], 'Cut off'), REQ).strategy).toBe('Cut off');
  });
});

describe('hashRefineInput — the check is part of the key', () => {
  it('is stable for the same request', () => {
    expect(hashRefineInput(REQ)).toBe(hashRefineInput({ ...REQ }));
  });
});

describe('refine prompt v8 (E1028)', () => {
  it('tells the model to search each gap before it picks a card', () => {
    // v7 left searching for when the engine list "does not cover" a gap, and
    // Haiku 5.5 made 1 lookup in 36 live runs. Rewording the condition didn't
    // move it (0 in 9); only searching FIRST did (8 in 40).
    expect(DECK_REFINE_SYSTEM_PROMPT).toMatch(
      /Call lookup_cards for each effect you named, before you pick/
    );
  });

  it('names only roles lookup_cards actually offers', () => {
    // The prompt points at the role filter by example; a role it names that the
    // tool does not offer would be answered "not a role this search knows".
    const named = /\(([a-z-]+),\s+([a-z-]+),\s+([a-z-]+) and so on\)/.exec(
      DECK_REFINE_SYSTEM_PROMPT
    );
    expect(named).not.toBeNull();
    for (const role of named!.slice(1)) expect(LOOKUP_ROLES).toContain(role);
  });
});
