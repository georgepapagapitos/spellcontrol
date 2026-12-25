import { describe, it, expect } from 'vitest';
import {
  DECK_NAME_MAX,
  clampDeckName,
  findBinderById,
  findCubeById,
  findDeckById,
  findListById,
  projectBinder,
  projectCard,
  projectCollection,
  projectCube,
  projectDeck,
  projectGameResult,
  projectList,
  type ShareOwner,
} from './projections';

/** Owner with no display name set — every existing call site's baseline. */
const ALICE: ShareOwner = { username: 'alice', displayName: null };

function binderDef(overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    id: 'b-1',
    name: 'Artifacts',
    position: 0,
    filterGroups: [
      { filter: { typeChips: { chips: [{ value: 'artifact', negate: false }], joiners: [] } } },
    ],
    sorts: [{ field: 'color', dir: 'asc' }],
    pocketSize: 9,
    doubleSided: false,
    fixedCapacity: null,
    color: '#c2a14a',
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  };
}

function card(name: string, typeLine: string): Record<string, unknown> {
  return {
    copyId: `copy-${name}`,
    name,
    scryfallId: `sf-${name}`,
    setCode: 'cmr',
    setName: 'Commander Legends',
    collectorNumber: '1',
    rarity: 'uncommon',
    finish: 'nonfoil',
    foil: false,
    purchasePrice: 2,
    typeLine,
    sourceFormat: 'manabox',
    sourceCategory: 'Box',
  };
}

describe('projectCard', () => {
  it('returns null on non-objects', () => {
    expect(projectCard(null)).toBeNull();
    expect(projectCard('Sol Ring')).toBeNull();
    expect(projectCard(42)).toBeNull();
  });

  it('returns null when required identity fields are missing', () => {
    expect(projectCard({ name: 'Sol Ring' })).toBeNull();
    expect(projectCard({ scryfallId: 'id' })).toBeNull();
  });

  it('strips internal/owner-only fields', () => {
    const out = projectCard({
      name: 'Sol Ring',
      scryfallId: 'sol-ring-id',
      copyId: 'copy-1',
      importId: 'imp-1',
      sourceFormat: 'manabox',
      sourceCategory: 'My Box',
      pricedAt: 1700000000000,
      finish: 'foil',
      foil: true,
      purchasePrice: 4.2,
    });
    expect(out).not.toBeNull();
    const o = out!;
    expect(o.name).toBe('Sol Ring');
    expect(o.finish).toBe('foil');
    expect(o.foil).toBe(true);
    expect(o.purchasePrice).toBe(4.2);
    // Keys that should not exist:
    expect('copyId' in o).toBe(false);
    expect('importId' in o).toBe(false);
    expect('sourceFormat' in o).toBe(false);
    expect('sourceCategory' in o).toBe(false);
    expect('pricedAt' in o).toBe(false);
  });

  it('coerces unknown finishes to nonfoil', () => {
    const out = projectCard({ name: 'X', scryfallId: 'x', finish: 'gilded' });
    expect(out?.finish).toBe('nonfoil');
  });

  it('carries the filter facet fields and trims legalities to filterable formats', () => {
    const out = projectCard({
      name: 'Sol Ring',
      scryfallId: 'sol-ring-id',
      oracleText: '{T}: Add {C}{C}.',
      frameEffects: ['showcase'],
      fullArt: true,
      borderColor: 'borderless',
      legalities: {
        commander: 'legal',
        vintage: 'legal',
        modern: 'not_legal',
        // Non-filterable formats must be dropped from the public payload:
        alchemy: 'legal',
        historic: 'legal',
        oldschool: 'legal',
      },
    });
    expect(out).not.toBeNull();
    const o = out!;
    expect(o.oracleText).toBe('{T}: Add {C}{C}.');
    expect(o.frameEffects).toEqual(['showcase']);
    expect(o.fullArt).toBe(true);
    expect(o.borderColor).toBe('borderless');
    expect(o.legalities).toEqual({ commander: 'legal', vintage: 'legal', modern: 'not_legal' });
    expect(o.legalities && 'alchemy' in o.legalities).toBe(false);
    expect(o.legalities && 'historic' in o.legalities).toBe(false);
  });

  it('omits legalities entirely when no filterable format is present', () => {
    const out = projectCard({
      name: 'X',
      scryfallId: 'x',
      legalities: { alchemy: 'legal', historic: 'legal' },
    });
    expect(out?.legalities).toBeUndefined();
  });
});

