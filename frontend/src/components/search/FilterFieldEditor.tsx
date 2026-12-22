/**
 * Shared filter-field rows used by both BinderEditor's FilterGroupFields and
 * CollectionFiltersDialog. Extracts the common ChipExpressionBuilder rows and
 * a deduplicated NumberRangeInput so neither consumer has to define its own.
 *
 * CMC and Price rows are NOT rendered here — both consumers position them
 * differently relative to other controls, so they use the exported
 * NumberRangeInput directly. FilterFieldEditor covers the rows that are
 * structurally identical in both consumers.
 */
import { useCallback, useMemo, useState, type ReactNode } from 'react';
import type { BinderFilter, ChipExpression, ScryfallQueryRule } from '@/types/index';
import { SUPERTYPES, TYPES } from '@spellcontrol/binder-routing';
import { FINISH_LABELS } from '@/lib/scanner/scanner-feedback';
import { cardTagLabel, listCardTags, useCardTagsReady } from '@/lib/cards/card-tags';
import { searchCardsLive } from '@/deck-builder/services/scryfall/client';
import { ChipExpressionBuilder } from './ChipExpressionBuilder';
import { ChipsChoice } from './ChipsChoice';
import { X } from 'lucide-react';
import { InfoTip } from '@/components/overlays/InfoTip';
import { useRuleFieldVisibility } from './RuleFieldContext';
import {
  filterFieldSpec,
  type FilterFieldGroup,
  type FilterFieldId,
} from '@/lib/search/filter-fields';
import { Field } from '@/components/shared/form';
import { Button, IconButton } from '@/components/shared/Button';
import '@/styles/rule-editor.css';

const EMPTY_EXPR: ChipExpression = { chips: [], joiners: [] };

// ── Closed-vocabulary option lists ──────────────────────────────────────────
// Defined once here so neither BinderEditor nor CollectionFiltersDialog needs
// its own copy. Shape is `{ value, label }` — matches ChipExpressionBuilder's
// `options` prop directly.

const SHARED_FORMAT_OPTIONS = [
  { value: 'standard', label: 'Standard' },
  { value: 'pioneer', label: 'Pioneer' },
  { value: 'modern', label: 'Modern' },
  { value: 'legacy', label: 'Legacy' },
  { value: 'vintage', label: 'Vintage' },
  { value: 'commander', label: 'Commander' },
  { value: 'pauper', label: 'Pauper' },
];

const SHARED_LAYOUT_OPTIONS = [
  { value: 'normal', label: 'Normal' },
  { value: 'split', label: 'Split' },
  { value: 'flip', label: 'Flip' },
  { value: 'transform', label: 'Transform' },
  { value: 'modal_dfc', label: 'Modal DFC' },
  { value: 'adventure', label: 'Adventure' },
  { value: 'meld', label: 'Meld' },
  { value: 'leveler', label: 'Leveler' },
  { value: 'saga', label: 'Saga' },
  { value: 'planar', label: 'Planar' },
  { value: 'scheme', label: 'Scheme' },
  { value: 'vanguard', label: 'Vanguard' },
  { value: 'token', label: 'Token' },
  { value: 'double_faced_token', label: 'DFC token' },
  { value: 'emblem', label: 'Emblem' },
  { value: 'augment', label: 'Augment' },
  { value: 'host', label: 'Host' },
  { value: 'class', label: 'Class' },
];

const SHARED_TREATMENT_OPTIONS = [
  { value: 'fullart', label: 'Full art' },
  { value: 'extendedart', label: 'Extended art' },
  { value: 'showcase', label: 'Showcase' },
  { value: 'etched', label: 'Etched' },
  { value: 'inverted', label: 'Inverted' },
];

const SHARED_BORDER_OPTIONS = [
  { value: 'black', label: 'Black' },
  { value: 'white', label: 'White' },
  { value: 'borderless', label: 'Borderless' },
  { value: 'silver', label: 'Silver' },
  { value: 'gold', label: 'Gold' },
];

const SHARED_FINISH_OPTIONS = [
  { value: 'nonfoil', label: FINISH_LABELS.nonfoil },
  { value: 'foil', label: FINISH_LABELS.foil },
  { value: 'etched', label: FINISH_LABELS.etched },
];

/**
 * Pair of min/max number inputs. Shared between BinderEditor and
 * CollectionFiltersDialog — previously each file kept its own copy.
 */
