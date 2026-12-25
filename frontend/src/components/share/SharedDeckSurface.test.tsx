// @vitest-environment happy-dom
/**
 * SharedDeckSurface — the read-only contract.
 *
 * This surface renders the OWNER's `DeckDisplay`, so the thing worth pinning
 * is not that the cards show up (they do, it's the same component the deck
 * editor ships) but that NONE of the editing affordances come along with it.
 * Every one of them is gated on a handler prop being absent, which is exactly
 * the kind of thing a later refactor breaks silently: pass one handler through
 * by reflex and a stranger gets a Remove button on someone else's deck.
 */
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useAuth } from '../../store/auth';
import type { PublicDeck, PublicDeckCard } from '@/lib/social/shared-types';
import type { BracketEstimation } from '@/deck-builder/services/deckBuilder/bracketEstimator';
import { SharedDeckSurface } from './SharedDeckSurface';

/** A full BracketEstimation fixture — the Bracket panel's BracketBreakdown
 *  reads `breakdown` directly (no fallback for an absent object), so a test
 *  that opens the Power tab needs the whole shape, not just `bracket`. */
function estimation(bracket: number): BracketEstimation {
  return {
    bracket: bracket as 1 | 2 | 3 | 4 | 5,
    label: 'Core',
    hardFloors: [],
    softScore: 20,
    breakdown: {
      gameChangerCount: 0,
      gameChangerNames: [],
      massLandDenialCount: 0,
      massLandDenialNames: [],
      extraTurnCount: 0,
      extraTurnNames: [],
      twoCardComboCount: 0,
      multiCardComboCount: 0,
      fastManaCount: 0,
      fastManaNames: [],
      tutorCount: 0,
      tutorNames: [],
      staxPieceCount: 0,
      staxPieceNames: [],
      averageCmc: 3,
      interactionCount: 5,
    },
  } as BracketEstimation;
}

function card(name: string, typeLine = 'Creature — Human'): PublicDeckCard {
  return { card: { name, type_line: typeLine, cmc: 2 } };
}

function makeDeck(overrides: Partial<PublicDeck> = {}): PublicDeck {
  return {
    ownerUsername: 'alice',
    ownerDisplayName: null,
    id: 'deck-1',
    name: 'Atraxa Superfriends',
    format: 'commander',
    commander: null,
    partnerCommander: null,
    cards: [card('Sol Ring', 'Artifact'), card('Llanowar Elves')],
    sideboard: [],
    color: '#4477aa',
    ...overrides,
  };
}

function renderSurface(deck: PublicDeck = makeDeck()) {
  return render(
    <MemoryRouter>
      <SharedDeckSurface data={deck} sourceKey="atraxa-superfriends" />
    </MemoryRouter>
  );
}

function signInAs(username: string | null) {
  useAuth.setState({
    user: username ? { id: 'u1', username, role: 'user' } : null,
    status: username ? 'authed' : 'guest',
    error: null,
    autoLinkedAt: null,
    profile: null,
  });
}

