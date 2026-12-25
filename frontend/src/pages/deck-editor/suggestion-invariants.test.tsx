// @vitest-environment happy-dom
// Suggestions broke hard rules: a second copy of a singleton, the commander in
// the 99, banned and off-color cards, cards over the deck's own price cap. This
// runs every suggestion surface, and every suggestion apply, over decks of each
// shape and fill, with a collection that holds banned spares, and holds each
// row to the rules.
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { act, render, renderHook, screen, cleanup } from '@testing-library/react';
import 'fake-indexeddb/auto';
import { MemoryRouter } from 'react-router-dom';
import type { GapAnalysisCard, ScryfallCard } from '@/deck-builder/types';
import type { EnrichedCard } from '@/types/index';
import type { Deck, DeckCard } from '@/store/decks';
import type { Change } from '@/lib/coach/deck-change';

const world = vi.hoisted(() => ({
  cards: new Map<string, unknown>(),
}));

vi.mock('@/lib/sync', () => ({
  persistDecksState: vi.fn().mockResolvedValue(undefined),
  persistCubesState: vi.fn().mockResolvedValue(undefined),
  persistCollectionState: vi.fn().mockResolvedValue(undefined),
}));
// A ban newer than this device's card data.
const banned = vi.hoisted(() => new Set(['Banned Since']));
vi.mock('@/lib/deck/use-ban-list', () => ({ useBanList: () => banned }));
vi.mock('@/lib/cards/card-thumbs', () => ({ useCardThumb: () => undefined }));
vi.mock('@/lib/api', () => ({ useSetMap: () => ({}) }));
vi.mock('@/lib/discover/aggregates-client', () => ({
  getCommanderStats: () => Promise.resolve(null),
}));
vi.mock('@/deck-builder/services/scryfall/client', async (orig) => {
  const all = () => [...(world.cards as Map<string, ScryfallCard>).values()];
  return {
    ...(await orig<typeof import('@/deck-builder/services/scryfall/client')>()),
    getCardByName: async (name: string) => world.cards.get(name) ?? null,
    getCachedCard: (name: string) => world.cards.get(name),
    getCardsByNames: async (names: string[]) =>
      new Map(names.flatMap((n) => (world.cards.has(n) ? [[n, world.cards.get(n)]] : []))),
    // A search honors its color filter; an empty one means "anything".
    searchCards: async (_q: string, identity: string[]) => ({
      data: all().filter(
        (c) => identity.length === 0 || c.color_identity.every((k) => identity.includes(k))
      ),
    }),
  };
});
vi.mock('@/deck-builder/services/tagger/client', async (orig) => ({
  ...(await orig<typeof import('@/deck-builder/services/tagger/client')>()),
  loadTaggerData: async () => null,
  getCardRole: () => 'ramp',
  cardMatchesRole: (_n: string, role: string) => role === 'ramp',
  hasTaggerData: () => true,
}));
vi.mock('@/deck-builder/services/substitutes', async (orig) => ({
  ...(await orig<typeof import('@/deck-builder/services/substitutes')>()),
  prepareSubstituteRanking: async () => false,
}));
// EDHREC lists every card here as similar, so only the rules can keep one off.
vi.mock('@/deck-builder/services/deckBuilder/cardSimilar', async (orig) => ({
  ...(await orig<typeof import('@/deck-builder/services/deckBuilder/cardSimilar')>()),
  loadCardSimilar: async () => ({}),
  getSimilarRank: () => new Map([...world.cards.keys()].map((name, i) => [name, i] as const)),
}));
vi.mock('@/lib/search/use-search-cards', () => ({ useSearchCards: () => ({ results: [] }) }));
vi.mock('@/components/deck/useSubstituteRanking', () => ({ useSubstituteRanking: () => false }));
vi.mock('@/deck-builder/services/deckBuilder/commanderDeckAnalysis', async (orig) => ({
  ...(await orig<typeof import('@/deck-builder/services/deckBuilder/commanderDeckAnalysis')>()),
  analyzeCommanderDeck: vi.fn(async () => null),
  detectCombosForAnalysis: vi.fn(async () => []),
}));
vi.mock('@/lib/deck-analysis/deck-analysis-cache', () => ({
  readCachedAnalysis: vi.fn(async () => null),
  writeCachedAnalysis: vi.fn(),
}));

