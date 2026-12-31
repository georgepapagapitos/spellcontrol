/**
 * The canonical shared model for the Coach-tab "prescription" surfaces.
 *
 * The Coach tab consolidates every deck-tuning suggestion source (gap staples /
 * upgrades / budget swaps / owned substitutes / bracket-fit moves / combo
 * completions) into one ranked feed, plus an in-context carousel "Swap this
 * card" view. Each source used to render its own bespoke card row; this module
 * gives them one shared `Change` shape so the feed and the card-preview can
 * never disagree about a recommendation, and the shared `<DeckCardRow>` can
 * render any of them.
 *
 * `Change` is a *render* model — ownership is always re-derived live by the
 * caller (never read from a persisted `isOwned` snapshot, which goes stale), and
 * the full `ScryfallCard` is carried only when already resolved; thin EDHREC
 * rows carry `name` + `imageUrl` and resolve lazily on apply.
 */
import { numberedComboFloor } from '@spellcontrol/deck-metrics';
import type { Currency } from '@/lib/collection/currency';
import '@/styles/deck-builder-card-list.css';
import type { ScryfallCard, GapAnalysisCard } from '@/deck-builder/types';
import type { SynergySuggestion } from '@/deck-builder/services/synergy/suggest';
import type { OptimizeCard } from '@/deck-builder/services/deckBuilder/deckAnalyzer';
import type { SubstituteRow } from '@/deck-builder/services/deckBuilder/substituteFinder';
import type { MisfitSummary } from '@/deck-builder/services/deckBuilder/cardFit';
import type { BracketFitMove } from '@/deck-builder/services/deckBuilder/bracketFit';
import type { LandUpgradeMove } from '@/deck-builder/services/deckBuilder/landUpgrades';
import { parsePrice } from '@/deck-builder/services/deckBuilder/costAnalyzer';
import type { CostSwapRow } from '@/deck-builder/services/deckBuilder/costAnalyzer';
import type { ComboMatch } from '@/types/combos';
import { comboLine } from '@/deck-builder/services/winConditions/comboLine';
import type { CrossDeckMove } from './cross-deck-moves';
import { classifyInclusion } from '@/lib/deck-analysis/inclusion-label';
import type { BrewCandidate } from '@/deck-builder/services/deckBuilder/brewSlots';
import {
  buildBracketMoveFactors,
  buildBudgetSwapFactors,
  buildComboCompletionFactors,
  buildGapAddFactors,
  buildLandUpgradeFactors,
  buildMisfitFactors,
  buildOptimizeFactors,
  buildSynergyPickFactors,
  type WhyFactor,
} from './why-factors';

export { parsePrice };

export type ChangeType = 'add' | 'cut' | 'swap';

/**
 * The intent lanes a Change can belong to: the four Tune lanes, the carousel's
 * `similar` suggestion rows (not a Tune lane), and the Power tab's `bracket-fit`
 * coaching lane (target-bracket card moves), and `decks`: an owned copy idle
 * in a sibling deck, moved here with a patch for the deck it leaves (E90).
 * The hero is a router, not a Change-owning lane.
 */
export type LaneId =
  | 'fill-gaps'
  | 'upgrade'
  | 'budget'
  | 'collection'
  | 'similar'
  | 'bracket-fit'
  | 'combos'
  | 'lands'
  | 'decks';

/**
 * Allocation-aware ownership, evaluated at render time:
 * - `owned`         — at least one free (unallocated) copy in the collection.
 * - `in-other-deck` — owned, but every copy is claimed by another deck.
 * - `in-cube`       — owned, but every copy is committed to a physical cube.
 * - `unowned`       — not in the collection.
 * - `undefined`     — ownership intentionally not evaluated (a cut side is
 *   ownership-blind; you remove a card regardless of whether you own it).
 *
 * `in-other-deck` wins over `in-cube` when copies are split across both — a deck
 * is the more familiar, more actionable place to pull from (mirrors CubePage's
 * `useOwnershipFor` ordering).
 */
export type ChangeOwnership = 'owned' | 'in-other-deck' | 'in-cube' | 'unowned' | undefined;

/**
 * Availability badge copy/tone per ownership state — the Suggestions tab's
 * vocabulary (#688), shared so every surface answering "can I field this
 * tonight?" words it the same way. The class names are global
 * (`styles/deck-builder-card-search.css`, imported from `main.tsx`).
 */
export const OWNERSHIP_BADGE: Record<
  Exclude<ChangeOwnership, undefined>,
  { label: string; className: string }
> = {
  owned: { label: 'Available', className: 'card-search-avail' },
  'in-other-deck': { label: 'In a deck', className: 'card-search-claimed' },
  'in-cube': { label: 'In a cube', className: 'card-search-claimed' },
  unowned: { label: 'Unowned', className: 'card-search-unowned' },
};

