// @vitest-environment happy-dom
import { cleanup, render, screen, fireEvent, act } from '@testing-library/react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { DeckIdentityCard, type DeckIdentityCardProps } from './DeckIdentityCard';
import { Archetype } from '@/deck-builder/types';
import type {
  ValidationCheck,
  ValidationResult,
} from '@/deck-builder/services/deckBuilder/validationChecklist';
import { getCommanderStats, type CommanderStats } from '@/lib/discover/aggregates-client';

// Stub the CDN thumb resolver. Rendering the card calls `useCardThumb(commanderName)`,
// which schedules a fire-and-forget `getCardsByNames` fetch (card-thumbs.ts) that, with
// no network in the test, logs `[Scryfall] Collection batch failed` *after* the test ends —
// racing vitest's worker teardown into `EnvironmentTeardownError: Closing rpc while
// "onUserConsoleLog" was pending`. Stubbing the hook removes the async fetch at the source.
vi.mock('@/lib/cards/card-thumbs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/cards/card-thumbs')>()),
  useCardThumb: () => undefined,
}));

// Commander-popularity stat's own fetch — stubbed per-test below.
vi.mock('@/lib/discover/aggregates-client', () => ({ getCommanderStats: vi.fn() }));

// ── Fixtures ──────────────────────────────────────────────────────────────────

/** Build a ValidationResult from a check list, computing the roll-up counts. */
function makeValidation(checks: ValidationCheck[]): ValidationResult {
  return {
    checks,
    passCount: checks.filter((c) => c.status === 'pass').length,
    total: checks.length,
    hardFails: checks.filter((c) => c.status === 'fail').length,
  };
}

const PASS = (id: string): ValidationCheck => ({ id, label: id, status: 'pass', detail: 'ok' });

const base: DeckIdentityCardProps = {
  commander: null,
  format: 'commander',
  analysisState: 'ready',
  validation: makeValidation([PASS('size'), PASS('identity')]),
  identity: null,
};

function renderCard(overrides: Partial<DeckIdentityCardProps> = {}) {
  return render(<DeckIdentityCard {...base} {...overrides} />);
}

/** Match by an element's full (whitespace-collapsed) textContent across common text elements. */
function hasText(re: RegExp): boolean {
  return Array.from(document.querySelectorAll('p, span, strong, li, h4')).some((el) =>
    re.test((el.textContent ?? '').replace(/\s+/g, ' ').trim())
  );
}

/** A row's parts (its child elements) read as one line, space-separated. */
function rowText(el: Element): string {
  return Array.from(el.children)
    .map((c) => (c.textContent ?? '').trim())
    .filter(Boolean)
    .join(' ');
}

/** Each listed check as "glyph label detail". */
function checkRows(): string[] {
  return Array.from(document.querySelectorAll('.deck-identity-card-check')).map(rowText);
}

