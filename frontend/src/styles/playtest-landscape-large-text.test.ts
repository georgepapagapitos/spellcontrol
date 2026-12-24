import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * E1176: a phone on its side at 200% text. The Exile / Command tab ran 70px
 * off the top at 568x320, and the hand, on a row of its own, rose into the
 * corner stacks and covered React and Hold. jsdom lays nothing out, so this
 * pins the rules that keep them apart.
 */
const read = (path: string) =>
  readFileSync(resolve(__dirname, '..', path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** The sideways-phone blocks of playtest.css, joined. */
const sideways = read('styles/playtest.css')
  .split('@media (max-height: 500px) and (orientation: landscape) {')
  .slice(1)
  .map((part) => part.split(/\n\}/)[0])
  .join('\n');

const rule = (selector: string) => {
  const at = sideways.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return sideways.slice(at, sideways.indexOf('}', at));
};

describe('a sideways phone at large text', () => {
  it('keeps the zones tab on screen', () => {
    expect(rule('.playtest-zones-tab')).toContain(
      'bottom: max(0px, min(4.5rem, calc(100% - 11em)))'
    );
  });

  it('stands an own-row hand at the left edge, under the corner stacks', () => {
    const fan = rule(".playtest-board[data-fan-row='own'] .playtest-hand--fan");
    expect(fan).toContain('--pt-fan-row: squat');
    expect(fan).toContain('left: var(--space-3)');
    expect(fan).toContain('transform: none');
  });

  it('paints the corner controls over the cards', () => {
    expect(rule('.playtest-corner.playtest-corner--tr')).toContain('z-index: 4');
  });

  it('gives each rail seat one line', () => {
    const rail = read('playtest/components/OpponentRail.css');
    expect(rail).toMatch(/\(orientation: landscape\)[\s\S]*?flex-flow: row wrap/);
  });
});
