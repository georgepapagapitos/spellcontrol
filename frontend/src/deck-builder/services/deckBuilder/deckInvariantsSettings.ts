// The deck invariants the generation stress matrix added (board T-stress,
// slice 1), split from deckInvariants.ts for the file-size ratchet. They run
// inside checkDeckInvariants, so the mocked CI matrices, the live harness and
// the app's late target-miss pass all see them. Every id below maps to no user
// target in targetMisses.ts, so none of them changes what a build report shows.
//
//   budget: any overage, HARD unless the generator's over-budget note owns up
//     to it. budget-note: the note's own arithmetic.
//   locked / build-around-seeds: a lock or a build-around card is a
//     must-include the generator seats from customization.lockedCards and
//     customization.buildAroundCards, which the must-include check never read.
//   land-range: the land count stays inside the format's range, or the deck
//     planned an in-range count and says why it delivered another.
//   bracket-signals / bracket-estimate: the target bracket's ceilings and the
//     estimate of the finished list.
//   color-sources: every color the spells need has a source.
//   report-consistency: what the report names is in the deck.
import type { GeneratedDeck, ScryfallCard } from '@/deck-builder/types';
import type { InvariantCheck, InvariantContext, InvariantLevel } from './deckInvariants';
import { frontFaceName } from '@/lib/cards/card-text';
import { getDeckFormatConfig } from '@/deck-builder/lib/constants/archetypes';
import { hasTaggerData } from '@/deck-builder/services/tagger/client';
import { normalizeCardName } from './cardIdentity';
import { exceedsBudget, isOwnedBudgetExempt } from './deckFilters';
import { bracketCeilings } from './bracketGuard';
import {
  BASELINE_BRACKET,
  estimateBracket,
  isExtraTurnFloor,
  isMassLandDenialFloor,
  isPermanentFastManaGameChanger,
  isStaxPiece,
} from './bracketEstimator';
import { buildAroundNames } from './deckGeneration/buildAround';
import { deckColorSourceCounts, strictPipColors } from './manabaseMath';
import {
  frontIsLand,
  isBasic,
  isUserForced,
  landDeliveryDisclosed,
  noteNames,
  priceOf,
  skipNoteNames,
} from './deckInvariantHelpers';

type Add = (level: InvariantLevel, check: InvariantCheck, detail: string) => void;

const COLOR_NAMES: Record<string, string> = {
  W: 'white',
  U: 'blue',
  B: 'black',
  R: 'red',
  G: 'green',
};

