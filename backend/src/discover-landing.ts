import { ORIGIN, type ShareLandingMeta } from './shares/og';

/**
 * Head tags and crawler-readable body for the public deck browser
 * (`/decks/discover`, E265). The page is the SPA and sets its title from React,
 * so a crawler that does not run JS would otherwise read the homepage
 * description over an empty root. Same shape as `bracket-landing.ts`.
 *
 * `?source=precons` is the same route, so it serves these tags too and its
 * canonical is the community view.
 */
export const DISCOVER_PATH = '/decks/discover';

export function discoverLandingMeta(): ShareLandingMeta {
  return {
    title: 'Discover public Magic: The Gathering decks',
    description:
      'Browse the decks players have published on SpellControl. Search by name or commander, filter by format, colors, bracket and budget, and sort by newest, most copied, most viewed or most liked.',
    url: `${ORIGIN}${DISCOVER_PATH}`,
    indexable: true,
    body: discoverLandingBody(),
  };
}

export function discoverLandingBody(): string {
  return (
    `<main style="position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0">` +
    `<h1>Discover public decks</h1>` +
    `<p>Decks other brewers have published on SpellControl. Search by name or commander, filter by format, colors, bracket and budget, and open any deck to see its list.</p>` +
    `<ul>` +
    `<li><a href="${DISCOVER_PATH}?source=precons">Commander precons</a></li>` +
    `<li><a href="${DISCOVER_PATH}/brewers">Brewers</a></li>` +
    `<li><a href="/bracket">Commander bracket checker</a></li>` +
    `</ul>` +
    `</main>`
  );
}
