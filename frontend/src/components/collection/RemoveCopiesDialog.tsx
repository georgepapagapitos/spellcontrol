import '@/styles/card-edit-dialog.css';
import { useState } from 'react';
import { Modal } from '@/components/overlays/Modal';
import { Button } from '@/components/shared/Button';
import { RemovalLines } from './RemovalLines';

interface Props {
  cardName: string;
  /** Copies of this printing+finish owned right now. */
  total: number;
  /** What removing `count` would take that isn't a plain copy. */
  removalLines?: (count: number) => string[];
  onConfirm: (count: number) => void;
  onCancel: () => void;
}

/**
 * Shown when removing from a stacked row (qty > 1): lets the user pick how
 * many copies of this one printing+finish to delete. Rows never mix
 * printings, so "remove 2 of 3" is unambiguous.
 */
export function RemoveCopiesDialog({ cardName, total, removalLines, onConfirm, onCancel }: Props) {
  // Default to one copy, not all of them: this dialog exists because the row
  // is stacked, and "remove some" is why the user is here. Defaulting to
  // `total` made the safe path the extra work, and paired with an autofocused
  // Remove it put "delete every copy of this printing" one Enter away.
  const [qty, setQty] = useState(1);
  const clamp = (n: number) => Math.max(1, Math.min(total, n));
  // A stack that shrinks under the picked count lowers it for good: if the
  // stack grows again, the count stays where the person last saw it.
  const [seenTotal, setSeenTotal] = useState(total);
  const [stackChanged, setStackChanged] = useState(false);
  if (seenTotal !== total) {
    setSeenTotal(total);
    setStackChanged(true);
    if (qty > total) setQty(Math.max(1, total));
  }
  const count = Math.min(qty, total);
  // Raw text mirror of qty — lets the field go blank/mid-edit; the clamp only
  // runs at commit (blur/Enter), not on every keystroke. Resynced from qty
  // during render (not an effect — avoids react-hooks/set-state-in-effect)
  // whenever the stepper buttons change it.
  const [qtyText, setQtyText] = useState('1');
  const [prevCount, setPrevCount] = useState(count);
  if (prevCount !== count) {
    setPrevCount(count);
    setQtyText(String(count));
  }

  return (
    <Modal onClose={onCancel} labelledBy="remove-copies-title">
      <h2 id="remove-copies-title" className="choice-dialog-title">
        Remove {cardName}
      </h2>
      <p className="choice-dialog-body">
        You own {total} {total === 1 ? 'copy' : 'copies'} of this printing.
      </p>
      <div className="card-edit-qty">
        <span className="card-edit-qty-label">Copies to remove</span>
        <div className="card-edit-qty-controls">
          <button
            type="button"
            className="card-edit-qty-btn"
            onClick={() => setQty(clamp(count - 1))}
            aria-label="Decrease"
          >
            −
          </button>
          <input
            type="number"
            inputMode="numeric"
            className="card-edit-qty-input"
            min={1}
            max={total}
            value={qtyText}
            onChange={(e) => setQtyText(e.target.value)}
            onBlur={() => {
              const n = Math.floor(Number(qtyText));
              const next = Number.isFinite(n) ? clamp(n) : 1;
              setQty(next);
              setQtyText(String(next));
            }}
            enterKeyHint="done"
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
            aria-label="Copies to remove"
          />
          <button
            type="button"
            className="card-edit-qty-btn"
            onClick={() => setQty(clamp(count + 1))}
            aria-label="Increase"
          >
            +
          </button>
        </div>
        {total > 0 && count >= total && (
          <span className="card-edit-qty-warn">This removes every copy of this printing.</span>
        )}
        <div role="status">
          {stackChanged && (
            <p className="card-edit-stack-changed">
              Stack changed while open: now {total} {total === 1 ? 'copy' : 'copies'}.
            </p>
          )}
          {removalLines && total > 0 && <RemovalLines count={count} lines={removalLines(count)} />}
        </div>
      </div>
      <div className="choice-dialog-actions">
        {/* Safe default for a destructive dialog — see ConfirmDialog. */}
        <Button onClick={onCancel} autoFocus>
          Cancel
        </Button>
        <Button variant="danger" disabled={total === 0} onClick={() => onConfirm(count)}>
          Remove {count}
        </Button>
      </div>
    </Modal>
  );
}
