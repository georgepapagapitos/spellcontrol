import { authedFetch, handleResponse } from '@/lib/api/fetch-utils';
import { ownerHeaders } from '@/lib/sync/owner-header';
import { readNdjson } from '@/lib/api/ndjson';
import type { AiPriceCurrency, AiScope } from './ai-scope';
import type { DeckAnalysisResult } from '@/lib/deck-analysis/deck-analysis';
import type { ScryfallCard } from '@/deck-builder/types';
import { analyzeDeckSynergy } from '@/deck-builder/services/synergy/deckSynergy';
import { planJobServed, readDeckLandPlan } from '@/deck-builder/services/deckBuilder/landPlan';
import { getFrontFaceTypeLine } from '@/deck-builder/services/scryfall/client';
import type { CardLike } from '@/deck-builder/services/synergy/text';

/**
 * Client for the opt-in AI deck review (T96 "Read the deck"). Consent and
 * quota are enforced server-side; this module only assembles payloads and
 * reads state. A 404 from any endpoint means the feature is not configured
 * on the backend at all — callers render nothing.
 */

export interface AiStatus {
  optIn: boolean;
  used: number;
  limit: number;
}

export interface DeckReviewResult {
  content: string;
  cached: boolean;
  model: string;
  usage: { inputTokens: number; outputTokens: number };
  /**
   * Cards the review looked up while writing — the ones it is recommending.
   * Chips are matched against the decklist, and a recommended card is by
   * definition NOT in the decklist, so without this the cards the reading is
   * actually telling you to add are the only ones you cannot tap. Absent on
   * readings stored before the server sent it: chip the deck alone then,
   * rather than reading absence as "it looked nothing up".
   */
  fetched?: string[];
  /** When the reading was written, on the server clock (epoch ms). */
  createdAt?: number;
}

/**
 * Exactly the fields `backend/src/ai/deck-review.ts`'s `renderAnalysis` reads
 * off `DeckAnalysisResult`, plus the optional bracket target/estimate (also
 * read there). Everything else — role ranges/status/message/contributingSlotIds,
 * curve verdict/message/peak, colorIdentity, taggerReady, sizeDelta — is
 * server-discarded, so it never leaves the browser. `roles[].contributingSlotIds`
 * was the worst offender: several KB of `slot_<uuid>` strings per request, and
 * (since the whole analysis object is the cache key) cosmetic slot-id churn was
 * silently invalidating cached reviews.
 */
export interface AiAnalysisPayload {
  totalNonCommander: number;
  types: {
    lands: number;
    creatures: number;
    instants: number;
    sorceries: number;
    artifacts: number;
    enchantments: number;
    planeswalkers: number;
    battles: number;
  };
  curve: {
    averageCmc: number;
    buckets: { cmc: number; count: number }[];
  };
  roles: { label: string; count: number }[];
  /** Omitted entirely when both are absent. */
  bracket?: { target: number | null; estimate: number | null };
  /**
   * The deck's producer/payoff engines, counted from card text by the synergy
   * classifier (T112 part 2) — the inventory the review used to take itself
   * from memory and get wrong. Names are sorted and capped so the payload
   * (and the cache key it hashes into) is stable across re-renders.
   */
  engines?: { label: string; sources: string[]; payoffs: string[] }[];
  /**
   * Refine only: the lands doing the deck's own job (landPlan.ts), which the
   * server refuses to cut, as the Coach's cut lanes do (E1031). The prompt
   * never reads it, so it is sent only when non-empty and other decks' cache
   * keys stay put.
   */
  planLands?: string[];
}

const ENGINE_MAX_AXES = 6;
const ENGINE_MAX_NAMES = 15;

/**
 * The engine inventory for the AI payload — see `AiAnalysisPayload.engines`.
 *
 * Only axes the deck is INVESTED in (deckSynergy's own bar: enough cards AND
 * both halves present). Measured live, the model picks the most lopsided line
 * it is shown as the weakness, and a half-empty axis is classifier noise more
 * often than a finding — "Lifegain: 8 sources · 0 payoffs" on a Mr. House
 * deck was Blood Artist and Zulaport Cutthroat's incidental "you gain 1 life",
 * and both prompt arms wrote a dead-lifegain-engine review off it.
 */
