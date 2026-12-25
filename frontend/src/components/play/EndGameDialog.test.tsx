// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { makePlayer } from '@spellcontrol/game-core';
import { EndGameDialog } from './EndGameDialog';

const players = ['Ana', 'Ben'].map((name, seat) =>
  makePlayer({
    id: `p${seat}`,
    userId: null,
    seat,
    name,
    startingLife: 40,
    isHost: seat === 0,
  })
);

const radios = () => screen.getAllByRole('radio').map((r) => r.parentElement!.textContent);
const save = () => screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;

describe('EndGameDialog', () => {
  it.each([
    ['Survivors won', { winnerSeat: null, coopOutcome: 'won' }],
    ['Horde won', { winnerSeat: null, coopOutcome: 'lost' }],
    ['No result', { winnerSeat: null }],
  ])('asks a co-op horde table which side won: %s', (label, choice) => {
    const onConfirm = vi.fn();
    render(
      <EndGameDialog
        game={{ players, format: 'horde' }}
        onConfirm={onConfirm}
        onCancel={() => {}}
      />
    );
    expect(radios()).toEqual(['Survivors won', 'Horde won', 'No result']);
    expect(save().disabled).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: label }));
    fireEvent.click(save());
    expect(onConfirm).toHaveBeenCalledWith(choice);
  });

  it('still asks every other format for a winning player', () => {
    const onConfirm = vi.fn();
    render(
      <EndGameDialog
        game={{ players, format: 'commander' }}
        onConfirm={onConfirm}
        onCancel={() => {}}
      />
    );
    expect(radios()).toEqual(['Ana', 'Ben', 'No winner']);
    fireEvent.click(screen.getByRole('radio', { name: 'Ben' }));
    fireEvent.click(save());
    expect(onConfirm).toHaveBeenCalledWith({ winnerSeat: 1 });
  });
});
