import { useMemo } from 'react';
import { useCollectionStore } from '@/store/collection';
import { useAllocations } from './allocations';
import { pinnedCopies, type CopyClaims } from './removal-order';

/** The deck, cube and binder claims a removal has to respect. */
export function useCopyClaims(): CopyClaims {
  const allocated = useAllocations();
  const binders = useCollectionStore((s) => s.binders);
  return useMemo(() => ({ allocated, pinned: pinnedCopies(binders) }), [allocated, binders]);
}
