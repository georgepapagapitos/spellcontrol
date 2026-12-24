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
 * Fill the price cache's gaps from the printing. It never replaces a stored
 * figure: how old the looked-up one is isn't known, and a refresh owns that.
 */
export function keepPrintingPrice({ card, finish }: PickedPrinting): void {
  const usd = printingPrice(card.prices, finish, 'USD');
  const eur = printingPrice(card.prices, finish, 'EUR');
  if (!card.id || !(usd > 0 || eur > 0)) return;
  const have = getPrice(card.id, finish);
  const key = priceKey(card.id, finish);
  if (!have)
    setPrices({ [key]: { usd, pricedAt: Date.now(), ...(eur > 0 ? { eur } : undefined) } });
  else if (have.eur === undefined && eur > 0)
    setPrices({ [key]: { ...have, eur, eurAt: Date.now() } });
}

/**
 * The edited cards, priced for the finish that was picked. An edit fills a
 * missing finish with another finish's figure, and saving that would write it
 * into this finish's cache entry, for every other copy to show: a foil switched
 * to non-foil with the lookup down put 40 dollars on a 2 dollar card. A finish
 * the printing has no figure for carries none.
 */
export function settlePickedPrice(cards: EnrichedCard[], picked: PickedPrinting): EnrichedCard[] {
  keepPrintingPrice(picked);
  const { card, finish } = picked;
  const usd = printingPrice(card.prices, finish, 'USD'); // usd: a saved card's price
  return cards.map((c) =>
    c.scryfallId !== card.id || c.finish !== finish || c.proxy || holdsPriceOverride(c)
      ? c
      : { ...c, purchasePrice: usd, pricedAt: usd > 0 ? c.pricedAt : undefined }
  );
}
