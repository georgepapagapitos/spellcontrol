/**
 * What an official precon is credited to in place of a person: its product
 * line and release year (style-guide/social.md § Official precons). The house
 * account lists the precons, but Wizards made them, so no surface names the
 * account as their builder and none invents a "Wizards of the Coast" user.
 *
 * Mirrors frontend/src/lib/social/official-source.ts, which words the same
 * line for the tile, the public page and a copy's lineage.
 */
export interface OfficialSource {
  /** The printed product line ("Commander 2021"), null until the seed job has
   *  stamped it on this deck (precons/seed.ts names every stored precon on
   *  its first run after a deploy). */
  setName: string | null;
  /** Release year, from the stamped release date, else the publication date
   *  (a precon is published dated by its release, precons/seed.ts). */
  year: number | null;
}

/** Where every "Official precon" line links: the precons shelf, not the account. */
export const PRECONS_SHELF_PATH = '/decks/discover?source=precons';

export function officialSource(
  sourceProduct: { setName?: string; releaseDate?: string } | undefined,
  publishedAt: number | null
): OfficialSource {
  const fromDate = /^(\d{4})-/.exec(sourceProduct?.releaseDate ?? '')?.[1];
  const year = fromDate
    ? Number(fromDate)
    : publishedAt != null && Number.isFinite(publishedAt)
      ? new Date(publishedAt).getUTCFullYear()
      : null;
  return { setName: sourceProduct?.setName ?? null, year };
}

/**
 * "Official precon · Commander 2021", "Official precon · Duskmourn: House of
 * Horror Commander · 2024", or "Official precon · 2021" before the set name is
 * stamped. The year is left off when the set name already carries it, so
 * Commander 2021 doesn't read "Commander 2021 · 2021".
 */
export function officialSourceLine({ setName, year }: OfficialSource): string {
  const parts = ['Official precon'];
  if (setName) parts.push(setName);
  if (year != null && !(setName ?? '').includes(String(year))) parts.push(String(year));
  return parts.join(' · ');
}
