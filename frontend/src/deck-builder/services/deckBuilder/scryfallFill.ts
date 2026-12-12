// Scryfall-search fallback fill: used when EDHREC pools can't satisfy a slot
// target. Extracted verbatim from deckGenerator.ts.
import { logger } from '@/lib/util/logger';
import type { ScryfallCard, MaxRarity, CollectionStrategy } from '@/deck-builder/types';
import { searchCards, commanderSearchIdentity } from '@/deck-builder/services/scryfall/client';
import { BudgetTracker } from './budgetTracker';
import {
  exceedsMaxPrice,
  exceedsMaxRarity,
  constrainsToCollection,
  notInCollection,
  isOwnedBudgetExempt,
  isOwnedRarityExempt,
  isDeadInIdentity,
  notOnArena,
  exceedsCmcCap,
  notLegalForFormat,
  fitsLandSlot,
  fitsSpellSlot,
} from './deckFilters';
import { frontFaceName } from '@/lib/cards/card-text';
import { buildSynergyFingerprint, synergyScore } from './synergyFingerprint';
import type { BracketGuard } from './bracketGuard';
import {
  validateCardRole,
  isOneSidedWipe,
  getWipeScope,
  type RoleKey,
} from '@/deck-builder/services/tagger/client';
import { wipeQualityPenalty } from './wipeTieBreaks';
import { roleCapTolerance, ROLE_CAP_HATCH_MAX_PER_PASS } from './categorize';
import { qualifiedPayoffMismatch } from './nonbo';
import type { SubstituteCandidate } from './substituteFinder';

/** Names per owned-pool search: a `!"A" or !"B"` clause stays well inside URL limits. */
const OWNED_CHUNK = 30;
/** Most chunks one fill walks: 20 × 30 = the 600 best-ranked owned candidates. */
// ponytail: hard cap on owned candidates searched per fill — raise it if a fill
// whose query names no type (so the type pre-filter drops nothing) comes up short.
const OWNED_MAX_CHUNKS = 20;

/** The type words a Scryfall type query asks for / excludes: `t:creature`,
 *  `t:artifact -t:creature`, `(t:creature OR t:instant)`. Null when the query
 *  names no type, so the pre-filter then drops nothing. */
function queryTypeWords(query: string): { any: string[]; not: string[] } | null {
  const any = [...query.matchAll(/(?<![-\w])t:(\w+)/g)].map((m) => m[1].toLowerCase());
  const not = [...query.matchAll(/-t:(\w+)/g)].map((m) => m[1].toLowerCase());
  return any.length > 0 || not.length > 0 ? { any, not } : null;
}

/**
 * Owned-only fills draw from the collection itself. The global edhrec-ordered
 * page (175 cards) holds a small slice of what the player owns, so filtering it
 * by ownership afterward starved the owned backfill and the land fallback: they
 * saw only the globally-top owned cards, then the deck reached outside the
 * collection and said the collection had run out. This ranks the collection by
 * the same scoring the fill applies (lift, then tag synergy with the deck so
 * far), then asks Scryfall for chunks of those exact names under the full fill
 * query, so rarity, price, Arena and the user's filter still apply, until enough
 * survive.
 */
async function searchOwnedPool(
  fullQuery: string,
  pool: readonly SubstituteCandidate[],
  colorIdentity: string[],
  usedNames: Set<string>,
  bannedCards: Set<string>,
  want: number,
  liftScoreOf?: (name: string) => number
): Promise<ScryfallCard[]> {
  const types = queryTypeWords(fullQuery);
  const fingerprint = buildSynergyFingerprint(usedNames);
  const ranked = pool
    .map((e, i) => ({ e, i }))
    .filter(({ e }) => {
      if (usedNames.has(e.name) || usedNames.has(frontFaceName(e.name))) return false;
      if (bannedCards.has(e.name)) return false;
      if (!e.colorIdentity.every((c) => colorIdentity.includes(c))) return false;
      const tl = e.typeLine?.toLowerCase();
      if (types && tl) {
        if (types.not.some((t) => tl.includes(t))) return false;
        if (types.any.length > 0 && !types.any.some((t) => tl.includes(t))) return false;
      }
      return true;
    })
    .map(({ e, i }) => ({
      name: e.name,
      i,
      l: liftScoreOf?.(e.name) ?? 0,
      s: fingerprint.size > 0 ? synergyScore(e.name, fingerprint) : 0,
    }))
    .sort((a, b) => b.l - a.l || b.s - a.s || a.i - b.i);

  const found = new Map<string, ScryfallCard>();
  for (let c = 0; c < OWNED_MAX_CHUNKS && c * OWNED_CHUNK < ranked.length; c++) {
    const names = ranked.slice(c * OWNED_CHUNK, (c + 1) * OWNED_CHUNK).map((r) => r.name);
    const clause = names.map((n) => `!"${n.replace(/"/g, '')}"`).join(' or ');
    const res = await searchCards(
      `(${clause}) ${fullQuery}`,
      commanderSearchIdentity(colorIdentity),
      { order: 'edhrec' }
    );
    for (const card of res.data) found.set(card.name, card);
    if (found.size >= want) break;
  }
  return [...found.values()];
}

