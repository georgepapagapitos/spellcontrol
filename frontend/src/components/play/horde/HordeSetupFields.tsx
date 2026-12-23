import { SeparatedList } from '@/components/shared/SeparatedList';
import { Check } from 'lucide-react';
import { SelectMenu } from '@/components/overlays/SelectMenu';
import { Stepper } from '../SetupControls';
import { SwitchRow } from '../../shared/form';
import { HordeTile } from './HordeTile';
import {
  DEFAULT_WAVE_PATTERN,
  HORDE_CATALOG,
  hordeSettingsFor,
  type HordeLevel,
  type HordeSettings,
  type RevealMode,
} from '@/lib/horde';
import type { HordeBanWarning } from '@/lib/horde/ban-list';
import { aggregateHordeRecords } from '@/lib/horde/horde-records';
import { usePlayStore } from '@/store/play';
import './horde-setup.css';

const LEVELS: HordeLevel[] = ['casual', 'standard', 'brutal'];
const LEVEL_LABEL: Record<HordeLevel, string> = {
  casual: 'Casual',
  standard: 'Standard',
  brutal: 'Brutal',
};

/** A level's settings, one fact each: "20 shared life", "100-card horde"… */
export function levelFacts(s: HordeSettings): string[] {
  const bosses =
    s.bossTicks.length > 0
      ? `${s.bossTicks.length} boss${s.bossTicks.length === 1 ? '' : 'es'}`
      : 'no bosses';
  return [
    `${s.life} shared life`,
    `${s.librarySize}-card horde`,
    `${s.setupTurns} setup turns`,
    bosses,
  ];
}

/** The facts on one line that wraps between them, never at a dot. `plain`
 *  inside a label, where the facts are part of the option's name. Exported
 *  so the online lobby's read-only view (a joiner never sees this form)
 *  renders the same line from `game.horde.settings`. */
export function LevelSummary({ settings, plain }: { settings: HordeSettings; plain?: boolean }) {
  return (
    <SeparatedList plain={plain}>
      {levelFacts(settings).map((fact) => (
        <span key={fact}>{fact}</span>
      ))}
    </SeparatedList>
  );
}

type RevealChoice = 'until-nontoken' | 'waves' | 'waves-pattern' | 'fixed';

function revealChoice(mode: RevealMode): RevealChoice {
  return mode.kind;
}

/** `own` is the horde's printed rule: choosing "fixed" again restores it. */
function revealModeFor(choice: RevealChoice, own?: RevealMode): RevealMode {
  if (own && choice === own.kind) return own;
  switch (choice) {
    case 'waves':
      return { kind: 'waves', perTurn: 2 };
    case 'waves-pattern':
      return { kind: 'waves-pattern', pattern: DEFAULT_WAVE_PATTERN };
    case 'fixed':
      return { kind: 'fixed', count: 2 };
    case 'until-nontoken':
    default:
      return { kind: 'until-nontoken' };
  }
}

const REVEAL_OPTIONS: { value: RevealChoice; label: string }[] = [
  { value: 'until-nontoken', label: 'Until a nontoken card' },
  { value: 'waves', label: 'Two waves a turn' },
  { value: 'waves-pattern', label: '1, 2, 3, 2 waves, repeating' },
  { value: 'fixed', label: 'Reveal two cards' },
];

function revealOptions(own: RevealMode | undefined) {
  if (own?.kind !== 'fixed' || !own.plusPerArtifact) return REVEAL_OPTIONS;
  return REVEAL_OPTIONS.map((o) =>
    o.value === 'fixed' ? { ...o, label: 'Two cards, plus one per artifact' } : o
  );
}

interface Props {
  hordeId: string;
  onHordeChange(id: string): void;
  level: HordeLevel;
  onLevelChange(level: HordeLevel): void;
  survivorCount: number;
  customiseOpen: boolean;
  onToggleCustomise(): void;
  overrides: Partial<HordeSettings>;
  onOverridesChange(next: Partial<HordeSettings>): void;
  warnings: HordeBanWarning[];
}

/**
 * The Horde branch of the Local setup form's Game + Rules sections (design
 * point 1): pick a horde, a difficulty, then the Customize disclosure and the
 * ban-list warning. Pure/controlled — LocalSetup owns every value so
 * `buildSetup`-equivalent stays a single source of truth.
 */
