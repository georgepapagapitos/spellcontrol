import '@/styles/card-edit-dialog.css';
import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  LayoutGrid,
  LayoutList,
  Lock,
  LockOpen,
  ArrowLeftRight,
  Ban,
  Trash2,
} from 'lucide-react';
import { ViewModeToggle } from '@/components/shared/ViewModeToggle';
import { useStoredView } from '@/lib/util/use-stored-view';
import { StackedBar } from '../../components/shared/MeterBar';
import { CardGridCell } from '../../components/shared/CardGridCell';
import { DeckBadge } from '@/components/shared/DeckBadge';
import { CardPreview } from '@/components/card/CardPreview';
import { OverflowMenu } from '@/components/overlays/OverflowMenu';
import { formatRelativeTime } from '@/lib/util/format-time';
import type { AllocationInfo } from '@/lib/collection/allocations';
import type { ScryfallCard } from '@/deck-builder/types';
import type { EnrichedCard } from '../../types';
import { ColorBucket, provenance } from '../../lib/cube/targets';
import { apportion, type GeneratedCube } from '../../lib/cube/generate';
import { intendedSize } from '../../lib/cube/cube-size';
import { EmptyState } from '../../components/shared/EmptyState';
import { countCards } from '@/lib/util/format-count';
import { samplePack } from '../../lib/cube/sample-pack';
import { nextSeed } from '../../lib/playtest/rng';
import type { SavedCube } from '../../store/cube';
import { Ownership } from '../../lib/cube/import';
import {
  BUCKET_ORDER,
  BUCKET_LABEL,
  BUCKET_COLOR,
  OwnRowBadge,
  CubeArchetypes,
  pickToPreviewCard,
  pickThumb,
  groupPicksByBucket,
  type CopyFor,
} from './shared';
import { CubeHealthPanel } from './CubeHealthPanel';
import { CubeDraftabilityPanel } from './CubeDraftabilityPanel';
import { CubeCommandersSection, CommanderCoveragePanel, CommanderBadge } from './CubeCommanders';
import { Button, IconButton } from '../../components/shared/Button';
import { CubeSuppliers } from './CubeSuppliers';
import { assignSuppliers } from '../../lib/cube/pool';
import { Chip } from '@/components/shared/Chip';
import { ArtBadge } from '@/components/shared/ArtBadge';

/** "180 cards · 4 players · saved 1h ago · Physical · 180 reserved" — the one
 *  line that identifies a saved cube, on its row AND over the result it's loaded into. */
export function SavedCubeMeta({ sc }: { sc: SavedCube }) {
  // What the cube holds, not the size it was built toward. A draft needs two.
  const count = sc.cube.picks.length;
  return (
    <>
      {countCards(count)}
      {count >= 90 && ` · ${Math.min(8, Math.floor(count / 45))} players`}
      {sc.cube.format === 'commander' && ' · Commander'} · saved {formatRelativeTime(sc.savedAt)}
      {sc.isPhysical && (
        <Chip className="cube-saved-physical-tag">
          {' · '}
          {sc.picks.filter((p) => p.allocatedCopyId).length} reserved
        </Chip>
      )}
    </>
  );
}

/** Row-level editing on the cube's own page (CubeDetailPage): lock, swap,
 *  remove, ban. `pickIndex` throughout is the index into `cube.picks`. */
export interface CubeEditHandlers {
  locked: Set<string>;
  onToggleLock: (oracleId: string, name: string) => void;
  onSwap: (pickIndex: number) => void;
  onRemove: (pickIndex: number) => void;
  onBan: (pickIndex: number) => void;
}

