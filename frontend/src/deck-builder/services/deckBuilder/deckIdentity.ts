import { caresAboutDeaths, feedsOnFood } from '@/deck-builder/services/synergy/deaths';
import type { CardLike } from '@/deck-builder/services/synergy/text';
import { Archetype } from '@/deck-builder/types';
import type { ArchetypeProvenance, ScryfallCard, ThemeResult } from '@/deck-builder/types';
import {
  analyzeDeckSynergy,
  axisCounts,
  cardCount,
  NAMED_ENGINE_MIN,
  namedEngine,
  type DeckSynergy,
} from '@/deck-builder/services/synergy/deckSynergy';
import { classifyCard } from '@/deck-builder/services/synergy/classify';
import type { AxisKey } from '@/deck-builder/services/synergy/axes';
import type { WinConCategory } from '@/deck-builder/services/winConditions/types';
import type { CommanderProfile } from './commanderProfile';
import type { CurveSlot } from './deckAnalyzer';
import { firstSelectedThemeArchetype } from './roleTargets';
import { detectPacing, type Pacing } from './pacingDetector';
import { ARCHETYPE_LABEL, AXIS_TO_ARCHETYPE } from './strategyVocabulary';
import { getFrontFaceTypeLine } from '@/deck-builder/services/scryfall/client';

/**
 * The live-computed "identity" of a deck — its macro archetype, its pacing
 * (derived from the actual mana curve), and the themes it leans into. Unlike
 * the commander profile (a frozen pre-build read of the commander alone), this
 * is recomputed from the deck's *current* contents, so it stays honest as the
 * user edits the list. It works for any deck with a commander — generated,
 * imported, or hand-built — not just freshly generated ones.
 *
 * Wording is sourced from the canonical strategy vocabulary
 * ({@link ARCHETYPE_LABEL}) so it reads consistently with the rest of the deck
 * builder.
 */
export interface DeckIdentity {
  /** Title-Case archetype name for display, e.g. "Aristocrats"; null to name none. */
  archetypeLabel: string | null;
  /** Short badge form of the pacing, e.g. "Late game". */
  pacingShort: string;
  /** Theme names to show as chips (selected themes, else commander suggestions). */
  themes: string[];
}

const MAX_THEME_CHIPS = 5;

/**
 * Build the minimal {@link CurveSlot} array `detectPacing` needs — one bucket
 * per integer mana value across non-land cards. `detectPacing` only reads
 * `cmc`/`current`, so `target`/`delta` are inert here.
 */
function buildCurve(nonLandCards: ScryfallCard[]): CurveSlot[] {
  const counts = new Map<number, number>();
  for (const c of nonLandCards) {
    const cmc = Math.max(0, Math.round(c.cmc ?? 0));
    counts.set(cmc, (counts.get(cmc) ?? 0) + 1);
  }
  return [...counts.entries()].map(([cmc, current]) => ({ cmc, current, target: 0, delta: 0 }));
}

function isLand(card: ScryfallCard): boolean {
  return getFrontFaceTypeLine(card).toLowerCase().includes('land');
}

/** Short Title-Case badge form of a pacing, e.g. 'late-game' → 'Late game'. */
function shortPacing(p: Pacing): string {
  const words = p.split('-');
  return words.map((w, i) => (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w)).join(' ');
}

function uniqueLower(names: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const n of names) {
    const key = n.toLowerCase().trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(n.trim());
  }
  return out;
}

/** Engines whose own-type members are capped (`tribalMembership`, `typeAxisMembership`). */
const CAPPED_AXES: ReadonlySet<AxisKey> = new Set(['tribal', 'enchantress', 'spellslinger']);

/** An engine read off the nonland cards: a land is not a spell that builds anything. */
function spellEngine(
  synergy: DeckSynergy,
  spells: readonly { name: string }[],
  win?: WinConCategory,
  commanders: readonly CardLike[] = []
) {
  const names = new Set(spells.map((c) => c.name));
  const food = feedsOnFood(commanders);
  const axes = synergy.axes.map((a) => ({
    ...a,
    unnamed: food && a.axis === 'sacrifice',
    producers: a.producers.filter((c) => names.has(c.name)),
    payoffs: a.payoffs.filter((c) => names.has(c.name)),
  }));
  const top = namedEngine(
    axisCounts(axes).map((a, i) => ({ ...a, unnamed: axes[i].unnamed })),
    win
  );
  const engine = top && axes.find((a) => a.axis === top.axis)!;
  // A card on both halves is one card: the bar is on the number that is printed.
  const distinct = engine && new Set([...engine.producers, ...engine.payoffs].map((c) => c.name));
  if (!distinct) return undefined;
  // `namedEngine` counts a voltron commander as its own payoff.
  const commander = top!.payoffs - cardCount(engine.payoffs);
  return distinct.size + commander >= NAMED_ENGINE_MIN ? engine : undefined;
}

