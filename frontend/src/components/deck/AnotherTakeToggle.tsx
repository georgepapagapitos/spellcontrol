import { SwitchRow } from '@/components/shared/form';

interface AnotherTakeToggleProps {
  /** The last build's picks the take works from (lib/deck/another-take). */
  lastBuild: readonly string[];
  checked: boolean;
  onChange: (on: boolean) => void;
}

/**
 * The regenerate page's "Another take" (E1116): rebuild at the same settings
 * with different flexible picks. Off by default, since a plain regenerate
 * replays the build. Disabled, and says why, when there is no last build to
 * take from: the deck has none on record, or the commander has changed.
 */
export function AnotherTakeToggle({ lastBuild, checked, onChange }: AnotherTakeToggleProps) {
  const available = lastBuild.length > 0;
  return (
    <section className="deck-builder-section">
      <SwitchRow
        label="Another take"
        hint={
          available
            ? 'New flexible picks. Staples, locks and combos stay.'
            : 'No last build to work from for this commander.'
        }
        checked={available && checked}
        disabled={!available}
        onChange={onChange}
      />
    </section>
  );
}