export function CubeResult({
  cube,
  onCopy,
  onSave,
  loaded,
  ownershipFor,
  committedFor,
  copyFor,
  enrichedMap,
  hideTitle,
  hideCopyAction,
  edit,
  supplierMap,
  myUsername = '',
}: {
  cube: GeneratedCube;
  onCopy: () => void;
  onSave: () => void;
  /** The saved cube this result is, or null for a fresh unsaved build. */
  loaded: SavedCube | null;
  ownershipFor: (name: string) => Ownership;
  committedFor: (name: string) => AllocationInfo[];
  /** The owned copy per name, so owned picks show the user's own printing. */
  copyFor: CopyFor;
  enrichedMap: Map<string, ScryfallCard>;
  /** The cube's own page already has a header with the name — skip the
   *  duplicate title/sub line and render just the sections + actions. */
  hideTitle?: boolean;
  /** The cube's own page moved "Copy cube list" into the header actions. */
  hideCopyAction?: boolean;
  /** Row editing — present only on the cube's own page (a saved cube). */
  edit?: CubeEditHandlers;
  /** oracleId -> usernames who can supply that pick, when this cube drew from
   *  one or more friends' collections. Absent/empty on a solo build. */
  supplierMap?: ReadonlyMap<string, string[]>;
  myUsername?: string;
}) {
  const built = cube.picks.length;
  const target = intendedSize(cube);
  const targetByBucket = useMemo(
    () =>
      target === cube.size
        ? cube.targetByBucket
        : apportion(
            Object.fromEntries(BUCKET_ORDER.map((b) => [b, cube.targetByBucket[b]])) as Record<
              ColorBucket,
              number
            >,
            target
          ),
    [cube.size, cube.targetByBucket, target]
  );
  const empty = built === 0 && !cube.legends?.length;
  const segments = BUCKET_ORDER.filter((b) => cube.byBucket[b] > 0).map((b) => ({
    key: b,
    value: cube.byBucket[b],
    color: BUCKET_COLOR[b],
    title: `${BUCKET_LABEL[b]}: ${cube.byBucket[b]}`,
  }));
  const shorts = cube.gaps.filter((g) => g.severity === 'short');
  const notes = cube.gaps.filter((g) => g.severity === 'note');

  const [previewIndex, setPreviewIndex] = useState<number | null>(null);

  // Gallery (image grid) vs list (rows + reasons). Gallery scans a 360–720-card
  // cube in a fraction of the scroll; list keeps the per-card "why".
  const [view, setView] = useStoredView<'gallery' | 'list'>(
    'cube-result-view',
    ['gallery', 'list'],
    'gallery'
  );
  // Color sections you've collapsed (ephemeral — a navigation aid, not a setting).
  const [collapsed, setCollapsed] = useState<Set<ColorBucket>>(new Set());
  const toggleBucket = (b: ColorBucket) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(b)) next.delete(b);
      else next.add(b);
      return next;
    });

  // Flat list of all picks (for preview carousel index mapping).
  const allPicks = cube.picks;

  // Build EnrichedCard[] parallel to allPicks for CardPreview.
  const previewCards = useMemo<EnrichedCard[]>(
    () => allPicks.map((p) => pickToPreviewCard(p.card, enrichedMap, copyFor)),
    [allPicks, enrichedMap, copyFor]
  );

  // Sample pack: closed by default so it never pushes "The cards" down the
  // page. `packSeed` stays null until first opened, so the pack is stable
  // across re-renders; "Deal another" is the only thing that advances it.
  const [packOpen, setPackOpen] = useState(false);
  const [packSeed, setPackSeed] = useState<number | null>(null);
  const [packPreviewIndex, setPackPreviewIndex] = useState<number | null>(null);
  const [dealCount, setDealCount] = useState(0);
  const togglePack = () => {
    if (!packOpen && packSeed === null) {
      setPackSeed(Math.floor(Math.random() * 0xffffffff));
      setDealCount(1);
    }
    setPackOpen((v) => !v);
  };
  const dealAnother = () => {
    setPackSeed((s) => nextSeed(s ?? Date.now()));
    setDealCount((n) => n + 1);
  };
  // Legends fall in at NATURAL odds (board #12 PR1 open question 5: no
  // guaranteed-slot pack templating) — drawing from the spells + legends
  // pool together already gives that for free; `cube.legends` is undefined
  // for a limited cube, so this is exactly the old pool there.
  const packPool = useMemo(
    () => [...cube.picks, ...(cube.legends ?? [])],
    [cube.picks, cube.legends]
  );
  const pack = useMemo(
    () => (packSeed === null ? null : samplePack(packPool, packSeed)),
    [packPool, packSeed]
  );
  const packPreviewCards = useMemo<EnrichedCard[]>(
    () => (pack ? pack.map((p) => pickToPreviewCard(p.card, enrichedMap, copyFor)) : []),
    [pack, enrichedMap, copyFor]
  );

  const groups = useMemo(() => groupPicksByBucket(allPicks), [allPicks]);
  // On the cube's own page (hideTitle + hideCopyAction), a loaded cube has
  // neither a title (the page header already has it) nor an action button
  // here (Save doesn't apply; Copy moved to the page header) — skip the row
  // entirely rather than leaving an empty flex child that still eats a gap.
  const showHead = !hideTitle || !loaded || !hideCopyAction;

  // Friends who supplied at least one pick, for the "Drawn from" sub-line —
  // derived from supplierMap (the single source of truth) rather than a
  // separate prop, so it can never disagree with the "Who brings what" panel.
  const otherSuppliers = useMemo(() => {
    if (!supplierMap) return [];
    const set = new Set<string>();
    for (const suppliers of supplierMap.values())
      for (const s of suppliers) if (s !== myUsername) set.add(s);
    return [...set];
  }, [supplierMap, myUsername]);
  // The one person bringing each pick, the same assignment the "Who brings
  // what" pull lists use, so a row's chip never names someone whose list
  // doesn't carry that card.
  const bringer = useMemo(
    () => (supplierMap ? assignSuppliers(cube.picks, supplierMap, myUsername) : undefined),
    [cube.picks, supplierMap, myUsername]
  );

  return (
    <section className="cube-result" aria-label="Generated cube">
      {showHead && (
        <div className={`cube-result-head${hideTitle ? ' cube-result-head--actions-only' : ''}`}>
          {!hideTitle && (
            <div>
              <h2>
                {loaded
                  ? loaded.name
                  : `${built}-card ${cube.format === 'commander' ? 'Commander cube' : 'cube'}`}
                {built < cube.size && (
                  <Chip className="cube-short-tag" tone="warn">
                    {` (${cube.size - built} short)`}
                  </Chip>
                )}
              </h2>
              <p className="cube-result-sub">
                {loaded ? (
                  <SavedCubeMeta sc={loaded} />
                ) : otherSuppliers.length > 0 ? (
                  <>
                    Drawn from {cube.poolSize.toLocaleString()} eligible singles owned by{' '}
                    {new Intl.ListFormat('en', { type: 'conjunction' }).format([
                      'you',
                      ...otherSuppliers,
                    ])}
                    .
                  </>
                ) : (
                  <>Drawn from {cube.poolSize.toLocaleString()} eligible singles you own.</>
                )}
              </p>
            </div>
          )}
          <div className="cube-result-actions">
            {/* A loaded cube is already saved — offering "Save cube" again only
              minted duplicates. Rename / physical / delete live on its row. */}
            {!loaded && (
              <Button variant="primary" onClick={onSave}>
                Save cube
              </Button>
            )}
            {!hideCopyAction && <Button onClick={onCopy}>Copy cube list</Button>}
          </div>
        </div>
      )}

      {supplierMap && supplierMap.size > 0 && (
        <CubeSuppliers cube={cube} supplierMap={supplierMap} myUsername={myUsername} />
      )}

      {empty ? (
        <EmptyState tagline="This cube is empty." hint="Add cards from your collection." />
      ) : (
        <>
          <div className="cube-balance">
            <h3>Color balance</h3>
            <StackedBar segments={segments} size="md" />
            <ul className="cube-legend">
              {BUCKET_ORDER.filter((b) => cube.byBucket[b] + targetByBucket[b] > 0).map((b) => (
                <li key={b}>
                  <span
                    className="cube-swatch"
                    style={{ background: BUCKET_COLOR[b] }}
                    aria-hidden
                  />
                  {BUCKET_LABEL[b]}: <strong>{cube.byBucket[b]}</strong>
                  <span className="cube-legend-target"> / {targetByBucket[b]} target</span>
                </li>
              ))}
            </ul>
          </div>

          <CubeArchetypes score={cube.score} />

          <CubeHealthPanel cube={cube} />
          {cube.format === 'commander' ? (
            <CommanderCoveragePanel cube={cube} />
          ) : (
            <CubeDraftabilityPanel cube={cube} />
          )}

          <div className="cube-gaps">
            <h3>Where your collection lands</h3>
            {shorts.length === 0 && notes.length === 0 && (
              <p className="cube-gap cube-gap-note">No gaps for a cube this size.</p>
            )}
            {shorts.map((g, i) => (
              <p key={`s${i}`} className="cube-gap cube-gap-short">
                {g.text}
              </p>
            ))}
            {notes.map((g, i) => (
              <p key={`n${i}`} className="cube-gap cube-gap-note">
                {g.text}
              </p>
            ))}
            <p className="cube-provenance">
              Targets derived from{' '}
              {Object.entries(provenance.bands)
                .filter(([band]) => (band === 'commander') === (cube.format === 'commander'))
                .reduce((a, [, b]) => a + b.n, 0)}{' '}
              popular CubeCobra {cube.format === 'commander' ? 'Commander ' : 'draft '}cubes
              (updated {provenance.generatedAt.slice(0, 10)}).
            </p>
          </div>

          <div className="cube-sample-pack">
            <h3 className="cube-sample-pack-head">
              <button
                type="button"
                className="cube-sample-pack-toggle"
                aria-expanded={packOpen}
                aria-controls={packOpen ? 'cube-sample-pack-body' : undefined}
                onClick={togglePack}
              >
                <ChevronDown
                  className="cube-group-chevron"
                  width={14}
                  height={14}
                  strokeWidth={1.8}
                  aria-hidden
                />
                Sample pack
              </button>
            </h3>
            {packOpen && pack && (
              <div id="cube-sample-pack-body" className="cube-sample-pack-body">
                <p className="cube-sample-pack-sub">
                  {pack.length} card{pack.length === 1 ? '' : 's'} drawn at random from this cube.
                </p>
                <span className="sr-only" aria-live="polite">
                  Pack {dealCount} dealt, {pack.length} cards.
                </span>
                <div className="cube-gallery">
                  {pack.map((p, i) => (
                    <CardGridCell
                      key={`${p.card.oracleId || p.card.name}-${dealCount}`}
                      card={packPreviewCards[i]}
                      qty={1}
                      size="1x"
                      onActivate={() => setPackPreviewIndex(i)}
                      badges={'identity' in p ? <CommanderBadge /> : undefined}
                    />
                  ))}
                </div>
                <Button className="cube-sample-pack-deal" onClick={dealAnother}>
                  Deal another pack
                </Button>
              </div>
            )}
          </div>

          <CubeCommandersSection
            cube={cube}
            view={view}
            enrichedMap={enrichedMap}
            copyFor={copyFor}
          />

          <div className="cube-list">
            <div className="cube-list-head">
              <h3>The cards</h3>
              <ViewModeToggle<'gallery' | 'list'>
                ariaLabel="Cube card view"
                value={view}
                onChange={setView}
                options={[
                  {
                    value: 'gallery',
                    label: 'Gallery view',
                    icon: <LayoutGrid width={14} height={14} strokeWidth={1.8} aria-hidden />,
                  },
                  {
                    value: 'list',
                    label: 'List view (with reasons)',
                    icon: <LayoutList width={14} height={14} strokeWidth={1.8} aria-hidden />,
                  },
                ]}
              />
            </div>
            {groups.map(({ bucket, items }, groupIndex) => {
              const isCollapsed = collapsed.has(bucket);
              return (
                <div
                  key={bucket}
                  className="cube-group"
                  style={{ '--group-index': groupIndex } as React.CSSProperties}
                >
                  <h4 className="cube-group-head">
                    <button
                      type="button"
                      className="cube-group-toggle"
                      aria-expanded={!isCollapsed}
                      onClick={() => toggleBucket(bucket)}
                    >
                      <ChevronDown
                        className="cube-group-chevron"
                        width={14}
                        height={14}
                        strokeWidth={1.8}
                        aria-hidden
                      />
                      <span
                        className="cube-swatch"
                        style={{ background: BUCKET_COLOR[bucket] }}
                        aria-hidden
                      />
                      {BUCKET_LABEL[bucket]}{' '}
                      <span className="cube-group-count">{items.length}</span>
                    </button>
                  </h4>
                  {!isCollapsed &&
                    (view === 'gallery' ? (
                      <div className="cube-gallery">
                        {items.map(({ pick: p, flatIndex }) => {
                          const isLocked = edit?.locked.has(p.card.oracleId) ?? false;
                          return (
                            <CardGridCell
                              key={p.card.oracleId || p.card.name}
                              card={previewCards[flatIndex]}
                              qty={1}
                              size="1x"
                              onActivate={() => setPreviewIndex(flatIndex)}
                              badges={
                                <>
                                  {isLocked && (
                                    <ArtBadge
                                      className="cube-lock-mark"
                                      tone="accent"
                                      title="Locked: kept when you rebuild"
                                      label="Locked: kept when you rebuild"
                                      icon={<Lock width={12} height={12} strokeWidth={2} />}
                                    />
                                  )}
                                  <DeckBadge
                                    allocations={committedFor(p.card.name)}
                                    placement="art"
                                  />
                                </>
                              }
                            />
                          );
                        })}
                      </div>
                    ) : (
                      <ul className="cube-rows">
                        {items.map(({ pick: p, flatIndex }) => {
                          const own = ownershipFor(p.card.name);
                          const img = pickThumb(p.card.name, enrichedMap, copyFor);
                          const isLocked = edit?.locked.has(p.card.oracleId) ?? false;
                          // A friend-only pick (I don't supply it myself) shows who brings
                          // it instead of the ownership badge — "not owned" would say less.
                          const who = p.card.oracleId ? bringer?.get(p.card.oracleId) : undefined;
                          const friendBrings = who !== undefined && who !== myUsername;
                          return (
                            <li
                              key={p.card.oracleId || p.card.name}
                              className={`cube-row${isLocked ? ' cube-row-locked' : ''}`}
                            >
                              <button
                                type="button"
                                className="cube-row-interactive"
                                aria-label={`Open preview for ${p.card.name}`}
                                onClick={() => setPreviewIndex(flatIndex)}
                              >
                                {img ? (
                                  <img src={img} alt="" loading="lazy" className="cube-row-thumb" />
                                ) : (
                                  <span className="cube-row-thumb cube-row-thumb-ph" aria-hidden />
                                )}
                                <div className="cube-row-body">
                                  <span className="cube-row-title">
                                    <span className="cube-row-name">{p.card.name}</span>
                                    {isLocked && (
                                      <Chip
                                        className="cube-row-locked-tag"
                                        tone="accent"
                                        icon={<Lock width={12} height={12} strokeWidth={2} />}
                                      >
                                        Locked
                                      </Chip>
                                    )}
                                    {!friendBrings ? (
                                      // A cube is built from cards you own, so "Owned" on every
                                      // row is noise that truncates the name on a phone; the
                                      // row speaks only for the exceptions (in a deck, in
                                      // another cube).
                                      own !== 'owned' && <OwnRowBadge own={own} />
                                    ) : (
                                      <Chip
                                        className="cube-collab-supplier-chip"
                                        aria-label={`Supplied by ${who}`}
                                      >
                                        {who}
                                      </Chip>
                                    )}
                                  </span>
                                  {p.reason && <span className="cube-row-reason">{p.reason}</span>}
                                </div>
                              </button>
                              {edit && (
                                <div className="cube-row-acts">
                                  <IconButton
                                    className="card-edit-btn touch-ghost cube-row-lock-btn"
                                    aria-pressed={isLocked}
                                    label={`${isLocked ? 'Unlock' : 'Lock'} ${p.card.name}`}
                                    title={
                                      isLocked
                                        ? 'Kept when you rebuild'
                                        : 'Lock to keep it when you rebuild'
                                    }
                                    icon={
                                      isLocked ? (
                                        <Lock width={16} height={16} strokeWidth={2} />
                                      ) : (
                                        <LockOpen width={16} height={16} strokeWidth={2} />
                                      )
                                    }
                                    onClick={() => edit.onToggleLock(p.card.oracleId, p.card.name)}
                                  />
                                  <IconButton
                                    className="card-edit-btn touch-ghost"
                                    label={`Swap ${p.card.name}`}
                                    title="Swap for a ranked replacement"
                                    icon={<ArrowLeftRight width={16} height={16} strokeWidth={2} />}
                                    onClick={() => edit.onSwap(flatIndex)}
                                  />
                                  <OverflowMenu
                                    triggerClassName="card-edit-btn touch-ghost"
                                    ariaLabel={`More actions for ${p.card.name}`}
                                    contextHost=".cube-row"
                                    items={[
                                      {
                                        label: 'Remove from cube',
                                        icon: Trash2,
                                        onClick: () => edit.onRemove(flatIndex),
                                      },
                                      {
                                        label: 'Ban from this cube…',
                                        icon: Ban,
                                        danger: true,
                                        onClick: () => edit.onBan(flatIndex),
                                      },
                                    ]}
                                  />
                                </div>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    ))}
                </div>
              );
            })}
          </div>
        </>
      )}

      {previewIndex !== null && previewCards[previewIndex] && (
        <CardPreview
          source="collection"
          cards={previewCards}
          index={previewIndex}
          binderName="Cube"
          sectionLabels={[]}
          pageNumbers={[]}
          totalPages={0}
          onIndexChange={setPreviewIndex}
          onClose={() => setPreviewIndex(null)}
        />
      )}

      {packPreviewIndex !== null && packPreviewCards[packPreviewIndex] && (
        <CardPreview
          source="collection"
          cards={packPreviewCards}
          index={packPreviewIndex}
          binderName="Sample pack"
          sectionLabels={[]}
          pageNumbers={[]}
          totalPages={0}
          onIndexChange={setPackPreviewIndex}
          onClose={() => setPackPreviewIndex(null)}
        />
      )}
    </section>
  );
}
