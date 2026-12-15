import { create } from 'zustand';

/**
 * After Edit printing changes a stack, focus goes to the sub-row of the
 * printing it now holds (or the stack's row when it is one printing again).
 * The row that owns that name expands, focuses, then clears the request.
 */
interface PrintingFocusState {
  request: { name: string; key: string } | null;
  ask: (name: string, key: string) => void;
  clear: () => void;
}

export const usePrintingFocusStore = create<PrintingFocusState>((set) => ({
  request: null,
  ask: (name, key) => set({ request: { name, key } }),
  clear: () => set({ request: null }),
}));
