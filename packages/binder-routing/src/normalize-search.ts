/**
 * Shared name-normalizer for every card search surface — client and server.
 *
 * Card names are full of punctuation and accents that users don't type:
 * "Mr. House, President and CEO", "Urza's Saga", "Jötun Grunt", "Ratonhnhaké:ton".
 * Searching "mr house" should match "Mr. House"; "urzas saga" should match
 * "Urza's Saga"; "jotun" should match "Jötun". We fold both the query and the
 * candidate name into a comparable form so those punctuation/diacritic/spacing
 * differences stop causing misses.
 *
 * Folding rules:
 *  - NFD decompose + strip combining marks, so "ö" -> "o", "é" -> "e".
 *  - lowercase.
 *  - drop apostrophes outright so possessives collapse ("Urza's" -> "urzas",
 *    matching a typed "urzas"). Straight AND curly — mobile keyboards emit the
 *    curly one, so folding only the straight form silently misses those queries.
 *  - turn every other run of characters that are not letters or numbers
 *    (periods, commas, dashes, colons, the "//" DFC separator, emoji,
 *    whitespace) into a single space. Letters and numbers of any script stay:
 *    stripping them made "稲妻" or "Молния" an empty query, which matched
 *    every card, and three Japanese flavor names an empty key (E1197).
 *  - trim.
 *
 * Fold-only: it never mutates stored names, it's purely for comparison. Keep it
 * cheap — it runs per-card per-keystroke on collections of thousands of cards.
 */
export function normalizeForSearch(text: string): string {
  return foldDiacritics(text)
    .toLowerCase()
    .replace(/['’]/g, '') // drop straight + curly apostrophes ("Urza's" -> "urzas")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ') // punctuation / symbols / whitespace -> one space
    .trim();
}

/**
 * "Éowyn" -> "Eowyn": NFD decompose and strip the combining marks. Shared by
 * search, the name sort and the A to Z name sections, so an accented name is
 * found, ordered and filed under its plain letter. All-ASCII text (nearly every
 * card) returns as is, without the normalize pass.
 */
export function foldDiacritics(text: string): string {
  if (!/[\u0080-\uffff]/.test(text)) return text;
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

/**
 * Punctuation-agnostic substring match of a search query against a card name.
 * An empty (or whitespace/punctuation-only) query matches everything, mirroring
 * the "no filter" behavior the call sites already guard for.
 *
 * For hot loops, prefer pre-normalizing the query once and comparing against
 * `normalizeForSearch(name)` directly rather than calling this per row.
 */
export function matchesSearch(name: string, query: string): boolean {
  return normalizeForSearch(name).includes(normalizeForSearch(query));
}
