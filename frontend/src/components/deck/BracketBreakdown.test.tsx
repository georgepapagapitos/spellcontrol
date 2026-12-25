// @vitest-environment happy-dom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { BracketEstimation } from '@/deck-builder/services/deckBuilder/bracketEstimator';
import type { ScryfallCard } from '@/deck-builder/types';
import { BracketBreakdown } from './BracketBreakdown';
import { BRACKET_UPDATE_SEEN_KEY } from './BracketUpdateNotice';
import { toClockLibrary } from '@/lib/mana-sim/hand-classify';
import { drawCard } from '@/lib/mana-sim/__fixtures__/draw-cards';

function makeEstimation(overrides: Partial<BracketEstimation> = {}): BracketEstimation {
  return {
    bracket: 4,
    label: 'Optimized',
    softScore: 78,
    hardFloors: [
      {
        bracket: 3,
        reason: '2 Game Changer cards',
        detail: 'These cards can take over a game on their own.',
      },
      {
        bracket: 4,
        reason: 'Mass land denial (Armageddon)',
        detail: 'Destroying all lands prevents opponents from playing.',
      },
      {
        bracket: 3,
        reason: '1 late-game combo',
      },
    ],
    breakdown: {
      gameChangerCount: 2,
      gameChangerNames: ['Cyclonic Rift', 'Smothering Tithe'],
      massLandDenialCount: 1,
      massLandDenialNames: ['Armageddon'],
      extraTurnCount: 0,
      extraTurnNames: [],
      twoCardComboCount: 1,
      multiCardComboCount: 0,
      fastManaCount: 3,
      fastManaNames: ['Mana Crypt', 'Mana Vault', 'Chrome Mox'],
      tutorCount: 2,
      tutorNames: ['Demonic Tutor', 'Vampiric Tutor'],
      staxPieceCount: 0,
      staxPieceNames: [],
      averageCmc: 2.8,
      interactionCount: 11,
    },
    ...overrides,
  };
}

