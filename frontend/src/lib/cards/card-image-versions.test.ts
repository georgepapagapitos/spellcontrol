// @vitest-environment happy-dom
import { modernScryfallImage } from '@spellcontrol/deck-metrics';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  _resetForTests,
  deckPrintingIds,
  freshImageUrl,
  freshenCollectionImages,
  freshenDeckImages,
  freshenScryfallCard,
  loadImageVersions,
  setImageVersions,
} from './card-image-versions';
import type { Deck } from '@/store/decks';

// Perplexing Chimera (SLD 7039): Scryfall's first image was a phone photo of a
// foil; the scan replaced it on 2026-10-04 under stamp 1791120518.
const CHIMERA = '81cea94d-e8a2-4c88-b121-9806eb7cc210';
const url = (size: string, stamp?: number, face = 'front') =>
  `https://cards.scryfall.io/${size}/${face}/8/1/${CHIMERA}.jpg${stamp ? `?${stamp}` : ''}`;
// What a stored URL reads as once Scryfall's JPEGs are gone (E1088).
const want = (...a: Parameters<typeof url>) => modernScryfallImage(url(...a));
const OLD = 1790000000;
const NEW = 1791120518;

beforeEach(() => {
  localStorage.clear();
  _resetForTests();
});

describe('freshImageUrl', () => {
  it('moves a stored URL onto a newer stamp', () => {
    setImageVersions({ [CHIMERA]: String(NEW) });
    expect(freshImageUrl(url('normal', OLD))).toBe(want('normal', NEW));
    expect(freshImageUrl(url('art_crop', OLD))).toBe(want('art_crop', NEW));
  });

  it('adds a stamp to a URL stored without one', () => {
    setImageVersions({ [CHIMERA]: String(NEW) });
    expect(freshImageUrl(url('small'))).toBe(want('small', NEW));
  });

  // A card resolved after the swap already carries the newest stamp; an older
  // entry in the map must never pull it back onto the photo.
  it('never moves a URL backward', () => {
    setImageVersions({ [CHIMERA]: String(OLD) });
    const current = want('normal', NEW);
    expect(freshImageUrl(current)).toBe(current);
  });

  it('leaves unknown printings, other hosts and empty values alone', () => {
    setImageVersions({ [CHIMERA]: String(NEW) });
    const other =
      'https://cards.scryfall.io/grid/front/0/0/00000000-0000-0000-0000-000000000001.webp?1';
    expect(freshImageUrl(other)).toBe(other);
    const elsewhere = `https://example.com/${CHIMERA}.jpg?1`;
    expect(freshImageUrl(elsewhere)).toBe(elsewhere);
    expect(freshImageUrl(undefined)).toBeUndefined();
    expect(freshImageUrl(null)).toBeNull();
  });
});

describe('setImageVersions', () => {
  it('reports a change only when a stamp moves forward, and persists it', () => {
    expect(setImageVersions({ [CHIMERA]: String(OLD) })).toBe(true);
    expect(setImageVersions({ [CHIMERA]: String(OLD) })).toBe(false);
    expect(setImageVersions({ [CHIMERA]: String(OLD - 1) })).toBe(false);
    expect(setImageVersions({ [CHIMERA]: 'not-a-number' })).toBe(false);
    expect(setImageVersions({ [CHIMERA]: String(NEW) })).toBe(true);

    _resetForTests();
    loadImageVersions();
    expect(freshImageUrl(url('normal', OLD))).toBe(want('normal', NEW));
  });

  it('survives a corrupt stored map', () => {
    localStorage.setItem('spellcontrol:card-image-versions', '{not json');
    loadImageVersions();
    expect(freshImageUrl(url('normal', OLD))).toBe(want('normal', OLD));
  });
});

describe('freshenCollectionImages', () => {
  it('rewrites every image field and keeps the array when nothing moved', () => {
    const cards = [
      { scryfallId: CHIMERA, imageSmall: want('small', OLD), imageNormal: want('normal', OLD) },
      { scryfallId: 'other', imageNormal: 'https://cards.scryfall.io/grid/front/a/b/x.webp?1' },
    ];
    expect(freshenCollectionImages(cards)).toBe(cards);

    setImageVersions({ [CHIMERA]: String(NEW) });
    const out = freshenCollectionImages(cards);
    expect(out[0]).toEqual({
      scryfallId: CHIMERA,
      imageSmall: want('small', NEW),
      imageNormal: want('normal', NEW),
    });
    expect(out[1]).toBe(cards[1]);
    expect(freshenCollectionImages(out)).toBe(out);
  });
});