describe('projectCollection', () => {
  it('returns empty cards for null input', () => {
    const out = projectCollection(ALICE, null);
    expect(out.cards).toEqual([]);
    expect(out.ownerUsername).toBe('alice');
    expect(out.ownerDisplayName).toBeNull();
  });

  it('carries a display name when the owner has one set', () => {
    const out = projectCollection({ username: 'alice', displayName: 'Alice A.' }, null);
    expect(out.ownerUsername).toBe('alice');
    expect(out.ownerDisplayName).toBe('Alice A.');
  });

  it('skips invalid card entries instead of throwing', () => {
    const out = projectCollection(ALICE, {
      cards: [{ name: 'Sol Ring', scryfallId: 'sr' }, 'not a card', null, { name: 'No Id' }],
    });
    expect(out.cards).toHaveLength(1);
    expect(out.cards[0].name).toBe('Sol Ring');
  });
});

describe('projectList', () => {
  it('returns null for malformed input', () => {
    expect(projectList(ALICE, null)).toBeNull();
    expect(projectList(ALICE, { name: 'no id' })).toBeNull();
  });

  it('keeps note and targetPrice (v1 share scope)', () => {
    const out = projectList(ALICE, {
      id: 'l1',
      name: 'Wants',
      entries: [
        {
          name: 'Mana Crypt',
          scryfallId: 'mc',
          note: 'at LGS',
          targetPrice: 100,
          finish: 'foil',
          quantity: 1,
        },
      ],
    });
    expect(out?.entries[0].note).toBe('at LGS');
    expect(out?.entries[0].targetPrice).toBe(100);
    expect(out?.entries[0].finish).toBe('foil');
  });

  it('keeps a valid target-price currency and drops garbage values', () => {
    const out = projectList(ALICE, {
      id: 'l1',
      name: 'Wants',
      entries: [
        { name: 'A', scryfallId: 'a', quantity: 1, targetPrice: 5, currency: 'EUR' },
        { name: 'B', scryfallId: 'b', quantity: 1, targetPrice: 5, currency: 'GBP' },
      ],
    });
    expect(out?.entries[0].currency).toBe('EUR');
    expect(out?.entries[1].currency).toBeUndefined();
  });

  it('carries a display name when the owner has one set', () => {
    const owner = { username: 'alice', displayName: 'Alice A.' };
    const out = projectList(owner, { id: 'l1', name: 'Wants' });
    expect(out?.ownerUsername).toBe('alice');
    expect(out?.ownerDisplayName).toBe('Alice A.');
  });
});

