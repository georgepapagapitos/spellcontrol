// The Collection tab's printing choice: every printing of the card the player
// owns, as art tiles, each one an add of that exact printing and finish. A
// printing whose copies all sit in other decks or cubes stays listed (you
// own it, and the tile says where it is) but can't be added from here:
// nothing moves out of another deck without its own explicit step.
import { useState } from 'react';
import { CardThumb } from '@/components/card/CardThumb';
import { Button } from '@/components/shared/Button';
import { FINISH_LABELS } from '@/lib/scanner/scanner-feedback';
import {
  canAddPrinting,
  ownedPrintingDetail,
  ownedPrintingStatus,
  type OwnedPrinting,
} from './owned-printings';
import '@/styles/inline-card-search.css';

const PAGE = 8;

export function OwnedPrintingChoices({
  id,
  name,
  printings,
  atLimit,
  pending,
  onPick,
}: {
  id: string;
  name: string;
  printings: OwnedPrinting[];
  /** The card is at its copy limit: every tile reads, none adds. */
  atLimit?: boolean;
  /** An add of this card is resolving. */
  pending?: boolean;
  onPick: (printing: OwnedPrinting) => void;
}) {
  const [visible, setVisible] = useState(PAGE);
  // The tile the pending add came from, for its aria-busy.
  const [picked, setPicked] = useState<string | null>(null);
  const labelId = `${id}-label`;
  return (
    <div className="inline-card-search-printings owned-printing-choices" id={id}>
      <p className="owned-printing-choices-label" id={labelId}>
        {atLimit ? `${name} is at its copy limit for this deck.` : 'Add from your printings'}
      </p>
      <ul className="inline-card-search-printing-list" aria-labelledby={labelId}>
        {printings.slice(0, visible).map((p) => {
          const finish = p.finish === 'nonfoil' ? null : FINISH_LABELS[p.finish];
          const status = ownedPrintingStatus(p);
          const detail = ownedPrintingDetail(p);
          const where = p.setName
            ? `${p.setName} #${p.collectorNumber}`
            : `${p.setCode} #${p.collectorNumber}`;
          // aria-disabled, not disabled: an unavailable tile stays in the tab
          // order so its reason ("8 in Krenko") can be reached and read.
          const unavailable = atLimit || !canAddPrinting(p);
          const busy = !!pending && picked === p.key;
          return (
            <li key={p.key}>
              <button
                type="button"
                className="inline-card-search-printing owned-printing"
                aria-disabled={unavailable || undefined}
                aria-busy={busy || undefined}
                aria-label={`Add ${name}, ${where}${finish ? `, ${finish}` : ''}. ${detail}`}
                title={`${p.setName || p.setCode} · ${p.setCode} #${p.collectorNumber}\n${detail}`}
                onClick={() => {
                  if (unavailable || pending) return;
                  setPicked(p.key);
                  onPick(p);
                }}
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
                {finish && <span className="owned-printing-finish">{finish}</span>}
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