export function NumberRangeInput({
  min,
  max,
  step,
  onMinChange,
  onMaxChange,
}: {
  min: number | undefined;
  max: number | undefined;
  step: number;
  onMinChange: (v: number | undefined) => void;
  onMaxChange: (v: number | undefined) => void;
}) {
  return (
    <div className="rule-range-row">
      <input
        type="number"
        inputMode="decimal"
        aria-label="Minimum"
        value={min ?? ''}
        step={step}
        min={0}
        placeholder="min"
        onChange={(e) =>
          onMinChange(e.target.value === '' ? undefined : parseFloat(e.target.value))
        }
        className="rule-number-input"
      />
      <span className="rule-field-note">to</span>
      <input
        type="number"
        inputMode="decimal"
        aria-label="Maximum"
        value={max ?? ''}
        step={step}
        min={0}
        placeholder="max"
        onChange={(e) =>
          onMaxChange(e.target.value === '' ? undefined : parseFloat(e.target.value))
        }
        className="rule-number-input"
      />
    </div>
  );
}

export interface FilterFieldEditorProps {
  value: BinderFilter;
  onPatch: (p: Partial<BinderFilter>) => void;
  subtypeSuggestions?: string[];
  oracleSuggestions?: string[];
  /**
   * Show supertype/type/subtype rows. BinderEditor shows them in the below-fold
   * section. CollectionFiltersDialog hides them because TypeLineExpressionBuilder
   * classifies tokens into those sub-fields above the shared rows.
   */
  showTypeRows?: boolean;
  /**
   * Show the "Oracle tags" row (Scryfall otag picker). Binder-only — the
   * collection filter dialog matches against `s.cards`, which isn't decorated
   * with tags, so it stays off there. When true, the tag snapshot is loaded
   * lazily on mount.
   */
  showOracleTags?: boolean;
  /**
   * Show the "Scryfall query" row — a free-text Scryfall search (e.g.
   * "is:shockland") snapshot-resolved to oracle ids against the live API.
   * Binder-only: matching needs `card.oracleId`, which the collection filter
   * dialog's predicate doesn't use.
   */
  showScryfallQuery?: boolean;
  /**
   * Show the Finish row. Collection page passes true (physical copy field).
   * BinderEditor renders its own Finishes row and passes false (or omits).
   */
  showFinish?: boolean;
  /**
   * Content facets that need Scryfall fields not every consumer carries. All
   * default true (binder/collection have the fields); shared views pass false
   * because the slim public share payload lacks oracleText / legalities /
   * frameEffects / borderColor, so these rows would silently match nothing.
   */
  showOracleText?: boolean;
  showLegality?: boolean;
  showTreatment?: boolean;
  showBorder?: boolean;
  /** Same idea for Layout — a payload that carries no `layout` field hides the row. */
  showLayout?: boolean;
  /**
   * Markup variant for the row wrappers:
   * - 'binder'  (default) — uses `rule-row` / `rule-label` classes from
   *   BinderEditor's modal (label inline at 180 px).
   * - 'dialog'  — a plain `Field` row (shared/form kit): sentence-case label
   *   stacked above the control. The dialog supplies its own ONE heading per
   *   registry group (via `group` below); this variant never renders one.
   */
  variant?: 'binder' | 'dialog';
  /**
   * Dialog variant only: render just the rows belonging to this registry
   * group (`lib/search/filter-fields.ts`), so the collection Filters dialog can
   * call this once per group and interleave its own bespoke rows (color,
   * rarity, set, price, CMC) into the same group in registry order, instead
   * of re-deciding "Format is Value & play" as a second hand-kept fact.
   * `scryfallQuery`'s real registry group is 'Advanced' — this dialog has no
   * Advanced heading, so it counts as 'Text' here, next to the other
   * free-text rows it's always sat beside. Omitted (binder variant): every
   * row renders, in the order below, exactly as before.
   */
  group?: FilterFieldGroup;
}

/** `group` filter used by the dialog variant — see `FilterFieldEditorProps.group`. */
function dialogGroupOf(id: FilterFieldId): FilterFieldGroup {
  if (id === 'scryfallQuery') return 'Text';
  return filterFieldSpec(id)!.group;
}

