// @vitest-environment happy-dom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Customization } from '@/deck-builder/types';
import { getBanList } from '@/deck-builder/services/scryfall/client';
import { defaultCustomization, SETTING_SCOPE } from '@/deck-builder/store';
import { DeckCustomizer } from './DeckCustomizer';

/** A closed group's summary, read whole: a dot-joined summary renders as a
 *  SeparatedList, one element per setting. */
const hasSummary = (text: string) =>
  [...document.querySelectorAll('.disclosure-summary')].some(
    (el) => el.textContent?.replace(/\u00A0/g, ' ') === text
  );

let collectionCards: { name: string }[] = [];

vi.mock('@/deck-builder/services/scryfall/client', () => ({
  autocompleteCardName: vi.fn().mockResolvedValue([]),
  getBanList: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../store/collection', () => ({
  useCollectionStore: (sel: (s: { cards: unknown[] }) => unknown) =>
    sel({ cards: collectionCards }),
}));
let landSuggestion: { landCount: number; nonBasicLandCount: number } | null = null;
vi.mock('@/deck-builder/store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/deck-builder/store')>()),
  useDeckBuilderStore: (sel: (s: unknown) => unknown) =>
    sel({ edhrecLandSuggestion: landSuggestion, setUserEditedLands: vi.fn() }),
}));

function baseCustomization(overrides: Partial<Customization> = {}): Customization {
  return {
    deckFormat: 99,
    landCount: 37,
    nonBasicLandCount: 15,
    bannedCards: [],
    banLists: [],
    mustIncludeCards: [],
    tempBannedCards: [],
    tempMustIncludeCards: [],
    maxCardPrice: null,
    deckBudget: null,
    budgetOption: 'any',
    gameChangerLimit: 'unlimited',
    targetBracket: 'all',
    maxRarity: null,
    tinyLeaders: false,
    collectionMode: false,
    collectionStrategy: 'full',
    collectionOwnedPercent: 75,
    arenaOnly: false,
    scryfallQuery: '',
    comboCount: 1,
    balancedRoles: true,
    ignoreOwnedBudget: false,
    ignoreOwnedRarity: false,
    currency: 'USD',
    appliedExcludeLists: [],
    appliedIncludeLists: [],
    tempoAutoDetect: true,
    tempoPacing: 'balanced',
    saltTolerance: 2,
    generationMode: 'edhrec',
    artThemeTag: '',
    historicalYear: 2005,
    permanentsOnly: false,
    brewLevel: 0.5,
    ...overrides,
  };
}

beforeEach(() => {
  landSuggestion = null;
  collectionCards = [{ name: 'Sol Ring' }, { name: 'Arcane Signet' }];
  vi.mocked(getBanList).mockReset().mockResolvedValue([]);
  // Most suites below drive a group behind "More settings"; they start with
  // the fold open, the way it stays once a player has opened it.
  localStorage.setItem(MORE_KEY, '0');
});

const MORE_KEY = 'spellcontrol-customize-more-collapsed';
const RESET_TITLE = 'Reset to defaults. Saved bans stay.';

// Open, Customize ran 1,400px before Themes and Generate. The primary levers
// stay out; everything else folds behind one line that names what changed.
describe('DeckCustomizer — More settings fold', () => {
  beforeEach(() => localStorage.removeItem(MORE_KEY));

  it('starts folded, with the levers most builds touch still open', () => {
    render(<DeckCustomizer customization={baseCustomization()} update={vi.fn()} />);
    const toggle = screen.getByRole('button', { name: /More settings/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Lands')).toBeNull();
    expect(screen.getByText('Power bracket')).toBeTruthy();
    expect(screen.getByText('Use my collection')).toBeTruthy();
    expect(toggle.textContent).toContain('37 lands');
  });

  it('names every changed setting while folded, so nothing hides behind it', () => {
    render(
      <DeckCustomizer
        customization={baseCustomization({
          deckBudget: 150,
          maxRarity: 'rare',
          tempoAutoDetect: false,
          tempoPacing: 'fast-tempo',
          saltTolerance: 0,
          mustIncludeCards: ['Sol Ring', 'Arcane Signet'],
          bannedCards: ['Cyclonic Rift'],
        })}
        update={vi.fn()}
      />
    );
    const summary = screen.getByRole('button', { name: /More settings/ }).textContent ?? '';
    expect(summary).toContain('$150 deck');
    expect(summary).toContain('Rare max');
    expect(summary).toContain('Fast tempo');
    expect(summary).toContain('Salt: Unsalted');
    expect(summary).toContain('2 must-includes');
    expect(summary).toContain('1 excluded card');
  });

  it('opens to the full settings and remembers it', () => {
    const { unmount } = render(
      <DeckCustomizer customization={baseCustomization()} update={vi.fn()} />
    );
    fireEvent.click(screen.getByRole('button', { name: /More settings/ }));
    expect(screen.getByText('Lands')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Budget/ })).toBeTruthy();
    unmount();
    render(<DeckCustomizer customization={baseCustomization()} update={vi.fn()} />);
    expect(screen.getByText('Lands')).toBeTruthy();
  });
});

