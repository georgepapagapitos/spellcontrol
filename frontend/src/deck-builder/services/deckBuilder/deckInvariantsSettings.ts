// The deck invariants the generation stress matrix added (board T-stress,
// slice 1), split from deckInvariants.ts for the file-size ratchet. They run
// inside checkDeckInvariants, so the mocked CI matrices, the live harness and
// the app's late target-miss pass all see them. Every id below maps to no user
// target in targetMisses.ts, so none of them changes what a build report shows.
//
//   budget: main's rule, unchanged (over 5% is HARD unless any note mentions
//     the budget). budget-strict: the same overage where only that loose
//     disclosure saved it, or a $0 budget main skipped; only the real budget
//     note discloses. budget-band: an overage up to 5% (SOFT). budget-note:
//     the note's own arithmetic.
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
import { hasTaggerData, isExtraTurn } from '@/deck-builder/services/tagger/client';
import { normalizeCardName } from './cardIdentity';
import { isOwnedBudgetExempt } from './deckFilters';
import { bracketCeilings } from './bracketGuard';
import { estimateBracket, isMassLandDenialFloor, isStaxPiece } from './bracketEstimator';
import { buildAroundNames } from './deckGeneration/buildAround';
import { colorSourceCounts, WUBRG } from './manabaseMath';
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
  checkBudget(deck, ctx, cards, add, notes);
  checkForcedPicks(deck, ctx, cards, add);
  checkLandRange(deck, ctx, add);
  checkBracket(deck, ctx, cards, add);
  checkColorSources(deck, ctx, cards, add);
  checkReportConsistency(deck, ctx, cards, add);
}

// ── Budget ──────────────────────────────────────────────────────────────────
// `budget` is main's check as it was: a truthy budget, more than 5% over, HARD
// unless the budget note exists or any note says "budget". The live nightly
// is strict on it, so it does not move. What the stricter reading adds goes
// to `budget-strict`:
//   - a `deckBudget` of 0 is a $0 budget, as the app means it (the
//     customizer's Custom field accepts 0, and the generator gates on
//     `deckBudget !== null`). deckObjective/constraints.ts reads
//     `if (cz.deckBudget)` and skips it: a recorded finding, not fixed here;
//   - only the real budget note owning up to the overage discloses it, not
//     the land note "Nonbasic land budget raised".
// An overage above a cent and up to 5% is SOFT `budget-band`: the converge pass
// stops once a swap saves less than budgetStep.
function checkBudget(
  deck: GeneratedDeck,
  ctx: InvariantContext,
  cards: readonly ScryfallCard[],
  add: Add,
  notes: string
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
  const over = Math.round(spend * 100) - Math.round(budget * 100);
  if (ownedUp && over <= 0) {
    add('HARD', 'budget-note', `the budget note says over budget, spend ${spend.toFixed(2)}`);
  }
  const overPct = budget > 0 ? ((spend - budget) / budget) * 100 : Infinity;
  const detail = (disclosed: boolean) =>
    `spend ${spend.toFixed(2)} ${currency} > budget ${budget} (${overPct.toFixed(1)}% over)` +
    (disclosed ? ' (disclosed)' : ' (undisclosed)');
  // Main's check, word for word in effect.
  const looselyDisclosed = !!deck.budgetNote || /budget/i.test(notes);
  if (budget && overPct > 5) {
    add(looselyDisclosed ? 'SOFT' : 'HARD', 'budget', detail(looselyDisclosed));
  }
  if (over <= 1) return;
  if (overPct <= 5) {
    add('SOFT', 'budget-band', detail(ownedUp));
    return;
  }
  // Main's check already failed an undisclosed overage; this adds the cases
  // only the stricter reading fails.
  if (!ownedUp && (looselyDisclosed || !budget)) {
    add(
      'HARD',
      'budget-strict',
      detail(false) +
        (budget ? ': no note owns up to the overage' : ': a $0 budget the main check skips')
    );
  }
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
    ['mass land denial', ceilings.massLandDenial, isMassLandDenialFloor],
    ['extra turns', ceilings.extraTurns, isExtraTurn],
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
  if (estimate.bracket <= target) return;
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
// {G/P}) needs at least one source in the deck, or the manabase note says so.
function strictColors(card: ScryfallCard): Set<string> {
  const out = new Set<string>();
  const costs = [card.mana_cost ?? '', ...(card.card_faces ?? []).map((f) => f.mana_cost ?? '')];
  for (const cost of costs) {
    for (const [, sym] of cost.matchAll(/\{([^}]+)\}/g)) {
      if ((WUBRG as readonly string[]).includes(sym)) out.add(sym);
    }
  }
  return out;
}

function checkColorSources(
  deck: GeneratedDeck,
  ctx: InvariantContext,
  cards: readonly ScryfallCard[],
  add: Add
): void {
  const identity = new Set(ctx.colorIdentity);
  const demand = new Map<string, string>(); // color -> first card that needs it
  for (const card of cards) {
    if (frontIsLand(card)) continue;
    for (const c of strictColors(card))
      if (identity.has(c) && !demand.has(c)) demand.set(c, card.name);
  }
  if (demand.size === 0) return;
  const sources = colorSourceCounts([...cards], identity);
  const note = deck.manabase?.note ?? '';
  for (const [color, needer] of demand) {
    if (sources[color as keyof typeof sources] > 0) continue;
    const disclosed = note.includes(COLOR_NAMES[color]);
    add(
      disclosed ? 'SOFT' : 'HARD',
      'color-sources',
      `no ${COLOR_NAMES[color]} source, but ${needer} needs {${color}}` +
        (disclosed ? ' (the manabase note says so)' : '')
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
