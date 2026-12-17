/**
 * The catalog's specimens: every shared primitive in every meaningful state.
 * Each `<Specimen>` is one screenshot crop for `scripts/catalog-shots.mjs`
 * (keyed on `data-catalog-section`), so a section is sized to be readable as
 * an image and named so a diff points at the primitive that moved.
 *
 * NO NETWORK: every card here carries its own art (an inline SVG data URI),
 * so `useCardThumb`'s name lookup never fires and the crops are stable.
 */
import { useState, type ReactNode } from 'react';
import { Copy, Grid3x3, List, Plus, Search, Trash2 } from 'lucide-react';
import { Button, IconButton, type ButtonVariant } from '@/components/shared/Button';
import { Chip, type Tone } from '@/components/shared/Chip';
import { Count } from '@/components/shared/Count';
import { Surface } from '@/components/shared/Surface';
import { SectionHeader } from '@/components/shared/SectionHeader';
import { SectionHeaderBar } from '@/components/shared/SectionHeaderBar';
import { ArtBadge } from '@/components/shared/ArtBadge';
import { MeterBar, StackedBar } from '@/components/shared/MeterBar';
import { ColorPip, ManaSymbol, TypeIcon } from '@/components/shared/ManaSymbol';
import { ColorIdentityBar } from '@/components/shared/ColorIdentityBar';
import { ColorIdentityPicker } from '@/components/shared/ColorIdentityPicker';
import {
  ChoiceList,
  Disclosure,
  Field,
  SegmentedControl,
  SwitchRow,
} from '@/components/shared/form';
import { EmptyState } from '@/components/shared/EmptyState';
import { LoadError } from '@/components/shared/LoadError';
import { AccountLoadError, FirstPullState } from '@/components/shared/AccountLoadError';
import { NotFoundState } from '@/components/shared/NotFoundState';
import { RarityBadge } from '@/components/shared/RarityBadge';
import { SetSymbol } from '@/components/shared/SetSymbol';
import { ProxyBadge } from '@/components/shared/ProxyBadge';
import { PriceOverrideBadge } from '@/components/shared/PriceOverrideBadge';
import { ProxySegment } from '@/components/shared/ProxySegment';
import { ThinDataNote } from '@/components/shared/ThinDataNote';
import { KeepTogether, SeparatedList } from '@/components/shared/SeparatedList';
import { FilterChipsRow } from '@/components/shared/FilterChipsRow';
import { CopyButton, CopyIconButton } from '@/components/shared/CopyButton';
import { DiscordMark } from '@/components/shared/DiscordMark';
import { CardName } from '@/components/shared/CardName';
import { CardRow, ConditionChip } from '@/components/shared/CardRow';
import { CardGridCell } from '@/components/shared/CardGridCell';
import { SwipeRow } from '@/components/shared/SwipeRow';
import { BinderBadge } from '@/components/shared/BinderBadge';
import { DeckBadge } from '@/components/shared/DeckBadge';
import { CopyPlaces } from '@/components/shared/CopyPlaces';
import { breakdownCopies } from '@/lib/collection/copy-locations';
import { FoilBadge } from '@/components/shared/FoilBadge';
import { Legend, LegendContent } from '@/components/shared/Legend';
import { ManaCost } from '@/components/shared/ManaCost';
import { SortDirArrow } from '@/components/shared/SortDirArrow';
import { ViewModeToggle } from '@/components/shared/ViewModeToggle';
import { ZoomControl } from '@/components/shared/ZoomControl';
import { makeDeckAllocationInfo } from '@/lib/collection/allocations-core';
import {
  ChoiceChips,
  FilterSection,
  ManaColorPicker,
  ManaSymbolPad,
  PresetRange,
  ShowResultsButton,
  ValueStrip,
  EMPTY_MANA_COST,
  EMPTY_VALUE_STRIP,
  colorModeHint,
  colorModeOptions,
  manaCostCount,
  valueStripCount,
  type ColorModeKey,
  type ManaCostFilter,
  type PresetRangeValue,
  type ValueStripValue,
} from '@/components/filter-kit';
import { FilterPopoverFooter } from '@/components/shared/FilterPopoverFooter';
import { Tabs } from '@/components/overlays/Tabs';
import { SelectMenu } from '@/components/overlays/SelectMenu';
import { OverflowMenu } from '@/components/overlays/OverflowMenu';
import type { EnrichedCard } from '@/types';

