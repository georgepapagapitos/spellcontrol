import { countCards } from '@/lib/util/format-count';
import { useMemo, type KeyboardEvent } from 'react';
import { MeterBar } from '../../components/shared/MeterBar';
import { OwnershipBadge } from '../../components/deck/OwnershipBadge';
import { VerdictBadge } from '../../components/deck/VerdictBadge';
import { SelectMenu } from '@/components/overlays/SelectMenu';
import { SegmentedControl, SwitchRow } from '../../components/shared/form';
import { useCollectionStore } from '../../store/collection';
import { useDecksStore } from '../../store/decks';
import { useCubeStore, type CubePickSlot } from '../../store/cube';
import { bindCubeCopies } from '@/lib/cube/bind-cube-copies';
import {
  buildAllocationMap,
  compareCopyPreference,
  type AllocationInfo,
} from '@/lib/collection/allocations';
import { scryfallToEnrichedCard } from '@/lib/cards/scryfall-to-enriched';
import { CUBE_SIZES, sizeInfo, type ColorBucket, type CubeSize } from '../../lib/cube/targets';
import type { GeneratedCube, Pick } from '../../lib/cube/generate';
import type { Ownership } from '../../lib/cube/import';
import { isLegendCandidate, LEGEND_TARGET } from '../../lib/cube/legend';
import type { CubeFormat } from '../../lib/cube/play-format';
import type { ScryfallCard } from '@/deck-builder/types';
import type { EnrichedCard } from '../../types';
import type { CubeProgress } from '../../lib/cube/generate-async';
import { Button } from '@/components/shared/Button';
import { SeparatedList } from '@/components/shared/SeparatedList';
import { LoadError } from '@/components/shared/LoadError';

// Bucket display order, names, and segment colors for the balance bars.
export const BUCKET_ORDER: ColorBucket[] = [
  'W',
  'U',
  'B',
  'R',
  'G',
  'multicolor',
  'colorless',
  'land',
];
export const BUCKET_LABEL: Record<ColorBucket, string> = {
  W: 'White',
  U: 'Blue',
  B: 'Black',
  R: 'Red',
  G: 'Green',
  multicolor: 'Multicolor',
  colorless: 'Colorless',
  land: 'Lands',
};
// Fills point at the shared mana-identity tokens (styles/tokens.css) so the cube
// bars and the deck mana-base chart show one palette for five colors.
export const BUCKET_COLOR: Record<ColorBucket, string> = {
  W: 'var(--mtg-w)',
  U: 'var(--mtg-u)',
  B: 'var(--mtg-b)',
  R: 'var(--mtg-r)',
  G: 'var(--mtg-g)',
  multicolor: 'var(--mtg-multicolor)',
  colorless: 'var(--mtg-colorless)',
  land: 'var(--mtg-land)',
};

/**
 * EnrichedCard for the preview carousel: the cached Scryfall row when available,
 * else a minimal card built from the pick/import row (restored-from-localStorage
 * picks, or import rows with no Scryfall fetch). `image` carries through when set.
 */
export function cubeCardToEnriched(card: {
  name: string;
  oracleId?: string;
  cmc?: number;
  typeLine?: string;
  colors?: string[];
  image?: string;
}): EnrichedCard {
  return {
    copyId: card.oracleId || card.name.toLowerCase(),
    name: card.name,
    setCode: '',
    setName: '',
    collectorNumber: '',
    rarity: '',
    scryfallId: '',
    purchasePrice: 0,
    sourceCategory: '',
    sourceFormat: 'manual',
    finish: 'nonfoil',
    foil: false,
    oracleId: card.oracleId,
    cmc: card.cmc,
    typeLine: card.typeLine,
    colorIdentity: card.colors,
    colors: card.colors,
    ...(card.image ? { imageSmall: card.image } : {}),
  };
}

/** A card's copy in the user's collection, or null when they own none. */
export type CopyFor = (name: string) => EnrichedCard | null;

/**
 * Resolve a pick's preview card: the copy the user owns, so the art is the
 * printing on their shelf; else the cached Scryfall row, which is Scryfall's
 * DEFAULT printing for the name (right only for a friend-supplied or unowned
 * pick); else a minimal fallback.
 */
export function pickToPreviewCard(
  card: { name: string; oracleId?: string; cmc?: number; typeLine?: string; colors?: string[] },
  enriched: Map<string, ScryfallCard>,
  copyFor?: CopyFor
): EnrichedCard {
  const owned = copyFor?.(card.name);
  if (owned) return owned;
  const s = enriched.get(card.name);
  return s ? scryfallToEnrichedCard(s) : cubeCardToEnriched(card);
}

