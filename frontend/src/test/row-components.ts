/**
 * Which row, tile and cell components render across the data variants
 * (`pages/catalog/data-variants.ts`, board E1165), and why the rest do not.
 *
 * `row-registry.test.ts` scans `src/` for every component named `…Row`,
 * `…Tile`, `…Cell` or `…Item` and fails on one that is in neither list, so a
 * new row cannot ship without someone deciding whether it renders user or
 * card data. `row-data-variants.test.tsx` renders every COVERED entry across
 * the variants. Keys are `<file under src>#<Component>`.
 *
 * Covering a row: add a renderer for it in `row-data-variants.test.tsx`, move
 * its key from NOT_COVERED to COVERED, and if it renders on a page add it to
 * `pages/catalog/DataVariantSections.tsx` too.
 */

export const COVERED = [
  'components/shared/CardRow.tsx#CardRow',
  'components/shared/CardGridCell.tsx#CardGridCell',
  'components/home/PriceMoverRow.tsx#PriceMoverRow',
  'components/deck/SearchResultRow.tsx#SearchResultRow',
  'components/friends/FriendRow.tsx#FriendRow',
  'components/decks/DiscoverDeckTile.tsx#DiscoverDeckTile',
  'components/trade/RadarCardTile.tsx#RadarCardTile',
  'components/trade/TradeOfferCardTile.tsx#TradeOfferCardTile',
  'components/deck/DiffCardRow.tsx#DiffCardRow',
  'pages/sets/SetProgressRow.tsx#SetProgressRow',
] as const;

const INTERNAL =
  'internal to its page or panel, fed by that page’s store; covered when the page is audited';
const CONTROL = 'a control or settings row: its text is the app’s own copy, not user or card data';
const LAYOUT = 'a layout container with no data of its own';