/**
 * Same hard role-cap gate as the primary pick loop (cardPicking.ts's
 * RoleCapConfig), for the Scryfall-search fallback fill. No pre-built
 * cardRoleMap here — these are live Scryfall search results, not an EDHREC
 * pool with pre-known names — so role is derived per-candidate via
 * `validateCardRole`. `currentRoleCounts` is shared/mutated live like the
 * rest of FillHardGates' running counts.
 */
export interface RoleCapGate {
  roleTargets: Record<RoleKey, number>;
  currentRoleCounts: Record<RoleKey, number>;
  /** Shared across every gated path in the generation — incremented whenever
   *  the escape hatch admits an over-cap card, so the build report can
   *  disclose it in one aggregate note (never silent). */
  overflowCounts?: Partial<Record<RoleKey, number>>;
}

/** A fill is the backstop behind the EDHREC pick loop, which already chose the
 *  deck-appropriate wipes. Past that, a wipe costs the deck's own board, so its
 *  cap sits at target + 1 (target for a board-centric plan), the band the
 *  post-fill rebalance trims to, not the generic max(2, 20%). */
function fillRoleCap(role: RoleKey, target: number, boardCentric: boolean): number {
  if (role === 'boardwipe') return target + (boardCentric ? 0 : 1);
  return target + roleCapTolerance(target);
}

// Hard gates the EDHREC-pool picker (cardPicking.ts) enforces but a raw
// Scryfall search can't express in its query string. Threaded here so the
// fallback fill can never admit a card the primary path would have rejected
// (E71 controls audit): salt tolerance, the game-changer cap, and the
// target-bracket ceilings. All shared refs — counts accumulate across every
// fill in the same generation, exactly like the picking phases.
export interface FillHardGates {
  /** E1116: a take's demoted cards, reached only after every other candidate. */
  demoted?: ReadonlySet<string>;
  isSaltBlocked?: (name: string) => boolean;
  bracketGuard?: BracketGuard;
  gameChangerNames?: Set<string>;
  gameChangerCount?: { value: number };
  maxGameChangers?: number;
  /** Set per-call (not on the shared base gates object) where the brief
   *  actually wants role-awareness — see deckGenerator.ts call sites. */
  roleCap?: RoleCapGate;
  /** Live snapshot of every card seated so far this generation (all
   *  categories, all fill/pick paths) — needed to evaluate whether a
   *  color/type-qualified ETB/death payoff (E111, e.g. Ayara, First of
   *  Locthwain) the deck can't feed is being seated in place of an
   *  unqualified equivalent. Undefined disables the gate (tests that don't
   *  care about it never need to thread it through). */
  deckCardsSoFar?: () => ScryfallCard[];
  /** Shared across every gated path, like `overflowCounts` — incremented
   *  whenever the escape hatch admits a qualified-mismatched card rather
   *  than shipping the deck short (E111), so the build report can disclose
   *  it once, never silently. */
  qualifiedGateOverflowCount?: { value: number };
  /** The collection's own cards (E1003): an owned-only fill draws its candidates
   *  from these instead of the global edhrec page. */
  ownedPool?: readonly SubstituteCandidate[];
  /** The deck's planned type mix when the plan is board-centric (tokens, tribal,
   *  go-wide, attack-trigger), else undefined; read lazily, since the plan
   *  resolves after the gates exist. A wipe torches such a deck's own board, so a
   *  fill caps wipes at target, sorts them behind every other candidate by
   *  wipeQualityPenalty (one-sided first), and its escape hatch refuses a
   *  symmetric one. */
  boardCentricTargets?: () => Record<string, number> | undefined;
  /** Cap only these roles. A last-resort backfill sets it to the roles that cost
   *  the deck something past target, so a cap cannot leave it short. */
  capOnly?: readonly RoleKey[];
}

