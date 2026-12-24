/**
 * Shared money formatter (T35/UX-104).
 *
 * One `Intl.NumberFormat`-backed helper replacing the dozen-plus ad-hoc
 * `` `$${x.toFixed(2)}` `` snippets that had drifted across the app
 * (no thousands separators, inconsistent zero/unknown handling, a local
 * currency-aware `fmtMoney` in DeckDisplay, …). Always renders thousands
 * separators (`$12,482.50`), uses the en-US locale so output is stable
 * regardless of device locale (and matches the strings tests assert on).
 */

import { getCurrency } from './currency';

export interface FormatMoneyOptions {
  /**
   * ISO 4217 currency code. Defaults to the app-wide display currency
   * (Settings → Price currency). Pass explicitly only when the amount is
   * pinned to a currency regardless of the viewer's setting — e.g. shared-view
   * projections, whose server-stamped numbers are always USD.
   */
  currency?: string;
  /** Round to whole units and drop cents — `$12,482` (hero tallies). */
  wholeDollars?: boolean;
  /** Render exactly-zero as `—` instead of `$0.00` (unknown-price rows). */
  zeroAsDash?: boolean;
}

/**
 * `Intl.NumberFormat` construction is expensive and these run inside
 * virtualized rows, so instances are memoized per currency/fraction combo.
 */
const formatters = new Map<string, Intl.NumberFormat>();

function getFormatter(currency: string, wholeDollars: boolean): Intl.NumberFormat {
  const key = `${currency}|${wholeDollars ? '0' : '2'}`;
  let formatter = formatters.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      minimumFractionDigits: wholeDollars ? 0 : 2,
      maximumFractionDigits: wholeDollars ? 0 : 2,
    });
    formatters.set(key, formatter);
  }
  return formatter;
}

/**
 * Format a money amount.
 *
 * - `null` / `undefined` / `NaN` → `'—'` (price unknown)
 * - `0` → `'$0.00'`, or `'—'` with `zeroAsDash`
 * - otherwise → `'$1,234.56'` (or `'$1,234'` with `wholeDollars`),
 *   currency symbol per `opts.currency` (default USD).
 */
export function formatMoney(
  value: number | null | undefined,
  opts: FormatMoneyOptions = {}
): string {
  const { currency = getCurrency(), wholeDollars = false, zeroAsDash = false } = opts;
  if (value == null || Number.isNaN(value)) return '—';
  if (value === 0 && zeroAsDash) return '—';
  return getFormatter(currency, wholeDollars).format(value);
}

/**
 * A tally that reads in whole units once it is big enough to (`$840`), but
 * keeps its cents below 10 units so a small real amount never rounds to a
 * `$0` that reads as "worthless" (a $0.37 spare copy). For insight lines that
 * total cards; a headline figure keeps `wholeDollars` outright.
 */
export function formatMoneyTally(
  value: number,
  opts: Omit<FormatMoneyOptions, 'wholeDollars'> = {}
) {
  return formatMoney(value, { ...opts, wholeDollars: Math.abs(value) >= 10 });
}

/**
 * One card's price. A missing price is stored as 0 and reads "—", never 0.00; a
 * proxy really is worth 0.
 */
export function formatCardPrice(
  amount: number | null | undefined,
  card: { proxy?: boolean; priceCurrency?: string }
): string {
  return formatMoney(amount, { currency: card.priceCurrency, zeroAsDash: !card.proxy });
}

/** A total's footnote for the cards it leaves out: `3 without a price`. */
export function unpricedNote(count: number): string {
  return `${count.toLocaleString('en-US')} without a price`;
}
