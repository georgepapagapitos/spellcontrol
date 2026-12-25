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

  it('keeps the full names when two short names are the same', () => {
    expect(
      rowReason(change({ liftedBy: ['Shelob, Child of Ungoliant', 'Shelob, Dread Weaver'] }))
    ).toBe('Often played with Shelob, Child of Ungoliant and Shelob, Dread Weaver.');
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
    expect(rowReason({ ...land, landColors: { adds: ['black'], short: ['black'] } })).toBe(
      "Replaces a Forest. Adds black, which you're short on."
    );
  });

  it('says how a cheaper card compares', () => {
    const c = change({ type: 'swap', lane: 'budget', inName: 'Sol Ring', confidence: 'drop-in' });
    expect(rowReason(c)).toBe('Cheaper than Sol Ring. Plays much the same.');
  });

  it('drops the analysis shorthand from a cut on its own', () => {
    const cut = (group: string, reason: string, role?: string) =>
      rowReason(change({ type: 'cut', lane: 'upgrade', group, reason, role }));
    expect(cut('excess:boardwipe', 'Excess Board wipes', 'boardwipe')).toBe(
      'More board wipes than the deck needs.'
    );
    expect(cut('off-package', 'Off-package: not played with your key cards')).toBe(
      'Not played with your key cards.'
    );
    expect(cut('low-synergy', "Not on this commander's EDHREC page")).toBe(
      "Not on this commander's EDHREC page"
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
