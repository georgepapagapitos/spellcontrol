// @vitest-environment happy-dom
// The Power tab's rules (STYLE_GUIDE decks § Power tab): the bracket is said
// once, no score reaches a person, a block with nothing to say is absent, and
// no deck-building slang.
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ScryfallCard } from '@/deck-builder/types';
import type { BracketEstimation } from '@/deck-builder/services/deckBuilder/bracketEstimator';
import type { WinConditionAnalysis } from '@/deck-builder/services/winConditions/types';
import { PowerTab, type PowerTabProps } from './PowerTab';
import { BracketBreakdown } from './BracketBreakdown';
import { BRACKET_UPDATE_SEEN_KEY } from './BracketUpdateNotice';

vi.mock('@/lib/cards/use-tagger-ready', () => ({ useTaggerReady: () => true }));
vi.mock('@/lib/deck/use-card-facts-ready', () => ({
  useCardFactsReady: () => ({ ready: true, failed: false, retry: () => undefined }),
}));
const ROLES: Record<string, string> = { Cultivate: 'ramp', 'Swords to Plowshares': 'removal' };
vi.mock('@/deck-builder/services/tagger/client', () => ({
  validateCardRole: (card: { name: string }) => ROLES[card.name] ?? null,
  getCardRole: (name: string) => ROLES[name] ?? null,
  stampedRole: () => null,
  cardMatchesRole: (name: string, role: string) => ROLES[name] === role,
  hasMultipleRoles: () => false,
  getAllCardRoles: (name: string) => (ROLES[name] ? [ROLES[name]] : []),
  getRampSubtype: () => null,
  getRemovalSubtype: () => null,
  getBoardwipeSubtype: () => null,
  getCardDrawSubtype: () => null,
  readsAsProtection: () => false,
  hasTaggerData: () => true,
}));
vi.mock('@/lib/cards/card-tags', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/cards/card-tags')>()),
  useCardTagsReady: () => false,
}));

function card(name: string, type_line: string, oracle_text = ''): ScryfallCard {
  return {
    id: `id-${name}`,
    oracle_id: `o-${name}`,
    name,
    cmc: 2,
    type_line,
    oracle_text,
    color_identity: ['G', 'W'],
    keywords: [],
    image_uris: { normal: `https://img.test/${encodeURIComponent(name)}.jpg` },
    prices: {},
  } as unknown as ScryfallCard;
}

const commander = card('Test Commander', 'Legendary Creature — Elf');
const cards = [
  card(
    'Cultivate',
    'Sorcery',
    'Search your library for up to two basic land cards, reveal those cards, put one onto the battlefield tapped and the other into your hand, then shuffle.'
  ),
  card('Swords to Plowshares', 'Instant', 'Exile target creature.'),
  card('Token Maker', 'Creature — Elf'),
];

function estimation(over: Partial<BracketEstimation> = {}): BracketEstimation {
  return {
    bracket: 2,
    label: 'Battlecruiser',
    softScore: 12,
    hardFloors: [],
    breakdown: {
      gameChangerCount: 0,
      gameChangerNames: [],
      massLandDenialCount: 0,
      massLandDenialNames: [],
      extraTurnCount: 0,
      extraTurnNames: [],
      twoCardComboCount: 0,
      multiCardComboCount: 0,
      fastManaCount: 0,
      fastManaNames: [],
      tutorCount: 0,
      tutorNames: [],
      staxPieceCount: 0,
      staxPieceNames: [],
      averageCmc: 3,
      interactionCount: 1,
    },
    ...over,
  };
}

const win: WinConditionAnalysis = {
  primary: {
    category: 'go-wide',
    label: 'Go-wide tokens',
    summary: 'Test Commander makes tokens (rewards your Elves), 10 token makers, 4 anthems',
    evidence: ['Token Maker'],
    score: 1,
  },
  secondary: [],
  noClearWinCondition: false,
};

function props(over: Partial<PowerTabProps> = {}): PowerTabProps {
  return {
    format: 'commander',
    readOnly: false,
    commandZone: [commander],
    cards,
    deckCardsByName: new Map([commander, ...cards].map((c) => [c.name, c])),
    colorIdentity: ['G', 'W'],
    analysisState: 'ready',
    bracketEstimation: estimation(),
    onSetBracketOverride: vi.fn(),
    podCombos: [],
    winConditions: win,
    ...over,
  };
}

const tab = (over: Partial<PowerTabProps> = {}) =>
  render(
    <MemoryRouter>
      <PowerTab {...props(over)} />
    </MemoryRouter>
  );

