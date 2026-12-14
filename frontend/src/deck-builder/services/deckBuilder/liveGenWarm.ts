// Cache warm-up for the live harness (deckGenerator.live.test.ts,
// LIVE_GEN_WARM=1 with LIVE_GEN_HTTP_CACHE=<dir>), E1141 slice 2.
//
// Fetches, through the app's own clients, what a row's build reads by name:
// the commander (and partner), its EDHREC pages at every budget and bracket
// variant the build or the harness may ask for, its theme pages and their
// average decks, its combos, and every card on those pages plus the row's own
// card lists, resolved in /cards/collection batches. The harness's fetch stub
// records each answer, and liveGenFrozenCards.ts keeps every card per name, so
// a build later resolves those cards from disk however it batches them.
//
// What it cannot reach: the Scryfall searches a build composes as it goes
// (fills, cheapest printings, PDH's whole pool). Those are recorded the first
// time a build asks, so a matrix row's second run replays them too.
import type {
  BudgetOption,
  Customization,
  EDHRECCommanderData,
  ThemeResult,
} from '@/deck-builder/types';
import { getCardByName, getCardsByNames } from '@/deck-builder/services/scryfall/client';
import {
  fetchCommanderCombos,
  fetchCommanderData,
  fetchCommanderThemeData,
  fetchPartnerCommanderData,
  fetchPartnerThemeData,
} from '@/deck-builder/services/edhrec/client';
import { loadThemePages } from './deckGeneration/themeFidelityData';

export interface WarmRequest {
  commanderName: string;
  partnerName?: string;
  themes: Array<{ name: string; slug: string }>;
  overrides: Partial<Customization>;
}

export interface WarmResult {
  pages: number;
  pageFailures: number;
  cards: number;
  resolved: number;
}

/** The row's own card lists: must-includes, bans, locks, seeds, temp lists. */
function rowCards(cz: Partial<Customization>): string[] {
  return [
    ...(cz.mustIncludeCards ?? []),
    ...(cz.bannedCards ?? []),
    ...(cz.lockedCards ?? []),
    ...(cz.buildAroundCards ?? []),
    ...(cz.tempBannedCards ?? []),
    ...(cz.tempMustIncludeCards ?? []),
    ...(cz.banLists ?? []).flatMap((l) => l.cards),
  ];
}

export async function warmRow(req: WarmRequest): Promise<WarmResult> {
  const commander = await getCardByName(req.commanderName);
  const partner = req.partnerName ? await getCardByName(req.partnerName) : null;
  const cz = req.overrides;
  const names = new Set<string>(rowCards(cz));
  let pages = 0;
  let pageFailures = 0;
  // PDH builds from Scryfall searches, not EDHREC pages: nothing to read by name
  // beyond the row's own cards.
  if (cz.mtgFormat !== 'paupercommander') {
    const budget = cz.budgetOption && cz.budgetOption !== 'any' ? cz.budgetOption : undefined;
    const bracket =
      cz.targetBracket !== undefined && cz.targetBracket !== 'all' ? cz.targetBracket : undefined;
    const budgets = [
      ...new Set<BudgetOption | undefined>([
        undefined,
        budget,
        cz.deckBudget ? 'budget' : undefined,
      ]),
    ];
    const brackets = [...new Set([undefined, bracket])];
    const reads: Array<() => Promise<EDHRECCommanderData>> = [];
    for (const b of budgets) {
      for (const t of brackets) {
        reads.push(() =>
          partner
            ? fetchPartnerCommanderData(commander.name, partner.name, b, t)
            : fetchCommanderData(commander.name, b, t)
        );
        for (const theme of req.themes) {
          reads.push(() =>
            partner
              ? fetchPartnerThemeData(commander.name, partner.name, theme.slug, b, t)
              : fetchCommanderThemeData(commander.name, theme.slug, b, t)
          );
        }
      }
    }
    // One at a time: EDHREC starves into fallback piles under a burst.
    for (const read of reads) {
      try {
        const data = await read();
        pages++;
        for (const c of [...data.cardlists.allNonLand, ...data.cardlists.lands]) names.add(c.name);
      } catch {
        pageFailures++;
      }
    }
    const themes: ThemeResult[] = req.themes.map((t) => ({
      ...t,
      source: 'edhrec',
      isSelected: true,
    }));
    for (const t of brackets) {
      await loadThemePages({
        themes,
        commanderName: commander.name,
        partnerName: partner?.name,
        budgetOption: budget,
        targetBracket: t,
        withAverageDeck: true,
      });
    }
    await fetchCommanderCombos(commander.name);
    if (partner) await fetchCommanderCombos(partner.name);
  }
  const resolved = await getCardsByNames([...names]);
  return { pages, pageFailures, cards: names.size, resolved: resolved.size };
}