export interface Change {
  /** Stable key, survives re-sorts. cut → slotId; add → `lane:name`; swap → currentName. */
  id: string;
  /** add = net add · cut = remove only · swap = matched remove+add. */
  type: ChangeType;
  /** Owning lane — decides which apply handler commits it. */
  lane: LaneId;

  /** The card the row is about. For a swap this is the card coming **IN**.
   *  (This comment used to say "the card being CUT", which is backwards from
   *  what `fromSwap` builds and what `handleApplyCoachMove` applies — it looks
   *  up the slot by `inName` and adds `name`. Trust the direction stated here.) */
  name: string;
  /** Full card, only when already resolved (in-deck/removal rows). Thin EDHREC rows omit it. */
  card?: ScryfallCard;

  /** swap only — the in-deck card being CUT to make room for `name`. */
  inName?: string;
  /**
   * A swap that is a Cuts-lane row (E540 S6): the cut `inName` leads and `name`
   * is its best replacement, judged as one swap. It lives in the Cuts lane, not
   * in the adds-and-swaps list, and its apply does both halves.
   */
  pairedCut?: boolean;
  inCard?: ScryfallCard;

  /** Data-grounded "why" — already the verdict/category copy per surface.
   *  Optional: budget-swap rows convey tier + savings via the confidence badge
   *  and price delta instead, so they carry no reason. */
  reason?: string;
  /** A paired cut: the one sentence about the card leaving. `reason` adds why the
   *  card coming in, which only the preview shows. */
  cutFact?: string;
  /** A bare cut that fixes a rule the deck breaks: `reason` is the rule. */
  repair?: boolean;
  /** Optional structured breakdown behind `reason` — the engine's grounded,
   *  tone-tagged factors, rendered as the tappable <WhyBreakdown> disclosure.
   *  Every lane adapter populates it from its engine's own signals. */
  whyFactors?: WhyFactor[];
  /**
   * The AI refine reading's one-sentence case for this same card, when a live
   * reading on the Coach tab proposes it too (E274). Display-only join over
   * output already in the browser — never sent anywhere, never the engine's
   * `reason`, and dropped the moment the tweak is dismissed or re-rolled.
   */
  aiWhy?: string;
  /**
   * "Lean into" (E260): which theme the player chose that this row serves.
   * Display-only, set by the feed, never persisted or sent anywhere.
   */
  leanNote?: string;
  /** Collection lane only — other owned cards that fill the same missing staple,
   *  ranked, for the "N other owned options" expander. Each is a full add Change.
   *  Nested (not in the merged feed), so applying one is independent. */
  alternatives?: Change[];

  /**
   * Ownership at render time. Re-derive live; never cache from a persisted
   * snapshot. Leave undefined on the cut side (ownership-blind).
   */
  ownership?: ChangeOwnership;
  /**
   * Cuts lane only: which other deck holds every copy of the incoming card and
   * what taking it costs there (contention.ts). Set with `in-other-deck`.
   */
  contention?: string;
  /** The contention line says taking the card leaves the other deck short on a role. */
  contentionShort?: boolean;

  /**
   * Signed quality delta (PlanScore-ish, a rough inclusion proxy where it
   * exists). `undefined` means "unknown" — summers must NOT coerce it to 0.
   */
  deltaScore?: number;
  /** Signed delta. add = +acquire · cut = -value freed · swap = signed (negative = savings). */
  deltaPrice?: number;
  /** What `deltaPrice` is in; absent means USD. */
  priceCurrency?: Currency;
  /** A swap's incoming card's own price, in `priceCurrency`, when the row has no difference to read. */
  inPrice?: number;
  /** Budget-swap confidence tier: how closely the suggestion matches the card being replaced. */
  confidence?: string;