describe('projectDeck', () => {
  it('returns null for malformed input', () => {
    expect(projectDeck(ALICE, null)).toBeNull();
    expect(projectDeck(ALICE, { id: 'd1' })).toBeNull();
  });

  it('drops slotId / allocatedCopyId / tags from slots', () => {
    const out = projectDeck(ALICE, {
      id: 'd1',
      name: 'X',
      format: 'commander',
      commander: { name: 'Edric' },
      cards: [{ slotId: 's1', card: { name: 'Sol Ring' }, allocatedCopyId: 'c1', tags: ['ramp'] }],
      sideboard: [],
      color: '#888',
    });
    expect(out?.cards).toHaveLength(1);
    const slot = out!.cards[0];
    expect((slot as { card: { name: string } }).card.name).toBe('Sol Ring');
    expect('slotId' in slot).toBe(false);
    expect('allocatedCopyId' in slot).toBe(false);
    // Owner-private functional tags must never reach a public share/feedback
    // projection — the allowlist ({ card }) excludes them by construction;
    // this pins it against a future `...slot` spread refactor.
    expect('tags' in slot).toBe(false);
  });

  it('keeps the win path and Game Changer count the pregame card times on the public page', () => {
    // The public page runs the owner's seeded assembly clock itself, so the
    // payload must carry exactly what speedPathOf and the card read: the
    // primary path's assembly options, its tutors, and the estimate's counts.
    const winConditions = {
      primary: {
        category: 'infinite-combo',
        assembly: [{ names: ['Thassa’s Oracle', 'Demonic Consultation'], need: 2 }],
      },
      tutors: ['Demonic Tutor'],
    };
    const bracketEstimation = { bracket: 3, breakdown: { gameChangerCount: 2 } };
    const out = projectDeck(ALICE, {
      id: 'd1',
      name: 'X',
      format: 'commander',
      commander: { name: 'Edric' },
      cards: [],
      sideboard: [],
      color: '#888',
      winConditions,
      bracketEstimation,
    });
    expect(out?.winConditions).toEqual(winConditions);
    expect(out?.bracketEstimation).toEqual(bracketEstimation);
  });

  it('carries a display name when the owner has one set', () => {
    const owner = { username: 'alice', displayName: 'Alice A.' };
    const out = projectDeck(owner, { id: 'd1', name: 'X' });
    expect(out?.ownerUsername).toBe('alice');
    expect(out?.ownerDisplayName).toBe('Alice A.');
  });

  it('includes primer when present, untruncated', () => {
    const out = projectDeck(ALICE, { id: 'd1', name: 'X', primer: 'Ramp into big threats.' });
    expect(out?.primer).toBe('Ramp into big threats.');
    expect(out?.primerTruncated).toBeUndefined();
  });

  it('omits primer for absent, empty, or non-string values', () => {
    expect(projectDeck(ALICE, { id: 'd1', name: 'X' })?.primer).toBeUndefined();
    expect(projectDeck(ALICE, { id: 'd1', name: 'X', primer: '' })?.primer).toBeUndefined();
    expect(projectDeck(ALICE, { id: 'd1', name: 'X', primer: 42 })?.primer).toBeUndefined();
  });

  it('truncates primer to exactly 5000 chars and flags primerTruncated', () => {
    const long = 'x'.repeat(5010);
    const out = projectDeck(ALICE, { id: 'd1', name: 'X', primer: long });
    expect(out?.primer).toHaveLength(5000);
    expect(out?.primer).toBe('x'.repeat(5000));
    expect(out?.primerTruncated).toBe(true);
  });

  it('does not flag primerTruncated when primer is exactly at (or under) the cap', () => {
    const exact = 'x'.repeat(5000);
    const out = projectDeck(ALICE, { id: 'd1', name: 'X', primer: exact });
    expect(out?.primer).toHaveLength(5000);
    expect(out?.primerTruncated).toBeUndefined();
  });

  it('includes forkedFrom when well-formed', () => {
    const out = projectDeck(ALICE, {
      id: 'd1',
      name: 'X',
      forkedFrom: { slug: 'korvold-combo', ownerUsername: 'bob', deckName: 'Korvold Combo' },
    });
    expect(out?.forkedFrom).toEqual({
      slug: 'korvold-combo',
      ownerUsername: 'bob',
      deckName: 'Korvold Combo',
    });
  });

  it('coerces forkedFrom to undefined for a malformed object', () => {
    expect(
      projectDeck(ALICE, { id: 'd1', name: 'X', forkedFrom: { slug: 'only-slug' } })?.forkedFrom
    ).toBeUndefined();
    expect(
      projectDeck(ALICE, { id: 'd1', name: 'X', forkedFrom: 'not-an-object' })?.forkedFrom
    ).toBeUndefined();
    expect(projectDeck(ALICE, { id: 'd1', name: 'X' })?.forkedFrom).toBeUndefined();
  });

  // ── Unified deck view: what the analysis split does and does not ship ────
  //
  // A visitor gets the same Deck / Stats / Power tabs the owner does, so the
  // deck-describing half of the analysis is projected. The owner's coaching
  // half is not: those fields rank cards the OWNER should buy or cut against
  // the OWNER's collection, and leaking them would publish a shopping list
  // nobody agreed to share. The two tests below are the contract.

  /** Every deck-describing field the Stats/Power tabs read. */
  const ANALYSIS_DECK = {
    id: 'd1',
    name: 'Korvold',
    format: 'commander',
    planScore: { total: 72, strategy: 80, roles: 70, curve: 65, cardFit: 73 },
    synergyAnalysis: { axes: [{ label: 'Sacrifice', producers: 12, payoffs: 9 }], warnings: [] },
    winConditions: { primary: [{ name: 'Korvold' }], noClearWinCondition: false },
    winConTags: ['Korvold, Fae-Cursed King'],
    roleCounts: { ramp: 12, removal: 9 },
    roleTargets: { ramp: 10, removal: 8 },
    rampSubtypeCounts: { rock: 5, dork: 4 },
    removalSubtypeCounts: { spot: 6 },
    boardwipeSubtypeCounts: { symmetric: 3 },
    cardDrawSubtypeCounts: { engine: 4 },
    cardInclusionMap: { 'Sol Ring': 92.4 },
    edhrecNumDecks: 18432,
    archetypeOverride: 'aristocrats',
    buildReport: { archetype: 'aristocrats', filled: 99 },
    categoryTargets: { ramp: 10 },
    saltiestCards: [{ name: 'Cyclonic Rift', salt: 3.2 }],
    sourceProduct: { code: 'ELD', fileName: 'eld.json', name: 'Throne of Eldraine' },
    bracketOverride: 4,
    coverCardName: 'Blood Artist',
    averageSalt: 1.1,
  };

  it('projects the deck-describing analysis the Stats and Power tabs render', () => {
    const out = projectDeck(ALICE, ANALYSIS_DECK);
    expect(out?.planScore).toEqual(ANALYSIS_DECK.planScore);
    expect(out?.synergyAnalysis).toEqual(ANALYSIS_DECK.synergyAnalysis);
    expect(out?.winConditions).toEqual(ANALYSIS_DECK.winConditions);
    expect(out?.winConTags).toEqual(['Korvold, Fae-Cursed King']);
    expect(out?.roleCounts).toEqual({ ramp: 12, removal: 9 });
    expect(out?.roleTargets).toEqual({ ramp: 10, removal: 8 });
    expect(out?.rampSubtypeCounts).toEqual({ rock: 5, dork: 4 });
    expect(out?.removalSubtypeCounts).toEqual({ spot: 6 });
    expect(out?.boardwipeSubtypeCounts).toEqual({ symmetric: 3 });
    expect(out?.cardDrawSubtypeCounts).toEqual({ engine: 4 });
    expect(out?.cardInclusionMap).toEqual({ 'Sol Ring': 92.4 });
    expect(out?.edhrecNumDecks).toBe(18432);
    expect(out?.archetypeOverride).toBe('aristocrats');
    expect(out?.buildReport).toEqual(ANALYSIS_DECK.buildReport);
    expect(out?.categoryTargets).toEqual({ ramp: 10 });
    expect(out?.saltiestCards).toEqual([{ name: 'Cyclonic Rift', salt: 3.2 }]);
    expect(out?.sourceProduct).toEqual({
      code: 'ELD',
      fileName: 'eld.json',
      name: 'Throne of Eldraine',
    });
    expect(out?.bracketOverride).toBe(4);
    // The visitor's hero wears the owner's chosen cover (pickDeckCover).
    expect(out?.coverCardName).toBe('Blood Artist');
  });

  it('never projects the owner-private coaching fields', () => {
    // The projection is an allowlist, so these are absent by construction.
    // This pins that: a future `...deck` spread, or someone adding a coaching
    // field to the list above by reflex, fails here instead of in production.
    const out = projectDeck(ALICE, {
      ...ANALYSIS_DECK,
      gapAnalysis: [{ name: 'Dockside Extortionist', owned: false }],
      hiddenGems: [{ name: 'Blood Artist' }],
      optimizeSwaps: { removals: [{ name: 'Lightning Bolt' }], additions: [] },
      costPlan: { swaps: [{ from: 'Mana Crypt', to: 'Arcane Signet', saves: 180 }] },
      bracketFit: { direction: 'down', moves: [{ cut: "Thassa's Oracle" }] },
      misfits: [{ name: 'Llanowar Elves', reasons: ['off-curve'] }],
      aiScope: 'owned',
      gradeBracketSignature: 'abc123',
      lastArrivalReviewAt: 1700000000000,
      generationContext: { collectionMode: true, selectedThemes: [], targetBracket: 4 },
    });
    for (const field of [
      'gapAnalysis',
      'hiddenGems',
      'optimizeSwaps',
      'costPlan',
      'bracketFit',
      'misfits',
      'aiScope',
      'gradeBracketSignature',
      'lastArrivalReviewAt',
      'generationContext',
    ]) {
      expect(out).not.toHaveProperty(field);
    }
  });

  it('projects no plan score from an analysis whose lookups did not finish', () => {
    const project = (gradeBracketSignature: string) =>
      projectDeck(ALICE, { ...ANALYSIS_DECK, gradeBracketSignature })?.planScore;
    expect(project('v30|x')).toEqual(ANALYSIS_DECK.planScore);
    expect(project('v30|x#partial')).toBeUndefined();
  });

  it('projects only a floor flag from the private gradeBracketSignature', () => {
    const project = (gradeBracketSignature: string) =>
      projectDeck(ALICE, { ...ANALYSIS_DECK, gradeBracketSignature })?.bracketEstimateIsFloor;
    expect(project('v1|abc|?|3')).toBe(true);
    expect(project('v1|abc|12,40|3')).toBeUndefined();
  });

  it('drops malformed analysis rather than passing a broken shape through', () => {
    const out = projectDeck(ALICE, {
      id: 'd1',
      name: 'X',
      roleCounts: { ramp: 'twelve', removal: 9 },
      saltiestCards: [{ name: 'Rhystic Study' }, { salt: 2 }, { name: 'Ad Nauseam', salt: 2.8 }],
      bracketOverride: 9,
      coverCardName: 42,
      sourceProduct: { code: 'ELD' },
      winConTags: [],
    });
    expect(out?.roleCounts).toEqual({ removal: 9 });
    expect(out?.saltiestCards).toEqual([{ name: 'Ad Nauseam', salt: 2.8 }]);
    expect(out?.bracketOverride).toBeUndefined();
    expect(out?.coverCardName).toBeUndefined();
    expect(out?.sourceProduct).toBeUndefined();
    expect(out?.winConTags).toBeUndefined();
  });

  it('omits every analysis field on a deck that has never been analyzed', () => {
    const out = projectDeck(ALICE, { id: 'd1', name: 'X', cards: [], sideboard: [] });
    for (const field of [
      'planScore',
      'synergyAnalysis',
      'winConditions',
      'roleCounts',
      'cardInclusionMap',
      'buildReport',
      'saltiestCards',
    ]) {
      expect(out?.[field as keyof typeof out]).toBeUndefined();
    }
  });
});