/**
 * Renders the filter field rows common to BinderEditor's FilterGroupFields
 * and CollectionFiltersDialog:
 *   Oracle · Legality · Layout · Treatment · Border · Finish (opt)
 *   · Supertype · Type · Subtype (all opt, via showTypeRows)
 *
 * Rarity, CMC, and Price are NOT rendered here — callers position them
 * differently (e.g. BinderEditor puts Rarity above the fold; both consumers
 * use NumberRangeInput directly for CMC/Price). FilterFieldEditor covers the
 * rows that are fully identical in both consumers.
 *
 * No expand/collapse logic — callers control their own visibility.
 */
/**
 * Row wrapper for the BinderEditor variant (inline label at 180 px).
 *
 * Inside the rule editor a row renders only when its field is in play, and
 * carries a × that clears the value and takes the row away with it. Outside it
 * — the collection Filters dialog — `RuleFieldContext` is null and every row
 * renders unconditionally, exactly as before.
 */
export function BinderRow({
  label,
  fieldId,
  rowRef,
  children,
}: {
  label: ReactNode;
  fieldId?: FilterFieldId;
  rowRef?: React.Ref<HTMLDivElement>;
  children: ReactNode;
}) {
  const visibility = useRuleFieldVisibility();
  if (visibility && fieldId && !visibility.isVisible(fieldId)) return null;
  return (
    <div className="rule-row" ref={rowRef}>
      <span className="rule-label">{label}</span>
      {children}
      {visibility && fieldId && (
        <IconButton
          className="rule-row-clear"
          title="Remove this condition"
          onClick={() => visibility.clearField(fieldId)}
          label={`Remove the ${filterFieldSpec(fieldId)?.label ?? 'this'} condition`}
          icon={<X width={14} height={14} strokeWidth={1.8} />}
        />
      )}
    </div>
  );
}

/**
 * Row wrapper for CollectionFiltersDialog variant — a plain `Field` (kit,
 * board T139): sentence-case label above the control, no heading of its own.
 * The dialog wraps each registry group's `FilterFieldEditor` call in the
 * group's ONE `.form-section-heading`.
 */
function DialogRow({
  label,
  children,
}: {
  label: ReactNode;
  fieldId?: FilterFieldId;
  children: ReactNode;
}) {
  return <Field label={label}>{children}</Field>;
}

/**
 * Free-text Scryfall query, snapshot-resolved to oracle ids. The draft lives in
 * local state and is only committed (with its resolved ids) on "Run" — so the
 * binder isn't dirtied by typing, and an edited-but-unrun query is visibly
 * pending. Scryfall's curated filters can't run offline, hence the snapshot +
 * manual re-run model rather than live evaluation.
 */
const MAX_RESOLVED_IDS = 2000;

