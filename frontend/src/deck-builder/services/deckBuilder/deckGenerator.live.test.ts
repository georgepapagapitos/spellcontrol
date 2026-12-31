// LIVE-DATA eval harness for generateDeck().
//
// Unlike deckGenerator.golden.test.ts (mocked EDHREC/Scryfall/tagger fixtures,
// pinned output), this hits the REAL Scryfall + EDHREC APIs and dumps full
// generated decks (+ build report + coach explanations) to disk as JSON for
// offline expert critique. Gated behind LIVE_GEN=1 so a normal `npm test`
// never fires network calls:
//
//   cd frontend && NODE_ENV=production LIVE_GEN=1 ./node_modules/.bin/vitest run --mode production \
//     src/deck-builder/services/deckBuilder/deckGenerator.live.test.ts
//
// --mode production AND NODE_ENV=production are required: BASE_URL in
// scryfall/client.ts and edhrec/client.ts is
// `import.meta.env.DEV ? '<relative dev-proxy path>' : '<real API>'`, and
// vitest only derives import.meta.env.DEV from --mode when NODE_ENV is unset —
// a preset NODE_ENV silently wins and leaves DEV=true (relative URLs → every
// fetch throws "Failed to parse URL" in Node). LIVE_GEN_OUTDIR overrides the
// output directory.
//
// Only tagger-tags.json and card-similar.json are stubbed (served from the
// committed public/ snapshots, mirroring liftSynergy.eval.test.ts) — every
// other fetch goes out for real, with a User-Agent header merged in (Scryfall
// 400s on Node's default UA; EDHREC doesn't care).
//
// E508: every deck is run through the committed invariant checker
// (deckInvariants.ts). The violations land in each dump (`invariants`) and in
// summary.json (`violations`, `hard`, `soft`), and are printed at the end.
// LIVE_GEN_STRICT=1 makes the run FAIL on any HARD violation (the nightly
// workflow sets it). LIVE_GEN_PANEL=stress runs the committed 100-row
// settings stress panel (__fixtures__/stress-panel.json); LIVE_GEN_SHARD=k/n
// keeps rows whose index is k mod n, so a nightly can rotate through it.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import type { SubstituteCandidate } from './substituteFinder';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import type {
  Customization,
  CollectionStrategy,
  GeneratedDeck,
  ManaPhilosophy,
  ScryfallCard,
} from '@/deck-builder/types';
import type { GenerationContext } from './deckGeneration/state';
import { generateDeck, clearGenerationCache } from './deckGenerator';
import { defaultCustomization } from '@/deck-builder/store';
import { assembleBuildReport } from './buildReport';
import { getCardByName, getCardPrice } from '@/deck-builder/services/scryfall/client';
import {
  getScryfallStats,
  resetScryfallStats,
  type ScryfallStats,
} from '@/lib/cards/scryfall-fetch';
import { validateCardRole, getCardTags } from '@/deck-builder/services/tagger/client';
import {
  fetchCommanderData,
  fetchCommanderThemeData,
  fetchPartnerCommanderData,
  fetchPartnerThemeData,
} from '@/deck-builder/services/edhrec/client';
import { countedRoleOf } from './commanderDeckAnalysis';
import {
  checkDeckInvariants,
  checkGenerationOutcome,
  formatViolations,
  hardViolations,
  normalizeCardName,
  type InvariantCheck,
  type InvariantViolation,
} from './deckInvariants';
import { frontFaceName } from '@/lib/cards/card-text';
import { measureThemeFidelity, type ThemePage } from './themeFidelity';
import { loadThemePages } from './deckGeneration/themeFidelityData';
import { choosesColorBeforeGame, withChosenColor } from '@/deck-builder/lib/partnerUtils';
import { liveSearchBudgetMs } from './liveGenSearch';
import { parsePerturbation, perturbEdhrecBody, takeListOf } from './liveGenPerturb';
import { ReplayMisses, cacheable, httpCacheMode } from './liveGenHttpCache';
import { appGateViolations } from './deckGenerator.matrixSupport.test-matrix';
import { freezeCards, nameOnlyIdentifiers, thawCards } from './liveGenFrozenCards';
import { readPhaseTrace, resetPhaseTrace } from './liveGenPhaseTrace';
import { DEFAULT_FUZZ_ROWS, DEFAULT_FUZZ_SEED, liveMatrixSpecs } from './liveStressMatrix';
import { coarseFindingKey, findingKey } from './__fixtures__/finding-key';
import { warmRow } from './liveGenWarm';
import { NetworkLedger, classifyAnswer, type RowNetwork } from './liveGenNetwork';

// E1061: LIVE_GEN_PERTURB changes one input of the run (an extra pool card, the
// order of the lists, the goldfish seed) so frontend/scripts/gen-stability.mjs can
// diff the decks against an unperturbed run. See liveGenPerturb.ts.
const PERTURB = parsePerturbation(process.env.LIVE_GEN_PERTURB);
// What the whole-deck search kept and undid, with each swap's gain, for the
// stability report: the build report records the swaps but not their gains,
// which is what says how close to MIN_GAIN a late swap was.
type SearchTraceHolder = { __searchTrace?: unknown };
vi.mock('./deckObjective/optimizerAsync', async (importOriginal) => {
  const real = await importOriginal<typeof import('./deckObjective/optimizerAsync')>();
  return {
    ...real,
    optimizeDeckAsync: async (...args: Parameters<typeof real.optimizeDeckAsync>) => {
      const r = await real.optimizeDeckAsync(...args);
      (globalThis as SearchTraceHolder).__searchTrace = {
        seedTotal: r.seedScore.total,
        total: r.score.total,
        stoppedBy: r.stoppedBy,
        evaluations: r.evaluations,
        refusals: r.refusals,
        minGain: args[3]?.minGain ?? null,
        swaps: r.swaps.map((x) => ({ out: x.out, in: x.in, kind: x.kind, delta: x.delta })),
        undone: r.undone.map((x) => ({ out: x.out, in: x.in, delta: x.delta, why: x.why })),
      };
      return r;
    },
  };
});
// E1128: LIVE_GEN_BRACKET_TAGS=1 (or a path) answers the app's Spellbook bracket-tag
// lookup (/api/combos/bracket-tags) from __fixtures__/live-bracket-tags.fixture.json,
// refreshed from production by scripts/refresh-live-bracket-tags.mjs, so a panel's
// bracket-targeted rows see the tags the app sees. Without it the lookup dies on
// node's missing indexedDB and every combo stays untagged, as before.
vi.mock('@/lib/offline', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/offline')>();
  if (!process.env.LIVE_GEN_BRACKET_TAGS) return real;
  return { ...real, offlineCombosCached: async () => false };
});
// The deck after each card-moving phase, so a card that differs between two
// runs is attributed to the phase that first let them diverge (liveGenPhaseTrace.ts).
vi.mock('./deckGeneration/phaseStapleManaRocks', async (importOriginal) => {
  const real = await importOriginal<typeof import('./deckGeneration/phaseStapleManaRocks')>();
  const { tracePhase: trace } = await import('./liveGenPhaseTrace');
  return { ...real, stapleManaRocksPhase: trace('staple-rocks', real.stapleManaRocksPhase) };
});
vi.mock('./deckGeneration/phaseLandSqueezeReconcile', async (importOriginal) => {
  const real = await importOriginal<typeof import('./deckGeneration/phaseLandSqueezeReconcile')>();
  const { tracePhase: trace } = await import('./liveGenPhaseTrace');
  return {
    ...real,
    applyLandSqueezeReconcile: trace('land-squeeze', real.applyLandSqueezeReconcile),
  };
});
vi.mock('./deckGeneration/phaseSmartTrim', async (importOriginal) => {
  const real = await importOriginal<typeof import('./deckGeneration/phaseSmartTrim')>();
  const { tracePhase: trace } = await import('./liveGenPhaseTrace');
  return { ...real, smartTrimPhase: trace('smart-trim', real.smartTrimPhase) };
});
vi.mock('./deckGeneration/phaseComboAudit', async (importOriginal) => {
  const real = await importOriginal<typeof import('./deckGeneration/phaseComboAudit')>();
  const { tracePhase: trace } = await import('./liveGenPhaseTrace');
  return { ...real, comboIntegrityAuditPhase: trace('combo-audit', real.comboIntegrityAuditPhase) };
});
vi.mock('./deckGeneration/phaseApplyComboFloor', async (importOriginal) => {
  const real = await importOriginal<typeof import('./deckGeneration/phaseApplyComboFloor')>();
  const { tracePhase: trace } = await import('./liveGenPhaseTrace');
  return { ...real, applyComboFloor: trace('combo-floor', real.applyComboFloor) };
});
vi.mock('./deckGeneration/phasePostGenFixup', async (importOriginal) => {
  const real = await importOriginal<typeof import('./deckGeneration/phasePostGenFixup')>();
  const { tracePhase: trace } = await import('./liveGenPhaseTrace');
  return { ...real, postGenFixupPhase: trace('fixup', real.postGenFixupPhase) };
});
vi.mock('./deckGeneration/phaseCoherenceRepair', async (importOriginal) => {
  const real = await importOriginal<typeof import('./deckGeneration/phaseCoherenceRepair')>();
  const { tracePhase: trace } = await import('./liveGenPhaseTrace');
  return { ...real, applyCoherenceRepair: trace('coherence', real.applyCoherenceRepair) };
});
vi.mock('./deckGeneration/phaseFlagshipSeating', async (importOriginal) => {
  const real = await importOriginal<typeof import('./deckGeneration/phaseFlagshipSeating')>();
  const { tracePhase: trace } = await import('./liveGenPhaseTrace');
  return { ...real, applyFlagshipSeating: trace('flagship', real.applyFlagshipSeating) };
});
vi.mock('./deckGeneration/phaseBracketConverge', async (importOriginal) => {
  const real = await importOriginal<typeof import('./deckGeneration/phaseBracketConverge')>();
  const { tracePhase: trace } = await import('./liveGenPhaseTrace');
  return { ...real, applyBracketConvergence: trace('bracket', real.applyBracketConvergence) };
});
vi.mock('./deckGeneration/phaseBudgetConverge', async (importOriginal) => {
  const real = await importOriginal<typeof import('./deckGeneration/phaseBudgetConverge')>();
  const { tracePhase: trace } = await import('./liveGenPhaseTrace');
  return { ...real, applyBudgetConvergence: trace('budget', real.applyBudgetConvergence) };
});
vi.mock('./deckGeneration/phaseRoleSurplusRebalance', async (importOriginal) => {
  const real = await importOriginal<typeof import('./deckGeneration/phaseRoleSurplusRebalance')>();
  const { tracePhase: trace } = await import('./liveGenPhaseTrace');
  return { ...real, applyRoleSurplusRebalance: trace('surplus', real.applyRoleSurplusRebalance) };
});
vi.mock('./deckGeneration/wholeDeckSearchStep', async (importOriginal) => {
  const real = await importOriginal<typeof import('./deckGeneration/wholeDeckSearchStep')>();
  const { tracePhase: trace } = await import('./liveGenPhaseTrace');
  return { ...real, run: trace('search', real.run) };
});
vi.mock('./deckGeneration/phaseStapleGuarantee', async (importOriginal) => {
  const real = await importOriginal<typeof import('./deckGeneration/phaseStapleGuarantee')>();
  const { tracePhase: trace } = await import('./liveGenPhaseTrace');
  return { ...real, guaranteeStaples: trace('staple-guarantee', real.guaranteeStaples) };
});
vi.mock('./deckGeneration/budgetLastResort', async (importOriginal) => {
  const real = await importOriginal<typeof import('./deckGeneration/budgetLastResort')>();
  const { tracePhase: trace } = await import('./liveGenPhaseTrace');
  return { ...real, runBudgetLastResort: trace('budget-last-resort', real.runBudgetLastResort) };
});
// E1135: what seed completion weighed (plans, whole-deck bracket estimates) and how
// long it took, per deck, for the cost report in the dump.
type SeedWorkHolder = { __seedWork?: { ms: number; plans: number; estimates: number } | null };
vi.mock('./deckGeneration/phaseSeedCompletion', async (importOriginal) => {
  const real = await importOriginal<typeof import('./deckGeneration/phaseSeedCompletion')>();
  return {
    ...real,
    seedCompletionPhase: (...args: Parameters<typeof real.seedCompletionPhase>) => {
      const t0 = performance.now();
      const r = real.seedCompletionPhase(...args);
      (globalThis as SeedWorkHolder).__seedWork = { ms: performance.now() - t0, ...r.work };
      return r;
    },
  };
});
vi.mock('./deckObjective', async (importOriginal) => {
  const real = await importOriginal<typeof import('./deckObjective')>();
  const raw = process.env.LIVE_GEN_PERTURB ?? '';
  const seed = raw.startsWith('seed:') ? Number(raw.slice(5)) : undefined;
  if (seed === undefined) return real;
  return {
    ...real,
    createObjectiveContext: (input: Parameters<typeof real.createObjectiveContext>[0]) =>
      real.createObjectiveContext({ ...input, manaSim: { ...input.manaSim, seed } }),
  };
});