  // ── MTG metadata (renders the "why", drives sort + correctness) ──
  /** Functional role key: 'ramp' | 'removal' | 'boardwipe' | 'cardDraw'. */
  role?: string;
  /** Display label: 'Ramp' | 'Removal' | 'Board wipes' | 'Card advantage'. */
  roleLabel?: string;
  /** EDHREC inclusion % (0–100). Primary sort key for fill-gaps. undefined → "Off-meta". */
  inclusion?: number;
  /** Combos lane: the line's other pieces. Completions off the same ones are one idea. */
  comboPartners?: string;
  /** Combos lane: how many decks run the line. Orders promoted completions (coach-rank.ts). */
  comboPopularity?: number;
  /** Combos lane: how many cards the line takes. A two-card line floors a deck at Bracket 4. */
  comboPieces?: number;
  /** Combos lane, data with no Spellbook number: a two-card line that counts toward the combo floor, which floors a deck at Bracket 4 by itself (deck-metrics' floorsAtFourAlone). */
  comboEarly?: boolean;
  /** Combos lane, data with Spellbook's number: the floor the completed line sets (deck-metrics' numberedComboFloor), 0 for none. */
  comboBracket?: number;
  /** No rate on the row, but the commander's page was read and the card is under
   *  2% there or not listed (an engine pick found by card text). */
  rare?: boolean;
  /** Budget swaps: the play rate of the card being replaced. */
  outInclusion?: number;
  /** EDHREC synergy delta. Secondary signal; can be negative. */
  synergy?: number;
  /** Gap staples: cards in this deck that decks play it alongside, strongest first (lift). */
  liftedBy?: string[];
  /** Collection lane: the staple this owned card does the job of. */
  standsInFor?: string;
  /** Lands lane: color words the incoming land adds over the one it replaces,
   *  and the ones the deck is short on. */
  landColors?: { adds: string[]; short: string[] };
  /** Game-changer (bracket-relevant high-power) — must survive (protection + correctness). */
  isGameChanger?: boolean;
  /** Native-engine load-bearing synergy axis card — drives the "Synergy" accent. */
  isThemeSynergy?: boolean;
  /** Section-grouping key (Optimize reasonCategory, Engine axis label, …). */
  group?: string;
  /** Engine axis completion — which half of which synergy axis this fills. */
  axis?: string;
  side?: 'producer' | 'payoff';
  /** A synergy pick for an axis the deck has only started, not one it is built
   *  around (SynergySuggestion.budding): ranked below every on-plan move. */
  budding?: boolean;
  /** Scryfall rarity of the incoming card, when the engine resolved it — what
   *  a rarity-capped deck's settings are checked against. */
  rarity?: string;

  /** Curve-phase filtering + type display. Both can be undefined (thin EDHREC schema). */
  cmc?: number;
  typeLine?: string;
  /** Thumbnail; the row falls back to a Scryfall named-image CDN when absent. */
  imageUrl?: string;
  /** Raw Scryfall mana cost string (e.g. "{2}{U}{U}"), rendered as pips via
   *  <ManaCost>. Thin EDHREC-sourced rows don't carry this — only populated
   *  when the caller has already resolved the full ScryfallCard. */
  manaCost?: string;
}

/** Sort rank: a free owned copy beats an owned-but-committed copy beats unowned. */
export function ownershipRank(o: ChangeOwnership): number {
  if (o === 'owned') return 0;
  if (o === 'in-other-deck' || o === 'in-cube') return 1;
  return 2; // 'unowned' or undefined
}

/**
 * Owned-first ordering (the locked default): an owned card that fills a role
 * surfaces above the unowned staple, then by EDHREC inclusion descending.
 * Stable — equal-rank rows keep their input order.
 */
export function sortOwnedFirst<T extends Change>(changes: readonly T[]): T[] {
  return changes
    .map((change, index) => ({ change, index }))
    .sort((a, b) => {
      const rank = ownershipRank(a.change.ownership) - ownershipRank(b.change.ownership);
      if (rank !== 0) return rank;
      const incl = (b.change.inclusion ?? -1) - (a.change.inclusion ?? -1);
      if (incl !== 0) return incl;
      return a.index - b.index; // stable
    })
    .map((x) => x.change);
}

export interface LaneSummary {
  addCount: number;
  cutCount: number;
  /** Net card-count change (adds − cuts) — apply keeps the deck legal at its target. */
  net: number;
  /** Σ of defined `deltaScore`; `null` when none are known (never silently 0). */
  scoreDelta: number | null;
  /** Σ of defined `deltaPrice`; `null` when none parse. */
  priceDelta: number | null;
}

/** Roll a lane's changes into its header summary. undefined deltas stay unknown. */
export function laneSummary(changes: readonly Change[]): LaneSummary {
  let addCount = 0;
  let cutCount = 0;
  let scoreDelta: number | null = null;
  let priceDelta: number | null = null;

  for (const c of changes) {
    if (c.type === 'add' || c.type === 'swap') addCount += 1;
    if (c.type === 'cut' || c.type === 'swap') cutCount += 1;
    if (typeof c.deltaScore === 'number') scoreDelta = (scoreDelta ?? 0) + c.deltaScore;
    if (typeof c.deltaPrice === 'number') priceDelta = (priceDelta ?? 0) + c.deltaPrice;
  }

  return { addCount, cutCount, net: addCount - cutCount, scoreDelta, priceDelta };
}

/**
 * Adapt an off-meta synergy suggestion (the relocated Engine "Synergy picks")
 * into an add Change for the Upgrade lane. Ownership is supplied by the caller
 * (re-derived live); `inclusion` is undefined for genuinely off-meta picks, so
 * the row renders "Off-meta" rather than 0%.
 */
