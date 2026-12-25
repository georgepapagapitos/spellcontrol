/**
 * Would a land enter untapped on the board as it stands? Split out of
 * `./engine.ts` to keep it under the size ratchet.
 */

import type { LandPerm } from './engine-helpers';
import type { LandFace, ManaCard } from './types';

interface Board {
  cards: readonly ManaCard[];
  faceOf: (id: number) => LandFace;
  opponents: number;
  lands: () => readonly LandPerm[];
  hand: () => readonly number[];
  legendaryInPlay: () => boolean;
}

/** Would this land enter untapped now? `self` is its hand copy (a snarl can't reveal itself). */
export function createEntryRule({ cards, faceOf, opponents, lands, hand, legendaryInPlay }: Board) {
  return (face: LandFace, self: number): boolean => {
    const e = face.entry;
    switch (e.kind) {
      case 'untapped':
      case 'shock':
        return true;
      case 'bond':
        return opponents >= 2;
      case 'check':
        return lands().some((l) => faceOf(l.card).types & e.types);
      case 'fast':
        return lands().length <= 2;
      case 'early':
        return lands().length <= 1;
      case 'typed':
        return lands().filter((l) => faceOf(l.card).types & e.types).length >= e.count;
      case 'table':
        // Three opponents with about as many lands as you each.
        return opponents * lands().length >= e.count;
      case 'revealTribe':
        return hand().some(
          (id) =>
            id !== self && (cards[id].tribes.includes(e.tribe) || cards[id].tribes.includes('*'))
        );
      case 'slow':
        return lands().length >= 2;
      case 'basics':
        return lands().filter((l) => faceOf(l.card).basic).length >= e.count;
      case 'reveal': {
        let skipped = false;
        for (const id of hand()) {
          if (id === self && !skipped) {
            skipped = true;
            continue;
          }
          if (cards[id].landCard && faceOf(id).types & e.types) return true;
        }
        return false;
      }
      case 'legendary':
        return legendaryInPlay();
      default:
        return false;
    }
  };
}