describe('DeckCustomizer — owned-card budget toggle', () => {
  it('names both effects: the deck budget and the per-card price cap', () => {
    render(<DeckCustomizer customization={baseCustomization()} update={vi.fn()} />);
    // The previous test leaves "More settings" open (it is remembered).
    if (!screen.queryByText('Lands')) {
      fireEvent.click(screen.getByRole('button', { name: /More settings/ }));
    }
    fireEvent.click(screen.getByRole('button', { name: /Budget/ }));
    expect(screen.getByText('Owned cards skip the budget and price cap')).toBeTruthy();
    expect(screen.queryByText("Owned cards don't count toward budget")).toBeNull();
  });
});

// E1142: the "Total lands" slider was 32-42 for every format, so a Brawl deck
// (19-27) showed its thumb pinned at 32 while the plan was 23, and any move
// committed a Commander count. The slider reads the format's land range.
describe('DeckCustomizer: the land sliders follow the format', () => {
  const total = () => screen.getByRole('slider', { name: 'Total lands' }) as HTMLInputElement;
  const nonBasic = () =>
    screen.getByRole('slider', { name: 'Non-basic lands' }) as HTMLInputElement;
  const shown = (slider: HTMLInputElement) =>
    slider.closest('.deck-customizer-slider')?.querySelector('.deck-customizer-slider-value')
      ?.firstChild?.textContent;
  const anchors = (slider: HTMLInputElement) =>
    [
      ...(slider
        .closest('.deck-customizer-slider')
        ?.querySelectorAll('.deck-customizer-slider-anchor-value') ?? []),
    ].map((a) => a.textContent);

  it.each([
    // [deckFormat, landCount, min, standard, max]
    [60, 23, 19, 23, 27], // Brawl
    [99, 37, 32, 37, 42], // Commander, Pauper Commander
    [40, 16, 14, 16, 18],
  ])('deckFormat %i offers its own range', (deckFormat, landCount, min, mid, max) => {
    render(
      <DeckCustomizer
        customization={baseCustomization({ deckFormat, landCount })}
        update={vi.fn()}
      />
    );
    expect([total().min, total().max, total().value]).toEqual([`${min}`, `${max}`, `${landCount}`]);
    expect(anchors(total())).toEqual([`${min}`, `${mid}`, `${max}`]);
  });

  it('commits a Brawl count from the Brawl range', () => {
    const update = vi.fn();
    render(
      <DeckCustomizer
        customization={baseCustomization({ deckFormat: 60, landCount: 23 })}
        update={update}
      />
    );
    // React reports a range input's change only when its value moves.
    fireEvent.change(total(), { target: { value: '19' } });
    expect(update).toHaveBeenLastCalledWith({ landCount: 19, landsExplicit: true });
  });

  it('shows a count stored outside the range at the count the build plans', () => {
    localStorage.removeItem(MORE_KEY);
    const cz = baseCustomization({ deckFormat: 60, landCount: 37, nonBasicLandCount: 30 });
    const { unmount } = render(<DeckCustomizer customization={cz} update={vi.fn()} />);
    // Folded, the summary names the planned count.
    expect(screen.getByRole('button', { name: /More settings/ }).textContent).toContain('27 lands');
    unmount();
    localStorage.setItem(MORE_KEY, '0');
    render(<DeckCustomizer customization={cz} update={vi.fn()} />);
    expect([total().value, shown(total())]).toEqual(['27', '27']);
    expect([nonBasic().max, nonBasic().value]).toEqual(['27', '27']);
  });
});

