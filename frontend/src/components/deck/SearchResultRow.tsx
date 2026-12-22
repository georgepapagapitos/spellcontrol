// The deck add panel's result row (CardSearchPanel's three tabs): the "+",
// the thumb+name preview trigger, the mana cost, the meta slot and, when a
// tab offers one, the printing choice that opens under the row. Moved out of
// CardSearchPanel.tsx so the panel stays under its size ceiling.
import { preventFocusSteal } from '@/lib/util/keyboard';
import { ChevronDown } from 'lucide-react';
import { useCardThumb } from '@/lib/cards/card-thumbs';
import { ManaCost } from '@/components/shared/ManaCost';
import { IconButton } from '@/components/shared/Button';
import { SeparatedList } from '@/components/shared/SeparatedList';
import { AddButtonIcon } from './ScryfallCooldownNote';
import { SuggestionDismissMenu } from './SuggestionDismissMenu';
import '@/styles/inline-card-search.css';
import '@/styles/search-row.css';

/** Portrait mini-card thumbnail + name, the row's preview trigger — matching
 *  `CardSearchResults`' list row (E457) so the deck panel's own engine paints
 *  the same thumbnail/name treatment as the collection-wide add-cards search.
 *  The full card image, not an art crop, so the card is recognizable at a
 *  glance. Uses the row's own image URL when in hand, else resolves via the
 *  batched CDN thumb hook. Tapping it opens the card carousel over the
 *  results, so a card can be read in full before deciding to add it. */
function RowThumb({
  name,
  nameNode,
  image,
  onPreview,
}: {
  name: string;
  /** Display node for the name (e.g. a flavor-named `<CardName>`); falls
   *  back to the plain `name` string for rows with no full printing. */
  nameNode?: React.ReactNode;
  image?: string;
  onPreview: () => void;
}) {
  const fetched = useCardThumb(image ? undefined : name, 'normal');
  const url = image ?? fetched;
  return (
    <button
      type="button"
      className="inline-card-search-preview-trigger"
      aria-label={`Preview ${name}`}
      onClick={onPreview}
    >
      {url ? (
        <img src={url} alt="" loading="lazy" className="inline-card-search-thumb" />
      ) : (
        <span className="inline-card-search-thumb inline-card-search-thumb--ph" aria-hidden />
      )}
      <span className="inline-card-search-name">{nameNode ?? name}</span>
    </button>
  );
}

/** The li/row shell shared by all three result tabs — the "+", the thumb+name
 *  preview trigger and the mana cost — rendered with the same
 *  `inline-card-search-*` classes as `CardSearchResults`' list row (E457), so
 *  the deck panel's own engine paints identically to the collection-wide
 *  add-cards search. Each tab fills the trailing meta slot with its own
 *  deck-fit signals (owned/in-deck counts, legality badges, EDHREC/combo
 *  fit) — nothing here is deck-specific. */
export function SearchResultRow({
  resultIndex,
  active,
  warn,
  onHover,
  addLabel,
  addDisabled,
  addPending,
  onAdd,
  name,
  nameNode,
  image,
  onPreview,
  manaCost,
  onDismiss,
  flowMeta,
  chips,
  below,
  children,
}: {
  resultIndex: number;
  active: boolean;
  /** Off-color / not-legal / any other row-level caution — dims the name,
   *  same as the row's former `is-off-color` modifier. */
  warn?: boolean;
  onHover: () => void;
  addLabel: string;
  addDisabled: boolean;
  addPending?: boolean;
  onAdd: () => void;
  name: string;
  nameNode?: React.ReactNode;
  image?: string;
  onPreview: () => void;
  manaCost?: string;
  /** "Not for this deck" (E580): adds the row's quiet ⋮ menu. */
  onDismiss?: () => void;
  /** Let the meta line wrap on a phone instead of pushing its tail off the row. */
  flowMeta?: boolean;
  /** Warning chips ("Off-color", "Not legal"). They lead the meta line as a
   *  group spaced by a gap, with no dot between them: a dot separates facts,
   *  and a chip is a label on the row. */
  chips?: React.ReactNode;
  /** The row's meta line: owned/in-deck counts, fit signal, Fit & cut. Each
   *  child is a fact, dot-separated. */
  children: React.ReactNode;
  /** Opens under the row inside the same item: the printing choice. */
  below?: React.ReactNode;
}) {
  return (
    <li
      id={`card-search-result-${resultIndex}`}
      data-result-name={name}
      data-at-limit={addDisabled || undefined}
      aria-current={active ? 'true' : undefined}
      className={`inline-card-search-item${warn ? ' is-off-color' : ''}`}
      onMouseEnter={onHover}
    >
      <div className={`inline-card-search-row${active ? ' active' : ''}`}>
        <IconButton
          className="inline-card-search-add"
          // Adding several cards in a row: the tap must not take focus from the
          // search field, which would close the phone's keyboard.
          onMouseDown={preventFocusSteal}
          onClick={onAdd}
          disabled={addDisabled}
          aria-busy={addPending || undefined}
          label={addLabel}
          icon={<AddButtonIcon pending={addPending} />}
        />
        <RowThumb name={name} nameNode={nameNode} image={image} onPreview={onPreview} />
        {manaCost && <ManaCost cost={manaCost} className="inline-card-search-mana" />}
        <span className="inline-card-search-trailing">
          <span className={`inline-card-search-meta${flowMeta ? ' is-flow' : ''}`}>
            <SeparatedList
              lead={chips ? <span className="inline-card-search-chips">{chips}</span> : undefined}
            >
              {children}
            </SeparatedList>
          </span>
          {/* The ⋮ closes the row, as on a Coach row: before the meta, whose
              width varies by card, it wandered from x 384 to 560 down a list.
              Inside the trailing group it also follows the meta onto a
              phone row's second line. */}
          {onDismiss && (
            <SuggestionDismissMenu
              name={name}
              host=".inline-card-search-item"
              focusTarget="button:not(:disabled)"
              onDismiss={onDismiss}
            />
          )}
        </span>
      </div>
      {below}
    </li>
  );
}

/** The row's "Printing" disclosure, in the meta line beside "Fit & cut" and
 *  styled like it (a text link with the 44px touch ghost). It opens the
 *  printing choice under the row; the "+" stays the one-tap default add. */
export function PrintingToggle({
  name,
  open,
  controls,
  label = 'Printing',
  onToggle,
}: {
  name: string;
  open: boolean;
  controls: string;
  label?: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      className="card-search-fit text-link card-search-printing-toggle"
      aria-expanded={open}
      aria-controls={open ? controls : undefined}
      aria-label={`${label} for ${name}`}
      onClick={onToggle}
    >
      {label}
      <ChevronDown
        className="card-search-printing-chevron"
        width={12}
        height={12}
        strokeWidth={2}
        aria-hidden
      />
    </button>
  );
}
