// Pins the churn arithmetic of gen-stability-lib.mjs on a hand-built pair of dumps.
import { describe, expect, it } from 'vitest';
import {
  cardPhase,
  deckChurn,
  firstDivergence,
  netStapleLosses,
  finalNames,
  marginRead,
  preLateNames,
  roleRankRegret,
  searchDivergence,
  stapleLosses,
} from './gen-stability-lib.mjs';

const card = (name, incl) => ({ name, edhrec_inclusion: incl });
const dump = (names, report = {}, extra = {}) => ({
  decklist: { creatures: names.map(([n, i]) => card(n, i)) },
  buildReport: report,
  ...extra,
});

const ref = dump(
  [
    ['Mana Drain', 60],
    ['Sol Ring', 90],
    ['Filler', 5],
  ],
  { wholeDeckSearchSwaps: [{ cut: 'Old', added: 'Mana Drain' }] }
);
const run = dump(
  [
    ['Sol Ring', 90],
    ['Filler', 5],
    ['Anticipate', 36],
  ],
  { surplusConversions: [{ cut: 'Mana Drain', added: 'Anticipate' }] }
);

describe('deckChurn', () => {
  it('counts the cards that left, the staples among them, and names the pass', () => {
    const c = deckChurn(ref, run);
    expect(c.changed).toBe(1);
    expect(c.dropped).toEqual([{ name: 'Mana Drain', incl: 60, why: 'surplus cut it' }]);
    expect(c.gained).toEqual([{ name: 'Anticipate', incl: 36, why: 'surplus added it' }]);
    expect(c.staplesLost.map((s) => s.name)).toEqual(['Mana Drain']);
  });

  it('reads an identical rerun as zero churn', () => {
    const c = deckChurn(ref, ref);
    expect(c.changed).toBe(0);
    expect(c.staplesLost).toEqual([]);
  });

  it('says earlier when no late pass touched the card', () => {
    const a = dump([
      ['A', 50],
      ['B', 50],
    ]);
    const b = dump([
      ['A', 50],
      ['C', 50],
    ]);
    const c = deckChurn(a, b);
    expect(c.dropped[0].why).toBe('earlier');
    expect(c.gained[0].why).toBe('earlier');
    expect(c.preLateChanged).toBe(1);
  });
});

describe('late-pass reads', () => {
  it('undoes the passes last first to get the deck before them', () => {
    expect([...preLateNames(ref)].sort()).toEqual(['Filler', 'Old', 'Sol Ring']);
  });

  it('flags a late cut of a 40%+ card for a less-played one', () => {
    const d = dump(
      [['Anticipate', 36]],
      { surplusConversions: [{ cut: 'Mana Drain', added: 'Anticipate' }] },
      {
        swapInclusion: { 'Mana Drain': 60 },
      }
    );
    expect(stapleLosses(d).map((s) => s.cut)).toEqual(['Mana Drain']);
    expect([...finalNames(d)]).toEqual(['Anticipate']);
  });

  it('counts search swaps near MIN_GAIN', () => {
    const d = dump(
      [],
      {},
      {
        searchTrace: {
          swaps: [
            { kind: 'improve', delta: 0.35 },
            { kind: 'improve', delta: 1.4 },
          ],
          undone: [],
          stoppedBy: 'local-optimum',
        },
      }
    );
    expect(marginRead(d).nearMargin).toBe(1);
    expect(marginRead(dump([]))).toBeNull();
  });
});

describe('searchDivergence', () => {
  const trace = (swaps) => ({ searchTrace: { swaps, stoppedBy: 'max-swaps' }, decklist: {} });
  const sw = (out, inn) => ({ out: [out], in: [inn], kind: 'improve', delta: 1 });
  it('finds the first swap where two searches part', () => {
    const a = trace([sw('A', 'B'), sw('C', 'D')]);
    const b = trace([sw('A', 'B'), sw('C', 'E')]);
    expect(searchDivergence(a, b)).toMatchObject({
      both: 1,
      firstDivergence: 1,
      refOnly: ['C>D'],
      runOnly: ['C>E'],
    });
    expect(searchDivergence(a, { decklist: {} })).toBeNull();
  });
});

