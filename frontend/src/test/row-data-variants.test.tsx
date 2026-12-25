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
// SeparatedList with no facts used to leave); and every figure on screen (a
// price, a signed move, a count, a percent) sits in an element whose
// stylesheet says `white-space: nowrap`, so it never breaks inside itself
// ("$12,345./67", E1165). happy-dom does not lay out, so widths, wraps and
// overlaps are the browser audit's (ui-audit skill) and the catalog's visual
// diff's job, not this file's; the nowrap check reads the CSS source.
//
// What the nowrap check models, and what it does not: it reads each class's
// own top-level rule (a single-class selector such as `.figure`). Walking up
// from a figure, the first element whose class sets `white-space` decides:
// `nowrap` is safe, anything else (normal, pre-wrap) is not, because that
// element's own rule wins over an ancestor's inherited nowrap. Rules inside
// `@media` or `@container` queries, and compound or descendant selectors
// (`.row .x`), are not modeled: a query that turns a figure's nowrap off on
// a narrow screen passes here and is the browser audit's to catch.
import { cleanup, render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/cards/card-thumbs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/cards/card-thumbs')>()),
  // No network: a variant with no art of its own shows its placeholder.
  useCardThumb: () => undefined,
  usePrintingThumb: () => ({ src: undefined, id: undefined, printing: undefined }),
}));