const noop = () => {};
const TONES: Tone[] = ['neutral', 'accent', 'success', 'info', 'warn', 'err'];
const VARIANTS: ButtonVariant[] = ['secondary', 'primary', 'danger', 'link'];

/** Inline card art: a deterministic gradient plate, so no request is made. */
function art(hue: number): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="488" height="680" viewBox="0 0 488 680"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 55% 42%)"/><stop offset="1" stop-color="hsl(${hue + 50} 60% 22%)"/></linearGradient></defs><rect width="488" height="680" rx="26" fill="#111"/><rect x="22" y="22" width="444" height="636" rx="14" fill="url(#g)"/><rect x="44" y="52" width="400" height="44" rx="8" fill="#0006"/><rect x="44" y="112" width="400" height="300" rx="8" fill="#ffffff26"/><rect x="44" y="440" width="400" height="150" rx="8" fill="#0005"/></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

/** A static fixture card. Never a real printing: only its shape matters. */
function fixtureCard(overrides: Partial<EnrichedCard> = {}): EnrichedCard {
  return {
    copyId: 'catalog-1',
    name: 'Catalog Specimen',
    setCode: 'MKM',
    setName: 'Murders at Karlov Manor',
    collectorNumber: '167',
    rarity: 'rare',
    scryfallId: 'catalog-sf-1',
    purchasePrice: 1.25,
    sourceCategory: '',
    sourceFormat: 'plain',
    finish: 'nonfoil',
    foil: false,
    typeLine: 'Creature',
    manaCost: '{3}{G}',
    imageSmall: art(140),
    imageNormal: art(140),
    ...overrides,
  };
}

function Specimen({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section className="catalog-section" data-catalog-section={id} aria-labelledby={`cat-${id}`}>
      <h2 id={`cat-${id}`} className="catalog-section-title">
        {title}
      </h2>
      <div className="catalog-specimen">{children}</div>
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="catalog-row">
      <span className="catalog-row-label">{label}</span>
      <div className="catalog-row-body">{children}</div>
    </div>
  );
}

function ButtonSpecimen() {
  const icon = <Plus width={14} height={14} strokeWidth={1.8} />;
  const placements = [
    ['inline', VARIANTS],
    ['row', VARIANTS.filter((v) => v !== 'link')],
    ['toolbar', ['secondary', 'danger'] as ButtonVariant[]],
  ] as const;
  return (
    <Specimen id="button" title="Button and IconButton">
      {placements.map(([placement, variants]) => (
        <Row key={placement} label={placement}>
          {variants.map((variant) => (
            <Button
              key={variant}
              // The union in Button's props is per-placement; the table above
              // only lists the pairs each placement allows.
              {...({ placement, variant } as { placement: 'inline'; variant: ButtonVariant })}
              onClick={noop}
            >
              {variant}
            </Button>
          ))}
          <Button
            {...({ placement, variant: 'secondary' } as { placement: 'inline' })}
            icon={icon}
            onClick={noop}
          >
            icon
          </Button>
          <Button
            {...({ placement, variant: 'secondary' } as { placement: 'inline' })}
            iconEnd={<Search width={14} height={14} strokeWidth={1.8} />}
            onClick={noop}
          >
            iconEnd
          </Button>
          <Button
            {...({ placement, variant: 'secondary' } as { placement: 'inline' })}
            disabled
            onClick={noop}
          >
            disabled
          </Button>
        </Row>
      ))}
      <Row label="as link">
        <Button to="/dev/catalog" variant="primary">
          router link
        </Button>
        <Button href="#catalog-top" variant="link">
          anchor
        </Button>
      </Row>
      <Row label="IconButton">
        {/* No variant-less IconButton here: without a variant it carries no
            shared class, and each caller's own class gives it its look. */}
        <IconButton label="Quiet" variant="quiet" icon={<Search width={16} height={16} />} />
        <IconButton label="Row" placement="row" variant="secondary" icon={icon} onClick={noop} />
        <IconButton
          label="Danger"
          placement="row"
          variant="danger"
          icon={<Trash2 width={14} height={14} strokeWidth={1.8} />}
        />
        <IconButton label="Disabled" variant="quiet" icon={icon} disabled />
      </Row>
      <Row label="CopyButton">
        <CopyButton value="catalog" what="Catalog" />
        <CopyIconButton
          value="catalog"
          what="Catalog"
          label="Copy"
          className="icon-btn"
          icon={<Copy width={14} height={14} strokeWidth={1.8} />}
        />
      </Row>
      <Row label="DiscordMark">
        <Button icon={<DiscordMark />} onClick={noop}>
          Open a Discord table
        </Button>
      </Row>
    </Specimen>
  );
}

