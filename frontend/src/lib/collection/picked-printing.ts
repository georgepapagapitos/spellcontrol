/**
 * What a printing looked up from Scryfall says about its price, kept when a
 * copy of it is added or picked in an edit (E1225). A saved row carries only a
 * dollar figure, so the euro one was thrown away here and the card read as
 * unpriced until a refresh.
 */
import type { ScryfallCard } from '@/deck-builder/types';
import type { EnrichedCard, Finish } from '@/types/index';
import { getPrice, holdsPriceOverride, priceKey, setPrices } from './card-prices';
import { printingPrice } from './printing-prices';

export interface PickedPrinting {
  card: ScryfallCard;
  finish: Finish;
}

/**
 * The printing's euro figure for a finish, falling back to another finish's as
 * the server's refresh does (`pickEurForFinish`); 0 when it has none.
 */
function euroFigure(card: ScryfallCard, finish: Finish): number {
  const order: Finish[] = finish === 'nonfoil' ? ['nonfoil', 'foil'] : ['foil', 'nonfoil'];
  for (const f of order) {
    const eur = printingPrice(card.prices, f, 'EUR');
    if (eur > 0) return eur;
  }
  return 0;
}

/**
 * Add the printing's euro figure to the price cache; call it once the saved rows
 * have seeded their dollars. It writes no dollar figure (a row does that, with
 * its own fallback between finishes) and replaces no stored one: how old a
 * looked-up figure is isn't known, and a refresh owns that.
 */
export function keepEuroPrice({ card, finish }: PickedPrinting): void {
  const eur = euroFigure(card, finish);
  if (!card.id || !(eur > 0)) return;
  const have = getPrice(card.id, finish);
  if (have?.eur !== undefined) return;
  // Beside a stored dollar figure the euro one takes its age: a later stamp
  // would pass for a newer row, and `seedCardPrices` would save it as dollars.
  const entry = have ? { ...have, eur } : { usd: 0, pricedAt: 0, eur, eurAt: Date.now() };
  setPrices({ [priceKey(card.id, finish)]: entry });
}

/**
 * The edited cards, minus a borrowed figure that would replace a stored one. An
 * edit fills a finish the printing has no dollar figure for with another
 * finish's, and saving that writes it over this finish's cache entry, for every
 * other copy to show: a foil switched to non-foil with the lookup down put 40
 * dollars on a 2 dollar card. With nothing stored, the borrowed figure stands.
 */
export function settlePickedPrice(cards: EnrichedCard[], picked: PickedPrinting): EnrichedCard[] {
  const { card, finish } = picked;
  if (printingPrice(card.prices, finish, 'USD') > 0) return cards; // usd: a saved card's price
  const stored = getPrice(card.id, finish);
  if (!(stored && stored.pricedAt !== 0 && stored.usd > 0)) return cards;
  return cards.map((c) =>
    c.scryfallId !== card.id || c.finish !== finish || c.proxy || holdsPriceOverride(c)
      ? c
      : { ...c, purchasePrice: 0, pricedAt: undefined }
  );
}
