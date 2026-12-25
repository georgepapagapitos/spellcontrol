import { describe, expect, it } from 'vitest';
import {
  buildBracketMoveFactors,
  buildBudgetSwapFactors,
  buildComboCompletionFactors,
  buildCrossDeckMoveFactors,
  buildCutFactors,
  buildGapAddFactors,
  buildLandUpgradeFactors,
  buildOptimizeFactors,
  buildSwapAlternativeFactors,
  buildSynergyPickFactors,
} from './why-factors';

describe('buildSwapAlternativeFactors', () => {
  it('differentiates owned vs unowned and staple vs fringe', () => {
    const owned = buildSwapAlternativeFactors({ owned: true, inclusion: 78, roleLabel: 'Ramp' });
    const fringe = buildSwapAlternativeFactors({ owned: false, inclusion: 8, roleLabel: 'Ramp' });
    // The two rows must NOT read identically (the bug this replaces: 6× "Ramp staple").
    expect(owned.map((f) => f.text)).not.toEqual(fringe.map((f) => f.text));
    expect(owned[0]).toMatchObject({ tone: 'pro' });
    expect(fringe[0]).toMatchObject({ tone: 'con' });
    expect(owned.some((f) => /staple/.test(f.text))).toBe(true);
    expect(fringe.some((f) => /fringe/.test(f.text))).toBe(true);
  });

  it('only emits a synergy line when positive, and threads the commander name', () => {
    expect(
      buildSwapAlternativeFactors({ owned: true, synergy: 0 }).some((f) => /Synergy/.test(f.text))
    ).toBe(false);
    const f = buildSwapAlternativeFactors({ owned: true, synergy: 0.12, commanderName: 'Atraxa' });
    expect(f.some((x) => /Synergy with Atraxa/.test(x.text))).toBe(true);
  });

  // EDHREC's synergy is a -1..1 fraction (client.ts passes it through), so a
  // real 0.12 must read "+12%". Rounding it bare printed "+0%" on every card.
  it('reads synergy as a fraction: 0.12 is +12%, and a sliver never prints +0%', () => {
    const f = buildSwapAlternativeFactors({ owned: true, synergy: 0.12 });
    expect(f.find((x) => /Synergy/.test(x.text))?.text).toContain('(+12%)');
    const gap = buildGapAddFactors({ inclusion: 40, synergy: 0.31, owned: false });
    expect(gap.find((x) => /Played more/.test(x.text))?.text).toContain('(+31%)');
    const sliver = buildSwapAlternativeFactors({ owned: true, synergy: 0.004 });
    expect(sliver.some((x) => /\+0%/.test(x.text))).toBe(false);
  });
});

describe('buildCutFactors', () => {
  it('leads with a combo-break caution as a con', () => {
    const f = buildCutFactors({
      sameAxis: false,
      sameRole: true,
      roleLabel: 'Ramp',
      sameType: false,
      comboWarning: 'Breaks combo: Thopter Foundry + Sword (infinite tokens)',
    });
    expect(f[0]).toMatchObject({ tone: 'con' });
    expect(f[0].text).toMatch(/Breaks combo/);
  });

  it('frames a like-for-like axis swap as a pro and flags low play-rate as cuttable', () => {
    const f = buildCutFactors({
      sameAxis: true,
      axisLabel: 'Tokens',
      sameRole: false,
      sameType: false,
      inclusion: 9,
    });
    expect(f.some((x) => x.tone === 'pro' && /Tokens engine/.test(x.text))).toBe(true);
    expect(f.some((x) => x.tone === 'pro' && /Lightly played/.test(x.text))).toBe(true);
  });

  it('returns nothing when no signal is present (disclosure then hides)', () => {
    expect(buildCutFactors({ sameAxis: false, sameRole: false, sameType: false })).toEqual([]);
  });
});

