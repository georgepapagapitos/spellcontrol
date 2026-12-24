import type { JSX } from 'react';
import { useOwnedCardThumb } from '@/lib/cards/owned-printing';
import { formatMoney } from '@/lib/collection/format-money';

/** One card in the Left out list: its art opens the preview. */
export function LeftOutItem({
  name,
  price,
  why,
  onPreview,
}: {
  name: string;
  price: number | null;
  why: string;
  onPreview: () => void;
}): JSX.Element {
  const thumb = useOwnedCardThumb(name);
  return (
    <li className="upgrade-plan-leftout-item">
      <button
        type="button"
        className="upgrade-plan-leftout-art"
        data-peek-name={name}
        onClick={onPreview}
        aria-label={`Preview ${name}`}
      >
        {thumb && <img src={thumb} alt="" loading="lazy" />}
      </button>
      <span className="upgrade-plan-leftout-text">
        <span className="upgrade-plan-leftout-name">
          {name}
          {price != null && (
            <span className="upgrade-plan-leftout-price">{formatMoney(price)}</span>
          )}
        </span>
        <span className="upgrade-plan-leftout-why">{why}</span>
      </span>
    </li>
  );
}
