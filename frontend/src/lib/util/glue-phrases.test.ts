import { describe, expect, it } from 'vitest';
import { gluePhrases } from './glue-phrases';

describe('gluePhrases', () => {
  it('keeps a slash pair whole', () => {
    expect(gluePhrases('build the Sacrifice / aristocrats engine')).toBe(
      'build the Sacrifice\u00A0/\u00A0aristocrats engine'
    );
  });

  it('keeps a figure with the word after it', () => {
    expect(gluePhrases('8 of 29 spells (3 producers / 3 payoffs).')).toBe(
      '8\u00A0of 29\u00A0spells (3\u00A0producers\u00A0/\u00A03\u00A0payoffs).'
    );
  });

  it('leaves text with neither untouched', () => {
    expect(gluePhrases('No clear engine yet.')).toBe('No clear engine yet.');
  });
});
