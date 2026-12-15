// @vitest-environment happy-dom
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { ForkedFromBadge } from './ForkedFromBadge';

function renderBadge(forkedFrom: React.ComponentProps<typeof ForkedFromBadge>['forkedFrom']) {
  return render(
    <MemoryRouter>
      <ForkedFromBadge forkedFrom={forkedFrom} />
    </MemoryRouter>
  );
}

describe('ForkedFromBadge', () => {
  it("credits a player's deck to its builder", () => {
    renderBadge({ slug: 'korvold-ab12', ownerUsername: 'alex', deckName: 'Korvold Treasure' });
    const link = screen.getByRole('link');
    expect(link.textContent).toBe('Forked from Korvold Treasure by @alex');
    expect(link.getAttribute('href')).toBe('/d/korvold-ab12');
  });

  // A precon is Wizards' deck: its copy names the product, never the house
  // account (style-guide/social.md § Official precons).
  it('names the precon for a copy of an official precon', () => {
    renderBadge({
      slug: 'lorehold-cd34',
      ownerUsername: 'spellcontrol',
      deckName: 'Lorehold Legacies',
      official: true,
    });
    const link = screen.getByRole('link');
    expect(link.textContent).toBe('Copied from the Lorehold Legacies precon');
    expect(link.getAttribute('href')).toBe('/d/lorehold-cd34');
  });

  it('knows a precon copy stamped before the official bit by its reserved owner', () => {
    renderBadge({
      slug: 'lorehold-cd34',
      ownerUsername: 'spellcontrol',
      deckName: 'Lorehold Legacies',
    });
    expect(screen.getByRole('link').textContent).toBe('Copied from the Lorehold Legacies precon');
  });
});
