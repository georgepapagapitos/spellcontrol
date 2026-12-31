import '@/styles/deck-builder-tabs.css';
import { bracketsBelow, isSureTwoCardCombo, numberedComboFloor } from '@spellcontrol/deck-metrics';
import { type JSX, type ReactNode, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Footprints,
  Infinity as InfinityIcon,
  ListChecks,
  Plus,
  Zap,
} from 'lucide-react';
import { resolveComboTemplates } from '@spellcontrol/deck-metrics';
import type { ScryfallCard } from '@/deck-builder/types';
import { useCardThumb } from '@/lib/cards/card-thumbs';
import { getCardTags, isKnownCardTag, useCardTagsReady } from '@/lib/cards/card-tags';
import { ColorPip } from '../shared/ManaSymbol';
import type { EdhrecComboStat } from '@/lib/deck-analysis/edhrec-combo-overlay';
import type { ComboMatch } from '../../types/combos';
import { formatMoney } from '@/lib/collection/format-money';
import { MagicText } from './MagicText';
import { OwnershipBadge } from './OwnershipBadge';
import { Chip } from '@/components/shared/Chip';
import { SeparatedList } from '@/components/shared/SeparatedList';
import { ArtBadge } from '@/components/shared/ArtBadge';

export interface CardImageIndex {
  byOracle: Map<string, string>;
  byName: Map<string, string>;
}

/** A locally-cached combo-card image (collection/deck), if we already have one.
 *  Anything not cached resolves its CDN art by name in {@link ComboCardArt} —
 *  never a bare img against the rate-limited API host. */
function resolveComboCardImage(
  oracleId: string,
  cardName: string,
  index: CardImageIndex
): string | undefined {
  return index.byOracle.get(oracleId) ?? index.byName.get(cardName.toLowerCase());
}

/** Combo-card art: a local cache hit, else the CDN image resolved by name
 *  (cached + batched), else a placeholder while it loads / on a miss. */
function ComboCardArt({
  localUrl,
  cardName,
}: {
  localUrl: string | undefined;
  cardName: string;
}): JSX.Element {
  const resolved = useCardThumb(localUrl ? undefined : cardName);
  const url = localUrl ?? resolved;
  return url ? (
    <img src={url} alt={cardName} loading="lazy" decoding="async" />
  ) : (
    <span className="deck-combos-card-art-fallback" aria-hidden />
  );
}

export interface ComboRowProps {
  match: ComboMatch;
  /** True when this row is a near-miss (one piece short) rather than complete.
   *  Drives the status icon, the missing-piece footer and the add CTA. */
  isOneAway: boolean;
  /** EDHREC per-commander stats for this combo, or null when EDHREC has no
   *  entry / the deck has no commander (E63). */
  edhrec: EdhrecComboStat | null;
  cardImageIndex: CardImageIndex;
  /** Oracle IDs of cards the user owns in their collection. */
  ownedOracleIds: Set<string>;
  /** Omit on surfaces with no deck to add into (the collection view) — the
   *  add CTA is then not rendered at all. */
  onAddMissing?: () => void;
  /** Called when a card thumbnail is tapped. Index is position within the combo's cards array. */
  onCardTap: (cardIndex: number) => void;
  /**
   * What the row is counting pieces against. 'deck' (default) is the deck
   * editor: present = in the deck, and a missing piece may still be owned.
   * 'collection' is the collection-wide view, where present = owned outright
   * and a missing piece is by definition not owned — so the "own the missing
   * piece" aside never applies.
   */
  scope?: 'deck' | 'collection';
  /**
   * Supplementary per-row content, rendered under the piece grid. Used by the
   * collection view for host commanders + binder locations; the deck panel
   * passes nothing, so that surface is unchanged.
   */
  aside?: ReactNode;
  /**
   * Market price of the missing piece, when known. Only meaningful on a
   * one-away row; undefined renders nothing (an unknown price and an
   * un-fetched one look the same to the user, deliberately).
   */
  missingPrice?: number;
  /**
   * Name(s) of the sideboard card(s) this (in-deck) combo needs to complete.
   * The deck-editor panel still lists a combo like this — it IS assembled —
   * but marks it: this combo does not count toward the bracket, the coach, or
   * any "combos in deck" total, because a sideboard card isn't in the 99.
   * Absent/empty on every other row (one-away rows, or the collection-wide
   * combos view, which has no deck zones at all).
   */
  sideboardCardNames?: string[];
  /** The deck's own cards, used to resolve a template combo's unnamed-card
   *  requirement (see `needsTemplate` below). Omit on a surface with no deck
   *  card list handy — the requirement then just stays unresolved. */
  deckCards?: readonly ScryfallCard[];
  /** One line per combo (the Power tab): names and `aside`, with the result,
   *  pictures and steps behind a tap. */
  compact?: boolean;
  /** Said inside a compact row once opened (what its odds are read from). */
  detailNote?: string;
}