/** Own-board cost of seating `card` as a wipe: 0 for anything else, or when the plan is not board-centric. */
function wipeCost(card: ScryfallCard, gates?: FillHardGates): number {
  const targets = gates?.boardCentricTargets?.();
  if (!targets || validateCardRole(card) !== 'boardwipe') return 0;
  return wipeQualityPenalty(card, isOneSidedWipe, getWipeScope, targets);
}

/**
 * Would seating `card` cross the target-bracket ceiling or the Game Changer
 * limit? For a seating path that doesn't go through `fillWithScryfall` (the
 * owned-substitute tier), which would otherwise ship a Game Changer into a
 * bracket-2 deck. Mirrors the checks inside `tryAcceptCard`.
 */
export function exceedsFillCeilings(card: ScryfallCard, gates?: FillHardGates): boolean {
  if (gates?.bracketGuard?.exceedsCeiling(card.name)) return true;
  return (
    !!gates?.gameChangerNames?.has(card.name) &&
    gates.maxGameChangers !== undefined &&
    (gates.gameChangerCount?.value ?? 0) >= gates.maxGameChangers
  );
}

/** Count a card seated outside `fillWithScryfall` against the same ceilings. */
export function recordFillSeat(card: ScryfallCard, gates?: FillHardGates): void {
  if (gates?.gameChangerNames?.has(card.name) && gates.gameChangerCount) {
    card.isGameChanger = true;
    gates.gameChangerCount.value++;
  }
  gates?.bracketGuard?.record(card.name);
}

