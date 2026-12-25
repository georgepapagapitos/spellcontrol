import { describe, expect, it } from 'vitest';
import { namedEngine } from './deckSynergy';

const axis = (
  key: 'superfriends' | 'poison' | 'equipment' | 'tribal' | 'tokens' | 'sacrifice' | 'graveyard',
  producers: number,
  payoffs: number
) => ({ axis: key, producers, payoffs });

describe('the engine the deck page names', () => {
  it('agrees with how the deck wins, not with whatever is busiest', () => {
    // An Atraxa list: 27 planeswalker-ish cards, 5 planeswalkers, wins by infect.
    const axes = [axis('superfriends', 27, 2), axis('poison', 20, 4)];
    expect(namedEngine(axes, 'poison')?.axis).toBe('poison');
  });

  it('names none on thin evidence', () => {
    // A Kozilek list: the Eldrazi read as 3 and 3, capped at the payoff count.
    expect(namedEngine([axis('tribal', 3, 3)], 'go-wide')).toBeUndefined();
    expect(namedEngine([axis('equipment', 12, 0)], 'go-wide')).toBeUndefined();
    expect(namedEngine(undefined, undefined)).toBeUndefined();
  });

  it('keeps a big engine over the thin one the win path names', () => {
    // A Sidisi list: sacrifice outlets with two payoffs beside a real graveyard engine.
    const axes = [axis('sacrifice', 8, 2), axis('graveyard', 18, 12)];
    expect(namedEngine(axes, 'aristocrats')?.axis).toBe('graveyard');
  });

  it('counts a voltron commander as the payoff of its equipment', () => {
    const axes = [axis('equipment', 13, 0)];
    expect(namedEngine(axes, 'voltron')).toMatchObject({ producers: 13, payoffs: 1 });
  });

  it('takes the busiest engine when the win path says nothing', () => {
    const axes = [axis('tokens', 8, 4), axis('tribal', 19, 20)];
    expect(namedEngine(axes, 'infinite-combo')?.axis).toBe('tribal');
    expect(namedEngine(axes, undefined)?.axis).toBe('tribal');
  });
});

describe('lands matter is named by its payoffs, not by its lands', () => {
  const lands = (payoffs: number) => [{ axis: 'landfall' as const, producers: 22, payoffs }];

  it('stays unnamed on a few payoffs among the ramp', () => {
    expect(namedEngine(lands(3), undefined)).toBeUndefined();
    expect(namedEngine(lands(5), undefined)).toBeUndefined();
  });

  it('is named on a real set of them', () => {
    expect(namedEngine(lands(6), undefined)?.axis).toBe('landfall');
  });
});
