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
 * replays the build. Disabled, and says why, when the deck has no recorded
 * last build to take from.
 */
export function AnotherTakeToggle({ lastBuild, checked, onChange }: AnotherTakeToggleProps) {
  const available = lastBuild.length > 0;
  return (
    <section className="deck-builder-section">
      <SwitchRow
        label="Another take"
        hint={
          available
            ? 'Swaps the flexible picks of the last build for different ones. Locked cards, lands, staples and whole combos stay.'
            : 'Not available for this deck: it has no record of the cards its last build picked.'
        }
        checked={available && checked}
        disabled={!available}
        onChange={onChange}
      />
    </section>
  );
}
