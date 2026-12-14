import { describe, expect, it } from 'vitest';
import { budgetResidualReason, type ResidualFacts } from './budgetResidualNote';

const facts = (over: Partial<ResidualFacts> = {}): ResidualFacts => ({
  currency: 'USD',
  floor: 0.1,
  landsLeft: [],
  limitsReached: [],
  allProtected: false,
  sawCheaper: true,
  overage: 0,
  ...over,
});

// E1147: the residual said "no cheaper alternative for the remaining cards"
// while cheaper cards were left under a floor. Each case states one true reason.
describe('budgetResidualReason (E1147)', () => {
  it('names the floor and the build rules when cheaper cards were left', () => {
    expect(budgetResidualReason(facts())).toBe(
      "every cheaper card left saves under $0.10 or breaks one of the deck's build rules"
    );
  });

  it('says no cheaper card was found when none was', () => {
    expect(budgetResidualReason(facts({ sawCheaper: false }))).toBe(
      'no cheaper card was found for the cards left'
    );
  });

  it('keeps the protected reason when every card left is protected', () => {
    expect(budgetResidualReason(facts({ allProtected: true }))).toBe(
      'every remaining card is protected or has no cheaper equivalent'
    );
  });

  it('names only the limits reached', () => {
    expect(budgetResidualReason(facts({ limitsReached: ['20 value cuts'] }))).toBe(
      'the swaps stopped at the limit of 20 value cuts'
    );
    expect(
      budgetResidualReason(facts({ limitsReached: ['20 same-role swaps', '20 value cuts'] }))
    ).toBe('the swaps stopped at the limit of 20 same-role swaps and 20 value cuts');
    expect(
      budgetResidualReason(
        facts({ limitsReached: ['20 same-role swaps', '20 value cuts', '8 land swaps'] })
      )
    ).toBe('the swaps stopped at every swap limit');
  });

  it('names a land a cheaper one could still replace past the land swap limit', () => {
    expect(
      budgetResidualReason(
        facts({
          landsLeft: [
            { name: 'Dual 9', price: 5 },
            { name: 'Dual 10', price: 5 },
            { name: 'Dual 11', price: 5 },
          ],
        })
      )
    ).toBe(
      'Dual 9 ($5.00) and 2 more lands could still go for a cheaper land, past the limit of 8 land swaps'
    );
  });

  it('adds one sentence for the land the rules kept, by why', () => {
    const held = (why: 'plan' | 'staple' | 'fixer' | 'utility' | 'noBasic') =>
      budgetResidualReason(
        facts({ held: { name: 'Command Tower', price: 0.3, saving: 0.25, why, cap: 2.3 } })
      );
    const lead =
      "every cheaper card left saves under $0.10 or breaks one of the deck's build rules";
    expect(held('plan')).toBe(`${lead}. Command Tower stays: the deck's plan uses it`);
    expect(held('staple')).toBe(
      `${lead}. Command Tower stays: a land in at least 40% of this commander's decks is cut only when it costs over $2.30`
    );
    expect(held('fixer')).toBe(
      `${lead}. Command Tower stays: a land that fixes three or more colors is cut only when it costs over $2.30`
    );
    expect(held('utility')).toBe(
      `${lead}. Command Tower stays: a land other than a plain dual or a fetch for a basic is cut only when it costs over $2.30`
    );
    expect(held('noBasic')).toBe(
      `${lead}. Command Tower stays: every basic it could go for is excluded`
    );
  });

  // Atraxa $25 ended $5.30 over and the note named a $0.30 Command Tower, which
  // read as the reason the deck was over.
  it('names the kept land only when cutting it closes a tenth of the overage, or the floor', () => {
    const held = (saving: number, overage: number) =>
      budgetResidualReason(
        facts({
          overage,
          held: { name: 'Command Tower', price: saving + 0.05, saving, why: 'staple', cap: 2.33 },
        })
      );
    const lead =
      "every cheaper card left saves under $0.10 or breaks one of the deck's build rules";
    expect(held(0.25, 5.3)).toBe(lead);
    expect(held(0.53, 5.3)).toBe(
      `${lead}. Command Tower stays: a land in at least 40% of this commander's decks is cut only when it costs over $2.33`
    );
    expect(held(0.09, 0.2)).toBe(lead);
  });

  it('prices in euros', () => {
    expect(budgetResidualReason(facts({ currency: 'EUR', floor: 0.5 }))).toBe(
      "every cheaper card left saves under €0.50 or breaks one of the deck's build rules"
    );
  });
});