export function fromSynergySuggestion(s: SynergySuggestion, ownership?: ChangeOwnership): Change {
  return {
    id: `upgrade:${s.cardName}`,
    type: 'add',
    lane: 'upgrade',
    name: s.cardName,
    reason: s.reason,
    whyFactors: buildSynergyPickFactors({
      axisLabel: s.axisLabel,
      side: s.side,
      inclusion: s.inclusion,
    }),
    ownership,
    deltaPrice: parsePrice(s.price ?? null) ?? undefined,
    priceCurrency: s.priceCurrency,
    inclusion: s.inclusion,
    rare: s.inclusion === undefined || undefined,
    isThemeSynergy: true,
    group: s.axisLabel,
    axis: s.axis,
    side: s.side,
    budding: s.budding,
    rarity: s.rarity,
  };
}

/**
 * Adapt an EDHREC gap card (a role-bearing staple the deck is missing) into an
 * add Change — used by the Fill-the-gaps lane and the in-context "Swap this
 * card" view (same-role alternatives). Ownership is supplied live by the caller;
 * the string price is parsed into a signed acquire delta.
 */
export function fromGapCard(g: GapAnalysisCard, ownership?: ChangeOwnership): Change {
  return {
    id: `fill-gaps:${g.name}`,
    type: 'add',
    lane: 'fill-gaps',
    name: g.name,
    reason: g.liftedBy?.length
      ? `Lifted by ${g.liftedBy.join(', ')}`
      : g.roleLabel
        ? `${g.roleLabel} staple`
        : 'EDHREC staple',
    whyFactors: buildGapAddFactors({
      roleLabel: g.roleLabel,
      inclusion: g.inclusion,
      synergy: g.synergy,
      liftedBy: g.liftedBy,
      owned: ownership === 'owned',
      brewFavored: g.brewFavored,
    }),
    ownership,
    deltaPrice: parsePrice(g.price) ?? undefined,
    priceCurrency: g.priceCurrency,
    role: g.role,
    roleLabel: g.roleLabel,
    inclusion: g.inclusion,
    synergy: g.synergy,
    liftedBy: g.liftedBy,
    cmc: g.cmc,
    typeLine: g.typeLine,
    imageUrl: g.imageUrl,
    rarity: g.rarity,
  };
}

/**
 * Adapt a Brew-mode slot candidate into an add Change for `<DeckCardRow>` —
 * the shared candidate-hand row (thumb, mana cost, why chips, Add/Pass
 * actions) reuses the exact same row primitive the Coach feed does, per the
 * STYLE_GUIDE ruling that no surface hand-rolls a suggestion row. `ownership`
 * is the full allocation-aware state (owned/in-other-deck/in-cube/unowned) —
 * the caller re-derives it live via `buildAllocationMap` (see
 * `useBrewOwnership` in `BrewSlotPanel`), same vocabulary/badges as every
 * other `<DeckCardRow>` surface. This is pick-time decision support for a
 * physical collection: "owned and free" vs "owned but committed elsewhere"
 * vs "unowned" changes what the player actually does with the row.
 */
export function fromBrewCandidate(
  c: BrewCandidate,
  id: string,
  ownership: ChangeOwnership,
  manaCost?: string
): Change {
  return {
    id,
    type: 'add',
    lane: 'fill-gaps',
    name: c.name,
    reason: c.roleLabel
      ? `${c.roleLabel} pick`
      : c.isThemeSynergy
        ? 'Theme synergy'
        : c.isGameChanger
          ? 'Game Changer'
          : undefined,
    whyFactors: buildGapAddFactors({
      roleLabel: c.roleLabel,
      inclusion: c.inclusion || undefined,
      synergy: c.synergy,
      owned: ownership === 'owned',
    }),
    ownership,
    deltaPrice: parsePrice(c.price) ?? undefined,
    role: c.role,
    roleLabel: c.roleLabel,
    inclusion: c.inclusion || undefined,
    synergy: c.synergy || undefined,
    isGameChanger: c.isGameChanger,
    isThemeSynergy: c.isThemeSynergy,
    cmc: c.cmc,
    typeLine: c.typeLine,
    imageUrl: c.imageUrl,
    manaCost,
  };
}

/**
 * Adapt an `OptimizeCard` into a Change. The optimizer emits two pools —
 * `additions` (higher-impact cards to bring in) and `removals` (weak/excess
 * slots to cut) — so `kind` selects which side this row is. Additions are add
 * Changes carrying live ownership; removals are ownership-blind cut Changes (you
 * cut a slot you run regardless of whether you own a copy elsewhere). `group`
 * carries the optimizer's `reasonCategory` for sub-section grouping.
 */