describe('buildGapAddFactors', () => {
  it('leads with the role gap and includes lift co-play as package evidence', () => {
    const f = buildGapAddFactors({
      roleLabel: 'Removal',
      inclusion: 62,
      liftedBy: ['Teysa Karlov', 'Pitiless Plunderer'],
      owned: false,
    });
    expect(f[0]).toMatchObject({ tone: 'pro' });
    expect(f[0].text).toMatch(/^Role: Removal\.$/);
    expect(f.some((x) => /Teysa Karlov, Pitiless Plunderer/.test(x.text))).toBe(true);
    expect(f.some((x) => /staple/.test(x.text))).toBe(true);
  });

  it('only emits synergy when positive and owned as a bonus', () => {
    const f = buildGapAddFactors({ inclusion: 10, synergy: -0.03, owned: true });
    expect(f.some((x) => /Played more/.test(x.text))).toBe(false);
    expect(f.some((x) => /Already in your collection/.test(x.text) && x.tone === 'pro')).toBe(true);
    expect(f.some((x) => /fringe/.test(x.text))).toBe(true);
  });

  it('adds the Theme-dial line only when brewFavored is true', () => {
    const notFavored = buildGapAddFactors({ inclusion: 10, owned: false });
    expect(notFavored.some((x) => /though few decks play it/.test(x.text))).toBe(false);

    const favored = buildGapAddFactors({ inclusion: 10, owned: false, brewFavored: true });
    expect(
      favored.some((x) => /though few decks play it/.test(x.text) && x.tone === 'neutral')
    ).toBe(true);
  });
});