function ChipSpecimen() {
  const [pressed, setPressed] = useState(true);
  return (
    <Specimen id="chip" title="Chip, Count and ArtBadge">
      <Row label="label, every tone">
        {TONES.map((tone) => (
          <Chip key={tone} className="deck-format-badge" tone={tone}>
            {tone}
          </Chip>
        ))}
        <Chip className="deck-format-badge" tone="accent" icon={<Plus width={12} height={12} />}>
          with icon
        </Chip>
      </Row>
      <Row label="filter">
        <Chip className="filter-chip" pressed={pressed} onClick={() => setPressed((p) => !p)}>
          Pressed
        </Chip>
        <Chip className="filter-chip" pressed={false} onClick={noop}>
          Unpressed
        </Chip>
      </Row>
      <Row label="action">
        <Chip className="filter-chip" onClick={noop}>
          Action
        </Chip>
      </Row>
      <Row label="removable">
        <Chip
          className="collection-filter-chip"
          labelClassName="collection-filter-chip-label"
          removeClassName="collection-filter-chip-clear touch-ghost"
          removeLabel="Remove Rare"
          onRemove={noop}
        >
          Rare
        </Chip>
      </Row>
      <Row label="Count">
        <span className="catalog-count-host">
          Inline
          <Count className="catalog-count" value={7} placement="inline" />
        </span>
        <span className="catalog-count-host">
          Accent
          <Count className="catalog-count" value={12} placement="inline" tone="accent" />
        </span>
        <span className="catalog-count-host catalog-count-host--corner">
          Corner
          <Count className="catalog-count" value={3} placement="corner" />
        </span>
      </Row>
      <Row label="ArtBadge">
        <div className="catalog-art-tile" style={{ backgroundImage: `url("${art(210)}")` }}>
          <ArtBadge className="catalog-art-badge" corner="top-start">
            x2
          </ArtBadge>
          <ArtBadge className="catalog-art-badge" corner="top-end" tone="warn">
            Foil
          </ArtBadge>
          <ArtBadge
            className="catalog-art-badge"
            corner="bottom-start"
            tone="success"
            icon={<Plus width={12} height={12} />}
            label="Added"
          />
          <ArtBadge className="catalog-art-badge" corner="bottom-end" tone="err">
            Out
          </ArtBadge>
        </div>
      </Row>
    </Specimen>
  );
}

function SurfaceSpecimen() {
  return (
    <Specimen id="surface" title="Surface and SectionHeader">
      <div className="catalog-surfaces">
        {(['sleeve', 'framed', 'popover'] as const).map((variant) => (
          <Surface key={variant} variant={variant} className="catalog-surface">
            {variant}
          </Surface>
        ))}
      </div>
      <SectionHeader title="Title, no extras" />
      <SectionHeader variant="overline" level={3} title="Overline, no extras" />
      <SectionHeader
        as="header"
        className="catalog-section-head"
        title="Title with meta and tools"
        meta={<span className="catalog-muted">24 cards</span>}
        tools={
          <Button placement="row" variant="secondary" onClick={noop}>
            Tool
          </Button>
        }
      />
      <SectionHeader
        as="header"
        className="catalog-section-head"
        variant="overline"
        level={3}
        leading={<ColorPip color="G" />}
        title="Leading and titleAfter"
        titleAfter={<Count className="catalog-count" value={5} placement="inline" />}
      />
      <SectionHeaderBar
        className="collection-grid-section-header"
        label="Creatures"
        count={14}
        collapsed={false}
        onToggle={noop}
        meta={<span className="catalog-muted">$32.10</span>}
      />
      <SectionHeaderBar
        className="collection-grid-section-header"
        label="Lands"
        count={36}
        collapsed
        onToggle={noop}
      />
    </Specimen>
  );
}