describe('clampDeckName (board E342)', () => {
  it('leaves a name a person would actually type alone', () => {
    expect(clampDeckName('Atraxa Superfriends')).toBe('Atraxa Superfriends');
    const exact = 'x'.repeat(DECK_NAME_MAX);
    expect(clampDeckName(exact)).toBe(exact);
  });

  it('trims a name too long for a title, without a dangling space', () => {
    // The reported case: a 400-character name titled the tab, filled the
    // og:title, set the hero h1 and stretched the /u/ tile.
    const long = `${'a'.repeat(DECK_NAME_MAX - 1)} trailing words`;
    const out = clampDeckName(long);
    expect(out.length).toBeLessThanOrEqual(DECK_NAME_MAX);
    expect(out).toBe('a'.repeat(DECK_NAME_MAX - 1));
    expect(clampDeckName('b'.repeat(400)).length).toBe(DECK_NAME_MAX);
  });
});

describe('projectDeck clamps the name it publishes (board E342)', () => {
  it('a 400-character name reaches the public page at the cap', () => {
    const out = projectDeck(ALICE, {
      id: 'd1',
      name: 'z'.repeat(400),
      format: 'commander',
      cards: [],
      sideboard: [],
      color: '#888',
    });
    expect(out!.name.length).toBe(DECK_NAME_MAX);
  });
});

