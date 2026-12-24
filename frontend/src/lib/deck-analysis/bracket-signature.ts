/** Signature segment for "the combo match hadn't answered": not the same as no combos. */
export const COMBOS_UNCHECKED = '?';

/** Signature suffixes for a run made without the tag snapshot: an in-deck combo,
 *  or a one-away one Bracket Fit would read, couldn't be checked. */
export const TAGS_UNCHECKED_SUFFIX = '#combos-unchecked';
export const ADDS_UNCHECKED_SUFFIX = '#adds-unchecked';

/**
 * True when a deck's grade/bracket signature says its Estimate was made before
 * the combo match answered, so it is only a floor (a combo can raise it, never
 * lower it). The combo segment is second to last (only the target follows it),
 * and no card or commander name contains '|'. Shared by the deck page's hook
 * and every readout that shows a synced `bracketEstimation` off that page.
 */
export function signatureMissesCombos(signature: string | null | undefined): boolean {
  return (
    !!signature?.endsWith(TAGS_UNCHECKED_SUFFIX) ||
    signature?.split('|').at(-2) === COMBOS_UNCHECKED
  );
}