const here = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = process.env.LIVE_GEN_OUTDIR ?? join(tmpdir(), 'spellcontrol-live-gen');

// LIVE_GEN_HTTP_CACHE=<dir>: replay Scryfall/EDHREC responses from disk,
// recording on a miss. Two wins: Scryfall now answers a burst with a 60-second
// 429 cooldown, which turned a 100-row panel into a multi-hour run; and an A/B
// whose two panels read the SAME recorded data has no data-drift term at all,
// which the same-hour detached-main baseline only approximates. Unset (the
// default) keeps every fetch live, exactly as before.
const HTTP_CACHE_DIR = process.env.LIVE_GEN_HTTP_CACHE;
// LIVE_GEN_HTTP_CACHE_MODE=replay: a cache miss fails the row with its URL
// instead of going to the network, so a replayed panel is provably the
// recorded one. record (the default) is the behavior above.
const HTTP_CACHE_MODE = httpCacheMode(process.env.LIVE_GEN_HTTP_CACHE_MODE);
if (HTTP_CACHE_MODE === 'replay' && !HTTP_CACHE_DIR) {
  throw new Error('LIVE_GEN_HTTP_CACHE_MODE=replay needs LIVE_GEN_HTTP_CACHE=<dir>');
}
const REPLAY_MISSES = new ReplayMisses();
// E1141: what each row asked the network for, so the stress matrix can tell a
// finding from a build that ran on degraded data (liveGenNetwork.ts).
const NETWORK = new NetworkLedger();

// Checks still BASELINING in the live panel: recorded in summary.json and
// printed with the rest, but left out of the LIVE_GEN_STRICT verdict, so the
// nightly fails on exactly what it failed on before they existed. The stress
// matrix (E1141) added them; each graduates to strict, by deletion from this
// list, after a clean live run of the 100-row stress panel shows what it finds
// there and those findings are fixed or pinned.
const BASELINING_CHECKS: ReadonlySet<InvariantCheck> = new Set<InvariantCheck>([
  'locked',
  'build-around-seeds',
  // E1142 made `budget` stricter (any overage is HARD without the over-budget
  // note) and folded the old baselining budget-band and budget-strict into it, so
  // it baselines again; it graduates after a clean weekly run.
  'budget',
  'budget-note',
  'land-range',
  'bracket-signals',
  'bracket-estimate',
  'color-sources',
  'report-consistency',
  'app-gate',
  'combo-add',
]);

