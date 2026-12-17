import { useState, type ReactNode } from 'react';
import { Check } from 'lucide-react';
import type { EnrichedCard } from '../../types';
import { classifyFoil } from '@/lib/cards/foil-style';
import { useCardThumb } from '@/lib/cards/card-thumbs';
import { ProxySegment } from './ProxySegment';
import { PriceOverrideBadge } from './PriceOverrideBadge';
import { RarityBadge } from './RarityBadge';
import { SetSymbol } from './SetSymbol';
import { FoilShimmer } from './FoilShimmer';
import { printedName } from '@spellcontrol/binder-routing';
import { CardName } from '@/components/shared/CardName';
import { ArtBadge } from './ArtBadge';
import './CardGridCell.css';

/**
 * Grid captions — the detail lines under a grid tile, per-line toggleable from
 * the "Details" toolbar popover (mirroring the decks "Show" prefs): persisted
 * per device, default on, and SHARED across every grid surface (one key, one
 * set of toggles — flipping them in the collection flips them on a list too).
 * `sortValue` echoes the active sort key's value (dates for the date sorts,
 * EDHREC rank for that sort, otherwise the card's price); `set` is the
 * collector-app set line — rarity-tinted keyrune symbol + set code · collector
 * number.
 */
export interface GridCaptionPrefs {
  sortValue: boolean;
  set: boolean;
}

const GRID_CAPTION_PREFS_KEY = 'mtg-collection-grid-caption-prefs';
// Pre-details boolean key (PR #1203) — read once for migration, then unused.
const GRID_CAPTION_LEGACY_KEY = 'mtg-collection-grid-caption';
const DEFAULT_GRID_CAPTION_PREFS: GridCaptionPrefs = { sortValue: true, set: true };
const GRID_CAPTION_LABEL: Record<keyof GridCaptionPrefs, string> = {
  sortValue: 'Price / sort value',
  set: 'Set & rarity',
};

/**
 * Rendered height (px at the default 16px root) of ONE caption line, and the
 * extra height the caption footer plate adds below the last line — keep both in
 * sync with .collection-grid-captions / .collection-grid-caption in
 * styles/collection.css, where they are rem; scale them by `remScale()`.
 * Folded into the collection grid virtualizer's row-height estimate, which is
 * measureElement-free, so an estimate/CSS mismatch shows up as scroll drift.
 */
export const GRID_CAPTION_H = 20;
export const GRID_CAPTION_PLATE_PAD = 4;

/** The browser's text size against the 16px default: what a rem-sized box measures in px. */
export function remScale(): number {
  if (typeof document === 'undefined') return 1;
  const px = parseFloat(getComputedStyle(document.documentElement).fontSize);
  return px > 0 ? px / 16 : 1;
}

function readStoredGridCaptionPrefs(): GridCaptionPrefs {
  try {
    const raw = localStorage.getItem(GRID_CAPTION_PREFS_KEY);
    if (raw) {
      return { ...DEFAULT_GRID_CAPTION_PREFS, ...(JSON.parse(raw) as Partial<GridCaptionPrefs>) };
    }
    // Migrate the legacy all-or-nothing toggle: an explicit "off" carries over
    // as everything off; "on"/absent falls through to the defaults.
    if (localStorage.getItem(GRID_CAPTION_LEGACY_KEY) === '0') {
      return { sortValue: false, set: false };
    }
  } catch {
    /* ignore */
  }
  return DEFAULT_GRID_CAPTION_PREFS;
}

/** Caption prefs state + write-through persistence, for any grid surface. */
export function useGridCaptionPrefs(): [GridCaptionPrefs, (next: GridCaptionPrefs) => void] {
  const [prefs, setPrefs] = useState<GridCaptionPrefs>(readStoredGridCaptionPrefs);
  const update = (next: GridCaptionPrefs) => {
    setPrefs(next);
    try {
      localStorage.setItem(GRID_CAPTION_PREFS_KEY, JSON.stringify(next));
      localStorage.removeItem(GRID_CAPTION_LEGACY_KEY);
    } catch {
      /* ignore */
    }
  };
  return [prefs, update];
}

