import { useState } from 'react';
import { VARIABLE_POWER_CEILING, variablePowerCount, type AttackerGroup } from '@/lib/horde';
import { Button } from '@/components/shared/Button';

interface Props {
  attackers: number;
  power: number;
  groups: readonly AttackerGroup[];
  onTake(damage: number): void;
  /** One line in the phone band's wording ("Attacks · 7 power"), for a short
   *  screen where the full sentence wraps taller than the reserved strip. */
  compact?: boolean;
}

/**
 * The damage-total banner (design point 4): the horde's total, a numeric
 * field prefilled with it, and a primary "Take N" — or "Skip" once the
 * field reads 0, since nothing got through. `power` is only the attackers'
 * own power: a lord's bonus (Muscle Sliver, Bad Moon) and a `*`/`*` attacker
 * count for nothing in it, so the field accepts a higher number and the
 * total is named as the base one (E1204, #2178).
 */
export function HordeAttackBanner({ attackers, power, groups, onTake, compact }: Props) {
  // Follows the attackers (one destroyed mid-combat) until a number is typed.
  const [typed, setTyped] = useState<number | null>(null);
  const value = typed ?? power;
  const variable = variablePowerCount(groups);

  return (
    <div className="horde-attack-banner" role="status">
      {compact ? (
        <p>
          Attacks · {power} base power{variable > 0 ? ` + ${variable} variable` : ''}
        </p>
      ) : (
        <p>
          The horde attacks: {attackers} creature{attackers === 1 ? '' : 's'}, {power} base power
          {variable > 0 ? `, plus ${variable} with variable power` : ''}. How much got through?
        </p>
      )}
      <div className="horde-attack-banner-input">
        <label htmlFor="horde-attack-amount">Damage</label>
        <input
          id="horde-attack-amount"
          // Not `type="number"`: Chrome/Edge's native spin buttons render
          // INSIDE the content box and eat into the visible text area, so
          // even a correctly-sized `content-box` width still clipped a
          // two-digit value ("14" as "1") — the digit-only text field the
          // damage sheet already uses for the same reason.
          type="text"
          inputMode="numeric"
          value={value}
          onFocus={(e) => e.target.select()}
          onChange={(e) => {
            const raw = e.target.value;
            if (raw !== '' && !/^\d+$/.test(raw)) return;
            setTyped(raw === '' ? 0 : Math.max(0, Math.min(VARIABLE_POWER_CEILING, Number(raw))));
          }}
        />
      </div>
      <div className="horde-attack-banner-actions">
        {value === 0 ? (
          <Button variant="primary" onClick={() => onTake(0)}>
            Skip
          </Button>
        ) : (
          <Button variant="primary" onClick={() => onTake(value)}>
            Take {value}
          </Button>
        )}
      </div>
    </div>
  );
}
