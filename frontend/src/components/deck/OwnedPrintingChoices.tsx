// The Collection tab's printing choice: every printing of the card the player
// owns, as art tiles, each one an add of that exact printing and finish. A
// printing whose copies all sit in other decks or cubes stays listed (you
// own it, and the tile says where it is) but can't be added from here:
// nothing moves out of another deck without its own explicit step.
import { useState } from 'react';
import { CardThumb } from '@/components/card/CardThumb';
import { Button } from '@/components/shared/Button';
import { FINISH_LABELS } from '@/lib/scanner/scanner-feedback';
import { ownedPrintingDetail, ownedPrintingStatus, type OwnedPrinting } from './owned-printings';

const PAGE = 8;

export function OwnedPrintingChoices({
  id,
  name,
  printings,
  disabled,
  onPick,
}: {
  id: string;
  name: string;
  printings: OwnedPrinting[];
  /** The card is at its copy limit: every tile reads, none adds. */
  disabled?: boolean;
  onPick: (printing: OwnedPrinting) => void;
}) {
  const [visible, setVisible] = useState(PAGE);
  const labelId = `${id}-label`;
  return (
    <div className="inline-card-search-printings owned-printing-choices" id={id}>
      <p className="owned-printing-choices-label" id={labelId}>
        Add from your printings
      </p>
      <ul className="inline-card-search-printing-list" aria-labelledby={labelId}>
        {printings.slice(0, visible).map((p) => {
          const finish = p.finish === 'nonfoil' ? null : FINISH_LABELS[p.finish];
          const status = ownedPrintingStatus(p);
          const detail = ownedPrintingDetail(p);
          const where = p.setName
            ? `${p.setName} #${p.collectorNumber}`
            : `${p.setCode} #${p.collectorNumber}`;
          return (
            <li key={p.key}>
              <button
                type="button"
                className="inline-card-search-printing owned-printing"
                disabled={disabled || p.free === 0}
                aria-label={`Add ${name}, ${where}${finish ? `, ${finish}` : ''}. ${detail}`}
                title={`${p.setName || p.setCode} · ${p.setCode} #${p.collectorNumber}\n${detail}`}
                onClick={() => onPick(p)}
              >
                {p.image ? (
                  <CardThumb
                    src={p.image}
                    alt=""
                    decorative
                    className="collection-grid-item inline-card-search-printing-frame"
                  />
                ) : (
                  <span
                    className="collection-grid-item inline-card-search-printing-frame is-empty"
                    aria-hidden
                  />
                )}
                <span className="inline-card-search-printing-set">
                  {p.setCode} #{p.collectorNumber}
                </span>
                {finish && <span className="inline-card-search-printing-price">{finish}</span>}
                <span className="inline-card-search-printing-set-name owned-printing-status">
                  {status}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {printings.length > visible && (
        <Button
          className="inline-card-search-more inline-card-search-more--printings"
          onClick={() => setVisible((v) => v + PAGE)}
        >
          Show {Math.min(PAGE, printings.length - visible)} more printings
        </Button>
      )}
    </div>
  );
}