/** Checkbox list for the caption prefs — the body of a "Details" popover. */
export function GridCaptionList({
  prefs,
  onChange,
}: {
  prefs: GridCaptionPrefs;
  onChange: (next: GridCaptionPrefs) => void;
}) {
  return (
    <ul
      className="list-stack list-stack--flush toolbar-popover-list"
      role="menu"
      aria-label="Card details"
    >
      {(Object.keys(GRID_CAPTION_LABEL) as (keyof GridCaptionPrefs)[]).map((k) => (
        <li key={k} role="presentation">
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={prefs[k]}
            className={`toolbar-popover-item${prefs[k] ? ' active' : ''}`}
            onClick={() => onChange({ ...prefs, [k]: !prefs[k] })}
          >
            <span className="toolbar-popover-check" aria-hidden>
              {prefs[k] ? '✓' : ''}
            </span>
            {GRID_CAPTION_LABEL[k]}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** The set caption's label — "SET · 123" — or null when the line is off. */
export function gridSetLabel(card: EnrichedCard, prefs: GridCaptionPrefs): string | null {
  if (!prefs.set) return null;
  return `${card.setCode.toUpperCase()}${card.collectorNumber ? ` · ${card.collectorNumber}` : ''}`;
}

interface CardGridCellProps {
  card: EnrichedCard;
  /** Copies this tile stands for; the ×qty chip shows only when >1. */
  qty: number;
  /** Zoom bucket from lib/util/grid-zoom's `zoomBucket` → the `grid-<size>` class. */
  size: '1x' | '2x' | '3x';
  /** Click / Enter / Space on the tile (preview, or toggle in select mode). */
  onActivate: () => void;
  /** Caption line 1 — the active sort key's value. null hides the line. */
  caption?: string | null;
  /** Caption line 2 — set symbol + `gridSetLabel`. null hides the line. */
  setLabel?: string | null;
  /** Collection bulk-select affordances. */
  selectMode?: boolean;
  selected?: boolean;
  /** Chips rendered beside the ×qty badge in the bottom-left corner. */
  cornerExtras?: ReactNode;
  /** Bottom-right badge cluster (deck/binder) — collection only. */
  badges?: ReactNode;
  /**
   * The badges draw the ×qty corner themselves (the collection's one plate,
   * `CopyPlaces` with a `lead`), so the tile skips its own corner.
   */
  badgesHoldCorner?: boolean;
  /**
   * The caption is the card's price (the default sort's caption), so a
   * manual price shows as a pencil beside it. Other captions (dates, rank)
   * are not a price, and the mark has nothing to annotate.
   */
  priceCaption?: boolean;
  /** Appended to the tile's aria-label (e.g. surplus copies). */
  ariaExtra?: string;
  /**
   * The card's ⋮ (a `CardRowMenu variant="tile"`). A sibling of the tile, not
   * a child: the tile's own button must not hold a control. Revealed on hover or focus
   * under a fine pointer and always shown under a coarse one; a right-click
   * on the cell opens the same menu (STYLE_GUIDE § Verbs — Menus).
   */
  menu?: ReactNode;
  /**
   * Say nothing about how many copies this tile stands for: no ×qty chip, and
   * no "quantity N" in the accessible name. A friend's collection withholds
   * quantity by contract, and the aria-label states it unconditionally — so
   * passing `qty={1}` would still have announced "quantity 1", which is a
   * count the surface is not allowed to report.
   */
  hideQty?: boolean;
  /**
   * False for a card that stands for its oracle, not a printing: a browse
   * list names a card, and EDHREC counts every printing as one (STYLE_GUIDE
   * cards-collection, "EDHREC data has no single printing to name"). It drops
   * the rarity mark, which would otherwise read "common" for a card with no
   * printing behind it.
   */
  printing?: boolean;
  /**
   * Rarity as a corner chip on the art when the set caption is off. The chip
   * lands on the card's printed mana cost (top-right), so a surface that can't
   * afford that (the friend and share views, whose tiles carry no set caption)
   * passes false and puts rarity in the caption line instead.
   */
  rarityOnArt?: boolean;
  /**
   * A third caption line under the set line: a plain-words fact about this
   * card that must read without hover (the friend hub's "Spare copy"). Callers
   * fold the same words into `ariaExtra`, since captions are aria-hidden.
   */
  note?: string | null;
  /**
   * Copies of this card already in a trade being built. Above 0 the art takes
   * the accent ring. Nothing else is drawn on the card face (its name and cost
   * corners stay clear); the count is the caller's caption line and `ariaExtra`.
   */
  pickedCount?: number;
  /**
   * A control that belongs to the tile's caption (the trade "+"). It is a
   * sibling of the aria-hidden caption plate, not inside it: a button in a
   * hidden subtree is a focusable control with no name. Reserves room on the
   * plate's right so a caption line never runs under it.
   */
  action?: ReactNode;
}

/**
 * The single card tile used by every grid surface (collection, lists) — the
 * grid twin of `CardRow`. Owns the `.collection-grid-*` visual contract: art
 * with foil treatment, the rarity badge / corner chips / badge cluster
 * overlays, and the "Details" caption plate below the card. Interaction,
 * virtualization and per-surface chips stay with the caller; this is purely
 * presentational. See STYLE_GUIDE "Card row information hierarchy".
 */
export function CardGridCell({
  card,
  qty,
  size,
  onActivate,
  caption = null,
  setLabel = null,
  selectMode = false,
  selected = false,
  cornerExtras,
  badges,
  badgesHoldCorner = false,
  priceCaption = false,
  ariaExtra,
  hideQty = false,
  menu,
  printing = true,
  rarityOnArt = true,
  note = null,
  pickedCount = 0,
  action,
}: CardGridCellProps) {
  const foilStyle = classifyFoil(card);
  const foilClass = foilStyle !== 'none' ? ` is-foil foil-${foilStyle}` : '';
  // Name-keyed CDN thumb is only a fallback — it resolves to Scryfall's
  // default printing, so the row card's own art always wins.
  const thumb = useCardThumb(card.imageNormal ? undefined : card.name, 'normal');
  const art = card.imageNormal ?? thumb;
  // The art URL resolving is not the art being painted: a lazy <img> is blank
  // until it loads (a wall of empty boxes on a wide grid). Until it has, the
  // name-bearing placeholder shows behind it.
  const [loadedArt, setLoadedArt] = useState<string | undefined>(undefined);
  const artReady = !!art && loadedArt === art;
  // The plate holds the proxy segment when it holds the corner; otherwise the
  // corner opens with it.
  const holdsCorner = !!(badges && badgesHoldCorner);
  const cornerProxy = !holdsCorner && !!card.proxy;
  const corner = !holdsCorner && ((qty > 1 && !hideQty) || !!cornerExtras || cornerProxy);

  return (
    <div
      className={`collection-grid-cell${menu && !selectMode ? ' has-menu' : ''}${
        action ? ' has-action' : ''
      }`}
    >
      <div
        className={`collection-grid-item grid-${size}${foilClass}${pickedCount > 0 ? ' is-picked' : ''}${
          selectMode ? ' is-selectable' : ''
        }${selected ? ' is-selected' : ''}`}
      >
        {/* The tile holds controls (identity links, the binder mark), and a
            button cannot hold controls (axe nested-interactive), so the tile is
            plain and this button is stretched over it (collection.css
            .collection-grid-open); the marks sit above it. */}
        <button
          type="button"
          className="collection-grid-open"
          aria-pressed={selectMode ? selected : undefined}
          onClick={onActivate}
          aria-label={`${printedName(card)}${hideQty ? '' : `, quantity ${qty}`}${card.foil ? ', foil' : ''}${
            card.proxy ? ', proxy' : ''
          }${card.priceOverride !== undefined ? ', manually priced' : ''}${
            caption && caption !== '—' ? `, ${caption}` : ''
          }${setLabel ? `, ${setLabel}` : ''}${ariaExtra ?? ''}${
            selectMode ? (selected ? ', selected' : ', not selected') : ''
          }`}
        />
        {selectMode && (
          <span className="collection-grid-check" data-checked={selected} aria-hidden>
            {selected && <Check width={14} height={14} strokeWidth={1.8} />}
          </span>
        )}
        {!artReady && (
          <div
            className={`collection-grid-placeholder collection-grid-placeholder--clamped${
              corner || badges ? ' has-foot' : ''
            }${art ? ' is-pending' : ''}`}
            aria-hidden={art ? true : undefined}
          >
            {/* Clamped to the lines that fit; the tile's accessible name
                carries the whole name. */}
            <span className="collection-grid-placeholder-name">
              <CardName card={card} />
            </span>
          </div>
        )}
        {art && (
          <img
            src={art}
            alt=""
            loading="lazy"
            className="collection-grid-img collection-grid-img--fill"
            ref={(el) => {
              if (el?.complete && el.naturalWidth > 0) setLoadedArt(art);
            }}
            onLoad={() => setLoadedArt(art)}
          />
        )}
        {card.foil && <FoilShimmer seed={card.copyId} />}
        {/* The Set & rarity caption line carries rarity (glyph tint) and set
            code, so the on-art rarity badge is suppressed while it's shown.
            It takes the top-right, beside the ⋮. */}
        {setLabel === null && printing && rarityOnArt && (
          <div className="collection-grid-topright">
            <RarityBadge rarity={card.rarity} className="collection-grid-rarity" />
          </div>
        )}
        {/* The ×qty corner and the badge cluster share the bottom edge as one
            row, so neither is drawn over the other: the cluster sits beside
            the corner where it fits and wraps to the line above where it
            doesn't (collection.css .collection-grid-foot). A proxy says so as
            the first segment of that row: on the plate when the plate holds
            the corner (CopyPlaces' lead), else at the start of the corner. */}
        {(corner || badges) && (
          <div className="collection-grid-foot">
            {corner && (
              <div className="collection-grid-corner">
                {cornerProxy && (
                  <ArtBadge className="collection-grid-proxy-plate">
                    <ProxySegment />
                  </ArtBadge>
                )}
                {qty > 1 && !hideQty && (
                  <ArtBadge className="collection-grid-qty">
                    <span className="collection-grid-qty-x" aria-hidden="true">
                      ×
                    </span>
                    {qty}
                  </ArtBadge>
                )}
                {cornerExtras}
              </div>
            )}
            {badges && <div className="collection-grid-badges">{badges}</div>}
          </div>
        )}
      </div>
      {/* Select mode turns a tap into a toggle, so the ⋮ steps aside (CSS,
          no `has-menu`) rather than sitting under a pointer that can no longer
          reach it. It stays mounted: a right-click on a selected tile opens
          the selection's actions through it. */}
      {menu}
      {(caption !== null || setLabel !== null || note || action) && (
        <div className="collection-grid-captions" aria-hidden="true">
          {caption !== null && (
            <div className="collection-grid-caption">
              {caption}
              {priceCaption && (
                <PriceOverrideBadge
                  card={card}
                  variant="pencil"
                  className="collection-grid-override"
                />
              )}
            </div>
          )}
          {setLabel !== null && (
            <div className="collection-grid-caption collection-grid-caption--set">
              <SetSymbol setCode={card.setCode} rarity={card.rarity} />
              <span className="collection-grid-caption-set-label" title={setLabel}>
                {setLabel}
              </span>
            </div>
          )}
          {note && (
            <div className="collection-grid-caption collection-grid-caption--note">{note}</div>
          )}
        </div>
      )}
      {action && <div className="collection-grid-action">{action}</div>}
    </div>
  );
}
