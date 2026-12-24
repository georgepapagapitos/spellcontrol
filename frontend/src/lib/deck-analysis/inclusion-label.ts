/**
 * EDHREC inclusion % is a popularity signal, not a quality verdict. A
 * generated deck legitimately contains cards with zero or missing inclusion —
 * combo pieces, Scryfall role-fills, collection substitutions, off-meta
 * synergy picks — chosen for their text or role, not their play-rate. `0`,
 * `undefined`, and `null` all mean the exact same thing ("no play-rate
 * evidence") and must render identically everywhere in the app: never a bare
 * "0%" / "In 0% of decks" (reads as "this card sucks" or "the generator
 * glitched"), always the calm "Off-meta" treatment.
 */
export type InclusionLabel =
  { kind: 'pct'; pct: number; label: string } | { kind: 'offmeta'; label: string };

/** Reason-less surfaces (no why-pipeline) attach this as the Off-meta chip's
 *  tooltip/title so the "off-meta" verdict never reads as an unexplained gap. */
export const OFFMETA_TOOLTIP =
  'Not commonly played with this commander. Chosen for its text and role, not its play-rate.';

export function classifyInclusion(inclusion: number | null | undefined): InclusionLabel {
  const pct = typeof inclusion === 'number' ? Math.round(inclusion) : 0;
  if (pct < 1) return { kind: 'offmeta', label: 'Off-meta' };
  return { kind: 'pct', pct, label: `In ${pct}% of decks` };
}

/**
 * A cut or misfit reason's play-rate sentence. The analysis writes 0 for a card
 * the commander's EDHREC page doesn't list, which is not a measured rate, so it
 * never reads "0%". `undefined`: nothing to compare (no page, or not read yet).
 */
export function playRateReason(inclusion: number | undefined): string {
  if (inclusion === undefined) return 'No play rate to compare';
  if (inclusion === 0) return "Not on this commander's EDHREC page";
  if (inclusion < 1) return 'Played in under 1% of decklists';
  return `Played in ${Math.round(inclusion)}% of decklists`;
}

/** A category label, unless the card isn't on the page: then that is the reason. */
export function offPageOr(inclusion: number | null | undefined, label: string): string {
  return inclusion === 0 ? playRateReason(0) : label;
}

/**
 * Inclusion-% → a hue, so a glance reads "how-staple is this". A real
 * percentage is never rendered below 1% (see `classifyInclusion` — 0/missing
 * render as the calm "Off-meta" chip instead), so this ramp never needs to
 * speak for "no signal": every value it colors is a genuine, if low, signal —
 * a "deep cut", not an error. Red is reserved exclusively for the Cut verdict
 * tone, so the ramp never touches it:
 *
 *   1–50%   → amber→yellow (35–60)  from a spicy low-end pick to ordinary
 *   ≥50%    → yellow→green (60–120) staple ramp (unchanged from the old scale)
 *
 * Pure + exported for unit tests.
 */
export function inclusionColor(pct: number): string {
  const p = Math.max(0, Math.min(100, pct));
  const hue = p < 50 ? 35 + ((p - 1) / 49) * 25 : (p / 100) * 120;
  return `hsl(${Math.round(hue)} 60% 45%)`;
}

/** How much of the ramp's hue the text form keeps; the rest is the theme's ink. */
export const INCLUSION_INK_HUE_SHARE = 40;

/**
 * The same ramp for the percentage as text. A 45%-lightness yellow is fine as
 * a meter fill but reads at 1.9:1 on a light page, so the text mixes the hue
 * toward `--text-primary`: darker on light themes, lighter on dark ones, AA on
 * every theme's grounds (themes-contrast.test.ts checks every percentage).
 */
export function inclusionInk(pct: number): string {
  return `color-mix(in srgb, ${inclusionColor(pct)} ${INCLUSION_INK_HUE_SHARE}%, var(--text-primary))`;
}