describe('DeckCustomizer — collection controls', () => {
  it('hides the strategy selector until collection mode is on', () => {
    render(
      <DeckCustomizer
        customization={baseCustomization({ collectionMode: false })}
        update={vi.fn()}
      />
    );
    expect(screen.queryByText('Collection strategy')).toBeNull();
  });

  it('shows the strategy selector when collection mode is on', () => {
    render(
      <DeckCustomizer
        customization={baseCustomization({ collectionMode: true })}
        update={vi.fn()}
      />
    );
    expect(screen.getByText('Collection strategy')).toBeTruthy();
    expect(screen.getByText('Only my cards')).toBeTruthy();
    expect(screen.getByText('Owned share %')).toBeTruthy();
  });

  // E409: "Favor mine" and "Prioritize mine" read as synonyms. Only one
  // strategy may be the lean-toward-owned one, and the target-% strategy's
  // label names the number it sets.
  it('gives each collection strategy a label that says how it differs', () => {
    const { container } = render(
      <DeckCustomizer
        customization={baseCustomization({ collectionMode: true })}
        update={vi.fn()}
      />
    );
    const group = screen.getByText('Collection strategy').closest('.form-field')!;
    const labels = [...group.querySelectorAll('.choice-option-label')].map((el) => el.textContent);
    expect(labels).toHaveLength(5);
    expect(
      labels.filter((l) => /\b(favou?r|prefer|prioriti[sz]e|lean)/i.test(l ?? ''))
    ).toHaveLength(1);
    const partial = container.querySelector('input[value="partial"]')?.closest('.choice-option');
    expect(partial?.querySelector('.choice-option-label')?.textContent).toMatch(/%/);
  });

  it('keeps the owned-% slider hidden under the full strategy', () => {
    render(
      <DeckCustomizer
        customization={baseCustomization({ collectionMode: true, collectionStrategy: 'full' })}
        update={vi.fn()}
      />
    );
    expect(screen.queryByLabelText('Target owned percent')).toBeNull();
  });

  it('reveals the owned-% slider under the partial strategy', () => {
    render(
      <DeckCustomizer
        customization={baseCustomization({ collectionMode: true, collectionStrategy: 'partial' })}
        update={vi.fn()}
      />
    );
    expect(screen.getByLabelText('Target owned percent')).toBeTruthy();
    expect(screen.getByText('Target owned')).toBeTruthy();
    expect(screen.getByText('75%')).toBeTruthy();
  });

  it('patches collectionStrategy when a strategy pill is clicked', () => {
    const update = vi.fn();
    render(
      <DeckCustomizer customization={baseCustomization({ collectionMode: true })} update={update} />
    );
    fireEvent.click(screen.getByText('Owned share %'));
    expect(update).toHaveBeenCalledWith({ collectionStrategy: 'partial' });
  });

  it('marks a typed land total and nonbasic count as explicit', () => {
    const update = vi.fn();
    render(<DeckCustomizer customization={baseCustomization()} update={update} />);
    fireEvent.change(screen.getByLabelText('Total lands'), { target: { value: '36' } });
    expect(update).toHaveBeenCalledWith({ landCount: 36, landsExplicit: true });
    fireEvent.change(screen.getByLabelText('Non-basic lands'), { target: { value: '12' } });
    expect(update).toHaveBeenCalledWith({ nonBasicLandCount: 12, landsExplicit: true });
  });

  it('patches collectionOwnedPercent when the slider changes', () => {
    const update = vi.fn();
    render(
      <DeckCustomizer
        customization={baseCustomization({ collectionMode: true, collectionStrategy: 'partial' })}
        update={update}
      />
    );
    fireEvent.change(screen.getByLabelText('Target owned percent'), { target: { value: '50' } });
    expect(update).toHaveBeenCalledWith({ collectionOwnedPercent: 50 });
  });

  it('describes the fill-and-flag intent for the partial strategy', () => {
    render(
      <DeckCustomizer
        customization={baseCustomization({
          collectionMode: true,
          collectionStrategy: 'partial',
          collectionOwnedPercent: 60,
        })}
        update={vi.fn()}
      />
    );
    expect(screen.getByText(/about 60% owned/)).toBeTruthy();
  });

  // The inverse of building from the collection: a deck of cards you'd go
  // and get. The sub-line names the two things it still lets in.
  it('offers Skip my cards and says what it still lets in', () => {
    const update = vi.fn();
    const { rerender } = render(
      <DeckCustomizer customization={baseCustomization({ collectionMode: true })} update={update} />
    );
    fireEvent.click(screen.getByText('Skip my cards'));
    expect(update).toHaveBeenCalledWith({ collectionStrategy: 'exclude' });
    rerender(
      <DeckCustomizer
        customization={baseCustomization({ collectionMode: true, collectionStrategy: 'exclude' })}
        update={update}
      />
    );
    expect(screen.getByText(/Leaves out every card you own, except basic lands/)).toBeTruthy();
  });
});