describe('findListById / findDeckById / findBinderById', () => {
  it('finds nested resources by id', () => {
    const col = { lists: [{ id: 'a' }, { id: 'b', name: 'b' }] };
    expect(findListById(col, 'b')).toMatchObject({ id: 'b' });
    expect(findListById(col, 'missing')).toBeUndefined();
    expect(findBinderById([{ id: 'b-1' }, { id: 'b-2' }], 'b-2')).toMatchObject({ id: 'b-2' });
    expect(findBinderById([{ id: 'b-1' }], 'nope')).toBeUndefined();
  });

  it('returns null for malformed inputs', () => {
    expect(findListById(null, 'x')).toBeNull();
    expect(findDeckById(null, 'x')).toBeNull();
    expect(findDeckById('not-an-array', 'x')).toBeNull();
    expect(findBinderById(null, 'x')).toBeNull();
    expect(findBinderById('not-an-array', 'x')).toBeNull();
  });
});

function savedCube(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'cube-1',
    name: 'My Pauper Cube',
    size: 360,
    savedAt: 1700000000000,
    cube: {
      size: 360,
      picks: [
        {
          card: {
            name: 'Lightning Bolt',
            oracleId: 'o-bolt',
            colors: ['R'],
            cmc: 1,
            typeLine: 'Instant',
          },
          bucket: 'R',
          reason: 'premium removal',
        },
        {
          card: {
            name: 'Counterspell',
            oracleId: 'o-cs',
            colors: ['U'],
            cmc: 2,
            typeLine: 'Instant',
          },
          bucket: 'U',
          reason: 'interaction',
        },
      ],
      byBucket: { R: 1, U: 1 },
      targetByBucket: { R: 60, U: 60 },
      gaps: [{ severity: 'short', text: '58 short on red' }],
      shortfall: 358,
      poolSize: 2,
    },
    ...overrides,
  };
}