describe('DeckIdentityCard', () => {
  // ── Deck checks: every check, with its number ─────────────────────────────

  it('lists every check with its detail, passes included', () => {
    renderCard();
    expect(checkRows()).toEqual(['✓ size ok', '✓ identity ok']);
    // Each row states its fact; no score of passes rolls them up.
    expect(document.body.textContent).not.toMatch(/\d+ of \d+ pass/);
  });

  it('never repeats the verdict words the strip owns ("All clear", "N to fix")', () => {
    const checks: ValidationCheck[] = [
      { id: 'size', label: 'Deck size', status: 'fail', detail: '98 / 100 cards' },
      PASS('curve'),
    ];
    renderCard({ validation: makeValidation(checks) });
    expect(hasText(/All clear|to fix|to tune/)).toBe(false);
  });

  it('grades nothing: no score, band or headline', () => {
    const { container } = renderCard();
    expect(container.textContent).not.toMatch(/Build health|Dialed in|Needs work|Plays well/);
  });

  it('marks a broken rule with its own glyph, not color alone', () => {
    const checks: ValidationCheck[] = [
      { id: 'size', label: 'Deck size', status: 'fail', detail: '98 / 100 cards' },
      PASS('identity'),
    ];
    const { container } = renderCard({ validation: makeValidation(checks) });
    expect(checkRows()).toEqual(['✗ Deck size 98 / 100 cards', '✓ identity ok']);
    expect(container.querySelector('.deck-identity-card-check.is-fail')).not.toBeNull();
  });

  // ── UX-311: a check that needs work links to the Coach lane that fixes it ─

  it('offers "Fix in Coach" on a missing mana color', () => {
    const onNavigate = vi.fn();
    const checks: ValidationCheck[] = [
      { id: 'colors', label: 'Mana colors', status: 'fail', detail: 'no blue source' },
    ];
    renderCard({ validation: makeValidation(checks), onNavigate });
    fireEvent.click(
      screen.getByRole('button', { name: 'Mana colors no blue source, fix in Coach' })
    );
    expect(onNavigate).toHaveBeenCalledWith('lands');
  });

  it('offers no fix link on a hard rule or a passing check', () => {
    const checks: ValidationCheck[] = [
      { id: 'size', label: 'Deck size', status: 'fail', detail: '98 / 100 cards' },
      { id: 'identity', label: 'Commander identity', status: 'fail', detail: '2 off-color' },
      { id: 'singleton', label: 'Singleton', status: 'fail', detail: '1 duplicate' },
      { id: 'ramp', label: 'Ramp count', status: 'pass', detail: '12 / 10' },
    ];
    renderCard({ validation: makeValidation(checks), onNavigate: vi.fn() });
    // Hard rules need card edits in the list; a pass needs nothing.
    expect(screen.queryAllByRole('button', { name: /fix in Coach/i })).toHaveLength(0);
  });

  it('offers no fix link without onNavigate', () => {
    renderCard({
      validation: makeValidation([
        { id: 'ramp', label: 'Ramp count', status: 'fail', detail: '4 / 10' },
      ]),
    });
    expect(screen.queryAllByRole('button', { name: /fix in Coach/i })).toHaveLength(0);
  });

  // ── One fact, one place ──────────────────────────────────────────────────

  it('repeats none of the page hero: no commander names, art, bracket or brand mark', () => {
    // The card leads the stats under the deck list, and the hero right above
    // the list already carries the commander art, the names, the format and
    // the bracket.
    const commander = {
      name: "Atraxa, Praetors' Voice",
      color_identity: ['W', 'U', 'B', 'G'],
      image_uris: { art_crop: 'https://example.test/atraxa.jpg' },
    } as unknown as DeckIdentityCardProps['commander'];
    const partnerCommander = {
      name: 'Tymna the Weaver',
      color_identity: ['W', 'B'],
    } as unknown as DeckIdentityCardProps['partnerCommander'];
    const { container } = renderCard({ commander, partnerCommander });
    expect(hasText(/Atraxa|Tymna|Bracket|SpellControl/)).toBe(false);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('h2')).toBeNull();
  });

  // ── Plays as ─────────────────────────────────────────────────────────────

  const identity = { archetypeLabel: 'Voltron', pacingShort: 'Late game', themes: [] };

  it('leads with what the deck plays as, and mounts the radar without an expander', async () => {
    // Load the lazy radar's module before rendering. Waiting for it with the
    // default 1s findBy timed out under the full suite with coverage, where
    // transforming the chunk alone can take longer.
    await import('./PlaystyleRadar');
    const { container } = renderCard({ identity });
    expect(screen.getByRole('heading', { level: 4, name: 'Voltron' })).toBeTruthy();
    expect(hasText(/^Late game$/)).toBe(true);
    expect(container.querySelector('.deck-identity-card-radar')).not.toBeNull();
    // Wait for the lazy radar itself. Its "What is playstyle radar?" tip is a
    // button, so this asserts in the state that used to fail on CI: the old
    // unanchored /playstyle/ passed or failed on whether the radar's chunk had
    // resolved yet (module-cache order across files), and red main skips the
    // deploy. No "Playstyle" expander means no button NAMED Playstyle.
    await screen.findByRole('button', { name: 'What is playstyle radar?' });
    expect(screen.queryByRole('button', { name: /^playstyle/i })).toBeNull();
  });

  it('says how the deck is built, with the numbers the radar shows', () => {
    const equipment = Array.from({ length: 13 }, (_, i) => ({
      name: `Blade ${i}`,
      type_line: 'Artifact — Equipment',
      oracle_text: 'Equip {2}',
      cmc: 2,
    }));
    const sram = {
      name: 'Sram',
      type_line: 'Legendary Creature — Dwarf Advisor',
      oracle_text: 'Whenever you cast an Aura, Equipment, or Vehicle spell, draw a card.',
      cmc: 2,
    };
    const land = { name: 'Plains', type_line: 'Basic Land — Plains', oracle_text: '', cmc: 0 };
    renderCard({
      identity,
      winCategory: 'voltron',
      commander: sram as unknown as DeckIdentityCardProps['commander'],
      cards: [sram, ...equipment, land] as unknown as DeckIdentityCardProps['cards'],
    });
    // The 99, as the Power tab counts them: the commander is not one of them.
    expect(hasText(/^13 of 13 spells build the Equipment \/ Voltron engine\.$/)).toBe(true);
  });

  it('shows the archetype as plain text when onSetArchetypeOverride is absent', () => {
    renderCard({ identity });
    expect(screen.queryByRole('button', { name: /change deck archetype/i })).toBeNull();
  });

  it('the picker trigger says whose call it is, and sets an override on pick', () => {
    const onSet = vi.fn();
    renderCard({ identity, archetypeOverride: null, onSetArchetypeOverride: onSet });

    const trigger = screen.getByRole('button', { name: /change deck archetype/i });
    expect(trigger.textContent).toContain('Auto');

    act(() => {
      fireEvent.click(trigger);
    });
    act(() => {
      fireEvent.click(screen.getByRole('option', { name: 'Tribal' }));
    });
    expect(onSet).toHaveBeenCalledWith(Archetype.TRIBAL);
  });

  it('clears the override back to auto when "Auto" is picked', () => {
    const onSet = vi.fn();
    renderCard({
      identity: { ...identity, archetypeLabel: 'Tribal' },
      archetypeOverride: Archetype.TRIBAL,
      onSetArchetypeOverride: onSet,
    });

    const trigger = screen.getByRole('button', { name: /change deck archetype/i });
    expect(trigger.textContent).toContain('Your pick');
    act(() => {
      fireEvent.click(trigger);
    });
    expect(screen.getByRole('option', { name: 'Tribal' }).getAttribute('aria-selected')).toBe(
      'true'
    );
    act(() => {
      fireEvent.click(screen.getByRole('option', { name: 'Auto' }));
    });
    expect(onSet).toHaveBeenCalledWith(null);
  });

  it('does not render a picker for non-commander decks (no identity)', () => {
    renderCard({ identity: null, onSetArchetypeOverride: vi.fn() });
    expect(screen.queryByRole('button', { name: /change deck archetype/i })).toBeNull();
    // Nothing certain to say: no "Plays as" line at all.
    expect(screen.queryByRole('heading', { level: 4 })).toBeNull();
    expect(screen.queryByText('Plays as')).toBeNull();
  });
});