describe('DeckCustomizer — Staples <-> Synergy dial (always visible)', () => {
  it('shows Balanced with its description at the 0.5 default', () => {
    render(<DeckCustomizer customization={baseCustomization()} update={vi.fn()} />);
    expect(screen.getByLabelText(/Staples to synergy/)).toBeTruthy();
    expect(screen.getAllByText('Balanced').length).toBeGreaterThan(0);
    expect(screen.getByText(/even mix of proven staples/)).toBeTruthy();
  });

  it('shows the Staples label and description at 0', () => {
    render(<DeckCustomizer customization={baseCustomization({ brewLevel: 0 })} update={vi.fn()} />);
    expect(screen.getAllByText('Staples').length).toBeGreaterThan(0);
    expect(screen.getByText(/EDHREC's average deck/)).toBeTruthy();
  });

  it('shows the Synergy label and description at 1', () => {
    render(<DeckCustomizer customization={baseCustomization({ brewLevel: 1 })} update={vi.fn()} />);
    expect(screen.getAllByText('Synergy').length).toBeGreaterThan(0);
    expect(screen.getByText(/plays far more than other decks/)).toBeTruthy();
  });

  it('patches brewLevel when the slider changes', () => {
    const update = vi.fn();
    render(<DeckCustomizer customization={baseCustomization()} update={update} />);
    fireEvent.change(screen.getByLabelText(/Staples to synergy/), {
      target: { value: '0.75' },
    });
    expect(update).toHaveBeenCalledWith({ brewLevel: 0.75 });
  });

  it('resets brewLevel with Reset all', () => {
    const update = vi.fn();
    render(<DeckCustomizer customization={baseCustomization({ brewLevel: 1 })} update={update} />);
    fireEvent.click(screen.getByTitle(RESET_TITLE));
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ brewLevel: 0.5 }));
  });
});

describe('DeckCustomizer — collapsed group summaries', () => {
  it('shows each collapsed group’s current setting in its header', () => {
    render(
      <DeckCustomizer
        customization={baseCustomization({
          deckBudget: 50,
          maxCardPrice: 5,
          saltTolerance: 0,
          maxRarity: 'rare',
        })}
        update={vi.fn()}
      />
    );
    expect(hasSummary('$50 deck · $5 card')).toBe(true);
    expect(screen.getByText('Unsalted')).toBeTruthy();
    expect(screen.getByText('Auto-detect')).toBeTruthy();
    expect(screen.getByText('Rare max')).toBeTruthy();
    // Scryfall filter, plus the must-include/excluded/ban-list groups (all
    // empty by default) all read "None" as their neutral summary.
    expect(screen.getAllByText('None').length).toBeGreaterThan(0);
  });

  it('shows neutral defaults when nothing is set', () => {
    render(<DeckCustomizer customization={baseCustomization()} update={vi.fn()} />);
    expect(screen.getByText('No limits')).toBeTruthy();
    expect(screen.getByText('Any card')).toBeTruthy();
  });

  it('hides the summary while the group is open', () => {
    render(
      <DeckCustomizer customization={baseCustomization({ deckBudget: 50 })} update={vi.fn()} />
    );
    fireEvent.click(screen.getByText('Budget'));
    expect(screen.queryByText(/\$50 deck/)).toBeNull();
  });
});

