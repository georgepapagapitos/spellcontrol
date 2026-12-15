// @vitest-environment happy-dom
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { ForkedFromBadge } from './ForkedFromBadge';
import { isOfficialFork } from '@/lib/social/official-source';

function renderBadge(props: React.ComponentProps<typeof ForkedFromBadge>) {
  return render(
    <MemoryRouter>
      <ForkedFromBadge {...props} />
    </MemoryRouter>
  );
}

const precon = {
  slug: 'lorehold-cd34',
  ownerUsername: 'spellcontrol',
  deckName: 'Lorehold Legacies',
};

describe('ForkedFromBadge', () => {
  it("credits a player's deck to its builder", () => {
    renderBadge({
      forkedFrom: { slug: 'korvold-ab12', ownerUsername: 'alex', deckName: 'Korvold Treasure' },
    });
    const link = screen.getByRole('link');
    expect(link.textContent).toBe('Forked from Korvold Treasure by @alex');
    expect(link.getAttribute('href')).toBe('/d/korvold-ab12');
  });

  // A precon is Wizards' deck: its copy names the product, never the house
  // account (style-guide/social.md § Official precons).
  it('names the precon for a copy of an official precon', () => {
    renderBadge({ forkedFrom: precon, official: true });
    const link = screen.getByRole('link');
    expect(link.textContent).toBe('Copied from the Lorehold Legacies precon');
    expect(link.getAttribute('href')).toBe('/d/lorehold-cd34');
  });

  it('trusts only the caller, not the handle in the blob', () => {
    renderBadge({ forkedFrom: precon });
    expect(screen.getByRole('link').textContent).toBe(
      'Forked from Lorehold Legacies by @spellcontrol'
    );
  });
});

describe('isOfficialFork (the owner\u2019s own editor only)', () => {
  it('reads the copy stamp, and the reserved handle for copies stamped before it', () => {
    expect(isOfficialFork({ ...precon, official: true })).toBe(true);
    expect(isOfficialFork(precon)).toBe(true);
    expect(isOfficialFork({ ...precon, ownerUsername: 'alex' })).toBe(false);
  });
});