export function fromOptimizeCard(
  o: OptimizeCard,
  kind: 'add' | 'cut',
  ownership?: ChangeOwnership
): Change {
  return {
    id: `upgrade:${kind}:${o.name}`,
    type: kind,
    lane: 'upgrade',
    name: o.name,
    reason: o.reason,
    whyFactors: buildOptimizeFactors(kind, {
      reasonCategory: o.reasonCategory,
      roleLabel: o.roleLabel,
      inclusion: o.inclusion,
      cmc: o.cmc,
      isGameChanger: o.isGameChanger,
    }),
    ownership: kind === 'cut' ? undefined : ownership,
    deltaPrice: o.price != null ? (parsePrice(o.price) ?? undefined) : undefined,
    priceCurrency: o.priceCurrency,
    role: o.role,
    roleLabel: o.roleLabel,
    inclusion: o.inclusion ?? undefined,
    isGameChanger: o.isGameChanger,
    isThemeSynergy: o.isThemeSynergy,
    group: o.reasonCategory,
    cmc: o.cmc,
    typeLine: o.primaryType,
    imageUrl: o.imageUrl,
    rarity: kind === 'add' ? o.rarity : undefined,
  };
}

/**
 * E222: adapt a cardFit misfit into a Cuts-lane Change.
 *
 * `computeMisfits` produces a typed, cited reason cascade for every deck card
 * failing ≥2 of its six fit checks — data that until now was collapsed into the
 * single 0-100 cardFit sub-score and discarded. The optimizer's own removals
 * (`fromOptimizeCard`) are gated differently (INCLUSION_FLOOR, role/curve
 * tiers), so misfits both enrich rows it already flagged and surface cards it
 * skips entirely.
 *
 * `card`/`inclusion` are intentionally absent: `MisfitSummary` is name-keyed so
 * it stays cheap to persist, and the feed resolves the card from the mainboard.
 */
export function fromMisfit(m: MisfitSummary): Change {
  return {
    id: `cardfit:cut:${m.name}`,
    type: 'cut',
    lane: 'upgrade',
    name: m.name,
    // reasons[0] is the highest-signal rung — computeMisfits appends in cascade
    // order (inclusion → synergy → role → theme).
    reason: m.reasons[0]?.label,
    whyFactors: buildMisfitFactors(m.reasons),
    // Real play-rate, so the row shows "In N% of decks". Left undefined only
    // when EDHREC genuinely has no data for this card — which is exactly when
    // DeckCardRow's "Off-meta" chip is the truthful read.
    inclusion: m.inclusion,
    // Cut rows are ownership-blind — the card is already in the deck.
    ownership: undefined,
  };
}

/**
 * Fold cardFit misfits into the optimizer's cut rows.
 *
 * The two engines gate differently (the optimizer on INCLUSION_FLOOR + role /
 * curve tiers, misfits on ≥2 of six fit checks), so they overlap without
 * matching. Where both flag a card the **optimizer row wins** — it carries the
 * resolved card, inclusion, role and price the row renders — and we only graft
 * on the misfit's cited factors, which are strictly richer than the optimizer's
 * one-liner. Where only the misfit fires, it becomes its own row.
 *
 * Returns a new array; `optimizeCuts` entries are copied, never mutated in
 * place (the caller's memo may hand us the same objects across renders).
 */
export function mergeMisfitCuts(optimizeCuts: Change[], misfits: MisfitSummary[]): Change[] {
  const merged = optimizeCuts.map((c) => ({ ...c }));
  const byName = new Map(merged.map((c) => [c.name.toLowerCase(), c]));
  const extra: Change[] = [];

  for (const m of misfits) {
    const existing = byName.get(m.name.toLowerCase());
    if (existing) {
      existing.whyFactors = [...(existing.whyFactors ?? []), ...buildMisfitFactors(m.reasons)];
    } else {
      extra.push(fromMisfit(m));
    }
  }
  return [...merged, ...extra];
}

/**
 * Adapt an owned-substitute row into a Change. "Build from my collection"
 * resolves a missing staple you DON'T own to a card you DO own that fills the
 * same role; mechanically that's an **add of the owned card** (nothing is cut —
 * the wanted staple was never in the deck), framed with the wanted context that
 * `substituteFinder` already wrote into `reason` (e.g. "Mind Stone fills the
 * 2-mana ramp slot — owned, same mana rock"). Always owned by construction.
 */
export function fromSubstituteRow(r: SubstituteRow): Change {
  return {
    // Keyed on wanted+used so the same owned card offered for two different
    // staples (or as one staple's primary and another's alternative) stays a
    // distinct row.
    id: `collection:${r.wantedName}:${r.usedName}`,
    type: 'add',
    lane: 'collection',
    name: r.usedName,
    reason: r.reason,
    standsInFor: r.wantedName,
    whyFactors: r.whyFactors,
    ownership: 'owned',
    role: r.wantedRole,
    roleLabel: r.wantedRoleLabel,
    cmc: r.wantedCmc,
    alternatives: r.alternatives?.map(fromSubstituteRow),
  };
}

/**
 * A cross-deck move, seen from the deck it moves INTO (E90). An add row: the
 * copy is owned and the donor gets an owned patch, so it is fieldable tonight
 * (`owned`). Keyed on the move id, which the page resolves back to the move
 * to apply it (the donor slot and both physical copies live there, not here).
 */
