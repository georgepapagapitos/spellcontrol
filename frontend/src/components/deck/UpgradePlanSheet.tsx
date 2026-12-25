import './UpgradePlanSheet.css';
import type { EdhrecGap } from '@/deck-builder/services/edhrec/missing';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type JSX } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { Modal } from '@/components/overlays/Modal';
import { OverflowMenu } from '@/components/overlays/OverflowMenu';
import { Button, IconButton } from '../shared/Button';
import { Chip } from '../shared/Chip';
import { MeterBar } from '../shared/MeterBar';
import { EmptyState } from '../shared/EmptyState';
import { CopyButton } from '../shared/CopyButton';
import { copyToClipboard } from '@/lib/util/clipboard';
import { ChoiceList, Disclosure, Field, SegmentedControl, SwitchRow } from '../shared/form';
import { DeckCardRow } from './DeckCardRow';
import { DeckAnalysisSkeleton } from './DeckAnalysisSkeleton';
import { DeckHoverPeek } from './DeckHoverPeek';
import { useDeckHoverPeek } from './use-deck-hover-peek';
import { useCardCarousel, type CarouselEntry } from './useCardCarousel';
import { useCardPriceLookup } from './use-missing-prices';
import { LeftOutItem } from './UpgradePlanLeftOutItem';
import {
  GROUP_ORDER,
  groupOf,
  MAX_PRICED,
  nameList,
  picksKey,
  PLAN_WAIT_MS,
  PRESETS,
  PRICE_WAIT_MS,
  readSaved,
  ROLE_GROUPS,
  type BudgetChoice,
  type PlanInputs,
  type Saved,
} from './upgrade-plan-sheet-data';
import { useBoundedWait } from '@/lib/coach/use-bounded-wait';
import { LoadError } from '@/components/shared/LoadError';
import { useTouchPeek } from '@/lib/overlays/use-touch-peek';
import { useOwnedCardThumb } from '@/lib/cards/owned-printing';
import { useMediaQuery } from '@/lib/util/use-media-query';
import { useCurrency, currencySymbol } from '@/lib/collection/currency';
import { formatMoney } from '@/lib/collection/format-money';
import { formatBracketLabel } from '@/lib/deck-analysis/format-bracket-label';
import { KeepTogether, SeparatedList } from '@/components/shared/SeparatedList';
import { toSwapAgainst, type Change } from '@/lib/coach/deck-change';
import {
  planUpgrades,
  type LandChange,
  type LeftOut,
  type PlannedMove,
  type UpgradeGoal,
} from '@/lib/coach/upgrade-plan';
import type { UpgradePlanTools } from '@/lib/coach/upgrade-plan-tools';
import type { PlanJudge } from '@/lib/coach/plan-move-judge';
import type { PlanStep } from '@/lib/coach/apply-upgrade-plan';
import { useToastsStore } from '@/store/toasts';
import { logger } from '@/lib/util/logger';

export interface UpgradePlanSheetProps {
  /** Keys the settings this device remembers for the deck. */
  deckId: string;
  /** Add and swap candidates in Coach rank order. */
  moves: Change[];
  /** The Coach tier of a move (1 structural … 3 polish). */
  tierOf?: (c: Change) => 1 | 2 | 3;
  /** Cut candidates, weakest first. */
  cuts: Change[];
  roleCounts: Record<string, number>;
  roleTargets: Record<string, number>;
  openSlots: number;
  tools: UpgradePlanTools;
  /** The deck's cards, as one string: an edit replaces the plan on screen. */
  deckKey?: string;
  /** The whole-deck objective's judge; absent when the deck cannot be scored (E540 S9). */
  judge?: PlanJudge;
  commanderName?: string;
  analysisState?: 'pending' | 'ready' | 'error';
  edhrecMissing?: EdhrecGap | null;
  /** A partner pair: the no-page note says "these commanders". */
  edhrecPair?: boolean;
  onRetry?: () => void;
  /** `signal` aborts when the sheet closes before the apply finishes: the
   *  caller must then change nothing and say nothing. */
  onApply: (steps: PlanStep[], toCopy: boolean, signal: AbortSignal) => Promise<void>;
  onClose: () => void;
}

/**
 * The upgrade plan workbench (E458, v2 E467): a budget and a goal in, the
 * best swaps that fit out. A bottom sheet below 1024px, two panes above, the
 * same shell as Add cards. Every control re-plans at once; nothing here calls
 * the network except the one price lookup.
 */
