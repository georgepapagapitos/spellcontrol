// Which cards the `tutor` tag keeps. Scryfall's `otag:tutor` reads a card's
// reminder text as part of its rules, so every Partner with card lands in it:
// "When this creature enters, target player may put Alisaie Leveilleur into
// their hand from their library". That reminder fetches one fixed card, the
// partner, so it is not the "find the card you need" a tutor is counted for
// (the bracket's tutor signal, the TU badge, Bracket Fit's tutor cuts).
//
// The rule: drop a card when its library search lives only in reminder text
// that names what it fetches. Reminder text that SEARCHES a library for a
// described card still counts, because there the keyword is the tutor:
// Transmute, landcycling, Transfigure, a Lander token. Rules text outside
// parentheses always counts.

/** Rules text of every face, one line per face. */
export function oracleTextOf(card) {
  const faces = Array.isArray(card?.card_faces) ? card.card_faces : [];
  const texts = [card?.oracle_text, ...faces.map((f) => f?.oracle_text)].filter(
    (t) => typeof t === 'string' && t.length > 0
  );
  return [...new Set(texts)].join('\n');
}

const LIBRARY = String.raw`librar(?:y|ies)`;
// "Search your library for …", "searches their library", "search target
// player's library".
const SEARCH = new RegExp(String.raw`\bsearch(?:es|ing)?\b[^.]*\b${LIBRARY}\b`, 'i');
// "Put Alisaie into their hand from their library", "return … from your
// library to the battlefield", "from your library onto the battlefield".
const TAKE = new RegExp(
  String.raw`\b(?:put|puts|return|returns)\b[^.]*\bfrom\b[^.]*\b${LIBRARY}\b|\bfrom\b[^.]*\b${LIBRARY}\b[^.]*\b(?:into|onto|to)\b[^.]*\b(?:hand|battlefield)\b`,
  'i'
);

const takesFromLibrary = (text) => SEARCH.test(text) || TAKE.test(text);

/** Text with every parenthesized reminder removed, except reminders that search a library. */
function textThatCanTutor(text) {
  return text.replace(/\([^)]*\)/g, (reminder) => (SEARCH.test(reminder) ? reminder : ' '));
}

// Oracle prints Partner with bare on some cards (Frodo, Adventurous Hobbit;
// Rowan Kenrith), with no reminder at all, and Scryfall still tags them tutor.
// The omitted reminder is the same named-card fetch as above, so the line
// stands in for it.
const PARTNER_WITH = /^Partner with\b/im;

/**
 * True when the card takes a card from a library only through reminder text
 * that names the card it fetches (Partner with). A card with no oracle text
 * to read is never dropped.
 */
export function isReminderOnlyTutor(card) {
  const text = oracleTextOf(card);
  if (!text || !(takesFromLibrary(text) || PARTNER_WITH.test(text))) return false;
  return !takesFromLibrary(textThatCanTutor(text));
}

/** The names a tag keeps, from the card objects a Scryfall search returns. */
export function keptTagNames(tag, cards) {
  return cards
    .filter((card) => tag !== 'tutor' || !isReminderOnlyTutor(card))
    .map((card) => card.name);
}
