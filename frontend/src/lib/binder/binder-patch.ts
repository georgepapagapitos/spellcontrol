import type { BinderDef, BinderInput } from '@/types/index';

/**
 * The fields of `after` that differ from the form as it was filled. Saving only
 * these leaves whatever changed elsewhere meanwhile (another device, an action
 * behind the editor) as it is. Each key is compared whole, so the rules are one
 * field. `position` is never the editor's to write.
 */
export function changedFields(before: Partial<BinderInput>, after: BinderInput) {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]) as Set<keyof BinderInput>;
  keys.delete('position');
  return Object.fromEntries(
    [...keys]
      .filter((key) => JSON.stringify(after[key]) !== JSON.stringify(before[key]))
      .map((key) => [key, after[key]])
  ) as Partial<BinderInput>;
}

/** What a binder holds that its editor has no field for: pins, removals, manual order, cover. */
export function keptCards(binder: BinderDef) {
  const { pinnedCopyIds, pinnedKeys, excludedCopyIds, excludedKeys, manualOrder, manualKeys } =
    binder;
  const { coverScryfallId } = binder;
  return {
    pinnedCopyIds,
    pinnedKeys,
    excludedCopyIds,
    excludedKeys,
    manualOrder,
    manualKeys,
    coverScryfallId,
  };
}
