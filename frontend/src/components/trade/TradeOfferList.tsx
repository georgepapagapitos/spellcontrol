import './TradeOfferList.css';
import { useId, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { X } from 'lucide-react';
import { UserAvatar } from '@/components/profile/UserAvatar';
import { formatMoney } from '@/lib/collection/format-money';
import { formatRelativeTime } from '@/lib/util/format-time';
import {
  describeLinePrice,
  describeNet,
  printingKey,
  splitSideValue,
  useFloorPrices,
  usePrintingPrices,
  type SideValue,
} from '@/lib/trade/trade-value';
import { toast } from '../../store/toasts';
import {
  acceptTrade,
  declineTrade,
  removeTrade,
  withdrawTrade,
  TradeConflictError,
  type TradeCard,
  type TradeOffer,
} from '@/lib/trade/trades-client';
import { useCollectionStore } from '../../store/collection';
import { groupOwnedForTrade, type OwnedTradeLine } from '@/lib/trade/trade-picker';
import { settleTrade, settlementRefusal } from '@/lib/trade/use-trade-settlement';
import { currentWipeEpoch } from '@/lib/sync/wipe-epoch';
import { resolveTradePreview } from '@/lib/trade/trade-preview';
import { TradeOfferCardTile } from './TradeOfferCardTile';
import { TradePreviewCarousel, type TradePreviewState } from './TradePreviewCarousel';
import { formatLocation, useCardLocations, type CardLocation } from '@/lib/binder/card-locations';
import { TradeIncomingReview, type AcceptChoice } from './TradeIncomingReview';
import { useConfirm } from '@/components/overlays/use-confirm';
import { Button, IconButton } from '@/components/shared/Button';
import { EmptyState } from '@/components/shared/EmptyState';
import { Surface } from '@/components/shared/Surface';

const STATUS_LABEL: Record<TradeOffer['status'], string> = {
  proposed: 'Waiting',
  accepted: 'Accepted',
  declined: 'Declined',
  withdrawn: 'Withdrawn',
};

/**
 * The pill answers "whose move is it?". A bare "Waiting" read identically on
 * an offer waiting on YOU and one waiting on THEM, which on the friend hub
 * (no status groups) put the same word on opposite situations one row apart.
 */
function statusLabel(offer: TradeOffer): string {
  if (offer.status === 'proposed') return offer.mine ? 'Waiting on them' : 'Your call';
  return STATUS_LABEL[offer.status];
}

/** A finished trade the viewer may take off their list: answered either way,
 *  or accepted AND already settled into this collection. An accepted trade
 *  still settling stays put, since the settlement sweep reads the list. */
function isRemovable(offer: TradeOffer): boolean {
  if (offer.status === 'declined' || offer.status === 'withdrawn') return true;
  return offer.status === 'accepted' && offer.settled;
}

interface Props {
  offers: TradeOffer[];
  /** Re-fetch after any transition, so a losing race corrects itself. */
  onChanged: () => void;
  /** Opens the composer prefilled as a counter to this offer. */
  onCounter?: (offer: TradeOffer) => void;
  /**
   * Head each card with the counterparty's avatar + name, linked to their hub.
   * Off inside a friend's own hub — the page already names who you're looking
   * at, and a row of links back to the current page is noise. On in `/trades`,
   * where consecutive rows can be different people.
   */
  linkCounterparty?: boolean;
  /** Accessible name for the list. Defaults to the friend-hub wording. */
  label?: string;
}

/**
 * A list of trade offers, newest first — the thread with one friend on their
 * hub, or one status group of the `/trades` index.
 *
 * Accepting is the one action with real weight — it resolves which of the
 * viewer's physical copies are going, then settles both halves into their
 * collection immediately. Everything else is a status change.
 */
export function TradeOfferList({ offers, onChanged, onCounter, linkCounterparty, label }: Props) {
  // Grouped ONCE for the whole list rather than per card: a real collection is
  // ~11.5k rows, and every offer in a group asks the same question of it.
  const cards = useCollectionStore((s) => s.cards);
  const ownedByKey = useMemo(() => {
    const map = new Map<string, OwnedTradeLine>();
    for (const line of groupOwnedForTrade(cards)) {
      map.set(line.oracleId || `name:${line.name.toLowerCase()}`, line);
    }
    return map;
  }, [cards]);

  /**
   * Where a settled trade's incoming cards ended up, so a row can say which
   * binder and page to file them in.
   *
   * "Settled — your collection is up to date" was true and useless: this app's
   * whole premise is PHYSICAL binders, and the thing you actually do after a
   * trade is put a handful of cards away. Binder routing already placed them
   * the moment settlement added them; this reads the answer back out.
   *
   * Built only when an offer in this list can use it — it materializes the
   * whole collection, which a list of unsettled offers must not pay for.
   */
  const locationsNeeded = offers.some(
    (o) => o.status === 'accepted' && o.settled && o.receive.length > 0
  );
  // Empty when no binders exist: nothing to file into, and the note falls back.
  const locations = useCardLocations(locationsNeeded).byOracleId;

  if (offers.length === 0) {
    return <EmptyState className="trade-offers-empty" tagline="No trades yet." />;
  }

  return (
    <ul className="list-stack list-stack--loose" aria-label={label ?? 'Trade offers'}>
      {offers.map((offer) => (
        <li key={offer.id}>
          <TradeOfferCard
            offer={offer}
            onChanged={onChanged}
            onCounter={onCounter}
            linkCounterparty={linkCounterparty}
            ownedByKey={ownedByKey}
            locations={locations}
          />
        </li>
      ))}
    </ul>
  );
}

function TradeOfferCard({
  offer,
  onChanged,
  onCounter,
  linkCounterparty,
  ownedByKey,
  locations,
}: {
  offer: TradeOffer;
  onChanged: () => void;
  onCounter?: (offer: TradeOffer) => void;
  linkCounterparty?: boolean;
  ownedByKey: Map<string, OwnedTradeLine>;
  /** Oracle id → binder + page, built once per list; null when no row needs it. */
  locations: Map<string, CardLocation>;
}) {
  const [busy, setBusy] = useState(false);
  // Non-null while the viewer is reviewing an incoming offer; a snapshot, so a
  // sync landing mid-review can't reshuffle the copies under their thumb.
  const [reviewing, setReviewing] = useState<{ choices: AcceptChoice[]; missing: string[] } | null>(
    null
  );
  // Non-null while the card-preview carousel is open over this offer.
  const [preview, setPreview] = useState<TradePreviewState | null>(null);
  const headingId = useId();
  const { confirm, dialog: confirmDialog } = useConfirm();

  /**
   * Open the carousel on the tapped card, spanning the WHOLE offer — give side
   * then get side, in reading order. A trade is one decision about a set of
   * cards, so being able to swipe from what you're giving straight into what
   * you're getting is the point; a per-chip single-card modal would make you
   * close and re-open for every card in the deal.
   */
  async function inspect(card: TradeCard) {
    const all = [...offer.give, ...offer.receive];
    const { cards, indexOf, slideNotes } = await resolveTradePreview(all);
    if (cards.length === 0) {
      toast.show({ message: "Couldn't load these cards right now.", tone: 'warn' });
      return;
    }
    // A card whose own lookup failed is not in the carousel; open at the
    // nearest slide rather than refusing, so one bad card can't block the rest.
    const at = indexOf(card);
    setPreview({ cards, index: at >= 0 ? at : 0, slideNotes });
  }

  const who = offer.counterpartyDisplayName || `@${offer.counterpartyUsername}`;
  const canAnswer = offer.status === 'proposed' && !offer.mine;
  const canWithdraw = offer.status === 'proposed' && offer.mine;
  // A settled accepted trade is done; an unsettled one is mid-flight and the
  // app-level runner is about to apply it, so no manual affordance is offered.
  const showSettling = offer.status === 'accepted' && !offer.settled;
  const refusal = showSettling ? settlementRefusal(offer) : undefined;
  // A finished trade is a ledger line, not a decision: it drops the note and
  // the net, tightens up, and gains Remove. Anything still in motion keeps
  // the full card.
  const compact = isRemovable(offer);
  const give = useSideValue(offer.give);
  const receive = useSideValue(offer.receive);
  const net = compact ? null : describeNet(give, receive);

  async function run(action: () => Promise<unknown>, failure: string) {
    setBusy(true);
    try {
      await action();
    } catch (err) {
      if (err instanceof TradeConflictError) {
        toast.show({ message: err.message, tone: 'warn' });
      } else {
        toast.show({ message: err instanceof Error ? err.message : failure, tone: 'error' });
      }
    } finally {
      setBusy(false);
      onChanged();
    }
  }

  // Declining and withdrawing are final on the server (no restore endpoint,
  // E501), so each asks first, per the verb contract (STYLE_GUIDE § Delete and
  // remove: only an action nothing can reverse confirms). Accept has its own
  // step, and Remove only hides a finished trade from this side's list.
  async function decline(): Promise<boolean> {
    const ok = await confirm({
      title: `Decline the trade from ${who}?`,
      body: `${who} will see it as declined. This can't be undone.`,
      confirmLabel: 'Decline',
      danger: true,
    });
    if (ok) await run(() => declineTrade(offer.id), "Couldn't decline the trade. Try again.");
    return ok;
  }

  async function withdraw() {
    const ok = await confirm({
      title: `Withdraw your offer to ${who}?`,
      body: `${who} can no longer accept it. This can't be undone.`,
      confirmLabel: 'Withdraw',
      danger: true,
    });
    if (ok) await run(() => withdrawTrade(offer.id), "Couldn't withdraw the trade. Try again.");
  }

  /**
   * Accepting has to name the exact copies this person is handing over. The
   * offer asked oracle-level (the proposer picked from an oracle-level view of
   * this collection), so we resolve against what is actually owned right now —
   * and refuse rather than send a half-resolved deal if a card is gone.
   */
  function resolveAsk(): { choices: AcceptChoice[]; missing: string[] } {
    const choices: AcceptChoice[] = [];
    const missing: string[] = [];
    for (const asked of offer.give) {
      const line = ownedByKey.get(asked.oracleId || `name:${asked.name.toLowerCase()}`);
      if (!line || line.copies.length < asked.quantity) {
        missing.push(asked.name);
        continue;
      }
      choices.push({ asked, line });
    }
    return { choices, missing };
  }

  async function commit(resolved: TradeCard[]) {
    await run(async () => {
      const session = currentWipeEpoch();
      const updated = await acceptTrade(offer.id, resolved);
      // Settle straight away: they just clicked accept, so the intent is
      // unambiguous and waiting for the background runner would leave their
      // collection visibly stale.
      await settleTrade(updated, session);
    }, "Couldn't accept the trade. Try again.");
    setReviewing(null);
  }

  return (
    <Surface
      as="article"
      variant="framed"
      className={`trade-offer-card${compact ? ' is-compact' : ''}`}
      aria-labelledby={headingId}
    >
      <header className="trade-offer-head">
        <h4 className={`trade-offer-title${linkCounterparty ? ' has-link' : ''}`} id={headingId}>
          {linkCounterparty ? (
            // The person is the anchor, not the sentence — `/trades` mixes
            // people, so the row's job is "who, and which way round".
            <Link to={`/friends/${offer.counterpartyId}`} className="trade-offer-who">
              <UserAvatar name={who} size={28} />
              <span className="trade-offer-who-text">
                <span className="truncate-name trade-offer-who-name">{who}</span>
                <span className="trade-offer-who-dir">
                  {offer.mine ? 'You offered' : 'Offered you'}
                </span>
              </span>
            </Link>
          ) : offer.mine ? (
            `You offered ${who}`
          ) : (
            `${who} offered you`
          )}
        </h4>
        <span className="trade-offer-meta">
          <span
            className={`trade-offer-status is-${offer.status}`}
            data-testid={`trade-status-${offer.id}`}
          >
            {statusLabel(offer)}
          </span>
          <TradeOfferAge offer={offer} />
        </span>
        {compact && (
          // Per-side: the other person keeps their copy, so there is nothing
          // to confirm and nothing to undo but a list entry.
          <IconButton
            className="trade-offer-remove"
            title="Remove from your list"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await removeTrade(offer.id);
                toast.show({ message: 'Removed from your trades', tone: 'success' });
              }, "Couldn't remove the trade. Try again.")
            }
            label={`Remove this trade with ${who} from your list`}
            icon={<X width={16} height={16} />}
          />
        )}
      </header>

      {/* Two columns of a balance sheet: each line priced beside its card, each
          side totalled at the foot of its column, the net under both. The
          labels carry the direction, so there is no arrow between them. */}
      <div className="trade-offer-sides">
        <TradeOfferSide
          label="You give"
          cards={offer.give}
          value={give}
          compact={compact}
          onInspect={inspect}
        />
        <TradeOfferSide
          label="You get"
          cards={offer.receive}
          value={receive}
          compact={compact}
          onInspect={inspect}
        />
      </div>

      {!compact && offer.note && <p className="trade-offer-note">“{offer.note}”</p>}

      {showSettling && (
        <p className="trade-offer-settling" role="status">
          {refusal ? `Not in your collection yet. ${refusal}` : 'Adding to your collection…'}
        </p>
      )}
      {offer.status === 'accepted' && offer.settled && (
        <SettledNote cards={offer.receive} locations={locations} />
      )}

      {(net || canAnswer || canWithdraw) && (
        // The bottom line: what the deal comes to, and what you can do about it.
        <div className="trade-offer-foot">
          {net && <p className="trade-offer-net">{net}</p>}
          {(canAnswer || canWithdraw) && (
            <div className="trade-offer-actions">
              {canAnswer && (
                // Accepting moves cards out of your binders, so a list row only
                // opens the review; the deal, the decks it touches and the copies
                // that leave are all on that sheet before anything commits.
                <Button
                  variant="primary"
                  disabled={busy}
                  onClick={() => setReviewing(resolveAsk())}
                >
                  Review offer
                </Button>
              )}
              {canWithdraw && (
                <Button disabled={busy} onClick={() => void withdraw()}>
                  {busy ? 'Working…' : 'Withdraw'}
                </Button>
              )}
            </div>
          )}
        </div>
      )}

      {preview && (
        <TradePreviewCarousel
          state={preview}
          onIndexChange={(i) => setPreview((p) => (p ? { ...p, index: i } : p))}
          onClose={() => setPreview(null)}
        />
      )}

      {reviewing && (
        <TradeIncomingReview
          who={who}
          note={offer.note}
          asks={offer.give}
          receive={offer.receive}
          receiveValue={receive}
          choices={reviewing.choices}
          missing={reviewing.missing}
          busy={busy}
          onClose={() => setReviewing(null)}
          onAccept={(resolved) => void commit(resolved)}
          onDecline={() => {
            void decline().then((done) => {
              if (done) setReviewing(null);
            });
          }}
          onCounter={
            onCounter
              ? () => {
                  setReviewing(null);
                  onCounter(offer);
                }
              : undefined
          }
        />
      )}

      {confirmDialog}
    </Surface>
  );
}

