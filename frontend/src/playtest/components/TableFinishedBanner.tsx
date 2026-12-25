import { GAME_OVER_NO_WINNER } from '@/lib/play/shared-copy';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { usePlayStore } from '@/store/play';
import { coopResultLabel } from '@/lib/horde/horde-records';
import './TableFinishedBanner.css';
import { Button } from '@/components/shared/Button';

/**
 * The persistent counterpart to TableMoments' win ceremony (E351). That
 * celebration is transient — it auto-dismisses, and deliberately never fires
 * on a mount into an already-finished game (see its own doc comment). Once
 * it's gone, or for a seat that reloads straight into a finished table,
 * nothing else on this board said the game was over: every non-host seat
 * stayed on a live-looking battlefield with no notice and no way off it.
 *
 * Not edge-triggered — renders for as long as the linked online game's
 * `status` is `'finished'`, so both "I watched it happen" and "I just got
 * here" show the same thing. States the result the way `/play`'s
 * `FinishedPanel` does (same winner/draw copy), so the host on `/play` and
 * every other seat on this board agree on one outcome. Non-modal by design
 * (no backdrop, no focus trap — mirrors `TakebackConsentPrompt`): a player
 * mid-drag or with a menu open keeps whatever they're doing; this floats
 * above it without displacing or interrupting anything.
 */
export function TableFinishedBanner({ hordeSheet = false }: { hordeSheet?: boolean }) {
  const online = usePlayStore((s) => s.online);
  const leaveOnline = usePlayStore((s) => s.leaveOnline);
  const navigate = useNavigate();

  // A horde fought to its end is announced by the Horde end sheet instead (its
  // own "Leave table" button covers this banner's one job), never both at once.
  // One the host ended by hand has no sheet, whatever result they gave (E1210).
  if (!online || online.status !== 'finished' || hordeSheet) return null;
  const coop = coopResultLabel(online);

  const winner =
    online.winnerSeat == null
      ? null
      : (online.players.find((p) => p.seat === online.winnerSeat) ?? null);

  const handleLeave = () => {
    void leaveOnline();
    navigate('/play');
  };

  return createPortal(
    <div className="playtest-finished-banner">
      <div className="playtest-finished-banner__panel" role="status">
        <span className="playtest-finished-banner__headline">
          {coop ?? (winner ? `${winner.name} wins the game` : GAME_OVER_NO_WINNER)}
        </span>
        <Button variant="primary" onClick={handleLeave} className="playtest-finished-banner__leave">
          Leave table
        </Button>
      </div>
    </div>,
    document.body
  );
}
