/**
 * Where a commander profile's evidence comes from and how it is quoted. The
 * detectors in commanderProfile.ts match normalized oracle text (the card's
 * name as "~", lowercased, line breaks folded into spaces); this module finds
 * the matched span and maps it back onto the card's own words for display.
 */
import type { ScryfallCard } from '@/deck-builder/types';

/**
 * The names oracle text uses for the card besides its full name: the part before
 * the comma ("Gonti" for "Gonti, Night Minister"), or for a name with no comma the
 * part before " the " / " of " ("Radagast" for "Radagast the Brown"), which is how
 * "Whenever Radagast or another nontoken creature you control enters" is written.
 */
function shortNames(name: string): string[] {
  if (name.includes(',')) return [name.split(',')[0].trim()];
  const m = /^([A-Z][\w'-]+(?: [A-Z][\w'-]+)?) (?:the|of) /.exec(name);
  return m && m[1].length >= 4 ? [m[1]] : [];
}

/** The names a card's text uses for itself, longest first (each becomes "~"). */
export function selfNames(card: ScryfallCard): string[] {
  const names = new Set<string>();
  for (const name of [card.name, ...(card.card_faces ?? []).map((f) => f.name)]) {
    if (!name) continue;
    names.add(name);
    for (const n of shortNames(name)) names.add(n);
  }
  return [...names].filter((n) => n.length >= 3).sort((a, b) => b.length - a.length);
}

/** Where a match sits in the normalized text: [start, end). */
type Span = { start: number; end: number };

/** The matched phrase of a pattern that spans clauses. */
export function findAcross(text: string, pattern: RegExp): Span | null {
  const m = pattern.exec(text);
  return m ? { start: m.index, end: m.index + m[0].length } : null;
}

/** The first clause (split on . • ; and line breaks) matching the pattern. */
export function findEvidence(text: string, pattern: RegExp): Span | null {
  for (const m of text.matchAll(/[^.\n•;]+/g)) {
    const c = m[0].trim();
    if (!c || !pattern.test(c)) continue;
    const start = m.index + m[0].indexOf(c);
    return { start, end: start + c.length };
  }
  return null;
}

/**
 * One line of oracle text as the player reads it (`display`: real name, real
 * case, reminder text dropped) beside the normalized form the detectors match
 * (`norm`: name as "~", lowercased), with each `norm` character's source range
 * in `display`.
 */
interface OracleLine {
  display: string;
  norm: string;
  from: number[];
  to: number[];
}

export function oracleLines(card: ScryfallCard): OracleLine[] {
  const names = selfNames(card);
  const raw = [card.oracle_text, ...(card.card_faces ?? []).map((f) => f.oracle_text)]
    .filter(Boolean)
    .join('\n');
  const lines: OracleLine[] = [];
  for (const line of raw.split('\n')) {
    const display = line
      .replace(/\([^)]*\)/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    let norm = '';
    const from: number[] = [];
    const to: number[] = [];
    for (let i = 0; i < display.length;) {
      const name = names.find((n) => display.startsWith(n, i));
      const width = name ? name.length : 1;
      const out = name ? '~' : display[i].toLowerCase();
      for (const ch of out) {
        norm += ch;
        from.push(i);
        to.push(i + width);
      }
      i += width;
    }
    if (norm) lines.push({ display, norm, from, to });
  }
  return lines;
}

/** Capitalized and capped at 160 characters, for the profile card. */
function forDisplay(t: string): string {
  const capped = t.length > 160 ? t.slice(0, 157) + '…' : t;
  return capped.charAt(0).toUpperCase() + capped.slice(1);
}

/**
 * The evidence a detector matched, in the card's own words. The detectors run
 * on normalized text (the card's name as "~", lowercased, line breaks folded
 * into spaces), which is right for matching and wrong to show: it quoted
 * "~ deals 2 damage" and ran a keyword line into the next ability. This maps
 * the matched span back onto the oracle lines it came from. A span that
 * crosses a line break keeps the one line the pattern matches on its own;
 * one that needs both lines shows each, as separate sentences.
 */
export function displayEvidence(
  text: string,
  span: Span,
  lines: OracleLine[],
  pattern: RegExp,
  name: string
): string {
  // `text` is every line's `norm` joined with a space (a newline between
  // partner cards). When it isn't, show the normalized clause with the name
  // put back rather than mis-quote the card.
  const normalized = () => forDisplay(text.slice(span.start, span.end).replace(/~/g, name));
  const joined = lines.map((l) => l.norm).join(' ');
  if (joined !== text.replace(/\n/g, ' ')) return normalized();

  const pieces: { display: string; norm: string }[] = [];
  let offset = 0;
  for (const line of lines) {
    const lineEnd = offset + line.norm.length;
    const s = Math.max(span.start, offset);
    const e = Math.min(span.end, lineEnd);
    if (s < e) {
      const a = s - offset;
      const b = e - offset;
      pieces.push({
        display: line.display.slice(line.from[a], line.to[b - 1]).trim(),
        norm: line.norm.slice(a, b).trim(),
      });
    }
    offset = lineEnd + 1;
  }
  if (pieces.length === 0) return normalized();
  const own = pieces.length > 1 ? pieces.find((p) => pattern.test(p.norm)) : pieces[0];
  if (own) return forDisplay(own.display);
  return forDisplay(
    pieces
      .map((p) => forDisplay(p.display))
      .map((d, i, all) => (i < all.length - 1 && !/[.:;,!?]$/.test(d) ? `${d}.` : d))
      .join(' ')
  );
}