/**
 * What a settled trade leaves you to do.
 *
 * The cards are already in the collection — the useful remaining fact is which
 * binder and page each one goes in, which is the difference between "your data
 * is updated" and "here is what to do with the pile in your hand". Binder
 * routing placed them at settlement; this reads that back.
 *
 * Falls back to the plain confirmation whenever routing has no answer — no
 * binders defined, or every incoming card landed uncategorized. Saying nothing
 * would leave the row with no settled state at all.
 */
function SettledNote({
  cards,
  locations,
}: {
  cards: TradeCard[];
  locations: Map<string, CardLocation>;
}) {
  const filed = cards
    .map((card) => ({ card, where: card.oracleId ? locations.get(card.oracleId) : undefined }))
    .filter((row): row is { card: TradeCard; where: CardLocation } => row.where !== undefined);

  if (filed.length === 0) {
    return (
      <p className="trade-offer-settled" role="status">
        Settled: your collection is up to date.
      </p>
    );
  }

  // A trade is usually a handful of cards, but the wire shape allows 40 lines
  // a side — named in full that is a paragraph, not a note.
  const NAMED = 3;
  const shown = filed.slice(0, NAMED);
  const rest = filed.length - shown.length;

  return (
    <p className="trade-offer-settled" role="status">
      Settled: file{' '}
      {shown.map(({ card, where }, i) => (
        <span key={card.oracleId || card.name}>
          {i > 0 && ', '}
          <strong className="trade-offer-filed-card">{card.name}</strong> in{' '}
          {/* Looked up by card, not by the copy that arrived: page, not pocket. */}
          {formatLocation({
            binderName: where.binderName,
            pageNum: where.pageNum,
            volume: where.volume,
          })}
        </span>
      ))}
      {rest > 0 && `, and ${rest} more`}.
    </p>
  );
}