import { useDecksStore } from '@/store/decks';
import { DECK_FORMAT_CONFIGS } from '@/deck-builder/lib/constants/archetypes';
import { CardSearchPanel } from '@/components/deck/CardSearchPanel';
import { useSimilarCards } from '@/components/deck/useSimilarCards';
import { useListedSimilar } from '@/components/deck/useListedSimilar';
import { buildCoachChanges } from '@/lib/coach/coach-changes';
import { coachDeckSettings, settingsChecker, fitsSettings } from '@/lib/coach/deck-settings-fit';
import { replaceCuts } from '@/lib/coach/replace-cuts';
import { buildCostPlan } from '@/deck-builder/services/deckBuilder/costAnalyzer';
import { useDeckAnalysisData } from './use-deck-analysis-data';
import { useDeckRefineData } from './use-deck-refine-data';
import { useDeckAddFlow } from './use-deck-add-flow';
import { useDeckCoachApply } from './use-deck-coach-apply';
import { useDeckCardRenderers } from './use-deck-card-renderers';

const card = (name: string, colors = '', over: Partial<ScryfallCard> = {}): ScryfallCard => {
  const c = {
    id: `sf-${name}`,
    oracle_id: `o-${name}`,
    name,
    cmc: 2,
    type_line: 'Artifact',
    color_identity: colors.split(''),
    keywords: [],
    rarity: 'common',
    prices: { usd: '1.00' },
    legalities: { commander: 'legal' },
    ...over,
  } as ScryfallCard;
  world.cards.set(name, c);
  return c;
};

// ── The world ──────────────────────────────────────────────────────────────
const POOL = [
  card('White Rock', 'W'),
  card('Blue Rock', 'U'),
  card('Black Rock', 'B'),
  card('Red Rock', 'R'),
  card('Green Rock', 'G'),
  card('Gold Rock', 'GW'),
  card('Plain Rock'),
  card('Other Rock'),
  card('Banned Rock', '', { legalities: { commander: 'banned' } }),
  card('Banned Since'),
  card('Silver Rock', '', { legalities: { commander: 'not_legal' } }),
  card('Old Data Rock', '', { legalities: undefined }),
  card('Pricey Rock', '', { prices: { usd: '40.00' } }),
];
const COMMANDERS = {
  mono: [card('Mono Legend', 'G')],
  two: [card('Two Legend', 'GW')],
  five: [card('Five Legend', 'WUBRG')],
  colorless: [card('Colorless Legend')],
  partner: [
    card('Partner One', 'W', { keywords: ['Partner'] }),
    card('Partner Two', 'B', { keywords: ['Partner'] }),
  ],
  background: [
    card('Background Hero', 'R', { oracle_text: 'Choose a Background' }),
    card('Noble Background', 'G', { type_line: 'Legendary Enchantment — Background' }),
  ],
};
const ROWS = POOL.concat(Object.values(COMMANDERS).flat());

const FILLS = ['empty', 'half', 'full', 'over', 'illegal'] as const;
const filler = (n: number): DeckCard[] =>
  Array.from({ length: n }, (_, i) => ({
    slotId: `f${i}`,
    card: card(`Filler ${i}`),
    allocatedCopyId: null,
  }));
const slot = (c: ScryfallCard, id = `s-${c.name}`): DeckCard => ({
  slotId: id,
  card: c,
  allocatedCopyId: null,
});
const held = [world.cards.get('Plain Rock') as ScryfallCard];

function makeDeck(shape: keyof typeof COMMANDERS, fill: (typeof FILLS)[number]): Deck {
  const [commander, partnerCommander = null] = COMMANDERS[shape];
  const size = 99 - (partnerCommander ? 1 : 0);
  const cards = {
    empty: [],
    half: [...held.map((c) => slot(c)), ...filler(49)],
    full: [...held.map((c) => slot(c)), ...filler(size - 1)],
    over: [...held.map((c) => slot(c)), ...filler(size + 1)],
    illegal: [
      ...held.map((c) => slot(c)),
      slot(held[0], 'dupe'),
      slot(world.cards.get('Banned Rock') as ScryfallCard),
      slot(world.cards.get('Blue Rock') as ScryfallCard),
      ...filler(20),
    ],
  }[fill];
  return {
    id: 'deck',
    name: 'Panel',
    source: 'manual',
    format: 'commander',
    commander,
    partnerCommander,
    commanderAllocatedCopyId: null,
    partnerCommanderAllocatedCopyId: null,
    cards,
    sideboard: [],
    considering: [],
    generationContext: null,
    color: '#000',
    createdAt: 0,
    updatedAt: 0,
  } as unknown as Deck;
}

