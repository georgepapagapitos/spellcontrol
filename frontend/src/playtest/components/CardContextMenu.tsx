import { useState } from 'react';
import { X } from 'lucide-react';
import type { Zone } from '@/lib/playtest';
import { IconButton } from '@/components/shared/Button';
import type { ShortcutId } from '../lib/shortcuts';
import { nextGenericCounter } from '../lib/counter-kinds';
import { createTokenEntries, moveToEntries, type MadeToken } from './menu-entries';
import { SEPARATOR, TableContextMenu, type MenuEntry } from './TableContextMenu';

interface Props {
  x: number;
  y: number;
  cardName: string;
  stickers: string[];
  /** Live counter tallies on this card: what Add new counter numbers from,
   *  and whether the bulk rows have anything to act on. */
  counters: Record<string, number>;
  /** Other battlefield permanents this card can be attached to. */
  attachTargets: Array<{ id: string; name: string }>;
  /** Name of the permanent this card is currently attached to, if any. */
  attachedToName?: string;
  /** `null` detaches. */
  onAttach(targetId: string | null): void;
  /** Only true two-faced cards (transform/MDFC) offer Flip. */
  canTransform?: boolean;
  /** Current tapped / face-down state — the menu names the action that
   *  changes it ("Untap", "Turn face up") rather than a "Tap / Untap"
   *  toggle the player has to resolve against the board. */
  tapped?: boolean;
  faceDown?: boolean;
  /** Current phased-out state — purely a "doesn't interact right now"
   *  reminder flag, no rules enforcement. See `BattlefieldCard.phased`. */
  phased?: boolean;
  /** The live binding for a shortcut, already formatted for display — every
   *  row that has one prints it, so the menu teaches the keyboard instead of
   *  competing with it. Omitted (tests, previews) simply prints no keys. */
  keyFor?(id: ShortcutId): string | undefined;
  onClose(): void;
  /** Opens the shared CardPreview (B6-07). Omitted (no menu item) when this
   *  card has no resolvable ScryfallCard to preview. */
  onPreview?(): void;
  onTap(): void;
  onAddCounter(kind: string): void;
  /** EDHPlay's Custom Counters: the dialog that sets every count at once. */
  onOpenCustomCounters(): void;
  /** Bulk steps across every counter already on the card, and clearing them
   *  all. Omitted hides the rows; a card with no counters shows them off. */
  onAdjustAllCounters?(op: 'inc' | 'dec' | 'double' | 'clear'): void;
  onAddSticker(text: string): void;
  onRemoveSticker(index: number): void;
  onFlip(): void;
  onTransform(): void;
  onTogglePhased(): void;
  /** Current power/toughness modifier, if any — shown as the running total
   *  beside the ± steps so the menu never asks the player to remember what
   *  they have already pumped. */
  pt?: { power: number; toughness: number };
  /** The printed body when both halves are numbers. "Set power / toughness"
   *  has to know what the modifier is relative to, and a `*` creature has no
   *  printed number to set from, so omitted hides that row. */
  printedPt?: { power: number; toughness: number };
  onAdjustPT(power: number, toughness: number): void;
  /** Starts an arrow from this card. Online tables only — an arrow with
   *  nobody to see it is a note to yourself. Omitted hides the row. */
  onDrawArrow?(): void;
  /** Put this card on the stack, or put a copy of it there. */
  onPutOnStack(copy: boolean): void;
  /** The tokens this card makes, for EDHPlay's Create token submenu. Empty
   *  or omitted (a card that makes none) shows no row. */
  tokens?: readonly MadeToken[];
  onCreateToken?(token: MadeToken): void;
  /** Token-copy this card. When a multi-card selection is active and includes
   *  this card, the whole selection is copied — `selectionSize` says so. */
  onDuplicate(): void;
  /** How many cards this menu acts on (1 unless it was opened on a card in
   *  a live selection). Above 1 the menu says so and its batch-capable
   *  actions run over the whole selection. */
  selectionSize?: number;
  onMoveTo(zone: Zone, toIndex?: number): void;
  /** Cards in the library, which caps how far down a card can be buried.
   *  Omitted (tests, previews) hides the "X from top" row — there is no
   *  honest maximum to offer without it. */
  libraryCount?: number;
}

/** Power and toughness typed in as the numbers the card should read, for the
 *  effects that SET a body (Humility, becoming a 0/1) rather than pump it. */
function SetPtPage({
  current,
  onSet,
}: {
  current: { power: number; toughness: number };
  onSet(power: number, toughness: number): void;
}) {
  const [power, setPower] = useState(String(current.power));
  const [toughness, setToughness] = useState(String(current.toughness));
  const p = Number.parseInt(power, 10);
  const t = Number.parseInt(toughness, 10);
  const valid = Number.isFinite(p) && Number.isFinite(t);
  return (
    <form
      className="playtest-ctx-count"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) onSet(p, t);
      }}
    >
      <div className="playtest-ctx-count__step">
        <input
          type="number"
          value={power}
          onChange={(e) => setPower(e.target.value)}
          aria-label="Power"
        />
        <span aria-hidden>/</span>
        <input
          type="number"
          value={toughness}
          onChange={(e) => setToughness(e.target.value)}
          aria-label="Toughness"
        />
      </div>
      <button type="submit" className="playtest-ctx-action" disabled={!valid}>
        <span>{valid ? `Set to ${p}/${t}` : 'Set'}</span>
      </button>
    </form>
  );
}