// E1057: LIVE_GEN_EDHREC=network|503 makes every EDHREC request fail (a dead
// network, or a 503 with no route header) so a panel measures what generation
// does with no EDHREC data at all. Scryfall stays live. Unset = EDHREC as usual.
const EDHREC_FAILURE = process.env.LIVE_GEN_EDHREC;
function edhrecFailure(url: string): Response | null {
  if (!EDHREC_FAILURE || !/json\.edhrec\.com|\/edhrec-api\/|\/api\/edhrec\//.test(url)) return null;
  if (EDHREC_FAILURE === '503') return new Response('unavailable', { status: 503 });
  throw new TypeError('fetch failed');
}
if (HTTP_CACHE_DIR) mkdirSync(HTTP_CACHE_DIR, { recursive: true });
const BRACKET_TAGS_ENV = process.env.LIVE_GEN_BRACKET_TAGS;
// `brackets` is Spellbook 8.1's number per id; a fixture recorded before
// production ingested it has `tags` only, and reads as that data does.
const BRACKET_TAGS:
  { tags: Record<string, string | null>; brackets?: Record<string, number | null> } | undefined =
  BRACKET_TAGS_ENV
    ? (JSON.parse(
        readFileSync(
          BRACKET_TAGS_ENV === '1'
            ? resolve(here, '__fixtures__', 'live-bracket-tags.fixture.json')
            : resolve(BRACKET_TAGS_ENV),
          'utf8'
        )
      ) as { tags: Record<string, string | null>; brackets?: Record<string, number | null> })
    : undefined;

// E122: env-gated owned-collection knob so the panel can A/B
// collectionStrategy=prefer (and 'partial'/'available') against a real
// generation. LIVE_GEN_COLLECTION points at a JSON file — either a bare
// string[] of card names or `{ names: string[], ... }` (the committed
// __fixtures__/owned-collection.fixture.json is the latter; any other keys,
// e.g. `_assembly`, are ignored). Unset by default, so every other LIVE_GEN
// run is untouched. LIVE_GEN_COLLECTION_STRATEGY overrides the strategy
// (defaults to 'prefer' once a collection is supplied — the one E122 exists
// to test).
const COLLECTION_PATH = process.env.LIVE_GEN_COLLECTION;
const COLLECTION_FILE: string[] | { names: string[]; pool?: SubstituteCandidate[] } | undefined =
  COLLECTION_PATH ? JSON.parse(readFileSync(resolve(COLLECTION_PATH), 'utf8')) : undefined;
const COLLECTION_NAMES: Set<string> | undefined = COLLECTION_FILE
  ? new Set<string>(Array.isArray(COLLECTION_FILE) ? COLLECTION_FILE : COLLECTION_FILE.names)
  : undefined;
// E282: `{ names, pool }` also carries the lean owned pool the app passes as
// collectionPool (name + identity + cmc + typeLine), so the owned-substitute
// tier runs in the harness exactly as it does in the app.
const COLLECTION_POOL: SubstituteCandidate[] | undefined =
  COLLECTION_FILE && !Array.isArray(COLLECTION_FILE) ? COLLECTION_FILE.pool : undefined;
const COLLECTION_STRATEGY: CollectionStrategy | undefined =
  (process.env.LIVE_GEN_COLLECTION_STRATEGY as CollectionStrategy | undefined) ??
  (COLLECTION_NAMES ? 'prefer' : undefined);

// E391: fixture rows get the fixture's owned pool too. Names alone left the
// owned-substitute tier and the partial-mode quota repair with nothing to pick
// from, so collection modes measured far below what the app delivers.
let fixtureCache: { names: Set<string>; pool: SubstituteCandidate[] } | undefined;
function fixtureCollection(): { names: Set<string>; pool: SubstituteCandidate[] } {
  if (!fixtureCache) {
    const file = JSON.parse(
      readFileSync(resolve(here, '__fixtures__', 'owned-collection.fixture.json'), 'utf8')
    ) as { names: string[]; pool: SubstituteCandidate[] };
    fixtureCache = { names: new Set(file.names), pool: file.pool };
  }
  return fixtureCache;
}

// E231 A/B knob: LIVE_GEN_MANA_PHILOSOPHY="reliable,greedy,spelllands,budget"
// (four raw numbers — the engine normalizes them) forces the mana-philosophy
// wheel on; unset leaves the product default, which is OFF (no wheel pass at
// all, manabase byte-identical).
function manaPhilosophyEnv(): ManaPhilosophy | undefined {
  const raw = process.env.LIVE_GEN_MANA_PHILOSOPHY;
  if (!raw) return undefined;
  const [reliable, greedy, spelllands, budget] = raw.split(',').map((v) => Number(v.trim()) || 0);
  return { reliable, greedy, spelllands, budget };
}

// ---- Customization factory (copied from deckGenerator.golden.test.ts) -----

function customization(overrides: Partial<Customization> = {}): Customization {
  return {
    // The store's 37/15. In the app these are overwritten by the commander's
    // EDHREC land averages before a build (see LIVE_GEN_APP_LANDS below).
    deckFormat: 99,
    landCount: 37,
    nonBasicLandCount: 15,
    bannedCards: [],
    banLists: [],
    mustIncludeCards: [],
    tempBannedCards: [],
    tempMustIncludeCards: [],
    maxCardPrice: null,
    deckBudget: null,
    budgetOption: 'any',
    gameChangerLimit: 'unlimited',
    targetBracket: 'all',
    maxRarity: null,
    tinyLeaders: false,
    ignoreOwnedBudget: false,
    ignoreOwnedRarity: false,
    collectionMode: false,
    collectionStrategy: COLLECTION_STRATEGY ?? 'full',
    collectionOwnedPercent: 75,
    arenaOnly: false,
    scryfallQuery: '',
    comboCount: 1,
    balancedRoles: true,
    currency: 'USD',
    appliedExcludeLists: [],
    appliedIncludeLists: [],
    tempoAutoDetect: true,
    tempoPacing: 'balanced',
    saltTolerance: 2,
    generationMode: 'edhrec',
    artThemeTag: '',
    historicalYear: 2005,
    permanentsOnly: false,
    // Staples <-> Brew dial A/B knob: LIVE_GEN_BREW=0|0.25|0.5|0.75|1 forces a
    // dial position; unset keeps the 0.5 Balanced product default (at which the
    // dial's multipliers evaluate to 1x, so the panel stays byte-identical to
    // every prior run). Measures how much of the 99 the dial actually moves.
    brewLevel: process.env.LIVE_GEN_BREW ? Number(process.env.LIVE_GEN_BREW) : 0.5,
    // E80 A/B knob, two-way: LIVE_GEN_PRICE_SANITY=1 forces the flag ON,
    // =0 forces it OFF, unset leaves it undefined (the product default —
    // resolvePriceSanity's budgetOption inference — applies). Lets the
    // orchestrator run the same panel three ways (product default / forced
    // on / forced off) without new RUNS entries.
    priceSanity:
      process.env.LIVE_GEN_PRICE_SANITY === '1'
        ? true
        : process.env.LIVE_GEN_PRICE_SANITY === '0'
          ? false
          : undefined,
    // E221 A/B knob, same two-way shape: LIVE_GEN_ARCHETYPE_BLEND=1 forces
    // archetype tag-page blending ON, =0 forces it OFF, unset leaves the
    // product default (OFF until the panel clears).
    archetypeBlend:
      process.env.LIVE_GEN_ARCHETYPE_BLEND === '1'
        ? true
        : process.env.LIVE_GEN_ARCHETYPE_BLEND === '0'
          ? false
          : undefined,
    manaPhilosophy: manaPhilosophyEnv(),
    // E513: the whole-deck search runs after the build unless
    // customization.wholeDeckSearch is false (default on since 2026-10-06).
    // LIVE_GEN_OPTIMIZER=0 turns it off, to A/B or to baseline a build that
    // predates it; unset or 1 leaves it on.
    ...(process.env.LIVE_GEN_OPTIMIZER === '0' ? { wholeDeckSearch: false } : {}),
    // E515: the discovery slot (on by default). LIVE_GEN_DISCOVERY=0 turns it off.
    ...(process.env.LIVE_GEN_DISCOVERY === '0' ? { discoveryPicks: false } : {}),
    ...overrides,
  };
}

// ---- Name-lookup evidence (E508, #2157) --------------------------------------
//
// The generator never records which name it picked a card under, so the only
// exact evidence of a face-name impostor is at the Scryfall boundary: a lookup
// for "Brainstorm" answered with Harmonized Trio // Brainstorm. Only the
// lookups whose answer the client hands back AS the requested card count:
// /cards/named (getCardByName returns whatever it answers) and the single-name
// search (cached under the requested name). /cards/collection does not: the
// client keys each answer by the card's OWN name (admitResolvedCard), so a
// mismatched answer never stands in for the name that was asked. That matters
// because Scryfall does answer mismatched there: probed 2026-09-29, a batch
// holding both "Studious First-Year" and "Rampant Growth" returns Studious
// First-Year // Rampant Growth for both identifiers (and the same for
// Harmonized Trio / Brainstorm), while "Rampant Growth" alone returns the real
// card. Recorded for the whole run: the client caches these answers, so later
// decks reuse them and the evidence must outlive the deck that fetched it.
const NAME_RESOLUTIONS = new Map<string, [string, string]>();

function recordResolution(requested: string, resolved: string): void {
  const want = normalizeCardName(requested);
  if (want === normalizeCardName(resolved) || want === normalizeCardName(frontFaceName(resolved)))
    return;
  NAME_RESOLUTIONS.set(`${requested}\u0000${resolved}`, [requested, resolved]);
}

function recordNameResolutions(url: string, body: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return;
  }
  if (parsed.hostname !== 'api.scryfall.com') return;
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return;
  }
  if (parsed.pathname === '/cards/named') {
    const exact = parsed.searchParams.get('exact');
    const name = (json as { name?: string }).name;
    if (exact && name) recordResolution(exact, name);
    return;
  }
  if (parsed.pathname === '/cards/search') {
    // The single-name cheapest-printing search: `!"Name" -is:digital …`. The
    // client keeps an exact or front-face hit when there is one and only
    // falls back to every hit when there is none — exactly the case where an
    // impostor can be seated, so only that case is evidence.
    const q = parsed.searchParams.get('q') ?? '';
    const m = /^!"([^"]+)"(?![^]*!")/.exec(q);
    const data = (json as { data?: Array<{ name: string }> }).data ?? [];
    if (!m || data.length === 0) return;
    const want = normalizeCardName(m[1]);
    const exact = data.some(
      (c) => normalizeCardName(c.name) === want || normalizeCardName(frontFaceName(c.name)) === want
    );
    if (!exact) for (const c of data) recordResolution(m[1], c.name);
  }
}

// ---- Network stub: real fetch for everything except the two static assets --

let realFetch: typeof fetch;

beforeAll(async () => {
  mkdirSync(OUT_DIR, { recursive: true });

  const taggerData = JSON.parse(
    readFileSync(resolve(here, '..', '..', '..', '..', 'public', 'tagger-tags.json'), 'utf8')
  );
  const cardSimilarData = JSON.parse(
    readFileSync(resolve(here, '..', '..', '..', '..', 'public', 'card-similar.json'), 'utf8')
  );

  realFetch = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith('/tagger-tags.json')) {
      return { ok: true, status: 200, json: async () => taggerData } as Response;
    }
    if (url.endsWith('/card-similar.json')) {
      return { ok: true, status: 200, json: async () => cardSimilarData } as Response;
    }
    const known = BRACKET_TAGS;
    if (known && url.endsWith('/api/combos/bracket-tags')) {
      const { ids } = JSON.parse(String(init?.body ?? '{}')) as { ids?: string[] };
      const hit = (ids ?? []).filter((id) => id in known.tags);
      const tags = Object.fromEntries(hit.map((id) => [id, known.tags[id]]));
      const brackets = Object.fromEntries(hit.map((id) => [id, known.brackets?.[id] ?? null]));
      return new Response(JSON.stringify({ tags, brackets }), { status: 200 });
    }
    const failed = edhrecFailure(url);
    if (failed) return failed;
    const headers = {
      ...(init?.headers as Record<string, string> | undefined),
      'User-Agent': 'SpellControl-DeckGen-EvalHarness/1.0',
    };
    const isScryfall = URL.canParse(url) && new URL(url).hostname === 'api.scryfall.com';
    // One request = method, URL and body: Scryfall's collection batches
    // share a URL, and a retry resends the same request (liveGenNetwork.ts).
    const request = `${init?.method ?? 'GET'} ${url} ${typeof init?.body === 'string' ? init.body : ''}`;
    let answered: ReturnType<typeof classifyAnswer> = 'ok';
    const live = async (): Promise<Response> => {
      NETWORK.miss(url);
      try {
        const res = await realFetch(input, { ...init, headers });
        // A 400 or 403 means different things by sender: read the body to tell.
        const body = res.status === 400 || res.status === 403 ? await res.clone().text() : '';
        answered = classifyAnswer(url, res.status, body);
        NETWORK.answer(url, res.status, answered, request);
        return res;
      } catch (e) {
        NETWORK.answer(url, 'network', 'failure', request);
        throw e;
      }
    };
    if (!HTTP_CACHE_DIR) {
      const res = await live();
      if (isScryfall && res.ok) recordNameResolutions(url, await res.clone().text());
      if (PERTURB.kind !== 'none' && !isScryfall && res.ok)
        return new Response(perturbEdhrecBody(await res.text(), PERTURB, url), {
          status: res.status,
        });
      return res;
    }
    // E1061: name-only /cards/collection batches are served from the first answer
    // per card (liveGenFrozenCards.ts), so a pool change that reshuffles the
    // batches cannot re-price the deck.
    const collectionNames =
      isScryfall && new URL(url).pathname === '/cards/collection' && typeof init?.body === 'string'
        ? nameOnlyIdentifiers(init.body)
        : null;
    if (collectionNames) {
      const thawed = thawCards(HTTP_CACHE_DIR, collectionNames);
      if (thawed.complete) {
        NETWORK.hit();
        return new Response(JSON.stringify(thawed.body), { status: 200 });
      }
    }
    const respond = async (res: Response): Promise<Response> => {
      if (!collectionNames || !res.ok) return res;
      const answer = (await res.clone().json()) as Parameters<typeof freezeCards>[2];
      freezeCards(HTTP_CACHE_DIR, collectionNames, answer);
      return new Response(JSON.stringify(thawCards(HTTP_CACHE_DIR, collectionNames, answer).body), {
        status: 200,
      });
    };
    const key = createHash('sha1').update(request).digest('hex');
    const file = join(HTTP_CACHE_DIR, `${key}.json`);
    if (existsSync(file)) {
      const hit = JSON.parse(readFileSync(file, 'utf8')) as { status: number; body: string };
      NETWORK.hit();
      if (isScryfall && hit.status === 200) recordNameResolutions(url, hit.body);
      return respond(
        new Response(isScryfall ? hit.body : perturbEdhrecBody(hit.body, PERTURB, url), {
          status: hit.status,
        })
      );
    }
    if (HTTP_CACHE_MODE === 'replay') {
      // The app's own /api proxy is never cached: the harness runs no backend,
      // so it fails here exactly as it does live, and the client falls back.
      if (!/^https?:\/\//.test(url)) throw new TypeError(`no backend in the harness: ${url}`);
      // A public request the cache lacks: the build runs on less data than it
      // asked for, so the row is degraded as well as reported (liveGenHttpCache.ts).
      NETWORK.miss(url);
      NETWORK.answer(url, 'network', 'failure', request);
      REPLAY_MISSES.miss(url);
    }
    const res = await live();
    // Only definitive answers are cached (liveGenHttpCache.ts cacheable): JSON
    // data, a 404, EDHREC's S3 403 for a missing page. A 429/5xx/Cloudflare
    // 403 is weather and is retried live, and a 200 that isn't JSON is a
    // challenge page that must not replay all week.
    if (cacheable(answered, res.headers.get('content-type'))) {
      const body = await res.text();
      writeFileSync(file, JSON.stringify({ status: res.status, body }));
      if (isScryfall && res.ok) recordNameResolutions(url, body);
      return respond(
        new Response(isScryfall ? body : perturbEdhrecBody(body, PERTURB, url), {
          status: res.status,
        })
      );
    }
    return res;
  });
}, 120_000);

