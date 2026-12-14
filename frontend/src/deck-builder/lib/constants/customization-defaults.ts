/**
 * The 99-card build's deck size and lands, as the builder's defaults hold them
 * (`defaultCustomization` in deck-builder/store, which a test keeps in step
 * with these). A leaf, so code that only needs the numbers (the format-owned
 * settings a Regenerate reads on the decks index) doesn't load the store and,
 * through it, the generator.
 */
export const DEFAULT_DECK_FORMAT = 99;
export const DEFAULT_LAND_COUNT = 37;
export const DEFAULT_NONBASIC_LAND_COUNT = 15;