/**
 * How old this offer is.
 *
 * An offer carried no time at all, so one sent an hour ago and one sent six
 * weeks ago read identically — on a page whose whole premise is a queue that
 * decays. Age is the difference between "they're waiting on me" and "this is
 * stale, decline it".
 *
 * A still-open offer is dated from when it was SENT (how long someone has been
 * waiting); a resolved one from when it was ANSWERED (`resolvedAt`, falling
 * back to `updatedAt` for rows written before that column existed) — "declined
 * 3 weeks ago" is the fact, not when the proposal happened to start.
 */
function TradeOfferAge({ offer }: { offer: TradeOffer }) {
  const open = offer.status === 'proposed';
  const stamp = open ? offer.createdAt : (offer.resolvedAt ?? offer.updatedAt);
  if (!stamp) return null;
  return (
    <time
      className="trade-offer-age"
      dateTime={new Date(stamp).toISOString()}
      // The exact moment on hover/long-press — the relative form is the
      // scannable one, but "which Thursday" is sometimes the actual question.
      title={new Date(stamp).toLocaleString()}
    >
      {formatRelativeTime(stamp)}
    </time>
  );
}

/**
 * What one side of an offer is worth.
 *
 * A copy pinned down to a printing (`scryfallId` + `finish`) is priced EXACTLY:
 * from the device-local price cache when this device has owned that printing
 * (which keeps working after the card has left the collection), else by looking
 * that printing up. A side still oracle-level (an any-printing ask, before it's
 * accepted) has no printing to price, so it falls back to the cheapest-printing
 * floor and is labeled "from". Never renders a bare 0 for "unknown": the whole
 * point of putting a number here is that it can be trusted.
 */
