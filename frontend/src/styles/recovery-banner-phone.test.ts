/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/**
 * The recovery banner stays until the email is confirmed and sits above the
 * scroller, so on a phone it is on every screen. Wrapped into three rows it
 * took 245 of 844px (29%) there, deck flow included. It stays and it stays
 * non-dismissible (RecoveryBanner.tsx says why); on a phone it is one row.
 *
 * One row at the default text size, but never by forbidding the wrap: with
 * `flex-wrap: nowrap` and the text free to shrink, 200% text at 320px squeezed
 * the sentence to one word per line beside the button, a banner taller than
 * the screen (E1164). The text's basis is in em, so it holds one row while the
 * text is small enough and hands the button the next line when it is not.
 */
const css = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), 'modals-dialogs.css'),
  'utf8'
).replace(/\/\*[\s\S]*?\*\//g, '');

// The phone block also covers a phone on its side (a short landscape viewport).
const phone = (
  css.match(
    /@media\s*\(width < 600px\)(?:,\s*\(height <= 480px\) and \(orientation: landscape\))?\s*\{([\s\S]*?\})\s*\}/g
  ) ?? []
).find((b) => b.includes('.recovery-banner'));

describe('recovery banner on a phone', () => {
  it('has a phone block', () => {
    expect(phone).toBeTruthy();
  });

  it('wraps rather than crush its text', () => {
    const banner = phone!.match(/\.recovery-banner\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(banner).not.toMatch(/flex-wrap:\s*nowrap/);
    expect(css).toMatch(/\.recovery-banner\s*\{[^}]*flex-wrap:\s*wrap/);
  });

  it('is one row at the default text size: the text basis is a few em', () => {
    const text = phone!.match(/\.recovery-banner-text\s*\{([^}]*)\}/)?.[1] ?? '';
    const basis = text.match(/flex:\s*1\s+1\s+([\d.]+)em/);
    expect(basis, 'flex: 1 1 <n>em').toBeTruthy();
    // text-xs is 12px: 14em is 168px, which with the button still fits 320px.
    expect(Number(basis![1])).toBeLessThanOrEqual(14);
    expect(Number(basis![1])).toBeGreaterThanOrEqual(10);
  });
});