// Fill remaining slots with Scryfall search (fallback)
export async function fillWithScryfall(
  query: string,
  colorIdentity: string[],
  count: number,
  usedNames: Set<string>,
  bannedCards: Set<string> = new Set(),
  maxCardPrice: number | null = null,
  maxRarity: MaxRarity = null,
  maxCmc: number | null = null,
  budgetTracker: BudgetTracker | null = null,
  collectionNames?: Set<string>,
  currency: 'USD' | 'EUR' = 'USD',
  arenaOnly: boolean = false,
  scryfallQuery: string = '',
  collectionStrategy: CollectionStrategy = 'full',
  ignoreOwnedBudget: boolean = false,
  ignoreOwnedRarity: boolean = false,
  cardAllowed?: (card: ScryfallCard) => boolean,
  // EDHREC lift clusterScore lookup (E71 slice 2), lowercase name -> score,
  // 0 for cards with no lift connectivity. Primary re-rank key below — with
  // no lift data every score is 0, so the sort falls through to today's
  // fingerprint order unchanged.
  liftScoreOf?: (name: string) => number,
  gates?: FillHardGates,
  // Format-keyed legality (commander/PDH/brawl). A raw Scryfall search isn't
  // pre-scoped to the format the way the EDHREC pool nominally is, so once
  // the primary pick loop correctly rejects a banned/not-legal card, this
  // fallback must not silently re-add it from its own independent search
  // (E-arena-leak follow-up). Optional/undefined falls back to commander
  // legality (notLegalForFormat's own default) — safe for every existing
  // caller that doesn't thread it.
  mtgFormat?: string,
  // Which bucket the caller seats the result in (E525). The query can't
  // decide it: `t:creature` also returns a land whose back face is a
  // creature, and `t:land` returns a spell whose back face is a land.
  slot: 'spell' | 'land' = 'spell'
): Promise<ScryfallCard[]> {
  if (count <= 0) return [];

  // Add rarity filter to Scryfall query if set (skip when owned cards can bypass rarity)
  let fullQuery = query;
  if (maxRarity && !ignoreOwnedRarity) {
    fullQuery += ` r<=${maxRarity}`;
  }
  // Add CMC cap to Scryfall query (Tiny Leaders)
  if (maxCmc !== null) {
    fullQuery += ` cmc<=${maxCmc}`;
  }
  // Restrict to Arena-available cards
  if (arenaOnly) {
    fullQuery += ` game:arena`;
  }
  // The price cap goes into the query too, not only the pass-2 gate below.
  // The search is ordered by EDHREC rank, so under a tight cap nearly every
  // card on the page it returns is over it: the fill threw the page away and
  // reported the pool exhausted while thousands of in-budget commons were
  // never asked for (LIVE: a $0.25 cap with a $15 budget shipped Krenko with
  // 66 lands). Skipped when owned cards are budget-exempt — the query can't
  // see ownership, and an owned pricey card must still be reachable.
  const queryPriceCap = budgetTracker?.getEffectiveCap(maxCardPrice) ?? maxCardPrice;
  if (queryPriceCap !== null && !(ignoreOwnedBudget && collectionNames?.size)) {
    fullQuery += ` ${currency === 'EUR' ? 'eur' : 'usd'}<=${queryPriceCap.toFixed(2)}`;
  }
  // Append user's additional Scryfall filters
  if (scryfallQuery.trim()) {
    fullQuery += ` ${scryfallQuery.trim()}`;
  }

  try {
    const fromOwnedPool =
      constrainsToCollection(collectionStrategy) &&
      !!collectionNames?.size &&
      !!gates?.ownedPool?.length;
    const candidates = fromOwnedPool
      ? await searchOwnedPool(
          fullQuery,
          gates!.ownedPool!,
          colorIdentity,
          usedNames,
          bannedCards,
          Math.max(count * 4, 40),
          liftScoreOf
        )
      : (
          await searchCards(fullQuery, commanderSearchIdentity(colorIdentity), {
            order: 'edhrec',
          })
        ).data;

    // Pass 1: cards clearing the static gates, in Scryfall's global edhrec order.
    // Budget is applied in pass 2 since its cap moves as we deduct.
    const passing: ScryfallCard[] = [];
    for (const card of candidates) {
      if (usedNames.has(card.name)) continue; // Commander format is always singleton
      if (bannedCards.has(card.name)) continue; // Skip banned cards
      if (!(slot === 'land' ? fitsLandSlot(card) : fitsSpellSlot(card))) continue;
      if (isDeadInIdentity(card, colorIdentity)) continue; // E282: off-color payoff (a medallion in the wrong color)
      if (cardAllowed && !cardAllowed(card)) continue;
      if (constrainsToCollection(collectionStrategy) && notInCollection(card.name, collectionNames))
        continue;
      if (!isOwnedRarityExempt(card.name, collectionNames, ignoreOwnedRarity)) {
        if (exceedsMaxRarity(card, maxRarity)) continue;
      }
      if (exceedsCmcCap(card, maxCmc)) continue;
      if (notOnArena(card, arenaOnly)) continue;
      if (notLegalForFormat(card, mtgFormat)) continue;
      if (gates?.isSaltBlocked?.(card.name)) continue;
      passing.push(card);
    }

    // In owned-only modes the candidates are all cards the user happens to own of
    // this type — Scryfall's global edhrec_rank says nothing about their fit with
    // this commander. Re-rank by how well each card's tagger tags match the deck
    // built so far (usedNames), so slots fill with the most on-theme owned card
    // rather than just the globally-best legal one. Stable sort → cards with no
    // shared tags keep their edhrec order. Other modes are left untouched.
    if (constrainsToCollection(collectionStrategy)) {
      const fingerprint = buildSynergyFingerprint(usedNames);
      if (fingerprint.size > 0) {
        const scored = passing.map((card, i) => ({
          card,
          i,
          l: liftScoreOf?.(card.name) ?? 0,
          s: synergyScore(card.name, fingerprint),
        }));
        scored.sort((a, b) => b.l - a.l || b.s - a.s || a.i - b.i);
        passing.length = 0;
        for (const { card } of scored) passing.push(card);
      }
    }

    if (gates?.boardCentricTargets?.()) {
      const keyed = passing.map((card, i) => ({ card, i, w: wipeCost(card, gates) }));
      keyed.sort((a, b) => a.w - b.w || a.i - b.i);
      passing.length = 0;
      for (const { card } of keyed) passing.push(card);
    }

    // Pass 2: take up to `count`, applying the dynamic budget/price gate in order.
    const result: ScryfallCard[] = [];
    // Candidates skipped ONLY for being over their role's cap — replayed as an
    // escape hatch (least-over-target first) if the fill would otherwise ship
    // short, same shape as the primary pick loop's role-cap gate.
    const capSkipped: ScryfallCard[] = [];
    // Candidates skipped for being a qualified ETB/death payoff (E111) the
    // deck can't feed while an unqualified equivalent is available — same
    // escape-hatch shape as capSkipped, kept separate so a qualified-gate
    // admission never gets misattributed to the role-cap disclosure.
    const qualifiedGateSkipped: ScryfallCard[] = [];
    const tryAcceptCard = (
      card: ScryfallCard,
      allowCapOverflow: boolean,
      allowQualifiedOverflow = false
    ): boolean => {
      const ownedExempt = isOwnedBudgetExempt(card.name, collectionNames, ignoreOwnedBudget);
      if (!ownedExempt) {
        const effectiveCap = budgetTracker?.getEffectiveCap(maxCardPrice) ?? maxCardPrice;
        if (exceedsMaxPrice(card, effectiveCap, currency)) return false;
      }
      if (
        !allowQualifiedOverflow &&
        gates?.deckCardsSoFar &&
        qualifiedPayoffMismatch(card, gates.deckCardsSoFar(), passing)
      ) {
        qualifiedGateSkipped.push(card);
        return false;
      }
      // Running-count gates (checked at accept time, like cardPicking's tryPick,
      // so counts shared with the picking phases stay accurate).
      if (gates?.bracketGuard?.exceedsCeiling(card.name)) return false;
      const isGC = gates?.gameChangerNames?.has(card.name) ?? false;
      if (
        isGC &&
        gates?.gameChangerCount &&
        gates.maxGameChangers !== undefined &&
        gates.gameChangerCount.value >= gates.maxGameChangers
      )
        return false;
      if (!allowCapOverflow && gates?.roleCap) {
        const role = validateCardRole(card);
        if (role && (!gates.capOnly || gates.capOnly.includes(role))) {
          const target = gates.roleCap.roleTargets[role] ?? 0;
          if (
            target > 0 &&
            (gates.roleCap.currentRoleCounts[role] ?? 0) >=
              fillRoleCap(role, target, !!gates.boardCentricTargets?.())
          ) {
            capSkipped.push(card);
            return false;
          }
        }
      }
      if (isGC && gates?.gameChangerCount) {
        card.isGameChanger = true;
        gates.gameChangerCount.value++;
      }
      if (allowQualifiedOverflow && gates?.qualifiedGateOverflowCount) {
        gates.qualifiedGateOverflowCount.value++;
      }
      gates?.bracketGuard?.record(card.name);
      result.push(card);
      usedNames.add(card.name);
      // Also mark front-face name for DFCs so EDHREC-sourced checks match
      if (card.name.includes(' // ')) usedNames.add(frontFaceName(card.name));
      if (!ownedExempt) budgetTracker?.deductCard(card);
      if (gates?.roleCap) {
        const role = validateCardRole(card);
        if (role) {
          gates.roleCap.currentRoleCounts[role] = (gates.roleCap.currentRoleCounts[role] ?? 0) + 1;
          if (allowCapOverflow && gates.roleCap.overflowCounts) {
            gates.roleCap.overflowCounts[role] = (gates.roleCap.overflowCounts[role] ?? 0) + 1;
          }
        }
      }
      return true;
    };

    if (gates?.demoted?.size) {
      const late = passing.filter((c) => gates.demoted!.has(c.name));
      if (late.length > 0)
        passing.splice(
          0,
          passing.length,
          ...passing.filter((c) => !gates.demoted!.has(c.name)),
          ...late
        );
    }
    for (const card of passing) {
      if (result.length >= count) break;
      tryAcceptCard(card, false);
    }

    if (gates?.roleCap && result.length < count && capSkipped.length > 0) {
      const roleCap = gates.roleCap;
      capSkipped.sort((a, b) => {
        const roleA = validateCardRole(a);
        const roleB = validateCardRole(b);
        const overA = roleA
          ? (roleCap.currentRoleCounts[roleA] ?? 0) - (roleCap.roleTargets[roleA] ?? 0)
          : 0;
        const overB = roleB
          ? (roleCap.currentRoleCounts[roleB] ?? 0) - (roleCap.roleTargets[roleB] ?? 0)
          : 0;
        return overA - overB || wipeCost(a, gates) - wipeCost(b, gates);
      });
      let admitted = 0;
      for (const card of capSkipped) {
        if (result.length >= count) break;
        if (admitted >= ROLE_CAP_HATCH_MAX_PER_PASS) break;
        // The hatch exists so a pass never ships short over a soft target. A
        // symmetric wipe in a board-centric plan is not worth that: it torches
        // the deck's own board, and a later fill closes the gap with a spell
        // that costs nothing (E1009: Krenko's typed instant fill ran out of
        // owned instants and the hatch seated two wipes).
        if (wipeCost(card, gates) > 0) continue;
        if (tryAcceptCard(card, true)) admitted++;
      }
    }

    // Qualified-payoff escape hatch (E111) — mirrors the role-cap hatch above:
    // seating a dead-text qualified payoff still beats shipping the deck
    // short, so replay the skipped candidates once nothing else is left.
    if (result.length < count && qualifiedGateSkipped.length > 0) {
      let admitted = 0;
      for (const card of qualifiedGateSkipped) {
        if (result.length >= count) break;
        if (admitted >= ROLE_CAP_HATCH_MAX_PER_PASS) break;
        if (tryAcceptCard(card, false, true)) admitted++;
      }
    }

    return result;
  } catch (error) {
    logger.error(`Scryfall fallback failed for query "${query}":`, error);
    return [];
  }
}
