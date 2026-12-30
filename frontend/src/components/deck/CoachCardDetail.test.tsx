// @vitest-environment happy-dom
import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { buildLandUpgradeFactors, buildOptimizeFactors } from '@/lib/coach/why-factors';
import type { Change } from '@/lib/coach/deck-change';
import { CoachCardDetail } from './CoachCardDetail';

describe('CoachCardDetail', () => {
  it('lists measured lines only, each ending in a full stop', () => {
    const change: Change = {
      id: 'x',
      type: 'cut',
      lane: 'upgrade',
      name: 'Beast Whisperer',
      roleLabel: 'Card advantage',
      group: 'excess:cardDraw',
      role: 'cardDraw',
      inclusion: 12,
      whyFactors: buildOptimizeFactors('cut', {
        reasonCategory: 'excess:cardDraw',
        roleLabel: 'Card advantage',
        inclusion: 12,
      }),
    };
    const { container } = render(
      <CoachCardDetail
        change={change}
        ctx={{ roleCounts: { cardDraw: 14 }, draws: () => true }}
        onPreview={vi.fn()}
        onAct={vi.fn()}
        acting={() => false}
      />
    );
    const text = container.textContent ?? '';
    expect(text).toContain('One of 14 card draw cards.');
    // "The weakest card in it" and "Lightly played here" grade the card.
    expect(text).not.toMatch(/weakest|Lightly played/);
    for (const line of container.querySelectorAll('li, p')) {
      expect(line.textContent).toMatch(/[.!?]$/);
    }
  });

  it('names the incoming card its facts are about on a paired cut', () => {
    const { container } = render(
      <CoachCardDetail
        change={{
          id: 'x',
          type: 'swap',
          lane: 'upgrade',
          pairedCut: true,
          name: 'Skullclamp',
          inName: 'Aether Snap',
          inclusion: 46,
        }}
        ctx={{}}
        onPreview={vi.fn()}
        onAct={vi.fn()}
        acting={() => false}
      />
    );
    expect(container.textContent).toContain('Skullclamp: 46% of decks.');
  });

  it('carries both sentences of a paired cut, where the row holds one', () => {
    const cutFact = "Aether Snap isn't on this commander's EDHREC page.";
    const reason = `${cutFact} Skullclamp draws extra cards on every trigger.`;
    const { container } = render(
      <CoachCardDetail
        change={{
          id: 'x',
          type: 'swap',
          lane: 'upgrade',
          pairedCut: true,
          name: 'Skullclamp',
          inName: 'Aether Snap',
          cutFact,
          reason,
        }}
        ctx={{}}
        onPreview={vi.fn()}
        onAct={vi.fn()}
        acting={() => false}
      />
    );
    expect(container.querySelector('.coach-detail-reason')?.textContent).toBe(reason);
  });

  it('says a land swap and its color gain once', () => {
    const { container } = render(
      <CoachCardDetail
        change={{
          id: 'x',
          type: 'swap',
          lane: 'lands',
          name: 'Tainted Wood',
          inName: 'Swamp',
          landColors: { adds: ['green'], short: [] },
          whyFactors: buildLandUpgradeFactors({
            fixesShortColors: [],
            addsColors: ['green'],
            strongerFixing: false,
            owned: true,
            outName: 'Swamp',
          }),
        }}
        ctx={{}}
        onPreview={vi.fn()}
        onAct={vi.fn()}
        acting={() => false}
      />
    );
    expect(container.textContent?.match(/Replaces/g)).toHaveLength(1);
    expect(container.textContent?.match(/Adds green/g)).toHaveLength(1);
  });
});
