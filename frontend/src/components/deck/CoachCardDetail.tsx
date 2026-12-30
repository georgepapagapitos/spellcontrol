import type { JSX } from 'react';
import './CoachCardDetail.css';
import { AiMarker } from './AiMarker';
import { SubstituteOptions } from './SubstituteOptions';
import {
  priceText,
  rowFacts,
  rowReason,
  sentence,
  type RowCopyContext,
} from '@/lib/coach/coach-row-copy';
import type { Change } from '@/lib/coach/deck-change';

/**
 * What a Coach row no longer shows, as the preview's lead section: why in full,
 * what it replaces, the price, the other owned options. The preview's action bar
 * carries Add / Swap / Cut, Fit & cut and Not for this deck.
 */
export function CoachCardDetail({
  change,
  ctx,
  onPreview,
  onAct,
  acting,
}: {
  change: Change;
  ctx: RowCopyContext;
  onPreview: (name: string) => void;
  onAct: (change: Change) => void;
  acting: (name: string) => boolean;
}): JSX.Element {
  const out = change.type === 'swap' ? change.inName : undefined;
  const price = priceText(change);
  const reason = rowReason(change, ctx);
  const facts = rowFacts(change, ctx).map((f) => f.text);
  // Measured lines only: the factors that grade a card stay off this tab.
  const drawn = change.role !== 'cardDraw' || ctx.draws?.(change.name);
  const factors =
    change.whyFactors?.filter(
      (f) => !f.claim && (drawn || !/card (draw|advantage)/i.test(f.text))
    ) ?? [];
  return (
    <div className="coach-detail">
      {reason && <p className="coach-detail-reason">{reason}</p>}
      {/* The engine's own sentence, where the short reason paraphrases it (a combo
          lists every piece; a bracket move names the rule). */}
      {(change.lane === 'combos' || change.lane === 'bracket-fit') && change.reason && (
        <p className="coach-detail-line">{sentence(change.reason)}</p>
      )}
      {factors.length > 0 && (
        <ul className="coach-detail-factors">
          {factors.map((f) => (
            <li key={f.text} className={`is-${f.tone}`}>
              {sentence(f.text)}
            </li>
          ))}
        </ul>
      )}
      {/* A land's or a bracket move's line already opens with what it replaces. */}
      {out && !change.pairedCut && !reason.startsWith('Replaces ') && (
        <p className="coach-detail-line">Replaces {out}.</p>
      )}
      {/* A paired cut's preview opens on the card leaving, and these facts are
          about the card coming in: name it. */}
      {facts.length > 0 && (
        <p className="coach-detail-line">
          {change.pairedCut ? `${change.name}: ` : ''}
          {facts.join('. ')}.
        </p>
      )}
      {change.ownership === 'owned' && price && (
        <p className="coach-detail-line">Price: {price}.</p>
      )}
      {/* A short deck's line is already among the facts above. */}
      {change.contention && !change.contentionShort && (
        <p className="coach-detail-line">{sentence(change.contention)}</p>
      )}
      {change.leanNote && <p className="coach-detail-line">{sentence(change.leanNote)}</p>}
      {change.aiWhy && (
        <p className="coach-detail-line">
          <AiMarker label="AI agrees" /> {change.aiWhy}
        </p>
      )}
      {change.alternatives && change.alternatives.length > 0 && (
        <SubstituteOptions
          alternatives={change.alternatives}
          commanderName={ctx.commander}
          onPreview={onPreview}
          onAct={onAct}
          acting={acting}
        />
      )}
    </div>
  );
}