export function UpgradePlanSheet({
  deckId,
  moves: liveMoves,
  tierOf: liveTierOf,
  cuts: liveCutList,
  roleCounts: liveRoleCounts,
  roleTargets: liveRoleTargets,
  openSlots: liveOpenSlots,
  tools: liveTools,
  deckKey = '',
  judge: liveJudge,
  commanderName,
  analysisState,
  edhrecMissing,
  edhrecPair,
  onRetry,
  onApply,
  onClose,
}: UpgradePlanSheetProps): JSX.Element {
  const titleId = useId();
  const amountId = useId();
  const wide = useMediaQuery('(min-width: 1024px)');
  const currency = useCurrency();
  const symbol = currencySymbol(currency);
  const pushToast = useToastsStore((s) => s.push);
  const carousel = useCardCarousel('Upgrade plan');
  const hoverPeek = useDeckHoverPeek();
  const peekUrl = useOwnedCardThumb(hoverPeek.peek?.name, 'normal');
  const touchPeek = useTouchPeek();
  const touchPeekUrl = useOwnedCardThumb(touchPeek.peek?.name, 'normal');

  // Once Apply is on, the plan reads the inputs it was built from: a late
  // answer (the land search, the ban list, a re-analysis) never changes the
  // list the person is reading (E1230). Refresh takes the new ones.
  const [frozen, setFrozen] = useState<PlanInputs | null>(null);
  const held = frozen && frozen.deckKey === deckKey ? frozen : null;
  const tools = held?.tools ?? liveTools;

  const canMoveUp = tools.current <= 3;
  const upTarget = tools.current + 1;
  const storeKey = `sc-upgrade-plan:${deckId}`;
  const [saved] = useState(() => readSaved(storeKey));
  const [budgetChoice, setBudgetChoice] = useState<BudgetChoice>(saved.budgetChoice ?? 50);
  const [customAmount, setCustomAmount] = useState(saved.customAmount ?? '40');
  const [goal, setGoal] = useState<UpgradeGoal>(
    saved.goal === 'up' && !canMoveUp ? 'hold' : (saved.goal ?? 'hold')
  );
  const [ownedFree, setOwnedFree] = useState(saved.ownedFree ?? true);
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [kept, setKept] = useState<Set<string>>(new Set());
  const [applying, setApplying] = useState(false);
  // The apply in flight. Closing the sheet abandons it: its only wait is the
  // card lookup, and nothing lands until that answers (E1122).
  const applyRef = useRef<AbortController | null>(null);
  useEffect(() => () => applyRef.current?.abort(), []);
  // The last untick or keep, with the plan just before it, so the note can
  // name what took its place.
  const [lastEvent, setLastEvent] = useState<
    | { kind: 'drop'; name: string; before: Set<string> }
    | { kind: 'keep'; name: string; freed: string | null }
    | null
  >(null);

  useEffect(() => {
    try {
      localStorage.setItem(
        storeKey,
        JSON.stringify({ budgetChoice, customAmount, goal, ownedFree } satisfies Saved)
      );
    } catch {
      /* private mode or storage full: the settings just don't persist */
    }
  }, [storeKey, budgetChoice, customAmount, goal, ownedFree]);

  const budget =
    budgetChoice === 'custom' ? Math.max(0, Number.parseFloat(customAmount) || 0) : budgetChoice;

  // Owned moves too: the lookup also fills the card cache `protects` reads.
  const priceNames = useMemo(
    () =>
      liveMoves.flatMap((c: LandChange) => [c.name, ...(c.landOptions ?? []).map((o) => o.name)]),
    [liveMoves]
  );
  const {
    prices,
    loaded: pricesLoaded,
    incomplete: pricesIncomplete,
    retry: retryPrices,
  } = useCardPriceLookup(priceNames, MAX_PRICED, PRICE_WAIT_MS);

  // The feed's own cuts first, then the deck's weakest cards by play-rate.
  const liveCuts = useMemo(() => {
    const seen = new Set(liveCutList.map((c) => c.name));
    return [...liveCutList, ...liveTools.weakestCuts.filter((c) => !seen.has(c.name))];
  }, [liveCutList, liveTools]);
  // One object until something in it really changes: what a held plan is
  // compared with.
  const live = useMemo<PlanInputs>(
    () => ({
      moves: liveMoves,
      cuts: liveCuts,
      tools: liveTools,
      judge: liveJudge,
      tierOf: liveTierOf,
      roleCounts: liveRoleCounts,
      roleTargets: liveRoleTargets,
      openSlots: liveOpenSlots,
      prices,
      unpriced: pricesIncomplete,
      deckKey,
    }),
    [
      liveMoves,
      liveCuts,
      liveTools,
      liveJudge,
      liveTierOf,
      liveRoleCounts,
      liveRoleTargets,
      liveOpenSlots,
      prices,
      pricesIncomplete,
      deckKey,
    ]
  );
  const inputs = held ?? live;
  const { moves, roleCounts } = inputs;
  const ceiling = goal === 'up' ? upTarget : tools.current;

  const run = useCallback(
    (i: PlanInputs) =>
      planUpgrades(
        {
          moves: i.moves,
          cuts: i.cuts,
          protects: i.tools.protects,
          roleCounts: i.roleCounts,
          roleTargets: i.roleTargets,
          openSlots: i.openSlots,
          currency,
          priceOf: (n) => i.prices.get(n.toLowerCase()) ?? null,
          // From Bracket 4 up, Game Changers and tutors are allowed, so holding
          // needs no pre-filter: the re-estimate still stops a move to 5.
          raisesBracket:
            goal === 'hold' && i.tools.current >= 4 ? () => false : i.tools.raisesBracket,
          isGameChanger: (c) => c.isGameChanger === true || i.tools.isGameChanger(c.name),
          gameChangerRoom: upTarget >= 4 ? Infinity : Math.max(0, 3 - i.tools.gameChangersInDeck),
          ceiling,
          estimate: i.tools.estimateAfter,
          tierOf: i.tierOf,
          basics: i.tools.basics,
          fetchers: i.tools.fetchers,
          judge: i.judge,
          landWorth: i.tools.landWorth,
        },
        { budget, goal, ownedFree, excluded, kept }
      ),
    [currency, upTarget, ceiling, budget, goal, ownedFree, excluded, kept]
  );
  const plan = useMemo(() => run(inputs), [run, inputs]);

  // Finisher and survival protections read the card facts: no plan, and no
  // Apply, until they are in.
  const facts = liveTools.cardFacts;
  const waiting =
    analysisState === 'pending' ||
    (analysisState !== 'error' && !pricesLoaded) ||
    (!!facts && !facts.ready && !facts.failed);
  const [attempt, setAttempt] = useState(0);
  const inTime = useBoundedWait(waiting && !held, PLAN_WAIT_MS, attempt);
  const overdue = waiting && !held && !inTime;
  const loading = waiting && !held && !overdue;

  // Nothing to stand behind: the body says why, and no figures or Apply go with it.
  const noAnalysis = analysisState === 'error' || (!!edhrecMissing && moves.length === 0);
  const failed = !held && (!!facts?.failed || noAnalysis || overdue);

  if (!held && !loading && !failed && plan.picks.length > 0) setFrozen(live);

  // What a refresh would show, once everything new has answered. A plan costs
  // bracket estimates, so this runs only when an input differs from the held one.
  const answered =
    !waiting &&
    !facts?.failed &&
    analysisState !== 'error' &&
    (!pricesIncomplete || !!held?.unpriced);
  const fresh = useMemo(
    () => (held && live !== held && answered ? run(live) : null),
    [held, live, answered, run]
  );
  const newer = !!fresh && picksKey(fresh.picks) !== picksKey(plan.picks);
  const refresh = () => {
    setFrozen(null);
    setLastEvent(null);
  };

  const estimateAfter = useMemo(
    () =>
      plan.estimateAfter ??
      tools.estimateAfter(
        plan.picks.map((p) => p.change.name),
        plan.picks.flatMap((p) => (p.cutName ? [p.cutName] : []))
      ),
    [plan, tools]
  );
  const toBuy = plan.picks.filter((p) => p.cost > 0);
  const left = budget - plan.spent;
  const swapIn =
    lastEvent?.kind === 'drop'
      ? plan.picks.filter((p) => !lastEvent.before.has(p.change.name))
      : [];

  const toggle = (name: string) => {
    const dropping = !excluded.has(name);
    setLastEvent(
      dropping
        ? { kind: 'drop', name, before: new Set(plan.picks.map((p) => p.change.name)) }
        : null
    );
    setExcluded((prev) => {
      const next = new Set(prev);
      if (dropping) next.add(name);
      else next.delete(name);
      return next;
    });
  };
  const keep = (cutName: string) => {
    const freed = plan.picks.find((p) => p.cutName === cutName)?.change.name ?? null;
    setLastEvent({ kind: 'keep', name: cutName, freed });
    setKept((prev) => new Set(prev).add(cutName));
  };
  const unkeep = (cutName: string) => {
    setLastEvent(null);
    setKept((prev) => {
      const next = new Set(prev);
      next.delete(cutName);
      return next;
    });
  };

  const groups = useMemo(() => {
    const byGroup = new Map<string, PlannedMove[]>();
    for (const p of plan.picks) {
      const g = groupOf(p, tools);
      byGroup.set(g, [...(byGroup.get(g) ?? []), p]);
    }
    return GROUP_ORDER.filter((g) => byGroup.has(g)).map((g) => [g, byGroup.get(g)!] as const);
  }, [plan, tools]);
  // A cheaper land the plan offered can be unticked too, so it must be found here.
  const droppedMoves = [...excluded].flatMap((name) => {
    const found = moves
      .flatMap((c: LandChange) => [c, ...(c.landOptions ?? [])])
      .find((c) => c.name === name);
    return found ? [found] : [];
  });

  // One carousel over everything on screen: each pick, then the card it cuts.
  const previewEntries = useMemo<CarouselEntry[]>(
    () => [
      ...plan.picks.flatMap((p) => [
        {
          name: p.change.name,
          label: p.cost > 0 ? formatMoney(p.cost) : 'From your collection',
        },
        ...(p.cutName ? [{ name: p.cutName, label: `Cut for ${p.change.name}` }] : []),
      ]),
      ...plan.leftOut.map((l) => ({ name: l.change.name, label: 'Left out' })),
      ...(plan.nextOverBudget ? [{ name: plan.nextOverBudget.change.name, label: 'Next' }] : []),
    ],
    [plan]
  );
  const preview = useCallback(
    (name: string) => {
      const known = previewEntries.some((e) => e.name === name);
      carousel.open(known ? previewEntries : [{ name, label: '' }], name);
    },
    [carousel, previewEntries]
  );

  const roleChanges = ROLE_GROUPS.filter(
    ([role]) => (plan.rolesAfter[role] ?? 0) !== (roleCounts[role] ?? 0)
  ).map(([role, label]) => `${label} ${roleCounts[role] ?? 0} → ${plan.rolesAfter[role] ?? 0}`);

  const apply = async (toCopy: boolean) => {
    const controller = new AbortController();
    applyRef.current = controller;
    setApplying(true);
    try {
      await onApply(
        plan.picks.map((p) => ({ addName: p.change.name, cutName: p.cutName })),
        toCopy,
        controller.signal
      );
    } finally {
      if (applyRef.current === controller) applyRef.current = null;
      setApplying(false);
    }
  };
  const leave = () => {
    applyRef.current?.abort();
    onClose();
  };

  const buildShoppingListText = () => toBuy.map((p) => `1 ${p.change.name}`).join('\n');

  // Only the narrow (OverflowMenu) rendering of "Copy shopping list" uses
  // this — its trigger disappears into the closed menu, so it confirms with
  // a toast. The wide rendering is a persistent Button and confirms in place
  // via CopyButton instead (STYLE_GUIDE § Verbs — Copy).
  const copyListFromMenu = async () => {
    const ok = await copyToClipboard(buildShoppingListText());
    if (ok) {
      pushToast({
        message: `Copied ${toBuy.length} ${toBuy.length === 1 ? 'card' : 'cards'}`,
        tone: 'success',
      });
    } else {
      logger.warn('[UpgradePlan] clipboard write failed');
      pushToast({ message: "Couldn't copy the list.", tone: 'error' });
    }
  };

  const goalLabel =
    goal === 'hold'
      ? `Stay at Bracket ${tools.current}`
      : goal === 'up'
        ? `Move up to Bracket ${upTarget}`
        : 'Any bracket';
  const budgetLabel = formatMoney(budget, { wholeDollars: Number.isInteger(budget) });

  const controls = (
    <div className="upgrade-plan-controls">
      <Field label="Budget">
        <SegmentedControl<BudgetChoice>
          ariaLabel="Budget"
          fill
          value={budgetChoice}
          onChange={setBudgetChoice}
          options={[
            ...PRESETS.map((b) => ({
              value: b as BudgetChoice,
              label: (
                <span className="upgrade-plan-preset-amount">
                  {symbol}
                  {b}
                </span>
              ),
              ariaLabel: `${symbol}${b}`,
            })),
            { value: 'custom' as BudgetChoice, label: 'Custom', ariaLabel: 'Custom amount' },
          ]}
        />
      </Field>
      {budgetChoice === 'custom' && (
        <Field label="Amount" htmlFor={amountId}>
          <span className="upgrade-plan-amount">
            <span aria-hidden="true">{symbol}</span>
            <input
              id={amountId}
              className="upgrade-plan-amount-input"
              type="number"
              inputMode="decimal"
              min={0}
              step={1}
              value={customAmount}
              onChange={(e) => setCustomAmount(e.target.value)}
            />
          </span>
        </Field>
      )}
      <Field label="Goal">
        <ChoiceList<UpgradeGoal>
          ariaLabel="Goal"
          value={goal}
          onChange={setGoal}
          options={[
            {
              value: 'hold',
              label: `Stay at Bracket ${tools.current}`,
              hint: 'Leaves out anything that moves the bracket.',
            },
            {
              value: 'up',
              label: canMoveUp ? `Move up to Bracket ${upTarget}` : 'Move up a bracket',
              hint: canMoveUp
                ? 'Game Changers go in first, then the rest.'
                : 'Bracket 4 is the highest a plan builds to.',
              disabled: !canMoveUp,
            },
            { value: 'any', label: 'Any bracket', hint: 'The strongest cards the money buys.' },
          ]}
        />
      </Field>
      <SwitchRow
        label="Use cards I own"
        hint="Free copies you own don't use the budget."
        checked={ownedFree}
        onChange={setOwnedFree}
      />
    </div>
  );

  const leftOutWhy = (l: LeftOut): string => {
    switch (l.reason) {
      case 'bracket':
        return `${tools.bracketReason(l.change)}. Moves the deck past Bracket ${ceiling}.`;
      case 'game-changer-limit':
        return `Game Changer. Bracket ${upTarget} allows three.`;
      case 'power':
        return `Pushes the deck's power past Bracket ${ceiling}.`;
      case 'land': {
        const { name, cost } = l.against ?? {};
        const price = cost == null ? '' : `, ${formatMoney(cost)}`;
        return `${l.better ? 'Little better' : 'No better'} here than ${name}${price}.`;
      }
      case 'no-price':
        return inputs.unpriced ? "Couldn't get its price." : 'No price today.';
    }
  };
  // Bracket reasons first, then the next pick, then cards with no price.
  const leftOutItems = [
    ...plan.leftOut
      .filter((l) => l.reason !== 'no-price')
      .map((l) => ({ name: l.change.name, price: l.cost, why: leftOutWhy(l) })),
    ...(plan.nextOverBudget
      ? [
          {
            name: plan.nextOverBudget.change.name,
            price: plan.nextOverBudget.cost,
            why: `Next best pick. ${formatMoney(plan.nextOverBudget.cost - left)} over what's left.`,
          },
        ]
      : []),
    ...plan.leftOut
      .filter((l) => l.reason === 'no-price')
      .map((l) => ({ name: l.change.name, price: null, why: leftOutWhy(l) })),
  ];
  const bracketLeftOut = plan.leftOut.some(
    (l) => l.reason === 'bracket' || l.reason === 'game-changer-limit'
  );
  const noPriceCount = plan.leftOut.filter((l) => l.reason === 'no-price').length;
  const noPriceLeftOut = noPriceCount > 0;
  const askPricesAgain = () => {
    refresh();
    retryPrices();
  };
  // Why the money is unspent. The budget is only to blame when a card was
  // actually over it; otherwise the goal or a missing price left everything out.
  const unspentCause: 'budget' | 'bracket' | 'no-price' = plan.nextOverBudget
    ? 'budget'
    : bracketLeftOut
      ? 'bracket'
      : plan.picks.length === 0 && noPriceLeftOut
        ? 'no-price'
        : 'budget';
  // Empty because no swap is a clear upgrade, not because the budget is short.
  const noUpgrades = plan.notUpgrades > 0 && !plan.nextOverBudget;
  const emptyPlan = plan.picks.length === 0 && kept.size === 0 && excluded.size === 0;
  const bracketGoalPhrase =
    goal === 'hold' ? `Bracket ${tools.current}` : `the Game Changer limit for Bracket ${upTarget}`;

  const summary = (
    <div className="upgrade-plan-summary" aria-live="polite">
      <div className="upgrade-plan-block">
        <p className="upgrade-plan-block-label">To buy</p>
        <p className="upgrade-plan-spend">
          <span className="upgrade-plan-spend-amount">{formatMoney(plan.spent)}</span>
          <span className="upgrade-plan-spend-of">
            of {budgetLabel} · {toBuy.length} {toBuy.length === 1 ? 'card' : 'cards'}
          </span>
        </p>
        <MeterBar value={plan.spent} max={Math.max(budget, plan.spent, 1)} size="md" />
      </div>
      {ownedFree && plan.fromCollection > 0 && (
        <div className="upgrade-plan-block is-owned">
          <p className="upgrade-plan-block-label">From your collection</p>
          <p className="upgrade-plan-spend">
            <span className="upgrade-plan-spend-count">
              {plan.fromCollection} {plan.fromCollection === 1 ? 'card' : 'cards'}
            </span>
            <span className="upgrade-plan-spend-of">free, no budget used</span>
          </p>
        </div>
      )}
      {newer && (
        <p className="upgrade-plan-note">
          There are newer suggestions. This list stays as it is until you refresh.{' '}
          <Button variant="link" onClick={refresh}>
            Refresh
          </Button>
        </p>
      )}
      {inputs.unpriced && noPriceLeftOut && !emptyPlan && (
        <LoadError
          tone="partial"
          message={`Couldn't get prices for ${noPriceCount} ${
            noPriceCount === 1 ? 'card, so it is' : 'cards, so they are'
          } left out.`}
          onRetry={askPricesAgain}
        />
      )}
      {/* The empty state below says why; the money line would contradict it. */}
      {left >= 1 && !(emptyPlan && noUpgrades) && (
        <p className="upgrade-plan-note">
          {unspentCause === 'bracket'
            ? `Nothing else fits ${bracketGoalPhrase}.`
            : unspentCause === 'no-price'
              ? 'Nothing left out has a price today.'
              : plan.spent === 0
                ? `Nothing worth buying fits ${budgetLabel}.`
                : `Nothing else worth buying fits the ${formatMoney(left)} left.`}
          {plan.nextOverBudget &&
            ` Next: ${plan.nextOverBudget.change.name}, ${formatMoney(plan.nextOverBudget.cost)}.`}
        </p>
      )}
      <p className="upgrade-plan-line">
        <span className="upgrade-plan-line-key">Estimate</span>
        <span>
          {estimateAfter === tools.estimate ? (
            <>
              Stays <KeepTogether>{formatBracketLabel(tools.estimate)}</KeepTogether>
            </>
          ) : (
            <>
              <KeepTogether>{formatBracketLabel(tools.estimate)}</KeepTogether> →{' '}
              <KeepTogether>{formatBracketLabel(estimateAfter)}</KeepTogether>
            </>
          )}
        </span>
      </p>
      {roleChanges.length > 0 && (
        <p className="upgrade-plan-line">
          <span className="upgrade-plan-line-key">Roles</span>
          <SeparatedList>{roleChanges}</SeparatedList>
        </p>
      )}
      {goal === 'up' && estimateAfter < upTarget && (
        <div className="upgrade-plan-note is-warn">
          <p>
            Still <KeepTogether>{formatBracketLabel(estimateAfter)}</KeepTogether>. Bracket
            {'\u00A0'}
            {upTarget} needs a Game Changer or a combo this budget doesn't reach.
          </p>
        </div>
      )}
      {leftOutItems.length > 0 && (
        <details className="upgrade-plan-leftout">
          <summary>
            Left out <span className="upgrade-plan-group-count">{leftOutItems.length}</span>
          </summary>
          <ul className="upgrade-plan-leftout-list">
            {leftOutItems.map((item) => (
              <LeftOutItem
                key={item.name}
                name={item.name}
                price={item.price}
                why={item.why}
                onPreview={() => preview(item.name)}
              />
            ))}
          </ul>
          {goal === 'hold' && bracketLeftOut && canMoveUp && (
            <Button variant="link" onClick={() => setGoal('up')}>
              Plan for Bracket {upTarget}
            </Button>
          )}
        </details>
      )}
    </div>
  );

  const rowFor = (p: PlannedMove, isNew: boolean) => {
    // A pre-paired swap the plan moved onto another cut (its own was kept)
    // gets rebuilt against the new one: its art and its engine reason both
    // described the card it no longer replaces.
    const reslotted = p.change.type === 'swap' && p.cutName !== p.change.inName;
    const base =
      p.cutName && (p.change.type !== 'swap' || reslotted)
        ? { ...toSwapAgainst(p.change, p.cutName), reason: reslotted ? undefined : p.change.reason }
        : p.change;
    const display: Change = {
      ...base,
      // A land upgrade's own reason already names the land it replaces.
      reason:
        p.cutName && !base.reason?.includes(p.cutName)
          ? `Replaces ${p.cutName}${base.reason ? `: ${base.reason}` : ''}`
          : (base.reason ?? 'Fills an empty slot'),
      isGameChanger: base.isGameChanger || tools.isGameChanger(base.name) || undefined,
      deltaPrice: p.cost > 0 ? p.cost : undefined,
      priceCurrency: currency,
    };
    return (
      <li key={p.change.name} className={`upgrade-plan-row${isNew ? ' is-new' : ''}`}>
        <input
          type="checkbox"
          className="upgrade-plan-check"
          checked
          onChange={() => toggle(p.change.name)}
          aria-label={`Include ${p.change.name}`}
        />
        <div className="upgrade-plan-row-main">
          <DeckCardRow
            as="div"
            change={display}
            commanderName={commanderName}
            peekName={p.change.name}
            onPreview={() => preview(p.change.name)}
            onPreviewOut={p.cutName ? () => preview(p.cutName!) : undefined}
          />
          {isNew && (
            <Chip tone="accent" className="upgrade-plan-new">
              New
            </Chip>
          )}
          {p.cutName && (
            <Button variant="link" className="upgrade-plan-keep" onClick={() => keep(p.cutName!)}>
              Keep {p.cutName}
            </Button>
          )}
        </div>
      </li>
    );
  };

  const keptNote =
    lastEvent?.kind === 'keep'
      ? (() => {
          const moved = lastEvent.freed
            ? plan.picks.find((p) => p.change.name === lastEvent.freed)
            : undefined;
          return moved?.cutName
            ? `Kept ${lastEvent.name}. ${moved.change.name} replaces ${moved.cutName} instead.`
            : lastEvent.freed
              ? `Kept ${lastEvent.name}. ${lastEvent.freed} has no other slot.`
              : `Kept ${lastEvent.name}.`;
        })()
      : null;

  // Every source that can be asked again is, and the sheet's clock restarts.
  const retryAll = () => {
    setAttempt((n) => n + 1);
    onRetry?.();
    facts?.retry();
    retryPrices();
  };
  let body: JSX.Element;
  if (!held && facts?.failed) {
    body = <DeckAnalysisSkeleton status="error" onRetry={facts.retry} />;
  } else if (overdue) {
    body = <DeckAnalysisSkeleton status="error" onRetry={retryAll} />;
  } else if (!held && noAnalysis) {
    body = (
      <DeckAnalysisSkeleton
        status={analysisState === 'error' ? 'error' : (edhrecMissing ?? 'error')}
        onRetry={onRetry}
        pair={edhrecPair}
      />
    );
  } else if (loading) {
    body = <DeckAnalysisSkeleton status="pending" />;
  } else if (emptyPlan && inputs.unpriced && noPriceLeftOut) {
    body = <LoadError message="Couldn't get card prices." onRetry={askPricesAgain} />;
  } else if (emptyPlan) {
    body = (
      <EmptyState
        className="upgrade-plan-empty"
        tagline={
          noUpgrades
            ? 'No clear upgrade to plan.'
            : unspentCause === 'bracket'
              ? `Everything left out goes past ${bracketGoalPhrase}.`
              : unspentCause === 'no-price'
                ? 'Nothing here has a price today.'
                : `Nothing fits ${budgetLabel}.`
        }
        hint={
          noUpgrades
            ? "Each swap here isn't clearly better, or gives up a card the deck relies on. Single swaps are still in Coach."
            : unspentCause === 'bracket'
              ? canMoveUp
                ? `Plan for Bracket ${upTarget} or any bracket to see them.`
                : 'Pick any bracket to see them.'
              : unspentCause === 'no-price'
                ? 'A card with no price is left out, never counted as free.'
                : ownedFree
                  ? 'Raise the budget to see swaps.'
                  : 'Raise the budget or use cards you own.'
        }
        actions={
          !noUpgrades && unspentCause === 'bracket' ? (
            <Button variant="secondary" onClick={() => setGoal(canMoveUp ? 'up' : 'any')}>
              {canMoveUp ? `Plan for Bracket ${upTarget}` : 'Any bracket'}
            </Button>
          ) : (
            !ownedFree && (
              <Button variant="secondary" onClick={() => setOwnedFree(true)}>
                Use cards I own
              </Button>
            )
          )
        }
      />
    );
  } else {
    const newNames = new Set(swapIn.map((p) => p.change.name));
    if (lastEvent?.kind === 'keep' && lastEvent.freed) newNames.add(lastEvent.freed);
    body = (
      <>
        {lastEvent?.kind === 'drop' && (
          <p className="upgrade-plan-note upgrade-plan-change" role="status">
            Left out {lastEvent.name}.
            {swapIn.length > 0 &&
              ` ${nameList(swapIn.map((p) => p.change.name))} ${swapIn.length === 1 ? 'takes' : 'take'} its place.`}
          </p>
        )}
        {keptNote && (
          <p className="upgrade-plan-note upgrade-plan-change" role="status">
            {keptNote}
          </p>
        )}
        {groups.map(([group, picks]) => (
          <section key={group} className="upgrade-plan-group" aria-label={group}>
            <h3 className="upgrade-plan-group-title">
              {group} <span className="upgrade-plan-group-count">{picks.length}</span>
            </h3>
            <ul className="upgrade-plan-list">
              {picks.map((p) => rowFor(p, newNames.has(p.change.name)))}
            </ul>
          </section>
        ))}
        {kept.size > 0 && (
          <section className="upgrade-plan-group" aria-label="Kept in the deck">
            <h3 className="upgrade-plan-group-title">
              Kept in the deck <span className="upgrade-plan-group-count">{kept.size}</span>
            </h3>
            <ul className="upgrade-plan-list">
              {[...kept].map((name) => (
                <li key={name} className="upgrade-plan-row is-kept">
                  <div className="upgrade-plan-row-main">
                    <DeckCardRow
                      as="div"
                      change={{ id: `kept:${name}`, type: 'cut', lane: 'upgrade', name }}
                      commanderName={commanderName}
                      peekName={name}
                      onPreview={() => preview(name)}
                    />
                    <Button
                      variant="link"
                      className="upgrade-plan-keep"
                      onClick={() => unkeep(name)}
                    >
                      Let the plan cut it
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}
        {droppedMoves.length > 0 && (
          <section className="upgrade-plan-group" aria-label="Left out by you">
            <h3 className="upgrade-plan-group-title">
              Left out by you{' '}
              <span className="upgrade-plan-group-count">{droppedMoves.length}</span>
            </h3>
            <ul className="upgrade-plan-list">
              {droppedMoves.map((c) => (
                <li key={c.name} className="upgrade-plan-row is-dropped">
                  <input
                    type="checkbox"
                    className="upgrade-plan-check"
                    checked={false}
                    onChange={() => toggle(c.name)}
                    aria-label={`Include ${c.name}`}
                  />
                  <div className="upgrade-plan-row-main">
                    <DeckCardRow
                      as="div"
                      change={c}
                      commanderName={commanderName}
                      peekName={c.name}
                      onPreview={() => preview(c.name)}
                    />
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}
      </>
    );
  }

  const count = plan.picks.length;
  const ready = !loading && !failed && count > 0;
  const applyLabel = `Apply ${count} ${count === 1 ? 'swap' : 'swaps'}`;

  return (
    <Modal
      onClose={onClose}
      onCloseStart={() => applyRef.current?.abort()}
      className="modal upgrade-plan-modal"
      backdropClassName="upgrade-plan-backdrop"
      labelledBy={titleId}
    >
      <div className="modal-header upgrade-plan-header">
        <div>
          {commanderName && <p className="upgrade-plan-eyebrow">{commanderName}</p>}
          <h2 id={titleId}>Upgrade plan</h2>
        </div>
        <IconButton
          variant="quiet"
          label="Close"
          icon={<X width={20} height={20} strokeWidth={1.8} />}
          onClick={leave}
        />
      </div>
      <div className="upgrade-plan-panes" {...hoverPeek.listHandlers} {...touchPeek.listHandlers}>
        <div className="upgrade-plan-side">
          {wide ? (
            controls
          ) : (
            <Disclosure
              title="Settings"
              summary={[budgetLabel, goalLabel, ownedFree ? 'Cards I own' : 'Buy everything']}
            >
              {controls}
            </Disclosure>
          )}
          {!loading && !failed && summary}
        </div>
        <div className="upgrade-plan-main">{body}</div>
      </div>
      <div className="modal-footer upgrade-plan-footer">
        <p className="upgrade-plan-answer">
          {ready ? (
            <>
              <SeparatedList>
                <strong>
                  {count} {count === 1 ? 'swap' : 'swaps'}
                </strong>
                {`${formatMoney(plan.spent)} to buy`}
              </SeparatedList>
            </>
          ) : null}
        </p>
        {wide ? (
          <>
            <CopyButton
              value={buildShoppingListText}
              what="the list"
              label="Copy shopping list"
              variant="secondary"
              disabled={!ready || toBuy.length === 0}
            />
            <Button variant="secondary" disabled={!ready || applying} onClick={() => apply(true)}>
              Apply to a copy
            </Button>
          </>
        ) : (
          <OverflowMenu
            ariaLabel="More plan actions"
            items={[
              {
                label: 'Copy shopping list',
                onClick: () => void copyListFromMenu(),
                disabled: !ready || toBuy.length === 0,
              },
              {
                label: 'Apply to a copy',
                onClick: () => void apply(true),
                disabled: !ready || applying,
              },
            ]}
          />
        )}
        <Button variant="primary" disabled={!ready || applying} onClick={() => apply(false)}>
          {applyLabel}
        </Button>
      </div>
      {/* The peeks sit above the sheet: DeckHoverPeek's own layer is
          --z-panel, which a modal covers. */}
      {hoverPeek.peek &&
        peekUrl &&
        createPortal(
          <div className="upgrade-plan-peek-layer">
            <DeckHoverPeek
              imageUrl={peekUrl}
              left={hoverPeek.peek.left}
              top={hoverPeek.peek.top}
              width={hoverPeek.peek.width}
            />
          </div>,
          document.body
        )}
      {touchPeek.peek &&
        createPortal(
          <div className="upgrade-plan-peek-layer">
            <DeckHoverPeek
              variant="touch"
              imageUrl={touchPeekUrl}
              left={touchPeek.peek.left}
              top={touchPeek.peek.top}
              width={touchPeek.peek.width}
            />
          </div>,
          document.body
        )}
      {carousel.preview}
    </Modal>
  );
}