afterAll(() => vi.unstubAllGlobals());

// ---- Runs -------------------------------------------------------------------

interface RunSpec {
  commanderName: string;
  variant: string;
  overrides?: Partial<Customization>;
  /** Partner / Background / companion resolved by exact name (stress panel). */
  partnerName?: string;
  /** Per-row owned-collection toggle: uses __fixtures__/owned-collection.fixture.json
   *  when LIVE_GEN_COLLECTION is unset, so one spec file can mix collection and
   *  no-collection rows. */
  collection?: boolean;
  /** A theme to build with (stress/niche rows). */
  themeName?: string;
  themeSlug?: string;
  /** E574: several themes, in pick order (the first one shapes the deck). Wins
   *  over themeName/themeSlug when both are set. */
  themes?: Array<{ name: string; slug: string }>;
  /** E574 negative control: build with NO theme, then measure the deck against
   *  these themes' pages anyway, to see what an ignored theme scores. */
  measureAgainst?: Array<{ name: string; slug: string }>;
  /** The row's correct outcome is a refusal: generation must throw an error
   *  whose first line contains this text (an impossible filter, an illegal
   *  commander). Building a deck anyway is then a HARD violation. */
  expectedError?: string;
  /** W/U/B/R/G for a choose-a-color commander (The Prismatic Piper, Clara
   *  Oswald, Faceless One). The app will not build until one is chosen and
   *  then stamps it onto the card (withChosenColor), so the harness does the
   *  same and refuses a chooser row without one. */
  chosenColor?: string;
  /** E1005: build-from-deck picks (must-includes the app seeds from an existing
   *  deck). The harness has no user lists, so this is how a row asks for a
   *  must-include that is not in `overrides.mustIncludeCards`. */
  optimizeDeckCards?: string[];
  /** E1005: free copies per card name ('available' strategy), e.g. the basics a
   *  player has on hand. Absent = the harness passes none, as before. */
  availableCounts?: Record<string, number>;
  /** E1141 stress matrix: the abstract pairwise row this row builds. */
  matrixRow?: string;
  /** 'Skip my cards': the collection fixture's cards are the ones to skip. */
  excludeOwned?: boolean;
  /** 'available': this many free copies of every card in the collection fixture. */
  availableCopies?: number;
  /** E1141 stress matrix: the pair's color identity the row's card lists assume
   *  (WUBRG letters); a mismatch with Scryfall fails the row. */
  expectedIdentity?: string;
}

/** A row's themes in pick order: `themes`, else the single themeName/themeSlug. */
function rowThemes(spec: RunSpec): Array<{ name: string; slug: string }> {
  if (spec.themes) return spec.themes;
  return spec.themeName && spec.themeSlug ? [{ name: spec.themeName, slug: spec.themeSlug }] : [];
}

/** E574: the measure for the dump, with the average-deck baseline it is judged by. */
function themeFidelityDump(deck: GeneratedDeck, themePages: readonly ThemePage[]) {
  const nonland = Object.entries(deck.categories).flatMap(([cat, cards]) =>
    cat === 'lands' ? [] : cards
  );
  const f = measureThemeFidelity(nonland, themePages);
  if (!f) return null;
  return {
    ...f,
    shortfall: f.averageShare === undefined ? null : f.averageShare - f.share,
    dataSource: deck.dataSource ?? null,
  };
}

const BASE_COMMANDERS = [
  "Atraxa, Praetors' Voice",
  'The Ur-Dragon',
  'Krenko, Mob Boss',
  'Talrand, Sky Summoner',
  'Meren of Clan Nel Toth',
  "Yuriko, the Tiger's Shadow",
  "Sythis, Harvest's Hand",
  'Isshin, Two Heavens as One',
  'Kozilek, the Great Distortion',
  'Lathril, Blade of the Elves',
];

const RUNS: RunSpec[] = [
  ...BASE_COMMANDERS.map((commanderName) => ({ commanderName, variant: 'base' })),
  { commanderName: 'Krenko, Mob Boss', variant: 'budget50', overrides: { deckBudget: 50 } },
  {
    commanderName: 'Meren of Clan Nel Toth',
    variant: 'budget100',
    overrides: { deckBudget: 100 },
  },
  {
    commanderName: "Atraxa, Praetors' Voice",
    variant: 'budget75',
    overrides: { deckBudget: 75 },
  },
  {
    commanderName: "Atraxa, Praetors' Voice",
    variant: 'bracket2',
    overrides: { targetBracket: 2 },
  },
  {
    commanderName: "Yuriko, the Tiger's Shadow",
    variant: 'bracket4',
    overrides: { targetBracket: 4 },
  },
];

/**
 * E221 NICHE PANEL — the panel that measures whether archetype tag-page
 * blending actually does anything.
 *
 * The standard RUNS panel above is the WRONG instrument for this mechanism,
 * twice over:
 *   1. Every commander on it has hundreds-to-thousands of EDHREC decks, so the
 *      blend weight floors at 0.35 and there's no thin pool to backfill.
 *   2. More fundamentally, it passes `selectedThemes: []` — no theme is ever
 *      selected, so the blend has no tag page to blend FROM and cannot fire at
 *      all. A flat result there is evidence of inapplicability, not safety.
 *
 * These pairs were chosen by QUERYING EDHREC for the real commander-theme deck
 * count (`/pages/commanders/{slug}/{theme}.json`, 2026-07-31) rather than
 * guessing which commanders are niche — the count is recorded per row so the
 * selection is auditable and re-checkable when the data shifts. They span
 * 7 → 159 decks, i.e. weight ~0.9 down to ~0.55.
 */
interface NicheSpec extends RunSpec {
  themeName: string;
  themeSlug: string;
  /** Stress-panel rows may carry a theme without a measured count. */
  /** EDHREC decks on this commander-theme page when the panel was fixed. */
  measuredDecks: number;
}

const NICHE_RUNS: NicheSpec[] = [
  {
    commanderName: 'Obeka, Brute Chronologist',
    variant: 'wheels',
    themeName: 'Wheels',
    themeSlug: 'wheels',
    measuredDecks: 7,
  },
  {
    commanderName: 'Obeka, Brute Chronologist',
    variant: 'sacrifice',
    themeName: 'Sacrifice',
    themeSlug: 'sacrifice',
    measuredDecks: 9,
  },
  {
    commanderName: 'Sefris of the Hidden Ways',
    variant: 'zombies',
    themeName: 'Zombies',
    themeSlug: 'zombies',
    measuredDecks: 14,
  },
  {
    commanderName: 'Gisa, Glorious Resurrector',
    variant: 'zombies',
    themeName: 'Zombies',
    themeSlug: 'zombies',
    measuredDecks: 29,
  },
  {
    commanderName: 'Gnostro, Voice of the Crags',
    variant: 'spellslinger',
    themeName: 'Spellslinger',
    themeSlug: 'spellslinger',
    measuredDecks: 39,
  },
  {
    commanderName: 'Sefris of the Hidden Ways',
    variant: 'mill',
    themeName: 'Mill',
    themeSlug: 'mill',
    measuredDecks: 47,
  },
  {
    commanderName: 'Sivitri, Dragon Master',
    variant: 'control',
    themeName: 'Control',
    themeSlug: 'control',
    measuredDecks: 71,
  },
  {
    // Just above the niche band on purpose: the weight is nearly floored here,
    // so this row is the control — a big blend effect on THIS deck would mean
    // the weight curve isn't doing its job.
    commanderName: 'Gisa, Glorious Resurrector',
    variant: 'aristocrats',
    themeName: 'Aristocrats',
    themeSlug: 'aristocrats',
    measuredDecks: 159,
  },
];