describe('BracketBreakdown', () => {
  it('lists the rules that raise it as rows', () => {
    render(<BracketBreakdown estimation={makeEstimation()} />);
    expect(screen.getByRole('heading', { name: 'What sets it' })).toBeTruthy();
    const floors = screen.getByRole('list', { name: 'Rules that raise it' });
    expect(floors.querySelectorAll(':scope > li')).toHaveLength(3);
  });

  it('draws the cards that set a floor as their art, falling back to the name', () => {
    const card = (name: string, art?: string) =>
      ({ name, image_uris: art ? { art_crop: art } : undefined }) as unknown as ScryfallCard;
    const deckCardsByName = new Map([
      ['Cyclonic Rift', card('Cyclonic Rift', 'https://cards.scryfall.io/art_crop/rift.jpg')],
      ['Smothering Tithe', card('Smothering Tithe')],
    ]);
    const { container } = render(
      <BracketBreakdown estimation={makeEstimation()} deckCardsByName={deckCardsByName} />
    );
    const rift = screen.getByRole('button', { name: 'Preview Cyclonic Rift' });
    expect(rift.querySelector('img')?.getAttribute('src')).toBe(
      'https://cards.scryfall.io/art/rift.webp'
    );
    const tithe = screen.getByRole('button', { name: 'Preview Smothering Tithe' });
    expect(tithe.querySelector('img')).toBeNull();
    expect(tithe.querySelector('.bracket-breakdown-art-img--none')).toBeTruthy();
    expect(container.querySelectorAll('.bracket-breakdown-art-name')).not.toHaveLength(0);
  });

  it('renders hard floor reasons and contributing card chips', () => {
    render(<BracketBreakdown estimation={makeEstimation()} />);

    // Floor reasons
    expect(screen.getByText('2 Game Changer cards')).toBeTruthy();
    expect(screen.getByText('Mass land denial (Armageddon)')).toBeTruthy();
    expect(screen.getByText('1 late-game combo')).toBeTruthy();

    // Floor tags
    expect(screen.getAllByText('Bracket 3').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Bracket 4').length).toBeGreaterThan(0);

    // Contributing card chips for game-changer + land-denial floors
    expect(screen.getByText('Cyclonic Rift')).toBeTruthy();
    expect(screen.getByText('Smothering Tithe')).toBeTruthy();
    expect(screen.getByText('Armageddon')).toBeTruthy();

    // Combo floor surfaces a count note
    expect(screen.getByText(/1 two-card combo detected/)).toBeTruthy();
  });

  it('names what else it looks at, with the cards and no points', () => {
    const { container } = render(<BracketBreakdown estimation={makeEstimation()} />);
    expect(screen.getByRole('heading', { name: 'What else it looks at' })).toBeTruthy();
    expect(screen.getByText('Fast mana')).toBeTruthy();
    expect(screen.getByText('Tutors the estimate counts')).toBeTruthy();
    expect(screen.getByText('Average mana value 2.80')).toBeTruthy();
    // Counts that would disagree with the tab's own tiles are not restated.
    expect(container.textContent).not.toMatch(/removal spells|\d+ tutors/);
    expect(screen.getByRole('button', { name: 'Preview Mana Crypt' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Preview Demonic Tutor' })).toBeTruthy();
    expect(container.textContent).not.toMatch(/\/100|\bpts\b|points|score|power signal|floor/i);
  });

  it('says when strength alone raised it, without a number', () => {
    const est = makeEstimation({
      bracket: 4,
      softScore: 80,
      hardFloors: [{ bracket: 3, reason: '2 Game Changer cards' }],
    });
    render(<BracketBreakdown estimation={est} />);
    expect(
      screen.getByText('No single rule does this: the strength of the cards raised it.')
    ).toBeTruthy();
  });

  it('says so when no rule raises it', () => {
    // The estimator's floor with nothing firing is Core (2), never Exhibition;
    // this once read "Floor Bracket 1", which the estimator never produces.
    const est = makeEstimation({
      bracket: 2,
      label: 'Core',
      softScore: 5,
      hardFloors: [],
    });
    const { container } = render(<BracketBreakdown estimation={est} />);

    expect(
      container.querySelector('.bracket-breakdown-empty')?.textContent?.replace(/\s+/g, ' ')
      // E1153: Bracket 2 is Battlecruiser under the December 2026 names.
    ).toBe('No rule raises it, so the deck starts at Bracket 2 · Battlecruiser.');
  });

  // The Ulamog deck that raised this: three Sensei's Divining Top loops, all
  // Spellbook Exhibition, read as "Infinite combo" elsewhere on the page.
  it('names each loop that raises nothing', () => {
    const top = "Sensei's Divining Top";
    const est = makeEstimation({
      bracket: 2,
      label: 'Core',
      softScore: 40,
      hardFloors: [],
      breakdown: {
        ...makeEstimation({}).breakdown,
        fastManaCount: 0,
        fastManaNames: [],
        tutorCount: 3,
        tutorNames: [],
        averageCmc: 4.69,
        lowPowerComboCount: 3,
        loopCombos: [
          [top, 'Foundry Inspector', 'Mystic Forge'],
          [top, 'Mystic Forge', 'Ugin, the Ineffable'],
          [top, 'Echoes of Eternity', 'Foundry Inspector'],
        ],
        loopEngineCount: 1,
      },
    });
    const { container } = render(<BracketBreakdown estimation={est} />);
    expect(container.textContent).toContain(
      "These 3 combos don't raise the bracket: Commander Spellbook rates them fine at Bracket 2, or they need more than two cards."
    );
    // E382: the rule limits intentional two-card infinite combos; it never said
    // "only combos that end the game".
    expect(container.textContent).not.toMatch(/only limit two-card combos that end the game/);
    expect(container.querySelectorAll('.bracket-breakdown-loop-list > li')).toHaveLength(3);
    expect(screen.getAllByRole('button', { name: `Preview ${top}` })).toHaveLength(3);
  });

  it('names the combo pieces on a combo floor, and notes combos that set no floor', () => {
    const est = makeEstimation({
      bracket: 3,
      label: 'Upgraded',
      softScore: 20,
      hardFloors: [{ bracket: 3, reason: '1 two-card combo' }],
      breakdown: {
        ...makeEstimation({}).breakdown,
        twoCardComboCount: 1,
        comboPieceNames: ['Lightning Runner', 'Aetherwind Basker'],
        lowPowerComboCount: 2,
      },
    });
    const { container } = render(<BracketBreakdown estimation={est} />);
    expect(screen.getByRole('button', { name: 'Preview Lightning Runner' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Preview Aetherwind Basker' })).toBeTruthy();
    expect(screen.queryByText(/two-card combo detected/)).toBeNull();
    expect(container.textContent).toContain('2 more combos are in the deck');
  });
});

describe('BracketBreakdown before combos are counted', () => {
  it('does not claim that no rule raises it while a combo still could', () => {
    const est = makeEstimation({ bracket: 2, label: 'Core', softScore: 5, hardFloors: [] });
    const { container } = render(<BracketBreakdown estimation={est} combosUncounted />);
    expect(
      container.querySelector('.bracket-breakdown-empty')?.textContent?.replace(/\s+/g, ' ')
    ).toBe("No rule raises it yet. Combos aren't counted, and a combo can.");
  });
});

// Any deck whose Bracket 4 rests on Spellbook's Ruthless rating alone: the
// rule keys on why the floor fired, never on which cards.
function ratingOnly(): BracketEstimation {
  return makeEstimation({
    bracket: 4,
    softScore: 22,
    hardFloors: [
      {
        bracket: 4,
        reason: 'Commander Spellbook rates the Card A + Card B combo Ruthless',
        ruthlessCombos: [['Card A', 'Card B']],
      },
      { bracket: 3, reason: '1 Game Changer card' },
    ],
    breakdown: {
      ...makeEstimation().breakdown,
      gameChangerCount: 1,
      gameChangerNames: ['Rhystic Study'],
      massLandDenialCount: 0,
      massLandDenialNames: [],
      fastManaCount: 1,
      fastManaNames: ['Sol Ring'],
      tutorCount: 0,
      tutorNames: [],
    },
  });
}

describe('BracketBreakdown close call', () => {
  it('settles the combo at 3 and argues 3 against 4, with ours marked', () => {
    render(<BracketBreakdown estimation={ratingOnly()} />);
    expect(screen.getByText('Two-card infinite combos')).toBeTruthy();
    expect(screen.getByRole('heading', { name: /Close call\s*Bracket 3 or 4/ })).toBeTruthy();
    expect(screen.getByText(/rates this combo Ruthless, its rating for combos/)).toBeTruthy();
    expect(
      screen.getByText(
        // E1153 (D4): the soft count is "mana acceleration".
        'The estimate counts no tutors and 1 mana accelerant, too few to call the combo fast.'
      )
    ).toBeTruthy();
    expect(screen.getByText('Our call').closest('.bracket-call-side')?.textContent).toMatch(
      /Reads as 4/
    );
  });

  it('says Sol Ring is not counted as fast mana when the deck runs it', () => {
    const cards = new Map([['Sol Ring', {} as ScryfallCard]]);
    render(<BracketBreakdown estimation={ratingOnly()} deckCardsByName={cards} />);
    expect(
      screen.getByText(
        'The estimate counts no tutors and 1 mana accelerant besides Sol Ring, too few to call the combo fast.'
      )
    ).toBeTruthy();
  });

  it('quotes how often the combo is assembled early, from the seeded clock', async () => {
    const clockLibrary = [
      { name: 'Card A', cmc: 2, isLand: false, role: null, colors: [] },
      { name: 'Card B', cmc: 2, isLand: false, role: null, colors: [] },
      ...Array.from({ length: 37 }, (_, i) => ({
        name: `Land ${i}`,
        cmc: 0,
        isLand: true,
        role: null,
        colors: [],
      })),
      ...Array.from({ length: 60 }, (_, i) => ({
        name: `Filler ${i}`,
        cmc: 3,
        isLand: false,
        role: null,
        colors: [],
      })),
    ];
    const { container } = render(
      <BracketBreakdown estimation={ratingOnly()} clockLibrary={clockLibrary} />
    );
    // The clock runs after paint: the line arrives a tick after the panel.
    await waitFor(() => {
      const side = [...container.querySelectorAll('.bracket-call-side')].find((el) =>
        el.textContent?.includes('Reads as 3')
      );
      expect(side?.textContent).toMatch(
        /In 1,000 practice games it's assembled by turn 6 in (under 1%|\d+%|none of them)( of them)?\./
      );
    });
  });

  it('has no judgment when the rules settle the bracket', () => {
    render(<BracketBreakdown estimation={makeEstimation()} />);
    expect(screen.queryByText('Close call')).toBeNull();
  });

  it('holds the judgment while combos are uncounted', () => {
    render(<BracketBreakdown estimation={ratingOnly()} combosUncounted />);
    expect(screen.queryByText('Close call')).toBeNull();
  });

  it('argues a card-strength borderline the same way, without a score', () => {
    render(
      <BracketBreakdown
        estimation={makeEstimation({
          bracket: 2,
          softScore: 62,
          hardFloors: [],
          breakdown: { ...ratingOnly().breakdown, gameChangerCount: 0, gameChangerNames: [] },
        })}
      />
    );
    expect(screen.getByRole('heading', { name: /Close call\s*Bracket 2 or 3/ })).toBeTruthy();
    expect(
      screen.getByText('The cards are strong enough to be near the line for Bracket 3.')
    ).toBeTruthy();
    expect(screen.getByText('The rules in the list stop at Bracket 2.')).toBeTruthy();
  });

  it("the owner's answer states the deck's Bracket", () => {
    const set = vi.fn();
    render(<BracketBreakdown estimation={ratingOnly()} onSetBracketOverride={set} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Bracket 3 · Clash' }));
    expect(set).toHaveBeenCalledWith(3);
  });

  it('shows the stated answer as picked', () => {
    render(
      <BracketBreakdown
        estimation={ratingOnly()}
        bracketOverride={3}
        onSetBracketOverride={vi.fn()}
      />
    );
    expect(
      (screen.getByRole('radio', { name: 'Bracket 3 · Clash' }) as HTMLInputElement).checked
    ).toBe(true);
    expect(screen.getByText("This deck's Bracket is now 3.")).toBeTruthy();
  });
});

describe('BracketBreakdown speed read', () => {
  // Real cards: six Thassa's Oracle (an alt-win card) in a 99 of Islands and
  // Counterspell, so the clock has an honest, mostly-late answer.
  const library = toClockLibrary([
    ...Array.from({ length: 6 }, () => drawCard("Thassa's Oracle")),
    ...Array.from({ length: 36 }, () => drawCard('Island')),
    ...Array.from({ length: 57 }, () => drawCard('Counterspell')),
  ]);
  const speedPath = { assembly: [{ names: ["Thassa's Oracle"], need: 1 }], tutors: [] };

  it('shows the share before the bracket turn, the sample size and the bracket expectation', async () => {
    const est = makeEstimation({ bracket: 3, label: 'Upgraded' });
    const { container } = render(
      <BracketBreakdown estimation={est} clockLibrary={library} speedPath={speedPath} />
    );
    await waitFor(() => {
      expect(container.querySelector('.bracket-speed-line')?.textContent).toMatch(
        // E1153: Bracket 3 expects turn 7 under the December 2026 update (was 6).
        /^Comes together before turn 7 in (under 1%|\d+%) of games \(1,000 simulated\); Bracket 3 expects turn 7 or later\.$/
      );
    });
    // The distribution, not one number: a column per bracket's turn, the estimate's marked.
    const steps = [...container.querySelectorAll('.bracket-speed-step')];
    expect(steps.map((el) => el.querySelector('.bracket-speed-turn')?.textContent)).toEqual([
      // E1153: the December 2026 turns are 5, 7, 8 and 9 (were 4, 6, 8, 9).
      'Before T5',
      'Before T7',
      'Before T8',
      'Before T9',
    ]);
    expect(container.querySelectorAll('.bracket-speed-step--here')).toHaveLength(1);
    expect(screen.getByText(/Estimate from practice games/)).toBeTruthy();
  });

  it('reads Bracket 5 against turn 4 and says it sets no expectation', async () => {
    const est = makeEstimation({ bracket: 5, label: 'cEDH' });
    const { container } = render(
      <BracketBreakdown estimation={est} clockLibrary={library} speedPath={speedPath} />
    );
    await waitFor(() => {
      expect(container.querySelector('.bracket-speed-line')?.textContent).toMatch(
        // E1153: Bracket 5 is read against Bracket 4's turn, now 5 (was 4).
        /before turn 5 .*Bracket 5 sets no turn expectation\.$/
      );
    });
  });

  it('shows nothing for a deck with no win path to time', () => {
    const { container } = render(
      <BracketBreakdown estimation={makeEstimation()} clockLibrary={library} speedPath={null} />
    );
    expect(container.querySelector('.bracket-speed')).toBeNull();
    expect(screen.queryByText('Speed')).toBeNull();
  });

  it('holds back while combos are uncounted, since the path depends on them', () => {
    const { container } = render(
      <BracketBreakdown
        estimation={makeEstimation()}
        clockLibrary={library}
        speedPath={speedPath}
        combosUncounted
      />
    );
    expect(container.querySelector('.bracket-speed')).toBeNull();
  });
});

describe('BracketBreakdown methodology link', () => {
  it('links the public page that says how the estimate is made', () => {
    render(<BracketBreakdown estimation={makeEstimation()} />);
    const link = screen.getByRole('link', { name: 'How this is estimated' });
    expect(link.getAttribute('href')).toBe('/guides/bracket-estimator.html');
  });
});

describe('BracketBreakdown December 2026 notice (E1153, ruling D10)', () => {
  it('shows once, and Got it clears it for this device', () => {
    localStorage.removeItem(BRACKET_UPDATE_SEEN_KEY);
    const first = render(<BracketBreakdown estimation={makeEstimation()} />);
    expect(screen.getByRole('note', { name: 'Bracket update' }).textContent).toMatch(
      /^The brackets changed on December 14, 2026\. Bracket 4 is now High-Power/
    );
    expect(screen.getByRole('link', { name: 'What changed' }).getAttribute('href')).toBe(
      '/bracket'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    expect(screen.queryByRole('note', { name: 'Bracket update' })).toBeNull();
    expect(localStorage.getItem(BRACKET_UPDATE_SEEN_KEY)).toBe('1');
    first.unmount();
    render(<BracketBreakdown estimation={makeEstimation()} />);
    expect(screen.queryByRole('note', { name: 'Bracket update' })).toBeNull();
  });
});

describe('BracketBreakdown December 2026 rules (E1153)', () => {
  it('shows the fast mana Game Changers that set the floor as their own row', () => {
    render(
      <BracketBreakdown
        estimation={makeEstimation({
          hardFloors: [{ bracket: 4, reason: 'A fast mana Game Changer (Mana Vault)' }],
          breakdown: {
            ...makeEstimation({}).breakdown,
            fastManaGameChangerCount: 1,
            fastManaGameChangerNames: ['Mana Vault'],
          },
        })}
      />
    );
    const floors = screen.getByRole('list', { name: 'Rules that raise it' });
    expect(floors.textContent).toContain('A fast mana Game Changer (Mana Vault)');
    // Its art tile, not the soft row's name chip (the fixture lists Mana Vault there too).
    expect(document.querySelector('.bracket-breakdown-floors')?.textContent).toContain(
      'Mana Vault'
    );
    expect(
      [...document.querySelectorAll('.bracket-breakdown-floors .bracket-breakdown-art-name')].map(
        (el) => el.textContent
      )
    ).toEqual(['Mana Vault']);
  });

  it('says a single extra-turn card raises nothing and that recursion is not checked (D6)', () => {
    render(
      <BracketBreakdown
        estimation={makeEstimation({
          breakdown: {
            ...makeEstimation({}).breakdown,
            extraTurnCount: 1,
            extraTurnNames: ['Time Warp'],
          },
        })}
      />
    );
    expect(
      screen.getByText(
        "One extra-turn card doesn't raise the bracket. If the deck can recur it, the rules count it as a plan to take several, which is Bracket 4. The estimate doesn't check for recursion."
      )
    ).toBeTruthy();
  });
});
