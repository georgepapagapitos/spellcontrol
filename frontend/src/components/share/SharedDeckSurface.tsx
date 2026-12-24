import {
  estimateInCurrentScheme,
  estimatedBracket,
  statedBeforeUpdate,
  statedBracket,
} from '@/lib/deck/bracket-scheme';
import '@/styles/shared.css';
import { useMemo, useState, type ReactNode } from 'react';
// This surface renders the OWNER's deck components (DeckDisplay, its rows and
// toolbar, DeckAnalysisView, the combo panel), whose classes live in the
// deck-builder stylesheets. The app is code-split per page, so a chunk only
// gets the stylesheets its own modules import — without these, a cold load of
// /d/:slug or /s/:token renders the list and panels unstyled. Guarded by
// `styles/css-chunk-ownership.test.ts`, which caught exactly that here.
import '@/styles/deck-builder-editor.css';
import '@/styles/deck-builder-combos-list.css';
import '@/styles/deck-builder-row-qty.css';
import '@/styles/deck-builder-analysis-panel.css';
import { Link, useSearchParams } from 'react-router-dom';
import { Pencil, Swords, Wand2 } from 'lucide-react';
import type { PublicDeck } from '@/lib/social/shared-types';
import { publicDeckToDeck } from '@/lib/social/public-deck-to-deck';
import { formatIdentity } from '@/lib/social/display-name';
import { formatCount } from '@/lib/util/format-count';
import { renderMarkdownLite } from '@/lib/util/markdown-lite';
import { buildWinConditionSummary, hasWinContent } from '@/lib/deck-analysis/win-condition-summary';
import { toClockLibrary } from '@/lib/mana-sim/hand-classify';
import { formatMoney, unpricedNote } from '@/lib/collection/format-money';
import { useCurrency } from '@/lib/collection/currency';
import { deckCoverArt } from '@/lib/deck/deck-cover';
import { deckUnpriced, deckValue } from '@/lib/deck/deck-value';
import { useDeckPrices } from '../deck/use-deck-prices';
import { effectiveBracket } from '../../store/decks';
import { bracketTextWithEstimate } from '@/lib/deck-analysis/format-bracket-label';
import { DECK_FORMAT_CONFIGS } from '@/deck-builder/lib/constants/archetypes';
import { analyzeDeckSynergy, namedEngine } from '@/deck-builder/services/synergy/deckSynergy';
import { DeckDisplay } from '../deck/DeckDisplay';
import { type DeckView } from '@/lib/deck-analysis/deck-view';
import type { DeckDisplayProps } from '../deck/deck-display-types';
import { DeckCombosPanel } from '../deck/DeckCombosPanel';
import { useCompleteCombos } from '@/lib/deck-analysis/combo-complete';
import { EnginePanel } from '../deck/EnginePanel';
import { PowerHero } from '../deck/PowerHero';
import { WinConditionPanel } from '../deck/WinConditionPanel';
import { ForkedFromBadge } from '../deck/ForkedFromBadge';
import { DeckHero } from '../deck/DeckHero';
import { Tabs } from '@/components/overlays/Tabs';
import { ReportDialog } from './ReportDialog';
import { CopyDeckButton } from './CopyDeckButton';
import { PregameCard } from './PregameCard';
import { useAuth } from '../../store/auth';
import { useCollectionStore } from '../../store/collection';
import { useDeckCombos } from '@/lib/deck-analysis/use-deck-combos';
import { partitionCombosByZone } from '@/lib/deck-analysis/combo-zone-partition';
import type { ChangeOwnership } from '@/lib/coach/deck-change';
import type { CardOwnership } from './SharedCardTile';
import { Button } from '@/components/shared/Button';
import { SeparatedList } from '@/components/shared/SeparatedList';
import {
  officialSource,
  officialSourceParts,
  PRECONS_SHELF_PATH,
} from '@/lib/social/official-source';