/**
 * The menu behind a right-click / long-press on a battlefield permanent, laid
 * out the way EDHPlay lays out the same menu (the table these players arrive
 * from): tap / counters and power / move / face / copies and the stack /
 * information, a line between each group, and everything that needs a
 * stepper, a picker or a text field one submenu down. Every row prints its
 * live binding, the same one the board's keydown handler dispatches: the menu
 * is the discoverable face of the keyboard map, never a second set of
 * behavior.
 *
 * Phasing, copying onto the stack, attachments and stickers are ours
 * (EDHPlay has none of them in this menu) and live under More, last, where
 * they cost the common path nothing.
 */
export function CardContextMenu({
  x,
  y,
  cardName,
  stickers,
  counters,
  attachTargets,
  attachedToName,
  onAttach,
  canTransform = false,
  tapped = false,
  faceDown = false,
  phased = false,
  keyFor,
  onClose,
  onPreview,
  onTap,
  onAddCounter,
  onOpenCustomCounters,
  onAdjustAllCounters,
  onAddSticker,
  onRemoveSticker,
  onFlip,
  onTransform,
  onTogglePhased,
  pt,
  printedPt,
  onAdjustPT,
  onDrawArrow,
  onPutOnStack,
  onDuplicate,
  tokens = [],
  onCreateToken,
  selectionSize = 1,
  onMoveTo,
  libraryCount,
}: Props) {
  const [stickerText, setStickerText] = useState('');

  const key = (id: ShortcutId) => keyFor?.(id);

  function submitSticker() {
    const text = stickerText.trim();
    if (!text) return;
    onAddSticker(text);
    setStickerText('');
  }

  const hasCounters = Object.keys(counters).length > 0;

  const attachPage = (
    <>
      {attachedToName ? (
        <div className="playtest-ctx-attached">
          <span className="truncate-fill">{attachedToName}</span>
          <button type="button" onClick={() => onAttach(null)}>
            Unattach
          </button>
        </div>
      ) : (
        <div className="playtest-ctx-attached playtest-ctx-attached--none">Not attached</div>
      )}
      {attachTargets.length > 0 && (
        // A native <select> rather than a custom list: it stays usable at
        // any board size, opens the platform picker on touch, and is
        // keyboard/screen-reader correct for free.
        <select
          className="playtest-ctx-attach-select"
          value=""
          aria-label={`Attach ${cardName} to`}
          onChange={(e) => {
            if (e.target.value) onAttach(e.target.value);
          }}
        >
          <option value="">{attachedToName ? 'Move to…' : 'Attach to…'}</option>
          {attachTargets.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      )}
    </>
  );

  const stickersPage = (
    <>
      {/* The reducer hard-caps at 8 per card; mirror it here so the input
          can't silently swallow a 9th (the add would no-op). */}
      {stickers.length >= 8 ? (
        <div className="playtest-ctx-sticker-limit">Sticker limit reached (8 per card).</div>
      ) : (
        <div className="playtest-ctx-sticker-add">
          <input
            type="text"
            value={stickerText}
            onChange={(e) => setStickerText(e.target.value)}
            placeholder="flying"
            maxLength={30}
            aria-label="Sticker text"
            enterKeyHint="done"
            onKeyDown={(e) => {
              if (e.key === 'Enter') submitSticker();
            }}
          />
          <button
            type="button"
            disabled={!stickerText.trim()}
            onClick={submitSticker}
            aria-label="Add sticker"
          >
            Add
          </button>
        </div>
      )}
      {stickers.map((s, i) => (
        <div key={`${i}-${s}`} className="playtest-ctx-sticker">
          <span className="truncate-fill">{s}</span>
          <IconButton
            onClick={() => onRemoveSticker(i)}
            label={`Remove sticker ${s}`}
            icon={<X width={12} height={12} strokeWidth={2} />}
          />
        </div>
      ))}
    </>
  );

  const body = {
    power: (printedPt?.power ?? 0) + (pt?.power ?? 0),
    toughness: (printedPt?.toughness ?? 0) + (pt?.toughness ?? 0),
  };

  const items: MenuEntry[] = [
    { label: tapped ? 'Untap' : 'Tap', shortcut: key('tap-selection'), onClick: onTap },
    SEPARATOR,
    {
      label: 'Counters',
      shortcut: key('counters'),
      // EDHPlay's list: every row a verb, so the everyday +1/+1 is a single
      // click and anything finer is the Custom counters dialog.
      items: [
        // J opens the same dialog straight from the board, as on EDHPlay.
        { label: 'Custom counters', shortcut: key('counters'), onClick: onOpenCustomCounters },
        // A generic counter straight onto the card, as EDHPlay does: "Counter
        // 1", "Counter 2"…, each its own color. Named ones come from Custom
        // counters.
        { label: 'Add new counter', onClick: () => onAddCounter(nextGenericCounter(counters)) },
        {
          label: 'Add a +1/+1 counter',
          shortcut: key('counter-plus'),
          onClick: () => onAddCounter('+1/+1'),
        },
        {
          label: 'Add a −1/−1 counter',
          shortcut: key('counter-minus'),
          onClick: () => onAddCounter('-1/-1'),
        },
        SEPARATOR,
        // A card with no counters has nothing to step, so these stay in place
        // switched off: the submenu is the same shape on every card.
        ...(onAdjustAllCounters
          ? [
              {
                label: 'Add one to each',
                shortcut: key('counters-all-inc'),
                disabled: !hasCounters,
                onClick: () => onAdjustAllCounters('inc'),
              },
              {
                label: 'Take one off each',
                shortcut: key('counters-all-dec'),
                disabled: !hasCounters,
                onClick: () => onAdjustAllCounters('dec'),
              },
              {
                label: 'Double each',
                shortcut: key('counters-all-double'),
                disabled: !hasCounters,
                onClick: () => onAdjustAllCounters('double'),
              },
              SEPARATOR,
              {
                label: 'Remove every counter',
                disabled: !hasCounters,
                onClick: () => onAdjustAllCounters('clear'),
              },
            ]
          : []),
      ],
    },
    {
      label: 'Power / toughness',
      // EDHPlay's rows: one click a step, each printing its key. The running
      // total is on the card's own plates. A pump is a modifier, kept apart
      // from +1/+1 counters, because a pump that wears off at end of turn and
      // a counter that stays are different things at a real table.
      items: [
        ...(printedPt
          ? [
              {
                label: 'Set power / toughness',
                content: (
                  <SetPtPage
                    current={body}
                    onSet={(p, t) => {
                      onAdjustPT(p - body.power, t - body.toughness);
                      onClose();
                    }}
                  />
                ),
              },
            ]
          : []),
        SEPARATOR,
        ...(
          [
            ['Power +1', 'power-inc', 1, 0],
            ['Power −1', 'power-dec', -1, 0],
            ['Toughness +1', 'toughness-inc', 0, 1],
            ['Toughness −1', 'toughness-dec', 0, -1],
          ] as const
        ).map(([label, id, dp, dt]) => ({
          label,
          shortcut: key(id),
          onClick: () => onAdjustPT(dp, dt),
        })),
        SEPARATOR,
        {
          label: 'Back to printed size',
          disabled: !pt,
          onClick: () => pt && onAdjustPT(-pt.power, -pt.toughness),
        },
      ],
    },
    SEPARATOR,
    {
      label: 'Move to',
      items: moveToEntries({ from: 'battlefield', keyFor, libraryCount, onMoveTo }),
    },
    SEPARATOR,
    ...(canTransform ? [{ label: 'Flip', shortcut: key('transform'), onClick: onTransform }] : []),
    {
      label: faceDown ? 'Turn face up' : 'Turn face down',
      shortcut: key('face-down'),
      onClick: onFlip,
    },
    SEPARATOR,
    {
      label: selectionSize > 1 ? `Make ${selectionSize} token copies` : 'Make a token copy',
      shortcut: key('clone'),
      onClick: onDuplicate,
    },
    ...(onCreateToken ? createTokenEntries(tokens, onCreateToken) : []),
    ...(onDrawArrow
      ? [{ label: 'Draw an arrow', shortcut: key('arrow'), onClick: onDrawArrow }]
      : []),
    { label: 'Add to the stack', shortcut: key('stack-add'), onClick: () => onPutOnStack(false) },
    SEPARATOR,
    ...(onPreview ? [{ label: 'View information', onClick: onPreview }] : []),
    SEPARATOR,
    {
      label: 'More',
      items: [
        { label: phased ? 'Phase in' : 'Phase out', onClick: onTogglePhased },
        {
          label: 'Copy onto the stack',
          shortcut: key('stack-copy'),
          onClick: () => onPutOnStack(true),
        },
        ...(attachTargets.length > 0 || attachedToName
          ? [{ label: attachedToName ? 'Attached to' : 'Attach to', content: attachPage }]
          : []),
        {
          label: stickers.length > 0 ? `Stickers (${stickers.length})` : 'Stickers',
          content: stickersPage,
        },
      ],
    },
  ];

  // Opened on a card that is part of a selection, this menu acts on the whole
  // selection — the heading is what says so before anything is clicked.
  // Commander tax is not here: it lives on the coins above the command zone,
  // where it can be read and changed while the commander is on the table.
  const header = selectionSize > 1 && (
    <div className="playtest-ctx-selection">{selectionSize} cards selected</div>
  );

  return (
    <TableContextMenu
      x={x}
      y={y}
      title={selectionSize > 1 ? `${selectionSize} cards selected` : cardName}
      header={header}
      items={items}
      onClose={onClose}
    />
  );
}