function ScryfallQueryRow({
  value,
  onChange,
}: {
  value?: ScryfallQueryRule;
  onChange: (next: ScryfallQueryRule | undefined) => void;
}) {
  const [draft, setDraft] = useState(value?.query ?? '');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);

  // The draft seeds from the persisted query on mount; the caller keys this
  // component by that query, so it remounts (re-seeding) when the rule changes
  // identity beneath us (group duplicated, editor reopened on a different rule).
  const trimmed = draft.trim();
  const applied = value?.resolvedAt !== undefined && value.query === trimmed;
  const canRun = trimmed.length > 0 && !loading && !applied;

  const run = useCallback(async () => {
    const q = draft.trim();
    if (!q) return;
    setLoading(true);
    setError(null);
    setTruncated(false);
    try {
      const ids = new Set<string>();
      let page = 1;
      let hasMore = true;
      let cut = false;
      while (hasMore) {
        const res = await searchCardsLive(q, [], {
          skipFormatFilter: true,
          skipColorFilter: true,
          page,
        });
        for (const c of res.data) if (c.oracle_id) ids.add(c.oracle_id);
        if (ids.size >= MAX_RESOLVED_IDS) {
          cut = true;
          break;
        }
        hasMore = res.has_more;
        page++;
      }
      setTruncated(cut);
      onChange({ query: q, oracleIds: [...ids], resolvedAt: Date.now() });
    } catch {
      // A query matching nothing no longer lands here: scryfallFetch turns
      // /cards/search's 404 into an empty result set, so the loop above
      // resolves it to zero oracle ids. Reaching this catch is a real failure.
      setError('Search failed. Check the query syntax and try again.');
    } finally {
      setLoading(false);
    }
  }, [draft, onChange]);

  const clear = useCallback(() => {
    setDraft('');
    setError(null);
    setTruncated(false);
    onChange(undefined);
  }, [onChange]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: 1, minWidth: 0 }}>
      <div className="rule-range-row">
        <input
          type="text"
          value={draft}
          placeholder="is:shockland"
          aria-label="Scryfall query"
          onChange={(e) => setDraft(e.target.value)}
          enterKeyHint="search"
          onKeyDown={(e) => {
            if (e.key === 'Enter' && canRun) {
              e.preventDefault();
              void run();
            }
          }}
          style={{ flex: 1, minWidth: 0 }}
        />
        <Button onClick={() => void run()} disabled={!canRun}>
          {loading ? 'Running…' : applied ? 'Run' : value?.resolvedAt ? 'Re-run' : 'Run'}
        </Button>
        {value !== undefined && (
          <Button onClick={clear} disabled={loading} className="btn-ghost">
            Clear
          </Button>
        )}
      </div>
      <span
        role="status"
        aria-live="polite"
        className={`rule-field-status${error ? ' is-error' : ''}`}
      >
        {error
          ? error
          : loading
            ? 'Searching Scryfall…'
            : value?.resolvedAt !== undefined
              ? `${value.oracleIds.length.toLocaleString()} ${value.oracleIds.length === 1 ? 'card' : 'cards'} matched${truncated ? ` (capped at ${MAX_RESOLVED_IDS.toLocaleString()})` : ''} · resolved ${new Date(value.resolvedAt).toLocaleDateString()}${applied ? '' : ' · edited, re-run to apply'}`
              : trimmed
                ? 'Press Run to resolve this query.'
                : ''}
      </span>
    </div>
  );
}

