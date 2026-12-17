// @vitest-environment happy-dom
//
// Guard: every covered row renders every data variant (board E1165). One
// parametrized suite over `pages/catalog/data-variants.ts`, so a row is
// covered by adding one renderer below (and its key to `row-components.ts`).
//
// What a row must survive here, for each variant: it renders without
// throwing; no "undefined", "NaN", "null", "Infinity" or "[object Object]"
// reaches the screen; every button and link has a name; the card, person or
// deck it is about is named somewhere a reader or a screen reader meets it;
// and no list is left empty (an empty `role="list"`, which is what a
// SeparatedList with no facts used to leave). happy-dom does not lay out, so
// widths, wraps and overlaps are the browser audit's (ui-audit skill) and the
// catalog's visual diff's job, not this file's.
import { cleanup, render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/cards/card-thumbs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/cards/card-thumbs')>()),
  // No network: a variant with no art of its own shows its placeholder.
  useCardThumb: () => undefined,
}));

import { CardRow } from '@/components/shared/CardRow';
import { CardGridCell } from '@/components/shared/CardGridCell';
import { SeparatedList } from '@/components/shared/SeparatedList';
import { PriceMoverRow } from '@/components/home/PriceMoverRow';
import { SearchResultRow } from '@/components/deck/SearchResultRow';
import { FriendRow } from '@/components/friends/FriendRow';
import { DiscoverDeckTile } from '@/components/decks/DiscoverDeckTile';
import { RadarCardTile } from '@/components/trade/RadarCardTile';
import {
  CARD_AXES,
  CARD_VARIANTS,
  DECK_TILE_VARIANTS,
  FACT_COUNTS,
  FRIEND_VARIANTS,
  LONG_BINDER_NAME,
  MOVER_VARIANTS,
} from '@/pages/catalog/data-variants';
import { COVERED } from './row-components';

const noop = () => {};

interface Case {
  variant: string;
  /** What the row is about: must be named on screen or in an accessible name. */
  subject: string;
  ui: ReactElement;
}

/** One renderer per covered row, keyed as in `row-components.ts`. */
const RENDERERS: Record<(typeof COVERED)[number], () => Case[]> = {
  'components/shared/CardRow.tsx#CardRow': () =>
    CARD_VARIANTS.map((v) => ({
      variant: v.id,
      subject: v.card.name,
      ui: (
        <div className="collection-list">
          <CardRow card={v.card} qty={v.qty} menu={null} onActivate={noop} />
        </div>
      ),
    })),
  'components/shared/CardGridCell.tsx#CardGridCell': () =>
    CARD_VARIANTS.map((v) => ({
      variant: v.id,
      subject: v.card.setCode === 'FCA' ? 'A Promise Fulfilled' : v.card.name,
      ui: (
        <CardGridCell
          size="1x"
          card={v.card}
          qty={v.qty}
          onActivate={noop}
          caption={v.caption}
          priceCaption
          setLabel={`${v.card.setCode} · ${v.card.rarity.charAt(0).toUpperCase()}`}
        />
      ),
    })),
  'components/home/PriceMoverRow.tsx#PriceMoverRow': () =>
    MOVER_VARIANTS.map((v) => ({
      variant: v.id,
      subject: v.mover.name,
      ui: <PriceMoverRow mover={v.mover} ownedArt={v.art} onOpen={noop} />,
    })),
  'components/deck/SearchResultRow.tsx#SearchResultRow': () =>
    CARD_VARIANTS.flatMap((v) =>
      FACT_COUNTS.map((f) => ({
        variant: `${v.id}, ${f.id}`,
        subject: v.card.name,
        ui: (
          <ul>
            <SearchResultRow
              resultIndex={0}
              active={false}
              onHover={noop}
              addLabel={`Add ${v.card.name}`}
              addDisabled={false}
              onAdd={noop}
              name={v.card.name}
              image={v.card.imageNormal}
              onPreview={noop}
              manaCost={v.card.manaCost}
              flowMeta
            >
              {f.facts.map((fact) => (
                <span key={fact}>{fact}</span>
              ))}
            </SearchResultRow>
          </ul>
        ),
      }))
    ),
  'components/friends/FriendRow.tsx#FriendRow': () =>
    FRIEND_VARIANTS.map((v) => ({
      variant: v.id,
      subject: v.friend.displayName ?? v.friend.username,
      ui: (
        <ul>
          <FriendRow friend={v.friend} busy={false} onRemove={noop} />
        </ul>
      ),
    })),
  'components/decks/DiscoverDeckTile.tsx#DiscoverDeckTile': () =>
    DECK_TILE_VARIANTS.flatMap((v) =>
      (['grid', 'list'] as const).map((view) => ({
        variant: `${v.id}, ${view}`,
        subject: v.deck.name,
        ui: (
          <ul>
            <DiscoverDeckTile
              deck={v.deck}
              view={view}
              buildablePercent={v.id === 'long' ? 100 : null}
            />
          </ul>
        ),
      }))
    ),
  'components/trade/RadarCardTile.tsx#RadarCardTile': () =>
    CARD_VARIANTS.map((v, i) => ({
      variant: v.id,
      subject: v.card.name,
      ui: (
        <ul>
          <RadarCardTile
            match={{
              name: v.card.name,
              quantity: v.qty,
              listNames: i % 2 ? [LONG_BINDER_NAME, 'Wants'] : ['Wants'],
              targetPrice: v.caption ? v.card.purchasePrice : undefined,
              // The other currency, with its wider symbol, on every other row.
              currency: i % 2 ? 'EUR' : 'USD',
            }}
          />
        </ul>
      ),
    })),
};