export function buildEngineInventory(cards: CardLike[]): AiAnalysisPayload['engines'] {
  const names = (rows: { name: string }[]) =>
    [...new Set(rows.map((r) => r.name))].sort().slice(0, ENGINE_MAX_NAMES);
  const synergy = analyzeDeckSynergy(cards);
  const invested = new Set(synergy.invested);
  return synergy.axes
    .filter((a) => invested.has(a.axis))
    .slice(0, ENGINE_MAX_AXES)
    .map((a) => ({ label: a.label, sources: names(a.producers), payoffs: names(a.payoffs) }));
}

/** The deck's lands that serve its plan (Evolving Wilds in a landfall deck), sorted. */
export function planLandNames(
  commanders: readonly ScryfallCard[],
  mainboard: readonly ScryfallCard[]
): string[] {
  const isLand = (c: ScryfallCard) => getFrontFaceTypeLine(c).includes('Land');
  const plan = readDeckLandPlan(
    mainboard.filter((c) => !isLand(c)),
    commanders
  );
  return [
    ...new Set(mainboard.filter((c) => isLand(c) && planJobServed(c, plan)).map((c) => c.name)),
  ].sort();
}

/** Project a full `DeckAnalysisResult` down to what the AI prompt reads. */
export function toAiAnalysis(
  analysis: DeckAnalysisResult,
  bracket?: { target: number | null; estimate: number | null },
  /** Commander(s) + mainboard, for the engine inventory. Omit to leave it out. */
  cards?: CardLike[]
): AiAnalysisPayload {
  const payload: AiAnalysisPayload = {
    totalNonCommander: analysis.totalNonCommander,
    types: {
      lands: analysis.types.lands,
      creatures: analysis.types.creatures,
      instants: analysis.types.instants,
      sorceries: analysis.types.sorceries,
      artifacts: analysis.types.artifacts,
      enchantments: analysis.types.enchantments,
      planeswalkers: analysis.types.planeswalkers,
      battles: analysis.types.battles,
    },
    curve: {
      // E1078: the prompt keeps the average of the capped, rounded buckets it
      // always got (promptAverageCmc), though the screens read the uncapped one.
      averageCmc: analysis.curve.promptAverageCmc,
      buckets: analysis.curve.buckets.map((b) => ({ cmc: b.cmc, count: b.count })),
    },
    roles: analysis.roles.map((r) => ({ label: r.label, count: r.count })),
  };
  if (bracket && (bracket.target != null || bracket.estimate != null)) {
    payload.bracket = bracket;
  }
  if (cards) {
    const engines = buildEngineInventory(cards);
    if (engines && engines.length > 0) payload.engines = engines;
  }
  return payload;
}

export type { AiScope } from './ai-scope';

export interface DeckReviewPayload {
  deckId: string;
  commander: string;
  /** Sent as its own name: the server looks both commanders up as cards. */
  partnerCommander?: string;
  cards: { name: string; oracleId: string; qty: number }[];
  scope: AiScope;
  /** Display currency; the server reads it only under the `budget` scope. */
  currency: AiPriceCurrency;
  /** The deck's format key; the server judges suggestions legal in it (absent = Commander). */
  format?: string;
  analysis: AiAnalysisPayload;
  /**
   * Ask for a fresh reading of a deck whose stored reading still matches.
   * The server allows this once per deck per {@link REREAD_WINDOW_MS} and
   * answers 409 with the time it frees up ({@link RereadWindowError}).
   */
  refresh?: boolean;
}

/** Mirrors the server's `REREAD_WINDOW_MS`; the server is the one that enforces it. */
export const REREAD_WINDOW_MS = 24 * 60 * 60 * 1000;

/** The server refused a forced re-read: the stored reading is still inside its window. */
export class RereadWindowError extends Error {
  constructor(readonly availableAt: number) {
    super('This deck was read recently.');
    this.name = 'RereadWindowError';
  }
}

