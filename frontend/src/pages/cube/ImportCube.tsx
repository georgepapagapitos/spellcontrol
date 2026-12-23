import { countCards } from '@/lib/util/format-count';
import { useCallback, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { NameInputDialog } from '@/components/overlays/NameInputDialog';
import { useCubeStore } from '../../store/cube';
import { useToastsStore } from '../../store/toasts';
import { Tabs } from '@/components/overlays/Tabs';
import { StackedBar } from '../../components/shared/MeterBar';
import { CardPreview } from '@/components/card/CardPreview';
import type { EnrichedCard } from '../../types';
import type { ScryfallCard } from '@/deck-builder/types';
import { userMessage } from '@/lib/util/user-error';
import { getCardsByNames } from '../../deck-builder/services/scryfall/client';
import {
  fetchCubeCobraCube,
  overlayOwnership,
  ImportedCube,
  OwnershipOverlay,
  CubeImportError,
} from '../../lib/cube/import';
import {
  buildMyVersion,
  cubeFromImported,
  type BuildMyVersionResult as BuildMyVersionData,
} from '../../lib/cube/build-my-version';
import { importPastedCube } from '../../lib/cube/paste-import';
import { useOwnedCubePool } from '../../lib/cube/use-owned-pool';
import { DEFAULT_POOL_FILTERS } from '../../lib/cube/pool-filters';
import { BuildMyVersionResult } from './BuildMyVersionResult';
import {
  useOwnershipFor,
  CubeLoadingBlock,
  CubeErrorBlock,
  cubeCardToEnriched,
  OwnRowBadge,
} from './shared';
import { Button } from '@/components/shared/Button';

type OwnFilter = 'all' | 'owned' | 'in-other-deck' | 'unowned';
type BuildStatus = 'idle' | 'working' | 'done' | 'error';

/** "8 Forest" plus one Forest reads "Left out 7 extra copies: 7 Forest." */
function leftOutLines(extras: { name: string; count: number }[], zeroed: string[]): string[] {
  const lines: string[] = [];
  const total = extras.reduce((n, e) => n + e.count, 0);
  if (total > 0) {
    const named = extras.slice(0, 5).map((e) => `${e.count.toLocaleString()} ${e.name}`);
    lines.push(
      `A cube holds one of each card. Left out ${total.toLocaleString()} extra ${total === 1 ? 'copy' : 'copies'}: ${named.join(', ')}${extras.length > 5 ? ', and more' : ''}.`
    );
  }
  if (zeroed.length > 0) {
    lines.push(
      `Skipped ${zeroed.length === 1 ? 'a line' : `${zeroed.length.toLocaleString()} lines`} with a quantity of 0: ${zeroed.slice(0, 5).join(', ')}${zeroed.length > 5 ? ', and more' : ''}.`
    );
  }
  return lines;
}

export function ImportCube() {
  const { ownershipFor, copyFor } = useOwnershipFor();
  const navigate = useNavigate();
  const saveDirectly = useCubeStore((s) => s.saveDirectly);
  const pushToast = useToastsStore((s) => s.push);
  const [saveOpen, setSaveOpen] = useState(false);
  const [url, setUrl] = useState('');
  const [status, setStatus] = useState<'idle' | 'working' | 'done' | 'error'>('idle');
  const [error, setError] = useState('');
  const [canRetry, setCanRetry] = useState(true);
  const [result, setResult] = useState<{ cube: ImportedCube; overlay: OwnershipOverlay } | null>(
    null
  );
  const [pasteText, setPasteText] = useState('');
  const [unresolved, setUnresolved] = useState<string[]>([]);
  /** What a pasted list held that the cube won't: extra copies, zero lines. */
  const [leftOut, setLeftOut] = useState<string[]>([]);
  const [filter, setFilter] = useState<OwnFilter>('all');
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);

  // Build my version draws on the default pool (available cards, no caps).
  const { load: loadOwnedPool, uniqueNames } = useOwnedCubePool(DEFAULT_POOL_FILTERS);
  const hasCollection = uniqueNames.length > 0;
  const [buildStatus, setBuildStatus] = useState<BuildStatus>('idle');
  const [buildError, setBuildError] = useState('');
  const [buildFetchProgress, setBuildFetchProgress] = useState<{
    fetched: number;
    total: number;
  } | null>(null);
  const [myVersion, setMyVersion] = useState<BuildMyVersionData | null>(null);
  const [myVersionEnriched, setMyVersionEnriched] = useState<Map<string, ScryfallCard>>(new Map());

  const run = useCallback(async () => {
    if (!url.trim()) return;
    setStatus('working');
    setError('');
    setCanRetry(true);
    try {
      const cube = await fetchCubeCobraCube(url);
      const overlay = overlayOwnership(cube.cards, ownershipFor);
      setResult({ cube, overlay });
      setUnresolved([]);
      setLeftOut([]);
      setStatus('done');
      setBuildStatus('idle');
      setMyVersion(null);
    } catch (e) {
      setError(e instanceof CubeImportError ? e.message : "Couldn't import that cube. Try again.");
      setStatus('error');
    }
  }, [url, ownershipFor]);

  const runPaste = useCallback(async () => {
    if (!pasteText.trim()) return;
    setStatus('working');
    setError('');
    setCanRetry(true);
    try {
      const { cube, unresolved: missed, extras, zeroed } = await importPastedCube(pasteText);
      setResult({ cube, overlay: overlayOwnership(cube.cards, ownershipFor) });
      setUnresolved(missed);
      setLeftOut(leftOutLines(extras, zeroed));
      setStatus('done');
      setBuildStatus('idle');
      setMyVersion(null);
    } catch (e) {
      setError(
        e instanceof CubeImportError
          ? e.message
          : userMessage(e, "Couldn't import that list. Try again.")
      );
      setCanRetry(!(e instanceof CubeImportError) || e.retry);
      setStatus('error');
    }
  }, [pasteText, ownershipFor]);

  const buildMine = useCallback(async () => {
    if (!result) return;
    setBuildStatus('working');
    setBuildError('');
    setBuildFetchProgress(null);
    try {
      const pool = await loadOwnedPool((fetched, total) =>
        setBuildFetchProgress({ fetched, total })
      );
      setBuildFetchProgress(null);
      if (!pool) throw new Error("Couldn't load your collection's cards. Try again.");
      const mine = buildMyVersion(result.cube, pool);
      const names = [...new Set(mine.cube.picks.map((p) => p.card.name))];
      const enriched = await getCardsByNames(names);
      setMyVersion(mine);
      setMyVersionEnriched(enriched);
      setBuildStatus('done');
    } catch (e) {
      setBuildError(userMessage(e, "Couldn't build your version. Try again."));
      setBuildStatus('error');
    }
  }, [result, loadOwnedPool]);

  // A pasted list saves as a draft cube: every matched card, no copies reserved
  // (the cube's own page offers "physical" once it exists).
  const saveAsCube = useCallback(
    (name: string) => {
      if (!result) return;
      const { size, cube } = cubeFromImported(result.cube);
      const id = saveDirectly(name, size, cube, false, [], {
        synergyLevel: 0,
        filters: DEFAULT_POOL_FILTERS,
      });
      setSaveOpen(false);
      pushToast({ message: `Saved "${name}"`, tone: 'success' });
      navigate(`/decks/cube/${id}`);
    },
    [result, saveDirectly, pushToast, navigate]
  );

  const rows = useMemo(() => {
    if (!result) return [];
    if (filter === 'all') return result.overlay.rows;
    // The "In a deck" tab is the committed-elsewhere bucket — its count includes
    // cube-reserved copies, so the filter must match those too.
    if (filter === 'in-other-deck') {
      return result.overlay.rows.filter(
        (r) => r.ownership === 'in-other-deck' || r.ownership === 'in-cube'
      );
    }
    return result.overlay.rows.filter((r) => r.ownership === filter);
  }, [result, filter]);

  // Build EnrichedCard[] from import rows for CardPreview (minimal shape — no Scryfall fetch).
  const previewCards = useMemo<EnrichedCard[]>(
    () => rows.map((r) => cubeCardToEnriched(r.card)),
    [rows]
  );

  return (
    <div className="cube-import">
      <form
        className="cube-import-form"
        onSubmit={(e) => {
          e.preventDefault();
          run();
        }}
      >
        <input
          type="url"
          inputMode="url"
          className="cube-input"
          placeholder="cubecobra.com/cube/…"
          aria-label="CubeCobra cube link"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
        <Button variant="primary" type="submit" disabled={status === 'working' || !url.trim()}>
          {status === 'working' ? 'Importing…' : 'Import'}
        </Button>
      </form>

      <form
        className="cube-import-paste"
        onSubmit={(e) => {
          e.preventDefault();
          runPaste();
        }}
      >
        <label htmlFor="cube-paste-list" className="cube-import-hint">
          Or paste a card list: one card per line, a Draftmancer cube file, or a CubeCobra CSV.
        </label>
        <textarea
          id="cube-paste-list"
          className="cube-input cube-paste-input"
          rows={6}
          spellCheck={false}
          value={pasteText}
          onChange={(e) => setPasteText(e.target.value)}
        />
        <Button
          variant="primary"
          type="submit"
          disabled={status === 'working' || !pasteText.trim()}
        >
          {status === 'working' ? 'Importing…' : 'Import list'}
        </Button>
      </form>

      {/* aria-live region: always in DOM so screen readers catch transitions */}
      <div aria-live="polite" aria-atomic="true">
        {status === 'working' && (
          <CubeLoadingBlock
            fetchProgress={null}
            finalizingLabel="Fetching the cube and matching your collection…"
          />
        )}

        {status === 'error' && (
          <CubeErrorBlock
            error={error}
            onRetry={!canRetry ? undefined : pasteText.trim() && !url.trim() ? runPaste : run}
          />
        )}
      </div>

      {status === 'done' && result && (
        <section className="cube-result" aria-label="Imported cube ownership">
          <div className="cube-result-head">
            <div>
              <h2>{result.cube.name}</h2>
              <p className="cube-result-sub">
                {countCards(result.cube.cardCount)}
                {result.cube.id !== 'pasted' &&
                  ` · ${result.cube.likeCount.toLocaleString()} likes on CubeCobra`}
              </p>
              {unresolved.length > 0 && (
                <p className="cube-import-hint" role="status">
                  Couldn't match {unresolved.length} {unresolved.length === 1 ? 'name' : 'names'}:{' '}
                  {unresolved.slice(0, 5).join(', ')}
                  {unresolved.length > 5 ? ', and more' : ''}.
                </p>
              )}
              {leftOut.map((line) => (
                <p key={line} className="cube-import-hint" role="status">
                  {line}
                </p>
              ))}
            </div>
            <div className="cube-pct">
              <strong>{Math.round(result.overlay.pctComplete * 100)}%</strong>
              <span>you can build now</span>
            </div>
          </div>

          <div className="cube-balance">
            <StackedBar
              size="md"
              max={result.cube.cards.length}
              segments={[
                {
                  key: 'owned',
                  value: result.overlay.owned,
                  color: 'var(--success)',
                  title: `Owned: ${result.overlay.owned}`,
                },
                {
                  key: 'deck',
                  value: result.overlay.inDeck,
                  color: 'var(--warn-text)',
                  title: `In a deck: ${result.overlay.inDeck}`,
                },
                {
                  key: 'missing',
                  value: result.overlay.missing,
                  color: 'var(--text-muted)',
                  title: `Missing: ${result.overlay.missing}`,
                },
              ]}
            />
            <ul className="cube-legend">
              <li>
                <span
                  className="cube-swatch"
                  style={{ background: 'var(--success)' }}
                  aria-hidden
                />
                Owned <strong>{result.overlay.owned}</strong>
              </li>
              <li>
                <span
                  className="cube-swatch"
                  style={{ background: 'var(--warn-text)' }}
                  aria-hidden
                />
                In a deck <strong>{result.overlay.inDeck}</strong>
              </li>
              <li>
                <span
                  className="cube-swatch"
                  style={{ background: 'var(--text-muted)' }}
                  aria-hidden
                />
                Missing <strong>{result.overlay.missing}</strong>
              </li>
            </ul>
          </div>

          <Tabs
            ariaLabel="Filter cards by ownership"
            variant="scrollable"
            value={filter}
            onChange={(f) => {
              setFilter(f);
              setPreviewIndex(null);
            }}
            tabs={[
              { id: 'all', label: 'All', count: result.overlay.rows.length },
              { id: 'owned', label: 'Owned', count: result.overlay.owned },
              { id: 'in-other-deck', label: 'In a deck', count: result.overlay.inDeck },
              { id: 'unowned', label: 'Missing', count: result.overlay.missing },
            ]}
          />
          <ul className="cube-rows cube-import-rows">
            {rows.map((r, idx) => (
              <li key={r.card.oracleId || r.card.name} className="cube-row">
                <button
                  type="button"
                  className="cube-row-interactive"
                  aria-label={`Open preview for ${r.card.name}`}
                  onClick={() => setPreviewIndex(idx)}
                >
                  {r.card.image ? (
                    <img src={r.card.image} alt="" loading="lazy" className="cube-row-thumb" />
                  ) : (
                    <span className="cube-row-thumb cube-row-thumb-ph" aria-hidden />
                  )}
                  <div className="cube-row-body">
                    <span className="cube-row-title">
                      <span className="cube-row-name">{r.card.name}</span>
                      <OwnRowBadge own={r.ownership} showUnowned />
                    </span>
                    <span className="cube-row-reason">{r.card.typeLine}</span>
                  </div>
                </button>
              </li>
            ))}
          </ul>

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
        </section>
      )}

      {status === 'done' && result && result.cube.id === 'pasted' && (
        <div className="cube-build-mine">
          <Button onClick={() => setSaveOpen(true)}>Save as a new cube</Button>
          <p className="cube-build-mine-hint">
            {result.cube.cardCount === 1
              ? 'Keeps the matched card as a cube you can edit and draft from.'
              : `Keeps all ${result.cube.cardCount.toLocaleString()} matched cards as a cube you can edit and draft from.`}
          </p>
        </div>
      )}
      {saveOpen && result && (
        <NameInputDialog
          title="Save as a new cube"
          label="Cube name"
          initialValue="Pasted cube"
          confirmLabel="Save"
          onSubmit={saveAsCube}
          onCancel={() => setSaveOpen(false)}
        />
      )}

      {status === 'done' && result && (
        <div className="cube-build-mine">
          {hasCollection ? (
            <>
              <Button variant="primary" onClick={buildMine} disabled={buildStatus === 'working'}>
                {buildStatus === 'working'
                  ? 'Building…'
                  : myVersion
                    ? 'Build my version again'
                    : 'Build my version'}
              </Button>
              <p className="cube-build-mine-hint">
                Keeps the cards you own and swaps in your closest match for the rest.
              </p>
            </>
          ) : (
            <p className="cube-import-hint">Import your collection to build your version.</p>
          )}
        </div>
      )}

      <div aria-live="polite" aria-atomic="true">
        {buildStatus === 'working' && (
          <CubeLoadingBlock
            fetchProgress={buildFetchProgress}
            lookupLabel="Looking up your cards"
            finalizingLabel="Matching the cube to your collection…"
          />
        )}
        {buildStatus === 'error' && <CubeErrorBlock error={buildError} onRetry={buildMine} />}
      </div>

      {buildStatus === 'done' && myVersion && result && (
        <BuildMyVersionResult
          imported={result.cube}
          result={myVersion}
          enrichedMap={myVersionEnriched}
          copyFor={copyFor}
        />
      )}
    </div>
  );
}
