// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PAGE_CONTAINER_CLASS,
  containerLeavesFixedAlone,
  installPageContainer,
} from './page-container';

// happy-dom does no layout, so the probe's position is stubbed: the fixed box
// either reports the viewport's top (a free engine) or the off-screen
// container's top (an engine that still applies layout containment).
function stubProbeTop(top: number) {
  const real = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement
  ) {
    return this.style.position === 'fixed' ? ({ top } as DOMRect) : real.call(this);
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  document.documentElement.classList.remove(PAGE_CONTAINER_CLASS);
});

describe('page container gate', () => {
  it('turns the page container on where fixed boxes stay on the viewport', () => {
    stubProbeTop(0);
    expect(containerLeavesFixedAlone()).toBe(true);
    installPageContainer();
    expect(document.documentElement.classList.contains(PAGE_CONTAINER_CLASS)).toBe(true);
  });

  it('leaves it off where a container traps fixed boxes', () => {
    stubProbeTop(-500);
    installPageContainer();
    expect(document.documentElement.classList.contains(PAGE_CONTAINER_CLASS)).toBe(false);
  });

  it('removes its probe from the page', () => {
    stubProbeTop(0);
    const before = document.body.childElementCount;
    containerLeavesFixedAlone();
    expect(document.body.childElementCount).toBe(before);
  });
});
