// E1153: EDHREC's `gamechangers` cardlist lags a Game Changer update. A card the
// December 14, 2026 update removed must not come back as a Game Changer through
// EDHREC's flag (bracketFit, the upgrade plan and the generator all OR it in).
import { describe, expect, it } from 'vitest';
import { parseEdhrecResponse } from './client';

const card = (name: string) => ({
  name,
  sanitized: name.toLowerCase(),
  num_decks: 50,
  potential_decks: 100,
});

describe('EDHREC gamechangers flag', () => {
  it('drops a card the latest update removed and keeps a current Game Changer', () => {
    const data = parseEdhrecResponse(
      {
        container: {
          json_dict: {
            cardlists: [
              {
                tag: 'gamechangers',
                cardviews: [card('Consecrated Sphinx'), card('Rhystic Study')],
              },
            ],
          },
        },
      },
      'test-commander'
    );
    const byName = new Map(data.cardlists.allNonLand.map((c) => [c.name, c]));
    expect(byName.get('Consecrated Sphinx')?.isGameChanger).toBe(false);
    expect(byName.get('Rhystic Study')?.isGameChanger).toBe(true);
  });
});
