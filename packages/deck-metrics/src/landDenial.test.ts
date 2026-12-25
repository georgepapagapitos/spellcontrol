import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { estimateBracket, isMassLandDenialFloor, type TagLookup } from './index';

type Card = { name: string; oracleText: string };
const fixture = JSON.parse(
  fs.readFileSync(
    new URL('../calibration/fixtures/land-denial-oracle.json', import.meta.url),
    'utf8'
  )
) as { notLandDenial: Card[]; untagged: Card[]; landDenial: Card[] };

// The upstream tag as it stands: it lists the false positives and the controls,
// and misses the `untagged` cards.
const tagged = new Set([...fixture.notLandDenial, ...fixture.landDenial].map((c) => c.name));
const tags: TagLookup = {
  hasTag: () => false,
  getCardRole: () => null,
  isExtraTurn: () => false,
  isMassLandDenial: (name) => tagged.has(name),
};

const text = (cards: Card[], name: string) => cards.find((c) => c.name === name)!.oracleText;
const floors = (name: string) =>
  estimateBracket([name], undefined, 3, undefined, undefined, new Set(), tags).hardFloors;

describe('mass land denial set (E1239)', () => {
  it.each(fixture.notLandDenial.map((c) => c.name))('does not floor on %s', (name) => {
    expect(isMassLandDenialFloor(name, tags)).toBe(false);
    expect(floors(name)).toEqual([]);
  });

  it.each([...fixture.untagged, ...fixture.landDenial].map((c) => c.name))(
    'floors at 5 on %s',
    (name) => {
      expect(floors(name)).toEqual([
        expect.objectContaining({ bracket: 5, reason: `Mass land denial (${name})` }),
      ]);
    }
  );

  it('leaves out a card that lets the player keep every land', () => {
    for (const name of ['Pox Plague', 'Spelltithe Enforcer', 'Curse of the Cabal']) {
      expect(text(fixture.notLandDenial, name)).toMatch(/permanents? [^.]*of their choice/);
      expect(text(fixture.notLandDenial, name)).not.toMatch(/\bland/i);
    }
  });

  it('adds only cards whose text takes every land or all but a few', () => {
    expect(text(fixture.untagged, 'Destructive Force')).toMatch(/sacrifices five lands/);
    expect(text(fixture.untagged, 'Sway of the Stars')).toMatch(/all permanents they own/);
  });
});
