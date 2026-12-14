/**
 * An action that waits before it acts, handed back to the control that
 * started it so the control can read busy (`done`) and call it off (`cancel`)
 * when the player dismisses the surface or picks something else. STYLE_GUIDE
 * § Menus, "An item that has to wait stays open and busy".
 */
export interface PendingAction {
  /** Settles when the wait ends: true if the action ran, false if it was called off. */
  done: Promise<boolean>;
  /** Calls the action off. Settles `done` with false; a no-op once it settled. */
  cancel(): void;
}