import { CardRow } from '@/components/shared/CardRow';
import { CardGridCell } from '@/components/shared/CardGridCell';
import { Figure, SeparatedList } from '@/components/shared/SeparatedList';
import { PriceMoverRow } from '@/components/home/PriceMoverRow';
import { SearchResultRow } from '@/components/deck/SearchResultRow';
import { FriendRow } from '@/components/friends/FriendRow';
import { DiscoverDeckTile } from '@/components/decks/DiscoverDeckTile';
import { RadarCardTile } from '@/components/trade/RadarCardTile';
import { TradeOfferCardTile } from '@/components/trade/TradeOfferCardTile';
import { DiffCardRow, type Tone } from '@/components/deck/DiffCardRow';
import { SetProgressRow } from '@/pages/sets/SetProgressRow';
import { DeckCardRow } from '@/components/deck/DeckCardRow';
import { CoachRow } from '@/components/deck/CoachRow';
import { rowFacts } from '@/lib/coach/coach-row-copy';
import type { Change, ChangeOwnership } from '@/lib/coach/deck-change';
import type { CardDelta } from '@/lib/deck/deck-diff';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cssRules, decl } from './css-rules';
import {
  CARD_AXES,
  CARD_VARIANTS,
  DECK_TILE_VARIANTS,
  FACT_COUNTS,
  FRIEND_VARIANTS,
  LONG_BINDER_NAME,
  MOVER_VARIANTS,
  FIGURE,
  isFigure,
  LONG_SET_NAME,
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
              {f.facts.map((fact) =>
                isFigure(fact) ? <Figure key={fact}>{fact}</Figure> : <span key={fact}>{fact}</span>
              )}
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
  'components/trade/TradeOfferCardTile.tsx#TradeOfferCardTile': () =>
    CARD_VARIANTS.flatMap((v) =>
      [false, true].map((compact) => ({
        variant: `${v.id}${compact ? ', compact' : ''}`,
        subject: v.card.name,
        ui: (
          <div>
            <TradeOfferCardTile
              card={{
                oracleId: v.card.oracleId ?? v.card.name,
                name: v.card.name,
                quantity: v.qty,
                copies: v.card.foil
                  ? [{ scryfallId: v.card.scryfallId, finish: 'foil', condition: v.card.condition }]
                  : [],
              }}
              compact={compact}
              onInspect={noop}
            />
          </div>
        ),
      }))
    ),
  'components/deck/DiffCardRow.tsx#DiffCardRow': () =>
    CARD_VARIANTS.map((v, i) => {
      const tone = TONES[i % TONES.length];
      const delta: CardDelta = {
        card: { name: v.card.name, oracle_id: v.card.oracleId } as CardDelta['card'],
        isCommander: v.id === 'dfc-etched',
        fromQty: tone === 'added' ? 0 : v.qty,
        toQty: tone === 'removed' ? 0 : tone === 'changed' ? v.qty + 1 : v.qty,
      };
      return {
        variant: `${v.id}, ${tone}`,
        subject: v.card.name,
        ui: (
          <ul>
            <DiffCardRow delta={delta} tone={tone} />
          </ul>
        ),
      };
    }),
  'pages/sets/SetProgressRow.tsx#SetProgressRow': () =>
    [
      { code: 'c21', name: 'Commander 2021', owned: 12, total: 400, releasedAt: '2021-04-23' },
      { code: 'plg21', name: LONG_SET_NAME, owned: 1234, total: 1234, releasedAt: '' },
      { code: 'sld', name: 'Secret Lair Drop', owned: 0, total: 0, releasedAt: '2019-12-02' },
    ].map((s) => ({
      variant: s.code,
      subject: s.name,
      ui: (
        <ul>
          <SetProgressRow
            s={{
              ...s,
              iconSvgUri: '',
              pct: s.total ? Math.floor((s.owned / s.total) * 100) : 0,
            }}
          />
        </ul>
      ),
    })),
  'components/deck/DeckCardRow.tsx#DeckCardRow': () =>
    CARD_VARIANTS.map((v, i) => {
      const swap = i % 3 === 1;
      const change: Change = {
        id: `variant:${v.id}`,
        type: swap ? 'swap' : i % 3 === 2 ? 'cut' : 'add',
        lane: 'upgrade',
        name: v.card.name,
        manaCost: v.card.manaCost,
        inName: swap ? CARD_VARIANTS[(i + 1) % CARD_VARIANTS.length].card.name : undefined,
        reason: v.caption ? `${LONG_BINDER_NAME} needs this` : 'fast mana',
        roleLabel: i % 2 ? 'Card advantage' : undefined,
        inclusion: [undefined, 0, 87, 100][i % 4],
        synergy: [undefined, 0.34, -0.2][i % 3],
        // A price on every other row, the long variants' at its largest.
        deltaPrice: i % 2 ? undefined : (v.card.purchasePrice ?? 0) * (swap ? -1 : 1),
        ownership: OWNERSHIPS[i % OWNERSHIPS.length],
      };
      return {
        variant: `${v.id}, ${change.type}`,
        subject: v.card.name,
        ui: (
          <ul>
            <DeckCardRow
              change={change}
              commanderName={i % 2 ? LONG_BINDER_NAME : 'Atraxa'}
              onAct={noop}
              onPreview={noop}
              onDismiss={noop}
            />
          </ul>
        ),
      };
    }),
  'components/deck/CoachRow.tsx#CoachRow': () =>
    CARD_VARIANTS.map((v, i) => ({
      variant: v.id,
      subject: v.card.name,
      ui: (
        <ul>
          <CoachRow
            changeId={v.id}
            name={v.card.name}
            reason={v.caption ? `${LONG_BINDER_NAME} needs this.` : 'Adds ramp.'}
            facts={rowFacts(
              {
                id: v.id,
                type: 'add',
                lane: 'fill-gaps',
                name: v.card.name,
                inclusion: [undefined, 0, 87, 100][i % 4],
                deltaPrice: i % 2 ? undefined : v.card.purchasePrice,
                ownership: OWNERSHIPS[i % OWNERSHIPS.length],
                isGameChanger: i % 3 === 0,
              },
              { commander: i % 2 ? LONG_BINDER_NAME : 'Atraxa' }
            )}
            aiAgrees={i % 4 === 0}
            actionLabel="Add"
            actionName={`Add ${v.card.name}`}
            primary
            onAct={noop}
            onOpen={noop}
          />
        </ul>
      ),
    })),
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

const TONES: Tone[] = ['added', 'removed', 'changed'];
const OWNERSHIPS: ChangeOwnership[] = ['owned', 'in-other-deck', 'in-cube', 'unowned', undefined];

/**
 * The `white-space` each class's own rule (outside any query) sets, by class.
 * A figure is safe in the nearest element that sets it, when it is nowrap.
 */
const WHITE_SPACE = (() => {
  const src = join(dirname(fileURLToPath(import.meta.url)), '..');
  const files = (d: string): string[] =>
    readdirSync(d, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory()
        ? e.name === 'node_modules'
          ? []
          : files(join(d, e.name))
        : e.name.endsWith('.css')
          ? [join(d, e.name)]
          : []
    );
  const out = new Map<string, string>();
  for (const f of files(src))
    for (const r of cssRules(f)) {
      const ws = r.at.length === 0 ? decl(r.body, 'white-space') : undefined;
      if (ws)
        for (const sel of r.selectors) {
          const m = /^\.([\w-]+)$/.exec(sel);
          // Two sheets that disagree on one class: the breakable value wins.
          if (m && out.get(m[1]) !== 'normal') out.set(m[1], ws === 'nowrap' ? 'nowrap' : 'normal');
        }
    }
  return out;
})();

/** Figures on screen that could break inside themselves. */
function breakableFigures(root: Element, whiteSpace: Map<string, string> = WHITE_SPACE): string[] {
  const out: string[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = n.textContent ?? '';
    if (!FIGURE.test(text)) continue;
    let safe = false;
    for (let el = n.parentElement; el && root.contains(el); el = el.parentElement) {
      // Screen-reader-only text is never laid out.
      if (el.classList.contains('sr-only')) {
        safe = true;
        break;
      }
      const set = [...el.classList].map((c) => whiteSpace.get(c)).filter(Boolean);
      if (set.length === 0) continue;
      // The nearest element that sets white-space decides; an ancestor's
      // nowrap above a `normal` never reaches the figure.
      safe = set.every((v) => v === 'nowrap');
      break;
    }
    if (!safe)
      out.push(
        `"${text}" in <${n.parentElement?.tagName.toLowerCase()} class="${n.parentElement?.className}">`
      );
  }
  return out;
}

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
        expect(breakableFigures(container), 'a figure can break inside itself').toEqual([]);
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

describe('the figure check', () => {
  const host = (html: string) => {
    const root = document.createElement('div');
    root.innerHTML = html;
    document.body.append(root);
    return root;
  };
  afterEach(() => document.body.replaceChildren());

  it('passes a figure inside a nowrap class', () => {
    const ws = new Map(WHITE_SPACE).set('x', 'nowrap').set('row', 'normal');
    expect(
      breakableFigures(host('<span class="row"><span class="x">$12,345.67</span></span>'), ws)
    ).toEqual([]);
  });

  // The walk used to accept any nowrap ancestor, so a figure whose own
  // element sets `white-space: normal` passed under a nowrap name cell.
  it('fails a figure whose nearer element turns wrapping back on', () => {
    const ws = new Map(WHITE_SPACE).set('x', 'normal');
    expect(WHITE_SPACE.get('collection-list-name')).toBe('nowrap');
    expect(
      breakableFigures(
        host('<span class="collection-list-name"><span class="x">$12,345.67</span></span>'),
        ws
      )
    ).toHaveLength(1);
  });

  it('fails a figure with no white-space rule above it', () => {
    expect(breakableFigures(host('<span class="no-such-class">$12,345.67</span>'))).toHaveLength(1);
  });
});

describe('the figure pattern', () => {
  it.each(['$12,345.67', '−$0.50', '+$2,545.67', '€1.234,56', '×1,234', '+26%', '(−24%)'])(
    'matches %s',
    (t) => expect(isFigure(t)).toBe(true)
  );
  it.each(['Sol Ring', 'Bracket 5', '100 cards', 'Commander 2021'])('skips %s', (t) =>
    expect(isFigure(t)).toBe(false)
  );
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

// A row's language label is at least three letters and the ellipsis wide,
// or absent (PR #3358 review): the CSS half is in styles/row-reflow.test.ts
// and only holds when the name sits in the label's text element. The full
// name stays in the title and in the DOM, so it is never lost to a reader.
describe('the language label over the card variants', () => {
  for (const v of CARD_VARIANTS) {
    it(v.id, () => {
      const { container } = render(
        <MemoryRouter>
          <div className="collection-list">
            <CardRow card={v.card} qty={v.qty} menu={null} onActivate={noop} />
          </div>
        </MemoryRouter>
      );
      const label = container.querySelector('.collection-list-meta > .card-list-language');
      if (!v.card.language || v.card.language === 'en') {
        expect(label).toBeNull();
        return;
      }
      expect(label).not.toBeNull();
      const text = label?.querySelector(':scope > .card-list-language-text');
      expect(text?.textContent).toBeTruthy();
      expect(label?.textContent).toBe(text?.textContent);
      expect(label?.getAttribute('title')).toBe(text?.textContent);
    });
  }
});