describe('DeckCustomizer — Arena only / Tiny Leaders', () => {
  function openPool() {
    fireEvent.click(screen.getByText('Card pool'));
  }

  it('patches arenaOnly and tinyLeaders from the pool group', () => {
    const update = vi.fn();
    render(<DeckCustomizer customization={baseCustomization()} update={update} />);
    openPool();
    fireEvent.click(screen.getByLabelText(/Arena only/));
    expect(update).toHaveBeenCalledWith({ arenaOnly: true });
    fireEvent.click(screen.getByLabelText(/Tiny Leaders/));
    expect(update).toHaveBeenCalledWith({ tinyLeaders: true });
  });

  it('names both in the collapsed pool summary when on', () => {
    render(
      <DeckCustomizer
        customization={baseCustomization({ arenaOnly: true, tinyLeaders: true })}
        update={vi.fn()}
      />
    );
    expect(hasSummary('Arena only · Tiny Leaders')).toBe(true);
  });

  it('Reset all clears Tiny Leaders and keeps Arena only, a saved preference', () => {
    const update = vi.fn();
    render(
      <DeckCustomizer
        customization={baseCustomization({ arenaOnly: true, tinyLeaders: true })}
        update={update}
      />
    );
    fireEvent.click(screen.getByTitle(RESET_TITLE));
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ arenaOnly: true, tinyLeaders: false })
    );
  });
});