function MeterSpecimen() {
  return (
    <Specimen id="meter" title="MeterBar and StackedBar">
      {(['sm', 'md'] as const).map((size) => (
        <Row key={size} label={size}>
          <div className="catalog-bar">
            <MeterBar value={0} size={size} />
            <MeterBar value={35} size={size} />
            <MeterBar value={72} size={size} tick={50} />
            <MeterBar value={100} size={size} color="var(--success)" />
            <MeterBar value={2} minPct={4} size={size} />
            <MeterBar value={40} size={size} indeterminate />
          </div>
        </Row>
      ))}
      <Row label="stacked">
        <div className="catalog-bar">
          <StackedBar
            segments={[
              { key: 'a', value: 40, color: 'var(--accent)' },
              { key: 'b', value: 25, color: 'var(--success)' },
              { key: 'c', value: 10, color: 'var(--warn)' },
            ]}
            max={100}
          />
          <StackedBar
            size="md"
            segments={[
              { key: 'a', value: 30, color: 'var(--accent)' },
              { key: 'b', value: 30, color: 'var(--err)' },
            ]}
            max={100}
          />
        </div>
      </Row>
    </Specimen>
  );
}

function SymbolSpecimen() {
  return (
    <Specimen id="symbols" title="ManaSymbol, ColorPip, TypeIcon, SetSymbol, RarityBadge">
      <Row label="ColorPip">
        {['W', 'U', 'B', 'R', 'G', 'C'].map((c) => (
          <ColorPip key={c} color={c} label={c} />
        ))}
      </Row>
      <Row label="ManaSymbol cost">
        {['w', '2', 'x', 'wu', 'tap', 'e'].map((s) => (
          <ManaSymbol key={s} symbol={s} cost label={s} />
        ))}
        <ManaSymbol symbol="2w" cost split label="2w" />
      </Row>
      <Row label="TypeIcon">
        {['creature', 'instant', 'sorcery', 'artifact', 'enchantment', 'land', 'planeswalker'].map(
          (t) => (
            <TypeIcon key={t} type={t} label={t} />
          )
        )}
      </Row>
      <Row label="ColorIdentityBar">
        <span className="catalog-colorbar">
          <ColorIdentityBar colors={['W', 'U']} />
        </span>
        <span className="catalog-colorbar">
          <ColorIdentityBar colors={['B', 'R', 'G']} />
        </span>
        <span className="catalog-colorbar">
          <ColorIdentityBar colors={[]} />
        </span>
      </Row>
      <Row label="SetSymbol">
        {['common', 'uncommon', 'rare', 'mythic'].map((r) => (
          <SetSymbol key={r} setCode="mkm" rarity={r} title={r} />
        ))}
      </Row>
      <Row label="RarityBadge">
        {['common', 'uncommon', 'rare', 'mythic'].map((r) => (
          <RarityBadge key={r} rarity={r} />
        ))}
      </Row>
      <Row label="ProxyBadge">
        <ProxyBadge card={{ proxy: true }} />
        <PriceOverrideBadge card={{ priceOverride: 25, priceOverrideCurrency: 'USD' }} />
        <PriceOverrideBadge
          card={{ priceOverride: 25, priceOverrideCurrency: 'USD' }}
          variant="pencil"
        />
        <ConditionChip condition="lp" />
      </Row>
      <Row label="ProxySegment">
        <ArtBadge className="collection-grid-proxy-plate">
          <ProxySegment />
        </ArtBadge>
      </Row>
      <Row label="CardName">
        <CardName card={fixtureCard()} />
      </Row>
    </Specimen>
  );
}

function FormSpecimen() {
  const [on, setOn] = useState(true);
  const [seg, setSeg] = useState<'a' | 'b' | 'c'>('b');
  const [choice, setChoice] = useState<'one' | 'two'>('one');
  return (
    <Specimen id="form" title="Field, SwitchRow, SegmentedControl, ChoiceList, Disclosure">
      <div className="catalog-form">
        <Field label="Deck name" hint="A hint that is always visible." htmlFor="catalog-name">
          <input id="catalog-name" className="catalog-input" defaultValue="Catalog deck" />
        </Field>
        <SwitchRow
          label="Show prices"
          hint="On shows a price on every row."
          checked={on}
          onChange={setOn}
        />
        <SwitchRow label="Disabled switch" checked={false} onChange={noop} disabled />
        <SegmentedControl
          ariaLabel="Density"
          value={seg}
          onChange={setSeg}
          options={[
            { value: 'a', label: 'Compact' },
            { value: 'b', label: 'Regular' },
            { value: 'c', label: 'Roomy' },
          ]}
        />
        <SegmentedControl
          ariaLabel="Filled"
          fill
          value={seg}
          onChange={setSeg}
          options={[
            { value: 'a', label: 'One' },
            { value: 'b', label: 'Two', disabled: true },
            { value: 'c', label: 'Three' },
          ]}
        />
        <ChoiceList
          ariaLabel="Mode"
          value={choice}
          onChange={setChoice}
          options={[
            { value: 'one', label: 'First choice', hint: 'What the first choice does.' },
            { value: 'two', label: 'Second choice', hint: 'What the second choice does.' },
          ]}
        />
        <Disclosure title="Advanced" summary="Defaults">
          <p className="catalog-muted">Hidden until opened.</p>
        </Disclosure>
        <Disclosure title="Advanced, open" summary="Defaults" defaultOpen>
          <p className="catalog-muted">Shown from the start.</p>
        </Disclosure>
      </div>
    </Specimen>
  );
}

