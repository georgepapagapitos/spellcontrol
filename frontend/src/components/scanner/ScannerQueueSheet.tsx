import { useCallback, useMemo, useState } from 'react';
// This sheet is now also its own lazy chunk (the Add-cards sheet's Add-list
// review, T153), not only reached via CardScanner's chunk — so it needs its
// own stylesheet import rather than relying on a parent chunk to have loaded
// it (css-chunk-ownership.test.ts). Importing it twice (here and from
// CardScanner.tsx) is a no-op; Vite dedupes the CSS module.
import '@/styles/admin-scanner.css';
import {
  ArrowDownWideNarrow,
  Camera,
  Check,
  CheckSquare,
  Clock,
  ListChecks,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import type { ScryfallCard } from '@/deck-builder/types';
import { compileBinderCandidates, nextBinderMatchCompiled } from '@spellcontrol/binder-routing';
import type { BinderDef, Condition, Finish } from '@/types/index';
import { Modal } from '@/components/overlays/Modal';
import { OverflowMenu } from '@/components/overlays/OverflowMenu';
import { SearchPill } from '@/components/search/SearchPill';
import { SelectMenu } from '@/components/overlays/SelectMenu';
import { ADD_LANGUAGE_OPTIONS } from '@/components/card/PrintingPicker';
import { SegmentedControl } from '@/components/shared/form';
import { Button, IconButton } from '@/components/shared/Button';
import { Chip } from '@/components/shared/Chip';
import { conditionLabel, conditionShort } from '@/components/shared/CardRow';
import { useSearchCards } from '@/lib/search/use-search-cards';
import { useConfirm } from '@/components/overlays/use-confirm';
import { formatMoney } from '@/lib/collection/format-money';
import { formatRelativeTime } from '@/lib/util/format-time';
import {
  CONDITIONS,
  FINISH_LABELS,
  entryUnitPrice,
  finishUnitPrice,
} from '@/lib/scanner/scanner-feedback';
import { scryfallToEnrichedCard } from '@/lib/cards/scryfall-to-enriched';
import { bindersUseTags, useCardsWithTags } from '@/lib/cards/card-tags';
import { rekeyedId, type ScannedEntry } from '@/lib/scanner/use-scan-queue';
import { PROXY_HINT } from '@/lib/util/shared-copy';
import { useFocusOnOpen } from '@/lib/overlays/focus-intent';

/** Every scanner sheet sits over the full-screen camera, which is above the
 *  modal tier: `--over-sheet` lifts the backdrop past it. A bottom sheet on a
 *  phone, a centered dialog on anything wider. */
export const SCANNER_SHEET_BACKDROP = 'modal-backdrop--sheet modal-backdrop--over-sheet';

interface Props {
  entries: ScannedEntry[];
  /** For the per-row "where will this go" prediction (E457). Rows show no
   *  routing line at all when this is empty. */
  binders: BinderDef[];
  onClose: () => void;
  /** Open the edit sheet for one row. The parent owns it so the camera's
   *  last-scan panel can open the same sheet. */
  onEdit: (entryId: string) => void;
  onRemove: (ids: string[]) => void;
  onClearAll: () => void;
  onChangeFinish: (ids: string[], finish: Finish) => void;
  onChangeCondition: (ids: string[], condition: Condition) => void;
  onChangeLanguage: (ids: string[], language: string) => void;
  onChangeProxy: (ids: string[], proxy: boolean) => void;
  /** Add a card found by name. Goes through the same list as a scan. */
  onAddCard: (card: ScryfallCard) => void;
  /** Add rows to the collection: the given ids, or every row when omitted. */
  onConfirm: (ids?: string[]) => void;
  /**
   * Overrides the non-empty-state heading (default: "{N} cards scanned").
   * The Add-cards sheet's Review button (T153) passes "{N} cards" — this same
   * list can hold rows added from search, not just camera scans.
   */
  heading?: string;
  /**
   * Where the list was opened. `scanner` (the default) is the camera's list;
   * `add-list` is the Add cards sheet's Review, whose rows came from search or
   * a pasted list, so the copy drops the camera ("Keep adding", not "Keep
   * scanning").
   */
  source?: 'scanner' | 'add-list';
}

const COPY = {
  scanner: {
    emptyHeading: 'Scanned cards',
    dismiss: 'Keep scanning',
    emptyTitle: 'No cards scanned yet',
    emptyHint:
      'Each card you scan lands here, then files itself into your binders when you add it.',
    filterLabel: 'Filter scanned cards',
    noMatch: 'No scanned cards match',
  },
  'add-list': {
    emptyHeading: 'Cards to add',
    dismiss: 'Keep adding',
    emptyTitle: 'No cards here yet',
    emptyHint:
      'Cards you pick land here, then file themselves into your binders when you add them.',
    filterLabel: 'Filter cards',
    noMatch: 'No cards match',
  },
} as const;

type Mode = 'list' | 'search' | 'select';
type Sort = 'newest' | 'price';

function unitPrice(e: ScannedEntry): number | null {
  return entryUnitPrice(e);
}

/**
 * The row as the binder engine would see it, for `nextBinderMatchCompiled`
 * prediction only — never stored. Carries the row's own finish, condition,
 * language and proxy flag (not the printing's defaults) since a binder rule can filter on
 * them (a Foils binder on `finish`); a brand-new copy has no pins, exclusions
 * or deck allocation, which is exactly what `nextBinderMatch`'s semantics
 * assume for a fresh card.
 */
function entryToEnrichedCard(entry: ScannedEntry) {
  return {
    ...scryfallToEnrichedCard(entry.card, { finish: entry.finish }),
    condition: entry.condition,
    language: entry.language,
    proxy: entry.proxy,
  };
}

const countLabel = (n: number) => `${n} card${n === 1 ? '' : 's'}`;

/**
 * The scanned-cards list: a bottom sheet over the camera, like ManaBox's.
 *
 * Built for both ways of scanning. A booster box wants a list you can glance
 * down: newest first, identical cards stacked into one row (3×), each row big
 * enough to check the art. A few cards from the mail want a quick way into
 * each one: tap a row to edit it. Everything rare (select, sort, clear) sits
 * in the ⋮ menu, and "Clear the list" goes last in red behind a confirm
 * instead of standing in the footer.
 */
export function ScannerQueueSheet({
  entries,
  binders,
  onClose,
  onEdit,
  onRemove,
  onClearAll,
  onChangeFinish,
  onChangeCondition,
  onChangeLanguage,
  onChangeProxy,
  onAddCard,
  onConfirm,
  heading,
  source = 'scanner',
}: Props) {
  const copy = COPY[source];
  const [mode, setMode] = useState<Mode>('list');
  const [sort, setSort] = useState<Sort>('newest');
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [bulkEditOpen, setBulkEditOpen] = useState(false);
  const { confirm, dialog: confirmDialog } = useConfirm();

  // Compile every binder's filters ONCE per render pass (not once per row —
  // the list can hold a booster box), then predict each row's destination
  // against the compiled candidates. Recomputes only when the queue or the
  // binder set actually changes, not on filter/sort/select-mode churn.
  // Tag-decorated the same way BinderPage's cards are, so a "tag IS …" rule
  // predicts the binder the card will actually land in.
  const rowCards = useCardsWithTags(
    useMemo(() => entries.map(entryToEnrichedCard), [entries]),
    bindersUseTags(binders)
  );
  const binderMatches = useMemo(() => {
    const matches = new Map<string, BinderDef | null>();
    if (binders.length === 0) return matches;
    const compiled = compileBinderCandidates(binders);
    entries.forEach((e, i) => matches.set(e.id, nextBinderMatchCompiled(rowCards[i], compiled)));
    return matches;
  }, [entries, rowCards, binders]);

  const totalCount = entries.reduce((sum, e) => sum + e.qty, 0);
  const totalPrice = entries.reduce((sum, e) => sum + (unitPrice(e) ?? 0) * e.qty, 0);

  const rows = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const shown = q
      ? entries.filter(
          (e) => e.card.name.toLowerCase().includes(q) || e.card.set_name.toLowerCase().includes(q)
        )
      : entries;
    return [...shown].sort((a, b) =>
      sort === 'price'
        ? (unitPrice(b) ?? -1) - (unitPrice(a) ?? -1)
        : (b.addedAt ?? 0) - (a.addedAt ?? 0)
    );
  }, [entries, filter, sort]);

  // Rows can merge or disappear under a selection (a bulk finish or proxy
  // change re-keys them), so only ids still in the list count as selected.
  const selectedIds = entries.filter((e) => selected.has(e.id)).map((e) => e.id);

  // A bulk finish or proxy change re-keys each selected row (identity is
  // printing + finish + proxy), so move the selection to the ids the rows
  // land on; rows that merge land on one id and stay selected as one.
  const rekeySelection = (nextId: (e: ScannedEntry) => string) =>
    setSelected(new Set(entries.filter((e) => selected.has(e.id)).map(nextId)));
  const selectedCount = entries.filter((e) => selected.has(e.id)).reduce((n, e) => n + e.qty, 0);

  const toggle = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const leaveSelect = () => {
    setMode('list');
    setSelected(new Set());
  };

  const clearAll = async () => {
    const ok = await confirm({
      title: `Clear ${countLabel(totalCount)}?`,
      body: "These cards aren't in your collection yet. This can't be undone.",
      confirmLabel: 'Clear',
      cancelLabel: 'Keep them',
      danger: true,
      backdropClassName: 'modal-backdrop--over-sheet',
    });
    if (ok) onClearAll();
  };

  const removeSelected = async () => {
    const ok = await confirm({
      title: `Remove ${countLabel(selectedCount)}?`,
      body: "These cards aren't in your collection yet. This can't be undone.",
      confirmLabel: 'Remove',
      cancelLabel: 'Keep them',
      danger: true,
      backdropClassName: 'modal-backdrop--over-sheet',
    });
    if (!ok) return;
    onRemove(selectedIds);
    leaveSelect();
  };

  const title =
    mode === 'select'
      ? `${countLabel(selectedCount)} selected`
      : totalCount > 0
        ? (heading ?? `${countLabel(totalCount)} scanned`)
        : copy.emptyHeading;

  return (
    <Modal
      onClose={onClose}
      className="modal scanner-list-sheet"
      backdropClassName={SCANNER_SHEET_BACKDROP}
      labelledBy="scanner-list-title"
    >
      <div className="modal-header scanner-sheet-head">
        <div className="scanner-sheet-heading">
          <h2 id="scanner-list-title">{title}</h2>
          {mode !== 'select' && totalCount > 0 && (
            <span className="scanner-sheet-sub">{formatMoney(totalPrice)} total</span>
          )}
          {mode === 'select' && <span className="scanner-sheet-sub">Tap cards to select them</span>}
        </div>
        {mode === 'select' ? (
          <Button onClick={leaveSelect}>Done</Button>
        ) : (
          <>
            {totalCount > 0 && (
              <OverflowMenu
                ariaLabel="More list actions"
                items={[
                  { label: 'Select cards', icon: ListChecks, onClick: () => setMode('select') },
                  sort === 'newest'
                    ? {
                        label: 'Sort by price',
                        icon: ArrowDownWideNarrow,
                        onClick: () => setSort('price'),
                      }
                    : { label: 'Sort by newest', icon: Clock, onClick: () => setSort('newest') },
                  {
                    label: 'Clear the list',
                    icon: Trash2,
                    danger: true,
                    onClick: () => void clearAll(),
                  },
                ]}
              />
            )}
            <IconButton
              variant="quiet"
              onClick={onClose}
              label="Close"
              icon={<X width={20} height={20} strokeWidth={1.8} />}
            />
          </>
        )}
      </div>

      {mode === 'search' ? (
        <AddByName onAddCard={onAddCard} onDone={() => setMode('list')} />
      ) : (
        <>
          {mode === 'list' && totalCount > 0 && (
            <div className="scanner-sheet-tools">
              <SearchPill
                className="scanner-sheet-filter"
                inputType="text"
                placeholder="Filter cards"
                value={filter}
                onChange={setFilter}
                ariaLabel={copy.filterLabel}
              />
              <Button
                icon={<Plus width={14} height={14} strokeWidth={1.8} />}
                onClick={() => setMode('search')}
              >
                Add by name
              </Button>
            </div>
          )}

          <div className="modal-body scanner-sheet-body">
            {totalCount === 0 ? (
              <div className="scanner-sheet-empty">
                {source === 'scanner' ? (
                  <Camera width={32} height={32} strokeWidth={1.6} aria-hidden />
                ) : (
                  <ListChecks width={32} height={32} strokeWidth={1.6} aria-hidden />
                )}
                <p className="scanner-sheet-empty-title">{copy.emptyTitle}</p>
                <p className="scanner-sheet-empty-hint">{copy.emptyHint}</p>
                <Button
                  icon={<Plus width={14} height={14} strokeWidth={1.8} />}
                  onClick={() => setMode('search')}
                >
                  Add by name
                </Button>
              </div>
            ) : rows.length === 0 ? (
              <p className="scanner-sheet-none">
                {copy.noMatch} “{filter.trim()}”.
              </p>
            ) : (
              <ul className="scan-rows">
                {rows.map((e) => (
                  <ScanRow
                    key={e.id}
                    entry={e}
                    showBinderRouting={binders.length > 0}
                    binderMatch={binderMatches.get(e.id) ?? null}
                    selecting={mode === 'select'}
                    selected={selected.has(e.id)}
                    onToggle={() => toggle(e.id)}
                    onEdit={() => onEdit(e.id)}
                    onRemove={() => onRemove([e.id])}
                  />
                ))}
              </ul>
            )}
          </div>

          <div className="modal-footer scanner-sheet-foot">
            {mode === 'select' ? (
              <>
                <Button
                  className="scanner-danger-btn"
                  icon={<Trash2 width={14} height={14} strokeWidth={1.8} />}
                  disabled={selectedIds.length === 0}
                  onClick={() => void removeSelected()}
                >
                  Remove
                </Button>
                <Button
                  icon={<Pencil width={14} height={14} strokeWidth={1.8} />}
                  disabled={selectedIds.length === 0}
                  onClick={() => setBulkEditOpen(true)}
                >
                  Edit
                </Button>
                <Button
                  variant="primary"
                  className="scanner-sheet-add"
                  icon={<Plus width={14} height={14} strokeWidth={1.8} />}
                  disabled={selectedIds.length === 0}
                  onClick={() => onConfirm(selectedIds)}
                >
                  Add {countLabel(selectedCount)}
                </Button>
              </>
            ) : (
              <>
                <Button onClick={onClose}>{copy.dismiss}</Button>
                <Button
                  variant="primary"
                  className="scanner-sheet-add"
                  icon={<Plus width={14} height={14} strokeWidth={1.8} />}
                  disabled={totalCount === 0}
                  onClick={() => onConfirm()}
                >
                  {totalCount > 0 ? `Add ${countLabel(totalCount)}` : 'Add cards'}
                </Button>
              </>
            )}
          </div>
        </>
      )}

      {bulkEditOpen && (
        <BulkEdit
          count={selectedCount}
          onFinish={(f) => {
            onChangeFinish(selectedIds, f);
            rekeySelection((e) => rekeyedId(e.card, f, e.proxy));
          }}
          onCondition={(c) => onChangeCondition(selectedIds, c)}
          onLanguage={(l) => onChangeLanguage(selectedIds, l)}
          onProxy={(p) => {
            onChangeProxy(selectedIds, p);
            rekeySelection((e) => rekeyedId(e.card, e.finish, p));
          }}
          onClose={() => setBulkEditOpen(false)}
        />
      )}
      {confirmDialog}
    </Modal>
  );
}

