import { describe, it, expect } from 'vitest';
import { slimToScryfall, scryfallArtCrop } from './slim-to-scryfall';
import type { SlimCard } from './types';

describe('slimToScryfall', () => {
  it('applies the Dec 14, 2026 Game Changer update to a stale downloaded flag (E1153)', () => {
    const base: SlimCard = {
      oracleId: 'o',
      scryfallId: 's',
      name: 'Consecrated Sphinx',
      cmc: 6,
      typeLine: 'Creature — Sphinx',
      colors: ['U'],
      colorIdentity: ['U'],
      keywords: [],
      legalities: { commander: 'legal' },
      set: 'm10',
    };
    expect(slimToScryfall({ ...base, isGameChanger: true }).isGameChanger).toBeUndefined();
    expect(slimToScryfall({ ...base, name: 'Mana Drain' }).isGameChanger).toBe(true);
  });

  it('inflates the basic field set onto a ScryfallCard-shaped object', () => {
    const slim: SlimCard = {
      oracleId: 'oracle-abc',
      scryfallId: 'scry-abc',
      name: 'Solemn Simulacrum',
      manaCost: '{4}',
      cmc: 4,
      typeLine: 'Artifact Creature — Golem',
      oracleText: 'When this creature enters, you may search your library...',
      colors: [],
      colorIdentity: [],
      keywords: [],
      legalities: { commander: 'legal' },
      set: 'mh3',
      setName: 'Modern Horizons 3',
      collectorNumber: '123',
      rarity: 'rare',
      imageNormal: 'https://example/normal.jpg',
      usdPrice: '1.23',
      eurPrice: '1.05',
    };
    const card = slimToScryfall(slim);
    expect(card.id).toBe('scry-abc');
    expect(card.oracle_id).toBe('oracle-abc');
    expect(card.name).toBe('Solemn Simulacrum');
    expect(card.cmc).toBe(4);
    expect(card.legalities.commander).toBe('legal');
    expect(card.prices.usd).toBe('1.23');
    expect(card.prices.eur).toBe('1.05');
    expect(card.image_uris?.normal).toBe('https://example/normal.jpg');
    expect(card.rarity).toBe('rare');
  });

  it('falls back to common rarity for pre-v3 slim payloads without a rarity', () => {
    const slim: SlimCard = {
      oracleId: 'o',
      scryfallId: 's',
      name: 'Legacy Row',
      cmc: 0,
      typeLine: 'Artifact',
      colors: [],
      colorIdentity: [],
      keywords: [],
      legalities: {},
      set: 'leg',
    };
    expect(slimToScryfall(slim).rarity).toBe('common');
  });

  it('omits image_uris when no image data is present (deck builder gracefully degrades)', () => {
    const slim: SlimCard = {
      oracleId: 'o',
      scryfallId: 's',
      name: 'No Image',
      cmc: 0,
      typeLine: 'Token',
      colors: [],
      colorIdentity: [],
      keywords: [],
      legalities: {},
      set: 'tok',
    };
    expect(slimToScryfall(slim).image_uris).toBeUndefined();
  });

  it('derives the real art_crop from the normal image instead of the full card', () => {
    const slim: SlimCard = {
      oracleId: 'o',
      scryfallId: 's',
      name: 'High Perfect Morcant',
      cmc: 4,
      typeLine: 'Legendary Creature — Elf Noble',
      colors: ['B', 'G'],
      colorIdentity: ['B', 'G'],
      keywords: [],
      legalities: { commander: 'legal' },
      set: 'fin',
      imageNormal: 'https://cards.scryfall.io/normal/front/d/f/dfe7b8bf.jpg?1',
    };
    const card = slimToScryfall(slim);
    expect(card.image_uris?.art_crop).toBe(
      'https://cards.scryfall.io/art/front/d/f/dfe7b8bf.webp?1'
    );
    // normal stays the full-card image, now the grid WebP (E1088)
    expect(card.image_uris?.normal).toBe(
      'https://cards.scryfall.io/grid/front/d/f/dfe7b8bf.webp?1'
    );
  });

  it('scryfallArtCrop swaps any JPEG card size, so a small image never fills an art box', () => {
    const at = (size: string) => `https://cards.scryfall.io/${size}/front/d/8/d8f8.jpg?1`;
    for (const size of ['small', 'normal', 'large']) {
      expect(scryfallArtCrop(at(size))).toBe('https://cards.scryfall.io/art/front/d/8/d8f8.webp?1');
    }
  });

  it('scryfallArtCrop swaps any WebP card size too', () => {
    const at = (size: string) => `https://cards.scryfall.io/${size}/front/d/8/d8f8.webp?1`;
    for (const size of ['thumb', 'grid', 'display', 'crop', 'art']) {
      expect(scryfallArtCrop(at(size))).toBe(at('art'));
    }
  });

  it('scryfallArtCrop is a no-op for URLs without a card-size segment', () => {
    expect(scryfallArtCrop('https://example/art_crop/x.jpg')).toBe(
      'https://example/art_crop/x.jpg'
    );
  });

  it('passes through DFC faces', () => {
    const slim: SlimCard = {
      oracleId: 'o',
      scryfallId: 's',
      name: 'Front // Back',
      cmc: 2,
      typeLine: 'Instant // Land',
      colors: ['U'],
      colorIdentity: ['U'],
      keywords: [],
      legalities: { commander: 'legal' },
      set: 'znr',
      layout: 'modal_dfc',
      faces: [
        { name: 'Front', typeLine: 'Instant', oracleText: 'Counter target spell.' },
        { name: 'Back', typeLine: 'Land', oracleText: 'Enters tapped.' },
      ],
    };
    const card = slimToScryfall(slim);
    expect(card.card_faces).toHaveLength(2);
    expect(card.card_faces?.[0].name).toBe('Front');
    expect(card.card_faces?.[1].name).toBe('Back');
  });
});

// Payloads stored before E1247 left the text field off a card with none.
describe('a stored slim card with no text field', () => {
  const base: SlimCard = {
    oracleId: 'o',
    scryfallId: 's',
    name: 'Grizzly Bears',
    cmc: 2,
    typeLine: 'Creature — Bear',
    colors: ['G'],
    colorIdentity: ['G'],
    keywords: [],
    legalities: { commander: 'legal' },
    set: 'lea',
  };

  it('is a card with no rules text', () => {
    expect(slimToScryfall(base).oracle_text).toBe('');
  });

  it('reads each textless face the same way and leaves the card itself alone', () => {
    const card = slimToScryfall({
      ...base,
      faces: [
        { name: 'Front', typeLine: 'Creature' },
        { name: 'Back', typeLine: 'Creature', oracleText: 'Flying' },
      ],
    });
    expect(card.oracle_text).toBeUndefined();
    expect(card.card_faces?.map((f) => f.oracle_text)).toEqual(['', 'Flying']);
  });
});
