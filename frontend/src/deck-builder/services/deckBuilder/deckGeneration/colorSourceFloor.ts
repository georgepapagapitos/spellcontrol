// E1142: a color the spells need has a mana source while any land the build may
// take can make it. An "Only mine" build holds each basic to its free copies,
// so five colors with no free Swamp shipped fourteen black spells and nothing
// that makes black, and the manabase line called it "short of target". Runs
// after the owned-land sweep, the last pass that swaps a land, so what it seats
// is what ships.
//
// For each demanded color with no source: a fixing land the land pass cleared
// and left unpicked (owned, in an owned-only build), else the color's basic.
// A basic an "Only mine" build doesn't hold a free copy of is named in the
// note. The swap gives up the land whose colors have the most other sources,
// basics first, never a must-include, and never one a color needs. When no land
// can make the color (its basic excluded or not loaded, no fixer that fits), the
// note says which color has no source.
import type { CoherenceRepair, ScryfallCard } from '@/deck-builder/types';
import { producedManaColors } from '@/lib/deck-analysis/mana-sources';
import { getFrontFaceTypeLine } from '@/deck-builder/services/scryfall/client';
import { colorSourceCounts, strictPipColors, WUBRG } from '../manabaseMath';
import { freeBasicCopies, trackedBasicCopies, type FreeBasicCopies } from '../freeBasicCopies';
import { notInCollection, storedStrategyFor } from '../deckFilters';
import { basicLandGetter } from './basicShortfallPhase';
import type { GenerationState } from './state';

const BASIC_OF: Record<string, string> = {
  W: 'Plains',
  U: 'Island',
  B: 'Swamp',
  R: 'Mountain',
  G: 'Forest',
};
const COLOR_NAME: Record<string, string> = {
  W: 'white',
  U: 'blue',
  B: 'black',
  R: 'red',
  G: 'green',
};
const plural = (basic: string, n: number) => (n === 1 || basic === 'Plains' ? basic : `${basic}s`);

export interface ColorSourceFloorContext {
  /** Fixing lands that cleared every land gate and were not picked, best first. */
  spares: readonly ScryfallCard[];
  /** The basic for a name, or null when it is excluded or doesn't load. */
  getBasic: (name: string) => Promise<ScryfallCard | null>;
  /** Owned-only build: a spare must be owned, and a basic past its free copies is named. */
  ownedOnly: boolean;
  freeCopies: FreeBasicCopies;
}

export interface ColorSourceFloorResult {
  repairs: CoherenceRepair[];
  /** Plain-words disclosure, or undefined when every demanded color had a source. */
  note?: string;
}

const isBasicLand = (c: ScryfallCard) => getFrontFaceTypeLine(c).includes('Basic');

export async function floorColorSources(
  state: Pick<GenerationState, 'categories' | 'usedNames' | 'bannedCards' | 'context'>,
  ctx: ColorSourceFloorContext
): Promise<ColorSourceFloorResult> {
  const identity = new Set(state.context.colorIdentity);
  const all = () => Object.values(state.categories).flat();
  const spells = all().filter((c) => !/\bLand\b/.test(getFrontFaceTypeLine(c)));
  const demanded = new Set<string>();
  for (const c of spells) for (const color of strictPipColors(c)) demanded.add(color);
  const colors = WUBRG.filter((c) => identity.has(c) && demanded.has(c));
  const repairs: CoherenceRepair[] = [];
  const unownedBasics = new Map<string, { color: string; n: number }>();
  const noSource: string[] = [];
  const free = trackedBasicCopies(ctx.freeCopies);
  const owned = state.context.collectionNames;

  for (const color of colors) {
    const sources = colorSourceCounts(all(), identity);
    if (sources[color as keyof typeof sources] > 0) continue;
    const makes = (c: ScryfallCard) => producedManaColors(c, identity).includes(color);
    const spare = ctx.spares.find(
      (c) =>
        makes(c) &&
        !state.usedNames.has(c.name) &&
        !state.bannedCards.has(c.name) &&
        !(ctx.ownedOnly && notInCollection(c.name, owned))
    );
    const basicName = BASIC_OF[color];
    // An owned-only build reaches for what the player owns first; any other
    // build for the basic, which fits every cap.
    const basic = () => ctx.getBasic(basicName);
    const add = ctx.ownedOnly ? (spare ?? (await basic())) : ((await basic()) ?? spare ?? null);
    const name = COLOR_NAME[color];
    if (!add) {
      const why = state.bannedCards.has(basicName) ? 'is excluded' : "didn't load";
      noSource.push(
        `No ${name} source: ${basicName} ${why}, and no other land that fits makes ${name}.`
      );
      continue;
    }
    const cut = landToGiveUp(state.categories.lands, colors, sources, identity);
    if (!cut) {
      noSource.push(
        `No ${name} source: every land in the deck is a must-include or another color's only source.`
      );
      continue;
    }
    state.categories.lands = state.categories.lands.filter((c) => c !== cut);
    if (!state.categories.lands.some((c) => c.name === cut.name)) state.usedNames.delete(cut.name);
    state.categories.lands.push({ ...add });
    state.usedNames.add(add.name);
    repairs.push({
      cut: cut.name,
      added: add.name,
      reason: `Swapped ${cut.name} for ${add.name}. Nothing else in the deck made ${name} mana.`,
    });
    if (isBasicLand(add) && free) {
      const seated = state.categories.lands.filter((c) => c.name === add.name).length;
      if (seated > free(add.name))
        unownedBasics.set(add.name, { color, n: seated - free(add.name) });
    }
  }

  const parts: string[] = [];
  for (const [name, { color, n }] of unownedBasics) {
    parts.push(
      `You have no free ${name}, so ${n === 1 ? 'one' : n} ${plural(name, n)} you don't own ${n === 1 ? 'is' : 'are'} in the deck for its ${COLOR_NAME[color]} cards.`
    );
  }
  parts.push(...noSource);
  return { repairs, note: parts.length > 0 ? parts.join(' ') : undefined };
}

/** The land whose colors have the most other sources, basics first. Never a
 *  must-include, and never the last source of a demanded color. */
function landToGiveUp(
  lands: readonly ScryfallCard[],
  demanded: readonly string[],
  sources: Record<string, number>,
  identity: ReadonlySet<string>
): ScryfallCard | null {
  let best: { card: ScryfallCard; basic: boolean; spare: number } | null = null;
  for (const card of lands) {
    if (card.isMustInclude || card.mustIncludeSource) continue;
    const made = producedManaColors(card, identity).filter((c) => demanded.includes(c));
    if (made.some((c) => sources[c] <= 1)) continue;
    const spare = made.length === 0 ? Infinity : Math.min(...made.map((c) => sources[c] - 1));
    const basic = isBasicLand(card);
    if (!best || (basic && !best.basic) || (basic === best.basic && spare > best.spare)) {
      best = { card, basic, spare };
    }
  }
  return best?.card ?? null;
}

/** The generator's call: the build's spares, basics, ownership and free copies. */
export function floorColorSourcesPhase(
  state: GenerationState,
  spares: readonly ScryfallCard[],
  ownedOnly: boolean
): Promise<ColorSourceFloorResult> {
  return floorColorSources(state, {
    spares,
    getBasic: basicLandGetter(state.bannedCards, state.cfg.arenaOnly),
    ownedOnly,
    freeCopies: freeBasicCopies(
      storedStrategyFor(state.cfg.collectionStrategy),
      state.context.collectionAvailableCounts
    ),
  });
}
