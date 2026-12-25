/**
 * A drop supply (`./cost.ts`) with some units taken out and others put in as
 * certain, for the filters of `./drop-supply.ts`. Moves are recorded and the
 * requirements recounted, so trying every trade copies nothing.
 */

import type { DropSupply } from './cost';
import { ALL_MANA, type ManaCost, type ManaMask } from './types';

export type SupplyGroup = 'fixed' | 'early' | 'flex' | 'today';

const GROUPS: readonly SupplyGroup[] = ['fixed', 'early', 'flex', 'today'];

export function createFilteredSupply() {
  let from: DropSupply;
  const takenGroup: SupplyGroup[] = [];
  const takenIndex: number[] = [];
  const given: ManaMask[] = [];

  const reset = (supply: DropSupply): void => {
    from = supply;
    takenGroup.length = 0;
    takenIndex.length = 0;
    given.length = 0;
  };

  const isTaken = (group: SupplyGroup, index: number): boolean => {
    for (let i = 0; i < takenGroup.length; i++)
      if (takenGroup[i] === group && takenIndex[i] === index) return true;
    return false;
  };

  /** Take one unit out; false when the drops it would need are spent. */
  const take = (group: SupplyGroup, index: number): boolean => {
    if (isTaken(group, index)) return false;
    let chosen = group === 'fixed' ? 0 : 1;
    let early = group === 'early' ? 1 : 0;
    for (const g of takenGroup) {
      if (g !== 'fixed') chosen++;
      if (g === 'early') early++;
    }
    if (chosen > (from.cap ?? from.drops + 1) || early > from.drops) return false;
    takenGroup.push(group);
    takenIndex.push(index);
    return true;
  };
  const back = (): void => {
    takenGroup.pop();
    takenIndex.pop();
  };
  const give = (mask: ManaMask): void => {
    given.push(mask);
  };
  const drop = (): void => {
    given.pop();
  };

  /** An earlier unit of this group, still in, makes the same mana. */
  const alikeBefore = (group: SupplyGroup, index: number): boolean => {
    const masks = from[group];
    for (let i = masks.indexOf(masks[index]); i < index; i++)
      if (masks[i] === masks[index] && !isTaken(group, i)) return true;
    return false;
  };

  /**
   * Take one more unit `eats` accepts and run `then`, for each different one
   * there is, until `then` succeeds: one an earlier filter gave, or one from
   * the supply. Alike units of one group are one choice.
   */
  const anyOther = (eats: (mask: ManaMask) => boolean, then: () => boolean): boolean => {
    for (let i = 0; i < given.length; i++) {
      const mask = given[i];
      if (!eats(mask) || given.indexOf(mask) < i) continue;
      given.splice(i, 1);
      const ok = then();
      given.splice(i, 0, mask);
      if (ok) return true;
    }
    for (const group of GROUPS) {
      const masks = from[group];
      for (let i = 0; i < masks.length; i++) {
        const mask = masks[i];
        if (!eats(mask) || alikeBefore(group, i) || !take(group, i)) continue;
        const ok = then();
        back();
        if (ok) return true;
      }
    }
    return false;
  };

  /** The supply's count for `mask`, under the same caps as `dropAble`. */
  const able = (mask: ManaMask): number => {
    let fixed = 0;
    let early = 0;
    let flex = 0;
    let today = 0;
    for (const m of from.fixed) if (m & mask) fixed++;
    for (const m of from.early) if (m & mask) early++;
    for (const m of from.flex) if (m & mask) flex++;
    for (const m of from.today) if (m & mask) today++;
    let cap = from.cap ?? from.drops + 1;
    let drops = from.drops;
    for (let i = 0; i < takenGroup.length; i++) {
      const group = takenGroup[i];
      const counted = from[group][takenIndex[i]] & mask ? 1 : 0;
      if (group === 'fixed') {
        fixed -= counted;
        continue;
      }
      cap--;
      if (group === 'early') {
        drops--;
        early -= counted;
      } else if (group === 'flex') flex -= counted;
      // Only one of today's cards can be played.
      else today = -from.today.length;
    }
    for (const m of given) if (m & mask) fixed++;
    return fixed + Math.min(cap, Math.min(drops, early) + Math.max(0, Math.min(1, today)) + flex);
  };

  /** Whether the supply as it stands pays `cost`. */
  const pays = (cost: ManaCost): boolean => {
    if (able(ALL_MANA) < cost.units) return false;
    for (const c of cost.checks) if (able(c.mask) < c.need) return false;
    return true;
  };

  return { reset, take, back, give, drop, anyOther, pays };
}
