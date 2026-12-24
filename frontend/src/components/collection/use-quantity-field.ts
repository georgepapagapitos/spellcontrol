import { useState } from 'react';

/**
 * What the person asked of the Quantity field. A typed number is a target; a
 * press on plus or minus is a step, kept with the number it showed.
 */
type Intent = { target: number } | { step: number; seen: number } | null;

/**
 * The edit dialog's quantity. The stack can change while the dialog is open (a
 * sync pull, another tab), so only the person's own intent is kept and the
 * number is worked out from it and the stack as it is now (E1223). The number
 * shown is always the number Save sends.
 */
export function useQuantityField(quantity: number | undefined) {
  const stack = quantity ?? 1;
  const [opened] = useState(stack);
  const [intent, setIntent] = useState<Intent>(null);
  // What is being typed; null when the field isn't being typed in, so a sync
  // never replaces it.
  const [draft, setDraft] = useState<string | null>(null);
  // A stack already over 99 keeps its size: the cap only stops it growing.
  const max = Math.max(99, opened, stack);
  const clamp = (n: number) => Math.max(0, Math.min(max, n));

  const resolve = (from: Intent): number => {
    if (from === null) return stack;
    if ('target' in from) return clamp(from.target);
    const stepped = stack + from.step;
    // Copies that left elsewhere count toward a minus: it never goes below the
    // number the person saw when they pressed it.
    return clamp(from.step < 0 ? Math.max(stepped, Math.min(stack, from.seen)) : stepped);
  };

  // A blank or half-typed field asks for nothing yet.
  const typed =
    draft !== null && draft.trim() !== '' && Number.isFinite(Number(draft))
      ? { target: clamp(Math.floor(Number(draft))) }
      : null;
  const current = typed ?? intent;
  const qty = resolve(current);

  return {
    qty,
    max,
    /** The field's text. */
    text: draft ?? String(qty),
    /** The stack is not the size it was when the dialog opened. */
    stackChanged: quantity !== undefined && quantity !== opened,
    type: setDraft,
    /** Leaving the field: what was typed becomes the target. */
    commit: () => {
      setIntent(current);
      setDraft(null);
    },
    press: (by: 1 | -1) => {
      const next = clamp(qty + by);
      setIntent(
        current && 'target' in current ? { target: next } : { step: next - stack, seen: next }
      );
      setDraft(null);
    },
  };
}