describe('DeckCustomizer — ban-list presets', () => {
  function openBanLists() {
    fireEvent.click(screen.getByText('Ban lists'));
  }

  it('applies a fetched preset as an enabled ban list', async () => {
    vi.mocked(getBanList).mockResolvedValue(['Black Lotus', 'Channel']);
    const update = vi.fn();
    render(<DeckCustomizer customization={baseCustomization()} update={update} />);
    openBanLists();
    fireEvent.click(screen.getByText('Commander'));
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(getBanList).toHaveBeenCalledWith('commander');
    expect(update).toHaveBeenCalledWith({
      banLists: [
        {
          id: 'commander',
          name: 'Commander',
          cards: ['Black Lotus', 'Channel'],
          isPreset: true,
          enabled: true,
        },
      ],
    });
  });

  it('shows the card count on an applied preset and drops it on re-click', () => {
    const update = vi.fn();
    render(
      <DeckCustomizer
        customization={baseCustomization({
          banLists: [
            { id: 'brawl', name: 'Brawl', cards: ['Sol Ring'], isPreset: true, enabled: true },
          ],
        })}
        update={update}
      />
    );
    openBanLists();
    const chip = screen.getByText('Brawl (1)');
    expect(chip.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(chip);
    expect(update).toHaveBeenCalledWith({ banLists: [] });
  });

  it('surfaces a retryable message when the fetch fails', async () => {
    vi.mocked(getBanList).mockRejectedValue(new Error('offline'));
    const update = vi.fn();
    render(<DeckCustomizer customization={baseCustomization()} update={update} />);
    openBanLists();
    fireEvent.click(screen.getByText('Pauper EDH'));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText(/Couldn't load the Pauper EDH ban list/)).toBeTruthy();
    expect(update).not.toHaveBeenCalled();
  });
});

describe('DeckCustomizer — ban-list Retry', () => {
  // A host that applies each update, as the generator page does.
  const hostUpdate = vi.fn();
  let hostSet: (c: Customization) => void = () => {};
  function Host() {
    const [c, setC] = useState(baseCustomization);
    hostSet = setC;
    const update = (patch: Partial<Customization>) => {
      hostUpdate(patch);
      setC((prev) => ({ ...prev, ...patch }));
    };
    return <DeckCustomizer customization={c} update={update} />;
  }
  beforeEach(() => hostUpdate.mockClear());

  it('Retry fetches the list once more and turns it on', async () => {
    vi.mocked(getBanList)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(['Sol Ring', 'Mana Crypt']);
    render(<Host />);
    fireEvent.click(screen.getByText('Ban lists'));
    fireEvent.click(screen.getByText('Pauper EDH'));
    await screen.findByRole('alert');
    vi.mocked(getBanList).mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    const chip = await screen.findByText('Pauper EDH (2)');
    expect(chip.getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(getBanList).toHaveBeenCalledTimes(1);
    expect(hostUpdate).toHaveBeenCalledTimes(1);
  });

  it('never turns a list off: Retry on a list that is already on leaves it on', async () => {
    vi.mocked(getBanList).mockRejectedValueOnce(new Error('offline'));
    render(<Host />);
    fireEvent.click(screen.getByText('Ban lists'));
    fireEvent.click(screen.getByText('Pauper EDH'));
    await screen.findByRole('alert');
    // The list arrives some other way (another device) while the strip shows.
    const on = {
      id: 'paupercommander',
      name: 'Pauper EDH',
      cards: ['Sol Ring'],
      isPreset: true,
      enabled: true,
    };
    act(() => hostSet(baseCustomization({ banLists: [on] })));
    vi.mocked(getBanList).mockClear();
    hostUpdate.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(screen.getByText('Pauper EDH (1)').getAttribute('aria-pressed')).toBe('true');
    expect(hostUpdate).not.toHaveBeenCalled();
    expect(getBanList).not.toHaveBeenCalled();
  });
});

describe('DeckCustomizer — Mana philosophy (E234)', () => {
  function openManaPhilosophy() {
    fireEvent.click(screen.getByText('Mana philosophy'));
  }

  it('stays unset by default — Off, no sliders rendered', () => {
    render(<DeckCustomizer customization={baseCustomization()} update={vi.fn()} />);
    expect(screen.getByText('Off')).toBeTruthy();
    openManaPhilosophy();
    expect(screen.queryByLabelText('Color fixing priority')).toBeNull();
    const checkbox = screen.getByLabelText('Blend land priorities') as HTMLInputElement;
    expect(checkbox.checked).toBe(false);
  });

  it('turning the toggle on sets a real equal blend, never undefined', () => {
    const update = vi.fn();
    render(<DeckCustomizer customization={baseCustomization()} update={update} />);
    openManaPhilosophy();
    fireEvent.click(screen.getByLabelText('Blend land priorities'));
    expect(update).toHaveBeenCalledWith({
      manaPhilosophy: { reliable: 0, greedy: 0, spelllands: 0, budget: 0 },
    });
  });

  it('turning the toggle back off returns to unset (undefined), not a fake all-equal blend', () => {
    const update = vi.fn();
    render(
      <DeckCustomizer
        customization={baseCustomization({
          manaPhilosophy: { reliable: 20, greedy: 0, spelllands: 0, budget: 0 },
        })}
        update={update}
      />
    );
    openManaPhilosophy();
    const checkbox = screen.getByLabelText('Blend land priorities') as HTMLInputElement;
    expect(checkbox.checked).toBe(true);
    fireEvent.click(checkbox);
    expect(update).toHaveBeenCalledWith({ manaPhilosophy: undefined });
  });

  it('Reset all also turns the wheel back off', () => {
    const update = vi.fn();
    render(
      <DeckCustomizer
        customization={baseCustomization({
          manaPhilosophy: { reliable: 20, greedy: 4, spelllands: 0, budget: 0 },
        })}
        update={update}
      />
    );
    fireEvent.click(screen.getByTitle(RESET_TITLE));
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ manaPhilosophy: undefined }));
  });

  it('shows all four axes as keyboard-operable native sliders with the live normalized share', () => {
    render(
      <DeckCustomizer
        customization={baseCustomization({
          manaPhilosophy: { reliable: 20, greedy: 0, spelllands: 0, budget: 0 },
        })}
        update={vi.fn()}
      />
    );
    openManaPhilosophy();
    // Native range inputs are fully keyboard/SR operable for free — arrow
    // keys, Home/End, and screen-reader announcement all come from the
    // element itself, matching every other slider in this file (Salt,
    // Staples<->Theme, land count).
    const reliable = screen.getByLabelText('Color fixing priority') as HTMLInputElement;
    expect(reliable.type).toBe('range');
    expect(reliable.value).toBe('20');
    // reliable=20 (max), others=0 raw -> normalize() floors each +0.05 and
    // renormalizes: reliable ~99.3%, the rest split the remainder.
    expect(reliable.getAttribute('aria-valuetext')).toBe('99.3%');
  });

  it('no axis ever displays 0% — the WEIGHT_FLOOR keeps a visible, non-zero share', () => {
    render(
      <DeckCustomizer
        customization={baseCustomization({
          manaPhilosophy: { reliable: 20, greedy: 0, spelllands: 0, budget: 0 },
        })}
        update={vi.fn()}
      />
    );
    openManaPhilosophy();
    const greedy = screen.getByLabelText('Utility priority') as HTMLInputElement;
    // Raw 0 still floors to a non-zero share once normalized — the UI must
    // never claim an axis reads 0% when the engine will never compute one.
    expect(greedy.getAttribute('aria-valuetext')).not.toBe('0%');
    expect(greedy.getAttribute('aria-valuetext')).not.toBe('0.0%');
    expect(greedy.getAttribute('aria-valuetext')).toBe('0.2%');
  });

  it('moving one slider patches only that axis; the others recompute live from the same weights', () => {
    const update = vi.fn();
    const { rerender } = render(
      <DeckCustomizer
        customization={baseCustomization({
          manaPhilosophy: { reliable: 0, greedy: 0, spelllands: 0, budget: 0 },
        })}
        update={update}
      />
    );
    openManaPhilosophy();
    fireEvent.change(screen.getByLabelText('Utility priority'), { target: { value: '20' } });
    expect(update).toHaveBeenCalledWith({
      manaPhilosophy: { reliable: 0, greedy: 20, spelllands: 0, budget: 0 },
    });

    // Re-render with the patched weights (as the real store round-trip
    // would) — the untouched axes' displayed shares must visibly drop,
    // making the redistribution legible without any bespoke sum-preserving
    // slider math.
    rerender(
      <DeckCustomizer
        customization={baseCustomization({
          manaPhilosophy: { reliable: 0, greedy: 20, spelllands: 0, budget: 0 },
        })}
        update={update}
      />
    );
    expect(screen.getByLabelText('Utility priority').getAttribute('aria-valuetext')).toBe('99.3%');
    expect(screen.getByLabelText('Color fixing priority').getAttribute('aria-valuetext')).toBe(
      '0.2%'
    );
  });

  it('collapsed summary reads Equal blend for a true equal engagement, distinct from Off', () => {
    render(
      <DeckCustomizer
        customization={baseCustomization({
          manaPhilosophy: { reliable: 0, greedy: 0, spelllands: 0, budget: 0 },
        })}
        update={vi.fn()}
      />
    );
    expect(screen.getByText('Equal blend')).toBeTruthy();
  });

  it('collapsed summary names the leaning axis for a skewed blend', () => {
    render(
      <DeckCustomizer
        customization={baseCustomization({
          manaPhilosophy: { reliable: 0, greedy: 20, spelllands: 0, budget: 0 },
        })}
        update={vi.fn()}
      />
    );
    expect(screen.getByText('Utility-leaning')).toBeTruthy();
  });
});