const PANEL = (Object.keys(COMMANDERS) as (keyof typeof COMMANDERS)[]).flatMap((shape) =>
  FILLS.map((fill) => [shape, fill] as const)
);

// ── The rules, written out independently of the app's own check ────────────
const commandersOf = (d: Deck) =>
  [d.commander, d.partnerCommander].filter((c): c is ScryfallCard => !!c);

function copyRule(name: string, deck: Deck, removing?: string): string | null {
  if (commandersOf(deck).some((c) => c.name === name)) return 'commander';
  if (deck.cards.some((c) => c.slotId !== removing && c.card.name === name)) return 'duplicate';
  return null;
}

function hardRule(name: string, deck: Deck, removing?: string): string | null {
  const c = world.cards.get(name) as ScryfallCard;
  const status = c.legalities?.commander;
  if (name === 'Banned Since' || (status && status !== 'legal')) return 'illegal';
  const identity = new Set(commandersOf(deck).flatMap((k) => k.color_identity));
  if (c.color_identity.some((k) => !identity.has(k))) return 'off-color';
  return copyRule(name, deck, removing);
}

const tally = new Map<string, { rows: number; bad: string[] }>();
function row(surface: string, name: string, broken: string | null, where: string) {
  const t = tally.get(surface) ?? { rows: 0, bad: [] };
  t.rows++;
  if (broken) t.bad.push(`${where}: ${name} (${broken})`);
  tally.set(surface, t);
}

const owned: EnrichedCard[] = ROWS.map(
  (c) =>
    ({
      copyId: `copy-${c.name}`,
      name: c.name,
      scryfallId: c.id,
      typeLine: c.type_line,
      cmc: c.cmc,
      colorIdentity: c.color_identity,
      // Stored data predates the latest ban.
      legalities: c.legalities,
      setCode: 'TST',
    }) as unknown as EnrichedCard
);
const ownedNames = new Set(owned.map((c) => c.name));
const gap = (name: string): GapAnalysisCard =>
  ({
    name,
    role: 'ramp',
    roleLabel: 'Ramp',
    inclusion: 50,
    synergy: 0,
    typeLine: 'Artifact',
    price: (world.cards.get(name) as ScryfallCard).prices?.usd ?? null,
  }) as GapAnalysisCard;

const nameRule = (name: string, d: Deck) => copyRule(name, d);
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));

/** A stale suggestion list: every legal card in colors, held ones and commanders too. */
const staleNames = (d: Deck) => [
  ...commandersOf(d).map((c) => c.name),
  ...d.cards.slice(0, 2).map((c) => c.card.name),
  'Other Rock',
];

