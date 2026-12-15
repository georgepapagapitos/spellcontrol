import { create } from 'zustand';

/**
 * After Edit printing changes a stack, focus goes to the sub-row of the
 * printing it now holds (or the stack's row when it is one printing again).
 * The request names the changed slots, not the card, so only the row that
 * holds them answers: a slot id belongs to one zone, so a sideboard edit
 * never moves focus to the mainboard row of the same name. The row that owns
 * a slot expands, focuses, then clears the request.
 */
interface PrintingFocusRequest {
  slotIds: readonly string[];
}

interface PrintingFocusState {
  request: PrintingFocusRequest | null;
  ask: (slotIds: readonly string[]) => void;
  clear: () => void;
}

/** A request no row picks up in this long (the stack is filtered out of view,
 *  or its section is collapsed) is dropped, so it can't steal focus later. */
export const PRINTING_FOCUS_TTL_MS = 1500;

let expiry: ReturnType<typeof setTimeout> | undefined;

export const usePrintingFocusStore = create<PrintingFocusState>((set, get) => ({
  request: null,
  ask: (slotIds) => {
    clearTimeout(expiry);
    // A new request replaces the last one outright.
    const request = { slotIds: [...slotIds] };
    set({ request });
    expiry = setTimeout(() => {
      if (get().request === request) set({ request: null });
    }, PRINTING_FOCUS_TTL_MS);
  },
  clear: () => {
    clearTimeout(expiry);
    set({ request: null });
  },
}));

/** Whether a focus request is for one of these slots. */
export function requestTargets(
  request: PrintingFocusRequest | null,
  slotIds: readonly string[]
): boolean {
  return !!request && request.slotIds.some((id) => slotIds.includes(id));
}