// Below this, a platform count (views/copies) reads as more "ghost town" than
// informative, so each is hidden entirely rather than shown as a tiny number
// (social-plan ghost-town-threshold decision — see w1-public-profile-page,
// which applies the same 5-count floor to its deck-tile grid).
const GHOST_TOWN_COUNT_THRESHOLD = 5;

/**
 * Public-page-only metadata, present exclusively on the `/d/:slug` route —
 * absent on `/s/:token`. Turns the owner caption into a profile link,
 * surfaces the view/copy counts, and mounts a Report action.
 */
interface PublicMeta {
  slug: string;
  deckId: string;
  viewCount: number;
  copyCount: number;
  /** A precon listed by the SpellControl house account, not a player's build. */
  official?: boolean;
  /** The release year's fallback for a precon not yet stamped with its date. */
  publishedAt?: number;
}

interface Props {
  data: PublicDeck;
  /** Slug (`/d/:slug`) or share token (`/s/:token`) — namespaces local state. */
  sourceKey: string;
  publicMeta?: PublicMeta;
  /** Viewer's per-card ownership, keyed by card name — absent for a guest. */
  ownership?: Map<string, CardOwnership>;
  /** The viewer's missing cards, for the stat strip — see DeckDisplay's prop. */
  viewerMissing?: DeckDisplayProps['viewerMissing'];
  /** Rendered first inside <main> (the ownership-lens strip), so it shares the
   *  landmark and width math instead of sitting above it. */
  lead?: ReactNode;
}

/**
 * The deck view, for someone who does not own the deck.
 *
 * This renders `DeckDisplay` — the SAME component the owner's deck editor
 * renders — with the edit handlers simply not passed. There is no separate
 * read-only list component any more: the old `SharedDeckView` re-implemented a
 * thinner grid/list and steadily drifted from the real one, so a visitor saw a
 * worse deck page for no reason anyone had decided on.
 *
 * What a visitor gets: the full card list with its sorting, grouping, filters,
 * tags, search, hover/tap previews and export; the Stats tab; and the Power
 * tab (bracket, engine, win conditions, combos).
 *
 * What a visitor does not get, and why:
 *  - **Coach / AI review** — they coach the OWNER against the OWNER's
 *    collection, and the AI calls cost money per run.
 *  - **Table record** — the owner's own game history.
 *  - **Every editing affordance** — row menus, qty steppers, add/remove, drag
 *    reorder, bracket target, win-con tagging. Each is gated by its handler
 *    being absent, so nothing renders disabled (which would imply the action
 *    exists for this viewer).
 */