const CATALOG_RARITIES = [
  { value: 'common', label: 'Common' },
  { value: 'uncommon', label: 'Uncommon' },
  { value: 'rare', label: 'Rare' },
  { value: 'mythic', label: 'Mythic' },
];
const CATALOG_PRICES = [
  { label: 'Under $1', max: 1 },
  { label: '$1–$5', min: 1, max: 5 },
  { label: '$5–$20', min: 5, max: 20 },
  { label: '$20+', min: 20 },
];
const CATALOG_COLOR_MODES = colorModeOptions(['any', 'all', 'within']);

function FilterKitSpecimen() {
  const [rarities, setRarities] = useState<string[]>(['rare', 'mythic']);
  const [budget, setBudget] = useState('');
  const [colors, setColors] = useState<string[]>(['U', 'G']);
  const [mode, setMode] = useState<ColorModeKey>('any');
  const [mv, setMv] = useState<ValueStripValue>({ values: [2, 3], atLeast: 7 });
  const [price, setPrice] = useState<PresetRangeValue>({ min: 1, max: 5 });
  const [cost, setCost] = useState<ManaCostFilter>({ ...EMPTY_MANA_COST, counts: { B: 2 } });
  return (
    <Specimen id="filter-kit" title="Filter kit">
      <div className="catalog-form">
        <FilterSection label="Rarity" count={rarities.length}>
          <ChoiceChips
            multiple
            ariaLabel="Filter by rarity"
            options={CATALOG_RARITIES}
            value={rarities}
            onChange={setRarities}
          />
        </FilterSection>
        <FilterSection label="Budget">
          <ChoiceChips
            ariaLabel="Budget"
            anyLabel="Any"
            options={[
              { value: '50', label: 'Under $50' },
              { value: '400', label: '$400+' },
            ]}
            value={budget}
            onChange={setBudget}
          />
        </FilterSection>
        <FilterSection label="Color" count={colors.length}>
          <ManaColorPicker
            includeMulticolor
            colors={colors}
            onColorsChange={setColors}
            mode={mode}
            modes={CATALOG_COLOR_MODES}
            onModeChange={setMode}
            hint={colorModeHint(colors, mode)}
          />
        </FilterSection>
        <FilterSection label="Mana value" count={valueStripCount(mv)}>
          <ValueStrip
            value={mv}
            onChange={setMv}
            ariaLabel="Filter by mana value"
            valueLabel="Mana value"
          />
        </FilterSection>
        <FilterSection
          label="Price"
          count={price.min !== undefined || price.max !== undefined ? 1 : 0}
        >
          <PresetRange
            value={price}
            onChange={setPrice}
            presets={CATALOG_PRICES}
            ariaLabel="Filter by price"
            valueLabel="Price"
            prefix="$"
            step={0.01}
          />
        </FilterSection>
        <FilterSection label="Mana cost" count={manaCostCount(cost)}>
          <ManaSymbolPad value={cost} onChange={setCost} />
        </FilterSection>
        <Row label="ShowResultsButton">
          <ShowResultsButton count={412} onClick={noop} />
          <ShowResultsButton count={1} onClick={noop} />
          <ShowResultsButton count={0} onClick={noop} />
        </Row>
        <Row label="FilterPopoverFooter">
          <FilterPopoverFooter resultLabel="14 decks" onClear={noop} />
        </Row>
        <Row label="Empty value strip">
          <ValueStrip
            value={EMPTY_VALUE_STRIP}
            onChange={noop}
            ariaLabel="Filter by power"
            valueLabel="Power"
            top={5}
          />
        </Row>
      </div>
    </Specimen>
  );
}