export function ComboRow({
  match,
  isOneAway,
  edhrec,
  cardImageIndex,
  ownedOracleIds,
  onAddMissing,
  onCardTap,
  scope = 'deck',
  aside,
  missingPrice,
  sideboardCardNames,
  deckCards = [],
  compact = false,
  detailNote,
}: ComboRowProps) {
  const { combo } = match;
  const lineFacts = {
    comboId: combo.id,
    cardCount: combo.cards.length,
    results: combo.produces,
    spellbookBracket: combo.spellbookBracket,
    bracketTag: combo.bracketTag,
  };
  const floor = combo.spellbookBracket == null ? 0 : numberedComboFloor(lineFacts);
  const twoCard = floor > 0 && isSureTwoCardCombo(lineFacts);
  // E216: a match can now be missing MORE than one piece (card-scoped search
  // surfaces combos you own 1 of 3 of), so membership drives the art grid
  // rather than a single id. The scalar below stays for the genuinely
  // single-piece concerns — the add CTA, the market price, and the
  // owned-but-not-in-deck aside — which are only meaningful at exactly one.
  const missingIds = useMemo(() => new Set(match.missingOracleIds), [match.missingOracleIds]);
  const missingCount = match.missingOracleIds.length;
  const missingOracleId = missingCount === 1 ? match.missingOracleIds[0]! : null;
  const missingCardName = missingOracleId
    ? combo.cards.find((c) => c.oracleId === missingOracleId)?.cardName
    : null;
  const missingIsOwned = missingOracleId ? ownedOracleIds.has(missingOracleId) : false;
  // Cards the combo needs but doesn't name ("Instant or Sorcery that untaps a
  // Creature"). Resolved against the deck's own cards when possible; a
  // template that stays unresolved sets no bracket floor and shows a
  // near-miss state instead of complete.
  const templates = combo.templates ?? [];
  const needsTemplate = templates.length > 0;
  // Triggers the (idempotent) oracle-tag snapshot load and re-renders once it
  // lands, so an `otag:` template clause resolves as soon as the corpus is
  // available rather than staying stuck at its first-render answer.
  const tagsReady = useCardTagsReady(needsTemplate);
  const templateResolution = useMemo(() => {
    if (!needsTemplate) return null;
    return resolveComboTemplates(
      combo.templateQueries,
      combo.cards.map((c) => c.cardName),
      deckCards,
      { isKnownTag: isKnownCardTag, hasTag: (name, tag) => getCardTags(name).includes(tag) }
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsTemplate, combo.templateQueries, combo.cards, deckCards, tagsReady]);
  const templatesSatisfied = templateResolution?.satisfied ?? false;
  const templateSatisfyingCards = (templateResolution?.satisfyingCards ?? []).filter(
    (n): n is string => n != null
  );

  const steps = useMemo(() => splitSteps(combo.description), [combo.description]);
  // One unified collapsible covering Prerequisites + Steps so the user toggles
  // them together. Results (produces) are always visible above the card grid.
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [rowOpen, setRowOpen] = useState(false);
  const hasDetails =
    !!combo.prerequisites?.easy ||
    !!combo.prerequisites?.notable ||
    !!combo.manaNeeded ||
    steps.length > 0 ||
    combo.popularity > 0 ||
    !!edhrec;

  // Combo title — full card names joined. Truncated via CSS so long combos
  // don't overflow the card; the full string is exposed via title for hover.
  const comboTitle = combo.cards.map((c) => c.cardName).join(' + ');

  const presentCount = match.presentOracleIds.length;
  const totalCount = combo.cards.length;
  const inDeckScope = scope === 'deck';
  const whereLabel = inDeckScope ? 'in deck' : 'in collection';
  // A missing piece that's still owned is only meaningful against a deck; in
  // collection scope "missing" already means "not owned".
  const showOwnedAside = inDeckScope && isOneAway && missingIsOwned;

  const results = (
    <>
      {/* ── Result headline — the "what does this do?" answer, always visible ── */}
      {combo.produces.length > 0 && (
        <div className="deck-combos-produces" aria-label="Result" role="group">
          <Zap
            className="deck-combos-produces-icon"
            width={14}
            height={14}
            strokeWidth={1.8}
            aria-hidden
          />
          {combo.produces.slice(0, 3).map((p, i) => {
            const isInfinite = p.toLowerCase().startsWith('infinite ');
            const label = isInfinite ? p.slice(9) : p;
            return (
              <Chip key={i} className="deck-combos-produce-chip" title={p}>
                {isInfinite && <span aria-hidden>∞ </span>}
                {label}
              </Chip>
            );
          })}
          {combo.produces.length > 3 && (
            <Chip className="deck-combos-produce-chip deck-combos-produce-chip--more">
              +{combo.produces.length - 3}
            </Chip>
          )}
        </div>
      )}

      {/* ── EDHREC prevalence chip — how common this combo is for THIS
            commander (E63). Only on commander decks where EDHREC lists it. ── */}
      {edhrec && (edhrec.percent != null || edhrec.deckCount > 0) && (
        <p className="deck-combos-edhrec" title="How often decks run this combo">
          <Chip className="deck-combos-edhrec-tag" tone="neutral">
            EDHREC
          </Chip>
          <span>
            {edhrec.percent != null
              ? `${formatPercent(edhrec.percent)} of decks`
              : `${edhrec.deckCount.toLocaleString()} decks`}
          </span>
        </p>
      )}
    </>
  );
  const pieceCount = (
    <>
      {/* ── Piece count — scans at a glance ("3 of 4 in deck · {mana}") ── */}
      <p
        className="deck-combos-piece-count"
        aria-label={`${presentCount} of ${totalCount} pieces ${whereLabel}${showOwnedAside ? ' · own the missing piece' : ''}`}
        role="group"
      >
        <SeparatedList>
          <span>
            <span className="deck-combos-piece-count-have">{presentCount}</span>
            <span className="deck-combos-piece-count-sep">
              {' '}
              of {totalCount} pieces {whereLabel}
            </span>
          </span>
          {showOwnedAside && (
            <span className="deck-combos-piece-count-owned">own the missing piece</span>
          )}
          {combo.manaNeeded && <MagicText text={combo.manaNeeded} />}
        </SeparatedList>
      </p>
    </>
  );
  const sideNote = (
    <>
      {/* ── Sideboard note — this combo is assembled, but only counts as
            "in deck" here because a sideboard card fills one of its slots.
            It sets no bracket floor and isn't in any combo total. ── */}
      {sideboardCardNames && sideboardCardNames.length > 0 && (
        <p className="deck-combos-sideboard-note">
          Uses sideboard: {sideboardCardNames.join(', ')}. Not counted toward the bracket.
        </p>
      )}
    </>
  );
  const cardArt = (
    <>
      {/* ── Card art grid — present cards full colour; missing dimmed ── */}
      <ul className="deck-combos-card-grid" role="list">
        {combo.cards.map((c, i) => {
          const isMissing = missingIds.has(c.oracleId);
          // On the "one-away" tab: owned = in collection but not in deck.
          // On the "in-deck" tab: check if the piece is actually owned in
          // the collection — D2: show not-owned icon for unowned pieces.
          const isOwned = isMissing
            ? ownedOracleIds.has(c.oracleId)
            : !isOneAway && ownedOracleIds.has(c.oracleId);
          const isNotOwnedInDeck = !isOneAway && !isMissing && !ownedOracleIds.has(c.oracleId);
          const tileClass = isMissing ? (isOwned ? ' missing owned' : ' missing') : '';
          const localUrl = resolveComboCardImage(c.oracleId, c.cardName, cardImageIndex);
          // Determine aria label based on context
          const ariaContext = isMissing
            ? isOwned
              ? ' (owned, not in deck)'
              : ' (not owned)'
            : isNotOwnedInDeck
              ? ' (not owned)'
              : ` (${whereLabel})`;
          return (
            <li key={c.oracleId} className={`deck-combos-card-tile${tileClass}`}>
              {/* Plus separator between cards. Visual rather than semantic
                  (the list itself communicates the "and" to assistive tech). */}
              {i > 0 && (
                <span className="deck-combos-plus" aria-hidden>
                  +
                </span>
              )}
              <button
                type="button"
                className="deck-combos-card-art"
                onClick={() => onCardTap(i)}
                aria-label={`Preview ${c.cardName}${ariaContext}`}
              >
                <ComboCardArt localUrl={localUrl} cardName={c.cardName} />
                {/* One-away: show owned/not-owned status on the missing piece. */}
                {isMissing && (
                  <span className={`deck-combos-card-status${isOwned ? ' is-owned' : ''}`}>
                    {isOwned ? (
                      <CheckCircle2 width={18} height={18} strokeWidth={2} aria-hidden />
                    ) : (
                      <Circle width={18} height={18} strokeWidth={2} aria-hidden />
                    )}
                    <span className="sr-only">
                      {isOwned ? 'In collection' : 'Not in collection'}
                    </span>
                  </span>
                )}
                {/* In-deck: D2 — show not-owned icon on pieces not in collection. */}
                {isNotOwnedInDeck && (
                  <span className="deck-combos-card-status">
                    <Circle width={18} height={18} strokeWidth={2} aria-hidden />
                    <span className="sr-only">Not in collection</span>
                  </span>
                )}
                {c.quantity > 1 && (
                  <ArtBadge
                    className="deck-combos-card-qty-badge"
                    corner="top-start"
                    label={`${c.quantity} copies`}
                  >
                    ×{c.quantity}
                  </ArtBadge>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
  const missingNotes = (
    <>
      {/* ── Missing piece footer (one-away only) — name + ownership in text ── */}
      {isOneAway && missingCardName && (
        <div className="deck-combos-missing-footer">
          <span className="deck-combos-missing-label">Missing:</span>
          <span className="deck-combos-missing-name card-name-chip-text" title={missingCardName}>
            {missingCardName}
          </span>
          <OwnershipBadge
            owned={missingIsOwned}
            showUnowned
            title={
              missingIsOwned ? 'Owned, add it to complete this combo' : 'Not in your collection'
            }
          />
          {missingPrice !== undefined && (
            <span className="deck-combos-missing-price" title="Current market price (Scryfall)">
              {formatMoney(missingPrice)}
            </span>
          )}
        </div>
      )}

      {needsTemplate && templatesSatisfied && (
        <div className="deck-combos-missing-footer">
          <span className="deck-combos-missing-label">Completed by:</span>
          <span className="deck-combos-missing-name deck-combos-missing-name--wrap">
            {templateSatisfyingCards.join(', ')}
          </span>
        </div>
      )}

      {needsTemplate && !templatesSatisfied && (
        <div className="deck-combos-missing-footer">
          <span className="deck-combos-missing-label">Also needs:</span>
          <span className="deck-combos-missing-name deck-combos-missing-name--wrap">
            {templates.join(', ')}
          </span>
        </div>
      )}
    </>
  );
  const detailToggle = (
    <>
      {/* ── Details toggle — prerequisites + steps (results are already visible) ── */}
      {hasDetails && (
        <>
          <button
            type="button"
            className="deck-combos-details-toggle"
            aria-expanded={detailsOpen}
            aria-controls={`combo-details-${combo.id}`}
            onClick={() => setDetailsOpen((v) => !v)}
          >
            {detailsOpen ? (
              <ChevronDown width={14} height={14} strokeWidth={1.8} aria-hidden />
            ) : (
              <ChevronRight width={14} height={14} strokeWidth={1.8} aria-hidden />
            )}
            {detailsOpen ? 'Hide steps' : 'Show steps'}
          </button>
          {detailsOpen && (
            <div id={`combo-details-${combo.id}`} className="deck-combos-detail">
              {(combo.prerequisites?.easy || combo.prerequisites?.notable || combo.manaNeeded) && (
                <DetailSection
                  icon={<ListChecks width={14} height={14} strokeWidth={1.8} aria-hidden />}
                  title="Prerequisites"
                >
                  {combo.manaNeeded && (
                    <p className="deck-combos-mana-needed">
                      <span className="deck-combos-detail-label">Mana needed</span>
                      <MagicText text={combo.manaNeeded} />
                    </p>
                  )}
                  {combo.prerequisites?.easy && <BulletList text={combo.prerequisites.easy} />}
                  {combo.prerequisites?.notable && (
                    <BulletList text={combo.prerequisites.notable} muted />
                  )}
                </DetailSection>
              )}

              {steps.length > 0 && (
                <DetailSection
                  icon={<Footprints width={14} height={14} strokeWidth={1.8} aria-hidden />}
                  title="Steps"
                >
                  <ol className="deck-combos-steps">
                    {steps.map((step, i) => (
                      <li key={i}>
                        <MagicText text={step} />
                      </li>
                    ))}
                  </ol>
                </DetailSection>
              )}

              {combo.produces.length > 0 && (
                <DetailSection
                  icon={<InfinityIcon width={14} height={14} strokeWidth={1.8} aria-hidden />}
                  title="Full results"
                >
                  <ul className="list-stack list-stack--hairline deck-combos-results">
                    {combo.produces.map((p, i) => (
                      <li key={i}>
                        <span className="deck-combos-infinity" aria-hidden>
                          ∞
                        </span>
                        <MagicText text={p} />
                      </li>
                    ))}
                  </ul>
                </DetailSection>
              )}

              {combo.popularity > 0 && (
                <p className="deck-combos-row-meta">{formatDeckCount(combo.popularity)}</p>
              )}
              {edhrec && (
                <p className="deck-combos-row-meta">
                  <SeparatedList truncate>
                    <span>EDHREC rank #{edhrec.rank}</span>
                    {edhrec.href && (
                      <a
                        className="deck-combos-edhrec-link"
                        href={`https://edhrec.com${edhrec.href}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        View on EDHREC
                      </a>
                    )}
                  </SeparatedList>
                </p>
              )}
              {/* The floor this combo sets, the estimator's own rule. None,
                  nothing to say. `bracket` is the old data's own column, empty
                  once Spellbook's number is in. */}
              {floor > 0 ? (
                <p className="deck-combos-row-meta">
                  {twoCard && 'Two-card combo: '}
                  {twoCard ? 'not' : 'Not'} for {bracketsBelow(floor)}
                </p>
              ) : (
                combo.bracket != null && (
                  <p
                    className="deck-combos-row-meta"
                    title="This combo's bracket in Commander Spellbook"
                  >
                    Bracket {combo.bracket}
                  </p>
                )
              )}
            </div>
          )}
        </>
      )}
    </>
  );
  const addButton = (
    <>
      {/* ── Add button — primary CTA for one-away combos, when there's a deck
            to add into (omitted on the collection-wide view) ── */}
      {isOneAway && missingCardName && onAddMissing && (
        <button
          type="button"
          className="deck-combos-add"
          onClick={onAddMissing}
          aria-label={`Add ${missingCardName} to complete this combo`}
        >
          <Plus width={14} height={14} strokeWidth={1.8} aria-hidden />
          <span className="card-name-chip-text" title={missingCardName}>
            Add {missingCardName}
          </span>
        </button>
      )}
    </>
  );
  const statusIcon = (
    <>
      <span
        className={`deck-combos-row-status ${missingCount > 0 || (needsTemplate && !templatesSatisfied) ? 'is-near-miss' : 'is-complete'}`}
        aria-label={
          missingCount === 0
            ? needsTemplate && !templatesSatisfied
              ? 'Also needs a card by type'
              : 'Complete'
            : missingCount === 1
              ? 'One card away'
              : `${missingCount} cards away`
        }
        role="img"
      >
        {missingCount > 0 || (needsTemplate && !templatesSatisfied) ? (
          <AlertTriangle width={14} height={14} strokeWidth={1.8} aria-hidden />
        ) : (
          <CheckCircle2 width={14} height={14} strokeWidth={1.8} aria-hidden />
        )}
      </span>
    </>
  );

  if (compact) {
    const panelId = `combo-row-${combo.id}`;
    return (
      <li className="deck-combos-line">
        <button
          type="button"
          className="deck-combos-line-head"
          aria-expanded={rowOpen}
          aria-controls={panelId}
          onClick={() => setRowOpen((v) => !v)}
        >
          {statusIcon}
          <span className="deck-combos-line-names">{comboTitle}</span>
          <ChevronDown className="deck-combos-line-chevron" width={16} height={16} aria-hidden />
        </button>
        {missingNotes}
        {sideNote}
        {aside}
        {addButton}
        {rowOpen && (
          <div id={panelId} className="deck-combos-line-body">
            {results}
            {cardArt}
            {pieceCount}
            {detailToggle}
            {detailNote && <p className="deck-combos-row-meta">{detailNote}</p>}
          </div>
        )}
      </li>
    );
  }

  return (
    <li className="deck-combos-row expanded">
      {results}
      {/* ── Row header — status icon + color identity + combo name ── */}
      <header className="deck-combos-row-header">
        {statusIcon}
        <ColorIdentityPips identity={combo.identity} />
        <span className="deck-combos-row-title card-name-chip-text" title={comboTitle}>
          {comboTitle}
        </span>
      </header>

      {pieceCount}
      {sideNote}
      {cardArt}
      {missingNotes}
      {aside}
      {detailToggle}
      {addButton}
    </li>
  );
}

function DetailSection({
  icon,
  title,
  children,
}: {
  icon: ReactNode;
  title: string;
  children: ReactNode;
}) {
  // The collapse lives one level up — the whole detail panel (Prereqs +
  // Steps + Results) toggles together via a single "Show details" button.
  // Each individual section is just a heading + body.
  return (
    <section className="deck-combos-detail-section">
      <h4 className="deck-combos-detail-title">
        {icon} {title}
      </h4>
      {children}
    </section>
  );
}

function BulletList({ text, muted }: { text: string; muted?: boolean }) {
  const lines = text
    .split(/\n+/)
    .map((line) => line.replace(/^\s*[•\-*]\s*/, '').trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) return null;
  return (
    <ul className={`deck-combos-bullets${muted ? ' muted' : ''}`}>
      {lines.map((line, i) => (
        <li key={i}>
          <MagicText text={line} />
        </li>
      ))}
    </ul>
  );
}

const COLOR_ORDER = ['w', 'u', 'b', 'r', 'g'] as const;

function ColorIdentityPips({ identity }: { identity: string }) {
  const colors = identity ? COLOR_ORDER.filter((c) => identity.includes(c)) : [];
  if (colors.length === 0) {
    return <ColorPip color="C" className="deck-combos-pip" label="Colorless" />;
  }
  return (
    <span
      className="deck-combos-pips"
      aria-label={`Color identity: ${colors.join('').toUpperCase()}`}
      role="img"
    >
      {colors.map((c) => (
        <ColorPip key={c} color={c} className="deck-combos-pip" />
      ))}
    </span>
  );
}

function splitSteps(description: string | null): string[] {
  if (!description) return [];
  return description
    .split(/\r?\n+/)
    .map((line) => line.replace(/^\s*\d+[.)]\s*/, '').trim())
    .filter((line) => line.length > 0);
}

function formatDeckCount(n: number): string {
  if (n <= 0) return 'Popularity unknown';
  return `${n.toLocaleString()} ${n === 1 ? 'deck' : 'decks'}`;
}

function formatPercent(pct: number): string {
  if (pct >= 1) return `${Math.round(pct)}%`;
  if (pct > 0) return '<1%';
  return '0%';
}