describe('every suggestion surface keeps the hard rules', () => {
  beforeAll(async () => {
    for (const [shape, fill] of PANEL) {
      const deck = makeDeck(shape, fill);
      const where = `${shape}/${fill}`;
      const identity = [...new Set(commandersOf(deck).flatMap((c) => c.color_identity))];
      useDecksStore.setState({ decks: [deck], hydrated: true });

      // Stand-ins and land advice.
      const refine = renderHook(() =>
        useDeckRefineData({
          collectionCards: owned,
          view: 'tune',
          deck: { ...deck, gapAnalysis: [gap('Pricey Rock')] } as Deck,
          ownedNames: new Set(),
          liveRoleCounts: {},
          commanderColorIdentity: identity,
          deckCards: deck.cards.map((c) => c.card),
          deckCardNames: new Set(deck.cards.map((c) => c.card.name.toLowerCase())),
        })
      );
      await settle();
      for (const r of refine.result.current.substitutionPlan?.rows ?? []) {
        for (const x of [r, ...(r.alternatives ?? [])]) {
          row('stand-ins', x.usedName, hardRule(x.usedName, deck), where);
        }
      }

      // Next best move, from a list worked out before the last adds.
      for (const name of staleNames(deck)) {
        const nbm = renderHook(() =>
          useDeckAnalysisData({
            deck: {
              ...deck,
              gapAnalysis: [gap(name)],
              suggestionCards: { [name]: { inclusion: 50 } },
              roleCounts: { ramp: 0 },
              roleTargets: { ramp: 60 },
              planScore: { subscores: { roles: { value: 10, partial: false, surface: '' } } },
            } as unknown as Deck,
            zoneComboData: null,
            // The move that names a card is a combo's missing piece.
            mainboardComboData: {
              oneAway: [
                {
                  combo: {
                    id: name,
                    produces: ['Win the game'],
                    cards: [{ oracleId: name, cardName: name }],
                  },
                  missingOracleIds: [name],
                },
              ],
              inDeck: [],
            } as never,
            comboData: { loading: false } as never,
            commanderColorIdentity: identity,
            collectionCards: [],
            printingAllocationMap: new Map(),
            formatConfig: DECK_FORMAT_CONFIGS.commander,
            planOpen: false,
            ownedNames,
            mainboardLimit: 99,
            ownershipFor: () => 'owned',
            ownedOnly: false,
          })
        );
        for (const m of nbm.result.current.nextBestMoves) {
          if (m.cardName) row('next-best-move', m.cardName, nameRule(m.cardName, deck), where);
        }
        nbm.unmount();
      }

      // Coach rows from the same stale lists.
      const coach = buildCoachChanges(
        {
          gaps: staleNames(deck).map(gap),
          synergy: [],
          substitutes: [],
          commanderNames: commandersOf(deck).map((c) => c.name),
        },
        () => 'owned',
        new Set(deck.cards.map((c) => c.card.name.toLowerCase()))
      );
      for (const c of coach) row('coach-adds', c.name, nameRule(c.name, deck), where);

      // Similar cards, for a card in the deck (or a would-be one).
      const similar = renderHook(() =>
        useSimilarCards({
          target: world.cards.get('Plain Rock') as ScryfallCard,
          deckCardNames: [...deck.cards, ...commandersOf(deck).map((c) => slot(c))].map(
            (c) => c.card.name
          ),
          collectionCards: owned,
          ownershipFor: () => 'owned',
          freeCountFor: () => 1,
          identity,
          inclusionMap: {},
          enabled: true,
        })
      );
      await settle();
      await settle();
      const found = similar.result.current.owned;
      for (const c of found) row('similar', c.name, hardRule(c.name, deck), where);
      similar.unmount();

      // The preview's Similar cards strip.
      const listed = renderHook(() =>
        useListedSimilar({
          target: world.cards.get('Plain Rock') as ScryfallCard,
          deckCardNames: [...deck.cards, ...commandersOf(deck).map((c) => slot(c))].map(
            (c) => c.card.name
          ),
          ownershipFor: () => 'owned',
          freeCountFor: () => 1,
          identity,
          inclusionMap: {},
          enabled: true,
        })
      );
      await settle();
      await settle();
      const shown = listed.result.current.cards;
      for (const c of shown) row('similar', c.name, hardRule(c.name, deck), where);
      // An empty list would pass every rule.
      expect(shown.length, `listed ${where}`).toBeGreaterThan(0);
      listed.unmount();

      // Cost plan: what "Apply all drop-ins" would add.
      const plan = buildCostPlan(
        deck.cards.slice(0, 3).map((c) => ({ ...c.card, prices: { usd: '30.00' } })),
        deck.commander!.name,
        undefined,
        [{ name: 'Other Rock', inclusion: 50, price: '1.00', primaryType: 'Artifact' } as never]
      );
      const offered = new Set<string>();
      for (const r of [...plan.spellRows, ...plan.landRows]) {
        row('cost-plan', r.suggestionName, offered.has(r.suggestionName) ? 'twice' : null, where);
        offered.add(r.suggestionName);
      }

      // Add cards, Suggestions: the deck has a price cap.
      const settings = coachDeckSettings({
        generationContext: { customization: { maxCardPrice: 5 } },
      } as never);
      const fit = fitsSettings(
        settingsChecker(settings, {
          cards: deck.cards.map((c) => c.card),
          isOwned: (n) => ownedNames.has(n),
          full: false,
        })
      );
      render(
        <CardSearchPanel
          deckId="deck"
          commanderColorIdentity={identity}
          commanderNames={commandersOf(deck).map((c) => c.name)}
          existingCardCounts={new Map(deck.cards.map((c) => [c.card.name, 1]))}
          atCopyLimit={() => false}
          onAdd={vi.fn()}
          enableSuggestions
          settingsFit={fit}
          suggestions={[gap('Other Rock'), gap('Pricey Rock')]}
          hiddenGems={[{ name: 'Gold Rock', price: '40.00' } as never]}
          ownershipFor={() => 'owned'}
        />
      );
      for (const name of ['Other Rock', 'Pricey Rock', 'Gold Rock']) {
        if (!screen.queryByRole('button', { name: `Add ${name}` })) continue;
        const price = Number(
          name === 'Gold Rock' ? '40' : (world.cards.get(name) as ScryfallCard).prices!.usd
        );
        row('add-panel', name, price > 5 ? 'over the price cap' : null, where);
      }
      cleanup();

      // The upgrade plan's own cut list, with a card locked.
      const planned = renderHook(() =>
        useDeckAnalysisData({
          deck: {
            ...deck,
            generationContext: { customization: { lockedCards: ['Plain Rock'] } },
            // A measured low rate: the plan's own list takes no card without one.
            cardInclusionMap: Object.fromEntries(deck.cards.map((s) => [s.card.name, 5])),
          } as unknown as Deck,
          zoneComboData: null,
          mainboardComboData: null,
          comboData: { loading: false } as never,
          commanderColorIdentity: identity,
          collectionCards: [],
          printingAllocationMap: new Map(),
          formatConfig: DECK_FORMAT_CONFIGS.commander,
          planOpen: true,
          ownedNames,
          mainboardLimit: 99,
          ownershipFor: () => 'owned',
          ownedOnly: false,
        })
      );
      for (const c of planned.result.current.upgradePlanTools?.weakestCuts ?? []) {
        row('plan-cuts', c.name, c.name === 'Plain Rock' ? 'locked' : null, where);
      }
      planned.unmount();

      // Cuts: a locked card is never offered up.
      const locked = {
        ...deck,
        generationContext: { customization: { lockedCards: ['Plain Rock'] } },
      } as unknown as Deck;
      const cuts = replaceCuts({ deckCards: deck.cards, analysis: locked, full: true }).cutsFor(
        world.cards.get('Other Rock') as ScryfallCard
      );
      for (const c of cuts) {
        row('cuts', c.card.name, c.card.name === 'Plain Rock' ? 'locked' : null, where);
      }

      // Applying: every card in the world through each apply path.
      for (const c of ROWS) {
        for (const path of ['add', 'swap'] as const) {
          const out = deck.cards.find((s) => s.card.name.startsWith('Filler'));
          if (path === 'swap' && !out) continue;
          useDecksStore.setState({ decks: [deck], hydrated: true });
          const flow = renderHook(() =>
            useDeckAddFlow({
              deckIsFull: false,
              addZone: 'main',
              setShowAddPanel: () => {},
              buildTimeNudge: { nudge: null, notifyMainboardAdd: () => {}, dismiss: () => {} },
              deck,
              commanderNames: commandersOf(deck).map((k) => k.name),
              formatConfig: DECK_FORMAT_CONFIGS.commander,
              mainboardLimit: 99,
              commanderColorIdentity: identity,
              collectionCards: [],
              isCommander: true,
              replaceCuts: { cutsFor: () => [] } as never,
              mainboardComboData: null,
              ownershipFor: () => 'owned',
              executeReallocation: () => {},
            })
          );
          const apply = renderHook(
            () =>
              useDeckCoachApply({
                deck,
                collectionCards: [],
                crossDeckMoves: [],
                deckIsFull: false,
                setPendingMove: () => {},
                setPendingAdd: () => {},
                setPendingAddPrinting: () => {},
                setPendingAddGroup: () => {},
                commitCrossDeckMove: async () => {},
                handleAddEngineCard: flow.result.current.handleAddEngineCard,
                handleCutEngineCard: () => {},
                setPlanOpen: () => {},
              }),
            { wrapper: MemoryRouter }
          );
          await act(async () => {
            const change = { id: 'x', type: 'add', lane: 'fill-gaps', name: c.name } as Change;
            if (path === 'add') await apply.result.current.handleApplyCoachMove(change);
            else {
              await apply.result.current.handleSwapInDeck(
                out!.slotId,
                out!.card.name,
                c.name,
                () => {}
              );
            }
          });
          const after = useDecksStore.getState().decks[0];
          const added = after.cards.find((s) => !deck.cards.some((d) => d.slotId === s.slotId));
          if (added) {
            row(
              `apply-${path}`,
              c.name,
              hardRule(c.name, deck, path === 'swap' ? out!.slotId : undefined),
              where
            );
          }
          flow.unmount();
          apply.unmount();
        }
      }
      refine.unmount();
    }
    const summary = [...tally].map(
      ([s, t]) => `${s}: ${t.bad.length} of ${t.rows} rows break a rule`
    );
    process.stdout.write(summary.join('\n') + '\n');
  }, 60_000);

  it.each([
    'stand-ins',
    'next-best-move',
    'coach-adds',
    'similar',
    'cost-plan',
    'add-panel',
    'cuts',
    'plan-cuts',
    'apply-add',
    'apply-swap',
  ])('%s', (surface) => {
    const t = tally.get(surface);
    expect(t?.rows ?? 0).toBeGreaterThan(0);
    expect(t!.bad).toEqual([]);
  });
});

