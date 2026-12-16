import { useState } from 'react';

/**
 * Whether a text field takes focus when its surface opens (STYLE_GUIDE §
 * Interactive semantics, "Focus on open"). Focus on a phone raises the soft
 * keyboard, which covers whatever the surface opened to show, so the question
 * is why the person opened it:
 *
 * - `'type'`: typing is the reason (naming something new, a rename, a picker
 *   whose list is useless until you type, a paste or writing sheet, the phone's
 *   Search tab). Focus on every pointer.
 * - `'browse'`: they came to read or tap, and the field is a way to narrow
 *   what's shown (the zone viewer, the token creator, filter sheets, the
 *   avatar picker, Suggestions). Focus on a fine pointer only.
 *
 * A surface that states nothing gets `focusInto`'s default, which on a coarse
 * pointer lands on the first control that isn't a text field.
 */
export type FocusIntent = 'type' | 'browse';

const COARSE_POINTER = '(pointer: coarse)';
// The project's touch gate: a mouse or trackpad that can hover. A device with
// no hover or no pointer at all (a TV, some styluses) is not a desk.
const FINE_POINTER = '(hover: hover) and (pointer: fine)';

function matches(query: string): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia(query).matches
  );
}

/** Whether the primary pointer is a finger: the device whose keyboard is on screen. */
export function isCoarsePointer(): boolean {
  return matches(COARSE_POINTER);
}

/** `'type'` focuses everywhere; `'browse'` only on a fine, hovering pointer. */
export function shouldFocusOnOpen(intent: FocusIntent): boolean {
  return intent === 'type' || matches(FINE_POINTER);
}

/**
 * `autoFocus={useFocusOnOpen('browse')}`. Read once at mount, so the answer
 * can't flip under an open surface. `autoFocus` focuses the field in the
 * commit of the render that mounts it, which for a surface opened by a tap is
 * still inside that tap: iOS opens the keyboard only for focus inside the
 * gesture, never after a `requestAnimationFrame`, a timeout or an `await`.
 */
export function useFocusOnOpen(intent: FocusIntent): boolean {
  const [focus] = useState(() => shouldFocusOnOpen(intent));
  return focus;
}
