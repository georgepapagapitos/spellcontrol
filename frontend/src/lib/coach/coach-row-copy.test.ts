import { describe, expect, it } from 'vitest';
import { rowFacts, rowReason } from './coach-row-copy';
import type { Change } from './deck-change';

const change = (over: Partial<Change>): Change => ({
  id: 'x',
  type: 'add',
  lane: 'fill-gaps',
  name: 'Seedborn Muse',
  ...over,
});
const texts = (c: Change) => rowFacts(c, { commander: 'Lathril' }).map((f) => f.text);

describe('rowReason says only what the change holds, in plain words', () => {
  it('reads lift as who it is played with, two names at most', () => {
    expect(
      rowReason(change({ liftedBy: ['Beast Whisperer', 'Canopy Tactician', 'Lathril, Blade'] }))
    ).toBe('Often played with Beast Whisperer and Canopy Tactician.');
  });

  it('keeps a full name when the short one would read as the commander', () => {
    const ctx = { commanders: ['Shelob, Dread Weaver'] };
    const c = change({ liftedBy: ['Shelob, Dread Weaver', 'Shelob, Child of Ungoliant'] });
    expect(rowReason(c, ctx)).toBe('Often played with Shelob, Child of Ungoliant.');
    // Nothing but the commander: the play rate already says it.
    expect(rowReason({ ...c, liftedBy: ['Shelob, Dread Weaver'] }, ctx)).toBe('');
    // A known role is plainer than who it is played with.
    expect(rowReason({ ...c, role: 'ramp' }, ctx)).toBe('Adds ramp.');
  });

  it('names one card when two full names would run together', () => {
    expect(rowReason(change({ liftedBy: ['Jace, the Mind Sculptor', 'Jace, Ingenious'] }))).toBe(
      'Often played with Jace, the Mind Sculptor.'
    );
  });

  it('says what a land adds and, for a basic, what it keeps', () => {
    const land = change({
      type: 'swap',
      lane: 'lands',
      inName: 'Forest',
      landColors: { adds: ['black'], short: [] },
    });
    expect(rowReason(land)).toBe('Replaces a Forest. Adds black and keeps green.');
    expect(rowReason({ ...land, inName: 'Command Tower' })).toBe(
      'Replaces Command Tower. Adds black.'
    );
    // No color to report: what it replaces, never "a better land".
    expect(rowReason({ ...land, inName: 'Path of Ancestry', landColors: undefined })).toBe(
      'Replaces Path of Ancestry.'
    );
  });

  it('promises no color from a land that only borrows them', () => {
    const orchard = change({
      type: 'swap',
      lane: 'lands',
      inName: 'Forest',
      landColors: { adds: ['black'], short: [] },
      card: {
        oracle_text:
          '{T}: Add one mana of any color that a land an opponent controls could produce.',
      } as Change['card'],
    });
    expect(rowReason(orchard)).toBe('Replaces a Forest.');
  });

  it('says how a cheaper card compares', () => {
    const c = change({ type: 'swap', lane: 'budget', inName: 'Sol Ring', confidence: 'drop-in' });
    expect(rowReason(c)).toBe('Cheaper than Sol Ring.');
    // A "sidegrade" from a mana value gap alone is not played less.
    const side = { ...c, confidence: 'sidegrade', inclusion: 30, outInclusion: 30 };
    expect(rowReason(side)).toBe('Cheaper than Sol Ring.');
    expect(rowReason({ ...side, outInclusion: undefined })).toBe('Cheaper than Sol Ring.');
    expect(rowReason({ ...side, outInclusion: 45 })).toBe('Cheaper than Sol Ring. Played less.');
  });

  it('states a measured fact about a cut, or nothing', () => {
    const cut = (group: string, reason: string, over: Partial<Change> = {}) =>
      rowReason(change({ type: 'cut', lane: 'upgrade', group, reason, ...over }), {
        roleCounts: { boardwipe: 6 },
        landCount: 38,
        copies: new Map([['Forest', 12]]),
      });
    expect(cut('excess:boardwipe', 'Excess Board wipes', { role: 'boardwipe' })).toBe(
      'One of 6 board wipes.'
    );
    expect(cut('excess:ramp', 'Excess Ramp', { role: 'ramp' })).toBe('');
    expect(cut('excess-land', 'Excess land')).toBe('One of 38 lands.');
    expect(cut('oversupplied-basic', 'Too many green basics', { name: 'Forest' })).toBe(
      'One of 12 Forests.'
    );
    expect(cut('curve-fix', 'Curve fix', { cmc: 6 })).toBe('Costs 6 mana.');
    expect(cut('low-synergy', 'Low synergy')).toBe('');
    expect(cut('low-inclusion', 'Low inclusion')).toBe('');
    expect(cut('low-synergy', "Not on this commander's EDHREC page")).toBe(
      "Not on this commander's EDHREC page."
    );
  });

  // The rule of this tab: measured facts, no grades, rankings or targets.
  it('never grades a card or measures a deck against a target', () => {
    const graded =
      /than the deck|better|too many|staple|common pick|occasional|weak|short on|fits|best|step down/i;
    const lanes = ['fill-gaps', 'upgrade', 'budget', 'lands', 'collection'] as const;
    const groups = [
      'excess:ramp',
      'excess-land',
      'low-synergy',
      'low-inclusion',
      'curve-fix',
      'off-package',
      'theme',
      'synergy',
      'color-fix',
      'color-rebalance',
      'curve:late',
    ];
    for (const lane of lanes)
      for (const group of groups)
        for (const type of ['add', 'cut', 'swap'] as const) {
          const line = rowReason(
            change({ lane, group, type, inclusion: 55, inName: 'Sol Ring', cmc: 3, reason: group })
          );
          expect(line).not.toMatch(graded);
          if (line) expect(line).toMatch(/[.!?]$/);
        }
  });
});