describe('findCubeById', () => {
  it('finds a saved cube by id; null for non-array / missing', () => {
    const cubes = [{ id: 'a' }, savedCube({ id: 'cube-1' })];
    expect(findCubeById(cubes, 'cube-1')).toMatchObject({ id: 'cube-1' });
    expect(findCubeById(cubes, 'missing')).toBeUndefined();
    expect(findCubeById(null, 'x')).toBeNull();
    expect(findCubeById('nope', 'x')).toBeNull();
  });
});

describe('projectCube', () => {
  it('returns null for malformed input / missing id or name', () => {
    expect(projectCube(ALICE, null)).toBeNull();
    expect(projectCube(ALICE, 42)).toBeNull();
    expect(projectCube(ALICE, { id: 'c1' })).toBeNull();
    expect(projectCube(ALICE, { name: 'no id' })).toBeNull();
  });

  it('projects a valid saved cube faithfully', () => {
    const out = projectCube(ALICE, savedCube());
    expect(out).not.toBeNull();
    const o = out!;
    expect(o.ownerUsername).toBe('alice');
    expect(o.ownerDisplayName).toBeNull();
    expect(o.id).toBe('cube-1');
    expect(o.name).toBe('My Pauper Cube');
    expect(o.size).toBe(360);
    expect(o.cards).toHaveLength(2);
    expect(o.cards[0]).toMatchObject({
      name: 'Lightning Bolt',
      bucket: 'R',
      reason: 'premium removal',
    });
    expect(o.byBucket).toEqual({ R: 1, U: 1 });
    expect(o.targetByBucket).toEqual({ R: 60, U: 60 });
    expect(o.gaps).toEqual([{ severity: 'short', text: '58 short on red' }]);
    expect(o.shortfall).toBe(358);
    expect(o.poolSize).toBe(2);
  });

  it('drops picks whose nested card lacks name/oracleId', () => {
    const cube = savedCube();
    (cube.cube as { picks: unknown[] }).picks.push(
      { card: { name: 'No Oracle' }, bucket: 'G', reason: 'x' },
      { card: null, bucket: 'G', reason: 'x' },
      'not a pick'
    );
    const out = projectCube(ALICE, cube);
    expect(out?.cards).toHaveLength(2);
  });

  it('carries a display name when the owner has one set', () => {
    const owner = { username: 'alice', displayName: 'Alice A.' };
    const out = projectCube(owner, savedCube());
    expect(out?.ownerUsername).toBe('alice');
    expect(out?.ownerDisplayName).toBe('Alice A.');
  });

  it('drops malformed gaps and tolerates a missing inner cube', () => {
    const out = projectCube(ALICE, { id: 'c', name: 'Empty' });
    expect(out).not.toBeNull();
    expect(out?.cards).toEqual([]);
    expect(out?.byBucket).toEqual({});
    expect(out?.gaps).toEqual([]);
    expect(out?.shortfall).toBe(0);
  });
});

