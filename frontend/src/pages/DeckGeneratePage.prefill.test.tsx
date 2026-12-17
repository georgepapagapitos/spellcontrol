// @vitest-environment happy-dom
/**
 * The prefill contract, which two callers share with different shapes:
 * Regenerate (full settings) and the combo seed (commander + must-includes
 * only). The ordering assertion below is the point of this file —  see the
 * "ORDER IS LOAD-BEARING" comment in DeckGeneratePage.
 */
import 'fake-indexeddb/auto';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-router-dom', async (importOriginal) => {
  const real = await importOriginal<typeof import('react-router-dom')>();
  return { ...real, useNavigate: () => vi.fn() };
});
vi.mock('../store/decks', () => ({
  useDecksStore: (sel: (s: { decks: unknown[]; createDeck: () => string }) => unknown) =>
    sel({ decks: [], createDeck: () => 'id' }),
}));
vi.mock('../store/auth', () => ({
  useAuth: <T,>(selector: (s: { status: string }) => T): T => selector({ status: 'authed' }),
}));
vi.mock('@/lib/sync', () => ({
  hasPullError: () => false,
  hasPulledOnce: () => true,
  isOnline: () => true,
  onSyncedChange: () => () => {},
}));

// Setting a commander makes useDeckGeneration pre-fetch EDHREC data ( see the
// "Pre-fetch the EDHREC land suggestion" effect in use-deck-generation.ts).
// These tests are synchronous, so that promise settles AFTER the test ends —
// against the suite's global fetch guard it rejects into teardown, which vitest
// reports as `EnvironmentTeardownError: Closing rpc while "onUserConsoleLog"
// was pending` and fails the whole run even though every test passed. Stub it:
// this file is about the prefill ordering contract, not about EDHREC.
vi.mock('@/deck-builder/services/edhrec/client', () => ({
  fetchCommanderData: () => Promise.resolve(null),
  fetchPartnerCommanderData: () => Promise.resolve(null),
}));

vi.mock('../components/deck/CommanderSearch', () => ({ CommanderSearch: () => null }));
vi.mock('../components/deck/CommanderProfileCard', () => ({ CommanderProfileCard: () => null }));
vi.mock('../components/deck/PartnerCommanderSelector', () => ({
  PartnerCommanderSelector: () => null,
}));
vi.mock('../components/deck/ThemePicker', () => ({ ThemePicker: () => null }));
// The page's Reset hook is what's under test, not the customizer: keep its props.
let customizerProps: { update: (p: Partial<Customization>) => void; onReset?: () => void } | null =
  null;
vi.mock('../components/deck/DeckCustomizer', () => ({
  DeckCustomizer: (props: NonNullable<typeof customizerProps>) => {
    customizerProps = props;
    return null;
  },
}));
vi.mock('../components/deck/GenerationModePicker', () => ({ GenerationModePicker: () => null }));
vi.mock('../components/deck/GenerationTakeover', () => ({ GenerationTakeover: () => null }));

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { DeckGeneratePage } from './DeckGeneratePage';
import { useDeckBuilderStore, withDefaults } from '@/deck-builder/store';
import type { Customization } from '@/deck-builder/types';
import { liveEarlierTakes, TAKE_EXHAUSTED_HINT, takeSettingsKey } from '@/lib/deck/another-take';
import { regenerateSettings } from '@/lib/deck/regenerate-edits';

function renderWithPrefill(prefill: unknown) {
  return render(
    <MemoryRouter initialEntries={[{ pathname: '/decks/new/generate', state: { prefill } }]}>
      <DeckGeneratePage />
    </MemoryRouter>
  );
}

const commander = {
  id: 'kess',
  name: 'Kess, Dissident Mage',
  color_identity: ['U', 'B', 'R'],
  type_line: 'Legendary Creature — Human Wizard',
};