/**
 * E228 — the POPULAR-commander-WITH-a-theme panel. The third instrument, and
 * the one E221's default-on decision actually hinges on.
 *
 * NICHE_RUNS above proves the blend HELPS where the pool is thin. It cannot
 * prove the blend DOESN'T HURT everywhere else, and the standard RUNS panel
 * can't either — it passes `selectedThemes: []`, so the blend never fires and
 * a flat result there is evidence of inapplicability, not of safety. That left
 * the no-harm case with zero evidence.
 *
 * These are commanders whose theme page is far past the point where the blend
 * weight floors at 0.35 — yet the blend STILL injects up to 15/category + 15
 * synergy. That injection, into decks with no thin-data problem to solve, is
 * exactly the risk default-on would take on.
 *
 * Ship condition (spec 4.5): NEUTRAL across the board is the no-harm evidence
 * needed to flip. Movement here means the floor isn't low enough and default-on
 * is wrong — even though NICHE_RUNS still improves.
 *
 * Counts MEASURED against live EDHREC (`/pages/commanders/{slug}.json`,
 * `panels.taglinks[].count`) on 2026-08-07 — same method as NICHE_RUNS, so the
 * selection stays auditable and re-checkable as the data shifts. They span
 * 515 → 7030 decks: the whole floored band, against NICHE_RUNS' 7 → 159.
 *
 * NB the spec sketched "Atraxa x Superfriends"; EDHREC has no `superfriends`
 * slug — the real tag for that page is `planeswalkers` (2519 decks).
 */
const POPULAR_THEMED_RUNS: NicheSpec[] = [
  {
    commanderName: 'Edgar Markov',
    variant: 'vampires',
    themeName: 'Vampires',
    themeSlug: 'vampires',
    measuredDecks: 7030,
  },
  {
    commanderName: 'Krenko, Mob Boss',
    variant: 'goblins',
    themeName: 'Goblins',
    themeSlug: 'goblins',
    measuredDecks: 6213,
  },
  {
    commanderName: 'Yuriko, the Tiger’s Shadow',
    variant: 'ninjutsu',
    themeName: 'Ninjutsu',
    themeSlug: 'ninjutsu',
    measuredDecks: 5324,
  },
  {
    commanderName: 'Sythis, Harvest’s Hand',
    variant: 'enchantress',
    themeName: 'Enchantress',
    themeSlug: 'enchantress',
    measuredDecks: 2710,
  },
  {
    commanderName: 'Meren of Clan Nel Toth',
    variant: 'aristocrats',
    themeName: 'Aristocrats',
    themeSlug: 'aristocrats',
    measuredDecks: 2591,
  },
  {
    commanderName: 'Atraxa, Praetors’ Voice',
    variant: 'planeswalkers',
    themeName: 'Planeswalkers',
    themeSlug: 'planeswalkers',
    measuredDecks: 2519,
  },
  {
    commanderName: 'Muldrotha, the Gravetide',
    variant: 'reanimator',
    themeName: 'Reanimator',
    themeSlug: 'reanimator',
    measuredDecks: 1398,
  },
  {
    // The boundary control, mirroring NICHE_RUNS' 159-deck row at the opposite
    // end: just past n>=500, so the weight is floored but the pool is the
    // thinnest here. If any row is going to move, it is this one — and if ONLY
    // this one moves, the floor is doing its job.
    commanderName: 'Lathril, Blade of the Elves',
    variant: 'plus-1-plus-1-counters',
    themeName: '+1/+1 Counters',
    themeSlug: 'plus-1-plus-1-counters',
    measuredDecks: 515,
  },
];

/**
 * LIVE_GEN_PANEL swaps the panel: `niche` = E221's thin-pool panel,
 * `popular` = E228's floored-weight no-harm panel, `stress` = the committed
 * 100-row settings stress panel (E508), unset = the standard runs.
 */
// LIVE_GEN_SPEC=<file.json>: an arbitrary panel — a JSON array of RunSpec rows
// ({commanderName, variant, overrides?, partnerName?, themeName?+themeSlug?,
// collection?, expectedError?}). Wins over LIVE_GEN_PANEL.
function stressPanel(): RunSpec[] {
  return JSON.parse(
    readFileSync(resolve(here, '__fixtures__', 'stress-panel.json'), 'utf8')
  ) as RunSpec[];
}
// E574: LIVE_GEN_PANEL=theme runs the committed theme-fidelity panel: tribal and
// mechanic themes on well-known commanders, including the two-theme Rin and
// Seri rows. Its on-theme shares are the baseline deckInvariants' SOFT
// `theme-fidelity` check is judged against (see themeFidelity.ts).
function themePanel(): RunSpec[] {
  return JSON.parse(
    readFileSync(resolve(here, '__fixtures__', 'theme-panel.json'), 'utf8')
  ) as RunSpec[];
}
// E1141: LIVE_GEN_PANEL=matrix is the live stress matrix: the pairwise covering
// array plus LIVE_GEN_MATRIX_FUZZ_ROWS (default 44) fuzz rows from
// LIVE_GEN_MATRIX_FUZZ_SEED, on real commanders (liveStressMatrix.ts). Run it
// through scripts/live-matrix.mjs, which shards it and keeps the findings.
function matrixPanel(): RunSpec[] {
  return liveMatrixSpecs(
    Number(process.env.LIVE_GEN_MATRIX_FUZZ_SEED ?? DEFAULT_FUZZ_SEED),
    Number(process.env.LIVE_GEN_MATRIX_FUZZ_ROWS ?? DEFAULT_FUZZ_ROWS)
  );
}
const FULL_PANEL: RunSpec[] = process.env.LIVE_GEN_SPEC
  ? (JSON.parse(readFileSync(resolve(process.env.LIVE_GEN_SPEC), 'utf8')) as RunSpec[])
  : process.env.LIVE_GEN_PANEL === 'niche'
    ? NICHE_RUNS
    : process.env.LIVE_GEN_PANEL === 'popular'
      ? POPULAR_THEMED_RUNS
      : process.env.LIVE_GEN_PANEL === 'stress'
        ? stressPanel()
        : process.env.LIVE_GEN_PANEL === 'theme'
          ? themePanel()
          : process.env.LIVE_GEN_PANEL === 'matrix'
            ? matrixPanel()
            : RUNS;

// E1141: LIVE_GEN_EMIT=<file> writes the selected panel's rows (after
// LIVE_GEN_SHARD and LIVE_GEN_ONLY) as LIVE_GEN_SPEC JSON and builds nothing.
// scripts/live-matrix.mjs plans a matrix run this way, then runs every shard
// from that one file, so a resumed run builds exactly the rows it planned.
const EMIT_PATH = process.env.LIVE_GEN_EMIT;
// E1141: LIVE_GEN_WARM=1 fetches the pages and cards each row reads
// (liveGenWarm.ts) into LIVE_GEN_HTTP_CACHE and builds nothing.
const WARM = process.env.LIVE_GEN_WARM === '1';
if (WARM && !HTTP_CACHE_DIR) throw new Error('LIVE_GEN_WARM=1 needs LIVE_GEN_HTTP_CACHE=<dir>');

// LIVE_GEN_SHARD=k/n: keep the rows whose panel index is k mod n. The nightly
// workflow rotates k by day so every stress row runs at least once per n
// nights without any one night paying for all of them. A malformed value
// throws rather than silently running the whole panel.
function shardOf(panel: RunSpec[], raw: string | undefined): RunSpec[] {
  if (!raw) return panel;
  const m = /^(\d+)\/(\d+)$/.exec(raw.trim());
  if (!m || Number(m[2]) < 1 || Number(m[1]) >= Number(m[2])) {
    throw new Error(`LIVE_GEN_SHARD must be "k/n" with 0 <= k < n, got "${raw}"`);
  }
  const [k, n] = [Number(m[1]), Number(m[2])];
  return panel.filter((_, i) => i % n === k);
}
const PANEL: RunSpec[] = shardOf(FULL_PANEL, process.env.LIVE_GEN_SHARD);

function slugify(name: string, variant: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return variant === 'base' ? base : `${base}-${variant}`;
}

// ---- Projection --------------------------------------------------------------

function oracleTextOf(card: ScryfallCard): string {
  if (card.oracle_text) return card.oracle_text;
  if (card.card_faces?.length) {
    return card.card_faces
      .map((f) => f.oracle_text ?? '')
      .filter(Boolean)
      .join(' // ');
  }
  return '';
}

function projectCard(card: ScryfallCard, deck: GeneratedDeck) {
  return {
    name: card.name,
    mana_cost: card.mana_cost ?? null,
    cmc: card.cmc,
    type_line: card.type_line,
    color_identity: card.color_identity,
    rarity: card.rarity,
    set: card.set,
    games: card.games ?? null,
    legalities: {
      commander: card.legalities?.commander ?? null,
      paupercommander: card.legalities?.paupercommander ?? null,
      brawl: card.legalities?.brawl ?? null,
    },
    price_usd: getCardPrice(card, 'USD'),
    price_eur: getCardPrice(card, 'EUR'),
    oracle_text_snippet: oracleTextOf(card).slice(0, 140),
    edhrec_inclusion: deck.cardInclusionMap?.[card.name] ?? null,
    // `role` is any role the card's text supports (validateCardRole joins
    // every face); `countedRole` is the ONE role roleCounts counts it under
    // (countedRoleOf: front face, never a land). Read countedRole to check a
    // roleCounts number.
    role: validateCardRole(card),
    countedRole: countedRoleOf(card),
    tags: getCardTags(card.name),
  };
}

function totalPriceUsd(deck: GeneratedDeck): number {
  let total = 0;
  for (const cards of Object.values(deck.categories)) {
    for (const card of cards) {
      const p = getCardPrice(card, 'USD');
      if (p) total += parseFloat(p);
    }
  }
  return Math.round(total * 100) / 100;
}

