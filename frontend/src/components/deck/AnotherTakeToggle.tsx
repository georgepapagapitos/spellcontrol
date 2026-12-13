import { SwitchRow } from '@/components/shared/form';
import { TAKE_EXHAUSTED_HINT } from '@/lib/deck/another-take';

interface AnotherTakeToggleProps {
  /** The last build's picks the take works from (lib/deck/another-take). */
  lastBuild: readonly string[];
  /** The last take at these settings swapped next to nothing (`takeExhausted`). */
  exhausted?: boolean;
  checked: boolean;
  onChange: (on: boolean) => void;
}

/**
 * The regenerate page's "Another take" (E1116): rebuild at the same settings
 * with different flexible picks. Off by default, since a plain regenerate
 * replays the build. Disabled, and says why, when there is no last build to
 * take from (the deck has none on record, or the commander has changed), or
 * when the last take at these settings had next to nothing left to change.
 */
export function AnotherTakeToggle({
  lastBuild,
  exhausted = false,
  checked,
  onChange,
}: AnotherTakeToggleProps) {
  const available = lastBuild.length > 0 && !exhausted;
  return (
    <section className="deck-builder-section">
      <SwitchRow
        label="Another take"
        hint={
          lastBuild.length === 0
            ? 'No last build to work from for this commander.'
            : exhausted
              ? TAKE_EXHAUSTED_HINT
              : 'New flexible picks. Staples, locks and combos stay.'
        }
        checked={available && checked}
        disabled={!available}
        onChange={onChange}
      />
    </section>
  );
}
