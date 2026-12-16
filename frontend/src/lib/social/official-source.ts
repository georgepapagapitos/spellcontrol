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
export function officialSourceLine(source: OfficialSource): string {
  // The house separator (src/test/meta-separator-wraps-with-next.test.ts): a
  // wrap breaks before the dot and keeps it with the item it introduces.
  return officialSourceParts(source).join(' ·\u00A0');
}

/**
 * The credit's facts, for a caller that joins them itself with
 * `SeparatedList` (so a wrap inside the credit never opens a line with a
 * dot): ["Official precon", "Commander 2021"], or with the year when the set
 * name doesn't carry it.
 */
export function officialSourceParts({ setName, year }: OfficialSource): string[] {
  const parts = ['Official precon'];
  if (setName) parts.push(setName);
  if (year != null && !(setName ?? '').includes(String(year))) parts.push(String(year));
  return parts;
}

/**
 * The credit's accessible name when it links to the shelf: the visible text
 * whole, then where the link goes, so the name contains the label a sighted
 * voice user reads (WCAG 2.5.3): "Official precon · Commander 2021: view all
 * precons".
 */
export function officialSourceLabel(source: OfficialSource): string {
  return `${officialSourceLine(source).replace(/\u00A0/g, ' ')}: view all precons`;
}

/**
 * A copy in the viewer's OWN decks whose origin is an official precon. Only for
 * the owner's editor: the stamp and handle are the owner's own data, so a
 * public page trusts nothing but the server-verified `forkedFrom.official`
 * (backend shares/lineage.ts).
 */
export function isOfficialFork(forkedFrom: { ownerUsername: string; official?: true }): boolean {
  return forkedFrom.official === true || forkedFrom.ownerUsername === OFFICIAL_USERNAME;
}