/** Not rendered across the variants, each with its reason. Shrink, don't grow. */
export const NOT_COVERED: Record<string, string> = {
  // Exported data rows not rendered here, each for its own reason.
  'components/collection/CardListGridCell.tsx#CardListGridCell':
    'an adapter over CardGridCell (covered); what it adds (places, surplus, binder badges) comes from collection-store maps a fixture would have to rebuild',
  'components/browse/BrowseTile.tsx#BrowseTile':
    'an adapter over CardGridCell (covered) for a Scryfall browse item; its own text is one stat badge from browse-labels',
  'components/share/SharedCardTile.tsx#SharedCardTile':
    'an adapter over CardGridCell (covered) for a share projection; its own text is the fixed "spare" chip',
  'components/deck/DeckCardRow.tsx#DeckCardRow':
    'reads the owned-printing store (useOwnedPrintingImage) and takes a Coach Change; next to cover once a Change fixture exists',
  'components/deck/ComboRow.tsx#ComboRow':
    'needs the card-tag snapshot ready (useCardTagsReady) and an EDHREC combo match; covered by its own suite',
  'components/deck/CommanderSummaryRow.tsx#CommanderSummaryRow':
    'needs the card carousel provider (useCardCarousel) from the deck page',
  'components/play/horde/HordeTile.tsx#HordeTile':
    'renders the built-in horde catalog (names fixed at build time), not user or card data',
  'components/deck/SubScoreTile.tsx#SubScoreTile':
    'a 0 to 100 score and fixed band labels: no free-form data to vary',
  // Internal data rows: rendered only inside their page.
  'components/deck/DeckMainboardRow.tsx#DeckCardRow': INTERNAL,
  'components/decks/DeckLibrary.tsx#DeckLibraryTile': INTERNAL,
  'components/home/YourDecks.tsx#DeckTile': INTERNAL,
  'components/aggregates/TrendingRail.tsx#TrendingCommanderTile': INTERNAL,
  'components/aggregates/TrendingRail.tsx#TrendingDeckTile': INTERNAL,
  'components/share/SharedListView.tsx#ListRow': INTERNAL,
  'components/play/PlayHome.tsx#LiveGameRow': INTERNAL,
  'components/card/PlayedInSection.tsx#PlayRow': INTERNAL,
  'components/trade/TradeComposer.tsx#PickedRow': INTERNAL,
  'pages/FriendHubPage.tsx#HubRow': INTERNAL,
  'pages/FriendHubPage.tsx#WantCardTile': INTERNAL,
  'pages/PodHubPage.tsx#PodLeaderboardRow': INTERNAL,
  'pages/SetsPage.tsx#SetListRow': INTERNAL,
  'pages/SetsPage.tsx#SetTile': INTERNAL,
  'pages/DeckComparePage.tsx#CompareRow': INTERNAL,
  'pages/cube/CubeCardPickerSheet.tsx#CubePickerRow': INTERNAL,
  'pages/cube/CubePullList.tsx#CubePullRowItem': INTERNAL,
  'pages/cube/CubeHealthPanel.tsx#HealthRowItem': INTERNAL,
  'pages/cube/CubeCommanders.tsx#IdentityRow': INTERNAL,
  'pages/cube/CubeDraftabilityPanel.tsx#PairRow': INTERNAL,
  'pages/cube/CubeBuildPage.tsx#PoolFilterRow': INTERNAL,
  'pages/ProxySheetPage.tsx#ScreenTile': INTERNAL,
  'components/binder/BinderCardEditor.tsx#SortableCardRow': INTERNAL,
  'components/binder/BinderDriftBanner.tsx#QueueRow': INTERNAL,
  'components/collection/StatsBar.tsx#BreakdownRow': INTERNAL,
  'components/collection/StatsBar.tsx#InsightRow': INTERNAL,
  'components/deck/NewArrivalsSheet.tsx#ArrivalRowItem': INTERNAL,
  'components/deck/UpgradePlanSheet.tsx#LeftOutItem': INTERNAL,
  'components/deck/DeckAnalysisPanel.tsx#SuggestionRow': INTERNAL,
  'components/deck/EnginePanel.tsx#SuggestionTile': INTERNAL,
  'components/deck/DeckCastability.tsx#CastabilityItem': INTERNAL,
  'components/deck/BracketBreakdown.tsx#SoftScoreRow': INTERNAL,
  'components/deck/WinConditionPanel.tsx#WinConEvidenceItem': INTERNAL,
  'components/deck/WinConditionPanel.tsx#WinConRow': INTERNAL,
  'components/deck/DeckPrintList.tsx#PrintRow': INTERNAL,
  'components/deck/DeckSinceStrip.tsx#MetricRow': INTERNAL,
  'components/import/ProductSearchPanel.tsx#ProductResultRow': INTERNAL,
  'components/import/UploadPanel.tsx#UnresolvedNameRow': INTERNAL,
  'components/scanner/ScannerQueueSheet.tsx#ScanRow': INTERNAL,
  'components/social/PodRule0Notes.tsx#RuleZeroRow': INTERNAL,
  'components/shared/CopyPlaces.tsx#PlaceRow': INTERNAL,
  'components/shared/Legend.tsx#SlotItem': INTERNAL,
  'components/play/OnlineGameView.tsx#OpponentTile': INTERNAL,
  'components/play/OnlineGameView.tsx#CmdDmgRow': INTERNAL,
  'components/play/DeckPickerDialog.tsx#StarterRow': INTERNAL,
  'playtest/components/ZonePile.tsx#CommanderTile': INTERNAL,
  'playtest/components/OpponentBoardModal.tsx#BattlefieldTile': INTERNAL,
  'playtest/components/OpponentBoardModal.tsx#ZoneTile': INTERNAL,
  'playtest/components/LifeAdjustPanel.tsx#CmdRow': INTERNAL,
  'components/admin/AdminPanel.tsx#SpendTile': INTERNAL,
  // Controls and settings: the row's words are the app's.
  'components/settings/SettingsRow.tsx#SettingsRow': CONTROL,
  'components/shared/form.tsx#SwitchRow': CONTROL,
  'components/shared/FilterChipsRow.tsx#FilterChipsRow': CONTROL,
  'components/search/FilterFieldEditor.tsx#BinderRow': CONTROL,
  'components/search/FilterFieldEditor.tsx#DialogRow': CONTROL,
  'components/search/FilterFieldEditor.tsx#ScryfallQueryRow': CONTROL,
  'components/search/FilterGroupEditor.tsx#ManaValueRow': CONTROL,
  'components/search/SortEditor.tsx#SortRow': CONTROL,
  'components/deck/DeckSizePrompt.tsx#OptionRow': CONTROL,
  'components/deck/IdeaSearchBox.tsx#OptionRow': CONTROL,
  'components/profile/AvatarPickerSheet.tsx#AvatarOptionTile': CONTROL,
  'components/play/SeatMenu.tsx#CounterRow': CONTROL,
  'components/play/VoiceLinkRow.tsx#VoiceLinkRow': CONTROL,
  'components/play/LayoutEditor.tsx#EditorCell': CONTROL,
  'components/rules/RulesReference.tsx#RuleRow': CONTROL,
  'components/overlays/ToastViewport.tsx#ToastItem': CONTROL,
  'playtest/components/TableSettingsSheet.tsx#SwatchRow': CONTROL,
  // Layout only.
  'components/shared/SwipeRow.tsx#SwipeRow': LAYOUT,
  'components/home/DiscoverRow.tsx#DiscoverRow': LAYOUT,
};