describe('DeckGeneratePage prefill', () => {
  beforeEach(() => {
    localStorage.clear();
    useDeckBuilderStore.getState().reset();
  });

  it('keeps combo must-includes, which setCommander would otherwise clear', () => {
    renderWithPrefill({
      commander,
      mustIncludeCards: ["Thassa's Oracle", 'Demonic Consultation'],
    });

    const { commander: setCmdr, customization } = useDeckBuilderStore.getState();
    expect(setCmdr?.name).toBe('Kess, Dissident Mage');
    // The load-bearing assertion: setCommander() wipes mustIncludeCards, so
    // these only survive because they're written after it.
    expect(customization.mustIncludeCards).toEqual(["Thassa's Oracle", 'Demonic Consultation']);
  });

  it('leaves regenerate-only settings at their defaults when a combo seed omits them', () => {
    const before = useDeckBuilderStore.getState().customization;
    const defaults = {
      targetBracket: before.targetBracket,
      landCount: before.landCount,
      collectionMode: before.collectionMode,
    };

    renderWithPrefill({ commander, mustIncludeCards: ['Sol Ring'] });

    const after = useDeckBuilderStore.getState().customization;
    // Absent must mean "leave it alone", not "reset to undefined/zero".
    expect(after.targetBracket).toBe(defaults.targetBracket);
    expect(after.landCount).toBe(defaults.landCount);
    expect(after.collectionMode).toBe(defaults.collectionMode);
  });

  it('discloses the combo a build was seeded from (E215), before any scrolling', () => {
    renderWithPrefill({
      commander,
      mustIncludeCards: ["Thassa's Oracle", 'Demonic Consultation'],
      comboContext: {
        pieceNames: ["Thassa's Oracle", 'Demonic Consultation'],
        produces: ['Win the game'],
      },
    });

    expect(screen.getByText('Building around a combo')).toBeTruthy();
    expect(screen.getByText("Thassa's Oracle + Demonic Consultation")).toBeTruthy();
    expect(screen.getByText('Win the game')).toBeTruthy();
  });

  it('renders no combo disclosure on a plain new-deck visit (the common case)', () => {
    renderWithPrefill(undefined);
    expect(screen.queryByText('Building around a combo')).not.toBeTruthy();
  });

  it('renders no combo disclosure for a regenerate prefill, which has no comboContext', () => {
    renderWithPrefill({ commander, targetBracket: 3, landCount: 36, collectionMode: true });
    expect(screen.queryByText('Building around a combo')).not.toBeTruthy();
  });

  it('still applies a full regenerate prefill', () => {
    renderWithPrefill({
      commander,
      themes: [],
      targetBracket: 3,
      landCount: 36,
      collectionMode: true,
    });

    const c = useDeckBuilderStore.getState().customization;
    expect(c.targetBracket).toBe(3);
    expect(c.landCount).toBe(36);
    expect(c.collectionMode).toBe(true);
  });

  it('replays every setting and the partner of the source deck on regenerate', () => {
    const partner = {
      id: 'tymna',
      name: 'Tymna the Weaver',
      color_identity: ['W', 'B'],
      type_line: 'Legendary Creature — Human Cleric',
    };
    renderWithPrefill({
      commander,
      partnerCommander: partner,
      customization: {
        deckBudget: 75,
        brewLevel: 1,
        maxRarity: 'uncommon',
        landCount: 34,
        nonBasicLandCount: 9,
        mustIncludeCards: ['Sol Ring'],
      },
      targetBracket: 3,
      landCount: 34,
    });

    const s = useDeckBuilderStore.getState();
    expect(s.partnerCommander?.name).toBe('Tymna the Weaver');
    expect(s.customization).toMatchObject({
      deckBudget: 75,
      brewLevel: 1,
      maxRarity: 'uncommon',
      landCount: 34,
      nonBasicLandCount: 9,
      mustIncludeCards: ['Sol Ring'],
      targetBracket: 3,
    });
    // The EDHREC land pre-fill must not overwrite a replayed land count.
    expect(s.userEditedLands).toBe(true);
  });

  describe('keep my edits', () => {
    const edits = { added: ['Skullclamp'], cut: ['Sol Ring', 'Arcane Signet'] };

    it('starts on: additions pinned, cuts banned, control labeled with the counts', () => {
      renderWithPrefill({ commander, edits, customization: { mustIncludeCards: ['Sol Ring'] } });
      const { customization } = useDeckBuilderStore.getState();
      expect(customization.mustIncludeCards).toEqual(['Skullclamp']);
      expect(customization.tempBannedCards).toEqual(['Sol Ring', 'Arcane Signet']);
      const box = screen.getByRole('checkbox', { name: 'Keep my edits (1 added, 2 cut)' });
      expect((box as HTMLInputElement).checked).toBe(true);
    });

    it('restores the original settings when turned off', () => {
      renderWithPrefill({ commander, edits, customization: { mustIncludeCards: ['Sol Ring'] } });
      fireEvent.click(screen.getByRole('checkbox'));
      const { customization } = useDeckBuilderStore.getState();
      expect(customization.mustIncludeCards).toEqual(['Sol Ring']);
      expect(customization.tempBannedCards).toEqual([]);
    });

    it('goes off and hides on a commander change, which drops the carried cuts', () => {
      renderWithPrefill({ commander, edits });
      act(() =>
        useDeckBuilderStore.getState().setCommander({ ...commander, name: 'Other' } as never)
      );
      expect(useDeckBuilderStore.getState().customization.tempBannedCards).toEqual([]);
      expect(screen.queryByRole('checkbox', { name: /Keep my edits/ })).toBeNull();
      // Back on the source commander it is offered again, off until turned on.
      act(() => useDeckBuilderStore.getState().setCommander(commander as never));
      const box = screen.getByRole('checkbox', { name: /Keep my edits/ }) as HTMLInputElement;
      expect(box.checked).toBe(false);
      fireEvent.click(box);
      expect(useDeckBuilderStore.getState().customization.tempBannedCards).toEqual([
        'Sol Ring',
        'Arcane Signet',
      ]);
    });

    const partner = {
      id: 'tymna',
      name: 'Tymna the Weaver',
      color_identity: ['W', 'B'],
      type_line: 'Legendary Creature — Human Cleric',
    };

    it('takes the edits back out on a partner change, which hides the switch', () => {
      renderWithPrefill({ commander, edits, customization: { mustIncludeCards: ['Sol Ring'] } });
      act(() => useDeckBuilderStore.getState().setPartnerCommander(partner as never));
      const { customization } = useDeckBuilderStore.getState();
      expect(customization.tempBannedCards).toEqual([]);
      // The addition is unpinned and the pin the cut had is back, as when turned off.
      expect(customization.mustIncludeCards).toEqual(['Sol Ring']);
      expect(screen.queryByRole('checkbox', { name: /Keep my edits/ })).toBeNull();
      act(() => useDeckBuilderStore.getState().setPartnerCommander(null));
      const box = screen.getByRole('checkbox', { name: /Keep my edits/ }) as HTMLInputElement;
      expect(box.checked).toBe(false);
    });

    it('goes off when the same commander is picked again, which clears the edits', () => {
      renderWithPrefill({ commander, edits });
      act(() => useDeckBuilderStore.getState().setCommander(commander as never));
      expect(useDeckBuilderStore.getState().customization.tempBannedCards).toEqual([]);
      const box = screen.getByRole('checkbox', { name: /Keep my edits/ }) as HTMLInputElement;
      expect(box.checked).toBe(false);
    });

    // Settings Reset clears the pinned additions but not the banned cuts.
    function pressReset() {
      act(() => {
        const now = useDeckBuilderStore.getState().customization;
        customizerProps!.update(withDefaults(now, ['setting']));
        customizerProps!.onReset?.();
      });
    }

    it('keeps the edits whole through a settings Reset while on', () => {
      renderWithPrefill({ commander, edits, customization: { mustIncludeCards: ['Sol Ring'] } });
      pressReset();
      const { customization } = useDeckBuilderStore.getState();
      expect(customization.mustIncludeCards).toEqual(['Skullclamp']);
      expect(customization.tempBannedCards).toEqual(['Sol Ring', 'Arcane Signet']);
      const box = screen.getByRole('checkbox', { name: 'Keep my edits (1 added, 2 cut)' });
      expect((box as HTMLInputElement).checked).toBe(true);
    });

    it('adds nothing back on a settings Reset while off', () => {
      renderWithPrefill({ commander, edits, customization: { mustIncludeCards: ['Sol Ring'] } });
      fireEvent.click(screen.getByRole('checkbox'));
      pressReset();
      const { customization } = useDeckBuilderStore.getState();
      expect(customization.mustIncludeCards).toEqual([]);
      expect(customization.tempBannedCards).toEqual([]);
      expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
    });

    it('shows no control and changes nothing without edits', () => {
      renderWithPrefill({ commander });
      expect(screen.queryByRole('checkbox', { name: /Keep my edits/ })).toBeNull();
      expect(useDeckBuilderStore.getState().customization.tempBannedCards).toEqual([]);
    });
  });

  describe('another take', () => {
    const lastBuild = ['Skullclamp', 'Impact Tremors'];
    const takeSwitch = () => screen.getByRole('switch', { name: 'Another take' });

    it('is off on a plain regenerate, and turning it on sends the last build', () => {
      renderWithPrefill({ commander, sourceDeckId: 'd1', lastBuild });
      expect(takeSwitch().getAttribute('aria-checked')).toBe('false');
      expect(useDeckBuilderStore.getState().customization.tempDemotedCards).toEqual([]);
      fireEvent.click(takeSwitch());
      expect(takeSwitch().getAttribute('aria-checked')).toBe('true');
      expect(useDeckBuilderStore.getState().customization.tempDemotedCards).toEqual(lastBuild);
    });

    it("opens on from the compare page's button, and a commander change turns it off", () => {
      renderWithPrefill({ commander, sourceDeckId: 'd1', lastBuild, anotherTake: true });
      expect(takeSwitch().getAttribute('aria-checked')).toBe('true');
      expect(useDeckBuilderStore.getState().customization.tempDemotedCards).toEqual(lastBuild);
      act(() =>
        useDeckBuilderStore.getState().setCommander({ ...commander, name: 'Other' } as never)
      );
      expect(useDeckBuilderStore.getState().customization.tempDemotedCards).toEqual([]);
      expect(takeSwitch().getAttribute('aria-checked')).toBe('false');
      // Another commander has no last build: the switch cannot turn back on.
      expect((takeSwitch() as HTMLButtonElement).disabled).toBe(true);
      expect(screen.getByText('No last build to work from for this commander.')).toBeTruthy();
      fireEvent.click(takeSwitch());
      expect(useDeckBuilderStore.getState().customization.tempDemotedCards).toEqual([]);
      // Back to the commander the build was for, it is offered again.
      act(() => useDeckBuilderStore.getState().setCommander(commander as never));
      expect((takeSwitch() as HTMLButtonElement).disabled).toBe(false);
    });

    it('carries the earlier takes into the build until a setting changes', () => {
      // The source deck's build, a take itself, as the generator page ran it.
      renderWithPrefill({ commander });
      act(() => {
        useDeckBuilderStore.getState().updateCustomization({
          deckBudget: 75,
          brewLevel: 1,
          tempDemotedCards: ['Goblin Lackey'],
        });
      });
      const built = useDeckBuilderStore.getState().customization;
      const earlierTakes = { settings: takeSettingsKey(built, []), takes: [['Goblin Lackey']] };
      // Saved and synced (a JSON round trip), then regenerated with another take.
      const saved = JSON.parse(JSON.stringify(regenerateSettings(built)));
      cleanup();
      useDeckBuilderStore.getState().reset();
      renderWithPrefill({
        commander,
        sourceDeckId: 'd1',
        lastBuild,
        anotherTake: true,
        earlierTakes,
        customization: saved,
        targetBracket: built.targetBracket,
        landCount: built.landCount,
        collectionMode: built.collectionMode,
      });
      const live = () => liveEarlierTakes(useDeckBuilderStore.getState().customization, []);
      expect(live()).toEqual(earlierTakes);
      // Off and on again keeps them.
      fireEvent.click(takeSwitch());
      expect(live()).toBeUndefined();
      fireEvent.click(takeSwitch());
      expect(live()).toEqual(earlierTakes);
      // A changed setting is a different deck: the history no longer applies.
      act(() => useDeckBuilderStore.getState().updateCustomization({ brewLevel: 0 }));
      expect(live()).toBeUndefined();
    });

    it('is disabled, with why, when the last take at these settings had next to nothing to change, until a setting changes', () => {
      renderWithPrefill({ commander });
      act(() => {
        useDeckBuilderStore.getState().updateCustomization({ deckBudget: 75, brewLevel: 1 });
      });
      const built = useDeckBuilderStore.getState().customization;
      const earlierTakes = { settings: takeSettingsKey(built, []), takes: [['A']], swapped: 2 };
      const saved = JSON.parse(JSON.stringify(regenerateSettings(built)));
      cleanup();
      useDeckBuilderStore.getState().reset();
      renderWithPrefill({
        commander,
        sourceDeckId: 'd1',
        lastBuild,
        anotherTake: true,
        earlierTakes,
        customization: saved,
        targetBracket: built.targetBracket,
        landCount: built.landCount,
        collectionMode: built.collectionMode,
      });
      expect((takeSwitch() as HTMLButtonElement).disabled).toBe(true);
      expect(takeSwitch().getAttribute('aria-checked')).toBe('false');
      expect(useDeckBuilderStore.getState().customization.tempDemotedCards).toEqual([]);
      expect(screen.getByText(TAKE_EXHAUSTED_HINT)).toBeTruthy();
      // A changed setting reads a different page: fresh picks again.
      act(() => useDeckBuilderStore.getState().updateCustomization({ brewLevel: 0 }));
      expect((takeSwitch() as HTMLButtonElement).disabled).toBe(false);
    });

    it('is available again once a lock the spent take ran with is removed', () => {
      renderWithPrefill({ commander });
      act(() => {
        useDeckBuilderStore
          .getState()
          .updateCustomization({ deckBudget: 75, lockedCards: ['Skullclamp'] });
      });
      const built = useDeckBuilderStore.getState().customization;
      const earlierTakes = {
        settings: takeSettingsKey(built, []),
        takes: [['A']],
        swapped: 2,
        locks: ['Skullclamp'],
      };
      const saved = JSON.parse(JSON.stringify(regenerateSettings(built)));
      cleanup();
      useDeckBuilderStore.getState().reset();
      renderWithPrefill({
        commander,
        sourceDeckId: 'd1',
        lastBuild,
        earlierTakes,
        customization: saved,
        targetBracket: built.targetBracket,
        landCount: built.landCount,
        collectionMode: built.collectionMode,
      });
      expect((takeSwitch() as HTMLButtonElement).disabled).toBe(true);
      act(() => useDeckBuilderStore.getState().updateCustomization({ lockedCards: [] }));
      expect((takeSwitch() as HTMLButtonElement).disabled).toBe(false);
      expect(screen.queryByText(TAKE_EXHAUSTED_HINT)).toBeNull();
    });

    it('is disabled with no last build', () => {
      renderWithPrefill({ commander, sourceDeckId: 'd1', lastBuild: [] });
      expect((takeSwitch() as HTMLButtonElement).disabled).toBe(true);
    });

    it('does not show on a build that is not a regenerate', () => {
      renderWithPrefill({ commander });
      expect(screen.queryByRole('switch', { name: 'Another take' })).toBeNull();
    });
  });
});

