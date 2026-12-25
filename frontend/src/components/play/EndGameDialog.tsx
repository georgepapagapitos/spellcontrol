import { useState } from 'react';
import './EndGameDialog.css';
import { Modal } from '@/components/overlays/Modal';
import type { GameAction, GamePlayer, HordeTable } from '@spellcontrol/game-core';
import { Button } from '@/components/shared/Button';

/** What the chosen result adds to the `end` action. */
export type EndGameChoice = Pick<
  Extract<GameAction, { type: 'end' }>,
  'winnerSeat' | 'coopOutcome'
>;

const COOP_CHOICES = [
  { value: 'won', label: 'Survivors won' },
  { value: 'lost', label: 'Horde won' },
  { value: 'none', label: 'No result' },
] as const;

/**
 * End-game dialog with a real winner picker. If exactly one player is alive
 * it's pre-selected; the user can still pick "No winner" or override. The
 * picker is rendered on top of the game-board overlay (the body:has(.game-board)
 * z-index rule in play-setup.css handles the layering).
 *
 * A co-op Horde game has no winning player: it asks which side won, with
 * nothing picked, so a result is never saved by default.
 *
 * Shared between `/play`'s End button, the playtest board's game menu (a host
 * ends the table everyone is seated at) and the paper Horde table.
 */
export function EndGameDialog({
  game,
  noResult = true,
  note,
  onConfirm,
  onCancel,
}: {
  game: { players: GamePlayer[]; format?: string; horde?: HordeTable } | null;
  /** Horde only: offer "No result". The paper table has Discard for that. */
  noResult?: boolean;
  note?: string;
  onConfirm: (choice: EndGameChoice) => void;
  onCancel: () => void;
}) {
  const coop = game?.format === 'horde';
  const alive = game?.players.filter((p) => !p.eliminated) ?? [];
  const defaultWinner = alive.length === 1 ? alive[0].seat : null;
  const [winnerSeat, setWinnerSeat] = useState<number | null>(defaultWinner);
  const [outcome, setOutcome] = useState<(typeof COOP_CHOICES)[number]['value'] | null>(null);

  if (!game) return null;
  const save = () =>
    onConfirm(
      coop
        ? { winnerSeat: null, ...(outcome && outcome !== 'none' ? { coopOutcome: outcome } : {}) }
        : { winnerSeat }
    );
  const waiting = (game.horde?.held ?? []).reduce((n, e) => n + (e.k === 'damage' ? e.n : 0), 0);
  return (
    <Modal onClose={onCancel} label="End game">
      <h2 className="choice-dialog-title">End the game?</h2>
      <p className="choice-dialog-body">
        {coop ? 'Who won?' : 'Pick the winner, or end without one.'}
      </p>
      {note && <p className="choice-dialog-body">{note}</p>}
      {waiting > 0 && (
        <p className="choice-dialog-body">
          {waiting} damage still waiting on the reveal is dropped.
        </p>
      )}
      {/* Already native radios — the wrapper just needed to be a real fieldset
          instead of a div carrying role="radiogroup". */}
      <fieldset className="play-end-winners" aria-label="Winner">
        {coop &&
          COOP_CHOICES.filter((c) => noResult || c.value !== 'none').map((c, i) => (
            <label
              key={c.value}
              className={`play-end-winner ${outcome === c.value ? 'is-selected' : ''}`}
            >
              <input
                type="radio"
                name="winner"
                checked={outcome === c.value}
                onChange={() => setOutcome(c.value)}
                autoFocus={i === 0}
              />
              <span>{c.label}</span>
            </label>
          ))}
        {!coop &&
          game.players.map((p) => (
            <label
              key={p.seat}
              className={`play-end-winner ${winnerSeat === p.seat ? 'is-selected' : ''}`}
            >
              <input
                type="radio"
                name="winner"
                checked={winnerSeat === p.seat}
                onChange={() => setWinnerSeat(p.seat)}
              />
              <span>{p.name}</span>
            </label>
          ))}
        {!coop && (
          <label className={`play-end-winner ${winnerSeat === null ? 'is-selected' : ''}`}>
            <input
              type="radio"
              name="winner"
              checked={winnerSeat === null}
              onChange={() => setWinnerSeat(null)}
            />
            <span>No winner</span>
          </label>
        )}
      </fieldset>
      <div className="choice-dialog-actions">
        <Button onClick={onCancel}>Cancel</Button>
        <Button variant="primary" onClick={save} disabled={coop && !outcome} autoFocus={!coop}>
          Save
        </Button>
      </div>
    </Modal>
  );
}