/** A card-type plan also needs that type to be a real part of the list. */
const TYPE_SHARE: Partial<Record<AxisKey, readonly [type: RegExp, share: number]>> = {
  spellslinger: [/\b(?:instant|sorcery)\b/i, 0.3],
  artifacts: [/\bartifact\b/i, 0.3],
  enchantress: [/\benchantment\b/i, 0.25],
};

/**
 * The archetype the cards themselves support, or undefined to say nothing: one
 * engine of real size among the nonland cards, that a commander takes part in,
 * and (for a card-type plan) enough of that type. Card counts alone read a
 * spider deck as Aristocrats. "Goodstuff" and "Midrange" name no plan, so they
 * are never said on the app's own authority.
 */
export function engineArchetype(
  cards: readonly ScryfallCard[],
  commanders: readonly ScryfallCard[]
): Archetype | undefined {
  const zone = new Set(commanders.map((c) => c.name));
  const spells = cards.filter((c) => !zone.has(c.name) && !isLand(c));
  const engine = spellEngine(analyzeDeckSynergy([...commanders, ...spells]), spells);
  if (!engine) return undefined;
  const takesPart = commanders.some((c) => {
    const { producers, payoffs } = classifyCard(c);
    return [...producers, ...payoffs].some((x) => x.axis === engine.axis);
  });
  if (!takesPart) return undefined;
  // Sacrificing alone is not aristocrats: Food commanders sacrifice too.
  if (engine.axis === 'sacrifice' && !caresAboutDeaths(commanders)) return undefined;
  const need = TYPE_SHARE[engine.axis];
  if (need) {
    const of = spells.filter((c) => need[0].test(getFrontFaceTypeLine(c))).length;
    if (of < spells.length * need[1]) return undefined;
  }
  const archetype = AXIS_TO_ARCHETYPE[engine.axis];
  return archetype === Archetype.MIDRANGE || archetype === Archetype.GOODSTUFF
    ? undefined
    : archetype;
}

/**
 * The archetype a deck shows: the owner's pick, then a theme the owner chose at
 * generation, then what the cards support (`engineArchetype`). Nothing else: the
 * generator's EDHREC read and a guess off the commander's text are not facts
 * about this list. The generator's read stays in the build report.
 */
export function resolveAutoArchetype(input: {
  override?: Archetype | null;
  build?: { archetype?: Archetype; archetypeProvenance?: ArchetypeProvenance };
  cards: readonly ScryfallCard[];
  commanders: readonly ScryfallCard[];
}): Archetype | undefined {
  if (input.override) return input.override;
  const built = input.build?.archetype;
  if (built && input.build?.archetypeProvenance === 'user-theme') return built;
  return engineArchetype(input.cards, input.commanders);
}

/**
 * One sentence on how the deck is built, naming the same engine as the Power
 * tab (`namedEngine`). Null when no engine earns a name.
 */
export function engineSentence(
  synergy: DeckSynergy,
  spells: readonly { name: string }[],
  win?: WinConCategory,
  commanders: readonly CardLike[] = []
): string | null {
  const axis = spellEngine(synergy, spells, win, commanders);
  if (!axis) return null;
  // Counted off the list: a commander can be on both sides of its own engine.
  const names = new Set([...axis.producers, ...axis.payoffs].map((c) => c.name));
  const cards = spells.filter((c) => names.has(c.name)).length;
  const count = `${cards} of ${spells.length} spells build the ${axis.label} engine.`;
  // These engines count their own card type only up to their payoffs, so the
  // number is a floor: 30 Angels don't all show in a typal count.
  return CAPPED_AXES.has(axis.axis) ? `At least ${count}` : count;
}

export function deriveDeckIdentity(input: {
  profile: CommanderProfile;
  /** The deck's selected themes (generated decks); empty for manual/imported. */
  selectedThemes?: ThemeResult[];
  /** Full mainboard (commanders optional); lands are filtered out internally. */
  cards: ScryfallCard[];
  /**
   * The archetype already settled for this deck (`resolveAutoArchetype`).
   * Undefined when none applies: the deck is then given no archetype name.
   */
  persistedArchetype?: Archetype;
}): DeckIdentity {
  const selectedThemes = (input.selectedThemes ?? []).filter((t) => t.isSelected);
  const nonLand = input.cards.filter((c) => !isLand(c));

  const archetype = input.persistedArchetype ?? firstSelectedThemeArchetype(selectedThemes);
  const archetypeLabel = archetype ? ARCHETYPE_LABEL[archetype] : null;

  const { pacing } = detectPacing(nonLand, buildCurve(nonLand));
  const pacingShort = shortPacing(pacing);

  const selectedNames = uniqueLower(selectedThemes.map((t) => t.name));
  const themes = (
    selectedNames.length > 0 ? selectedNames : uniqueLower(input.profile.suggestedThemes)
  ).slice(0, MAX_THEME_CHIPS);

  return { archetypeLabel, pacingShort, themes };
}
