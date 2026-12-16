// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import { DECK_FORMAT_CONFIGS } from '@/deck-builder/lib/constants/archetypes';
import { AddZoneToggle } from './AddZoneToggle';

const names = (container: HTMLElement) =>
  [...container.querySelectorAll('label')].map((l) => l.textContent);

describe('AddZoneToggle', () => {
  it('offers In the box after Considering, for a deck with a sideboard', () => {
    const { container } = render(
      <AddZoneToggle
        addZone="main"
        setAddZone={() => {}}
        formatConfig={DECK_FORMAT_CONFIGS.commander}
      />
    );
    expect(names(container)).toEqual(['Mainboard', 'Sideboard', 'Considering', 'In the box']);
  });

  it('offers In the box even without a format', () => {
    const { container } = render(
      <AddZoneToggle addZone="main" setAddZone={() => {}} formatConfig={null} />
    );
    expect(names(container)).toEqual(['Mainboard', 'Considering', 'In the box']);
  });

  it('picks In the box as one exclusive radio', () => {
    const setAddZone = vi.fn();
    const { getByRole } = render(
      <AddZoneToggle addZone="box" setAddZone={setAddZone} formatConfig={null} />
    );
    expect(getByRole('radio', { name: 'In the box' })).toHaveProperty('checked', true);
    fireEvent.click(getByRole('radio', { name: 'Considering' }));
    expect(setAddZone).toHaveBeenCalledWith('considering');
  });

  // Overlay audit 2026-12-16, P2-7/P3-5: on a phone the four buttons took a
  // third of the sheet at 200% text. The same choice renders as one menu pill
  // too, and the CSS shows one form or the other.
  it('offers the same zones as one menu for a phone', () => {
    const setAddZone = vi.fn();
    const { container, getByRole } = render(
      <AddZoneToggle
        addZone="considering"
        setAddZone={setAddZone}
        formatConfig={DECK_FORMAT_CONFIGS.commander}
      />
    );
    const pill = container.querySelector('.deck-editor-zone-select button');
    expect(pill?.textContent).toContain('Considering');
    fireEvent.click(pill!);
    const options = [...getByRole('listbox').querySelectorAll('[role="option"]')];
    expect(options.map((o) => o.textContent)).toEqual([
      'Mainboard',
      'Sideboard',
      'Considering',
      'In the box',
    ]);
    fireEvent.click(options[3]);
    expect(setAddZone).toHaveBeenCalledWith('box');
  });
});