/** The budget note's own total, as the generator words it (buildOverBudgetNote). */
const NOTE_TOTAL = /^(?:Deck totals|Cards you'd buy total) [$€](\d+(?:\.\d+)?)/;
/** The budget note owning up to an overage. */
const NOTE_OVER = /\bover your [$€][\d.]+ budget\b/;

function cardsOf(deck: GeneratedDeck): ScryfallCard[] {
  return Object.values(deck.categories).flat();
}

/** Full names and front faces, normalized, of the cards in the 99. */
function nameSet(cards: readonly ScryfallCard[]): Set<string> {
  const out = new Set<string>();
  for (const c of cards) {
    out.add(normalizeCardName(c.name));
    out.add(normalizeCardName(frontFaceName(c.name)));
  }
  return out;
}

function bannedNames(ctx: InvariantContext): Set<string> {
  const cz = ctx.customization;
  const out = new Set<string>();
  for (const n of [...(cz.bannedCards ?? []), ...(cz.tempBannedCards ?? [])]) {
    out.add(normalizeCardName(n));
  }
  for (const list of cz.banLists ?? []) {
    if (list.enabled) for (const n of list.cards) out.add(normalizeCardName(n));
  }
  return out;
}

/** `notes` is disclosureText(deck), which the checker has already built. */
export function checkSettingsInvariants(
  deck: GeneratedDeck,
  ctx: InvariantContext,
  add: Add,
  notes: string
): void {
  const cards = cardsOf(deck);
  checkBudget(deck, ctx, cards, add);
  checkForcedPicks(deck, ctx, cards, add);
  checkLandRange(deck, ctx, add);
  checkBracket(deck, ctx, cards, add);
  checkColorSources(ctx, deck, cards, add, notes);
  checkReportConsistency(deck, ctx, cards, add);
}

// ── Budget ──────────────────────────────────────────────────────────────────
// Any overage, by a cent or by half the budget, is a finding, and only the
// generator's own over-budget note discloses it (buildOverBudgetNote: "… over
// your $25 budget"). Another note that says "budget" (the land note's
// "Nonbasic land budget raised to N") owns up to nothing (E1142). A
// `deckBudget` of 0 is a $0 budget, as the app means it (the customizer's
// Custom field accepts 0, and the generator gates on `deckBudget !== null`).
// `budget-note` checks the note's own arithmetic.
function checkBudget(
  deck: GeneratedDeck,
  ctx: InvariantContext,
  cards: readonly ScryfallCard[],
  add: Add
): void {
  const cz = ctx.customization;
  const budget = cz.deckBudget;
  if (budget === null || budget === undefined) return;
  const currency = cz.currency ?? 'USD';
  const owned = ctx.collectionNames as Set<string> | undefined;
  const exempt = !!(cz.ignoreOwnedBudget && owned);
  let spend = 0;
  for (const card of cards) {
    if (isOwnedBudgetExempt(card.name, owned, exempt)) continue;
    spend += priceOf(card, currency) ?? 0;
  }
  const note = deck.budgetNote ?? '';
  const stated = NOTE_TOTAL.exec(note);
  if (stated && Math.abs(Number(stated[1]) - spend) > 0.01) {
    add(
      'HARD',
      'budget-note',
      `the budget note states ${stated[1]} ${currency}, the deck recounts to ${spend.toFixed(2)}`
    );
  }
  const ownedUp = NOTE_OVER.test(note);
  // In cents, as the generator reads money (exceedsBudget).
  const over = exceedsBudget(spend, budget);
  if (ownedUp && !over) {
    add('HARD', 'budget-note', `the budget note says over budget, spend ${spend.toFixed(2)}`);
  }
  if (!over) return;
  // usd: a developer report, not a price a person reads
  const overPct = budget > 0 ? `${(((spend - budget) / budget) * 100).toFixed(1)}%` : 'a $0 budget';
  add(
    ownedUp ? 'SOFT' : 'HARD',
    'budget',
    `spend ${spend.toFixed(2)} ${currency} > budget ${budget} (${overPct} over)` +
      (ownedUp ? ' (disclosed)' : ' (no over-budget note)')
  );
}

// ── Locks and build-around cards ───────────────────────────────────────────
// Both are seated as must-includes (locks as source 'deck', build-around
// cards prepended to mustIncludeCards by buildAround.asMustIncludes), but
// customization.mustIncludeCards, what the must-include check reads, holds
// neither. A ban wins over both, as it does over a typed must-include.
function checkForcedPicks(
  deck: GeneratedDeck,
  ctx: InvariantContext,
  cards: readonly ScryfallCard[],
  add: Add
): void {
  const cz = ctx.customization;
  const seated = nameSet(cards);
  const banned = bannedNames(ctx);
  const typed = new Set((cz.mustIncludeCards ?? []).map(normalizeCardName));
  const skipNote = deck.mustIncludeSkippedNote ?? '';
  const notSeated = new Set(
    (deck.buildAround ?? []).filter((r) => r.notSeated).map((r) => normalizeCardName(r.seed))
  );
  const lists: Array<[InvariantCheck, string[]]> = [
    ['locked', cz.lockedCards ?? []],
    ['build-around-seeds', buildAroundNames(cz.buildAroundCards)],
  ];
  for (const [check, names] of lists) {
    const seen = new Set<string>();
    for (const name of names) {
      const key = normalizeCardName(name);
      if (seen.has(key) || typed.has(key) || banned.has(key)) continue;
      seen.add(key);
      if (seated.has(key)) continue;
      const how = skipNoteNames(skipNote, name)
        ? 'named in the skip note'
        : check === 'build-around-seeds' && notSeated.has(key)
          ? 'its build report row marks it not seated'
          : null;
      add(how ? 'SOFT' : 'HARD', check, `${name} missing (${how ?? 'undisclosed'})`);
    }
  }
}

// ── Land range ─────────────────────────────────────────────────────────────
// The format's land range (archetypes.ts), counting a land parked in a spell
// slot as the land it is. SOFT when the deck planned an in-range count
// (composition.lands) and discloses why it delivered another, by the same test
// the land-count check uses: a pool that ran dry pads with basics and says so
// (E529). HARD otherwise: an out-of-range plan, or an undisclosed delivery.
function checkLandRange(deck: GeneratedDeck, ctx: InvariantContext, add: Add): void {
  // A refused build ships no deck: the refusal states its lands (checkBuildRefusal).
  if (deck.buildRefusal) return;
  const [min, max] = getDeckFormatConfig(ctx.customization.deckFormat).landRange;
  let lands = deck.categories.lands?.length ?? 0;
  for (const [category, list] of Object.entries(deck.categories)) {
    if (category !== 'lands') lands += list.filter(frontIsLand).length;
  }
  if (lands >= min && lands <= max) return;
  const planned = deck.composition?.lands;
  const plannedInRange = planned !== undefined && planned >= min && planned <= max;
  const soft = plannedInRange && landDeliveryDisclosed(deck, lands);
  add(
    soft ? 'SOFT' : 'HARD',
    'land-range',
    `${lands} lands, ${lands > max ? 'above' : 'below'} the ${min}-${max} range for a ` +
      `deckFormat ${ctx.customization.deckFormat} deck` +
      (planned === undefined
        ? ' (no plan)'
        : ` (plan ${planned}, ${plannedInRange ? 'in range' : 'out of range'}` +
          `${plannedInRange ? (soft ? ', disclosed' : ', undisclosed') : ''})`)
  );
}

// ── Bracket ────────────────────────────────────────────────────────────────
// The per-card ceilings bracketGuard.ts builds to, counted the way the
// estimator counts (every list a card is on), then the estimate itself. The
// estimate reads tagger tags (combo and tutor roles, mass land denial), so it
// runs only once the tagger has loaded: in the live harness and the app, not
// the mocked CI matrices. A forced user pick over a ceiling is SOFT once the
// override note names it.
function checkBracket(
  deck: GeneratedDeck,
  ctx: InvariantContext,
  cards: readonly ScryfallCard[],
  add: Add
): void {
  const target = ctx.customization.targetBracket;
  if (target === undefined || target === 'all') return;
  const ceilings = bracketCeilings(target);
  const forcedDisclosed = (c: ScryfallCard) =>
    isUserForced(c) && noteNames(deck.mustIncludeOverrideNote, c);
  const signals: Array<[string, number, (name: string) => boolean]> = [
    ['fast mana Game Changers', ceilings.fastManaGameChangers, isPermanentFastManaGameChanger],
    ['mass land denial', ceilings.massLandDenial, isMassLandDenialFloor],
    ['extra turns', ceilings.extraTurns, isExtraTurnFloor],
    ['stax', ceilings.stax, isStaxPiece],
  ];
  for (const [label, cap, is] of signals) {
    if (!Number.isFinite(cap)) continue;
    const hits = cards.filter((c) => !isBasic(c) && is(c.name));
    if (hits.length <= cap) continue;
    const unforced = hits.filter((c) => !isUserForced(c));
    add(
      unforced.length > cap ? 'HARD' : 'SOFT',
      'bracket-signals',
      `${hits.length} ${label} > bracket ${target} ceiling ${cap}: ${hits.map((c) => c.name).join(', ')}`
    );
  }
  if (!hasTaggerData()) return;
  const commanders = [deck.commander?.name, deck.partnerCommander?.name].filter(
    (n): n is string => !!n
  );
  const estimate = estimateBracket(
    cards.map((c) => c.name),
    deck.detectedCombos,
    deck.stats.averageCmc,
    deck.deckScore,
    deck.roleTargets ? deck.roleCounts : undefined,
    new Set(deck.gameChangerNames ?? []),
    commanders
  );
  // No deck reads below the estimator's baseline (Core), so a Bracket 1 build
  // reading 2 on soft score alone is not over its target; a hard floor is.
  if (estimate.bracket <= Math.max(target, BASELINE_BRACKET)) return;
  const disclosed = cards.some(forcedDisclosed);
  const floors = estimate.hardFloors.map((f) => `B${f.bracket} ${f.reason}`).join('; ');
  add(
    disclosed ? 'SOFT' : 'HARD',
    'bracket-estimate',
    `estimated bracket ${estimate.bracket} > target ${target}` +
      (floors ? ` (${floors})` : ` (soft score ${estimate.softScore})`)
  );
}

// ── Color sources ──────────────────────────────────────────────────────────
// A color a spell can only pay with that color ({G}, not {G/U}, {2/G} or
// {G/P}) needs at least one source in the deck, or a note says which color has
// none and why (colorSourceFloor.ts).
function checkColorSources(
  ctx: InvariantContext,
  deck: GeneratedDeck,
  cards: readonly ScryfallCard[],
  add: Add,
  notes: string
): void {
  const identity = new Set(ctx.colorIdentity);
  const demand = new Map<string, string>(); // color -> first card that needs it
  const commanders = [
    ctx.commander ?? deck.commander,
    ctx.partnerCommander ?? deck.partnerCommander,
  ].filter((c): c is ScryfallCard => !!c);
  for (const card of [...cards, ...commanders]) {
    if (frontIsLand(card)) continue;
    for (const c of strictPipColors(card))
      if (identity.has(c) && !demand.has(c)) demand.set(c, card.name);
  }
  if (demand.size === 0) return;
  // A fetch counts only for a color a land it can find makes (E1142).
  const sources = deckColorSourceCounts(cards, identity);
  for (const [color, needer] of demand) {
    if (sources[color as keyof typeof sources] > 0) continue;
    // Only the generator's own line discloses it (colorSourceFloor.ts). The
    // manabase line names every short color, so naming the color is not enough.
    const disclosed = notes.includes(`No ${COLOR_NAMES[color]} source:`);
    add(
      disclosed ? 'SOFT' : 'HARD',
      'color-sources',
      `no ${COLOR_NAMES[color]} source, but ${needer} needs {${color}}` +
        (disclosed ? ' (a note says why)' : '')
    );
  }
}

// ── Report consistency ─────────────────────────────────────────────────────
// What the build report names is what the deck holds: a card it lists as added,
// relaxed, brought in or explained is seated (or a later swap's cut, which the
// report also lists); a must-include it lists as skipped is not; a combo it
// marks complete has every piece in the 99 or the command zone.
const REPAIR_LISTS = [
  'coherenceRepairs',
  'wholeDeckSearchSwaps',
  'fixupRepairs',
  'budgetRepairs',
  'surplusConversions',
  'flagshipSeatings',
] as const;

function checkReportConsistency(
  deck: GeneratedDeck,
  ctx: InvariantContext,
  cards: readonly ScryfallCard[],
  add: Add
): void {
  const seated = nameSet(cards);
  const zone = new Set(seated);
  for (const who of [deck.commander, deck.partnerCommander]) {
    if (who) for (const n of nameSet([who])) zone.add(n);
  }
  const has = (set: Set<string>, name: string) => set.has(normalizeCardName(name));
  const missing: string[] = [];
  const need = (field: string, names: Iterable<string> | undefined) => {
    for (const n of names ?? []) if (!has(seated, n)) missing.push(`${field}: ${n}`);
  };

  const cut = new Set<string>();
  for (const key of REPAIR_LISTS)
    for (const r of deck[key] ?? []) cut.add(normalizeCardName(r.cut));
  for (const key of REPAIR_LISTS) {
    for (const r of deck[key] ?? []) {
      if (!has(seated, r.added) && !cut.has(normalizeCardName(r.added))) {
        missing.push(`${key} added ${r.added}`);
      }
    }
  }
  need('collectionRelaxedNames', deck.collectionRelaxedNames);
  need('similarPoolNames', deck.similarPoolNames);
  need('cardProvenance', Object.keys(deck.cardProvenance ?? {}));
  for (const row of deck.buildAround ?? []) {
    need(`buildAround[${row.seed}].broughtIn`, row.broughtIn);
    if (row.notSeated && has(seated, row.seed)) {
      missing.push(`buildAround marks ${row.seed} not seated, but it is`);
    }
  }
  for (const combo of deck.detectedCombos ?? []) {
    if (!combo.isComplete) continue;
    const absent = combo.cards.filter((n) => !has(zone, n));
    if (absent.length > 0) {
      missing.push(`combo ${combo.comboId} marked complete without ${absent.join(', ')}`);
    }
  }
  const cz = ctx.customization;
  const skipNote = deck.mustIncludeSkippedNote ?? '';
  const forced = [
    ...(cz.mustIncludeCards ?? []),
    ...(cz.lockedCards ?? []),
    ...buildAroundNames(cz.buildAroundCards),
    ...(ctx.askedForNames ?? []),
  ];
  for (const name of new Set(forced)) {
    if (has(seated, name) && skipNoteNames(skipNote, name)) {
      missing.push(`the skip note lists ${name}, but it is seated`);
    }
  }
  for (const m of missing) add('HARD', 'report-consistency', m);
}