/** "Oct 12" */
export function formatReadOn(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** "Oct 13 at 3:14 PM" */
export function formatAvailableAt(ms: number): string {
  const time = new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return `${formatReadOn(ms)} at ${time}`;
}

/** null = feature unavailable (backend key absent) or caller unauthenticated. */
export async function fetchAiStatus(): Promise<AiStatus | null> {
  const res = await authedFetch('/api/ai/status', { method: 'GET' });
  if (res.status === 404 || res.status === 401) return null;
  return handleResponse<AiStatus>(res);
}

export interface ReviewReading {
  id: string;
  content: string;
  model: string;
  createdAt: number;
  /** See {@link DeckReviewResult.fetched}. Absent on pre-column rows. */
  fetched?: string[];
}

/**
 * Past readings for one deck, newest first. A DB read of the user's own
 * generated content — free, spends no quota, never touches the model. Rows
 * written before the server learned deck ids aren't listed, so history starts
 * from that deploy forward. Unavailable (404/401) degrades to "no history".
 */
export async function fetchReviewHistory(deckId: string): Promise<ReviewReading[]> {
  const res = await authedFetch(`/api/ai/history?deckId=${encodeURIComponent(deckId)}`, {
    method: 'GET',
  });
  if (res.status === 404 || res.status === 401) return [];
  const data = await handleResponse<{ readings: ReviewReading[] }>(res);
  return data.readings ?? [];
}

export async function setAiOptIn(enabled: boolean): Promise<boolean> {
  const res = await authedFetch('/api/ai/opt-in', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...ownerHeaders() },
    body: JSON.stringify({ enabled }),
  });
  const data = await handleResponse<{ optIn: boolean }>(res);
  return data.optIn;
}

/**
 * Ask for the review and read it as it is written.
 *
 * The wire is NDJSON (see `backend/src/routes/ai.ts`): `{delta}` lines carry
 * prose in order for live display, one `{done}` line terminates and carries the
 * authoritative full text, and `{error}` reports a failure that happened after
 * the 200 already went out. `onText` receives the text accumulated so far, so a
 * caller can drop it straight into state.
 *
 * The returned `content` is the one from `{done}`, never the deltas glued back
 * together — what's displayed is then exactly what the server stored. A stream
 * that ends without `{done}` was truncated: a failure, not half a review to
 * present as finished.
 */
export async function requestDeckReview(
  payload: DeckReviewPayload,
  onText?: (textSoFar: string) => void,
  signal?: AbortSignal
): Promise<DeckReviewResult> {
  const res = await authedFetch('/api/ai/deck-review', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...ownerHeaders() },
    body: JSON.stringify(payload),
    signal,
  });
  if (res.status === 409) {
    const body = (await res.json().catch(() => null)) as { availableAt?: unknown } | null;
    if (typeof body?.availableAt === 'number') throw new RereadWindowError(body.availableAt);
  }
  // Anything that fails before the first byte still answers with a status code
  // and a JSON body; handleResponse always throws for those.
  if (!res.ok) await handleResponse<never>(res);

  let content = '';
  let done: DeckReviewResult | undefined;
  let failure: string | undefined;

  await readNdjson(res, (msg) => {
    if (typeof msg.delta === 'string') {
      content += msg.delta;
      onText?.(content);
    } else if (typeof msg.error === 'string') {
      failure = msg.error;
    } else if (msg.done && typeof msg.done === 'object') {
      done = msg.done as DeckReviewResult;
    }
  });

  if (failure) throw new Error(failure);
  if (!done) throw new Error('The review ended early. Try again.');
  return done;
}

