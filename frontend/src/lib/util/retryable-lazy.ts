// The one place React.lazy is called (src/test/retryable-lazy-only.test.ts).
import { createElement, lazy, type ComponentProps } from 'react';
import { chunkRetryGeneration } from '@/lib/util/chunk-reload';

/**
 * React.lazy that can load again after a failure. Plain lazy() caches a
 * rejected import, so a chunk that failed while offline would throw the same
 * error forever, even once the network is back, and keep its page on the
 * offline state. This keeps the failed lazy (so React does not loop on fresh
 * imports while still offline) until `retryFailedChunks()` moves the retry
 * counter, then starts one new import. Use it for every lazy component.
 */
/** Whatever React.lazy accepts, taken from its own signature. */
type LazyComponent = Awaited<ReturnType<Parameters<typeof lazy>[0]>>['default'];

export function retryableLazy<T extends LazyComponent>(load: () => Promise<{ default: T }>): T {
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

  function RetryableLazy(props: ComponentProps<T>) {
    if (failed && generation !== chunkRetryGeneration()) {
      failed = false;
      Current = create();
    }
    return createElement(Current, props);
  }
  return RetryableLazy as unknown as T;
}