/** A cube row's small thumbnail, resolved in the same order as the preview. */
export function pickThumb(
  name: string,
  enriched: Map<string, ScryfallCard>,
  copyFor?: CopyFor
): string | undefined {
  const owned = copyFor?.(name)?.imageSmall;
  if (owned) return owned;
  const s = enriched.get(name);
  return s?.image_uris?.small ?? s?.card_faces?.[0]?.image_uris?.small;
}

/** Group picks into the fixed bucket order, dropping empty buckets, with flat indices. */
export function groupPicksByBucket<P extends { bucket: ColorBucket }>(
  picks: P[]
): { bucket: ColorBucket; items: { pick: P; flatIndex: number }[] }[] {
  const m = new Map<ColorBucket, { pick: P; flatIndex: number }[]>();
  for (const b of BUCKET_ORDER) m.set(b, []);
  picks.forEach((p, flatIndex) => {
    m.get(p.bucket)!.push({ pick: p, flatIndex });
  });
  return BUCKET_ORDER.map((b) => ({ bucket: b, items: m.get(b)! })).filter(
    (g) => g.items.length > 0
  );
}

/** Enter/Space on a focusable cube row opens its preview. */
export function cubeRowKeyDown(e: KeyboardEvent, idx: number, open: (idx: number) => void): void {
  // A control inside the row keeps its own keys.
  if (e.target !== e.currentTarget) return;
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    open(idx);
  }
}

/**
 * Ownership lookups over a collection + its deck/cube allocations.
 * `ownershipFor(name)`: 'owned' (a free copy exists), 'in-other-deck' /
 * 'in-cube' (every copy is committed — distinguished so a row badge names the
 * right place), or 'unowned'; deck wins the label when copies are split across
 * both. `committedFor(name)`: the distinct owners holding those copies when
 * none is free — what the grid tile hands `DeckBadge`.
 *
 * `viewingCubeId`: the saved cube currently ON SCREEN. Its own reservations
 * count as free — a physical cube's picks are in THIS cube, and badging all
 * 180 of them "in a cube" says nothing (the deck editor likewise never badges
 * a card as in the deck you're editing).
 *
 * `copyFor(name)`: the owned copy whose printing the cube shows. The copy this
 * cube holds wins (a physical cube's reserved copy), then the free copy that
 * "Mark physical" would bind (`compareCopyPreference`, the allocator's own
 * order), then any copy held elsewhere: it is still the printing you own.
 */