describe('buildSynergyPickFactors', () => {
  it('frames payoff vs producer against the axis, in different words', () => {
    const payoff = buildSynergyPickFactors({ axisLabel: 'Tokens', side: 'payoff', inclusion: 12 });
    const producer = buildSynergyPickFactors({ axisLabel: 'Tokens', side: 'producer' });
    expect(payoff[0].text).toMatch(/Pays off your Tokens engine/);
    expect(producer[0].text).toMatch(/Feeds your Tokens payoffs/);
    expect(payoff[0].text).not.toBe(producer[0].text);
  });

  it('owns the off-meta framing when inclusion is unknown, play-rate when known', () => {
    const offMeta = buildSynergyPickFactors({ axisLabel: 'Blink', side: 'payoff' });
    const known = buildSynergyPickFactors({ axisLabel: 'Blink', side: 'payoff', inclusion: 9 });
    expect(offMeta.some((x) => /Under 2% of this commander's decks/.test(x.text))).toBe(true);
    expect(known.some((x) => /9% of similar decks/.test(x.text))).toBe(true);
  });
});

describe('buildOptimizeFactors', () => {
  it('interprets cut categories instead of restating them', () => {
    const tapland = buildOptimizeFactors('cut', { reasonCategory: 'tapland' });
    expect(tapland[0].text).toMatch(/tempo tax/);
    const excess = buildOptimizeFactors('cut', {
      reasonCategory: 'excess:ramp',
      roleLabel: 'Ramp',
      inclusion: 12,
    });
    expect(excess[0].text).toMatch(/^Role: Ramp\. The weakest card in it\.$/);
    expect(excess.some((x) => /Lightly played/.test(x.text) && x.tone === 'pro')).toBe(true);
    const offPkg = buildOptimizeFactors('cut', { reasonCategory: 'off-package' });
    expect(offPkg[0].text).toMatch(/Nothing else here plays with it/);
  });

  it('interprets add categories: role fill, mana fix, flex land, curve phase', () => {
    expect(
      buildOptimizeFactors('add', { reasonCategory: 'fills:removal', roleLabel: 'Removal' })[0].text
    ).toMatch(/^Role: Removal\.$/);
    expect(buildOptimizeFactors('add', { reasonCategory: 'mana-fix' })[0].text).toMatch(
      /^Adds a mana source\.$/
    );
    expect(buildOptimizeFactors('add', { reasonCategory: 'flex-land' })[0].text).toMatch(
      /also a spell/
    );
    expect(buildOptimizeFactors('add', { reasonCategory: 'curve:early', cmc: 2 })[0].text).toMatch(
      /^Costs 2 mana\.$/
    );
  });

  it('frames a color-rebalance as a paired swap on both sides', () => {
    const cut = buildOptimizeFactors('cut', { reasonCategory: 'color-rebalance' });
    const add = buildOptimizeFactors('add', { reasonCategory: 'color-rebalance' });
    expect(cut[0].text).toMatch(/spare basic/i);
    expect(add[0].text).toMatch(/Land count stays the same/);
  });

  it('handles unknown categories and null inclusion without fabricating lines', () => {
    expect(buildOptimizeFactors('cut', { reasonCategory: 'mystery', inclusion: null })).toEqual([]);
  });

  it('flags a Game Changer as neutral context on both sides', () => {
    const cut = buildOptimizeFactors('cut', { reasonCategory: 'low-synergy', isGameChanger: true });
    const add = buildOptimizeFactors('add', { reasonCategory: 'synergy', isGameChanger: true });
    expect(cut.some((x) => /Game Changer/.test(x.text) && x.tone === 'neutral')).toBe(true);
    expect(add.some((x) => /Game Changer/.test(x.text) && x.tone === 'neutral')).toBe(true);
  });
});

describe('buildBracketMoveFactors', () => {
  it('grounds each signal in bracket rules', () => {
    const gc = buildBracketMoveFactors({ type: 'cut', signal: 'game-changer' });
    expect(gc[0].text).toMatch(/Game Changers list/);
    const mld = buildBracketMoveFactors({ type: 'cut', signal: 'mass-land-denial' });
    // E1153: mass land denial is Bracket 5 only; fast mana Game Changers get their own line.
    expect(mld[0].text).toMatch(/only at Bracket 5/);
    const fmgc = buildBracketMoveFactors({ type: 'cut', signal: 'fast-mana-game-changer' });
    expect(fmgc[0].text).toBe(
      'A fast mana Game Changer: none at Bracket 3, at most three at Bracket 4'
    );
    const up = buildBracketMoveFactors({ type: 'add', signal: 'upshift-gc', inclusion: 55 });
    expect(up[0].text).toMatch(/toward your target/);
    expect(up.some((x) => /staple/.test(x.text))).toBe(true);
  });

  it('adds the like-for-like line only on swaps, and no inclusion line on cuts', () => {
    const swap = buildBracketMoveFactors({
      type: 'swap',
      signal: 'game-changer',
      roleLabel: 'Ramp',
      inclusion: 30,
    });
    expect(swap.some((x) => /Same Ramp slot/.test(x.text))).toBe(true);
    const cut = buildBracketMoveFactors({ type: 'cut', signal: 'stax', inclusion: 30 });
    expect(cut.some((x) => /decks/.test(x.text) && /30%/.test(x.text))).toBe(false);
  });
});

describe('buildComboCompletionFactors', () => {
  it('counts held pieces and warns on a two-card combo', () => {
    const f = buildComboCompletionFactors({ totalPieces: 2, owned: true });
    expect(f[0].text).toMatch(/1 of 2 pieces/);
    expect(f.some((x) => /two-card combo/.test(x.text) && x.tone === 'con')).toBe(true);
    expect(f.some((x) => /own the missing piece/.test(x.text))).toBe(true);
  });

  it('cites popularity only when the line is actually proven', () => {
    const popular = buildComboCompletionFactors({
      totalPieces: 3,
      popularity: 12400,
      owned: false,
    });
    expect(popular.some((x) => /12,400 decks/.test(x.text))).toBe(true);
    expect(popular.some((x) => /two-card/.test(x.text))).toBe(false);
    const niche = buildComboCompletionFactors({ totalPieces: 3, popularity: 40, owned: false });
    expect(niche.some((x) => /decks run this combo/.test(x.text))).toBe(false);
  });
});

describe('buildBudgetSwapFactors', () => {
  it('leads with the tier judgement: drop-in pro, budget con', () => {
    const dropIn = buildBudgetSwapFactors({ confidence: 'drop-in', owned: false });
    const budget = buildBudgetSwapFactors({ confidence: 'budget', owned: false });
    expect(dropIn[0].tone).toBe('pro');
    expect(budget[0].tone).toBe('con');
    expect(dropIn[0].text).not.toBe(budget[0].text);
  });

  it('backs the drop-in "same curve slot" wording only when both CMCs are close', () => {
    const close = buildBudgetSwapFactors({
      confidence: 'drop-in',
      owned: false,
      currentCmc: 3,
      suggestionCmc: 2,
    });
    const far = buildBudgetSwapFactors({
      confidence: 'drop-in',
      owned: false,
      currentCmc: 5,
      suggestionCmc: 1,
    });
    expect(close[0].text).toMatch(/curve slot/);
    expect(far[0].text).not.toMatch(/curve slot/);
  });

  it('surfaces ownership only as a bonus, never a "not owned" con', () => {
    const owned = buildBudgetSwapFactors({ confidence: 'sidegrade', owned: true });
    const unowned = buildBudgetSwapFactors({ confidence: 'sidegrade', owned: false });
    expect(owned.some((f) => /already own it/.test(f.text) && f.tone === 'pro')).toBe(true);
    // Budget downgrades are bought by design — never scold the user for not owning it.
    expect(unowned.some((f) => /[Nn]ot in your collection/.test(f.text))).toBe(false);
  });
});

describe('buildCrossDeckMoveFactors', () => {
  it('names the target engines reinforced and always notes the donor gets nothing', () => {
    const factors = buildCrossDeckMoveFactors({
      targetAxisLabels: ['Sacrifice / aristocrats'],
      toDeckName: 'Aristocrats',
      fromDeckName: 'Lifegain',
    });
    expect(factors[0]).toMatchObject({ tone: 'pro' });
    expect(factors[0].text).toMatch(/Aristocrats/);
    expect(factors[0].text).toMatch(/Sacrifice/);
    expect(factors.some((f) => /Lifegain/.test(f.text) && /Not part of any/.test(f.text))).toBe(
      true
    );
  });

  it('still notes the donor side even with no named axis', () => {
    const factors = buildCrossDeckMoveFactors({
      targetAxisLabels: [],
      toDeckName: 'Deck B',
      fromDeckName: 'Deck A',
    });
    expect(factors).toHaveLength(1);
    expect(factors[0].text).toMatch(/Deck A/);
  });
});

describe('buildLandUpgradeFactors', () => {
  it('leads with the short color it covers and notes an owned land', () => {
    const f = buildLandUpgradeFactors({
      fixesShortColors: ['blue'],
      addsColors: ['blue'],
      strongerFixing: true,
      owned: true,
      outName: 'Plains',
    });
    expect(f[0].text).toMatch(/blue/);
    expect(f[0].tone).toBe('pro');
    expect(f.some((x) => x.text.includes('already own'))).toBe(true);
  });

  it('falls back to the colors added when no color was short', () => {
    const f = buildLandUpgradeFactors({
      fixesShortColors: [],
      addsColors: ['green'],
      strongerFixing: false,
      owned: true,
      outName: 'Forest',
    });
    expect(f.some((x) => x.text.includes('green') && x.text.includes('Forest'))).toBe(true);
  });

  it('closes with an acquire note when the land is unowned', () => {
    const f = buildLandUpgradeFactors({
      fixesShortColors: ['blue'],
      addsColors: [],
      strongerFixing: false,
      owned: false,
      outName: 'Island',
    });
    expect(f.some((x) => x.text.toLowerCase().includes('acquir'))).toBe(true);
    expect(f.some((x) => x.text.includes('already own'))).toBe(false);
  });
});