export function FilterFieldEditor({
  value,
  onPatch,
  subtypeSuggestions = [],
  oracleSuggestions = [],
  showTypeRows = false,
  showOracleTags = false,
  showScryfallQuery = false,
  showFinish = false,
  showOracleText = true,
  showLegality = true,
  showTreatment = true,
  showBorder = true,
  showLayout = true,
  variant = 'binder',
  group,
}: FilterFieldEditorProps) {
  const isBinder = variant === 'binder';
  const Row = isBinder ? BinderRow : DialogRow;
  // Binder calls never pass `group`, so this is always true there — the
  // filter only does something for the dialog variant.
  const inGroup = (id: FilterFieldId) => group === undefined || dialogGroupOf(id) === group;

  const tagsReady = useCardTagsReady(showOracleTags);
  const tagOptions = useMemo(
    () => (tagsReady ? listCardTags().map((t) => ({ value: t, label: cardTagLabel(t) })) : []),
    [tagsReady]
  );

  return (
    <>
      {/* Oracle text */}
      {showOracleText && inGroup('oracleChips') && (
        <Row label="Oracle text" fieldId="oracleChips">
          <ChipExpressionBuilder
            ariaLabel="Oracle text"
            value={value.oracleChips ?? EMPTY_EXPR}
            onChange={(next) => onPatch({ oracleChips: next })}
            suggestions={oracleSuggestions}
            defaultJoiner="OR"
            placeholder={isBinder ? 'flying, draw a card' : 'flying, draw a card…'}
          />
        </Row>
      )}

      {/* Oracle tags (Scryfall otags) — precise semantic concepts that beat
          oracle-text substrings (e.g. "mana-rock" vs the word "add"). */}
      {showOracleTags && inGroup('oracleTagChips') && (
        <Row
          label={
            <>
              Oracle tags{' '}
              <InfoTip
                label="oracle tags filter"
                text="Scryfall's tags group cards by what they do. Pick “Mana rock” to catch every card tagged that way."
              />
            </>
          }
          fieldId="oracleTagChips"
        >
          <ChipExpressionBuilder
            options={tagOptions}
            ariaLabel="Oracle tags"
            value={value.oracleTagChips ?? EMPTY_EXPR}
            onChange={(next) => onPatch({ oracleTagChips: next })}
            defaultJoiner="OR"
            placeholder={tagsReady ? 'Add tag…' : 'Loading tags…'}
          />
        </Row>
      )}

      {/* Scryfall query — resolved to oracle ids against the live API. */}
      {showScryfallQuery && inGroup('scryfallQuery') && (
        <Row
          label={
            <>
              Scryfall query{' '}
              <InfoTip
                label="Scryfall query filter"
                text="Runs a Scryfall search, like is:shockland or t:goblin o:haste, and catches every owned card it returns. Results are a snapshot, so re-run after new sets."
              />
            </>
          }
          fieldId="scryfallQuery"
        >
          <ScryfallQueryRow
            key={value.scryfallQuery?.query ?? ''}
            value={value.scryfallQuery}
            onChange={(next) => onPatch({ scryfallQuery: next })}
          />
        </Row>
      )}

      {/* Format/Legality */}
      {showLegality && inGroup('legalities') && (
        <Row label="Format" fieldId="legalities">
          <ChipsChoice
            options={SHARED_FORMAT_OPTIONS}
            value={value.legalities}
            onChange={(next) => onPatch({ legalities: next })}
            ariaLabel="Filter by format"
            noun="formats"
          />
        </Row>
      )}

      {/* Layout */}
      {showLayout && inGroup('layouts') && (
        <Row label="Layout" fieldId="layouts">
          <ChipsChoice
            options={SHARED_LAYOUT_OPTIONS}
            value={value.layouts}
            onChange={(next) => onPatch({ layouts: next })}
            ariaLabel="Filter by layout"
            noun="layouts"
            lockOr
          />
        </Row>
      )}

      {/* Treatment */}
      {showTreatment && inGroup('treatments') && (
        <Row label="Treatment" fieldId="treatments">
          <ChipsChoice
            options={SHARED_TREATMENT_OPTIONS}
            value={value.treatments}
            onChange={(next) => onPatch({ treatments: next })}
            ariaLabel="Filter by treatment"
            noun="treatments"
          />
        </Row>
      )}

      {/* Border */}
      {showBorder && inGroup('borderColors') && (
        <Row label="Border" fieldId="borderColors">
          <ChipsChoice
            options={SHARED_BORDER_OPTIONS}
            value={value.borderColors}
            onChange={(next) => onPatch({ borderColors: next })}
            ariaLabel="Filter by border"
            noun="borders"
            lockOr
          />
        </Row>
      )}

      {/* Finish — collection-page only (physical copy field) */}
      {showFinish && inGroup('finishes') && (
        <Row label="Finish" fieldId="finishes">
          <ChipsChoice
            options={SHARED_FINISH_OPTIONS}
            value={value.finishes}
            onChange={(next) => onPatch({ finishes: next })}
            ariaLabel="Filter by finish"
            noun="finishes"
            lockOr
          />
        </Row>
      )}

      {/* Supertype / Type / Subtype — BinderEditor shows these; collection dialog hides
          them because TypeLineExpressionBuilder handles classification above */}
      {showTypeRows && (
        <>
          {/* Supertype */}
          {inGroup('supertypeChips') && (
            <Row label="Supertype" fieldId="supertypeChips">
              <ChipExpressionBuilder
                options={SUPERTYPES.map((s) => ({
                  value: s,
                  label: s.charAt(0).toUpperCase() + s.slice(1),
                }))}
                value={value.supertypeChips ?? EMPTY_EXPR}
                onChange={(next) => onPatch({ supertypeChips: next })}
                defaultJoiner="OR"
                placeholder="legendary, basic"
              />
            </Row>
          )}

          {/* Type (exact primary type) */}
          {inGroup('typeTokenChips') && (
            <Row label="Card type" fieldId="typeTokenChips">
              <ChipExpressionBuilder
                options={TYPES.map((t) => ({
                  value: t,
                  label: t.charAt(0).toUpperCase() + t.slice(1),
                }))}
                value={value.typeTokenChips ?? EMPTY_EXPR}
                onChange={(next) => onPatch({ typeTokenChips: next })}
                defaultJoiner="OR"
                placeholder="creature, instant"
              />
            </Row>
          )}

          {/* Subtype */}
          {inGroup('subtypeChips') && (
            <Row label="Subtype" fieldId="subtypeChips">
              <ChipExpressionBuilder
                value={value.subtypeChips ?? EMPTY_EXPR}
                onChange={(next) => onPatch({ subtypeChips: next })}
                ariaLabel="Subtype"
                suggestions={subtypeSuggestions}
                defaultJoiner="OR"
                placeholder="angel, equipment"
              />
            </Row>
          )}
        </>
      )}
    </>
  );
}