describe('card draw is said only of a card that draws', () => {
  const draws = (yes?: boolean) => ({ draws: () => yes, roleCounts: { cardDraw: 14 } });
  const add = change({ role: 'cardDraw', liftedBy: [] });
  const cut = change({ type: 'cut', lane: 'upgrade', group: 'excess:cardDraw', role: 'cardDraw' });

  it('says nothing for a searcher, or for a card not read yet', () => {
    for (const ctx of [draws(false), draws(undefined)]) {
      expect(rowReason(add, ctx)).toBe('');
      expect(rowReason(cut, ctx)).toBe('');
    }
    expect(rowReason(add, draws(true))).toBe('Adds card draw.');
    expect(rowReason(cut, draws(true))).toBe('One of 14 card draw cards.');
  });

  it('names a theme in the singular', () => {
    expect(rowReason(change({ axis: 'tokens', group: 'Tokens / go-wide', side: 'payoff' }))).toBe(
      'Pays off your token cards.'
    );
  });
});

describe('rowFacts is one line: the play rate, then what it costs you', () => {
  it('shows the price only for a card you would buy', () => {
    const c = change({ inclusion: 34, deltaPrice: 17.84, ownership: 'unowned' });
    expect(texts(c)).toEqual(['34% of Lathril decks', '$17.84']);
    expect(texts({ ...c, ownership: 'owned' })).toEqual(['34% of Lathril decks', 'You own this']);
    expect(texts({ ...c, ownership: 'in-other-deck' })).toEqual([
      '34% of Lathril decks',
      'In another of your decks',
    ]);
  });

  it('says nothing about a price or a rate it does not have', () => {
    expect(texts(change({ inclusion: 0 }))).toEqual([]);
  });

  it('reads euros in euros, and a saving as a saving', () => {
    expect(texts(change({ deltaPrice: -4, priceCurrency: 'EUR' }))[0]).toMatch(/^Saves .*€/);
  });
});