describe('phase attribution', () => {
  const snap = (phase, names) => ({ phase, names });
  const traced = (trace) => ({ decklist: {}, phaseTrace: trace });
  const a = traced([
    snap('pick', ['X', 'Y']),
    snap('smart-trim', ['X', 'Y']),
    snap('fixup', ['X', 'Z']),
    snap('bracket', ['X', 'Z']),
    snap('bracket', ['X', 'Z']),
  ]);
  const b = traced([
    snap('pick', ['X', 'Y']),
    snap('smart-trim', ['X', 'W']),
    snap('fixup', ['X', 'W']),
    snap('bracket', ['X', 'W']),
    snap('bracket', ['X', 'W']),
  ]);

  it('names the first phase after which two decks differ', () => {
    expect(firstDivergence(a, b)).toBe('smart-trim');
    expect(firstDivergence(a, a)).toBeNull();
    expect(firstDivergence({ decklist: {} }, b)).toBeNull();
  });

  it('says which phase cut a card from one run, or seated it in the other', () => {
    // Z is in a's final deck; b never held it, so a seated it in fixup.
    expect(cardPhase('Z', a, b, 'dropped')).toBe('ref seat:fixup');
    // With b as the reference, Y is in a's run only: b held it at pick and smart-trim cut it.
    expect(cardPhase('Y', b, a, 'gained')).toBe('ref cut:smart-trim');
    expect(cardPhase('W', a, b, 'gained')).toBe('seat:smart-trim');
    expect(cardPhase('Z', { decklist: {} }, b, 'dropped')).toBeNull();
  });

  it('suffixes a phase that runs twice', () => {
    const c = traced([snap('pick', ['A']), snap('bracket', ['A']), snap('bracket', ['A', 'B'])]);
    const d = traced([snap('pick', ['A']), snap('bracket', ['A']), snap('bracket', ['A'])]);
    expect(firstDivergence(c, d)).toBe('bracket#2');
  });
});

describe('netStapleLosses', () => {
  const st = (name, incl) => ({ name, incl });
  const gain = (incl) => ({ name: `g${incl}`, incl });

  it('does not count a staple that left for a card played as often', () => {
    const dropped = [st('Oblivion Sower', 55.5), st('Solemn Simulacrum', 50.8)];
    expect(netStapleLosses(dropped, [gain(56.7), gain(70.9)])).toEqual([]);
  });

  it('matches each gained card once, and counts a figureless gain as no match', () => {
    const dropped = [st('A', 60), st('B', 45)];
    expect(netStapleLosses(dropped, [gain(61)]).map((s) => s.name)).toEqual(['B']);
    expect(netStapleLosses([st('Breeding Pool', 40.9)], [gain(null)]).length).toBe(1);
  });
});

describe('roleRankRegret', () => {
  const cand = (name, role, inclusion, primaryType, typeLine = primaryType) => ({
    name,
    role,
    inclusion,
    synergy: 0,
    theme: false,
    isNew: false,
    primaryType,
    typeLine,
  });
  const pass = (type, candidates, picked) => ({
    type,
    target: picked.length,
    candidates,
    picked: picked.map((name) => ({
      name,
      role: candidates.find((c) => c.name === name)?.role ?? null,
    })),
  });

  it('counts a seated card the role had a better candidate for, and says when a later pass held it', () => {
    const weak = cand('Weak Remover', 'removal', 6, 'Creature');
    const best = cand('Best Removal', 'removal', 38, 'Instant');
    const good = cand('Good Removal', 'removal', 30, 'Instant');
    const dump = {
      pickTrace: [
        pass('Creature', [weak], ['Weak Remover']),
        pass('Instant', [best, good], ['Good Removal']),
      ],
    };
    const r = roleRankRegret(dump);
    expect(r.misses).toBe(1);
    expect(r.crossPass).toBe(1);
    expect(r.roles.removal.misses[0]).toMatchObject({
      leftOut: 'Best Removal',
      seated: 'Weak Remover',
      crossPass: true,
    });
  });

  it('is zero when the passes seated the best candidates, and null without a trace', () => {
    const a = cand('A', 'ramp', 50, 'Artifact');
    const b = cand('B', 'ramp', 10, 'Creature');
    const dump = { pickTrace: [pass('Creature', [b], []), pass('Artifact', [a], ['A'])] };
    expect(roleRankRegret(dump)).toMatchObject({ misses: 0, crossPass: 0 });
    expect(roleRankRegret({ decklist: {} })).toBeNull();
  });

  it('places an Unknown row in the pass its real type belongs to', () => {
    // An untyped row sits in every pool; only the artifact pass can pick it.
    const rock = cand('Rock', 'ramp', 40, 'Unknown', 'Artifact');
    const dork = cand('Dork', 'ramp', 10, 'Creature');
    const dump = {
      pickTrace: [pass('Creature', [rock, dork], ['Dork']), pass('Artifact', [rock], [])],
    };
    expect(roleRankRegret(dump).roles.ramp.misses[0]).toMatchObject({
      leftOut: 'Rock',
      leftOutPass: 'Artifact',
      seated: 'Dork',
      crossPass: true,
    });
  });
});