export function fromCrossDeckMove(move: CrossDeckMove): Change {
  return {
    id: `decks:${move.id}`,
    type: 'add',
    lane: 'decks',
    name: move.cardName,
    reason: `Sitting in ${move.fromDeckName}. ${move.replacementName} takes its place there.`,
    whyFactors: move.whyMove,
    ownership: 'owned',
    cmc: move.cardCmc,
    typeLine: move.cardTypeLine,
    imageUrl: move.cardImageUrl,
  };
}

/**
 * A card really known to be rare or absent with this commander: a measured rate
 * under 1%, or an engine pick the page was read for (`rare`). A rate nobody
 * looked up (a stand-in, a land) is unknown, not rare. A combo completion is
 * proven by the combo, a Your-decks move is a card you already own moving over,
 * and a basic land is in every deck, so none of those is called rare either.
 * The one rule behind both the row's "Off-meta" chip and the feed's fold.
 */
export function isOffMetaChange(change: Change): boolean {
  if (change.lane === 'combos' || change.lane === 'decks') return false;
  if (/\bBasic\b/.test(change.typeLine ?? change.card?.type_line ?? '')) return false;
  if (typeof change.inclusion !== 'number') return !!change.rare;
  return classifyInclusion(change.inclusion).kind === 'offmeta';
}

/** Higher = stronger reason to keep this row when two sources name one card. */
function improveSignal(c: Change): number {
  let s = 0;
  if (c.ownership === 'owned')
    s += 1000; // owned beats everything (zero-spend)
  else if (c.ownership === 'in-other-deck' || c.ownership === 'in-cube') s += 500;
  if (c.isThemeSynergy || typeof c.synergy === 'number') s += 100; // load-bearing synergy
  if (c.lane === 'upgrade') s += 10; // optimizer-scored (whole-deck balanced)
  return s + (c.inclusion ?? 0); // EDHREC inclusion as the fine tiebreak
}

/**
 * Merge the Improve lane's add candidates from every source (gaps, optimize
 * additions, synergy picks, owned substitutes) into one list: dedupe by card
 * name (case-insensitive), keeping the higher-`improveSignal` row but **unioning**
 * the synergy signal and best-known inclusion/synergy — so a card recommended by
 * two sources surfaces as the stronger of the two (a staple that's also a synergy
 * pick keeps both). Cuts are NOT merged here (handled in the "Consider cutting"
 * sub-section). Returns owned-first order (the locked default).
 */
export function mergeImprove(changes: readonly Change[]): Change[] {
  const byName = new Map<string, Change>();
  for (const c of changes) {
    if (c.type !== 'add') continue;
    const key = c.name.toLowerCase();
    const prior = byName.get(key);
    if (!prior) {
      byName.set(key, { ...c });
      continue;
    }
    const winner = improveSignal(c) >= improveSignal(prior) ? c : prior;
    byName.set(key, {
      ...winner,
      isThemeSynergy: prior.isThemeSynergy || c.isThemeSynergy || undefined,
      inclusion: winner.inclusion ?? prior.inclusion ?? c.inclusion,
      rare: prior.rare || c.rare || undefined,
      synergy: winner.synergy ?? prior.synergy ?? c.synergy,
    });
  }
  return sortOwnedFirst([...byName.values()]);
}

/**
 * Adapt a Bracket Fit engine {@link BracketFitMove} into a `Change` for the
 * shared `<DeckCardRow>`. The engine emits three move types:
 *   - 'cut'  → cut `name` (ownership-blind, like an Optimize removal). The row
 *     IS the card leaving; its `isGameChanger` flags why it floors the bracket.
 *   - 'swap' → cut `name`, add `inName` (a same-role, lower-power replacement).
 *     The row surfaces the REPLACEMENT (`inName`) as its primary card — so the
 *     thumbnail, inclusion bar, role and ownership all describe the card coming
 *     IN — with the cut card folded into the reason ("Replaces {cut} — …"). The
 *     engine's inclusion/synergy/cmc/type/image already describe the replacement.
 *   - 'add'  → add `name` (power the deck up toward the target); all metadata
 *     describes the added card.
 *
 * Ownership is supplied live by the caller (re-derived each render, never cached)
 * and applies only to the card being ADDED — a pure cut is ownership-blind. For a
 * swap, ownership describes the replacement (the caller resolves it for `inName`).
 */
