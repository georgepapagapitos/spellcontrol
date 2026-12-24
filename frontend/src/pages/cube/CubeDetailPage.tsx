import { countCards } from '@/lib/util/format-count';
import { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { Ban, Boxes, Copy, Download, Pencil, Plus, Share2, Trash2, X } from 'lucide-react';
import './cube.css';
import { BackLink } from '@/components/app-shell/BackLink';
import { PageHeader } from '@/components/app-shell/PageHeader';
import { Tabs } from '@/components/overlays/Tabs';
import { InlineRename } from '../../components/shared/InlineRename';
import { ConfirmDialog } from '@/components/overlays/ConfirmDialog';
import { ShareDialog } from '@/components/share/ShareDialog';
import { Modal } from '@/components/overlays/Modal';
import { EmptyState } from '../../components/shared/EmptyState';
import { useCubeStore } from '../../store/cube';
import { useCollectionStore } from '../../store/collection';
import { useDecksStore } from '../../store/decks';
import { useToastsStore } from '../../store/toasts';
import { useAuth } from '../../store/auth';
import { bindCubeCopies } from '@/lib/cube/bind-cube-copies';
import { deleteCube } from '@/lib/cube/delete-cube';
import { getCardsByNames } from '../../deck-builder/services/scryfall/client';
import {
  cubeExportFileName,
  toCubeCobraCsv,
  toCubeCobraList,
  toDraftmancerCube,
} from '../../lib/cube/format';
import { downloadText } from '@/lib/import-export/collection-export';
import { useAwaitingFirstPull } from '@/lib/sync/use-awaiting-first-pull';
import { useOwnedCubePool } from '../../lib/cube/use-owned-pool';
import { DEFAULT_POOL_FILTERS } from '../../lib/cube/pool-filters';
import { COLOR_LABEL, swapCandidates } from '../../lib/cube/swap';
import { recordCubeSwap, recordCubeSwapShown } from '@/lib/util/suggestion-labels';
import { byQuality } from '../../lib/cube/generate';
import { targetsForSize, type CubeSize } from '../../lib/cube/targets';
import { scoreCube, computePowerBasis } from '../../lib/cube/objective';
import { useCubeRebuild } from './use-cube-rebuild';
import type { CubeCard } from '../../lib/cube/core';
import type { ScryfallCard } from '@/deck-builder/types';
import { useOwnershipFor, CubeLoadingBlock, CubeErrorBlock } from './shared';
import { CubeResult, SavedCubeMeta, type CubeEditHandlers } from './CubeResult';
import { CubeCardPickerSheet } from './CubeCardPickerSheet';
import { CubeShoppingList } from './CubeShoppingList';
import { CubePullList } from './CubePullList';
import { Button, IconButton } from '../../components/shared/Button';
import { copyToClipboard } from '@/lib/util/clipboard';
import { NotFoundState } from '@/components/shared/NotFoundState';
import { LoadError } from '@/components/shared/LoadError';

type DetailTab = 'cards' | 'shopping' | 'pull';

/** `/decks/cube/:id` — the cube's own page. Same header anatomy as a deck's:
 *  back link · title · one meta line · actions · tabs. Cards tab reuses
 *  `CubeResult`'s sections (color balance, archetype support, gaps, sample
 *  pack, the cards) plus row editing (lock / swap / remove / ban); Shopping
 *  list and Pull list by binder are designed empty states that reserve their
 *  tab slot without pretending to be built. */
export function CubeDetailPage() {
  // Keyed, so going from one cube to another starts clean: nothing open or in
  // flight for the last cube can land on this one.
  const { id } = useParams();
  return <CubeDetail key={id} />;
}

function CubeDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const cubeStore = useCubeStore();
  const saved = cubeStore.saved;
  const awaitingFirstPull = useAwaitingFirstPull();
  const pushToast = useToastsStore((s) => s.push);
  const collectionCards = useCollectionStore((s) => s.cards);
  const myUsername = useAuth((s) => s.user?.username) ?? '';
  const target = saved.find((c) => c.id === id) ?? null;

  const [tab, setTab] = useState<DetailTab>('cards');
  // The index row's "Rename" menu item is a shortcut that navigates here and
  // puts the title straight into edit mode (STYLE_GUIDE § Verbs — Rename).
  const [renameOpen, setRenameOpen] = useState(
    () => !!(location.state as { autoRename?: boolean } | null)?.autoRename
  );
  // Consume the hand-off once, then drop it from history.
  useEffect(() => {
    if ((location.state as { autoRename?: boolean } | null)?.autoRename) {
      navigate(location.pathname, { replace: true });
    }
    // Only ever consume the hand-off once, on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [shareOpen, setShareOpen] = useState(false);
  const [physicalConfirmOpen, setPhysicalConfirmOpen] = useState(false);
  const [bannedOpen, setBannedOpen] = useState(false);
  // Both sheets name their pick by card, not by position: a change from another
  // tab or device while one is open moves the positions.
  const [banTarget, setBanTarget] = useState<{ oracleId: string; name: string } | null>(null);
  const [swapOracle, setSwapOracle] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [addQuery, setAddQuery] = useState('');
  const [enrichedMap, setEnrichedMap] = useState<Map<string, ScryfallCard>>(new Map());

  const { ownershipFor, committedFor, copyFor } = useOwnershipFor(target?.id ?? null);
  const filters = target?.settings?.filters ?? DEFAULT_POOL_FILTERS;
  const {
    pool,
    loading: poolLoading,
    error: poolError,
    load: loadPool,
  } = useOwnedCubePool(filters, id);
  const rebuild = useCubeRebuild(target, filters, loadPool);

  const lockedIds = useMemo(() => target?.locked ?? [], [target?.locked]);
  const lockedSet = useMemo(() => new Set(lockedIds), [lockedIds]);
  const bannedIds = useMemo(() => target?.banned ?? [], [target?.banned]);
  const bannedSet = useMemo(() => new Set(bannedIds), [bannedIds]);
  const nameByOracle = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of collectionCards)
      if (c.oracleId && !m.has(c.oracleId)) m.set(c.oracleId, c.name);
    return m;
  }, [collectionCards]);
  const swapAt = target?.cube.picks.findIndex((p) => p.card.oracleId === swapOracle) ?? -1;
  const swapTarget = swapOracle !== null && swapAt >= 0 ? swapAt : null;
  const swapList = useMemo(
    () =>
      swapTarget !== null && pool && target
        ? swapCandidates(target.cube, swapTarget, pool, { banned: bannedIds })
        : [],
    [swapTarget, pool, target, bannedIds]
  );
  const swapScope = swapTarget !== null ? target?.cube.picks[swapTarget]?.card.oracleId : undefined;
  useEffect(() => {
    if (swapScope) recordCubeSwapShown(swapList.length, swapScope);
  }, [swapScope, swapList.length]);
  const inCubeIds = useMemo(
    () => new Set((target?.cube.picks ?? []).map((p) => p.card.oracleId)),
    [target]
  );
  const addCandidates = useMemo(() => {
    if (!pool) return [];
    const q = addQuery.trim().toLowerCase();
    return pool
      .filter(
        (c) =>
          !inCubeIds.has(c.oracleId) &&
          !bannedSet.has(c.oracleId) &&
          (q === '' || c.name.toLowerCase().includes(q))
      )
      .sort(byQuality)
      .slice(0, 40)
      .map((card) => ({ card }));
  }, [pool, addQuery, inCubeIds, bannedSet]);

  useEffect(() => {
    if (!target) return;
    let cancelled = false;
    const names = [...new Set(target.cube.picks.map((p) => p.card.name))];
    getCardsByNames(names).then((enriched) => {
      // A different cube's art (or none) may still be showing while this
      // fetch is in flight — replace it only once the new one lands, rather
      // than clearing synchronously on every id change.
      if (!cancelled) setEnrichedMap(enriched);
    });
    return () => {
      cancelled = true;
    };
    // Re-fetch only when the viewed cube changes, not on every store tick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target?.id]);

  // Recompute the objective score after an edit changes the cube's picks —
  // only when the pool is already loaded (Swap/Add/Rebuild has been opened
  // once this view) and the cube had engaged the synergy slider to begin
  // with. A Power cube (synergyLevel 0) never carried a score and the
  // archetype panel already hides for it; an edit before the pool loads
  // leaves the score cleared and the panel quietly hidden rather than
  // showing a number that no longer describes the cube.
  const rescoreIfPossible = (cubeId: string, builtPool: CubeCard[] | null) => {
    if (!builtPool) return;
    const latest = useCubeStore.getState().saved.find((c) => c.id === cubeId);
    if (!latest) return;
    const synergyLevel = latest.settings?.synergyLevel ?? 0;
    if (synergyLevel <= 0) return;
    const format = latest.cube.format ?? 'limited';
    const size = latest.cube.picks.length as CubeSize;
    const band = targetsForSize(size, format, latest.cube.rarity ?? 'any');
    const score = scoreCube(
      latest.cube.picks,
      builtPool,
      band,
      size,
      computePowerBasis(builtPool),
      synergyLevel
    );
    cubeStore.updateSaved(cubeId, { cube: { ...latest.cube, score } });
  };

  if (!target && awaitingFirstPull) {
    return (
      <div className="cube-page">
        <BackLink to="/decks/cube" label="Cubes" />
        <div className="page-loader" role="status" aria-live="polite">
          <span className="spinner" aria-hidden="true" />
          <span className="sr-only">Loading your cube…</span>
        </div>
      </div>
    );
  }

  if (!target) {
    return (
      <div className="cube-page">
        <NotFoundState
          title="Cube not found"
          hint="It was deleted, or you don't have access to it."
          action={{ label: 'Go to Cubes', to: '/decks/cube' }}
          account={{ title: 'Cube', message: "Couldn't load your cubes." }}
        />
      </div>
    );
  }

  const copyList = async () => {
    const ok = await copyToClipboard(toCubeCobraList(target.cube.picks));
    pushToast(
      ok
        ? {
            message: `Copied ${countCards(target.cube.picks.length)} for CubeCobra's Add Cards`,
            tone: 'success',
          }
        : { message: "Couldn't copy the cube list. Try again.", tone: 'error' }
    );
  };

  const downloadDraftmancer = () => {
    downloadText(
      toDraftmancerCube(target.cube.picks, target.name),
      cubeExportFileName(target.name, 'draftmancer', 'txt')
    );
    pushToast({
      message: 'Saved. In Draftmancer, load it from the cube import.',
      tone: 'success',
    });
  };

  const downloadCubeCobraCsv = () => {
    downloadText(
      toCubeCobraCsv(target.cube.picks, (name) => copyFor(name)),
      cubeExportFileName(target.name, 'cubecobra', 'csv')
    );
    pushToast({
      message: "Saved. Upload it from your cube's Edit menu on CubeCobra.",
      tone: 'success',
    });
  };

  const handleRename = (name: string) => cubeStore.renameSaved(target.id, name);
  // Undoable from the toast, so it doesn't confirm first (T157) —
  // deleteCube shows the Undo toast itself.
  // Back to the cube list, like the deck editor after a delete: staying here
  // left the user on "Cube not found" for the thing they just removed. Undo
  // brings it back on the list.
  const handleDelete = () => {
    deleteCube(target.id);
    navigate('/decks/cube');
  };
  const handleTogglePhysical = () => {
    if (target.isPhysical) {
      cubeStore.setPhysical(target.id, false, []);
      pushToast({
        message: `"${target.name}" is no longer physical. Its copies are free again.`,
        tone: 'success',
      });
    } else {
      setPhysicalConfirmOpen(true);
    }
  };
  const confirmPhysical = () => {
    const liveCollection = useCollectionStore.getState().cards;
    const liveDecks = useDecksStore.getState().decks;
    const others = useCubeStore.getState().saved.filter((c) => c.isPhysical && c.id !== target.id);
    const picks = bindCubeCopies(target.cube.picks, liveCollection, liveDecks, others);
    const reserved = picks.filter((p) => p.allocatedCopyId).length;
    cubeStore.setPhysical(target.id, true, picks);
    pushToast({
      message: `"${target.name}" marked physical. Reserved ${reserved} of your copies.`,
      tone: 'success',
    });
    setPhysicalConfirmOpen(false);
  };

  const handleToggleLock = (oracleId: string) => {
    cubeStore.toggleLock(target.id, oracleId);
  };

  const handleSwapOpen = (pickIndex: number) => {
    setSwapOracle(target.cube.picks[pickIndex]?.card.oracleId ?? null);
    void loadPool();
  };
  const swapCardName = swapTarget !== null ? (target.cube.picks[swapTarget]?.card.name ?? '') : '';
  /** The label's reason kind: the slot's role, else its color bucket. */
  const swapReason = (): string => {
    const p = swapTarget !== null ? target.cube.picks[swapTarget] : undefined;
    return p ? (p.card.role ?? COLOR_LABEL[p.bucket] ?? '') : '';
  };
  const applySwap = (card: CubeCard) => {
    if (swapTarget === null) return;
    recordCubeSwap({
      action: 'accept',
      rank: swapList.findIndex((c) => c.card.oracleId === card.oracleId) + 1,
      reason: swapReason(),
      cardIn: card.name,
      cardOut: swapCardName,
    });
    const liveCollection = useCollectionStore.getState().cards;
    const liveDecks = useDecksStore.getState().decks;
    cubeStore.swapPick(target.id, swapTarget, card, liveCollection, liveDecks);
    setSwapOracle(null);
    rescoreIfPossible(target.id, pool);
  };
  // The sheet closed without a pick: the player looked at the candidates and kept the card.
  // Closing it while it loads or with nothing listed dismisses nothing.
  const dismissSwap = () => {
    if (!poolLoading && swapList.length > 0)
      recordCubeSwap({ action: 'dismiss', reason: swapReason(), cardOut: swapCardName });
    setSwapOracle(null);
  };

  const handleRemove = (pickIndex: number) => {
    const p = target.cube.picks[pickIndex];
    if (!p) return;
    const slot = target.picks.find((s) => s.card.oracleId === p.card.oracleId);
    cubeStore.removePick(target.id, pickIndex);
    rescoreIfPossible(target.id, pool);
    pushToast({
      message: `Removed ${p.card.name}`,
      tone: 'success',
      actionLabel: 'Undo',
      onAction: () => {
        const liveCollection = useCollectionStore.getState().cards;
        const liveDecks = useDecksStore.getState().decks;
        cubeStore.addPick(target.id, p.card, liveCollection, liveDecks, {
          index: pickIndex,
          reason: p.reason,
          slot,
        });
        rescoreIfPossible(target.id, pool);
      },
    });
  };

  const handleBanOpen = (pickIndex: number) => {
    const p = target.cube.picks[pickIndex];
    if (p) setBanTarget({ oracleId: p.card.oracleId, name: p.card.name });
  };
  const confirmBan = () => {
    if (!banTarget) return;
    cubeStore.banCard(target.id, banTarget.oracleId);
    rescoreIfPossible(target.id, pool);
    setBanTarget(null);
  };

  const handleAddOpen = () => {
    setAddOpen(true);
    setAddQuery('');
    void loadPool();
  };
  const applyAdd = (card: CubeCard) => {
    const liveCollection = useCollectionStore.getState().cards;
    const liveDecks = useDecksStore.getState().decks;
    cubeStore.addPick(target.id, card, liveCollection, liveDecks);
    rescoreIfPossible(target.id, pool);
  };
  const editHandlers: CubeEditHandlers = {
    locked: lockedSet,
    onToggleLock: handleToggleLock,
    onSwap: handleSwapOpen,
    onRemove: handleRemove,
    onBan: handleBanOpen,
  };

  return (
    <div className="cube-page">
      <BackLink to="/decks/cube" label="Cubes" />
      <PageHeader
        title={
          // renameLabel carries the cube's own name (not a bare "Rename
          // cube") so a screen-reader user tabbing straight to this button
          // hears which cube, not just the verb.
          <InlineRename
            value={target.name}
            onCommit={handleRename}
            editing={renameOpen}
            onEditingChange={setRenameOpen}
            label="Cube name"
            renameLabel={`Rename ${target.name}`}
          />
        }
        meta={<SavedCubeMeta sc={target} />}
        actions={[
          {
            label: 'Rebuild the rest',
            icon: Boxes,
            primary: true,
            disabled: rebuild.status === 'working',
            title: 'Locked cards stay.',
            onClick: () => void rebuild.start(),
          },
          { label: 'Share', icon: Share2, opensDialog: true, onClick: () => setShareOpen(true) },
          { label: 'Copy cube list', icon: Copy, onClick: copyList },
          {
            label: 'Download for Draftmancer',
            icon: Download,
            menuOnly: true,
            onClick: downloadDraftmancer,
          },
          {
            label: 'Download CubeCobra CSV',
            icon: Download,
            menuOnly: true,
            onClick: downloadCubeCobraCsv,
          },
          {
            label: target.isPhysical ? 'Unmark physical' : 'Mark physical',
            icon: Boxes,
            onClick: handleTogglePhysical,
          },
          { label: 'Rename', icon: Pencil, onClick: () => setRenameOpen(true) },
          ...(bannedIds.length > 0
            ? [
                {
                  label: `Banned cards (${bannedIds.length})`,
                  icon: Ban,
                  menuOnly: true,
                  onClick: () => setBannedOpen(true),
                },
              ]
            : []),
          {
            label: 'Delete',
            icon: Trash2,
            danger: true,
            menuOnly: true,
            onClick: handleDelete,
          },
        ]}
      />
      <Tabs
        ariaLabel="Cube views"
        variant="underline"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'cards', label: 'Cards', controls: 'cube-detail-panel' },
          { id: 'shopping', label: 'Shopping list', controls: 'cube-detail-panel' },
          { id: 'pull', label: 'Pull list by binder', controls: 'cube-detail-panel' },
        ]}
      />
      <div
        id="cube-detail-panel"
        role="tabpanel"
        aria-labelledby={`sc-tab-${tab}`}
        className="cube-panel"
      >
        {tab === 'cards' && rebuild.status === 'working' && (
          <div aria-live="polite" aria-atomic="true">
            <CubeLoadingBlock
              fetchProgress={rebuild.fetchProgress}
              refineProgress={rebuild.refineProgress}
              lookupLabel="Looking up your cards"
              finalizingLabel="Rebuilding the cube…"
            />
          </div>
        )}
        {tab === 'cards' && rebuild.status === 'error' && (
          <CubeErrorBlock error={rebuild.error} onRetry={() => void rebuild.start()} />
        )}
        {tab === 'cards' && rebuild.notice && <LoadError message={rebuild.notice} />}
        {tab === 'cards' && rebuild.status === 'idle' && (
          <CubeResult
            cube={target.cube}
            onCopy={copyList}
            onSave={() => {}}
            loaded={target}
            ownershipFor={ownershipFor}
            committedFor={committedFor}
            copyFor={copyFor}
            enrichedMap={enrichedMap}
            hideTitle
            hideCopyAction
            edit={editHandlers}
            supplierMap={target.suppliers ? new Map(Object.entries(target.suppliers)) : undefined}
            myUsername={myUsername}
          />
        )}
        {tab === 'cards' && rebuild.status === 'idle' && (
          <div className="cube-add-from-collection">
            <Button
              icon={<Plus width={14} height={14} strokeWidth={1.8} />}
              onClick={handleAddOpen}
            >
              Add from collection
            </Button>
          </div>
        )}
        {tab !== 'cards' && target.cube.picks.length === 0 && (
          <EmptyState tagline="This cube is empty." hint="Add cards from your collection first." />
        )}
        {tab === 'shopping' && target.cube.picks.length > 0 && (
          <CubeShoppingList target={target} loadPool={loadPool} />
        )}
        {tab === 'pull' && target.cube.picks.length > 0 && target.isPhysical && (
          <CubePullList cube={target} />
        )}
        {tab === 'pull' && target.cube.picks.length > 0 && !target.isPhysical && (
          <EmptyState
            tagline="Mark this cube physical first."
            hint="Pull lists come from cards reserved out of your binders."
            actions={
              <Button variant="primary" onClick={handleTogglePhysical}>
                Mark physical
              </Button>
            }
          />
        )}
      </div>

      {shareOpen && (
        <ShareDialog
          kind="cube"
          resourceId={target.id}
          resourceLabel={target.name}
          onClose={() => setShareOpen(false)}
        />
      )}
      {physicalConfirmOpen && (
        <ConfirmDialog
          title="Mark as a physical cube?"
          body={`Reserves one copy of each card in "${target.name}", so decks and binders stop counting them as available. Unmark it any time to free them.`}
          confirmLabel="Mark physical"
          onConfirm={confirmPhysical}
          onCancel={() => setPhysicalConfirmOpen(false)}
        />
      )}
      {rebuild.preview && (
        <ConfirmDialog
          title="Rebuild the rest?"
          body={rebuild.preview.body}
          confirmLabel="Rebuild"
          onConfirm={rebuild.apply}
          onCancel={rebuild.cancel}
        />
      )}
      {banTarget && (
        <ConfirmDialog
          title={`Ban ${banTarget.name}?`}
          body="Removes it now and keeps it out of future rebuilds. Unban it from the cube's menu."
          confirmLabel="Ban card"
          danger
          onConfirm={confirmBan}
          onCancel={() => setBanTarget(null)}
        />
      )}
      {swapTarget !== null && (
        <CubeCardPickerSheet
          title={`Swap ${swapCardName}`}
          candidates={swapList}
          loading={poolLoading}
          error={poolError}
          onRetry={() => void loadPool()}
          emptyMessage="Nothing in your collection fits this slot."
          pickLabel="Use"
          onPick={applySwap}
          onClose={dismissSwap}
        />
      )}
      {addOpen && (
        <CubeCardPickerSheet
          title="Add from collection"
          candidates={addCandidates}
          loading={poolLoading}
          error={poolError}
          onRetry={() => void loadPool()}
          emptyMessage={
            addQuery
              ? 'No owned cards match that search.'
              : 'Every eligible card in your collection is already in this cube.'
          }
          pickLabel="Add"
          search={{ value: addQuery, onChange: setAddQuery, placeholder: 'Search your collection' }}
          onPick={applyAdd}
          onClose={() => setAddOpen(false)}
        />
      )}
      {bannedOpen && (
        <Modal
          onClose={() => setBannedOpen(false)}
          className="modal cube-picker-dialog"
          backdropClassName="modal-backdrop--sheet"
          labelledBy="cube-banned-title"
        >
          <div className="modal-header">
            <h2 id="cube-banned-title">Banned cards</h2>
            <IconButton
              variant="quiet"
              label="Close"
              icon={<X width={20} height={20} strokeWidth={1.8} />}
              onClick={() => setBannedOpen(false)}
            />
          </div>
          <div className="modal-body cube-picker-body">
            {bannedIds.length === 0 ? (
              <p className="cube-picker-empty">No cards banned.</p>
            ) : (
              <ul className="cube-picker-list">
                {bannedIds.map((oracleId) => (
                  <li key={oracleId} className="cube-picker-row">
                    <span className="cube-picker-row-body cube-picker-row-body--static">
                      <span className="cube-row-name">
                        {nameByOracle.get(oracleId) ?? 'Unknown card'}
                      </span>
                    </span>
                    <Button onClick={() => cubeStore.unbanCard(target.id, oracleId)}>Unban</Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}