describe('SharedDeckSurface', () => {
  afterEach(() => signInAs(null));

  it('renders the deck through the real deck display', () => {
    renderSurface();
    // The name is the page heading. DeckDisplay's toolbar also carries it in
    // the DOM, but `.deck-toolbar-title` is display:none there for exactly
    // this reason (the page header already says it) — so scope to the heading
    // rather than loosening the assertion.
    expect(screen.getByRole('heading', { name: 'Atraxa Superfriends' })).toBeTruthy();
    // Card names appear in the list AND in DeckDisplay's print-only checklist
    // (`.print-list`, hidden on screen), so assert presence, not uniqueness.
    expect(screen.getAllByText('Sol Ring').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Llanowar Elves').length).toBeGreaterThan(0);
    expect(screen.getByText(/Shared by/)).toBeTruthy();
  });

  it('shows the shareable pregame card on a commander deck that has a bracket', () => {
    renderSurface(
      makeDeck({
        commander: { name: 'Atraxa, Praetors’ Voice', type_line: 'Legendary Creature', cmc: 4 },
        bracketEstimation: estimation(3),
      })
    );
    expect(screen.getByRole('heading', { name: 'Before you sit down' })).toBeTruthy();
    // The header states the bracket; the card does not say it a second time.
    expect(document.querySelector('.pregame-card')!.textContent).not.toMatch(/Bracket\s*3/);
    expect(document.querySelector('.deck-hero-bracket')!.textContent).toBe('Bracket 3');
    // PS-05: Copy summary and Copy link live in the Share menu, not beside it.
    expect(screen.getByRole('button', { name: 'Share this deck' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Copy link' })).toBeNull();
    // No win path on this payload, so the speed row says it was not timed.
    expect(screen.getByText('No combo or alternate win path to time.')).toBeTruthy();
  });

  it('shows the commander art and name once while the pregame card is up (PS-05)', () => {
    renderSurface(
      makeDeck({
        commander: {
          name: 'Atraxa, Praetors\u2019 Voice',
          type_line: 'Legendary Creature',
          cmc: 4,
          image_uris: { art_crop: 'https://cards.scryfall.io/art_crop/atraxa.jpg' },
        } as PublicDeck['commander'],
        bracketEstimation: estimation(3),
      })
    );
    const hero = document.querySelector('.deck-editor-hero')!;
    expect(hero.querySelector('.deck-editor-hero-art')).toBeNull();
    expect(document.querySelectorAll('.pregame-card-art')).toHaveLength(1);
    const named = [hero, document.querySelector('.pregame-card')!].filter((el) =>
      (el.textContent ?? '').includes('Praetors\u2019 Voice')
    );
    expect(named).toHaveLength(1);
  });

  it('shows no pregame card when the deck has no bracket to read', () => {
    renderSurface(makeDeck({ commander: { name: 'Atraxa', type_line: 'Creature', cmc: 4 } }));
    expect(screen.queryByRole('heading', { name: 'Before you sit down' })).toBeNull();
  });

  it('exposes no editing affordance anywhere on the page', () => {
    renderSurface();
    // Each of these exists on the owner's deck page and is gated purely on a
    // handler prop this surface never passes.
    for (const name of [/^Remove/i, /^Add cards$/i, /^Delete/i, /Move to sideboard/i]) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    // The qty cell is a plain chip here, never the click-to-edit input.
    expect(document.querySelector('.deck-row-qty-edit')).toBeNull();
    expect(document.querySelector('.deck-row-qty-input')).toBeNull();
  });

  it('offers a playtest entry for a deck with cards', () => {
    renderSurface();
    const link = screen.getByRole('link', { name: /Playtest this deck/i });
    expect(link.getAttribute('href')).toBe('/s/atraxa-superfriends/playtest');
  });

  it('keeps Copy available — DeckDisplay does not bring it along', () => {
    // Copy is the conversion action on a shared deck, and the one thing the
    // owner's component has no equivalent of. The swap to DeckDisplay dropped
    // it once already, which is why this is pinned.
    renderSurface();
    expect(screen.getByText('Copy this deck')).toBeTruthy();
  });

  it('drops Copy for a cardless deck — nothing to take', () => {
    renderSurface(makeDeck({ cards: [], sideboard: [] }));
    expect(screen.queryByText('Copy this deck')).toBeNull();
  });

  it('never claims cards are missing from a collection it cannot see', () => {
    // Shipped broken in #1913: every slot on a public deck has a null
    // allocatedCopyId, so DeckDisplay's missing-count counted the WHOLE deck
    // and rendered "N missing ($X)" — nonsense to a guest with no collection,
    // and a second, contradictory number next to the ownership-lens strip for
    // a signed-in visitor. Guarded at the root in DeckDisplay: no collection
    // supplied, no missing claim.
    renderSurface();
    expect(document.querySelector('.deck-stat-missing')).toBeNull();
  });

  it('gives the owner a way back to editing their own published deck', () => {
    // The owner sees the VISITOR's view on purpose — it's the only way to see
    // what you actually published — so this link is the only route back to
    // editing. Without it the owner is stranded on a read-only page.
    signInAs('alice'); // makeDeck()'s ownerUsername
    renderSurface();
    const edit = screen.getByRole('link', { name: /Edit this deck/i });
    expect(edit.getAttribute('href')).toBe('/decks/deck-1');
  });

  it('offers no edit link to someone else looking at the deck', () => {
    signInAs('bob');
    renderSurface();
    expect(screen.queryByRole('link', { name: /Edit this deck/i })).toBeNull();
  });

  it('offers no edit link to a signed-out guest', () => {
    renderSurface();
    expect(screen.queryByRole('link', { name: /Edit this deck/i })).toBeNull();
  });

  it('offers no playtest entry for a deck with nothing to draw', () => {
    renderSurface(makeDeck({ cards: [], sideboard: [] }));
    expect(screen.queryByRole('link', { name: /Playtest this deck/i })).toBeNull();
  });

  it('puts the stats under the list, with no tab bar when there is no Power', () => {
    renderSurface();
    // Stats are a section of the Deck view, the way deck sites lay a deck out.
    expect(screen.getByRole('heading', { name: 'Deck stats' })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Stats' })).toBeNull();
    // An empty Power tab is worse than no Power tab, and a lone Deck tab is
    // not a choice, so there is no bar at all.
    expect(screen.queryByRole('tablist', { name: 'Deck views' })).toBeNull();
  });

  it('shows Power once the payload carries analysis to put in it', () => {
    renderSurface(
      makeDeck({
        commander: { name: 'Atraxa, Praetors’ Voice', type_line: 'Legendary Creature' },
        bracketEstimation: { bracket: 3, hardFloors: [] },
      })
    );
    expect(screen.getByRole('tab', { name: 'Deck' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Power' })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Stats' })).toBeNull();
  });

  it('links the owner to their profile only on the public page', () => {
    // /s/:token is a private link — it carries no profile affordance, matching
    // the pre-existing publicMeta gate.
    renderSurface();
    expect(screen.queryByRole('link', { name: /view profile/i })).toBeNull();

    render(
      <MemoryRouter>
        <SharedDeckSurface
          data={makeDeck()}
          sourceKey="atraxa-superfriends"
          publicMeta={{
            slug: 'atraxa-superfriends',
            deckId: 'deck-1',
            viewCount: 0,
            copyCount: 0,
          }}
        />
      </MemoryRouter>
    );
    expect(screen.getAllByRole('link', { name: /view profile/i }).length).toBeGreaterThan(0);
  });

  it('hides view and copy counts below the ghost-town floor', () => {
    render(
      <MemoryRouter>
        <SharedDeckSurface
          data={makeDeck()}
          sourceKey="s"
          publicMeta={{ slug: 's', deckId: 'deck-1', viewCount: 4, copyCount: 1 }}
        />
      </MemoryRouter>
    );
    expect(screen.queryByText(/views/)).toBeNull();
    expect(screen.queryByText(/copies/)).toBeNull();
    // Report stays reachable regardless of how quiet the deck is.
    expect(screen.getByRole('button', { name: 'Report this deck' })).toBeTruthy();
  });

  it("offers the generator on a precon's commander, and only on a precon", () => {
    const kaalia = makeDeck({
      ownerUsername: 'spellcontrol',
      commander: { name: 'Kaalia of the Vast', type_line: 'Legendary Creature' },
    });
    const meta = { slug: 's', deckId: 'deck-1', viewCount: 0, copyCount: 0 };
    const { unmount } = render(
      <MemoryRouter>
        <SharedDeckSurface data={kaalia} sourceKey="s" publicMeta={{ ...meta, official: true }} />
      </MemoryRouter>
    );
    expect(screen.getByRole('link', { name: 'Generate your own' }).getAttribute('href')).toBe(
      '/decks/new/generate?commander=Kaalia%20of%20the%20Vast'
    );
    unmount();

    // A player's deck is their build to copy, not a starting point we pitch.
    render(
      <MemoryRouter>
        <SharedDeckSurface data={kaalia} sourceKey="s" publicMeta={meta} />
      </MemoryRouter>
    );
    expect(screen.queryByRole('link', { name: 'Generate your own' })).toBeNull();
  });

  it('credits a precon to its product, linking to the precons shelf, not the house account', () => {
    render(
      <MemoryRouter>
        <SharedDeckSurface
          data={makeDeck({
            ownerUsername: 'spellcontrol',
            ownerDisplayName: 'SpellControl',
            sourceProduct: {
              code: 'C21',
              fileName: 'LoreholdLegacies_C21',
              name: 'Lorehold Legacies',
              setName: 'Commander 2021',
              releaseDate: '2021-04-23',
            },
          })}
          sourceKey="s"
          publicMeta={{ slug: 's', deckId: 'deck-1', viewCount: 0, copyCount: 0, official: true }}
        />
      </MemoryRouter>
    );
    const byline = screen.getByRole('link', { name: 'Official precon: view all precons' });
    expect(byline.textContent).toBe('Official precon');
    expect(byline.getAttribute('href')).toBe('/decks/discover?source=precons');
    // Each part of the credit is its own fact, so a wrap inside it never
    // opens a line with a dot (audit 2026-12-15).
    const facts = [...document.querySelectorAll('.shared-view-owner [role="listitem"]')].map((li) =>
      li.textContent?.replace(/^\u00a0·\u00a0/, '')
    );
    expect(facts.slice(0, 2)).toEqual(['Official precon', 'Commander 2021']);
    expect(document.querySelector('.shared-view-owner')?.textContent).not.toMatch(/ ·\u00a0\S/);
    expect(document.querySelector('a[href="/u/spellcontrol"]')).toBeNull();
    expect(screen.queryByText(/Shared by|Listed by/)).toBeNull();
  });

  // The lineage blob is the copier's own data. Only the server-verified flag
  // (backend shares/lineage.ts) makes a public page say "Copied from the X
  // precon"; a typed-in handle reads as a plain fork.
  it('names the precon only for a server-verified official lineage', () => {
    const forkedFrom = {
      slug: 'p-1',
      ownerUsername: 'spellcontrol',
      deckName: 'Lorehold Legacies',
    };
    const { unmount } = render(
      <MemoryRouter>
        <SharedDeckSurface data={makeDeck({ forkedFrom })} sourceKey="s" />
      </MemoryRouter>
    );
    expect(screen.getByText('Forked from Lorehold Legacies by @spellcontrol')).toBeTruthy();
    unmount();
    render(
      <MemoryRouter>
        <SharedDeckSurface
          data={makeDeck({ forkedFrom: { ...forkedFrom, official: true } })}
          sourceKey="s"
        />
      </MemoryRouter>
    );
    expect(screen.getByText('Copied from the Lorehold Legacies precon')).toBeTruthy();
  });

  it('credits an unstamped precon by its publication year', () => {
    render(
      <MemoryRouter>
        <SharedDeckSurface
          data={makeDeck({ ownerUsername: 'spellcontrol', ownerDisplayName: 'SpellControl' })}
          sourceKey="s"
          publicMeta={{
            slug: 's',
            deckId: 'deck-1',
            viewCount: 0,
            copyCount: 0,
            official: true,
            publishedAt: Date.UTC(2011, 5, 17),
          }}
        />
      </MemoryRouter>
    );
    expect(
      screen.getByRole('link', { name: 'Official precon: view all precons' }).textContent
    ).toBe('Official precon');
    const facts = [...document.querySelectorAll('.shared-view-owner [role="listitem"]')].map((li) =>
      li.textContent?.replace(/^\u00a0·\u00a0/, '')
    );
    expect(facts.slice(0, 2)).toEqual(['Official precon', '2011']);
  });

  it('wears the same hero the owner\u2019s deck page does', () => {
    // The visitor used to get a plain caption + title block while the owner got
    // the art-backed hero with the format/commander/count meta line \u2014 the same
    // deck dressed as two different products. Pinned by structure, not by CSS.
    renderSurface(
      makeDeck({
        commander: {
          name: 'Atraxa, Praetors\u2019 Voice',
          type_line: 'Legendary Creature',
          image_uris: { art_crop: 'https://cards.scryfall.io/art_crop/atraxa.jpg' },
        } as PublicDeck['commander'],
      })
    );
    const hero = document.querySelector('.deck-editor-hero');
    expect(hero).toBeTruthy();
    expect(hero!.querySelector('.deck-editor-hero-art')).toBeTruthy();
    const meta = hero!.querySelector('.binder-hero-meta')!.textContent ?? '';
    expect(meta).toContain('Commander');
    // The commander is the art and the command zone's first row, so the meta
    // line doesn't say it a third time (§ Layout system: one fact, one place).
    expect(meta).not.toContain('Atraxa');
    // 2 cards + the commander.
    expect(meta).toContain('3');
    // The byline stays, inside the hero rather than shouted above the title.
    expect(hero!.querySelector('.shared-view-owner')).toBeTruthy();
  });

  it('puts taking the deck next to playing it', () => {
    // "You can't edit my deck, but you can duplicate it" \u2014 so the copy sits in
    // the hero actions beside Playtest, not only as a footnote under the list.
    signInAs('bob');
    renderSurface();
    expect(screen.getByRole('button', { name: /Copy to my decks/i })).toBeTruthy();
  });

  it('gives the owner Edit in that slot instead of a copy of their own deck', () => {
    signInAs('alice');
    renderSurface();
    expect(screen.queryByRole('button', { name: /Copy to my decks/i })).toBeNull();
    expect(screen.getByRole('link', { name: /Edit this deck/i })).toBeTruthy();
  });

  it('carries the estimate alongside a stated bracket that differs, in the hero and on the Power tab (2026-09-24 ruling)', () => {
    renderSurface(
      makeDeck({
        commander: { name: 'Atraxa, Praetors’ Voice', type_line: 'Legendary Creature' },
        bracketOverride: 2,
        // E1153: stamped in today's scheme. An unstamped estimate is legacy,
        // and a legacy 4 now reads 5 (PR 4's read-time map, live since the flip).
        bracketScheme: '2026-12',
        bracketEstimation: { ...estimation(4), scheme: '2026-12' },
      })
    );
    const hero = document.querySelector('.deck-editor-hero')!;
    expect(hero.querySelector('.deck-hero-bracket')?.textContent).toContain('Bracket 2 · est. 4');
    // The Power tab's head, in the visitor's voice.
    fireEvent.click(screen.getByRole('tab', { name: 'Power' }));
    expect(screen.getByRole('heading', { name: /^Bracket\s2\s·\sBattlecruiser$/ })).toBeTruthy();
    expect(document.querySelector('.power-head')?.textContent).toMatch(
      /Its owner set this\. The list plays Bracket 4 · High-Power\./
    );
  });

  it("draws a Game Changer floor's cards with the deck's own art, commander included", () => {
    // The shared page once passed DeckDisplay no name-to-card map, so every
    // floor tile came up as a blank box over the card name.
    const est = estimation(3);
    est.hardFloors = [{ bracket: 3, reason: '2 Game Changer cards' }];
    est.breakdown.gameChangerCount = 2;
    est.breakdown.gameChangerNames = ["Jeska's Will", 'Kinnan, Bonder Prodigy'];
    const art = (name: string) => ({ art_crop: `https://cards.scryfall.io/art_crop/${name}.jpg` });
    renderSurface(
      makeDeck({
        commander: {
          name: 'Kinnan, Bonder Prodigy',
          type_line: 'Legendary Creature',
          image_uris: art('kinnan'),
        },
        cards: [
          {
            card: { name: "Jeska's Will", type_line: 'Sorcery', cmc: 3, image_uris: art('jeska') },
          },
        ],
        bracketEstimation: est,
      })
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Power' }));
    const fold = [...document.querySelectorAll('details')].find((d) =>
      d.textContent?.startsWith('How the bracket is estimated')
    )!;
    fold.open = true;
    fireEvent(fold, new Event('toggle'));
    for (const [name, slug] of [
      ["Jeska's Will", 'jeska'],
      ['Kinnan, Bonder Prodigy', 'kinnan'],
    ]) {
      const tile = screen.getByRole('button', { name: `Preview ${name}` });
      expect(tile.querySelector('img')?.getAttribute('src')).toContain(`${slug}.webp`);
    }
  });

  it('shows only the stated bracket, no estimate line, when it matches the estimate', () => {
    renderSurface(
      makeDeck({
        commander: { name: 'Atraxa, Praetors’ Voice', type_line: 'Legendary Creature' },
        bracketOverride: 3,
        bracketEstimation: estimation(3),
      })
    );
    const hero = document.querySelector('.deck-editor-hero')!;
    expect(hero.querySelector('.deck-hero-bracket')?.textContent).toContain('Bracket 3');
    expect(hero.querySelector('.deck-hero-bracket')?.textContent).not.toContain('est.');
    fireEvent.click(screen.getByRole('tab', { name: 'Power' }));
    expect(document.querySelector('.power-head')?.textContent).not.toContain('The list plays');
  });

  it("reads the viewer's owned cards as owned, not as missing", () => {
    // The visitor's deck has no allocations to their collection, so every row
    // classified as unowned: a qty cell tinted missing and a preview saying
    // "Not in your collection" for a card the viewer owns. Ownership on this
    // surface is the viewer's lens, by name.
    const ownership = new Map([
      ['Sol Ring', { owned: true, binders: [] }],
      ['Llanowar Elves', { owned: false, binders: [] }],
    ]);
    const onOpen = vi.fn();
    render(
      <MemoryRouter>
        <SharedDeckSurface
          data={makeDeck()}
          sourceKey="s"
          ownership={ownership}
          viewerMissing={{ count: 1, price: 0.25, onOpen }}
        />
      </MemoryRouter>
    );
    expect(screen.getAllByLabelText(/From your collection/).length).toBeGreaterThan(0);
    expect(screen.getAllByLabelText(/Not in your collection/).length).toBeGreaterThan(0);
    expect(screen.queryAllByLabelText(/Sol Ring.*Not in your collection/)).toHaveLength(0);

    // The lens's missing count rides the stat strip and opens its sheet.
    fireEvent.click(screen.getByRole('button', { name: 'Show the 1 missing cards' }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});

describe('SharedDeckSurface, stored combo claims', () => {
  it('repeats no stored combo the live match cannot vouch for', async () => {
    const path = (category: string, evidence: string[]) => ({
      category,
      label: category,
      summary: '',
      evidence,
      score: 1,
    });
    const deck = makeDeck({
      commander: { name: 'Atraxa', type_line: 'Creature', cmc: 4 },
      bracketEstimation: estimation(3),
      winConditions: {
        primary: null,
        secondary: [path('infinite-combo', ['Sol Ring']), path('go-wide', ['Sol Ring'])],
        noClearWinCondition: false,
      } as unknown as PublicDeck['winConditions'],
    });
    render(
      <MemoryRouter initialEntries={['/s/x?view=power']}>
        <SharedDeckSurface data={deck} sourceKey="x" />
      </MemoryRouter>
    );
    expect(await screen.findByText(/It can win by going wide with tokens\./)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/infinite combo or/);
  });
});