// E78 item 6: this dump previously labeled these two sub-fields "inclusion"/
// "relevancy" — easy to misread as one normalized scale when scanning raw
// JSON. They're deliberately different scales with no production UI
// consumer (neither cardInclusionMap nor cardRelevancyMap is rendered
// anywhere in the app today — verified by exhaustive grep): EDHREC inclusion
// is a bounded 0-100 percentage; the relevancy score is an unbounded
// composite (synergy + role-deficit + curve/type fit + combo boosts, often
// several hundred) used only for internal re-ranking. Renamed so a future
// critic reading this dump can't mistake one for a normalized version of
// the other.
function buildCardRelevancy(
  deck: GeneratedDeck
): Record<string, { edhrecInclusionPct?: number; synergyScoreRaw?: number }> {
  const names = new Set([
    ...Object.keys(deck.cardInclusionMap ?? {}),
    ...Object.keys(deck.cardRelevancyMap ?? {}),
  ]);
  const out: Record<string, { edhrecInclusionPct?: number; synergyScoreRaw?: number }> = {};
  for (const name of names) {
    out[name] = {
      edhrecInclusionPct: deck.cardInclusionMap?.[name],
      synergyScoreRaw: deck.cardRelevancyMap?.[name],
    };
  }
  return out;
}

/** The late passes' swap lists, each entry a {cut, added} pair. */
const SWAP_LISTS = [
  'budgetRepairs',
  'surplusConversions',
  'coherenceRepairs',
  'wholeDeckSearchSwaps',
] as const;

/**
 * EDHREC inclusion on the commander's page for every card a late pass cut or
 * added. cardRelevancy covers the final deck, so a cut card's inclusion was
 * missing for 71% of swaps, and a staple a late pass threw away (Counterspell
 * 79% for Primal Amulet's budget) only showed up when a gate critic noticed.
 * staple-loss.py reads this. Page-less cards (budget pool, Scryfall fill) stay out.
 */
function swapInclusion(
  report: Record<string, unknown>,
  page: Map<string, number>
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const key of SWAP_LISTS) {
    const rows = report[key];
    if (!Array.isArray(rows)) continue;
    for (const row of rows as { cut?: string; added?: string }[]) {
      for (const name of [row.cut, row.added]) {
        const pct = name ? (page.get(name) ?? page.get(frontFaceName(name))) : undefined;
        if (name && pct !== undefined) out[name] = Math.round(pct * 10) / 10;
      }
    }
  }
  return out;
}

/**
 * The price (in the build's currency) of every card a late pass cut or added, so
 * staple-loss.py can tell a careless trade (a staple given up to save cents) from
 * a cut the budget forces. A cut card has left the deck, so its price isn't in
 * the decklist; this reads the same card cache the generation used.
 */
async function swapPrices(
  report: Record<string, unknown>,
  currency: 'USD' | 'EUR'
): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const key of SWAP_LISTS) {
    const rows = report[key];
    if (!Array.isArray(rows)) continue;
    for (const row of rows as { cut?: string; added?: string }[]) {
      for (const name of [row.cut, row.added]) {
        if (!name || name in out) continue;
        const card = await getCardByName(name).catch(() => null);
        const price = card ? parseFloat(getCardPrice(card, currency) ?? '') : NaN;
        if (Number.isFinite(price)) out[name] = price;
      }
    }
  }
  return out;
}

interface SummaryEntry {
  slug: string;
  commander: string;
  variant: string;
  totalCards?: number;
  lands?: number;
  avgCmc?: number;
  totalPriceUsd?: number;
  bracket?: { bracket: number; label: string } | null;
  deckGrade?: GeneratedDeck['deckGrade'] | null;
  deckScore?: number | null;
  generationSeconds?: number;
  /**
   * What this one generation cost Scryfall: requests sent, 429s eaten, ms
   * parked in the shared cooldown. `requests` is the figure that decides
   * whether card resolution should move onto the bulk dump we already ingest
   * nightly (`backend/src/scryfall-bulk.ts`) instead of the public API — a
   * generation still firing hundreds of requests for data sitting in our own
   * SQLite is the case for building that endpoint.
   *
   * NOTE: this panel runs in node, where `indexedDB` is undefined, so the
   * persistent card cache is a deliberate no-op here. These numbers measure the
   * limiter and the raw request volume, NOT the cache — cold-vs-warm cache
   * behavior can only be measured in a browser.
   */
  scryfall?: ScryfallStats;
  error?: string;
  /** E508: deckInvariants.ts over this deck (or its error), HARD first. */
  hard?: number;
  soft?: number;
  /** E1141: each violation's pin key (finding-key.ts), and whether its check is
   *  still BASELINING (out of the strict verdict). */
  violations?: Array<
    InvariantViolation & { fingerprint: string; key: string; baselining: boolean }
  >;
  /** E1141: the stress-matrix row, the data the deck was built from, and the
   *  network ledger that says whether that data was complete. */
  matrixRow?: string;
  dataSource?: string | null;
  network?: RowNetwork;
}

const summaries: SummaryEntry[] = [];

// LIVE_GEN_ONLY: comma-separated substrings to restrict the panel to a subset
// (e.g. LIVE_GEN_ONLY="atraxa,meren" for a fast bounded A/B). Matches against the
// slug and the commander name. Empty/unset → the full panel.
const ONLY = process.env.LIVE_GEN_ONLY?.split(',')
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);
const ACTIVE_RUNS =
  ONLY && ONLY.length > 0
    ? PANEL.filter((r) =>
        ONLY.some(
          (o) =>
            slugify(r.commanderName, r.variant).includes(o) ||
            r.commanderName.toLowerCase().includes(o)
        )
      )
    : PANEL;

if (EMIT_PATH) writeFileSync(resolve(EMIT_PATH), JSON.stringify(ACTIVE_RUNS, null, 2));

/** A warm-up row's budget, under the test timeout so a slow row is logged, not failed. */
const WARM_ROW_MS = 480_000;

describe.skipIf(!process.env.LIVE_GEN || !WARM || !!EMIT_PATH)('deckGenerator LIVE warm-up', () => {
  const warmed: Array<Record<string, unknown>> = [];
  it.each(ACTIVE_RUNS)(
    '$commanderName [$variant]',
    async (spec) => {
      const slug = slugify(spec.commanderName, spec.variant);
      NETWORK.take();
      let result: Record<string, unknown>;
      // The warm-up only saves the builds requests; a row that runs long is
      // logged and left for its build to fetch, never a failed step.
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        result = {
          ...(await Promise.race([
            warmRow({
              commanderName: spec.commanderName,
              partnerName: spec.partnerName,
              themes: rowThemes(spec),
              overrides: spec.overrides ?? {},
            }),
            new Promise<never>((_, reject) => {
              timer = setTimeout(
                () => reject(new Error(`warm-up row gave up after ${WARM_ROW_MS / 1000}s`)),
                WARM_ROW_MS
              );
            }),
          ])),
        };
      } catch (err) {
        result = { error: String(err) };
      } finally {
        clearTimeout(timer);
      }
      const entry = { slug, ...result, network: NETWORK.take() };
      console.log(`[deckGen-warm] ${JSON.stringify(entry)}`);
      warmed.push(entry);
    },
    600_000
  );
  it('writes warm.json', () => {
    writeFileSync(join(OUT_DIR, 'warm.json'), JSON.stringify(warmed, null, 2));
    expect(warmed.length).toBe(ACTIVE_RUNS.length);
  });
});