function ScanRow({
  entry,
  showBinderRouting,
  binderMatch,
  selecting,
  selected,
  onToggle,
  onEdit,
  onRemove,
}: {
  entry: ScannedEntry;
  /** False when the user has no binders at all — hides the routing line. */
  showBinderRouting: boolean;
  /** The binder this row would route to, or null for "matched no binder". */
  binderMatch: BinderDef | null;
  selecting: boolean;
  selected: boolean;
  onToggle: () => void;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const { card } = entry;
  const img = card.image_uris?.normal || card.card_faces?.[0]?.image_uris?.normal;
  const unit = unitPrice(entry);
  const condition = entry.condition ?? 'nm';
  const body = (
    <>
      <span className="scan-row-thumb">
        {img ? <img src={img} alt="" loading="lazy" /> : <span>{card.name}</span>}
        {selecting && (
          <span className={`scan-row-check${selected ? ' is-on' : ''}`} aria-hidden>
            {selected && <Check width={16} height={16} strokeWidth={2} />}
          </span>
        )}
      </span>
      <span className="scan-row-body">
        <span className="scan-row-name">
          <span className="scan-row-qty">{entry.qty}×</span> {card.name}
        </span>
        <span className="scan-row-meta">
          {card.set_name} · #{card.collector_number ?? '—'}
        </span>
        <span className="scan-row-tags">
          <Chip className={`scan-row-tag finish-${entry.finish}`}>
            {FINISH_LABELS[entry.finish]}
          </Chip>
          <Chip className="scan-row-tag" title={conditionLabel(condition)}>
            {conditionShort(condition)}
          </Chip>
          {entry.language && (
            <Chip className="scan-row-tag" title="Language">
              {entry.language.toUpperCase()}
            </Chip>
          )}
          {entry.proxy && (
            <Chip
              className="scan-row-tag"
              title={`Proxy, priced at ${formatMoney(0, { wholeDollars: true })}`}
            >
              Proxy
            </Chip>
          )}
        </span>
        {showBinderRouting && (
          <span className="scan-row-binder">
            <span
              className={`scan-row-binder-pip${binderMatch ? '' : ' scan-row-binder-pip--empty'}`}
              style={binderMatch ? { background: binderMatch.color } : undefined}
              aria-hidden="true"
            />
            {binderMatch ? binderMatch.name : 'Matched no binder'}
          </span>
        )}
        {entry.addedAt ? (
          <span className="scan-row-meta">{capitalize(formatRelativeTime(entry.addedAt))}</span>
        ) : null}
      </span>
      <span className="scan-row-price">{unit != null ? formatMoney(unit * entry.qty) : '—'}</span>
    </>
  );

  if (selecting) {
    // Picking rows out of a list is a checkbox's job (STYLE_GUIDE § Config
    // surfaces). The whole row is its label.
    return (
      <li className={`scan-row${selected ? ' is-selected' : ''}`}>
        <label className="scan-row-main">
          <input
            type="checkbox"
            checked={selected}
            onChange={onToggle}
            className="scan-row-input overlay-input"
          />
          {body}
        </label>
      </li>
    );
  }

  return (
    <li className="scan-row">
      <button
        type="button"
        className="scan-row-main"
        onClick={onEdit}
        aria-label={`Edit ${entry.qty} ${card.name}, ${card.set_name}`}
      >
        {body}
        <span className="scan-row-pencil" aria-hidden>
          <Pencil width={18} height={18} strokeWidth={2} />
        </span>
      </button>
      <IconButton
        className="scan-row-remove"
        label={`Remove ${card.name}`}
        title={false}
        icon={<Trash2 width={18} height={18} strokeWidth={2} />}
        onClick={onRemove}
      />
    </li>
  );
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** For a card the camera won't read: search every card by name, tap to add.
 *  Replaces the list while it's open, then Done goes back. */
function AddByName({
  onAddCard,
  onDone,
}: {
  onAddCard: (card: ScryfallCard) => void;
  onDone: () => void;
}) {
  // The person tapped Add by name in order to type. The field mounts in that
  // tap's render, so the phone keyboard opens with it.
  const focusSearch = useFocusOnOpen('type');
  const [query, setQuery] = useState('');
  // Printing ids added while the search is open: flips the row's + to a ✓ so
  // the tap registers without the results reshuffling.
  const [added, setAdded] = useState<Set<string>>(() => new Set());
  const { results, loading, error } = useSearchCards(query, 40);
  const searching = query.trim().length >= 2;

  return (
    <>
      <div className="scanner-sheet-tools">
        {/* inputType="text", not "search": Android paints a native search
            field with an opaque background that ignores author styles. */}
        <SearchPill
          className="scanner-sheet-filter"
          inputType="text"
          placeholder="Search all cards"
          value={query}
          onChange={setQuery}
          ariaLabel="Search all cards to add one"
          autoFocus={focusSearch}
          inputProps={{ inputMode: 'search' }}
        />
      </div>
      <div className="modal-body scanner-sheet-body">
        {!searching ? (
          <p className="scanner-sheet-none">Type a card name to find it.</p>
        ) : loading && results.length === 0 ? (
          <p className="scanner-sheet-none">Searching…</p>
        ) : error ? (
          <p className="scanner-sheet-none" role="alert">
            {error}
          </p>
        ) : results.length === 0 ? (
          <p className="scanner-sheet-none">No cards match “{query.trim()}”.</p>
        ) : (
          <ul className="scan-results">
            {results.map((c) => {
              const img = c.image_uris?.small || c.card_faces?.[0]?.image_uris?.small;
              const isAdded = added.has(c.id);
              const unit = finishUnitPrice(c.prices, 'nonfoil');
              const price = unit != null ? formatMoney(unit) : null;
              return (
                <li key={c.id} className="scan-result">
                  <span className="scan-result-thumb">
                    {img ? <img src={img} alt="" loading="lazy" /> : null}
                  </span>
                  <span className="scan-result-body">
                    <span className="scan-row-name">{c.name}</span>
                    <span className="scan-row-meta">
                      {c.set_name} · #{c.collector_number ?? '—'}
                    </span>
                  </span>
                  {price && <span className="scan-result-price">{price}</span>}
                  <Button
                    className={isAdded ? 'scan-result-add is-added' : 'scan-result-add'}
                    icon={
                      isAdded ? (
                        <Check width={14} height={14} strokeWidth={1.8} />
                      ) : (
                        <Plus width={14} height={14} strokeWidth={1.8} />
                      )
                    }
                    onClick={() => {
                      onAddCard(c);
                      setAdded((prev) => new Set(prev).add(c.id));
                    }}
                    aria-label={`Add ${c.name}, ${c.set_name}`}
                  >
                    {isAdded ? 'Added' : 'Add'}
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <div className="modal-footer scanner-sheet-foot">
        <Button variant="primary" className="scanner-sheet-add" onClick={onDone}>
          Done
        </Button>
      </div>
    </>
  );
}

/** Edit several rows at once from select mode. Each tap applies at once;
 *  there's nothing to save. Finish clamps per card to what its printing has. */
function BulkEdit({
  count,
  onFinish,
  onCondition,
  onLanguage,
  onProxy,
  onClose,
}: {
  count: number;
  onFinish: (finish: Finish) => void;
  onCondition: (condition: Condition) => void;
  onLanguage: (language: string) => void;
  onProxy: (proxy: boolean) => void;
  onClose: () => void;
}) {
  const [proxy, setProxy] = useState<'real' | 'proxy' | ''>('');
  const [finish, setFinish] = useState<Finish | ''>('');
  const [condition, setCondition] = useState<Condition | ''>('');
  const [language, setLanguage] = useState('');
  return (
    <Modal
      onClose={onClose}
      className="modal scanner-edit-sheet"
      backdropClassName={SCANNER_SHEET_BACKDROP}
      labelledBy="scanner-bulk-title"
    >
      <div className="modal-header scanner-sheet-head">
        <div className="scanner-sheet-heading">
          <h2 id="scanner-bulk-title">Edit {countLabel(count)}</h2>
        </div>
        <IconButton
          variant="quiet"
          onClick={onClose}
          label="Close"
          icon={<X width={20} height={20} strokeWidth={1.8} />}
        />
      </div>
      <div className="modal-body scanner-edit-body">
        <div className="scanner-edit-field">
          <span className="form-field-label">Finish</span>
          <SegmentedControl<Finish | ''>
            ariaLabel="Finish for the selected cards"
            value={finish}
            options={[
              { value: 'nonfoil', label: FINISH_LABELS.nonfoil },
              { value: 'foil', label: FINISH_LABELS.foil },
            ]}
            onChange={(f) => {
              if (!f) return;
              setFinish(f);
              onFinish(f);
            }}
          />
          <p className="form-field-hint">A card with no foil printing stays Non-foil.</p>
        </div>
        <div className="scanner-edit-field">
          <span className="form-field-label">Condition</span>
          <SelectMenu<string>
            ariaLabel="Condition for the selected cards"
            value={condition}
            placeholder="Choose a condition"
            options={CONDITIONS.map((c) => ({ value: c, label: conditionLabel(c) }))}
            onChange={(c) => {
              setCondition(c as Condition);
              onCondition(c as Condition);
            }}
          />
        </div>
        <div className="scanner-edit-field">
          <span className="form-field-label">Language</span>
          <SelectMenu
            ariaLabel="Language for the selected cards"
            value={language}
            placeholder="Choose a language"
            options={ADD_LANGUAGE_OPTIONS.filter((o) => o.value !== '')}
            onChange={(l) => {
              setLanguage(l);
              onLanguage(l);
            }}
          />
        </div>
        <div className="scanner-edit-field">
          <span className="form-field-label">Proxy</span>
          <SegmentedControl<'real' | 'proxy' | ''>
            ariaLabel="Real cards or proxies for the selected cards"
            value={proxy}
            options={[
              { value: 'real', label: 'Real' },
              { value: 'proxy', label: 'Proxy' },
            ]}
            onChange={(p) => {
              if (!p) return;
              setProxy(p);
              onProxy(p === 'proxy');
            }}
          />
          <p className="form-field-hint">{PROXY_HINT}</p>
        </div>
      </div>
      <div className="modal-footer scanner-sheet-foot">
        <Button
          variant="primary"
          className="scanner-sheet-add"
          icon={<CheckSquare width={14} height={14} strokeWidth={1.8} />}
          onClick={onClose}
        >
          Done
        </Button>
      </div>
    </Modal>
  );
}
