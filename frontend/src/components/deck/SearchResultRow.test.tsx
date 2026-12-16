// @vitest-environment happy-dom
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { SearchResultRow } from './SearchResultRow';
import { InDeckCount, NotLegalBadge, OffColorBadge } from './row-badges';

// Review of E1164 (#3350): with every child in one SeparatedList, the warning
// chips and the binder icon got dots between them ("Off-color · Not legal ·
// owned 2 · [icon] · in deck × 2"). A dot separates facts; the chips lead the
// line as one gap-spaced group, and the icon sits inside the "owned" fact.
function row() {
  return render(
    <MemoryRouter>
      <ul>
        <SearchResultRow
          resultIndex={0}
          active={false}
          onHover={() => {}}
          addLabel="Add Counterspell"
          addDisabled={false}
          onAdd={() => {}}
          name="Counterspell"
          onPreview={() => {}}
          chips={
            <>
              <OffColorBadge />
              <NotLegalBadge />
            </>
          }
        >
          <span className="inline-card-search-owned-fact">
            <span>owned 2</span>
            <span className="card-list-binder-badge" />
          </span>
          <InDeckCount count={2} />
        </SearchResultRow>
      </ul>
    </MemoryRouter>
  );
}

describe('Add cards row meta', () => {
  it('leads with the chips as one group and dots only the facts', () => {
    const { container } = row();
    const items = [...container.querySelectorAll('.inline-card-search-meta .sep-list-item')];
    expect(items).toHaveLength(2);
    const group = items[0].querySelector('.inline-card-search-chips');
    expect(group?.querySelectorAll('.card-search-badge')).toHaveLength(2);
    expect(group?.querySelector('.sep-list-dot')).toBeNull();
    expect(container.querySelectorAll('.inline-card-search-meta .sep-list-dot')).toHaveLength(1);
    const text = (items[0].textContent ?? '') + (items[1].textContent ?? '');
    expect(text.replace(/\u00A0/g, ' ')).toBe('Off-colorNot legalowned 2 · in deck × 2');
  });

  it('has no chip group when there is no warning', () => {
    const { container } = render(
      <MemoryRouter>
        <ul>
          <SearchResultRow
            resultIndex={0}
            active={false}
            onHover={() => {}}
            addLabel="Add Sol Ring"
            addDisabled={false}
            onAdd={() => {}}
            name="Sol Ring"
            onPreview={() => {}}
          >
            <span>owned 1</span>
          </SearchResultRow>
        </ul>
      </MemoryRouter>
    );
    expect(container.querySelector('.inline-card-search-chips')).toBeNull();
  });
});