function NavSpecimen() {
  const [tab, setTab] = useState('one');
  const [sel, setSel] = useState('recent');
  const tabs = [
    { id: 'one', label: 'Overview' },
    { id: 'two', label: 'Cards', count: 99 },
    {
      id: 'three',
      label: 'Combos',
      badge: { text: 'New', description: 'New combos', tone: 'success' as const },
    },
  ];
  return (
    <Specimen id="nav" title="Tabs, SelectMenu, ColorIdentityPicker">
      {(['fitted', 'scrollable', 'underline'] as const).map((variant) => (
        <Tabs
          key={variant}
          ariaLabel={`${variant} tabs`}
          variant={variant}
          tabs={tabs}
          value={tab}
          onChange={setTab}
        />
      ))}
      <Row label="SelectMenu">
        <SelectMenu
          ariaLabel="Sort"
          label="Sort"
          value={sel}
          onChange={setSel}
          options={[
            { value: 'recent', label: 'Recent' },
            { value: 'name', label: 'Name' },
          ]}
        />
        <SelectMenu
          ariaLabel="Disabled sort"
          value="recent"
          onChange={noop}
          disabled
          options={[{ value: 'recent', label: 'Recent' }]}
        />
      </Row>
      <Row label="Color picker">
        <ColorIdentityPicker colors={new Set(['W', 'U'])} onChange={noop} />
      </Row>
    </Specimen>
  );
}

function StateSpecimen() {
  return (
    <Specimen
      id="states"
      title="EmptyState, NotFoundState, LoadError, AccountLoadError, FilterChipsRow, ThinDataNote"
    >
      <EmptyState tagline="No decks yet." hint="Build one and it appears here." />
      <EmptyState
        tagline="Nothing matches."
        hint="Clear a filter to see more."
        actions={
          <Button variant="primary" onClick={noop}>
            Clear filters
          </Button>
        }
      />
      <EmptyState compact className="catalog-muted">
        One quiet line.
      </EmptyState>
      <NotFoundState
        headingAs="h2"
        title="Deck not found"
        hint="It was deleted, or the link is out of date."
        action={{ label: 'Go to Decks', to: '/decks' }}
      />
      <LoadError message="Couldn't load your friends." onRetry={noop} />
      <LoadError
        tone="partial"
        message="1 image didn't load. It prints as a name-only card."
        onRetry={noop}
      />
      <AccountLoadError message="Couldn't load your decks." />
      <FirstPullState state="awaiting" noun="decks" />
      <FilterChipsRow
        chips={[
          { id: 'a', label: 'Rarity: rare', onClear: noop },
          { id: 'b', label: 'Color: green', onClear: noop },
        ]}
        onClearAll={noop}
      />
      <ThinDataNote sampleSize={12} />
    </Specimen>
  );
}

function TextSpecimen() {
  return (
    <Specimen id="text" title="SeparatedList, KeepTogether">
      <p>
        <SeparatedList>
          {'607 cards'}
          {'50 decks'}
          {'3 binders'}
        </SeparatedList>
      </p>
      <p>
        What was Bracket 4 reads as <KeepTogether>Bracket 5 · Unlimited</KeepTogether>.
      </p>
    </Specimen>
  );
}

function CardSpecimen() {
  const base = {
    qty: 2,
    allocations: [],
    // The real row menu (a closed OverflowMenu trigger), so the crop shows the
    // kebab every card row carries.
    menu: <OverflowMenu ariaLabel="Card actions" items={[{ label: 'Edit', onClick: noop }]} />,
    onActivate: noop,
  };
  return (
    <Specimen id="cards" title="CardRow, CardGridCell, SwipeRow">
      <>
        <div className="catalog-card-rows">
          <CardRow card={fixtureCard()} {...base} />
          <CardRow card={fixtureCard({ condition: 'lp', proxy: true })} {...base} qty={1} />
          <CardRow
            card={fixtureCard({ priceOverride: 25, foil: true })}
            {...base}
            selectMode
            selected
            isLastRow
          />
        </div>
        <div className="catalog-card-grid">
          {(['1x', '2x', '3x'] as const).map((size) => (
            <div key={size} className={`catalog-grid-cell catalog-grid-cell--${size}`}>
              <CardGridCell
                size={size}
                card={fixtureCard({ foil: size === '2x' })}
                qty={size === '1x' ? 1 : 3}
                onActivate={noop}
                caption="$1.25"
                setLabel="MKM · R"
              />
            </div>
          ))}
        </div>
        <SwipeRow className="catalog-swipe" columns={3} tile="card">
          {[1, 2, 3].map((n) => (
            <li
              key={n}
              className="catalog-swipe-tile"
              style={{ backgroundImage: `url("${art(n * 60)}")` }}
            />
          ))}
        </SwipeRow>
      </>
    </Specimen>
  );
}

