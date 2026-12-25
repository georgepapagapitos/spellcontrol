import { describe, expect, it } from 'vitest';
import type { EnrichedCard } from '@/types';
import { bestOwnedCopyByName, ownedCopyImage } from './owned-printing';

const ID = 'fc817e07-c1f3-469f-9cf7-0945dea7400f';
const copy = (over: Partial<EnrichedCard>) =>
  ({ scryfallId: ID, finish: 'nonfoil', ...over }) as EnrichedCard;

describe('ownedCopyImage (E1088)', () => {
  it('re-sizes a stored WebP URL', () => {
    const stored = `https://cards.scryfall.io/grid/front/f/c/${ID}.webp?1`;
    expect(ownedCopyImage(copy({ imageNormal: stored }), 'art_crop')).toBe(
      `https://cards.scryfall.io/art/front/f/c/${ID}.webp?1`
    );
    expect(ownedCopyImage(copy({ imageNormal: stored }), 'small')).toBe(
      `https://cards.scryfall.io/thumb/front/f/c/${ID}.webp?1`
    );
  });

  it('reads a row persisted with a JPEG URL as its WebP twin', () => {
    const stored = `https://cards.scryfall.io/normal/front/f/c/${ID}.jpg?1`;
    expect(ownedCopyImage(copy({ imageNormal: stored }), 'large')).toBe(
      `https://cards.scryfall.io/display/front/f/c/${ID}.webp?1`
    );
  });

  it('builds a WebP path from the printing id when no image is stored', () => {
    expect(ownedCopyImage(copy({}), 'normal')).toBe(
      `https://cards.scryfall.io/grid/front/f/${'c'}/${ID}.webp`
    );
  });
});

describe('bestOwnedCopyByName', () => {
  let reads = 0;
  const owned = (name: string, finish: EnrichedCard['finish'], scryfallId = ID) =>
    Object.defineProperty(copy({ finish, scryfallId }), 'name', {
      get: () => {
        reads++;
        return name;
      },
    });

  const cards = [
    owned('Sol Ring', 'nonfoil', 'first'),
    owned('Sol Ring', 'etched', 'etched'),
    owned('Sol Ring', 'etched', 'later-etched'),
    owned('Arcane Signet', 'nonfoil', 'plain'),
    owned('Arcane Signet', 'foil', 'foil'),
    owned('Island', 'foil', ''),
    owned('Fire // Ice', 'nonfoil', 'split'),
  ];

  it('takes the best finish, the first copy of it, and only a copy with a printing', () => {
    expect(bestOwnedCopyByName('sol ring', cards)?.scryfallId).toBe('etched');
    expect(bestOwnedCopyByName('Arcane Signet', cards)?.scryfallId).toBe('foil');
    expect(bestOwnedCopyByName('fire // ice', cards)?.scryfallId).toBe('split');
    expect(bestOwnedCopyByName('Island', cards)).toBeUndefined();
    expect(bestOwnedCopyByName('Counterspell', cards)).toBeUndefined();
    expect(bestOwnedCopyByName('Sol Ring', [])).toBeUndefined();
  });

  // Every row thumbnail asks on every render (E1230): the collection is read once.
  it('reads the collection once, however many rows ask', () => {
    const own = [...cards];
    bestOwnedCopyByName('Sol Ring', own);
    reads = 0;
    for (let i = 0; i < 50; i++) bestOwnedCopyByName('Arcane Signet', own);
    expect(reads).toBe(0);
  });
});