describe.skipIf(!process.env.LIVE_GEN || WARM || !!EMIT_PATH)('deckGenerator LIVE eval', () => {
  it.each(ACTIVE_RUNS)(
    '$commanderName [$variant]',
    async (spec) => {
      const slug = slugify(spec.commanderName, spec.variant);
      const entry: SummaryEntry = {
        slug,
        commander: spec.commanderName,
        variant: spec.variant,
        ...(spec.matrixRow ? { matrixRow: spec.matrixRow } : {}),
      };
      const t0 = Date.now();
      let deckViolations: InvariantViolation[] = [];
      // Every card name the row could mention, blanked in the coarse key
      // (finding-key.ts coarseFindingKey): the commanders, the row's lists, the deck.
      const rowNames = new Set<string>(
        [
          spec.commanderName,
          spec.partnerName,
          ...(spec.overrides?.mustIncludeCards ?? []),
          ...(spec.overrides?.bannedCards ?? []),
          ...(spec.overrides?.lockedCards ?? []),
          ...(spec.overrides?.buildAroundCards ?? []),
          ...(spec.overrides?.tempBannedCards ?? []),
          ...(spec.overrides?.tempMustIncludeCards ?? []),
          ...(spec.overrides?.banLists ?? []).flatMap((l) => l.cards),
        ].filter((n): n is string => !!n)
      );
      REPLAY_MISSES.take();
      NETWORK.take();
      try {
        clearGenerationCache();
        resetScryfallStats();
        let commander = await getCardByName(spec.commanderName);
        if (!commander)
          throw new Error(`getCardByName returned nothing for "${spec.commanderName}"`);
        let partnerCommander = spec.partnerName ? await getCardByName(spec.partnerName) : null;
        if (spec.partnerName && !partnerCommander)
          throw new Error(`getCardByName returned nothing for partner "${spec.partnerName}"`);
        // A choose-a-color commander has an empty Scryfall identity; the app
        // blocks the build until a color is picked and stamps it on the card
        // (DeckGeneratePage's colorReady + the store's setChosenColor).
        if (choosesColorBeforeGame(commander) || choosesColorBeforeGame(partnerCommander)) {
          if (!spec.chosenColor) {
            throw new Error(
              `row needs chosenColor: ${spec.commanderName} chooses a color, and the app won't build without one`
            );
          }
          if (choosesColorBeforeGame(commander))
            commander = withChosenColor(commander, spec.chosenColor);
          if (partnerCommander && choosesColorBeforeGame(partnerCommander))
            partnerCommander = withChosenColor(partnerCommander, spec.chosenColor);
        }
        const colorIdentity = [
          ...new Set([...commander.color_identity, ...(partnerCommander?.color_identity ?? [])]),
        ];
        // E1141: the matrix picks its card lists (the off-color must-include)
        // from a hand-kept identity table; a wrong entry would test nothing.
        if (spec.expectedIdentity !== undefined) {
          const order = 'WUBRG';
          const norm = (ci: string[]) =>
            [...ci].sort((a, b) => order.indexOf(a) - order.indexOf(b)).join('');
          if (norm(colorIdentity) !== norm([...spec.expectedIdentity])) {
            throw new Error(
              `matrix identity table is wrong: ${spec.commanderName}${spec.partnerName ? ` + ${spec.partnerName}` : ''} ` +
                `is "${norm(colorIdentity)}" on Scryfall, the table says "${spec.expectedIdentity}" (liveStressMatrix.ts IDENTITY)`
            );
          }
        }
        const custom = customization(spec.overrides);
        // Start from the land count the APP builds with. use-deck-generation
        // pre-fills the land sliders from the commander's EDHREC averages the
        // moment one is picked, so an in-app build almost never reaches the
        // generator at the 37/15 defaults (the Karsten auto-tune keys off
        // those). This harness used to run at 37/15 and so measured a land
        // path users never get; a blind 15-deck review on 2026-09-24 then
        // preferred the app's EDHREC counts 13 to 2. Mirrors the effect
        // exactly: a partner pair reads the pair's page (E389), and a row's own
        // explicit land override wins. LIVE_GEN_APP_LANDS=0 restores the 37/15 path.
        if (
          process.env.LIVE_GEN_APP_LANDS !== '0' &&
          spec.overrides?.landCount === undefined &&
          spec.overrides?.nonBasicLandCount === undefined
        ) {
          const data = await (
            partnerCommander
              ? fetchPartnerCommanderData(commander.name, partnerCommander.name)
              : fetchCommanderData(commander.name)
          ).catch(() => null);
          if (data) {
            custom.landCount = data.stats.landDistribution?.total ?? 37;
            custom.nonBasicLandCount = data.stats.landDistribution?.nonbasic ?? 15;
          }
        }
        const fixture = !COLLECTION_NAMES && spec.collection ? fixtureCollection() : undefined;
        // E1141: 'Skip my cards' and 'available' rows read the fixture too.
        const excludedOwnedNames = spec.excludeOwned ? fixtureCollection().names : undefined;
        const collectionNames = COLLECTION_NAMES ?? fixture?.names;
        // E1118: a row with no collection builds as the app does when "Cards
        // from" is untouched: the store's default strategy, no collection.
        // The harness ran these rows at 'full', so its panels never saw a
        // default build seat no basic lands.
        if (
          !collectionNames &&
          !COLLECTION_STRATEGY &&
          spec.overrides?.collectionStrategy === undefined
        )
          custom.collectionStrategy = defaultCustomization.collectionStrategy;
        const ctx: GenerationContext = {
          commander,
          partnerCommander,
          colorIdentity,
          customization: custom,
          // Niche-panel rows carry a real EDHREC theme (source 'edhrec' + slug
          // is what state.ts requires to populate selectedThemesWithSlugs);
          // the standard panel stays theme-less exactly as before.
          selectedThemes: rowThemes(spec).map((t) => ({
            name: t.name,
            slug: t.slug,
            source: 'edhrec' as const,
            isSelected: true,
          })),
          collectionNames,
          collectionPool: fixture ? fixture.pool : collectionNames ? COLLECTION_POOL : undefined,
          optimizeDeckCards: spec.optimizeDeckCards,
          collectionAvailableCounts: spec.availableCounts
            ? new Map(Object.entries(spec.availableCounts))
            : spec.availableCopies && collectionNames
              ? new Map([...collectionNames].map((n) => [n, spec.availableCopies!]))
              : undefined,
          excludedOwnedNames,
          // E638: the search ends on its evaluation cap, not the machine's clock,
          // so two runs of one commit build the same deck (liveGenSearch.ts).
          searchTimeBudgetMs: liveSearchBudgetMs(process.env),
        };

        (globalThis as SearchTraceHolder).__searchTrace = null;
        (globalThis as SeedWorkHolder).__seedWork = null;
        resetPhaseTrace();
        let deck = await generateDeck(ctx);
        let built = custom;
        if (PERTURB.kind === 'demote') {
          // E1116: the dump is a take on the build above, traced on its own,
          // and its report reads the customization that carried the take.
          const lands = deck.categories.lands.filter((c) => !c.type_line.includes('Basic'));
          built = {
            ...custom,
            tempDemotedCards: takeListOf(deck),
            tempTakeLands: lands.map((c) => c.name),
          };
          (globalThis as SearchTraceHolder).__searchTrace = null;
          (globalThis as SeedWorkHolder).__seedWork = null;
          resetPhaseTrace();
          deck = await generateDeck({ ...ctx, customization: built });
        }
        const buildReport = assembleBuildReport({
          generated: deck,
          customization: built,
          collectionNames: collectionNames ?? new Set(),
        });

        const decklist: Record<string, ReturnType<typeof projectCard>[]> = {};
        for (const [cat, cards] of Object.entries(deck.categories)) {
          decklist[cat] = cards.map((c) => projectCard(c, deck));
        }

        // E130: role truth by NAME. Decklist buckets are TYPE-routed
        // (routeCardByType — a creature wipe sits in `creatures`), so a bucket
        // like boardWipes can be empty while the deck has wipes; two iter-19
        // blind critics misread exactly that as "zero board wipes". This is
        // roleCounts with names: the same countedRoleOf computeRoleCounts
        // uses, over the same nonland buckets (it read validateCardRole until
        // E508, which joins every face and so disagreed on transforming DFCs).
        const roleCardNames: Record<string, string[]> = {};
        for (const [cat, cards] of Object.entries(decklist)) {
          if (cat === 'lands') continue;
          for (const c of cards) {
            if (!c.countedRole) continue;
            (roleCardNames[c.countedRole] ??= []).push(c.name);
          }
        }

        // E508: the committed invariant checker over the real deck, with the
        // name-lookup evidence recorded at the fetch boundary.
        // E574: the themes' pages and average decks, read once for the
        // invariant and the dump.
        const themePages = await loadThemePages({
          themes: [
            ...(ctx.selectedThemes ?? []),
            ...(spec.measureAgainst ?? []).map((t) => ({
              ...t,
              source: 'edhrec' as const,
              isSelected: true,
            })),
          ],
          commanderName: commander.name,
          partnerName: partnerCommander?.name,
          budgetOption: custom.budgetOption !== 'any' ? custom.budgetOption : undefined,
          targetBracket:
            deck.dataSource === 'theme+bracket' || spec.measureAgainst
              ? custom.targetBracket
              : undefined,
          withAverageDeck: true,
        });
        for (const cards of Object.values(deck.categories))
          for (const c of cards) rowNames.add(c.name);
        deckViolations = [
          ...checkDeckInvariants(deck, {
            ...ctx,
            themePages,
            askedForNames: ctx.optimizeDeckCards,
            nameResolutions: [...NAME_RESOLUTIONS.values()],
            requestedNames: await requestedPoolNames(spec, commander, partnerCommander, custom),
          }),
          // The save gate the app runs on a generated deck: one it would refuse is HARD.
          ...appGateViolations(deck, custom),
        ];

        // Every string field on the deck whose key ends in "Note" — dynamic
        // so a newly added disclosure automatically shows up in future scans
        // instead of this dump silently missing it (it used to hardcode just
        // liftPicksNote/generationRelaxedNote below).
        const allNotes: Record<string, string> = {};
        for (const [key, value] of Object.entries(deck)) {
          if (key.endsWith('Note') && typeof value === 'string') {
            allNotes[key] = value;
          }
        }

        // E575: the theme page this row selected and the base page, so a scan
        // can compute the theme's deck count, row count and on-theme share.
        const pageNames = (d: {
          cardlists: { allNonLand: { name: string; synergy?: number; inclusion: number }[] };
        }) => d.cardlists.allNonLand.map((c) => ({ n: c.name, s: c.synergy ?? 0, i: c.inclusion }));
        const themeProbe = spec.themeSlug
          ? await (
              partnerCommander
                ? fetchPartnerThemeData(commander.name, partnerCommander.name, spec.themeSlug)
                : fetchCommanderThemeData(commander.name, spec.themeSlug)
            )
              .then((d) => ({ numDecks: d.stats.numDecks, rows: pageNames(d) }))
              .catch((e) => ({ error: String(e) }))
          : null;
        const baseProbe = spec.themeSlug
          ? await (
              partnerCommander
                ? fetchPartnerCommanderData(commander.name, partnerCommander.name)
                : fetchCommanderData(commander.name)
            )
              .then((d) => ({ numDecks: d.stats.numDecks, rows: pageNames(d) }))
              .catch((e) => ({ error: String(e) }))
          : null;
        const output = {
          dataSource: deck.dataSource ?? null,
          themeProbe,
          baseProbe,
          commander: spec.commanderName,
          variant: spec.variant,
          matrixRow: spec.matrixRow ?? null,
          partner: partnerCommander?.name ?? null,
          colorIdentity,
          // The effective settings this deck was built under — the scanner's
          // per-deck contract (budget, must-includes, rarity cap, ...).
          customization: custom,
          collectionSize: collectionNames?.size ?? 0,
          decklist,
          stats: {
            totalCards: deck.stats.totalCards,
            manaCurve: deck.stats.manaCurve,
            typeDistribution: deck.stats.typeDistribution,
            colorDistribution: deck.stats.colorDistribution,
            averageCmc: deck.stats.averageCmc,
            totalPriceUsd: totalPriceUsd(deck),
          },
          roleCounts: deck.roleCounts ?? null,
          roleCardNames,
          roleTargets: deck.roleTargets ?? null,
          roleTargetBreakdown: deck.roleTargetBreakdown ?? null,
          bracketEstimation: deck.bracketEstimation ?? null,
          deckGrade: deck.deckGrade ?? null,
          deckScore: deck.deckScore ?? null,
          detectedArchetype: deck.detectedArchetype ?? null,
          detectedPacing: deck.detectedPacing ?? null,
          manabase: deck.manabase ?? null,
          gapAnalysis: deck.gapAnalysis ?? null,
          detectedCombos: deck.detectedCombos ?? null,
          packagePicks: deck.packagePicks ?? null,
          liftPicksNote: deck.liftPicksNote ?? null,
          generationRelaxedNote: deck.generationRelaxedNote ?? null,
          allNotes,
          buildReport,
          perturbation: PERTURB,
          searchTrace: (globalThis as SearchTraceHolder).__searchTrace ?? null,
          phaseTrace: readPhaseTrace(),
          seedWork: (globalThis as SeedWorkHolder).__seedWork ?? null,
          themeFidelity: themeFidelityDump(deck, themePages),
          cardRelevancy: buildCardRelevancy(deck),
          swapInclusion: swapInclusion(
            buildReport as unknown as Record<string, unknown>,
            await pageInclusion(commander, partnerCommander)
          ),
          // On a total budget the fair bar is what budget decks play: Enchantress's
          // Presence is in 76% of Sythis budget decks, Kiora of Fire and Ashes in 0.8%
          // of Ur-Dragon ones, and budget repair traded the first for a 15% card.
          swapInclusionBudget: custom.deckBudget
            ? swapInclusion(
                buildReport as unknown as Record<string, unknown>,
                await pageInclusion(commander, partnerCommander, 'budget')
              )
            : undefined,
          swapPrices: custom.deckBudget
            ? await swapPrices(
                buildReport as unknown as Record<string, unknown>,
                custom.currency ?? 'USD'
              )
            : undefined,
          invariants: {
            hard: hardViolations(deckViolations).length,
            soft: deckViolations.length - hardViolations(deckViolations).length,
            violations: deckViolations,
          },
        };

        writeFileSync(join(OUT_DIR, `${slug}.json`), JSON.stringify(output, null, 2));

        entry.totalCards = deck.stats.totalCards;
        entry.lands = deck.categories.lands.length;
        entry.avgCmc = deck.stats.averageCmc;
        entry.totalPriceUsd = output.stats.totalPriceUsd;
        entry.bracket = deck.bracketEstimation
          ? { bracket: deck.bracketEstimation.bracket, label: deck.bracketEstimation.label }
          : null;
        entry.deckGrade = deck.deckGrade ?? null;
        entry.deckScore = deck.deckScore ?? null;
        entry.dataSource = deck.dataSource ?? null;
      } catch (err) {
        entry.error = err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err);
        // The summary links every finding to its dump: a build that threw gets
        // one too, with the row and the error, so the link is never dead.
        const dumpFile = join(OUT_DIR, `${slug}.json`);
        if (!existsSync(dumpFile)) {
          writeFileSync(
            dumpFile,
            JSON.stringify({ commander: spec.commanderName, spec, error: entry.error }, null, 2)
          );
        }
        console.error(`[deckGen-live] FAILED ${spec.commanderName} [${spec.variant}]:`, err);
      } finally {
        entry.generationSeconds = Math.round((Date.now() - t0) / 100) / 10;
        entry.scryfall = getScryfallStats();
        console.log(
          `[deckGen-live] ${slug}: ${entry.scryfall.requests} scryfall requests, ` +
            `${entry.scryfall.throttled} × 429, ${entry.scryfall.cooldownMs}ms parked`
        );
        const violations = [
          ...deckViolations,
          ...REPLAY_MISSES.take(),
          ...checkGenerationOutcome({
            error: entry.error,
            generationSeconds: entry.generationSeconds,
            expectedError: spec.expectedError,
          }),
        ].sort((a, b) => (a.level === b.level ? 0 : a.level === 'HARD' ? -1 : 1));
        entry.hard = hardViolations(violations).length;
        entry.soft = violations.length - entry.hard;
        // fingerprint: the exact pin key (an `errors` one is coarse, since an
        // error message carries URLs and names). key: the coarse key the
        // matrix groups and diffs by, stable when live data moves the names.
        entry.violations = violations.map((v) => ({
          ...v,
          fingerprint: v.check === 'errors' ? coarseFindingKey(v, rowNames) : findingKey(v),
          key: coarseFindingKey(v, rowNames),
          baselining: BASELINING_CHECKS.has(v.check),
        }));
        entry.network = NETWORK.take();
        if (entry.hard > 0) {
          console.log(
            `[deckGen-live] ${slug} HARD:\n${formatViolations(hardViolations(violations))}`
          );
        }
        summaries.push(entry);
      }
      // Never fail the run over one bad commander — the point is the dump,
      // errors are captured in summary.json instead. LIVE_GEN_STRICT fails
      // the summary step below, once every row has run.
      expect(true).toBe(true);
    },
    600_000
  );

  it('writes summary.json after all runs', () => {
    // Depends on it.each above having populated `summaries` — vitest runs
    // its within a describe block in declaration order.
    writeFileSync(join(OUT_DIR, 'summary.json'), JSON.stringify(summaries, null, 2));

    // Panel-wide Scryfall cost, printed so an A/B is readable without opening
    // summary.json. Per-deck averages are what to compare across branches.
    const totals = summaries.reduce(
      (acc, s) => ({
        requests: acc.requests + (s.scryfall?.requests ?? 0),
        throttled: acc.throttled + (s.scryfall?.throttled ?? 0),
        gaveUp: acc.gaveUp + (s.scryfall?.gaveUp ?? 0),
        cooldownMs: acc.cooldownMs + (s.scryfall?.cooldownMs ?? 0),
      }),
      { requests: 0, throttled: 0, gaveUp: 0, cooldownMs: 0 }
    );
    const perDeck = summaries.length > 0 ? Math.round(totals.requests / summaries.length) : 0;
    console.log(
      `[deckGen-live] SCRYFALL TOTAL over ${summaries.length} decks: ` +
        `${totals.requests} requests (${perDeck}/deck), ${totals.throttled} × 429, ` +
        `${totals.gaveUp} gave up, ${Math.round(totals.cooldownMs / 1000)}s parked`
    );

    // E508: the invariant verdict, per check and per deck.
    const byCheck = new Map<string, { hard: number; soft: number }>();
    for (const s of summaries) {
      for (const x of s.violations ?? []) {
        const row = byCheck.get(x.check) ?? { hard: 0, soft: 0 };
        if (x.level === 'HARD') row.hard++;
        else row.soft++;
        byCheck.set(x.check, row);
      }
    }
    const hardLines = summaries.flatMap((s) =>
      hardViolations(s.violations ?? [])
        .filter((x) => !BASELINING_CHECKS.has(x.check))
        .map((x) => `${s.slug}: ${x.check}: ${x.detail}`)
    );
    const baselining = summaries.flatMap((s) =>
      hardViolations(s.violations ?? [])
        .filter((x) => BASELINING_CHECKS.has(x.check))
        .map((x) => `${s.slug}: ${x.check}: ${x.detail}`)
    );
    if (baselining.length > 0) {
      console.log(
        `[deckGen-live] BASELINING (not in the strict verdict): ${baselining.length} HARD\n` +
          baselining.join('\n')
      );
    }
    console.log(
      `[deckGen-live] INVARIANTS over ${summaries.length} decks: ` +
        `${hardLines.length} HARD, ` +
        `${summaries.reduce((n, s) => n + (s.soft ?? 0), 0)} SOFT` +
        [...byCheck]
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([check, n]) => `\n  ${check}: ${n.hard} HARD, ${n.soft} SOFT`)
          .join('')
    );

    expect(summaries.length).toBe(ACTIVE_RUNS.length);
    if (process.env.LIVE_GEN_STRICT === '1') {
      expect(hardLines.join('\n'), 'LIVE_GEN_STRICT: HARD invariant violations').toBe('');
    }
  });
});