// A cap can be set after the analysis ran, and a candidate can reach a saved
// analysis unpriced: "Swap this card", the refill after a cut and the AI refine
// pool offered both, and applied them.
describe.each([1, 5])('a $%i per-card cap on a saved analysis', (cap) => {
  const found = new Map<string, { rows: number; bad: string[] }>();

  beforeAll(async () => {
    card('Mid Rock', '', { prices: { usd: '3.00' } });
    card('Unpriced Rock', '', { prices: {} });
    const saved = ['Other Rock', 'Mid Rock', 'Pricey Rock', 'Unpriced Rock'];
    const settings = coachDeckSettings({
      generationContext: { customization: { maxCardPrice: cap } },
    } as never);

    for (const [shape, fill] of PANEL) {
      const base = makeDeck(shape, fill);
      const deck = { ...base, gapAnalysis: saved.map(gap) } as Deck;
      const identity = [...new Set(commandersOf(deck).flatMap((c) => c.color_identity))];
      const settingsFit = fitsSettings(
        settingsChecker(settings, {
          cards: deck.cards.map((c) => c.card),
          isOwned: (n) => ownedNames.has(n),
          full: false,
        })
      )!;
      useDecksStore.setState({ decks: [deck], hydrated: true });
      // Only the saved candidates are judged, by a rule written out here.
      const offer = (surface: string, names: string[]) => {
        const t = found.get(surface) ?? { rows: 0, bad: [] };
        for (const name of names.filter((n) => saved.includes(n))) {
          const price = (world.cards.get(name) as ScryfallCard).prices?.usd;
          t.rows++;
          if (price === undefined || Number(price) > cap) {
            t.bad.push(`${shape}/${fill}: ${name} at ${price ?? 'no price'}`);
          }
        }
        found.set(surface, t);
      };

      const renderers = renderHook(() =>
        useDeckCardRenderers({
          deck,
          settingsFit,
          ownershipFor: () => 'unowned',
          analysisState: 'ready',
          bracketAnalysis: { edhrecMissing: null },
        } as unknown as Parameters<typeof useDeckCardRenderers>[0])
      );
      const swap = renderers.result.current.renderSwapSuggestions(
        world.cards.get('Plain Rock') as ScryfallCard,
        's-Plain Rock',
        () => {}
      );
      const alternatives = (swap?.props as { alternatives?: Change[] })?.alternatives ?? [];
      offer(
        'swap-this-card',
        alternatives.map((c) => c.name)
      );
      renderers.unmount();

      const flow = renderHook(() =>
        useDeckAddFlow({
          deck,
          settingsFit,
          commanderNames: commandersOf(deck).map((k) => k.name),
          formatConfig: DECK_FORMAT_CONFIGS.commander,
          mainboardLimit: 99,
          commanderColorIdentity: identity,
          collectionCards: [],
          replaceCuts: { cutsFor: () => [] } as never,
          ownershipFor: () => 'unowned',
          buildTimeNudge: { nudge: null, notifyMainboardAdd: () => {}, dismiss: () => {} },
        } as unknown as Parameters<typeof useDeckAddFlow>[0])
      );
      act(() => flow.result.current.setRefillAfterCut({ name: 'Plain Rock', role: null }));
      offer(
        'refill',
        flow.result.current.refillOptions.map((o) => o.name)
      );
      flow.unmount();

      const refine = renderHook(() =>
        useDeckRefineData({
          collectionCards: [],
          view: 'tune',
          deck,
          settingsFit,
          ownedNames: new Set(),
          liveRoleCounts: {},
          commanderColorIdentity: identity,
          deckCards: deck.cards.map((c) => c.card),
          deckCardNames: new Set(deck.cards.map((c) => c.card.name.toLowerCase())),
        })
      );
      await settle();
      offer(
        'refine-pool',
        refine.result.current.refinePool.map((c) => c.name)
      );
      refine.unmount();
    }
    process.stdout.write(
      [...found]
        .map(([s, t]) => `$${cap} ${s}: ${t.bad.length} of ${t.rows} rows break the cap`)
        .join('\n') + '\n'
    );
  }, 60_000);

  it.each(['swap-this-card', 'refill', 'refine-pool'])('%s', (surface) => {
    const t = found.get(surface);
    expect(t?.rows ?? 0).toBeGreaterThan(0);
    expect(t!.bad).toEqual([]);
  });
});