export function fromBracketFitMove(move: BracketFitMove, ownership?: ChangeOwnership): Change {
  if (move.type === 'swap' && move.inName) {
    // Render the replacement as the primary card; fold the cut into the reason.
    const reason = `Replaces ${move.name}: ${move.reason}`;
    return {
      id: `bracket-fit:swap:${move.name}`,
      type: 'swap',
      lane: 'bracket-fit',
      name: move.inName,
      inName: move.name, // the card being cut (the page reads this to find the slot)
      reason,
      whyFactors: buildBracketMoveFactors({
        type: 'swap',
        signal: move.signal,
        roleLabel: move.roleLabel,
        inclusion: move.inclusion,
      }),
      ownership,
      role: move.role,
      roleLabel: move.roleLabel,
      inclusion: move.inclusion,
      synergy: move.synergy,
      // The primary card is the one coming IN. On a downshift swap that's a
      // filtered (never-GC) replacement → false; on an upshift swap it can be a
      // Game Changer, carried as `inIsGameChanger`.
      isGameChanger: move.inIsGameChanger ?? false,
      group: move.signal,
      cmc: move.cmc,
      typeLine: move.typeLine,
      imageUrl: move.imageUrl,
    };
  }

  return {
    id: `bracket-fit:${move.type}:${move.name}`,
    type: move.type,
    lane: 'bracket-fit',
    name: move.name,
    reason: move.reason,
    whyFactors: buildBracketMoveFactors({
      type: move.type,
      signal: move.signal,
      roleLabel: move.roleLabel,
      inclusion: move.inclusion,
    }),
    // Adds carry live ownership; a pure cut is ownership-blind.
    ownership: move.type === 'cut' ? undefined : ownership,
    role: move.role,
    roleLabel: move.roleLabel,
    inclusion: move.inclusion,
    synergy: move.synergy,
    isGameChanger: move.isGameChanger,
    group: move.signal,
    cmc: move.cmc,
    typeLine: move.typeLine,
    imageUrl: move.imageUrl,
  };
}

const COLOR_NAME: Record<string, string> = {
  W: 'white',
  U: 'blue',
  B: 'black',
  R: 'red',
  G: 'green',
};

/**
 * Adapt a {@link LandUpgradeMove} (from the "Re-analyze lands" engine) into a
 * swap `Change`. Like a Bracket Fit swap, the row surfaces the REPLACEMENT
 * (`inCard`) as its primary card and folds the cut land into `inName` (the page
 * reads that to find the slot). Ownership is supplied live by the caller — the
 * engine now proposes both owned lands (apply-now) and strong on-color duals the
 * user may not own yet (acquire rows), so the row's owned/unowned badge is the
 * app's live ownership of the incoming land, not a fixed value.
 */
export function fromLandUpgradeMove(move: LandUpgradeMove, ownership: ChangeOwnership): Change {
  return {
    id: `lands:swap:${move.outName}→${move.inName}`,
    type: 'swap',
    lane: 'lands',
    name: move.inName, // incoming land (primary card)
    inName: move.outName, // cut land (the page finds its slot by this name)
    card: move.inCard,
    reason: move.reason,
    whyFactors: buildLandUpgradeFactors({
      fixesShortColors: move.fixesShortColors.map((c) => COLOR_NAME[c] ?? c),
      addsColors: move.addsColors.map((c) => COLOR_NAME[c] ?? c),
      strongerFixing: move.inScore - move.outScore >= 20,
      owned: move.owned,
      outName: move.outName,
    }),
    ownership,
    landColors: {
      adds: move.addsColors.map((c) => COLOR_NAME[c] ?? c),
      short: move.fixesShortColors.map((c) => COLOR_NAME[c] ?? c),
    },
    role: 'land',
    roleLabel: 'Lands',
    deltaScore: move.inScore - move.outScore,
    cmc: move.inCard.cmc,
    typeLine: move.inCard.type_line,
    rarity: move.inCard.rarity,
  };
}

export interface SwapChangeInput {
  /** The resolved card coming IN (the audition pick). */
  inCard: ScryfallCard;
  /** The in-deck card being CUT to make room. */
  outName: string;
  /** Data-grounded "why this swap" (e.g. the ranked cut's reason). */
  reason: string;
  /** Live ownership of the incoming card (re-derived by the caller, never cached). */
  ownership?: ChangeOwnership;
  /** Owning lane — defaults to `similar` (the audition/swap-in surface). */
  lane?: LaneId;
  /** EDHREC inclusion % of the incoming card, if known. */
  inclusion?: number;
  /** Functional role of the incoming card (key + display label). */
  role?: string;
  roleLabel?: string;
}

/**
 * Build a `type:'swap'` Change for a general add↔cut pair (the E20 audition: "add
 * X, cut Y as one move"). Mirrors the swap shape `fromBracketFitMove` uses and
 * `<DeckCardRow>` renders: `name`/`card` describe the card coming IN (the primary
 * card — its art, role, inclusion, ownership), and `inName` is the card being CUT
 * (the dimmed offender art on the left). The page reads `inName` to find the slot
 * to remove, then adds `name`. Keeps the pairing explicit in the data model
 * instead of buried in a callback closure.
 */
export function fromSwap({
  inCard,
  outName,
  reason,
  ownership,
  lane = 'similar',
  inclusion,
  role,
  roleLabel,
}: SwapChangeInput): Change {
  return {
    id: `swap:${outName}->${inCard.name}`,
    type: 'swap',
    lane,
    name: inCard.name,
    card: inCard,
    inName: outName,
    reason,
    ownership,
    inclusion,
    role,
    roleLabel,
    cmc: inCard.cmc,
    typeLine: inCard.type_line,
    imageUrl: inCard.image_uris?.normal ?? inCard.image_uris?.small,
  };
}