/** The commander's EDHREC page (base, or the budget page) as name -> inclusion;
 *  empty when it can't be read. */
async function pageInclusion(
  commander: ScryfallCard,
  partner: ScryfallCard | null,
  budgetOption?: 'budget'
): Promise<Map<string, number>> {
  try {
    const data = partner
      ? await fetchPartnerCommanderData(commander.name, partner.name, budgetOption)
      : await fetchCommanderData(commander.name, budgetOption);
    return new Map(
      [...data.cardlists.allNonLand, ...data.cardlists.lands].map((c) => [c.name, c.inclusion])
    );
  } catch {
    return new Map();
  }
}

/**
 * Every name the generator could have asked Scryfall for by name on this row:
 * the EDHREC pages it read (base, the budget/bracket page, the theme page).
 * Feeds the SOFT impostor heuristic; the exact HARD check comes from
 * NAME_RESOLUTIONS. Scryfall-sourced modes (era, art, function, PDH) pick by
 * search, not by name, so they get none.
 */
async function requestedPoolNames(
  spec: RunSpec,
  commander: ScryfallCard,
  partner: ScryfallCard | null,
  custom: Customization
): Promise<string[] | undefined> {
  if ((custom.generationMode ?? 'edhrec') !== 'edhrec') return undefined;
  if (custom.mtgFormat === 'paupercommander') return undefined;
  const budget = custom.budgetOption !== 'any' ? custom.budgetOption : undefined;
  const bracket = custom.targetBracket !== 'all' ? custom.targetBracket : undefined;
  const page = (b?: typeof budget, t?: typeof bracket) =>
    partner
      ? fetchPartnerCommanderData(commander.name, partner.name, b, t)
      : fetchCommanderData(commander.name, b, t);
  const pages = [page()];
  if (budget || bracket) pages.push(page(budget, bracket));
  for (const theme of rowThemes(spec)) {
    pages.push(
      partner
        ? fetchPartnerThemeData(commander.name, partner.name, theme.slug, budget, bracket)
        : fetchCommanderThemeData(commander.name, theme.slug, budget, bracket)
    );
  }
  const names = new Set<string>();
  for (const result of await Promise.allSettled(pages)) {
    if (result.status !== 'fulfilled') continue;
    for (const c of [...result.value.cardlists.allNonLand, ...result.value.cardlists.lands]) {
      names.add(c.name);
    }
  }
  return names.size > 0 ? [...names] : undefined;
}
