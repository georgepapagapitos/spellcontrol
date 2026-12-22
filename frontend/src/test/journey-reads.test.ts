import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error: plain .mjs with no types, outside the frontend tree
import { answerScanMatch, binderViewerFits } from '../../../scripts/journey-reads.mjs';

// The nightly journey's binder viewer rule. It assumed the page centers in the
// viewport, so it went red when a short landscape screen moved the caption into
// a column beside the page (#3356).

const box = (left: number, width: number, top = 0, bottom = 300) => ({
  left,
  width,
  right: left + width,
  top,
  bottom,
});

describe('binderViewerFits', () => {
  const upright = {
    vw: 390,
    vh: 844,
    track: box(0, 390),
    page: box(20, 350),
    caption: box(0, 390, 700, 844),
  };
  const sideways = {
    vw: 640,
    vh: 360,
    track: box(0, 384),
    page: box(92, 200),
    caption: box(384, 256, 40, 360),
  };

  it('passes a caption under the page and a caption beside it', () => {
    expect(binderViewerFits(upright)).toBe(true);
    expect(binderViewerFits(sideways)).toBe(true);
  });

  it('fails the long line that grew the layout past the screen', () => {
    expect(binderViewerFits({ ...upright, track: box(0, 1208), page: box(429, 350) })).toBe(false);
    expect(binderViewerFits({ ...sideways, caption: box(384, 800, 40, 360) })).toBe(false);
  });

  it('fails a track shifted off the left edge', () => {
    const shifted = { ...upright, track: box(30, 390), page: box(75, 300) };
    expect(binderViewerFits(shifted)).toBe(false);
  });

  it('fails a caption beside the page anywhere but a short landscape screen', () => {
    const beside = { track: box(0, 234), page: box(17, 200), caption: box(234, 156, 0, 844) };
    expect(binderViewerFits({ ...upright, ...beside })).toBe(false);
    expect(binderViewerFits({ ...sideways, vh: 800 })).toBe(false);
  });

  it('fails a page off center in its track, or off the screen', () => {
    expect(binderViewerFits({ ...sideways, page: box(130, 200) })).toBe(false);
    expect(binderViewerFits({ ...upright, page: box(20, 350, 600, 900) })).toBe(false);
  });
});

describe('answerScanMatch', () => {
  afterEach(() => vi.unstubAllGlobals());

  const install = () => {
    const real = vi.fn(async () => new Response(null, { status: 503 }));
    const window = { fetch: real as unknown as typeof fetch };
    vi.stubGlobal('window', window);
    vi.stubGlobal('location', { href: 'http://localhost:3737/collection' });
    answerScanMatch();
    return { real, window };
  };

  it("answers the scanner's match post, which the nightly's server cannot", async () => {
    const { real, window } = install();
    const res = await window.fetch('/api/scanner/match', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ kind: 'miss' });
    expect(real).not.toHaveBeenCalled();
  });

  it('leaves every other request, and its 503, alone', async () => {
    const { real, window } = install();
    for (const path of ['/api/scanner/stats', '/api/scanner/match-all', '/api/sync']) {
      expect((await window.fetch(path)).status).toBe(503);
    }
    expect(real).toHaveBeenCalledTimes(3);
  });
});
