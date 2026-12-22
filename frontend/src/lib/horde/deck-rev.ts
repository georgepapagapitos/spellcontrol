/**
 * What `HordeTable.deckRev` names. An online horde is rebuilt from its seed on
 * every device, so the rev has to pin the deck data (`HordeDeckDef.rev`) AND
 * how a seed deals it. A change to the deal gets a new suffix here: older app
 * versions then read the table as skew instead of dealing a different library,
 * and tables already stored keep dealing the way they started.
 */
const BUILDS = [
  // Current first: the one a new table is stamped with.
  { suffix: '.2', sharedCopies: false },
  // ponytail: tables stored before E-horde-size dealt repeated copies as one
  // shared object (see buildHordeLibrary). Delete this entry and `sharedCopies`
  // once no unfinished game stored before this shipped can still be opened.
  { suffix: '', sharedCopies: true },
] as const;

/** The `deckRev` a new online table is stamped with. */
export function tableDeckRev(deckDataRev: string): string {
  return deckDataRev + BUILDS[0].suffix;
}

/** How to deal a stored table, or undefined for a rev this version doesn't
 *  know (other deck data, or a newer deal). An explicit list, never an order. */
export function hordeBuildFor(deckDataRev: string, deckRev: string) {
  return BUILDS.find((build) => deckRev === deckDataRev + build.suffix);
}

export function knowsDeckRev(deckDataRev: string, deckRev: string): boolean {
  return hordeBuildFor(deckDataRev, deckRev) !== undefined;
}