// ── Commander popularity stat (social W4) ────────────────────────────────────

const commanderWithId = {
  name: "Atraxa, Praetors' Voice",
  oracle_id: 'oracle-atraxa',
  color_identity: ['W', 'U', 'B', 'G'],
} as unknown as DeckIdentityCardProps['commander'];

const fixtureStats: CommanderStats = {
  commanderKey: 'oracle-atraxa',
  commanderName: "Atraxa, Praetors' Voice",
  partnerName: null,
  deckCount: 156,
  avgBracket: null,
  bracketSampleCount: 0,
  budgetDistribution: { low: null, mid: null, high: null },
  topCards: [],
};

describe('DeckIdentityCard — commander popularity stat', () => {
  beforeEach(() => {
    vi.mocked(getCommanderStats).mockReset();
  });

  it('fetches commander stats once per commanderKey change, not per re-render', async () => {
    const mock = vi.mocked(getCommanderStats).mockResolvedValue(fixtureStats);
    const { rerender } = renderCard({ commander: commanderWithId });
    await act(async () => {
      await Promise.resolve();
    });
    expect(mock).toHaveBeenCalledTimes(1);
    expect(mock).toHaveBeenCalledWith('oracle-atraxa');

    // Re-render with the same commander (same oracle_id) — must not refetch.
    rerender(<DeckIdentityCard {...base} commander={commanderWithId} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it('does not fetch when commander is null', async () => {
    const mock = vi.mocked(getCommanderStats);
    renderCard({ commander: null });
    await act(async () => {
      await Promise.resolve();
    });
    expect(mock).not.toHaveBeenCalled();
  });

  it('does not fetch for a paupercommander deck (no EDHREC data there either)', async () => {
    const mock = vi.mocked(getCommanderStats);
    renderCard({ commander: commanderWithId, format: 'paupercommander' });
    await act(async () => {
      await Promise.resolve();
    });
    expect(mock).not.toHaveBeenCalled();
  });

  it('does not set state after unmount while a stats fetch is in flight', async () => {
    let resolveStats: (v: CommanderStats | null) => void = () => {};
    const pending = new Promise<CommanderStats | null>((resolve) => {
      resolveStats = resolve;
    });
    vi.mocked(getCommanderStats).mockReturnValue(pending);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const { unmount } = renderCard({ commander: commanderWithId });
    unmount();
    await act(async () => {
      resolveStats(fixtureStats);
      await pending;
    });

    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it('renders the blended stat once both the threaded edhrecNumDecks prop and the platform count are ready', async () => {
    vi.mocked(getCommanderStats).mockResolvedValue(fixtureStats);
    renderCard({
      commander: commanderWithId,
      edhrecNumDecks: 12400,
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(hasText(/156 on SpellControl · 12,400 on EDHREC/)).toBe(true);
  });
});

describe('DeckIdentityCard: "Plays as" without a named archetype', () => {
  const creatures = (n: number, subtype: string) =>
    Array.from({ length: n }, (_, i) => ({
      name: `${subtype} ${i}`,
      type_line: `Creature — ${subtype}`,
      oracle_text: '',
      cmc: 2,
    }));
  const boss = { name: 'Boss', type_line: 'Legendary Creature — Human', oracle_text: '', cmc: 3 };
  const unnamed = { archetypeLabel: null, pacingShort: 'Midrange', themes: [] };
  const heading = (cards: object[], winCategory?: 'voltron' | 'combat', lead: object = boss) => {
    renderCard({
      identity: unnamed,
      winCategory,
      commander: lead as unknown as DeckIdentityCardProps['commander'],
      cards: [lead, ...cards] as unknown as DeckIdentityCardProps['cards'],
    });
    return screen.queryByRole('heading', { level: 4 })?.textContent ?? null;
  };

  it('names the creature type most creatures share', () => {
    expect(heading([...creatures(14, 'Vampire'), ...creatures(5, 'Zombie')])).toBe('Vampires');
  });

  it.each([
    ['Elf', 'Elves'],
    ['Dwarf', 'Dwarves'],
    ['Wolf', 'Wolves'],
    ['Merfolk', 'Merfolk'],
    ['Eldrazi', 'Eldrazi'],
  ])('spells the plural of %s as %s', (type, plural) => {
    expect(heading(creatures(14, type))).toBe(plural);
  });

  it('names Humans only when something asks for them', () => {
    expect(heading(creatures(14, 'Human'))).toBeNull();
    const mikaeus = {
      ...boss,
      oracle_text:
        'Whenever a Human deals damage to you, destroy it. Other non-Human creatures you control get +1/+1.',
    };
    expect(heading(creatures(14, 'Human'), undefined, mikaeus)).toBeNull();
    cleanup();
    const general = { ...boss, oracle_text: 'Other Humans you control get +1/+1.' };
    expect(heading(creatures(14, 'Human'), undefined, general)).toBe('Humans');
  });

  it('else the path the win panel names', () => {
    expect(heading(creatures(5, 'Zombie'), 'voltron')).toBe('Voltron');
  });

  it('else says nothing', () => {
    expect(heading(creatures(5, 'Zombie'), 'combat')).toBeNull();
    expect(screen.queryByText('Plays as')).toBeNull();
  });
});
