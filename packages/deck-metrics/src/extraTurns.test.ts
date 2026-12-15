import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { isExtraTurnFloor, type TagLookup } from './index';

// Real oracle text for every card in the extra-turn tag (54 of its 59; the rest
// are not in the oracle bulk: Time Walk, Time Vault, and three unsets).
const { cards } = JSON.parse(
  fs.readFileSync(
    new URL('../calibration/fixtures/extra-turn-oracle.json', import.meta.url),
    'utf8'
  )
) as { cards: { name: string; typeLine: string; oracleText: string }[] };

const tagged = new Set(cards.map((c) => c.name));
const tags = {
  hasTag: () => false,
  getCardRole: () => null,
  isMassLandDenial: () => false,
  isExtraTurn: (name: string) => tagged.has(name),
} as unknown as TagLookup;
const counted = (name: string) => isExtraTurnFloor(name, tags);
const text = (name: string) => cards.find((c) => c.name === name)!.oracleText;

describe('isExtraTurnFloor (E1153)', () => {
  it('leaves out every planeswalker whose extra turn is a loyalty ability', () => {
    const walkers = cards.filter((c) => /Planeswalker/.test(c.typeLine));
    expect(walkers.map((c) => c.name).sort()).toEqual([
      'Mu Yanling',
      'Ral Zarek',
      'Teferi, Master of Time',
      'Teferi, Timebender',
    ]);
    for (const c of walkers) {
      expect(c.oracleText).toMatch(/^[−-]\d+: [^\n]*extra turn/m);
      expect(counted(c.name)).toBe(false);
    }
    expect(text('Ichormoon Gauntlet')).toMatch(/Planeswalkers you control have .*Take an extra/);
    expect(counted('Ichormoon Gauntlet')).toBe(false);
  });

  it('leaves out a card whose extra turn goes to an opponent', () => {
    for (const [name, oracle] of [
      ['Emrakul, the Promised End', /that player takes an extra turn/],
      ['Eon Frolicker', /target opponent takes an extra turn/],
      ['Perch Protection', /Gift an extra turn/],
      ['Timesifter', /The player who exiled the card .* takes an extra turn/],
    ] as const) {
      expect(text(name)).toMatch(oracle);
      expect(counted(name)).toBe(false);
    }
  });

  it('leaves out a card that skips a turn to take one, or takes one only by chance', () => {
    expect(text('Wormfang Manta')).toMatch(/you skip your next turn/);
    expect(text('Magosi, the Waterveil')).toMatch(/Skip your next turn/);
    expect(text("Ugin's Nexus")).toMatch(/would begin an extra turn, that player skips/);
    expect(text('Second Chance')).toMatch(/if you have 5 or less life/);
    expect(text('Seedtime')).toMatch(/if an opponent cast a blue spell/);
    expect(text('Search the City')).toMatch(/no cards exiled with this enchantment/);
    expect(text('Ultimecia, Time Sorceress // Ultimecia, Omnipotent')).toMatch(
      /pay \{4\}\{U\}\{U\}\{B\}\{B\}/
    );
    for (const name of [
      'Wormfang Manta',
      'Magosi, the Waterveil',
      "Ugin's Nexus",
      'Second Chance',
      'Seedtime',
      'Search the City',
      'Ultimecia, Time Sorceress // Ultimecia, Omnipotent',
    ])
      expect(counted(name)).toBe(false);
  });

  it('counts the spells and permanents that give their controller an extra turn', () => {
    for (const name of [
      'Time Warp',
      'Temporal Manipulation',
      'Nexus of Fate',
      'Expropriate',
      "Karn's Temporal Sundering",
      'Emrakul, the Aeons Torn',
      'Medomai the Ageless',
      'Sage of Hours',
      'Final Fortune',
      'Twice Upon a Time // Unlikely Meeting',
    ]) {
      expect(text(name)).toMatch(/[Tt]akes? (an|two) extra turns?/);
      expect(counted(name)).toBe(true);
    }
    // 54 tagged cards in the fixture, 16 of them left out.
    expect(cards.filter((c) => counted(c.name))).toHaveLength(38);
  });

  it('is false for a card the tag does not list', () => {
    expect(counted('Sol Ring')).toBe(false);
  });
});
