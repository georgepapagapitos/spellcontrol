import { useEffect, useRef } from 'react';
import { useConfirm } from './use-confirm';

interface Options {
  /** Whether there is a draft on screen at all. */
  active: boolean;
  /** Changes each time the form is (re)filled from its source. */
  epoch: number;
  /** Everything Save would write, serialized. */
  snapshot: string;
  /** Body of the ask. */
  body: string;
  onDiscard: () => void;
}

/**
 * Asks before unsaved edits are thrown away, and only when the draft differs
 * from what the form was filled with. Every way out goes through here: wire
 * `canDismiss` to the Modal (Escape, backdrop, Back), `request` to its own
 * close buttons; a reload or tab close is covered by `beforeunload`.
 */
export function useDiscardGuard({ active, epoch, snapshot, body, onDiscard }: Options) {
  const { confirm, dialog } = useConfirm();
  const latest = useRef(snapshot);
  const filled = useRef(snapshot);
  useEffect(() => {
    latest.current = snapshot;
  });
  // Declared after the effect above, so it reads the freshly filled form.
  useEffect(() => {
    filled.current = latest.current;
  }, [epoch]);

  const isDirty = () => active && latest.current !== filled.current;

  /** Resolves true when it is fine to leave. */
  const confirmLeave = async () =>
    !isDirty() ||
    confirm({
      title: 'Discard changes?',
      body,
      confirmLabel: 'Discard',
      cancelLabel: 'Keep editing',
      danger: true,
    });

  /** True when clean; otherwise asks, and discards on a yes. */
  const canDismiss = () => {
    if (!isDirty()) return true;
    void confirmLeave().then((ok) => {
      if (ok) onDiscard();
    });
    return false;
  };

  const request = () => {
    if (canDismiss()) onDiscard();
  };

  const isDirtyRef = useRef(isDirty);
  useEffect(() => {
    isDirtyRef.current = isDirty;
  });
  useEffect(() => {
    if (!active) return;
    const warn = (e: BeforeUnloadEvent) => {
      if (isDirtyRef.current()) e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [active]);

  return { canDismiss, confirmLeave, request, dialog };
}
