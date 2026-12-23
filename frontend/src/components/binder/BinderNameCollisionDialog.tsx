import { Modal } from '@/components/overlays/Modal';

export interface NameCollision {
  name: string;
  /** Staged files that share the name. */
  count: number;
  /** A binder the user already has carries it too. */
  existing: boolean;
}

interface Props {
  collisions: NameCollision[];
  onClose: () => void;
  onChoose: (strategy: 'merge' | 'separate') => void;
}

/** The ask when staged import files resolve to duplicate binder names. */
export function BinderNameCollisionDialog({ collisions, onClose, onChoose }: Props) {
  return (
    <Modal onClose={onClose} className="modal" labelledBy="binder-collision-title">
      <h2 className="choice-dialog-title" id="binder-collision-title">
        Duplicate binder names
      </h2>
      <ul className="choice-dialog-body" style={{ paddingLeft: 'var(--space-4)' }}>
        {collisions.map((c) => {
          const facts: string[] = [];
          if (c.count > 1) facts.push(`${c.count} staged files share this name`);
          if (c.existing) facts.push('already matches a binder you have');
          return (
            <li key={c.name}>
              <strong>"{c.name}"</strong>
              {facts.length > 0 ? `: ${facts.join('. ')}.` : ''}
            </li>
          );
        })}
      </ul>
      <div className="choice-dialog-options">
        {collisions.some((c) => c.count > 1) && (
          <button
            type="button"
            className="choice-dialog-option"
            onClick={() => onChoose('merge')}
            autoFocus
          >
            <span className="choice-dialog-option-title">Merge same-named files</span>
            <span className="choice-dialog-option-desc">
              Same-named files go into one binder. The rest keep their own.
            </span>
          </button>
        )}
        <button type="button" className="choice-dialog-option" onClick={() => onChoose('separate')}>
          <span className="choice-dialog-option-title">Keep them separate</span>
          <span className="choice-dialog-option-desc">
            One binder per file. Names may repeat
            {collisions.some((c) => c.existing) ? ', even next to existing binders' : ''}.
          </span>
        </button>
        <button type="button" className="choice-dialog-option" onClick={onClose}>
          <span className="choice-dialog-option-title">Rename first</span>
          <span className="choice-dialog-option-desc">Go back and edit the names.</span>
        </button>
      </div>
    </Modal>
  );
}
