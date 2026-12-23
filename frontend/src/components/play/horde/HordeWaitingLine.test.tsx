// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { HordeRevealSheet } from './HordeRevealSheet';
import { HordeDamageSheet } from './HordeDamageSheet';
import { EndGameDialog } from '../EndGameDialog';

afterEach(cleanup);

const LINE = '30 damage waits for this reveal (Ana 20, you 10)';
const reveal = (waiting: string | null) => (
  <HordeRevealSheet
    revealed={[]}
    toResolveIds={new Set()}
    waveEndId={null}
    onConfirm={() => {}}
    waiting={waiting}
  />
);

describe('damage waiting on a reveal, on screen', () => {
  it('is said in the reveal sheet, in a live region that was already there', () => {
    const { rerender } = render(reveal(null));
    const region = screen.getByRole('status');
    expect(region.textContent).toBe('');
    rerender(reveal(LINE));
    expect(screen.getByRole('status')).toBe(region);
    expect(region.textContent).toBe(LINE);
  });

  it('leaves the damage sheet with no form to deal it twice while it is being sent', () => {
    render(
      <HordeDamageSheet
        libraryCount={60}
        result={null}
        sending={30}
        onConfirm={() => {}}
        onDone={() => {}}
        onClose={() => {}}
      />
    );
    expect(screen.getByRole('status').textContent).toBe('Sending 30 damage…');
    expect(screen.queryByRole('button', { name: 'Confirm' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Done' })).toBeTruthy();
  });

  it('is named as dropped before the game is ended by hand', () => {
    const horde = { held: [{ k: 'damage', n: 30, seat: 0, ts: 1 }] };
    render(
      <EndGameDialog
        game={{ players: [], horde: horde as never }}
        onConfirm={() => {}}
        onCancel={() => {}}
      />
    );
    expect(screen.getByText(/30 damage still waiting on the reveal is dropped/)).toBeTruthy();
  });
});