export function SharedDeckSurface({
  data,
  sourceKey,
  publicMeta,
  ownership,
  viewerMissing,
  lead,
}: Props) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [reportOpen, setReportOpen] = useState(false);
  const currency = useCurrency();
  const authUsername = useAuth((s) => s.user?.username);

  // One normalization boundary: the payload becomes the same `Deck` the owner's
  // surfaces consume, so every downstream component takes its real types.
  const deck = useMemo(() => publicDeckToDeck(data, sourceKey), [data, sourceKey]);

  const formatConfig = DECK_FORMAT_CONFIGS[deck.format];
  const hasCommander = !!formatConfig?.hasCommander;

  // Mainboard cards for the engine panel's axis drill-through, and a
  // per-physical-copy library for the win-condition assembly clock.
  const deckCards = useMemo(() => deck.cards.map((c) => c.card), [deck.cards]);
  const deckLibrary = useMemo(() => toClockLibrary(deckCards), [deckCards]);
  const axisSummaries = useMemo(
    () => (deck.synergyAnalysis ? analyzeDeckSynergy(deckCards).axes : undefined),
    [deck.synergyAnalysis, deckCards]
  );

  const deckOracleIds = useMemo(() => {
    const ids = new Set<string>();
    if (deck.commander?.oracle_id) ids.add(deck.commander.oracle_id);
    if (deck.partnerCommander?.oracle_id) ids.add(deck.partnerCommander.oracle_id);
    for (const c of deck.cards) if (c.card.oracle_id) ids.add(c.card.oracle_id);
    for (const c of deck.sideboard) if (c.card.oracle_id) ids.add(c.card.oracle_id);
    return Array.from(ids);
  }, [deck]);

  // Commander(s) + mainboard only — see combo-zone-partition.ts. The combo
  // counts shown here (below) must agree with the owner's own bracket/coach,
  // which never counts a sideboard-completed combo either.
  const mainboardOracleIds = useMemo(() => {
    const ids = new Set<string>();
    if (deck.commander?.oracle_id) ids.add(deck.commander.oracle_id);
    if (deck.partnerCommander?.oracle_id) ids.add(deck.partnerCommander.oracle_id);
    for (const c of deck.cards) if (c.card.oracle_id) ids.add(c.card.oracle_id);
    return ids;
  }, [deck]);

  // Only commander decks carry an identity restriction — undefined disables the
  // hook's suggestion filter (an empty array would mean "colorless").
  const comboColorIdentity = useMemo(() => {
    if (!deck.commander && !deck.partnerCommander) return undefined;
    const ci = new Set<string>();
    for (const c of deck.commander?.color_identity ?? []) ci.add(c);
    for (const c of deck.partnerCommander?.color_identity ?? []) ci.add(c);
    return [...ci];
  }, [deck.commander, deck.partnerCommander]);

  // The VISITOR's own collection — so "one away, and you already own the
  // missing piece" works while reading someone else's deck, which is the whole
  // reason a combo list is interesting to a reader rather than an owner.
  const collectionCards = useCollectionStore((s) => s.cards);
  const ownedOracleIds = useMemo(() => {
    const ids = new Set<string>();
    for (const c of collectionCards) if (c.oracleId) ids.add(c.oracleId);
    return Array.from(ids);
  }, [collectionCards]);
  const ownedOracleIdSet = useMemo(() => new Set(ownedOracleIds), [ownedOracleIds]);

  // Gated on having a commander, not on auth or ownership: the match endpoint
  // is public (E560), so a signed-out visitor sees combos too. Passing an empty
  // id list keeps the hook inert without breaking the rules-of-hooks order.
  const combosEnabled = hasCommander;
  const comboData = useDeckCombos({
    deckOracleIds: combosEnabled ? deckOracleIds : [],
    ownedOracleIds,
    format: deck.format,
    colorIdentity: comboColorIdentity,
  });

  // Commander(s) + mainboard view of the raw match — a combo completed only
  // via a sideboard card doesn't count here either (see combo-zone-partition.ts).
  const partitionedCombos = useMemo(
    () => partitionCombosByZone(comboData.data, mainboardOracleIds),
    [comboData.data, mainboardOracleIds]
  );

  const commandAndDeckCards = useMemo(
    () => [deck.commander, deck.partnerCommander, ...deckCards].filter((c) => c != null),
    [deck.commander, deck.partnerCommander, deckCards]
  );
  // Only the Power view states combo counts, so only it checks the deck.
  const combosShown = searchParams.get('view') === 'power';
  const completeCombos = useCompleteCombos(
    partitionedCombos.mainboardComplete,
    commandAndDeckCards,
    combosShown
  );

  // Short a named card and an unnamed one too is two cards away, not one.
  const oneAwaySplit = useCompleteCombos(
    partitionedCombos.oneAway,
    commandAndDeckCards,
    combosShown
  );
  const oneCardShort = oneAwaySplit.complete;
  const combosPending = completeCombos.pending.length + oneAwaySplit.pending.length > 0;
  const combosUnchecked = completeCombos.unchecked.length + oneAwaySplit.unchecked.length;

  // One-away combos whose missing piece the visitor already owns. Same
  // `oneAway`-not-`almostInCollection` reasoning as the deck editor's copy
  // (see match.ts:112 — the latter is empty for decks carrying oracle ids).
  const comboOwnedMissingCount = useMemo(
    () =>
      oneCardShort.filter((m) => {
        const id = m.missingOracleIds[0];
        return id && ownedOracleIdSet.has(id);
      }).length,
    [oneCardShort, ownedOracleIdSet]
  );

  const engine = namedEngine(deck.synergyAnalysis?.axes, deck.winConditions?.primary?.category);

  // Bridge the share page's ownership lens into the shape DeckDisplay's rows
  // expect. Absent for a guest → no ownership chip renders anywhere.
  const ownershipFor = useMemo(() => {
    if (!ownership) return undefined;
    return (name: string): ChangeOwnership =>
      ownership.get(name)?.owned ? 'owned' : ('unowned' as const);
  }, [ownership]);

  // Power needs something to say. A deck nobody has ever analyzed carries none
  // of these, and an empty Power tab is worse than no Power tab.
  const hasPowerContent =
    hasCommander &&
    !!(
      deck.bracketEstimation ||
      deck.bracketOverride != null ||
      deck.synergyAnalysis ||
      deck.winConditions
    );

  const viewTabs: Array<{ id: DeckView; label: string }> = [
    { id: 'deck', label: 'Deck' },
    ...(hasPowerContent ? [{ id: 'power' as DeckView, label: 'Power' }] : []),
  ];
  const requestedView = searchParams.get('view') as DeckView | null;
  const view: DeckView = viewTabs.some((t) => t.id === requestedView)
    ? (requestedView as DeckView)
    : 'deck';
  const setView = (next: DeckView) => {
    const params = new URLSearchParams(searchParams);
    if (next === 'deck') params.delete('view');
    else params.set('view', next);
    // replace: flipping a tab shouldn't stack history entries between the
    // visitor and the Back button that returns them to where the link came from.
    setSearchParams(params, { replace: true });
  };

  // Where this deck lives, for the playtest link — /d/:slug for a published
  // deck, /s/:token for a share link. Both resolve to the same playtest page.
  const basePath = publicMeta ? `/d/${publicMeta.slug}` : `/s/${sourceKey}`;

  // This deck is the viewer's own. Compared by username — the payload never
  // carries the owner's user id, and the deck id here is the owner's row id,
  // which is exactly what /decks/:id needs.
  const isOwnDeck = !!authUsername && authUsername === data.ownerUsername;

  const mainboardCount =
    data.cards.length + (data.commander ? 1 : 0) + (data.partnerCommander ? 1 : 0);

  // Same hero the owner's deck page renders (.deck-editor-hero, DeckEditorPage):
  // commander art behind the title, the deck's color on the left edge, and one
  // meta line of format · commander · cards · value · bracket. A visitor was
  // getting a plain caption-and-title block instead — the same deck, dressed as
  // a different product.
  const heroArt = useMemo(() => deckCoverArt(deck), [deck]);
  const pricesVersion = useDeckPrices([
    deck.commander,
    deck.partnerCommander,
    ...deck.cards.map((c) => c.card),
  ]);
  const heroValue = useMemo(
    () => deckValue(deck, currency),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [deck, currency, pricesVersion]
  );
  const heroUnpriced = deckUnpriced(deck, currency);
  const bracketValue = effectiveBracket(deck);
  // A stated bracket that differs from the estimate carries the estimate
  // alongside it — the same "shown to other people, so it can't hide the
  // estimate" rule the tiles and lists follow (2026-09-24 ruling). On Auto
  // bracketValue already IS the estimate, so nothing extra renders.
  const heroEstimate = estimatedBracket(deck);
  const bracketHeroText =
    bracketValue != null
      ? deck.bracketOverride != null && heroEstimate != null && heroEstimate !== bracketValue
        ? bracketTextWithEstimate(bracketValue, heroEstimate, data.bracketEstimateIsFloor)
        : `Bracket ${bracketValue}${data.bracketEstimateIsFloor && deck.bracketOverride == null ? '+' : ''}`
      : null;

  // The pregame card carries the commander's art and name, so the header drops
  // its own thumbnail of the same image while the card is there (PS-05).
  const pregame =
    hasCommander && bracketValue != null && bracketHeroText
      ? { bracket: bracketValue, text: bracketHeroText }
      : null;

  const owner = formatIdentity({
    username: data.ownerUsername,
    displayName: data.ownerDisplayName,
  });
  // A precon is Wizards' deck, so its byline credits the product and links to
  // the precons shelf; the house account is never named as its builder
  // (style-guide/social.md § Official precons).
  const source = publicMeta?.official
    ? officialSource(data.sourceProduct, publicMeta.publishedAt)
    : null;
  // The credit's parts are facts of the byline's SeparatedList, so a wrap
  // inside the credit never opens a line with a dot. The first part carries
  // the link; the set name and year follow it as plain facts.
  const [creditLead, ...creditRest] = source ? officialSourceParts(source) : [];
  const ownerLine = source ? (
    creditLead
  ) : (
    <>
      Shared by {owner.primary}
      {owner.secondary && <span className="shared-view-owner-handle">{owner.secondary}</span>}
    </>
  );

  const viewLabel =
    publicMeta && publicMeta.viewCount >= GHOST_TOWN_COUNT_THRESHOLD
      ? `${formatCount(publicMeta.viewCount)} views`
      : null;
  const copyLabel =
    publicMeta && publicMeta.copyCount >= GHOST_TOWN_COUNT_THRESHOLD
      ? `${formatCount(publicMeta.copyCount)} copies`
      : null;

  return (
    <div className="shared-view shared-deck-surface">
      {lead}
      <DeckHero
        className="shared-deck-header"
        art={pregame ? undefined : heroArt}
        colors={comboColorIdentity}
        color={deck.color}
        title={<h1 className="binder-hero-name">{data.name}</h1>}
        meta={
          <>
            {formatConfig?.label}
            <span className="deck-hero-count">
              {`${mainboardCount.toLocaleString()} ${mainboardCount === 1 ? 'card' : 'cards'}`}
            </span>
            {(heroValue > 0 || heroUnpriced > 0) && (
              <span className="deck-hero-value">
                {formatMoney(heroValue, { currency, zeroAsDash: true })}
              </span>
            )}
            {heroUnpriced > 0 && (
              <span className="deck-hero-proxied">{unpricedNote(heroUnpriced)}</span>
            )}
            {data.sideboard.length > 0 && `+${data.sideboard.length} sideboard`}
            {bracketHeroText && <span className="deck-hero-bracket">{bracketHeroText}</span>}
          </>
        }
        actions={
          <>
            {mainboardCount > 0 && (
              <Button
                variant="primary"
                to={`${basePath}/playtest`}
                icon={<Swords width={16} height={16} strokeWidth={2} />}
              >
                Playtest this deck
              </Button>
            )}
            {/* You can't edit someone else's deck, but you can take it: the copy
                lands in your own decks, editable, like any deck you made. */}
            {!isOwnDeck && (mainboardCount > 0 || data.sideboard.length > 0) && (
              <CopyDeckButton
                data={data}
                variant="header"
                slug={publicMeta?.slug}
                official={publicMeta?.official}
              />
            )}
            {/* A precon is a starting point, not anyone's build: offer the
                generator on its commander, tuned to the visitor's collection
                and bracket, beside taking the list as printed. */}
            {publicMeta?.official && deck.commander && (
              <Button
                to={`/decks/new/generate?commander=${encodeURIComponent(deck.commander.name)}`}
                icon={<Wand2 width={16} height={16} strokeWidth={2} />}
              >
                Generate your own
              </Button>
            )}
            {/* Viewing your OWN published deck. You get the visitor's view on
                purpose — it's the only way to see what you're actually
                publishing — but without this there is no route back to
                editing it, which strands the owner on a read-only page. */}
            {isOwnDeck && (
              <Button
                to={`/decks/${data.id}`}
                icon={<Pencil width={16} height={16} strokeWidth={2} />}
              >
                Edit this deck
              </Button>
            )}
          </>
        }
      >
        {/* Byline, not a banner: whose deck this is belongs under the name,
            the way every other app credits an author — and the public page's
            counts and Report ride the same line rather than stacking two more
            rows of small print under it. */}
        <p className="shared-view-owner">
          {/* SeparatedList, so a wrap never opens a line with a dot (audit
              2026-12-15: "· 2022 · Report" at 1024). */}
          <SeparatedList>
            {publicMeta ? (
              <Link
                to={source ? PRECONS_SHELF_PATH : `/u/${data.ownerUsername}`}
                className="shared-view-owner-link"
                aria-label={
                  source
                    ? `${creditLead}: view all precons`
                    : `Shared by @${data.ownerUsername}: view profile`
                }
              >
                {ownerLine}
              </Link>
            ) : (
              <span>{ownerLine}</span>
            )}
            {creditRest.map((part) => (
              <span key={part}>{part}</span>
            ))}
            {viewLabel}
            {copyLabel}
            {publicMeta && (
              <Button
                variant="link"
                aria-label="Report this deck"
                onClick={() => setReportOpen(true)}
              >
                Report
              </Button>
            )}
          </SeparatedList>
        </p>
        {data.forkedFrom && (
          // Server-verified (backend shares/lineage.ts): the copier's own stamp
          // is never trusted on a public page.
          <ForkedFromBadge
            forkedFrom={data.forkedFrom}
            official={data.forkedFrom.official === true}
          />
        )}
      </DeckHero>
      {/* The shareable pregame card: bracket, Game Changers and speed against
          the Wizards turn bands. Commander decks with a bracket only; the
          speed row runs the same seeded clock the owner's Bracket panel does,
          from the win paths already on this payload. */}
      {pregame && (
        <PregameCard
          deck={deck}
          library={deckLibrary}
          bracket={pregame.bracket}
          bracketText={pregame.text}
          art={heroArt}
          url={`${window.location.origin}${basePath}`}
        />
      )}

      {data.primer && (
        // renderMarkdownLite is escape-then-transform (see lib/util/markdown-lite.ts):
        // the whole string is HTML-entity-escaped before any tag is generated,
        // so the only tags it can ever emit are p/strong/em/ul/li — safe to
        // hand straight to dangerouslySetInnerHTML.
        <div
          className="shared-deck-primer"
          dangerouslySetInnerHTML={{ __html: renderMarkdownLite(data.primer) }}
        />
      )}

      {/* Same sticky underline tab bar the owner's deck page uses, so the two
          read as one surface rather than two designs of the same thing. Stats
          sit under the list; with no Power tab there is nothing to switch to. */}
      {viewTabs.length > 1 && (
        <div className="shared-deck-surface-tabs">
          <Tabs
            ariaLabel="Deck views"
            variant="underline"
            value={view}
            onChange={setView}
            tabs={viewTabs.map((t) => ({
              id: t.id,
              label: t.label,
              controls: `deck-view-panel-${t.id}`,
            }))}
          />
        </div>
      )}

      <DeckDisplay
        title={deck.name}
        deckId={deck.id}
        format={deck.format}
        commander={deck.commander}
        partnerCommander={deck.partnerCommander}
        cards={deck.cards}
        sideboard={deck.sideboard}
        activeView={view}
        tabbed={viewTabs.length > 1}
        readOnly
        ownershipFor={ownershipFor}
        viewerMissing={viewerMissing}
        // ── Deck-describing analysis, straight off the payload ──────────────
        bracketEstimation={estimateInCurrentScheme(deck.bracketEstimation)}
        bracketOverride={statedBracket(deck)}
        archetypeOverride={deck.archetypeOverride}
        roleCounts={deck.roleCounts}
        roleTargets={deck.roleTargets}
        categoryTargets={deck.categoryTargets}
        rampSubtypeCounts={deck.rampSubtypeCounts}
        removalSubtypeCounts={deck.removalSubtypeCounts}
        boardwipeSubtypeCounts={deck.boardwipeSubtypeCounts}
        cardDrawSubtypeCounts={deck.cardDrawSubtypeCounts}
        cardInclusionMap={deck.cardInclusionMap}
        edhrecNumDecks={deck.edhrecNumDecks}
        winCategory={deck.winConditions?.primary?.category}
        averageSalt={deck.averageSalt}
        saltiestCards={deck.saltiestCards}
        buildReport={deck.buildReport}
        // ── Power tab panels, each read-only by handler omission ────────────
        powerHeroSlot={
          hasPowerContent ? (
            <PowerHero
              bracket={effectiveBracket(deck) ?? null}
              bracketOverridden={deck.bracketOverride != null}
              bracketEstimate={estimatedBracket(deck) ?? null}
              statedBeforeUpdate={statedBeforeUpdate(deck)}
              engineLabel={engine?.label}
              engineProducers={engine?.producers}
              enginePayoffs={engine?.payoffs}
              comboInDeck={completeCombos.complete.length}
              comboOneAway={oneCardShort.length + completeCombos.needsCard.length}
              comboOwnedMissing={comboOwnedMissingCount}
              comboUnchecked={combosUnchecked}
              combosLoading={combosEnabled && (comboData.loading || combosPending)}
              winConditionSummary={buildWinConditionSummary(deck.winConditions)}
              bracketOverride={statedBracket(deck)}
              // No onSetBracketOverride: the target is the owner's call, so the
              // pillar renders as a read-only statement of where the deck sits.
            />
          ) : undefined
        }
        engineSlot={
          deck.synergyAnalysis &&
          (deck.synergyAnalysis.warnings.length > 0 || deck.synergyAnalysis.axes.length > 0) ? (
            <EnginePanel
              analysis={deck.synergyAnalysis}
              winCategory={deck.winConditions?.primary?.category}
              showSuggestions={false}
              axisSummaries={axisSummaries}
              allCards={deckCards}
            />
          ) : undefined
        }
        winConditionSlot={
          deck.winConditions && hasWinContent(deck.winConditions, deck.winConTags) ? (
            <WinConditionPanel
              analysis={deck.winConditions}
              library={deckLibrary}
              winConTags={deck.winConTags}
            />
          ) : undefined
        }
        combosSlot={
          combosEnabled ? (
            <DeckCombosPanel
              deckId={deck.id}
              deckOracleIds={deckOracleIds}
              mainboardOracleIds={mainboardOracleIds}
              format={deck.format}
              colorIdentity={comboColorIdentity}
            />
          ) : undefined
        }
      />

      {/* Copy acts on the whole deck, never the filtered view — a search that
          hides every row must not hide the way to take the deck. Only a
          genuinely cardless deck hides it (nothing to copy). Export isn't
          repeated here: DeckDisplay's own toolbar carries it at every width
          (a button ≥641px, its overflow menu below). */}
      {(mainboardCount > 0 || data.sideboard.length > 0) && (
        <CopyDeckButton
          data={data}
          variant="block"
          slug={publicMeta?.slug}
          official={publicMeta?.official}
        />
      )}

      {publicMeta && reportOpen && (
        <ReportDialog
          kind="deck"
          targetId={publicMeta.deckId}
          onClose={() => setReportOpen(false)}
        />
      )}
    </div>
  );
}