export function HordeSetupFields({
  hordeId,
  onHordeChange,
  level,
  onLevelChange,
  survivorCount,
  customiseOpen,
  onToggleCustomise,
  overrides,
  onOverridesChange,
  warnings,
}: Props) {
  const horde = HORDE_CATALOG.find((h) => h.id === hordeId) ?? HORDE_CATALOG[0];
  const effective = hordeSettingsFor(horde.id, level, survivorCount, overrides);
  const hasBosses = horde.settings?.bossTicks?.length !== 0;
  const history = usePlayStore((s) => s.history);
  const records = aggregateHordeRecords(history);

  function patch(next: Partial<HordeSettings>) {
    onOverridesChange({ ...overrides, ...next });
  }

  return (
    <>
      <ul className="horde-tile-grid" aria-label="Choose a horde">
        {HORDE_CATALOG.map((h) => (
          <HordeTile
            key={h.id}
            horde={h}
            record={records.find((r) => r.hordeId === h.id)}
            selected={h.id === hordeId}
            onSelect={() => onHordeChange(h.id)}
          />
        ))}
      </ul>
      <p className="horde-special-rule">{horde.specialRule}</p>

      <fieldset className="horde-difficulty" aria-label="Difficulty">
        {LEVELS.map((l) => {
          const settings = hordeSettingsFor(horde.id, l, survivorCount);
          const active = l === level;
          return (
            <label key={l} className={`horde-difficulty-row${active ? ' is-active' : ''}`}>
              <input
                type="radio"
                name="horde-level"
                checked={active}
                onChange={() => onLevelChange(l)}
              />
              <span className="horde-difficulty-row-text">
                <span className="horde-difficulty-row-label">{LEVEL_LABEL[l]}</span>
                <span className="horde-difficulty-row-desc">
                  <LevelSummary settings={settings} plain />
                </span>
              </span>
              {active && (
                <Check
                  className="horde-difficulty-row-check"
                  aria-hidden
                  width={18}
                  height={18}
                  strokeWidth={2}
                />
              )}
            </label>
          );
        })}
      </fieldset>

      <details className="horde-customise" open={customiseOpen}>
        <summary
          className="horde-customise-summary"
          onClick={(e) => {
            e.preventDefault();
            onToggleCustomise();
          }}
        >
          Customise
        </summary>
        {customiseOpen && (
          <div className="horde-customise-body">
            <div className="horde-customise-row">
              <span id="horde-life-label">Shared life</span>
              <Stepper
                value={effective.life}
                min={10}
                max={300}
                step={5}
                ariaLabelledBy="horde-life-label"
                onChange={(v) => patch({ life: v })}
              />
            </div>
            <div className="horde-customise-row">
              <span id="horde-library-label">Horde library</span>
              <Stepper
                value={effective.librarySize}
                min={20}
                max={200}
                step={5}
                ariaLabelledBy="horde-library-label"
                onChange={(v) => patch({ librarySize: v })}
              />
            </div>
            <div className="horde-customise-row">
              <span id="horde-setup-turns-label">Setup turns</span>
              <Stepper
                value={effective.setupTurns}
                min={0}
                max={6}
                step={1}
                ariaLabelledBy="horde-setup-turns-label"
                onChange={(v) => patch({ setupTurns: v })}
              />
            </div>
            <div className="horde-customise-row">
              <span>Reveal rule</span>
              <SelectMenu<RevealChoice>
                ariaLabel="Reveal rule"
                value={revealChoice(effective.reveal)}
                onChange={(v) => patch({ reveal: revealModeFor(v, horde.settings?.reveal) })}
                options={revealOptions(horde.settings?.reveal)}
              />
            </div>
            {hasBosses && (
              <SwitchRow
                label="Bosses"
                hint="Bosses join the fight partway through the library."
                checked={effective.bossTicks.length > 0}
                onChange={(on) =>
                  patch({
                    bossTicks: on ? hordeSettingsFor(horde.id, level, survivorCount).bossTicks : [],
                  })
                }
              />
            )}
            {horde.settings?.safeZone !== 'off' && (
              <SwitchRow
                label="Safe zone"
                hint="The first reveals skip late-game threats."
                checked={effective.safeZone !== 'off'}
                onChange={(on) =>
                  patch({
                    safeZone: on
                      ? hordeSettingsFor(horde.id, level, survivorCount).safeZone
                      : 'off',
                  })
                }
              />
            )}
          </div>
        )}
      </details>

      {warnings.length > 0 && (
        <div className="horde-ban-warning" role="status">
          {warnings.map((w) => (
            <span key={`${w.seatName}-${w.cardName}`}>
              {w.seatName}: {w.cardName} is on the Horde ban list.
            </span>
          ))}
        </div>
      )}
    </>
  );
}
