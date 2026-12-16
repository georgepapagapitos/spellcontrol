// @vitest-environment happy-dom
import { Component, Suspense, type ReactNode } from 'react';
import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { retryFailedChunks } from './chunk-reload';
import { retryableLazy } from './retryable-lazy';

class Catch extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? <p>failed</p> : this.props.children;
  }
}

// React.lazy caches a rejected import forever, so a page whose chunk failed
// offline could never load again without a reload (audit 2026-12-15, P1-2).
describe('retryableLazy', () => {
  it('imports again after retryFailedChunks, and only then', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const load = vi
      .fn<() => Promise<{ default: () => ReactNode }>>()
      .mockRejectedValueOnce(new TypeError('Failed to fetch dynamically imported module: x'))
      .mockResolvedValue({ default: () => <p>loaded</p> });
    const Page = retryableLazy(load);
    const tree = (key: number) => (
      <Catch key={key}>
        <Suspense fallback={<p>loading</p>}>
          <Page />
        </Suspense>
      </Catch>
    );

    const { rerender } = render(tree(1));
    expect(await screen.findByText('failed')).toBeTruthy();
    const attempts = load.mock.calls.length;

    // A fresh render without a retry keeps the failed import: no loop.
    rerender(tree(2));
    expect(await screen.findByText('failed')).toBeTruthy();
    expect(load.mock.calls.length).toBe(attempts);

    await act(async () => {
      await retryFailedChunks();
    });
    rerender(tree(3));
    expect(await screen.findByText('loaded')).toBeTruthy();
    expect(load.mock.calls.length).toBe(attempts + 1);
  });
});