// The owner's ask: generating again, for the same commander or a new one,
// starts from fresh settings. A Regenerate replays its source deck's settings
// (hidden flags included) and bans the deck's cuts; leaving it must leave
// neither behind for the next New deck.
describe('DeckGeneratePage — a new build after an abandoned regenerate', () => {
  beforeEach(() => {
    localStorage.clear();
    useDeckBuilderStore.getState().reset();
  });

  it('starts from the default settings with no hidden bans', () => {
    useDeckBuilderStore.getState().updateCustomization({ bannedCards: ['Cyclonic Rift'] });
    const fresh = { ...useDeckBuilderStore.getState().customization };
    renderWithPrefill({
      commander,
      sourceDeckId: 'd1',
      edits: { added: ['Skullclamp'], cut: ['Sol Ring', 'Arcane Signet'] },
      customization: {
        targetBracket: 4,
        deckBudget: 75,
        brewLevel: 1,
        priceSanity: false,
        archetypeBlend: true,
        wholeDeckSearch: false,
        discoveryPicks: false,
        manaPhilosophy: { reliable: 20, greedy: 4, spelllands: 0, budget: 0 },
        collectionMode: true,
        collectionStrategy: 'full',
        lockedCards: ['Skullclamp'],
      },
      targetBracket: 4,
      landCount: 34,
    });
    expect(useDeckBuilderStore.getState().customization.tempBannedCards).toEqual([
      'Sol Ring',
      'Arcane Signet',
    ]);
    cleanup();

    renderWithPrefill(undefined);
    const s = useDeckBuilderStore.getState();
    expect(s.commander).toBeNull();
    expect(s.customization).toEqual(fresh);
    expect(s.customization.tempBannedCards).toEqual([]);
    // The saved excluded cards are the player's standing choice and stay.
    expect(s.customization.bannedCards).toEqual(['Cyclonic Rift']);
  });
});