/** Aggregate per-slot deck rows into the name/oracleId/qty list the API takes. */
export function buildDeckReviewCards(
  mainboard: { card: ScryfallCard }[]
): DeckReviewPayload['cards'] {
  const byName = new Map<string, { name: string; oracleId: string; qty: number }>();
  for (const { card } of mainboard) {
    const existing = byName.get(card.name);
    if (existing) {
      existing.qty += 1;
    } else {
      byName.set(card.name, { name: card.name, oracleId: card.oracle_id ?? '', qty: 1 });
    }
  }
  return [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

export interface ReviewSection {
  /** Stable id — also the CSS/test hook. */
  id: 'weakness' | 'fixes' | 'gameplan' | 'win';
  title: string;
  /** One entry per paragraph — or, for `fixes`, one per prescribed fix. */
  paragraphs: string[];
  /** False while this section is still being streamed into. */
  complete: boolean;
}

/** The labels prompt v11 emits, in emission order (also display order). */
export const WEAKNESS_MARK = '---WEAKNESS---';
export const FIXES_MARK = '---FIXES---';
export const GAMEPLAN_MARK = '---GAMEPLAN---';
export const WINS_MARK = '---WINS---';

/**
 * The answer's terminator (prompt v11).
 *
 * The server discards everything past it before storing, but the live view is
 * built from deltas — by the time the model's trailing notes are recognized as
 * notes, those bytes are already here. Cutting at the marker on this side too
 * means they never render, not even for a frame.
 */
export const END_MARK = '---END---';

const SECTION_SPECS = [
  { id: 'weakness', mark: WEAKNESS_MARK, title: 'The weakness that matters' },
  { id: 'fixes', mark: FIXES_MARK, title: 'What to do about it' },
  { id: 'gameplan', mark: GAMEPLAN_MARK, title: 'The gameplan' },
  { id: 'win', mark: WINS_MARK, title: 'How it wins' },
] as const;

/**
 * Leading bullets or numbering on a fix line, stripped for display: the section
 * renders as a numbered list, so a model-supplied "1." or "-" doubles up on the
 * app's own marker. Same reasoning as {@link stripEmphasis} — the prompt asks
 * for neither, but a strip at the render boundary is not something an unlucky
 * run can decline.
 */
const stripListMarker = (line: string): string => line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '');

/**
 * Split the review prose into its titled sections.
 *
 * **Works on a partial stream**, which is the whole point: the panel renders
 * every titled block from the first byte and each one fills in place, so
 * nothing ever reflows when the stream ends. Prompt v4 emits the labels and
 * puts the weakness first, so emission order and display order agree and no
 * block waits on a later one.
 *
 * `complete` marks a section whose text is finished — a later label has been
 * seen, or the stream is done. Callers use it to decide when card-name chips
 * are safe to apply, since chipping a half-typed name would jitter the line.
 *
 * A section the content never labeled comes back with no paragraphs rather
 * than being dropped, so a live stream can render its heading as a placeholder.
 * A finished review renders only what it actually has — which is what keeps a
 * pre-v11 cached reading, written before the fixes section existed, from
 * showing an empty "What to do about it".
 *
 * Returns null when no label has appeared at all (an older cached review from
 * prompt v3, or a model that ignored the format) — the caller falls back to
 * plain paragraphs, which is exactly the pre-v4 rendering.
 */
export function splitReviewSections(content: string, streaming = false): ReviewSection[] | null {
  // The answer ends at the terminator; anything past it is the model still
  // typing after it finished, and belongs to nobody.
  const endAt = content.indexOf(END_MARK);
  const text = endAt === -1 ? content : content.slice(0, endAt);

  const found = SECTION_SPECS.map((spec) => ({ spec, at: text.indexOf(spec.mark) })).filter(
    (f) => f.at !== -1
  );
  if (found.length === 0) return null;
  found.sort((a, b) => a.at - b.at);

  const sections: ReviewSection[] = [];
  for (const spec of SECTION_SPECS) {
    const hit = found.find((f) => f.spec.id === spec.id);
    const idx = found.findIndex((f) => f.spec.id === spec.id);
    const body =
      hit === undefined
        ? ''
        : text
            .slice(
              hit.at + spec.mark.length,
              idx < found.length - 1 ? found[idx + 1].at : undefined
            )
            .trim();
    // One fix per line is the fixes section's whole structure; everywhere else a
    // paragraph is a blank-line-separated block.
    const parts = spec.id === 'fixes' ? body.split(/\n+/) : body.split(/\n{2,}/);
    const paragraphs = parts
      .map((part) => (spec.id === 'fixes' ? stripListMarker(part).trim() : part.trim()))
      .filter(Boolean);
    if (paragraphs.length === 0 && !streaming) continue;
    sections.push({
      id: spec.id,
      title: spec.title,
      paragraphs,
      // The last label seen is still being written while the stream is open.
      complete: !streaming || (hit !== undefined && idx < found.length - 1),
    });
  }
  // A label with nothing under it yet is not a reading — fall back to plain
  // paragraphs rather than rendering a set of empty headings.
  return sections.length > 0 ? sections : null;
}

export interface ProseToken {
  text: string;
  /** Canonical deck card name when this run is a card mention. */
  card?: string;
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Markdown emphasis the model sometimes writes around a card name, stripped for
 * display. Nothing renders markdown here — the prose goes into `<p>` as text —
 * so `**Extraordinary Journey**` reached the reader with the asterisks showing.
 *
 * Measured across 70 live runs: v8 emitted `**` in 7/35, prompt v9 in **18/35**,
 * because telling the model to name cards prominently made it bold them. A
 * prompt rule could ask it to stop, but that is a request the model can ignore
 * on any given run; stripping at the render boundary is not. Only the doubled
 * marker is removed — a lone asterisk is left alone, since MTG text uses it in
 * variable power/toughness.
 */
export function stripEmphasis(text: string): string {
  return text.replace(/\*\*/g, '');
}

/**
 * Short forms a legend is referred to by, mapped back to its full name.
 *
 * The model writes "Teferi", "Ioreth", "Vizier" and "Captain America" for cards
 * whose printed names are far longer, and exact-name matching left exactly
 * those as dead text beside chipped neighbors — the reader sees an arbitrary
 * half of the names light up. Both standard legend shapes are covered:
 * `Name, Title` and `Name of Place`.
 *
 * Three guards, because a short form is a much blunter instrument than a full
 * name:
 * - **Ambiguous prefixes are dropped.** Two Teferis in one deck means "Teferi"
 *   identifies neither.
 * - **Never shadows a real card name.** A prefix that is itself somebody's full
 *   name stays that card.
 * - **Must be capitalized where it appears** (enforced at match time) and at
 *   least 4 characters. Without this, "Will, Scion of Peace" turns every "will"
 *   in the prose into a chip.
 */
function shortForms(canonical: Map<string, string>): Map<string, string> {
  const counts = new Map<string, Set<string>>();
  for (const full of new Set(canonical.values())) {
    const cut = full.search(/,| of /);
    if (cut < 0) continue;
    const alias = full.slice(0, cut).trim();
    if (alias.length < 4 || canonical.has(alias.toLowerCase())) continue;
    const seen = counts.get(alias.toLowerCase()) ?? new Set<string>();
    seen.add(full);
    counts.set(alias.toLowerCase(), seen);
  }
  const out = new Map<string, string>();
  for (const [key, fulls] of counts) if (fulls.size === 1) out.set(key, [...fulls][0]);
  return out;
}

/**
 * Split a paragraph into plain-text runs and card-name mentions, so the names
 * can render as tappable chips.
 *
 * `matchNames` is the deck's cards PLUS the cards the model looked up while
 * writing (`DeckReviewResult.fetched`). Both are exact, server-vouched names,
 * so exact matching stays reliable — and the prescription's recommendations,
 * which are absent from the decklist by construction, become tappable too.
 * A name the model invented is in neither list and simply gets no chip, which
 * is the belt-and-braces that has always been here.
 *
 * Longest name first, so "Kaalia of the Vast" wins over a shorter list-mate it
 * contains. A double-faced card also matches on its front face alone (the
 * model writes "Delver of Secrets", not the `//` name) but always reports the
 * canonical full name, which is what the deck is keyed by. Boundaries are
 * non-word only, so a possessive ("Kaalia's trigger") still chips the name.
 *
 * Legends also match on their short form — see {@link shortForms} — because the
 * model writes "Teferi" and "Vizier" as readily as the printed name, and the
 * reader cannot tell why half the names in a sentence are tappable.
 */
export function tokenizeCardNames(text: string, matchNames: string[]): ProseToken[] {
  const canonical = new Map<string, string>();
  for (const name of matchNames) {
    canonical.set(name.toLowerCase(), name);
    const front = name.split(' // ')[0];
    if (front !== name) canonical.set(front.toLowerCase(), name);
  }
  const aliases = shortForms(canonical);
  for (const [key, full] of aliases) canonical.set(key, full);

  const matchable = [...canonical.keys()].sort((a, b) => b.length - a.length);
  if (matchable.length === 0) return [{ text }];

  const re = new RegExp(`(?<!\\w)(${matchable.map(escapeRegExp).join('|')})(?!\\w)`, 'gi');
  const tokens: ProseToken[] = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    const at = m.index ?? 0;
    const key = m[0].toLowerCase();
    // A short form only counts when it is capitalized as written: "Will" is a
    // card, "will" is a verb, and the alternation above is case-insensitive.
    if (aliases.has(key) && m[0][0] !== m[0][0].toUpperCase()) continue;
    if (at > last) tokens.push({ text: text.slice(last, at) });
    tokens.push({ text: m[0], card: canonical.get(key) });
    last = at + m[0].length;
  }
  if (last < text.length) tokens.push({ text: text.slice(last) });
  return tokens;
}

/**
 * Local staleness key: the review shown is stale exactly when the deck's
 * current content key differs from the key captured at request time. Content
 * only — commander plus name×qty — so an edit that is later reverted reads
 * as fresh again (an edit counter would not).
 */
export function deckContentKey(commander: string, cards: { name: string; qty: number }[]): string {
  const parts = [...cards]
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map((c) => `${c.name}×${c.qty}`);
  return `${commander}::${parts.join('|')}`;
}
