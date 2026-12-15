/**
 * The credit an official Commander precon carries in place of a person: its
 * product line and release year (style-guide/social.md § Official precons).
 * The house account lists the precons, but Wizards made them, so the tile,
 * the public page and a copy's lineage line name the product and link to the
 * precons shelf, never to the account's profile.
 *
 * Mirrors backend/src/precons/official-source.ts, which words the crawler body
 * and the link preview the same way.
 */
export interface OfficialSource {
  /** The printed product line ("Commander 2021"), null until the nightly seed
   *  job has stamped it on the deck. */
  setName: string | null;
  year: number | null;
}

/** Where every official-source line links: the precons shelf. */
export const PRECONS_SHELF_PATH = '/decks/discover?source=precons';

/**
 * The house account's handle. It is reserved (backend RESERVED_IDENTIFIERS), so
 * a copy stamped before `forkedFrom.official` existed is still known as a precon
 * copy by its origin's owner.
 */
const OFFICIAL_USERNAME = 'spellcontrol';

export function officialSource(
  sourceProduct: { setName?: string; releaseDate?: string } | undefined,
  publishedAt: number | null | undefined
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
 * Horror Commander · 2024", or "Official precon · 2021" while the set name is
 * still unstamped. The year is dropped when the set name already carries it.
 */
export function officialSourceLine({ setName, year }: OfficialSource): string {
  const parts = ['Official precon'];
  if (setName) parts.push(setName);
  if (year != null && !(setName ?? '').includes(String(year))) parts.push(String(year));
  return parts.join(' · ');
}

/**
 * The same credit for an accessible name, which reads `·` poorly. It starts
 * with the visible text's first words so a voice command still finds it:
 * "Official precon from Commander 2021: view all precons".
 */
export function officialSourceLabel({ setName, year }: OfficialSource): string {
  const showYear = year != null && !(setName ?? '').includes(String(year));
  const from = setName ? ` from ${setName}` : '';
  return `Official precon${from}${showYear ? `, ${year}` : ''}: view all precons`;
}

/** A copy whose origin is an official precon. */
export function isOfficialFork(forkedFrom: { ownerUsername: string; official?: true }): boolean {
  return forkedFrom.official === true || forkedFrom.ownerUsername === OFFICIAL_USERNAME;
}