describe('rows persisted with JPEG URLs (E1088)', () => {
  it('rewrites a stored JPEG URL to WebP even when no stamp is known', () => {
    expect(freshImageUrl(url('normal', OLD))).toBe(want('normal', OLD));
    expect(freshImageUrl(url('art_crop'))).toContain('/art/');
    expect(freshImageUrl(url('art_crop'))).toMatch(/\.webp$/);
  });

  it('rewrites collection rows and deck cards with no stamp map at all', () => {
    const cards = [{ scryfallId: CHIMERA, imageSmall: url('small', OLD) }];
    expect(freshenCollectionImages(cards)[0].imageSmall).toBe(want('small', OLD));
    const card = { id: CHIMERA, image_uris: { normal: url('normal', OLD) } };
    expect(freshenScryfallCard(card)?.image_uris?.normal).toBe(want('normal', OLD));
  });

  it('fills a legacy image_uris key from its WebP twin', () => {
    const card = {
      id: CHIMERA,
      image_uris: { grid: want('normal', OLD) } as Record<string, string>,
    };
    expect(freshenScryfallCard(card)?.image_uris?.normal).toBe(want('normal', OLD));
  });
});

describe('freshenScryfallCard', () => {
  it('rewrites top-level image_uris without adding card_faces', () => {
    setImageVersions({ [CHIMERA]: String(NEW) });
    const card = {
      id: CHIMERA,
      image_uris: { normal: url('normal', OLD), large: url('large', OLD) },
    };
    const out = freshenScryfallCard(card);
    expect(out.image_uris).toEqual({ normal: want('normal', NEW), large: want('large', NEW) });
    expect('card_faces' in out).toBe(false);
    expect(freshenScryfallCard(out)).toBe(out);
    expect(freshenScryfallCard(null)).toBeNull();
  });

  it('rewrites both faces of a double-faced card', () => {
    setImageVersions({ [CHIMERA]: String(NEW) });
    const card = {
      id: CHIMERA,
      card_faces: [
        { image_uris: { normal: url('normal', OLD) } },
        { image_uris: { normal: url('normal', OLD, 'back') } },
      ],
    };
    const out = freshenScryfallCard(card);
    expect(out.card_faces?.map((f) => f.image_uris?.normal)).toEqual([
      want('normal', NEW),
      want('normal', NEW, 'back'),
    ]);
    expect('image_uris' in out).toBe(false);
  });
});

describe('freshenDeckImages', () => {
  const deck = (): Deck =>
    ({
      id: 'd1',
      commander: { id: CHIMERA, image_uris: { normal: want('normal', OLD) } },
      partnerCommander: null,
      cards: [{ slotId: 's1', card: { id: CHIMERA, image_uris: { normal: want('normal', OLD) } } }],
      sideboard: [],
      considering: [],
    }) as unknown as Deck;

  it('rewrites the commander and every slot, and keeps unchanged decks', () => {
    const decks = [deck()];
    expect(freshenDeckImages(decks)).toBe(decks);

    setImageVersions({ [CHIMERA]: String(NEW) });
    const out = freshenDeckImages(decks);
    expect(out[0].commander?.image_uris?.normal).toBe(want('normal', NEW));
    expect(out[0].cards[0].card.image_uris?.normal).toBe(want('normal', NEW));
    expect(out[0].cards[0].slotId).toBe('s1');
    expect(out[0].sideboard).toBe(decks[0].sideboard);
    expect(freshenDeckImages(out)).toBe(out);
  });

  it('lists every printing a deck holds once', () => {
    const d = {
      ...deck(),
      // Fixture shapes only: the id is all deckPrintingIds reads.
      partnerCommander: { id: 'p' },
      sideboard: [{ card: { id: 's' } }],
      considering: [{ card: { id: CHIMERA } }],
    } as unknown as Deck;
    expect(deckPrintingIds([d]).sort()).toEqual([CHIMERA, 'p', 's'].sort());
  });
});

describe('a row already found fresh', () => {
  const url = `https://cards.scryfall.io/grid/front/8/1/${CHIMERA}.webp?${OLD}`;

  it('is not read again until a stamp moves', () => {
    let reads = 0;
    const cards = [
      {
        get imageNormal() {
          reads++;
          return url;
        },
      },
    ];
    expect(freshenCollectionImages(cards)).toBe(cards);
    const first = reads;
    expect(freshenCollectionImages(cards)).toBe(cards);
    expect(reads).toBe(first);
    setImageVersions({ [CHIMERA]: String(NEW) });
    expect(freshenCollectionImages(cards)[0].imageNormal).toContain(`?${NEW}`);
  });
});
