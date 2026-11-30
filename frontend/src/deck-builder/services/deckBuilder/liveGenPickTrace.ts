// E1061/E1063: what each type pass seated for a role, and which candidates for
// the same role sat in the pools at that moment, for the live panel's stability
// report (frontend/scripts/gen-stability.mjs, `roleRankRegret`).
//
// The six type passes run one after another (creature, instant, sorcery,
// artifact, enchantment, planeswalker). A role seat a pass fills is gone for
// every later pass, so whether a role ends up holding its best candidates
// depends on which pass they belong to. The live test wraps
// `pickEdhrecTypePass` with `tracePick`, which records the pass's picks and the
// role-bearing candidates its pool held. Test-only: production code never
// imports this.

interface PoolCard {
  name: string;
  inclusion: number;
  synergy?: number;
  primary_type: string;
  isThemeSynergyCard?: boolean;
  isNewCard?: boolean;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type P2 = any;
interface CtxLike {
  cardMap: Map<string, { name: string; type_line?: string; color_identity?: string[] }>;
  usedNames: Set<string>;
  bannedCards: Set<string>;
  colorIdentity: string[];
  cardRoleMap: Map<string, string>;
  roleTargets: Record<string, number> | null;
  currentRoleCounts: Record<string, number>;
  brewLevel: number;
  maxCardPrice?: number | null;
  getComboBoosts?: () => Map<string, number>;
  comboLinePieces?: ReadonlySet<string>;
  withPackageBoosts?: (boosts: Map<string, number>, pool: P2[]) => Map<string, number>;
  curveTargets?: Record<number, number>;
  currentCurveCounts?: Record<number, number>;
  budgetTracker?: {
    remainingBudget: number;
    cardsRemaining: number;
    getEffectiveCap: (max: number | null) => number | null;
  } | null;
}

export interface PickTraceCandidate {
  name: string;
  role: string;
  inclusion: number;
  synergy: number;
  theme: boolean;
  isNew: boolean;
  /** EDHREC's type for the row; `Unknown` rows sit in every pool. */
  primaryType: string;
  typeLine: string;
}
export interface PickTracePass {
  type: string;
  target: number;
  /** Role counts as the pass began. */
  roleCountsBefore: Record<string, number>;
  roleTargets: Record<string, number> | null;
  /** Role-bearing cards the pool held that were free to pick (not used, not banned, in identity). */
  candidates: PickTraceCandidate[];
  /** The names holding a role seat as the pass began, over this pass and the
   *  ones after it (typePassPick.ts's settledSeatHolders); absent before E1061. */
  holders?: string[];
  picked: { name: string; role: string | null }[];
  /** Under a deck budget: the tracker as the pass began. */
  budget?: { cap: number | null; remaining: number; cardsRemaining: number };
  /** Every free pool card, role or not: [name, inclusion, synergy, theme]. */
  pool?: [string, number, number, boolean][];
  /** Combo boosts (> 0) and the E532 combo-line pieces as the pass began. */
  combo?: { boosts: [string, number][]; linePieces: string[] };
  /** Package and lift boosts the pass adds (role boosts aside), > 0 only. */
  pkg?: [string, number][];
  curve?: { targets: Record<number, number>; counts: Record<number, number> };
}

type TraceHolder = { __pickTrace?: PickTracePass[] };

/** Empty the trace; the live test calls this before each deck. */
export function resetPickTrace(): void {
  (globalThis as TraceHolder).__pickTrace = [];
}

/** The passes traced since the last reset, in run order (null when never reset). */
export function readPickTrace(): PickTracePass[] | null {
  return (globalThis as TraceHolder).__pickTrace ?? null;
}

function inIdentity(card: { color_identity?: string[] }, identity: string[]): boolean {
  return (card.color_identity ?? []).every((c) => identity.includes(c));
}

/**
 * `fn` (pickEdhrecTypePass) that records its pool's role candidates before the
 * pick and its picks after. The dry run inside typePassPick.ts calls the real
 * function directly, so only the six real passes are traced.
 */
export function tracePick<C extends CtxLike, P extends PoolCard, R extends { name: string }>(
  fn: (ctx: C, type: string, pool: P[], target: number, message: string, pct: number) => R[],
  holdersOf?: (
    ctx: C,
    roleTargets: NonNullable<C['roleTargets']>,
    pass: { type: string; pool: P[]; target: number }
  ) => Iterable<string>
): (ctx: C, type: string, pool: P[], target: number, message: string, pct: number) => R[] {
  return (ctx, type, pool, target, message, pct) => {
    const trace = (globalThis as TraceHolder).__pickTrace;
    if (!trace) return fn(ctx, type, pool, target, message, pct);
    const candidates: PickTraceCandidate[] = [];
    for (const c of pool) {
      const role = ctx.cardRoleMap.get(c.name);
      if (!role || ctx.usedNames.has(c.name) || ctx.bannedCards.has(c.name)) continue;
      const card = ctx.cardMap.get(c.name);
      if (!card || !inIdentity(card, ctx.colorIdentity)) continue;
      candidates.push({
        name: c.name,
        role,
        inclusion: c.inclusion,
        synergy: c.synergy ?? 0,
        theme: !!c.isThemeSynergyCard,
        isNew: !!c.isNewCard,
        primaryType: c.primary_type,
        typeLine: card.type_line ?? '',
      });
    }
    const pass: PickTracePass = {
      type,
      target,
      roleCountsBefore: { ...ctx.currentRoleCounts },
      roleTargets: ctx.roleTargets ? { ...ctx.roleTargets } : null,
      candidates,
      holders:
        holdersOf && ctx.roleTargets
          ? [...holdersOf(ctx, ctx.roleTargets, { type, pool, target })]
          : undefined,
      picked: [],
      pool: pool
        .filter((c) => !ctx.usedNames.has(c.name) && !ctx.bannedCards.has(c.name))
        .map((c) => [c.name, c.inclusion, c.synergy ?? 0, !!c.isThemeSynergyCard]),
      combo: {
        boosts: [...(ctx.getComboBoosts?.() ?? new Map<string, number>())].filter(([, v]) => v > 0),
        linePieces: [...(ctx.comboLinePieces ?? [])],
      },
      pkg: ctx.withPackageBoosts
        ? [...ctx.withPackageBoosts(new Map(), pool)].filter(([, v]) => v > 0)
        : undefined,
      curve:
        ctx.curveTargets && ctx.currentCurveCounts
          ? { targets: { ...ctx.curveTargets }, counts: { ...ctx.currentCurveCounts } }
          : undefined,
      budget: ctx.budgetTracker
        ? {
            cap: ctx.budgetTracker.getEffectiveCap(ctx.maxCardPrice ?? null),
            remaining: ctx.budgetTracker.remainingBudget,
            cardsRemaining: ctx.budgetTracker.cardsRemaining,
          }
        : undefined,
    };
    const out = fn(ctx, type, pool, target, message, pct);
    pass.picked = out.map((c) => ({ name: c.name, role: ctx.cardRoleMap.get(c.name) ?? null }));
    trace.push(pass);
    return out;
  };
}
