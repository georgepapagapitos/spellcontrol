import { create } from 'zustand';
import { addToast } from '@/lib/overlays/toast-stack';
import { genId } from '@/lib/util/id';
import { isForeignSession } from '@/lib/sync/device-session';

export type ToastTone = 'info' | 'success' | 'warn' | 'error';

export interface Toast {
  id: string;
  message: string;
  tone: ToastTone;
  /** Action button label (e.g. "Undo"). */
  actionLabel?: string;
  /** Fired when the action button is clicked. The toast is dismissed afterward. */
  onAction?: () => void;
  /** Auto-dismiss duration in ms. 0 means stay until dismissed. */
  durationMs: number;
  createdAt: number;
  /** How many identical toasts have coalesced into this one (>=2 once coalesced; absent means 1). */
  repeat?: number;
  /** Timestamp of the last coalesce bump — used to restart the auto-dismiss timer. */
  bumpedAt?: number;
}

interface ToastsState {
  toasts: Toast[];
  push(input: {
    message: string;
    tone?: ToastTone;
    actionLabel?: string;
    onAction?: () => void;
    durationMs?: number;
  }): string;
  dismiss(id: string): void;
  /** The account is leaving: take down every toast whose button could act on it. */
  dropAccountActions(): void;
  clear(): void;
}

export const useToastsStore = create<ToastsState>((set) => ({
  toasts: [],
  push: ({ message, tone = 'info', actionLabel, onAction, durationMs = 5000 }) => {
    const id = genId('toast');
    // Another tab took the device over and this one is reloading: whatever it
    // would say (a save failed, N cards removed) is about an account it no longer is.
    if (isForeignSession()) return id;
    const toast: Toast = {
      id,
      message,
      tone,
      actionLabel,
      onAction,
      durationMs,
      createdAt: Date.now(),
    };
    // addToast coalesces identical plain toasts and caps the list length.
    set((s) => ({ toasts: addToast(s.toasts, toast) }));
    // Returns the freshly-minted id even when coalesced (the coalesced toast
    // keeps its original id, but callers only use this for an optional dismiss).
    return id;
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  // Reload is the one action that belongs to the device, not to an account: the
  // failed-wipe notice must survive the sign-out that raised it.
  dropAccountActions: () =>
    set((s) => ({ toasts: s.toasts.filter((t) => !t.onAction || t.actionLabel === 'Reload') })),
  clear: () => set({ toasts: [] }),
}));

/** Imperative helper for non-component callers. */
export const toast = {
  show: (input: Parameters<ToastsState['push']>[0]) => useToastsStore.getState().push(input),
  dismiss: (id: string) => useToastsStore.getState().dismiss(id),
};
