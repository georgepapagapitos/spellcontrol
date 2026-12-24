/**
 * Scryfall price figures in ONE currency. A figure is never borrowed from the
 * other currency: the app prints the sign of the currency it asked for, so a
 * borrowed dollar figure would read as euros.
 */
import type { ScryfallCard } from '@/deck-builder/types';
import { getCardPrice } from '@/deck-builder/services/scryfall/client';
import type { Finish } from '@/types/index';
import type { Currency } from './currency';

/**
 * The printing's own figure for exactly this finish, or 0 when Scryfall has
 * none. Scryfall has no etched euro figure: an etched copy reads the foil one,
 * as `pickEurForFinish` does on the server.
 */
// Both figures here follow the same currency the caller names.
export function printingPrice(
  prices: ScryfallCard['prices'] | null | undefined,
  finish: Finish,
  currency: Currency
): number {
  const raw =
    currency === 'EUR'
      ? finish === 'nonfoil'
        ? prices?.eur
        : prices?.eur_foil
      : finish === 'foil'
        ? prices?.usd_foil // usd: the USD branch
        : finish === 'etched'
          ? prices?.usd_etched // usd: the USD branch
          : prices?.usd; // usd: the USD branch
  return raw ? Number(raw) || 0 : 0;
}

/** `getCardPrice` without its fallback to the other currency. */
export function getOwnPrice(card: ScryfallCard, currency: Currency): string | null {
  const p = card.prices;
  const own =
    currency === 'EUR'
      ? { eur: p?.eur, eur_foil: p?.eur_foil }
      : { usd: p?.usd, usd_foil: p?.usd_foil, usd_etched: p?.usd_etched }; // usd: the USD branch
  return getCardPrice({ ...card, prices: own }, currency);
}
