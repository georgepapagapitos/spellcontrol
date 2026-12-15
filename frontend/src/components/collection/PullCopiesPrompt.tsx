import { Modal } from '@/components/overlays/Modal';
import { Button } from '@/components/shared/Button';
import { haptics } from '@/lib/util/haptics';
import type { StealableCopy } from '@/lib/collection/allocations';
import type { EnrichedCard } from '@/types/index';

interface Props {
  /** The deck the copies would go to. */
  deckName: string;
  /** The held copies, each with the deck or cube holding it. */
  pulls: ReadonlyArray<{ copy: EnrichedCard; donor: StealableCopy }>;
  /** Free copies that go in either way: offers "Add without moving". */
  freeCount: number;
  onMove: () => void;
  onSkip: () => void;
  onCancel: () => void;
}

/** Where the held copies are, as one clause: two names at most, then a count. */
function donorClause(names: string[]): string {
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names[0]} and ${names.length - 1} others`;
}

/**
 * Confirm for adding copies from the collection that another deck or a
 * physical cube holds. The collection's twin of the deck editor's
 * MovePrintingPrompt, with the same "nothing moves silently" contract and,
 * for one copy, the same wording: name where the copy is, say what that
 * deck loses, and move it only on the explicit choice. Free copies in the
 * same add can still go in alone ("Add without moving").
 */
export function PullCopiesPrompt({ deckName, pulls, freeCount, onMove, onSkip, onCancel }: Props) {
  const n = pulls.length;
  const first = pulls[0];
  const names = [...new Set(pulls.map((p) => p.donor.donorDeckName))];
  const title =
    n === 1 ? `Move your ${first.copy.name} to ${deckName}?` : `Move ${n} copies to ${deckName}?`;
  const body =
    n === 1
      ? first.donor.donorKind === 'cube'
        ? `Your ${first.copy.setName} copy will be released from ${first.donor.donorDeckName}.`
        : `Your ${first.copy.setName} copy is in ${first.donor.donorDeckName}, which will be left short a copy.`
      : `They're in ${donorClause(names)}, which will be left short.`;
  return (
    <Modal onClose={onCancel} labelledBy="pull-copies-title">
      <h2 id="pull-copies-title" className="choice-dialog-title">
        {title}
      </h2>
      <p className="choice-dialog-body">{body}</p>
      <div className="choice-dialog-actions">
        <Button onClick={onCancel}>Cancel</Button>
        {freeCount > 0 && <Button onClick={onSkip}>Add without moving</Button>}
        <Button
          variant="primary"
          onClick={() => {
            haptics.tap();
            onMove();
          }}
          autoFocus
        >
          {n === 1 ? 'Move it' : 'Move them'}
        </Button>
      </div>
    </Modal>
  );
}
