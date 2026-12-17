/**
 * The catalog's data-variant specimens (board E1165): each row, tile and
 * meta line rendered across the hostile data in `data-variants.ts`, so a
 * layout that only holds for one copy of a short, cheap, nonfoil card shows
 * up in the visual diff. Marked `axis="data"`: the shot script takes these in
 * every type set (metrics are what data breaks) and in the default light and
 * dark themes only.
 *
 * NO NETWORK, like the rest of the catalog: every variant carries its own art
 * or is marked as a missing image before the first render.
 */
import '@/styles/deck-builder-card-search.css';
import { CardRow } from '@/components/shared/CardRow';
import { CardGridCell } from '@/components/shared/CardGridCell';
import { Figure, KeepTogether, SeparatedList } from '@/components/shared/SeparatedList';
import { OverflowMenu } from '@/components/overlays/OverflowMenu';
import { SearchResultRow } from '@/components/deck/SearchResultRow';
import { HomeCard } from '@/components/home/HomeCard';
import { PriceMoverRow } from '@/components/home/PriceMoverRow';
import { FriendRow } from '@/components/friends/FriendRow';
import { DiscoverDeckTile } from '@/components/decks/DiscoverDeckTile';
import { markCardThumbMissing } from '@/lib/cards/card-thumbs';
import { Row, Specimen } from './Specimen';
import {
  CARD_VARIANTS,
  DECK_TILE_VARIANTS,
  FACT_COUNTS,
  FRIEND_VARIANTS,
  LONG_BINDER_NAME,
  MOVER_VARIANTS,
  isFigure,
} from './data-variants';

const noop = () => {};

// The "no art" variants show what a failed image leaves behind.
for (const v of CARD_VARIANTS) if (!v.card.imageSmall) markCardThumbMissing(v.card.name);
for (const v of MOVER_VARIANTS) if (!v.art) markCardThumbMissing(v.mover.name);

const menu = <OverflowMenu ariaLabel="Card actions" items={[{ label: 'Edit', onClick: noop }]} />;

function DataRowsSpecimen() {
  return (
    <Specimen id="data-rows" axis="data" title="Data variants: CardRow, SearchResultRow">
      {/* In the real hosts: the phone layout of a row is a rule on
          `.collection-list`, so a bare row is not what a phone shows. */}
      {(['list', 'compact'] as const).map((view) => (
        <div
          key={view}
          className={`collection-list catalog-card-rows${view === 'compact' ? ' is-compact' : ''}`}
        >
          {CARD_VARIANTS.map((v, i) => (
            <CardRow
              key={v.id}
              card={v.card}
              qty={v.qty}
              menu={menu}
              onActivate={noop}
              binders={
                i === 3 ? [{ id: 'b-long', name: LONG_BINDER_NAME, color: '#4a7c59' }] : undefined
              }
              isLastRow={i === CARD_VARIANTS.length - 1}
            />
          ))}
        </div>
      ))}
      <ul className="card-search-results catalog-search-rows">
        {FACT_COUNTS.map((f, i) => {
          const v = CARD_VARIANTS[(i + 1) % CARD_VARIANTS.length];
          return (
            <SearchResultRow
              key={f.id}
              resultIndex={i}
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
          );
        })}
      </ul>
    </Specimen>
  );
}

function DataTilesSpecimen() {
  return (
    <Specimen id="data-tiles" axis="data" title="Data variants: CardGridCell">
      <div className="catalog-card-grid">
        {CARD_VARIANTS.map((v) => (
          <div key={v.id} className="catalog-grid-cell catalog-grid-cell--1x">
            <CardGridCell
              size="1x"
              card={v.card}
              qty={v.qty}
              onActivate={noop}
              menu={menu}
              caption={v.caption}
              priceCaption
              setLabel={`${v.card.setCode} · ${v.card.rarity.charAt(0).toUpperCase()}`}
            />
          </div>
        ))}
      </div>
    </Specimen>
  );
}

function DataFactsSpecimen() {
  return (
    <Specimen id="data-facts" axis="data" title="Data variants: PriceMoverRow, SeparatedList">
      <HomeCard title="Price movers" loading={false} className="home-movers-card">
        <ul className="list-stack home-movers-list">
          {MOVER_VARIANTS.map((v) => (
            <li key={v.id}>
              <PriceMoverRow mover={v.mover} ownedArt={v.art} onOpen={noop} />
            </li>
          ))}
        </ul>
      </HomeCard>
      {/* A narrow column, so the facts have to wrap. The mono host is the
          movers' real price line, the one that broke on 2026-12-16. */}
      <div className="catalog-facts">
        {(['body', 'mono'] as const).map((host) => (
          <div key={host} className="catalog-facts-host">
            {FACT_COUNTS.map((f) => (
              <Row key={f.id} label={`${host}, ${f.id}`}>
                <span className={lineClass[host]}>
                  <SeparatedList>
                    {f.facts.map((fact) =>
                      isFigure(fact) ? (
                        <Figure key={fact}>{fact}</Figure>
                      ) : (
                        <span key={fact}>{fact}</span>
                      )
                    )}
                  </SeparatedList>
                </span>
              </Row>
            ))}
            <Row label={`${host}, KeepTogether`}>
              <span className={lineClass[host]}>
                Estimated{' '}
                <KeepTogether as="strong">{'Bracket 5\u00A0·\u00A0Unlimited'}</KeepTogether>
              </span>
            </Row>
          </div>
        ))}
      </div>
    </Specimen>
  );
}

function DataPeopleSpecimen() {
  return (
    <Specimen id="data-people" axis="data" title="Data variants: FriendRow, DiscoverDeckTile">
      <ul className="friends-list">
        {FRIEND_VARIANTS.map((v) => (
          <FriendRow key={v.id} friend={v.friend} busy={false} onRemove={noop} />
        ))}
      </ul>
      {(['grid', 'list'] as const).map((view) => (
        <ul key={view} className={`decks-index-list is-${view}`}>
          {DECK_TILE_VARIANTS.map((v) => (
            <DiscoverDeckTile key={v.id} deck={v.deck} view={view} />
          ))}
        </ul>
      ))}
    </Specimen>
  );
}

const lineClass = {
  body: 'catalog-facts-line',
  mono: 'catalog-facts-line home-movers-price',
} as const;

export function DataVariantSections() {
  return (
    <>
      <DataRowsSpecimen />
      <DataTilesSpecimen />
      <DataFactsSpecimen />
      <DataPeopleSpecimen />
    </>
  );
}
