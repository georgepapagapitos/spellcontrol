// Bracket band guardrail for generation: turns the estimator's per-card FLOOR
// signals (Game Changers, fast mana Game Changers, mass land denial, extra
// turns, stax) into pick-time
// ceilings derived from the user's target bracket, so a deck lands in-band BY
// CONSTRUCTION instead of overshooting and being patched by the post-gen
// bracketFit coach.
//
// Scope: only the per-card floors with no cross-card dependency. The 2-card
// combo floor is deliberately NOT handled here — generation actively boosts
// toward combos and a post-pick combo audit re-assembles them, so enforcing
// that floor needs combo-boost + audit suppression (a separate change).
//
// Ceilings come straight from bracketEstimator's floor thresholds (Commander
// Brackets update, 2026-12-14):
//   Game Changers: 1+ -> B3, 4+ -> B4, 7+ -> B5
//   Fast mana Game Changers: 1+ -> B4, 4+ -> B5
//   Mass land denial: 1+ -> B5
//   Extra turns: 2+ -> B4
//   Stax: 3+ -> B3, 5+ -> B4
// so to stay at/below target N we cap each signal at the largest count that
// doesn't trip the next floor.
import type { TargetBracket } from '@/deck-builder/types';
import {
  isStaxPiece,
  isMassLandDenialFloor,
  isGameChangerCard,
  isPermanentFastManaGameChanger,
  isExtraTurnFloor,
} from './bracketEstimator';

export interface BracketCeilings {
  gameChangers: number;
  /** The official Permanent Fast Mana sub-list. Each one also counts as a Game Changer. */
  fastManaGameChangers: number;
  massLandDenial: number;
  extraTurns: number;
  stax: number;
}

// `undefined`/`'all'` (no target picked) => no guardrail (all Infinity).
export function bracketCeilings(target: TargetBracket | undefined): BracketCeilings {
  if (target === undefined || target === 'all') {
    return {
      gameChangers: Infinity,
      fastManaGameChangers: Infinity,
      massLandDenial: Infinity,
      extraTurns: Infinity,
      stax: Infinity,
    };
  }
  return {
    // 1 GC forces B3, 4 force B4, 7 force B5: B<=2 none, B3 3, B4 6.
    gameChangers: target <= 2 ? 0 : target === 3 ? 3 : target === 4 ? 6 : Infinity,
    // One fast mana GC forces B4 and a fourth forces B5: none below B4, B4 3.
    fastManaGameChangers: target <= 3 ? 0 : target === 4 ? 3 : Infinity,
    // Any MLD forces B5, so anything below B5 allows none.
    massLandDenial: target <= 4 ? 0 : Infinity,
    // 2 extra-turn cards force B4, so B<=3 allows one. The estimator does not
    // look for recursion of that one (ruling D6).
    extraTurns: target <= 3 ? 1 : Infinity,
    // 3 stax -> B3, 5 stax -> B4. B<=2 allows 2; B3 allows 4.
    stax: target <= 2 ? 2 : target === 3 ? 4 : Infinity,
  };
}

/** Each ceiling in the player's words, for a refusal or an override note. */
export const CEILING_WORDS: Record<keyof BracketCeilings, string> = {
  gameChangers: 'Game Changers',
  fastManaGameChangers: 'fast mana Game Changers',
  massLandDenial: 'mass land denial cards',
  extraTurns: 'extra turn cards',
  stax: 'stax pieces',
};

// True when no ceiling is finite — i.e. the guard would never skip anything, so
// callers can skip constructing/passing it.
export function ceilingsAreOpen(c: BracketCeilings): boolean {
  return (
    c.gameChangers === Infinity &&
    c.fastManaGameChangers === Infinity &&
    c.massLandDenial === Infinity &&
    c.extraTurns === Infinity &&
    c.stax === Infinity
  );
}

// Tracks how many of each floor-triggering card have been picked so far and
// answers "would picking this one cross a ceiling?". Shared across all picking
// phases (like the gameChangerCount ref) so counts accumulate over the build.
//
// A card counts under every category it matches, like the estimator: a Mana
// Vault is a Game Changer AND a fast mana Game Changer, and the rare card on two
// floor lists counts toward both. Picking it must clear every one of its
// ceilings. This is a guardrail, not the post-gen estimate — the estimate still
// runs and surfaces any residual drift.
export class BracketGuard {
  private counts: Record<keyof BracketCeilings, number> = {
    gameChangers: 0,
    fastManaGameChangers: 0,
    massLandDenial: 0,
    extraTurns: 0,
    stax: 0,
  };

  constructor(
    private readonly ceilings: BracketCeilings,
    private readonly gameChangerNames: Set<string>
  ) {}

  /** Every ceiling a card counts against, tightest-named first. */
  categories(name: string): (keyof BracketCeilings)[] {
    const out: (keyof BracketCeilings)[] = [];
    const gc = isGameChangerCard(name, this.gameChangerNames);
    if (gc && isPermanentFastManaGameChanger(name)) out.push('fastManaGameChangers');
    if (gc) out.push('gameChangers');
    if (isMassLandDenialFloor(name)) out.push('massLandDenial');
    if (isExtraTurnFloor(name)) out.push('extraTurns');
    if (isStaxPiece(name)) out.push('stax');
    return out;
  }

  /**
   * The ceiling a card counts against that is over (or the first it counts
   * against when none is), or null. Public so a refusal can name it.
   */
  category(name: string): keyof BracketCeilings | null {
    const cats = this.categories(name);
    return cats.find((c) => this.isOver(c)) ?? cats[0] ?? null;
  }

  // Would adding `name` push any of its signals past the target-bracket ceiling?
  exceedsCeiling(name: string): boolean {
    return this.ceilingCrossedBy(name) !== null;
  }

  /** The first ceiling adding `name` would cross, or null. */
  ceilingCrossedBy(name: string): keyof BracketCeilings | null {
    return this.categories(name).find((cat) => this.counts[cat] >= this.ceilings[cat]) ?? null;
  }

  // Record an accepted card so later picks see the updated running count.
  record(name: string): void {
    for (const cat of this.categories(name)) this.counts[cat]++;
  }

  // Independent copy with the same ceilings/counts so far — for a caller
  // that needs to test a large batch of candidates against the current
  // picture without committing real `.record()`s for the (usually most of
  // them) it doesn't end up keeping (e.g. the land-squeeze wildcard scan).
  clone(): BracketGuard {
    const copy = new BracketGuard(this.ceilings, this.gameChangerNames);
    copy.counts = { ...this.counts };
    return copy;
  }

  // E1135: a guard with the same ceilings whose counts are read from `names` (a
  // deck as it stands) rather than the running count, which keeps every card the
  // build picked, including ones a later pass cut.
  recount(names: Iterable<string>): BracketGuard {
    const copy = new BracketGuard(this.ceilings, this.gameChangerNames);
    for (const name of names) copy.record(name);
    return copy;
  }

  // Is the count for `cat` past its ceiling?
  isOver(cat: keyof BracketCeilings): boolean {
    return this.counts[cat] > this.ceilings[cat];
  }
}
