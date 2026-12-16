import { createElement, lazy, type ComponentType } from 'react';
import { chunkRetryGeneration } from '@/lib/util/chunk-reload';

/**
 * React.lazy that can load again after a failure. Plain lazy() caches a
 * rejected import, so a page whose chunk failed while offline would throw the
 * same error forever, even once the network is back. This keeps the failed
 * lazy (so React does not loop on fresh imports while still offline) until
 * `retryFailedChunks()` moves the retry counter, then starts one new import.
 * For route pages, which take no props.
 */
export function retryableLazy(load: () => Promise<{ default: ComponentType }>): ComponentType {
  let failed = false;
  let generation = chunkRetryGeneration();
  const create = () =>
    lazy(() =>
      load().catch((error: unknown) => {
        failed = true;
        generation = chunkRetryGeneration();
        throw error;
      })
    );
  let Current = create();

  function RetryableLazy() {
    if (failed && generation !== chunkRetryGeneration()) {
      failed = false;
      Current = create();
    }
    return createElement(Current);
  }
  return RetryableLazy;
}