/**
 * Promote an already-built **incoming** add Change into a real `type:'swap'`
 * Change against `outName` — the in-deck card being CUT to make room. Reuses every
 * field the source adapter already computed (reason, ownership, inclusion, role,
 * cmc, image), so the swap row carries the incoming card as its primary art and
 * `outName` as the dimmed offender on the left (the dual-art `<DeckCardRow>` swap
 * branch lights up on `type:'swap'` + `inName`).
 *
 * This is the general counterpart to {@link fromSwap}: `fromSwap` needs a resolved
 * `ScryfallCard`, but the in-context swap surfaces ("Swap this card" / "Similar
 * cards") already hold a built Change — including **thin EDHREC gap rows that
 * carry no `ScryfallCard`** (the row resolves art by name). The apply path is
 * unchanged: callers still read `change.name` (the incoming card).
 */
export function toSwapAgainst(incoming: Change, outName: string): Change {
  return {
    ...incoming,
    type: 'swap',
    id: `swap:${outName}->${incoming.name}`,
    inName: outName,
  };
}

/**
 * Adapt a {@link CostSwapRow} (budget cost-optimizer suggestion) into a budget-lane
 * swap Change. `name` is the INCOMING cheaper card; `inName` is the OUTGOING expensive
 * card being replaced. `deltaPrice` is negative (savings = cost reduction). Ownership
 * is the live-resolved ownership of the INCOMING suggestion — owning the cheaper
 * card makes the swap free, so it badges and ranks like any other owned move.
 */
const COST_REASON: Record<CostSwapRow['confidence'], string> = {
  'drop-in': 'Same job for less',
  sidegrade: 'Cheaper, played a little less',
  budget: 'Cheaper, a step down in power',
};

export function fromCostSwapRow(row: CostSwapRow, ownership?: ChangeOwnership): Change {
  // The confidence tier renders as a VerdictBadge and the savings as the row's
  // price delta; the whyFactors disclosure adds what those *mean* (is the cheaper
  // card a fair replacement?) without restating either. See DeckCardRow.
  return {
    id: `budget:${row.currentName}`,
    type: 'swap',
    lane: 'budget',
    name: row.suggestionName,
    inName: row.currentName,
    // Every row says why, in the words the badge only abbreviates (T171 round
    // 3: a budget swap was applied with no reason at all).
    reason: COST_REASON[row.confidence],
    ownership,
    deltaPrice: -row.savings,
    priceCurrency: row.currency,
    confidence: row.confidence,
    inclusion: row.suggestionInclusion,
    outInclusion: row.currentInclusion,
    cmc: row.suggestionCmc,
    whyFactors: buildBudgetSwapFactors({
      confidence: row.confidence,
      suggestionInclusion: row.suggestionInclusion,
      owned: ownership === 'owned',
      currentCmc: row.currentCmc,
      suggestionCmc: row.suggestionCmc,
    }),
  };
}

/**
 * Adapt a one-away {@link ComboMatch} into a combos-lane add Change for the missing
 * card. The reason names every piece and claims no result (`comboLine`).
 * Ownership is the live-resolved ownership of the missing card — owning the last
 * piece of a combo is the feed's strongest "free win" signal.
 */
export function fromComboCompletion(
  match: ComboMatch,
  missingCardName: string,
  ownership?: ChangeOwnership
): Change {
  const reason = comboLine(
    match.combo.cards.map((c) => c.cardName),
    missingCardName
  );
  const comboFloor =
    match.combo.spellbookBracket == null
      ? undefined
      : numberedComboFloor({
          comboId: match.combo.id,
          cardCount: match.combo.cards.length,
          results: match.combo.produces,
          spellbookBracket: match.combo.spellbookBracket,
          bracketTag: match.combo.bracketTag,
        });
  return {
    id: `combos:${missingCardName}`,
    type: 'add',
    lane: 'combos',
    name: missingCardName,
    reason,
    whyFactors: buildComboCompletionFactors({
      totalPieces: match.combo.cards.length,
      floor: comboFloor,
      popularity: match.combo.popularity,
      owned: ownership === 'owned',
    }),
    ownership,
    comboPartners: match.combo.cards
      .map((c) => c.cardName)
      .filter((n) => n !== missingCardName)
      .join(' + '),
    comboPopularity: match.combo.popularity,
    comboPieces: match.combo.cards.length,
    comboBracket: comboFloor,
    comboEarly:
      match.combo.spellbookBracket == null &&
      match.combo.cards.length <= 2 &&
      match.combo.bracketTag !== 'E' &&
      match.combo.bracketTag !== 'C',
  };
}