interface PricedSide extends SideValue {
  /** One line's price, for the row beside its card. */
  line: (card: TradeCard) => string;
}

function useSideValue(cards: TradeCard[]): PricedSide {
  const { exact, needPrinting, needFloor } = useMemo(() => splitSideValue(cards), [cards]);
  const names = useMemo(() => needFloor.map((c) => c.name), [needFloor]);
  const { prices: floors, pending: floorPending } = useFloorPrices(names);
  const { prices: printings, pending: printingPending } = usePrintingPrices(needPrinting);

  const line = (card: TradeCard) => describeLinePrice(card, floors, printings);
  if (names.length === 0 && needPrinting.length === 0)
    return { text: formatMoney(exact), amount: exact, estimate: false, line };
  if (floorPending || printingPending)
    return { text: '…', amount: null, estimate: true, line: () => '…' };

  const looked = needPrinting.reduce((sum, c) => sum + (printings.get(printingKey(c)) ?? 0), 0);
  const floor = needFloor.reduce((sum, c) => sum + (floors.get(c.name) ?? 0) * c.quantity, 0);
  const anyUnknown =
    names.some((n) => (floors.get(n) ?? null) === null) ||
    needPrinting.some((c) => (printings.get(printingKey(c)) ?? null) === null);
  const total = exact + looked + floor;
  // "+?" when something could not be priced at all — better an admitted gap
  // than a total that quietly omits a card.
  const suffix = anyUnknown ? ' +?' : '';
  if (names.length === 0 && !anyUnknown)
    return { text: formatMoney(total), amount: total, estimate: false, line };
  // Nothing on the side could be priced (a zero price counts as none, in
  // `trade-value.ts`, so a zero total means none came back): "from $0.00 +?" reads as a price, it isn't one.
  if (anyUnknown && total === 0) return { text: 'No price', amount: null, estimate: true, line };
  return {
    line,
    text:
      names.length > 0 ? `from ${formatMoney(total)}${suffix}` : `${formatMoney(total)}${suffix}`,
    amount: anyUnknown ? null : total,
    estimate: true,
  };
}