export function ownershipIndex(
  collectionCards: readonly EnrichedCard[],
  allocations: ReadonlyMap<string, AllocationInfo>,
  viewingCubeId: string | null = null
) {
  const byName = new Map<
    string,
    { free: number; claims: AllocationInfo[]; best: EnrichedCard; bestTier: number }
  >();
  for (const copy of collectionCards) {
    if (!copy.name) continue;
    const key = copy.name.toLowerCase();
    const claim = allocations.get(copy.copyId);
    const mine = claim?.ownerKind === 'cube' && claim.ownerId === viewingCubeId;
    const tier = mine ? 0 : claim ? 2 : 1;
    const e = byName.get(key) ?? { free: 0, claims: [], best: copy, bestTier: tier };
    if (!claim || mine) e.free += 1;
    else e.claims.push(claim);
    if (tier < e.bestTier || (tier === e.bestTier && compareCopyPreference(copy, e.best) < 0)) {
      e.best = copy;
      e.bestTier = tier;
    }
    byName.set(key, e);
  }
  const copyFor: CopyFor = (name) => byName.get(name.toLowerCase())?.best ?? null;
  const ownershipFor = (name: string): Ownership => {
    const e = byName.get(name.toLowerCase());
    if (!e) return 'unowned';
    if (e.free > 0) return 'owned';
    if (e.claims.some((c) => c.ownerKind === 'deck')) return 'in-other-deck';
    if (e.claims.length > 0) return 'in-cube';
    return 'unowned';
  };
  const committedFor = (name: string): AllocationInfo[] => {
    const e = byName.get(name.toLowerCase());
    if (!e || e.free > 0) return [];
    const seen = new Set<string>();
    return e.claims.filter((c) => {
      const k = `${c.ownerKind}:${c.ownerId}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  };
  return { ownershipFor, committedFor, copyFor };
}

/** `ownershipIndex` over the live collection, decks and physical cubes. */
export function useOwnershipFor(viewingCubeId: string | null = null) {
  const collectionCards = useCollectionStore((s) => s.cards);
  const decks = useDecksStore((s) => s.decks);
  const savedCubes = useCubeStore((s) => s.saved);
  return useMemo(
    () => ownershipIndex(collectionCards, buildAllocationMap(decks, savedCubes), viewingCubeId),
    [collectionCards, decks, savedCubes, viewingCubeId]
  );
}

/** Ownership chip for a cube row — names where a committed copy actually lives.
 *  `showUnowned` (ImportCube's rows include cards you don't own at all, unlike
 *  the always-owned pools BuildCube/CollabCube render) passes through to the
 *  base badge so "not owned" renders instead of nothing. */
export function OwnRowBadge({ own, showUnowned }: { own: Ownership; showUnowned?: boolean }) {
  if (own === 'in-other-deck') {
    return <VerdictBadge tone="neutral" label="In a deck" title="Owned, but currently in a deck" />;
  }
  if (own === 'in-cube') {
    return (
      <VerdictBadge
        tone="neutral"
        label="In a cube"
        title="Owned, but reserved by a physical cube"
      />
    );
  }
  return <OwnershipBadge owned={own === 'owned'} showUnowned={showUnowned} />;
}

/**
 * Explainable archetype-support panel: the objective's per-axis breakdown plus
 * the overall draftability score. Rendered only when the cube actually fields
 * archetypes (synergy slider engaged → refiner ran).
 */
export function CubeArchetypes({ score }: { score: GeneratedCube['score'] }) {
  if (!score || score.axes.length === 0) return null;
  return (
    <div className="cube-archetypes">
      <div className="cube-archetypes-head">
        <h3>Archetype support</h3>
        <span className="cube-draftability" title="Overall objective score, 0–100">
          <strong>{Math.round(score.total * 100)}</strong>
          <span>draftability</span>
        </span>
      </div>
      <p className="cube-archetypes-sub">
        How deeply a drafter can commit to each strategy your collection supports.
      </p>
      <ul className="cube-archetype-list">
        {score.axes.slice(0, 8).map((a) => (
          <li key={a.axis} className="cube-archetype">
            <div className="cube-archetype-row">
              <span className="cube-archetype-name">{a.label}</span>
              <span className="cube-archetype-counts">
                {a.enablers} enabler{a.enablers === 1 ? '' : 's'} · {a.payoffs} payoff
                {a.payoffs === 1 ? '' : 's'}
              </span>
            </div>
            <MeterBar
              value={a.score}
              max={1}
              size="sm"
              role="meter"
              label={`${a.label} draftability`}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Empty state shared by the build modes — a message, a CTA link, and a hint. */
export function CubeEmptyState({
  message,
  ctaHref,
  ctaLabel,
  hint,
}: {
  message: string;
  ctaHref: string;
  ctaLabel: string;
  hint?: string;
}) {
  return (
    <div className="cube-empty">
      <p>{message}</p>
      <Button variant="primary" to={ctaHref}>
        {ctaLabel}
      </Button>
      {hint && <p className="cube-empty-hint">{hint}</p>}
    </div>
  );
}

/** "a 4-player pod" / "an 8-player pod" — the only two player counts a cube
 *  size ever carries (see `sizeInfo`), so a lookup beats a spoken-number rule. */
const POD_ARTICLE: Record<number, string> = { 4: 'a', 6: 'a', 8: 'an' };
export const podArticle = (players: number): string => POD_ARTICLE[players] ?? 'a';

/** Draft/Commander (board #12, PR2) — a `SegmentedControl` (2 short options,
 *  STYLE_GUIDE § Config surfaces "by option count") with its own note, same
 *  shape as `CardPrioritySegmented` below. Sits above `CubeSizePicker` as one
 *  paired config block; the size picker's OWN note is format-aware too (see
 *  below), so between the two the format's shape and the chosen size's math
 *  are both stated. Reachable only once PR1's legend quota backs it — a
 *  Commander cube here always builds a real, colour-spread legend section
 *  (never the T150 mistake: a format picker with nothing behind it). */
const FORMAT_LABEL: Record<CubeFormat, string> = { limited: 'Draft', commander: 'Commander' };
const FORMAT_NOTE: Record<CubeFormat, string> = {
  limited: '40-card decks, two players a game. 3 packs of 15 per drafter.',
  commander:
    "60-card decks with a commander, multiplayer. A separate pool of legendary creatures supplies each drafter's commander.",
};
export function CubeFormatPicker({
  format,
  onFormat,
}: {
  format: CubeFormat;
  onFormat: (f: CubeFormat) => void;
}) {
  return (
    <div className="cube-format">
      <span className="form-field-label">Format</span>
      <SegmentedControl<CubeFormat>
        ariaLabel="Format"
        value={format}
        onChange={onFormat}
        options={(['limited', 'commander'] as const).map((f) => ({
          value: f,
          label: FORMAT_LABEL[f],
        }))}
      />
      <p className="cube-format-note">{FORMAT_NOTE[format]}</p>
    </div>
  );
}

/** The cube-size picker plus its note on who the size is for and, for
 *  Commander, what the legend section adds on top (board #12 PR2 — legends
 *  are ADDITIONAL to `size`, never carved out of it).
 *
 *  Six sizes is "five or more options" (STYLE_GUIDE § Config surfaces kit
 *  table) — `SelectMenu`, never the mockup's tile grid; each option states how
 *  short the currently filtered pool falls of that size via `shortfallFor`. */
export function CubeSizePicker({
  size,
  onSize,
  shortfallFor,
  format = 'limited',
}: {
  size: CubeSize;
  onSize: (s: CubeSize) => void;
  /** Returns how many cards short the filtered pool is of a given size (0 = fits). */
  shortfallFor?: (s: CubeSize) => number;
  /** Which format's note to show (see `CubeFormatPicker`). */
  format?: CubeFormat;
}) {
  const info = sizeInfo(size);
  // One fact, one place: the deck-size fact ("60-card deck with a commander")
  // lives only in CubeFormatPicker's own note — this note states only what's
  // specific to THIS size (the spells + commanders split and the pod it fits).
  const note =
    format === 'commander' ? (
      <SeparatedList>
        <span>{`${size} spells + ${LEGEND_TARGET[size]} commanders`}</span>
        <span>{`${podArticle(info.players)} ${info.players}-player pod`}</span>
      </SeparatedList>
    ) : (
      info.note
    );
  return (
    <div className="cube-size">
      <SelectMenu<CubeSize>
        label="Cube size"
        ariaLabel="Cube size"
        value={size}
        placeholder={`${size} cards`}
        options={CUBE_SIZES.map((s) => {
          const short = shortfallFor?.(s) ?? 0;
          return {
            value: s,
            label: `${s} · ${sizeInfo(s).players} players${short > 0 ? ` · ${short.toLocaleString()} short` : ''}`,
            triggerLabel: `${s} cards`,
          };
        })}
        onChange={onSize}
      />
      <p className="cube-size-note">{note}</p>
    </div>
  );
}

/** How many of `names` (already filtered/deduped — e.g. `useOwnedCubePool`'s
 *  `uniqueNames`) are commander-eligible legends, read straight off the
 *  collection cache (`typeLine` + `oracleText`, when present). No oracle
 *  fetch, so this updates live as the format/size controls change, same as
 *  the plain spell count next to it — an approximation only in the rare case
 *  a collection row's cached `oracleText` predates that field, which never
 *  changes a plain `Legendary Creature` type-line match. */
export function countEligibleLegends(
  names: readonly string[],
  collectionCards: readonly EnrichedCard[]
): number {
  const byName = new Map<string, EnrichedCard>();
  for (const c of collectionCards) if (c.name && !byName.has(c.name)) byName.set(c.name, c);
  let n = 0;
  for (const name of names) {
    const c = byName.get(name);
    if (c && isLegendCandidate(c)) n++;
  }
  return n;
}

/** Card priority: Power (best cards, synergyLevel 0) / Balanced (0.5) / Themed
 *  (1) — the 3-stop replacement for the raw 0–1 slider on the build page. The
 *  corners and the midpoint already cover what the live stress harness
 *  measured (goodstuff at 0, archetype-leaning at ~0.5–1). */
export type CardPriority = 0 | 0.5 | 1;
const PRIORITY_NOTES: Record<CardPriority, string> = {
  0: "Today's best cards by cube signal, no archetype shaping. Fastest build.",
  0.5: 'A mix: strong cards first, with a lean toward the archetypes your collection supports.',
  1: 'Leans hard into the archetypes your collection can actually support, at some cost in raw power.',
};
export function CardPrioritySegmented({
  value,
  onChange,
}: {
  value: CardPriority;
  onChange: (v: CardPriority) => void;
}) {
  return (
    <div className="cube-priority">
      <span className="form-field-label">Card priority</span>
      <SegmentedControl<CardPriority>
        ariaLabel="Card priority"
        value={value}
        onChange={onChange}
        options={[
          { value: 0, label: 'Power' },
          { value: 0.5, label: 'Balanced' },
          { value: 1, label: 'Themed' },
        ]}
      />
      <p className="cube-priority-note">{PRIORITY_NOTES[value]}</p>
    </div>
  );
}

/**
 * The cube generation progress block, three phases in order: a determinate
 * Scryfall-lookup bar (`fetchProgress`), then the indeterminate skeleton with
 * a running swap count while the refiner runs (`refineProgress`, only set when
 * the synergy slider engaged it), else the skeleton + finalizing line. The
 * refiner stops at a local optimum long before its pass cap (57–169 swaps
 * against a 360–720 cap in the stress harness), so a pass/cap bar would crawl
 * to a quarter and jump: the count is the honest signal.
 * `lookupLabel` names the lookup phase (omit for modes with no per-card
 * progress, e.g. import).
 */
export function CubeLoadingBlock({
  fetchProgress,
  refineProgress,
  lookupLabel = 'Looking up cards',
  finalizingLabel,
}: {
  fetchProgress: { fetched: number; total: number } | null;
  refineProgress?: CubeProgress | null;
  lookupLabel?: string;
  finalizingLabel: string;
}) {
  const phase = fetchProgress !== null ? 'lookup' : refineProgress ? 'refine' : 'finalizing';
  return (
    <div className="cube-loading" role="status" aria-busy="true">
      {phase === 'lookup' && (
        <div className="cube-progress">
          <MeterBar
            value={fetchProgress!.fetched}
            max={fetchProgress!.total}
            size="md"
            role="progressbar"
            label={lookupLabel}
          />
          <p className="cube-loading-text">
            {lookupLabel}… {fetchProgress!.fetched.toLocaleString()} /{' '}
            {fetchProgress!.total.toLocaleString()}
          </p>
        </div>
      )}
      {phase !== 'lookup' && (
        <div className="cube-skeleton">
          <div className="deck-analysis-skeleton-bar is-headline" />
          <div className="deck-analysis-skeleton-bar is-body" />
          <div className="deck-analysis-skeleton-bar is-body is-short" />
        </div>
      )}
      {phase === 'refine' && (
        <p className="cube-loading-text">
          Balancing the cube…{' '}
          {/* Visual only: this sits in the page's polite live region, and a count
              ticking ten times a second would flood a screen reader. */}
          <span aria-hidden="true">
            {refineProgress!.pass.toLocaleString()} swap{refineProgress!.pass === 1 ? '' : 's'} so
            far
          </span>
        </p>
      )}
      {phase === 'finalizing' && <p className="cube-loading-text">{finalizingLabel}</p>}
    </div>
  );
}

/** A build or list that failed to come back, shared by all build modes: the
 *  one failed-load strip (LoadError), not a cube-only look. */
export function CubeErrorBlock({ error, onRetry }: { error: string; onRetry?: () => void }) {
  return <LoadError message={error} onRetry={onRetry} />;
}

/**
 * The "Physical cube" choice in a cube's save dialog. The build page turns it
 * on when the pool was Available or Spares only; other save paths start it
 * off. One component so every save path says it the same way.
 */
export function PhysicalCubeSwitch({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <SwitchRow
      label="Physical cube"
      hint="Reserves one copy of each card so decks stop counting it as available."
      checked={checked}
      onChange={onChange}
    />
  );
}

/**
 * Bind a cube's picks for a physical save. Reads live store state at save
 * time, like "Mark physical", so a copy another deck claimed since the build
 * is never double-claimed. A draft save binds nothing.
 */
export function picksForSave(picks: Pick[], physical: boolean): CubePickSlot[] {
  if (!physical) return [];
  return bindCubeCopies(
    picks,
    useCollectionStore.getState().cards,
    useDecksStore.getState().decks,
    useCubeStore.getState().saved.filter((c) => c.isPhysical)
  );
}

/** The save toast: says how many copies a physical save reserved. */
export function savedCubeMessage(name: string, physical: boolean, slots: CubePickSlot[]): string {
  if (!physical) return `Saved "${name}"`;
  const reserved = slots.filter((p) => p.allocatedCopyId).length;
  return `Saved "${name}" and reserved ${reserved} of ${countCards(slots.length)}`;
}