describe('DeckCustomizer — Salt level (native radios)', () => {
  function openSalt() {
    fireEvent.click(screen.getByText('Salt'));
  }

  it('renders the four salt levels as a native radio group with visible descriptions', () => {
    const { container } = render(
      <DeckCustomizer customization={baseCustomization({ saltTolerance: 2 })} update={vi.fn()} />
    );
    openSalt();
    const radios = container.querySelectorAll('.choice-list input[type="radio"]');
    expect(radios).toHaveLength(4);
    expect((radios[2] as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText(/No salt filtering/)).toBeTruthy();
  });

  it('patches saltTolerance when a level is picked', () => {
    const update = vi.fn();
    render(
      <DeckCustomizer customization={baseCustomization({ saltTolerance: 2 })} update={update} />
    );
    openSalt();
    fireEvent.click(screen.getByText('Extra'));
    expect(update).toHaveBeenCalledWith({ saltTolerance: 3 });
  });
});

describe('DeckCustomizer — Target Bracket (Exhibition expectations)', () => {
  it('shows no bracket-1 helper text for any other bracket', () => {
    render(
      <DeckCustomizer customization={baseCustomization({ targetBracket: 3 })} update={vi.fn()} />
    );
    expect(screen.queryByText(/themed build, not a power level/)).toBeNull();
  });

  // E1153: Bracket 2 is no longer called Core; the note names the number.
  it('explains that Exhibition never reads below Bracket 2 once bracket 1 is picked', () => {
    render(
      <DeckCustomizer customization={baseCustomization({ targetBracket: 1 })} update={vi.fn()} />
    );
    expect(screen.getByText(/themed build, not a power level/)).toBeTruthy();
    expect(screen.getByText(/estimate at Bracket 2 or higher/)).toBeTruthy();
  });
});

// Reset was a hand-written list of fields: it missed every field added after
// it (collection strategy, locks, tempo, generation mode, the hidden flags) and
// wiped the saved excluded cards and ban lists, which are app-wide.
describe('DeckCustomizer — Reset', () => {
  // Every field moved off its default, so a field Reset misses shows up.
  const changed = baseCustomization({
    deckFormat: 60,
    mtgFormat: 'brawl',
    landCount: 25,
    nonBasicLandCount: 3,
    landsExplicit: true,
    bannedCards: ['Cyclonic Rift'],
    banLists: [{ id: 'b', name: 'Mine', cards: ['Sol Ring'], isPreset: false, enabled: true }],
    mustIncludeCards: ['Skullclamp'],
    lockedCards: ['Skullclamp'],
    buildAroundCards: ['Impact Tremors'],
    tempBannedCards: ['Arcane Signet'],
    tempMustIncludeCards: ['Bolt'],
    tempDemotedCards: ['Shock'],
    tempTakeLands: ['Mountain'],
    maxCardPrice: 5,
    deckBudget: 50,
    budgetOption: 'budget',
    gameChangerLimit: 'none',
    targetBracket: 4,
    maxRarity: 'rare',
    tinyLeaders: true,
    collectionMode: true,
    collectionStrategy: 'prefer',
    collectionOwnedPercent: 30,
    arenaOnly: true,
    scryfallQuery: 'set:mkm',
    comboCount: 3,
    balancedRoles: false,
    priceSanity: false,
    archetypeBlend: true,
    wholeDeckSearch: false,
    discoveryPicks: false,
    manaPhilosophy: { reliable: 20, greedy: 4, spelllands: 0, budget: 0 },
    ignoreOwnedBudget: true,
    ignoreOwnedRarity: true,
    currency: 'EUR',
    appliedExcludeLists: [{ id: 'x' } as never],
    appliedIncludeLists: [{ id: 'y' } as never],
    tempoAutoDetect: false,
    tempoPacing: 'late-game',
    saltTolerance: 0,
    generationMode: 'historical',
    artThemeTag: 'dragon',
    historicalYear: 1997,
    permanentsOnly: true,
    brewLevel: 1,
  });

  function resetPatch(c: Customization): Partial<Customization> {
    const update = vi.fn();
    render(<DeckCustomizer customization={c} update={update} />);
    fireEvent.click(screen.getByTitle(RESET_TITLE));
    return update.mock.calls.at(-1)![0];
  }

  it('puts every setting back to its default and keeps every preference', () => {
    const patch = resetPatch(changed);
    for (const key of Object.keys(defaultCustomization) as (keyof Customization)[]) {
      const scope = SETTING_SCOPE[key];
      expect(['setting', 'preference', 'format', 'oneShot'], key).toContain(scope);
      if (scope === 'setting') expect(patch[key], key).toEqual(defaultCustomization[key]);
      if (scope === 'preference') expect(patch[key], key).toEqual(changed[key]);
    }
    // The hidden flags have no default value to compare: they go back to unset.
    for (const key of ['priceSanity', 'archetypeBlend', 'wholeDeckSearch', 'discoveryPicks'])
      expect(key in patch && patch[key as keyof Customization], key).toBeUndefined();
  });

  it('keeps the saved excluded cards and ban lists', () => {
    const patch = resetPatch(changed);
    expect(patch.bannedCards).toEqual(['Cyclonic Rift']);
    expect(patch.banLists).toEqual(changed.banLists);
  });

  it("keeps the page's format and restores its own sizes", () => {
    const patch = resetPatch(changed);
    expect(patch).toMatchObject({ mtgFormat: 'brawl', deckFormat: 60, landsExplicit: false });
    expect(patch.landCount).toBe(23);
  });

  it("sets a 99-card deck's lands to EDHREC's suggestion when there is one", () => {
    landSuggestion = { landCount: 35, nonBasicLandCount: 12 };
    const patch = resetPatch(baseCustomization({ landCount: 40, landsExplicit: true }));
    expect(patch).toMatchObject({ landCount: 35, nonBasicLandCount: 12, landsExplicit: false });
  });

  it('tells the page once the reset has applied', () => {
    const calls: string[] = [];
    render(
      <DeckCustomizer
        customization={changed}
        update={() => calls.push('update')}
        onReset={() => calls.push('onReset')}
      />
    );
    fireEvent.click(screen.getByTitle(RESET_TITLE));
    expect(calls).toEqual(['update', 'onReset']);
  });

  it("leaves the one-shot lists to the page's own switches", () => {
    const patch = resetPatch(changed);
    expect(patch.tempBannedCards).toEqual(['Arcane Signet']);
    expect(patch.tempDemotedCards).toEqual(['Shock']);
  });
});
