import { useEffect, useRef, useState } from 'react';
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
  // The form as it was last filled. Captured on the render that shows the new
  // fill, and held in state so the owner can read `dirty` while rendering.
  const [filled, setFilled] = useState({ epoch, snapshot });
  if (filled.epoch !== epoch) setFilled({ epoch, snapshot });
  const dirty = active && filled.epoch === epoch && snapshot !== filled.snapshot;
  const isDirty = () => dirty;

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

  const dirtyRef = useRef(dirty);
  useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);
  useEffect(() => {
    if (!active) return;
    const warn = (e: BeforeUnloadEvent) => {
      if (dirtyRef.current) e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [active]);

  return { dirty, canDismiss, confirmLeave, request, dialog };
}
