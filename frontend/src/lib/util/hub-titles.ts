/** Route→label map for the app's primary hub destinations. Sub-routes (e.g.
 * `/decks/:id`) inherit their hub's title until/unless they set a more
 * specific one of their own — a strict improvement over the boot-time title
 * that stuck across every navigation before this existed. */
const HUB_TITLES: Record<string, string> = {
  home: 'Home',
  collection: 'Collection',
  decks: 'Decks',
  play: 'Play',
  you: 'You',
  friends: 'Social',
  trades: 'Trades',
  pods: 'Pods',
  search: 'Search',
  rules: 'Rules',
  daily: 'Daily',
  tags: 'Tags',
  admin: 'Admin',
};

export function hubTitle(pathname: string): string | undefined {
  return HUB_TITLES[pathname.split('/')[1] ?? ''];
}