function openAll(container: HTMLElement) {
  for (const fold of container.querySelectorAll('details')) {
    fold.open = true;
    fireEvent(fold, new Event('toggle'));
  }
}

const SCORE = /\/100\b|\bpts\b|\bpoints?\b|\bscore\b|power signal|would move/i;
const SLANG = /\benablers?\b|\bpayoffs?\b|\bproducers?\b|\bsettled\b|hard floors?|tribal|typal/i;

beforeEach(() => localStorage.setItem(BRACKET_UPDATE_SEEN_KEY, '1'));

describe('Power tab', () => {
  it('says the bracket once while the working is folded', () => {
    const { container } = tab();
    expect(screen.getByRole('heading', { name: /^Bracket 2\s·\sBattlecruiser$/ })).toBeTruthy();
    expect(container.textContent!.match(/Bracket 2/g)).toHaveLength(1);
    expect(
      screen.getByText(/No Game Changers, no infinite combos, no mass land denial, no extra turns/)
    ).toBeTruthy();
  });

  it('shows no score and no slang, folds opened too', () => {
    const { container } = tab();
    openAll(container);
    expect(container.textContent).not.toMatch(SCORE);
    expect(container.textContent).not.toMatch(SLANG);
  });

  it('keeps the score out of the working for a borderline and a raised estimate', () => {
    for (const est of [estimation({ softScore: 62 }), estimation({ bracket: 3, softScore: 70 })]) {
      const { container, unmount } = tab({ bracketEstimation: est });
      openAll(container);
      expect(container.textContent).not.toMatch(SCORE);
      unmount();
    }
    const breakdown = render(<BracketBreakdown estimation={estimation({ softScore: 62 })} />);
    expect(breakdown.container.textContent).not.toMatch(SCORE);
  });

  it('says a borderline estimate in one line with both sides', () => {
    tab({ bracketEstimation: estimation({ softScore: 62 }) });
    expect(screen.getByText(/^Close call with Bracket 3: .*but no rule/)).toBeTruthy();
  });

  it('names the cards that raise the bracket, with the rule', () => {
    const est = estimation({
      bracket: 3,
      hardFloors: [
        { bracket: 3, reason: '1 Game Changer card', detail: 'Bracket 3 allows three.' },
      ],
      breakdown: {
        ...estimation().breakdown,
        gameChangerCount: 1,
        gameChangerNames: ['Rhystic Study'],
      },
    });
    tab({ bracketEstimation: est });
    expect(screen.getByText(/1 Game Changer: Rhystic Study\./)).toBeTruthy();
    expect(screen.getByText('Brackets 1 and 2 allow no Game Changers.')).toBeTruthy();
  });

  it('says how it wins plainly, with the cards as buttons', () => {
    tab();
    expect(
      screen.getByText(/Wins by going wide with tokens\. Tokens keep coming from Test Commander\./)
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Preview Token Maker' })).toBeTruthy();
  });

  it('leaves out every block that has nothing to say', () => {
    const { container } = tab({
      winConditions: { primary: null, secondary: [], noClearWinCondition: false },
    });
    expect(container.querySelector('.power-plays')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Combos' })).toBeNull();
    expect(container.textContent).not.toMatch(/no combos|no complete combos|other themes/i);
    expect(screen.queryByRole('button', { name: /^Board wipes,/ })).toBeNull();
    for (const s of container.querySelectorAll('.power-section, .power-counts')) {
      expect(s.textContent?.trim()).not.toBe('');
    }
  });

  it('names counts for a screen reader and opens their cards', () => {
    tab();
    fireEvent.click(screen.getByRole('button', { name: 'Removal, 1 card' }));
    expect(screen.getByRole('dialog', { name: 'Removal' })).toBeTruthy();
  });

  it('states what nothing answers in one line', () => {
    tab();
    expect(screen.getByRole('button', { name: 'Creatures, 1 card' })).toBeTruthy();
    expect(
      screen.getByText(
        'Nothing here deals with artifacts, enchantments, planeswalkers or graveyards.'
      )
    ).toBeTruthy();
  });

  it('has the stated-bracket control for the owner, and none on a shared deck', () => {
    const set = vi.fn();
    const owner = tab({ onSetBracketOverride: set });
    fireEvent.click(screen.getByRole('button', { name: 'Change bracket' }));
    fireEvent.click(screen.getByRole('option', { name: /4 · High-Power/ }));
    expect(set).toHaveBeenCalledWith(4);
    expect(screen.getByRole('button', { name: 'Share with your pod' })).toBeTruthy();
    owner.unmount();
    tab({ readOnly: true, onSetBracketOverride: undefined });
    expect(screen.queryByRole('button', { name: /Change bracket|Share with your pod/ })).toBeNull();
    expect(screen.getByRole('heading', { name: 'What the cards do' })).toBeTruthy();
  });

  it('shows the stated bracket in the heading and the estimate beside it', () => {
    tab({ bracketOverride: 3 });
    expect(screen.getByRole('heading', { name: /^Bracket 3\s·\sClash$/ })).toBeTruthy();
    expect(screen.getByText(/You set this\. The list plays/)).toBeTruthy();
  });

  it('reads a floor while combos are uncounted and claims nothing about them', () => {
    const retry = vi.fn();
    const { container } = tab({
      bracketMissesCombos: true,
      combosError: 'Too many requests.',
      onRetryCombos: retry,
    });
    expect(
      screen.getByRole('heading', { name: /^At least Bracket 2\s·\sBattlecruiser$/ })
    ).toBeTruthy();
    expect(container.textContent).not.toMatch(/infinite combos/);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(retry).toHaveBeenCalled();
  });

  it('holds its place while the estimate loads and offers Retry when it fails', () => {
    const pending = tab({ bracketEstimation: undefined, analysisState: 'pending' });
    expect(screen.getByRole('heading', { name: 'Estimating bracket…' })).toBeTruthy();
    pending.unmount();
    const retry = vi.fn();
    tab({ bracketEstimation: undefined, analysisState: 'error', onRetryAnalysis: retry });
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(retry).toHaveBeenCalled();
  });

  it('asks for a commander or for cards when there are none', () => {
    const choose = vi.fn();
    const first = tab({ commandZone: [], bracketEstimation: undefined, onChooseCommander: choose });
    fireEvent.click(screen.getByRole('button', { name: 'Choose a commander' }));
    expect(choose).toHaveBeenCalled();
    first.unmount();
    const { container } = tab({ cards: [] });
    expect(container.textContent).toBe('Add cards to see the bracket and how the deck plays.');
  });

  it('says an unfinished list can still change', () => {
    tab();
    expect(screen.getByText('4 of 100 cards so far, so this can change.')).toBeTruthy();
  });
});

describe('Power tab, short facts', () => {
  const changers = Array.from({ length: 9 }, (_, i) => `Changer ${i + 1}`);
  const stacked = estimation({
    bracket: 5,
    hardFloors: [
      {
        bracket: 5,
        reason: '9 Game Changer cards',
        detail: 'These cards take over a game on their own. Bracket 4 allows up to six.',
      },
    ],
    breakdown: { ...estimation().breakdown, gameChangerCount: 9, gameChangerNames: changers },
  });

  it('names three cards, holds the rest a tap away and gives one sentence why', () => {
    const { container } = tab({ bracketEstimation: stacked });
    const head = container.querySelector('.power-head')!;
    expect(head.textContent).toContain('Changer 1, Changer 2, Changer 3 and 6 more.');
    expect(head.textContent).not.toContain('Changer 4');
    expect(head.textContent).toContain('Bracket 4 allows up to six Game Changers.');
    expect(head.textContent).not.toContain('take over a game');
    fireEvent.click(screen.getByRole('button', { name: '6 more: show all of Game Changers' }));
    expect(screen.getByRole('dialog', { name: 'Game Changers' }).textContent).toContain(
      'Changer 9'
    );
  });

  it('names the card that wins, and states no way to win off a creature count', () => {
    const path = (category: 'alt-win' | 'combat', summary: string, evidence: string[]) => ({
      category,
      label: category,
      summary,
      evidence,
      score: 1,
    });
    const oracle = tab({
      winConditions: {
        primary: null,
        secondary: [path('alt-win', '1 alternate win-condition card', ["Thassa's Oracle"])],
        noClearWinCondition: false,
      },
    });
    expect(screen.getByText(/Thassa's Oracle says you win the game\./)).toBeTruthy();
    oracle.unmount();
    const { container } = tab({
      winConditions: {
        primary: path('combat', '30 creatures for combat', []),
        secondary: [],
        noClearWinCondition: false,
      },
    });
    expect(container.querySelector('.power-plays')).toBeNull();
    expect(container.textContent).not.toMatch(/wins by|attacking/i);
  });

  it('names the shared creature type, and guesses no other theme name', () => {
    const elves = Array.from({ length: 12 }, (_, i) => card(`Elf ${i}`, 'Creature — Elf'));
    const headed = tab({ cards: [...cards, ...elves] });
    expect(screen.getByRole('heading', { name: 'Elves' })).toBeTruthy();
    headed.unmount();
    const { container } = tab();
    expect(screen.getByRole('heading', { name: 'How it wins' })).toBeTruthy();
    expect(container.textContent).not.toMatch(/other themes|aristocrats/i);
  });

  it('labels the stack tile to fit a phone, and says which spells in a sentence', () => {
    const { container } = tab({
      colorIdentity: ['U'],
      cards: [...cards, card('Counterspell', 'Instant', 'Counter target spell.')],
    });
    expect(screen.getByRole('button', { name: 'Spells, 1 card' })).toBeTruthy();
    expect(container.textContent).not.toContain('Spells on the stack');
  });
});

describe('Power tab, names with commas', () => {
  it('separates them so one card never reads as two', () => {
    const names = ['Kozilek, Butcher of Truth', 'Blood Moon'];
    const { container } = tab({
      bracketEstimation: estimation({
        breakdown: {
          ...estimation().breakdown,
          massLandDenialCount: 2,
          massLandDenialNames: names,
        },
      }),
    });
    expect(container.querySelector('.power-head-facts')!.textContent).toContain(names.join('; '));
  });
});

describe('Power tab, combos unchecked', () => {
  const moon = (bracket: 3 | 5) =>
    estimation({
      bracket,
      hardFloors: [{ bracket, reason: 'Mass land denial (Blood Moon)' }],
      breakdown: {
        ...estimation().breakdown,
        massLandDenialCount: 1,
        massLandDenialNames: ['Blood Moon'],
      },
    });

  it('keeps what the cards prove, and Share, and says only that combos are unchecked', () => {
    const { container } = tab({
      bracketEstimation: moon(5),
      bracketMissesCombos: true,
      combosError: 'Down',
      onRetryCombos: vi.fn(),
    });
    expect(screen.getByRole('heading', { name: /^Bracket 5\s·\sUnlimited$/ })).toBeTruthy();
    const head = container.querySelector('.power-head')!;
    expect(head.textContent).toContain('Mass land denial: Blood Moon.');
    expect(head.textContent).toContain("Couldn't check combos.");
    expect(head.textContent).not.toMatch(/at least|may be higher|infinite combos/i);
    expect(screen.getByRole('button', { name: 'Share with your pod' })).toBeTruthy();
  });

  it('says a floor below 5', () => {
    tab({ bracketEstimation: moon(3), bracketMissesCombos: true, combosError: 'Down' });
    expect(screen.getByRole('heading', { name: /^At least Bracket 3\s·/ })).toBeTruthy();
  });
});

describe('Power tab, names what it means', () => {
  const path = (category: 'voltron' | 'aristocrats', summary: string) => ({
    primary: { category, label: category, summary, evidence: [], score: 1 },
    secondary: [],
    noClearWinCondition: false,
  });

  it('counts Auras by type line, not from the path', () => {
    const auras = Array.from({ length: 3 }, (_, i) =>
      card(`Aura ${i}`, 'Enchantment — Aura', 'Enchant creature')
    );
    const { container } = tab({
      cards: [...cards, ...auras],
      winConditions: path('voltron', '0 equipment, 1 aura'),
    });
    expect(container.querySelector('.power-plays')!.textContent).toMatch(
      /The\sdeck\shas\s3\sAuras\./
    );
  });

  it('says "Sacrifice", not the archetype slang', () => {
    tab({ winConditions: path('aristocrats', '11 sacrifice outlets') });
    expect(screen.getByRole('heading', { name: 'Sacrifice' })).toBeTruthy();
  });

  it('names fast mana in the rule that decides', () => {
    const { container } = tab({
      bracketEstimation: estimation({
        bracket: 4,
        hardFloors: [{ bracket: 4, reason: 'A fast mana Game Changer (Mana Vault)' }],
      }),
    });
    expect(container.querySelector('.power-head')!.textContent).toContain(
      'Bracket 3 allows no fast mana Game Changers.'
    );
  });

  it('does not say "no extra turns" over a card that takes two', () => {
    const teferi = card(
      'Teferi, Master of Time',
      'Legendary Planeswalker — Teferi',
      '−10: Take two extra turns after this one.'
    );
    const { container } = tab({
      cards: [...cards, teferi],
      deckCardsByName: new Map([...cards, teferi].map((c) => [c.name, c])),
    });
    expect(container.querySelector('.power-head')!.textContent).not.toContain('no extra turns');
  });

  it('says how the counts were made', () => {
    const { container } = tab();
    expect(container.textContent).toContain(
      'Counted from card text, your commander aside. A few cards may be missed.'
    );
  });
});