const LEAKED = /\b(undefined|NaN|null|Infinity)\b|\[object Object\]/;

/** The accessible name of a control, the way a reader computes it here. */
function nameOf(el: Element): string {
  const labelledBy = el.getAttribute('aria-labelledby');
  if (labelledBy)
    return labelledBy
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' ')
      .trim();
  return (
    el.getAttribute('aria-label') ??
    (el.textContent?.trim() || el.querySelector('img[alt]')?.getAttribute('alt') || '')
  ).trim();
}

afterEach(cleanup);

describe('data variants cover every axis', () => {
  for (const [axis, values] of Object.entries(CARD_AXES)) {
    for (const [value, has] of Object.entries(values)) {
      it(`${axis}: ${value}`, () => {
        expect(CARD_VARIANTS.some(has)).toBe(true);
      });
    }
  }
});

describe('every covered row renders every data variant', () => {
  it('has a renderer for each covered row', () => {
    expect(Object.keys(RENDERERS).sort()).toEqual([...COVERED].sort());
  });

  for (const [row, cases] of Object.entries(RENDERERS)) {
    const component = row.split('#')[1];
    for (const c of cases()) {
      it(`${component}: ${c.variant}`, () => {
        const { container } = render(<MemoryRouter>{c.ui}</MemoryRouter>);
        const text = container.textContent ?? '';
        expect(text, 'a value leaked to the screen').not.toMatch(LEAKED);
        for (const el of container.querySelectorAll('[aria-label], [title]')) {
          const label = `${el.getAttribute('aria-label') ?? ''} ${el.getAttribute('title') ?? ''}`;
          expect(label, 'a value leaked into a label').not.toMatch(LEAKED);
        }
        const controls = container.querySelectorAll('button, a[href], [role="button"]');
        for (const el of controls) {
          expect(nameOf(el), `${el.outerHTML.slice(0, 120)} has no name`).not.toBe('');
        }
        const named = [
          text,
          ...[...container.querySelectorAll('[aria-label], [title]')].map(
            (el) => `${el.getAttribute('aria-label')} ${el.getAttribute('title')}`
          ),
        ].join(' ');
        expect(named, `${c.subject} is never named`).toContain(c.subject);
        for (const list of container.querySelectorAll('[role="list"], ul, ol')) {
          expect(
            list.querySelector('[role="listitem"], li'),
            `an empty list: ${list.outerHTML.slice(0, 120)}`
          ).not.toBeNull();
        }
      });
    }
  }
});

describe('SeparatedList across fact counts', () => {
  for (const f of FACT_COUNTS) {
    it(f.id, () => {
      const { container } = render(
        <p>
          <SeparatedList>
            {f.facts.map((fact) => (
              <span key={fact}>{fact}</span>
            ))}
          </SeparatedList>
        </p>
      );
      const items = container.querySelectorAll('.sep-list-item');
      expect(items).toHaveLength(f.facts.length);
      // One dot fewer than facts: none leads the first, none trails the last.
      expect(container.querySelectorAll('.sep-list-dot')).toHaveLength(
        Math.max(0, f.facts.length - 1)
      );
      if (f.facts.length === 0) expect(container.querySelector('.sep-list')).toBeNull();
    });
  }
});