function DisplayPiecesSpecimen() {
  const [view, setView] = useState('grid');
  const [zoom, setZoom] = useState(2);
  const binder = (id: string, name: string, color: string) => ({ id, name, color });
  const deck = (id: string, name: string, color: string) =>
    makeDeckAllocationInfo(id, name, color, 'Sol Ring');
  return (
    <Specimen
      id="display-pieces"
      title="ManaCost, FoilBadge, BinderBadge, DeckBadge, Legend, ViewModeToggle, ZoomControl, SortDirArrow"
    >
      <Row label="ManaCost">
        <ManaCost cost="{2}{W}{U}" />
        <ManaCost cost="{X}{R}{R}" />
        <ManaCost cost="{G/P}" />
      </Row>
      <Row label="FoilBadge">
        <FoilBadge card={{ foil: true }} />
        <FoilBadge card={{ foil: true, finishes: ['etched'] }} />
        <FoilBadge card={{ foil: true, promoTypes: ['oilslick'] }} />
      </Row>
      <Row label="BinderBadge">
        <BinderBadge nonInteractive binders={[binder('b1', 'Trade binder', '#4a7c59')]} />
        <BinderBadge
          binders={[binder('b1', 'Trade binder', '#4a7c59'), binder('b2', 'Staples', '#7c4a6b')]}
        />
        <BinderBadge nonInteractive placement="art" binders={[binder('b1', 'Trade', '#4a7c59')]} />
      </Row>
      <Row label="DeckBadge">
        <DeckBadge nonInteractive allocations={[deck('d1', 'Atraxa', '#2f6f9f')]} />
        <DeckBadge
          allocations={[deck('d1', 'Atraxa', '#2f6f9f'), deck('d2', 'Korvold', '#9f2f4a')]}
        />
        <DeckBadge nonInteractive placement="art" allocations={[deck('d1', 'Atraxa', '#2f6f9f')]} />
      </Row>
      <Row label="CopyPlaces">
        {(['row', 'art'] as const).map((placement) => (
          <CopyPlaces
            key={placement}
            card={fixtureCard()}
            breakdown={breakdownCopies(
              ['c1', 'c2', 'c3', 'c4', 'c5'],
              new Map([['c1', deck('d1', 'Atraxa', '#2f6f9f')]]),
              new Map([
                ['c2', binder('b1', 'Trade binder', '#4a7c59')],
                ['c3', binder('b1', 'Trade binder', '#4a7c59')],
                ['c4', binder('b2', 'Staples', '#7c4a6b')],
              ])
            )}
            locations={new Map()}
            placement={placement}
          />
        ))}
      </Row>
      <Row label="SortDirArrow">
        <SortDirArrow dir="asc" />
        <SortDirArrow dir="desc" />
      </Row>
      <Row label="ViewModeToggle">
        <ViewModeToggle
          value={view}
          onChange={setView}
          ariaLabel="View"
          options={[
            {
              value: 'grid',
              label: 'Grid',
              icon: <Grid3x3 width={14} height={14} strokeWidth={1.8} />,
            },
            {
              value: 'list',
              label: 'List',
              icon: <List width={14} height={14} strokeWidth={1.8} />,
            },
          ]}
        />
      </Row>
      <Row label="ZoomControl">
        <ZoomControl zoom={zoom} width={1200} max={4} onChange={setZoom} />
      </Row>
      <Row label="Legend">
        <Legend context="collection" />
        <Legend context="deck" variant="pill" />
      </Row>
      <Row label="LegendContent">
        <LegendContent context="binder" />
      </Row>
    </Specimen>
  );
}

export function CatalogSections() {
  return (
    <>
      <ButtonSpecimen />
      <ChipSpecimen />
      <SurfaceSpecimen />
      <MeterSpecimen />
      <SymbolSpecimen />
      <DisplayPiecesSpecimen />
      <FormSpecimen />
      <FilterKitSpecimen />
      <NavSpecimen />
      <StateSpecimen />
      <TextSpecimen />
      <CardSpecimen />
    </>
  );
}