function TradeOfferSide({
  label,
  cards,
  value,
  compact,
  onInspect,
}: {
  label: string;
  cards: TradeCard[];
  value: PricedSide;
  compact: boolean;
  onInspect: (card: TradeCard) => void;
}) {
  const headingId = useId();
  return (
    <div className="trade-offer-side">
      {/* headingId stays on the label text alone — the value must not leak into
          the card list's accessible name ("$40.00 You give"). */}
      <p className="trade-offer-side-label">
        <span id={headingId}>{label}</span>
        {compact && <span className="trade-offer-side-value">{value.text}</span>}
      </p>
      {cards.length === 0 ? (
        <p className="trade-offer-side-nothing">Nothing</p>
      ) : (
        <ul className="trade-offer-side-cards" aria-labelledby={headingId}>
          {cards.map((card) => (
            <li
              key={`${card.oracleId || card.name}|${card.copies[0]?.scryfallId ?? ''}|${card.copies[0]?.finish ?? ''}`}
            >
              <TradeOfferCardTile card={card} compact={compact} onInspect={onInspect} />
              {!compact && <span className="trade-offer-line-price">{value.line(card)}</span>}
            </li>
          ))}
        </ul>
      )}
      {!compact && (
        // The foot of the column, ruled off like a receipt total.
        <p className="trade-offer-side-total">
          <span>Total</span>
          <span className="trade-offer-side-value">{value.text}</span>
        </p>
      )}
    </div>
  );
}