describe('projectBinder', () => {
  const collection = {
    cards: [
      card('Sol Ring', 'Artifact'),
      card('Arcane Signet', 'Artifact'),
      card('Llanowar Elves', 'Creature — Elf Druid'),
    ],
  };

  it('returns null for a malformed or missing binders array', () => {
    expect(projectBinder(ALICE, 'b-1', collection, null)).toBeNull();
    expect(projectBinder(ALICE, 'b-1', collection, 'nope')).toBeNull();
    expect(projectBinder(ALICE, 'missing', collection, [binderDef()])).toBeNull();
  });

  it('materializes the binder and projects only its matched cards', () => {
    const out = projectBinder(ALICE, 'b-1', collection, [binderDef()]);
    expect(out).not.toBeNull();
    const o = out!;
    expect(o.ownerUsername).toBe('alice');
    expect(o.ownerDisplayName).toBeNull();
    expect(o.name).toBe('Artifacts');
    expect(o.color).toBe('#c2a14a');
    expect(o.updatedAt).toBe(2);
    // The artifact filter routes the two artifacts in, not the creature.
    expect(o.totalCards).toBe(2);
    const names = o.sections.flatMap((s) => s.cards.map((c) => c.name)).sort();
    expect(names).toEqual(['Arcane Signet', 'Sol Ring']);
    expect(o.totalValue).toBe(4);
    // Internal per-copy fields are stripped by projectCard.
    const first = o.sections[0].cards[0];
    expect('copyId' in first).toBe(false);
    expect('sourceFormat' in first).toBe(false);
  });

  it('honors first-match-wins routing across multiple binders', () => {
    // An earlier (lower position) catch-all binder claims the artifacts, so
    // the shared b-1 binder ends up empty.
    const catchAll = binderDef({
      id: 'b-0',
      name: 'Everything',
      position: -1,
      filterGroups: [{ filter: {} }],
    });
    const out = projectBinder(ALICE, 'b-1', collection, [catchAll, binderDef()]);
    expect(out?.totalCards).toBe(0);
  });

  it('returns an empty binder when the owner has no collection', () => {
    const out = projectBinder(ALICE, 'b-1', null, [binderDef()]);
    expect(out?.totalCards).toBe(0);
    expect(out?.sections).toEqual([]);
  });

  it('carries a display name when the owner has one set', () => {
    const owner = { username: 'alice', displayName: 'Alice A.' };
    const out = projectBinder(owner, 'b-1', collection, [binderDef()]);
    expect(out?.ownerUsername).toBe('alice');
    expect(out?.ownerDisplayName).toBe('Alice A.');
  });

  it('a Spare copies binder holds the spare copies, leaving out what decks claim', () => {
    const copy = (name: string, copyId: string) => ({ ...card(name, 'Artifact'), copyId });
    const cards = {
      cards: [
        copy('Sol Ring', 'ring-1'),
        copy('Sol Ring', 'ring-2'),
        copy('Sol Ring', 'ring-3'),
        copy('Arcane Signet', 'signet-1'),
        copy('Arcane Signet', 'signet-2'),
      ],
    };
    const trade = binderDef({ filterGroups: [{ filter: { spareCopies: true } }] });
    // No claims: one Sol Ring kept, two spare; one Signet kept, one spare.
    expect(projectBinder(ALICE, 'b-1', cards, [trade])?.totalCards).toBe(3);
    // A deck holds a Signet: the other is now the kept copy, not spare.
    const claimed = new Set(['signet-1']);
    const out = projectBinder(ALICE, 'b-1', cards, [trade], undefined, claimed);
    expect(out?.totalCards).toBe(2);
    expect(out?.sections.flatMap((s) => s.cards.map((c) => c.name))).toEqual([
      'Sol Ring',
      'Sol Ring',
    ]);
  });
});

function gameResultRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    sessionId: 'sess-1',
    code: 'ABCD',
    format: 'commander',
    startingLife: 40,
    winnerSeat: 0,
    winnerUserId: 'user-a',
    startedAt: 1000,
    endedAt: 2000,
    durationMs: 1000,
    participants: [
      {
        seat: 0,
        userId: 'user-a',
        username: 'alice',
        name: 'Alice',
        deckId: 'd1',
        deckName: 'Atraxa',
        commander: 'Atraxa',
        colorIdentity: ['W', 'U', 'B', 'G'],
        finalLife: 40,
        eliminated: false,
      },
      {
        seat: 1,
        userId: 'user-b',
        username: 'bob',
        name: 'Bob',
        deckId: null,
        deckName: null,
        commander: null,
        colorIdentity: [],
        finalLife: 0,
        eliminated: true,
      },
    ],
    notableEvents: [{ id: 'e1', ts: 1, kind: 'eliminate', actorSeat: null, targetSeat: 1 }],
    createdAt: 2000,
    ...overrides,
  };
}

describe('projectGameResult', () => {
  it('returns null for malformed/missing data rather than throwing', () => {
    expect(projectGameResult(null)).toBeNull();
    expect(projectGameResult('not an object')).toBeNull();
    expect(projectGameResult(42)).toBeNull();
    expect(projectGameResult({})).toBeNull();
    expect(projectGameResult({ sessionId: 's1', format: 'commander' })).toBeNull();
    expect(projectGameResult({ ...gameResultRow(), participants: 'not-an-array' })).toBeNull();
  });

  it('projects a well-formed row, stripping userId/username (and the raw code) from the public shape', () => {
    const out = projectGameResult(gameResultRow());
    expect(out).not.toBeNull();
    const o = out!;
    expect(o.sessionId).toBe('sess-1');
    expect(o.format).toBe('commander');
    expect(o.startingLife).toBe(40);
    expect(o.winnerSeat).toBe(0);
    expect(o.endedAt).toBe(2000);
    expect(o.durationMs).toBe(1000);
    expect(o.participants).toHaveLength(2);
    for (const p of o.participants) {
      expect('userId' in p).toBe(false);
      expect('username' in p).toBe(false);
    }
    expect(o.participants[0].name).toBe('Alice');
    expect(o.participants[0].commander).toBe('Atraxa');
    expect(o.participants[1].eliminated).toBe(true);
    // The raw `code` is meaningless post-game and never appears either.
    expect('code' in o).toBe(false);
  });

  it('passes through notableEvents, including the null case', () => {
    const populated = projectGameResult(gameResultRow());
    expect(populated?.notableEvents).toEqual([
      { id: 'e1', ts: 1, kind: 'eliminate', actorSeat: null, targetSeat: 1 },
    ]);

    const nullCase = projectGameResult(gameResultRow({ notableEvents: null }));
    expect(nullCase?.notableEvents).toBeNull();
  });

  it('drops participant entries missing seat or name instead of failing the whole projection', () => {
    const out = projectGameResult(
      gameResultRow({
        participants: [
          { seat: 0, name: 'Alice', colorIdentity: [] },
          { name: 'No Seat' },
          { seat: 2 },
          'not a participant',
        ],
      })
    );
    expect(out?.participants).toHaveLength(1);
    expect(out?.participants[0].name).toBe('Alice');
  });

  it('coerces a non-number winnerSeat to null', () => {
    const out = projectGameResult(gameResultRow({ winnerSeat: null }));
    expect(out?.winnerSeat).toBeNull();
  });
});

describe('projectGameResult on a co-op horde game (E1204)', () => {
  it('carries the winning side and drops a seat an older row named', () => {
    const out = projectGameResult({
      sessionId: 's1',
      format: 'horde',
      startingLife: 40,
      endedAt: 1,
      durationMs: 1,
      winnerSeat: 1,
      coopOutcome: 'lost',
      hordeId: 'zombies',
      participants: [],
    });
    expect(out).toMatchObject({ winnerSeat: null, coopOutcome: 'lost', hordeId: 'zombies' });
  });
});
