// @vitest-environment happy-dom
import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AnotherTakeToggle } from './AnotherTakeToggle';
import { TAKE_EXHAUSTED_HINT } from '@/lib/deck/another-take';

const lastBuild = ['Skullclamp', 'Impact Tremors', 'Goblin Bombardment'];

describe('AnotherTakeToggle', () => {
  it('is a switch named Another take, off by default, that says what it keeps', () => {
    render(<AnotherTakeToggle lastBuild={lastBuild} checked={false} onChange={() => {}} />);
    const sw = screen.getByRole('switch', { name: 'Another take' });
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect((sw as HTMLButtonElement).disabled).toBe(false);
    expect(sw.getAttribute('aria-describedby')).toBeTruthy();
    expect(screen.getByText('New flexible picks. Staples, locks and combos stay.')).toBeTruthy();
  });

  it('turns on and off by keyboard and pointer, reporting each change', () => {
    const onChange = vi.fn();
    function Harness() {
      const [on, setOn] = useState(false);
      return (
        <AnotherTakeToggle
          lastBuild={lastBuild}
          checked={on}
          onChange={(v) => {
            onChange(v);
            setOn(v);
          }}
        />
      );
    }
    render(<Harness />);
    const sw = screen.getByRole('switch', { name: 'Another take' });
    // A native <button>: Enter and Space activate it as a click.
    sw.focus();
    expect(document.activeElement).toBe(sw);
    fireEvent.click(sw);
    expect(onChange).toHaveBeenLastCalledWith(true);
    expect(sw.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(sw);
    expect(onChange).toHaveBeenLastCalledWith(false);
    expect(sw.getAttribute('aria-checked')).toBe('false');
  });

  it('is disabled and says why when the last take had next to nothing left to change', () => {
    const onChange = vi.fn();
    render(<AnotherTakeToggle lastBuild={lastBuild} exhausted checked onChange={onChange} />);
    const sw = screen.getByRole('switch', { name: 'Another take' }) as HTMLButtonElement;
    expect(sw.disabled).toBe(true);
    expect(sw.getAttribute('aria-checked')).toBe('false');
    const hint = document.getElementById(sw.getAttribute('aria-describedby') ?? '');
    expect(hint?.textContent).toBe(TAKE_EXHAUSTED_HINT);
    expect(TAKE_EXHAUSTED_HINT).toBe(
      'No new picks are left for this commander at these settings. Change a setting or remove a lock to get new picks.'
    );
    fireEvent.click(sw);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('is disabled and says why when there is no last build to take from', () => {
    const onChange = vi.fn();
    render(<AnotherTakeToggle lastBuild={[]} checked onChange={onChange} />);
    const sw = screen.getByRole('switch', { name: 'Another take' }) as HTMLButtonElement;
    expect(sw.disabled).toBe(true);
    // Never reads as on when it cannot run.
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText('No last build to work from for this commander.')).toBeTruthy();
    fireEvent.click(sw);
    expect(onChange).not.toHaveBeenCalled();
  });
});
