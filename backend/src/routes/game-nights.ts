import crypto from 'crypto';
import { Router, type Request, type Response } from 'express';
import { and, eq, isNull } from 'drizzle-orm';
import { testAwareLimiter } from '../route-utils';
import { optionalAuth, requireAuth, resolveDisplayLabel } from '../auth';
import { optionalOwner, requireOwner } from '../owner-guard';
import { getDb, getPool } from '../db';
import {
  gameNightInvites,
  gameNightOptions,
  gameNightRsvps,
  gameNights,
  gameNightSeries,
  type GameNightRow,
} from '../db/schema';
import { areFriends } from '../friends/relations';
import { ORIGIN, SITE_NAME, type ShareLandingMeta } from '../shares/og';
import { notifyUser } from '../notify';

/**
 * Game nights (E123): propose a date to play, invite friends, or hand anyone
 * a link — RSVPs work without an account. A night is a *scheduling* artifact,
 * deliberately separate from `game_sessions` (the live authed game state).
 *
 * Token contract mirrors shares: unguessable, unknown tokens 404 (stealthy),
 * but a *canceled* night stays readable so a guest holding the link sees
 * "cancelled" instead of a dead page.
 */
export const gameNightsRouter: Router = Router();

const publicLimiter = testAwareLimiter({ windowMs: 60_000, max: 60 });
// Writes from unauthenticated holders of a leaked link — keep tighter than reads.
const rsvpLimiter = testAwareLimiter({ windowMs: 60_000, max: 20 });
// Host edits (create/patch/lock/poll/invites/deletes): own bucket so an RSVP
// burst at the table never starves the host.
const hostWriteLimiter = testAwareLimiter({ windowMs: 60_000, max: 20 });

const TITLE_MAX = 80;
const LOCATION_MAX = 120;
const NOTES_MAX = 500;
const NAME_MAX = 40;
const FORMAT_MAX = 40;

/** Where a night is played. Not free text: the two values drive "Start game". */
export type NightVenue = 'table' | 'online';
const VENUE_ERROR = "venue must be 'table' or 'online'.";
/** Absent means the table (every night before venues existed was one); anything else must be one of the two. */
function cleanVenue(x: unknown): NightVenue | null {
  if (x === undefined) return 'table';
  return x === 'table' || x === 'online' ? x : null;
}
const MAX_INVITES = 32;
/** Abuse bound on a public link; no real table fits more people than this. */
const MAX_RSVPS = 64;
const MAX_FUTURE_MS = 5 * 365 * 24 * 60 * 60 * 1000;
/** A night stays listed/RSVP-able until a day after it starts. */
const GRACE_MS = 24 * 60 * 60 * 1000;
/** Date-poll bounds (E124): the host proposes 2–5 slots; suggestions cap the total. */
const MIN_OPTIONS = 2;
const MAX_HOST_OPTIONS = 5;
const MAX_OPTIONS = 8;

type RsvpStatus = 'going' | 'maybe' | 'declined';

function isRsvpStatus(x: unknown): x is RsvpStatus {
  return x === 'going' || x === 'maybe' || x === 'declined';
}

function newToken(): string {
  // Same shape as share tokens: 24 bytes → 32 url-safe chars, unguessable.
  return crypto.randomBytes(24).toString('base64url');
}

/** The link a host sends a named guest invitee (E208). */
function guestInviteUrl(token: string): string {
  return `${ORIGIN}/gn/i/${token}`;
}

/** Trimmed string within [1, max] length, else null. */
function cleanRequired(x: unknown, max: number): string | null {
  if (typeof x !== 'string') return null;
  const s = x.trim();
  return s.length >= 1 && s.length <= max ? s : null;
}

/** Trimmed optional string: undefined = absent, null = invalid, '' → null value. */
function cleanOptional(x: unknown, max: number): string | null | undefined {
  if (x === undefined) return undefined;
  if (x === null) return null;
  if (typeof x !== 'string' || x.trim().length > max) return undefined as never;
  const s = x.trim();
  return s.length === 0 ? null : s;
}

function isValidStartsAt(x: unknown): x is number {
  return typeof x === 'number' && Number.isFinite(x) && x > 0 && x < Date.now() + MAX_FUTURE_MS;
}

/** IANA timezone name Intl accepts (e.g. 'America/Chicago'); anything else is dropped. */
function cleanTimezone(x: unknown): string | null {
  if (typeof x !== 'string' || x.length === 0 || x.length > 64) return null;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: x });
    return x;
  } catch {
    return null;
  }
}

interface RsvpView {
  /** Host-only removal handle (the rsvp row id) — omitted for other viewers,
   *  since a guest's rsvp id is their bearer credential. */
  id?: string;
  displayName: string;
  status: RsvpStatus;
  isHost: boolean;
  /** Present only for account-backed rsvps — lets an authed viewer friend-request
   *  another attendee. Never sent on the public (token) payload. */
  username?: string;
}

/** A poll option as sent to clients — voter display names only, never rsvp ids. */
interface OptionView {
  id: string;
  startsAt: number;
  /** Display name of the attendee who suggested it; null = host-created slot. */
  proposedBy: string | null;
  voters: string[];
  myVote: boolean;
}

/** A poll option with voter identities, for per-viewer projection. */
interface LoadedOption {
  id: string;
  startsAt: number;
  proposedBy: string | null;
  voters: Array<{ rsvpId: string; userId: string | null; displayName: string }>;
}

/** Options + votes for a set of nights, keyed by night id, slots soonest-first. */
async function loadNightOptions(nightIds: string[]): Promise<Map<string, LoadedOption[]>> {
  const byNight = new Map<string, LoadedOption[]>();
  if (nightIds.length === 0) return byNight;
  const rows = await getPool().query<{
    id: string;
    night_id: string;
    starts_at: string;
    proposed_by: string | null;
    rsvp_id: string | null;
    user_id: string | null;
    display_name: string | null;
  }>(
    `SELECT o.id, o.night_id, o.starts_at, o.proposed_by,
            v.rsvp_id, r.user_id, r.display_name
       FROM game_night_options o
       LEFT JOIN game_night_votes v ON v.option_id = o.id
       LEFT JOIN game_night_rsvps r ON r.id = v.rsvp_id
      WHERE o.night_id = ANY($1)
      ORDER BY o.starts_at ASC, o.created_at ASC, v.created_at ASC`,
    [nightIds]
  );
  const byOption = new Map<string, LoadedOption>();
  for (const r of rows.rows) {
    let option = byOption.get(r.id);
    if (!option) {
      option = {
        id: r.id,
        startsAt: Number(r.starts_at),
        proposedBy: r.proposed_by,
        voters: [],
      };
      byOption.set(r.id, option);
      const arr = byNight.get(r.night_id) ?? [];
      arr.push(option);
      byNight.set(r.night_id, arr);
    }
    if (r.rsvp_id !== null) {
      option.voters.push({
        rsvpId: r.rsvp_id,
        userId: r.user_id,
        displayName: r.display_name ?? '',
      });
    }
  }
  return byNight;
}

function toOptionViews(
  options: LoadedOption[],
  isMine: (v: { rsvpId: string; userId: string | null }) => boolean
): OptionView[] {
  return options.map((o) => ({
    id: o.id,
    startsAt: o.startsAt,
    proposedBy: o.proposedBy,
    voters: o.voters.map((v) => v.displayName),
    myVote: o.voters.some(isMine),
  }));
}

/**
 * The voter identity for poll writes is an rsvp row, so the guest credential
 * story matches RSVPs exactly: authed voters get their user row (created as
 * 'maybe' if they haven't replied — voting never overwrites a status they
 * already gave); guests present their stored rsvpId, with stale/unknown ids
 * falling through to create-with-displayName like the RSVP flow.
 */
async function resolveVoterRsvp(
  night: GameNightRow,
  user: { id: string; username: string } | undefined,
  body: Record<string, unknown>
): Promise<{ rsvp: { id: string; displayName: string } } | { error: string; status: number }> {
  const pool = getPool();
  const now = Date.now();
  if (user) {
    const displayLabel = await resolveDisplayLabel(user.id);
    const upsert = await pool.query<{ id: string; display_name: string }>(
      `INSERT INTO game_night_rsvps (id, night_id, user_id, display_name, status, created_at, updated_at)
       VALUES ($1, $2, $3, $4, 'maybe', $5, $5)
       ON CONFLICT (night_id, user_id) WHERE user_id IS NOT NULL
       DO UPDATE SET updated_at = $5
       RETURNING id, display_name`,
      [crypto.randomUUID(), night.id, user.id, displayLabel, now]
    );
    const r = upsert.rows[0];
    return { rsvp: { id: r.id, displayName: r.display_name } };
  }
  if (typeof body.rsvpId === 'string' && body.rsvpId.length > 0) {
    const found = await pool.query<{ id: string; display_name: string }>(
      `SELECT id, display_name FROM game_night_rsvps
        WHERE id = $1 AND night_id = $2 AND user_id IS NULL`,
      [body.rsvpId, night.id]
    );
    if (found.rows.length > 0) {
      const r = found.rows[0];
      return { rsvp: { id: r.id, displayName: r.display_name } };
    }
  }
  const displayName = cleanRequired(body.displayName, NAME_MAX);
  if (!displayName) {
    return { error: `displayName is required (max ${NAME_MAX} characters).`, status: 400 };
  }
  const count = await pool.query<{ n: string }>(
    `SELECT COUNT(*) AS n FROM game_night_rsvps WHERE night_id = $1`,
    [night.id]
  );
  if (Number(count.rows[0].n) >= MAX_RSVPS) {
    return { error: 'This game night is full.', status: 400 };
  }
  const id = crypto.randomUUID();
  await pool.query(
    `INSERT INTO game_night_rsvps (id, night_id, user_id, display_name, status, created_at, updated_at)
     VALUES ($1, $2, NULL, $3, 'maybe', $4, $4)`,
    [id, night.id, displayName, now]
  );
  return { rsvp: { id, displayName } };
}

/**
 * The named-guest-invite credential on this request (E208). Reads carry it in
 * a header, writes in the body — deliberately NEVER a query param, so it can't
 * land in a proxy access log the way the older `rsvpId` read does (E119).
 */
function guestInviteToken(req: Request): string | null {
  const header = req.get('X-Night-Invite');
  if (typeof header === 'string' && header.length > 0) return header;
  const body = req.body as Record<string, unknown> | undefined;
  const fromBody = body?.inviteToken;
  return typeof fromBody === 'string' && fromBody.length > 0 ? fromBody : null;
}

/**
 * A live named invite link admitting this holder to this night — minted either
 * against the night itself or against the series it belongs to (weekly links
 * are series-scoped so they survive week to week).
 *
 * Note `series_id = $3` is safely false when the night has no series: NULL
 * never equals NULL in SQL, so a night-scoped token can't leak across nights.
 */
async function hasValidGuestInvite(night: GameNightRow, token: string | null): Promise<boolean> {
  if (token === null) return false;
  const found = await getPool().query(
    `SELECT 1 FROM game_night_guest_invites
      WHERE token = $1 AND revoked_at IS NULL
        AND (night_id = $2 OR series_id = $3)
      LIMIT 1`,
    [token, night.id, night.seriesId]
  );
  return found.rows.length > 0;
}

/**
 * Whether the caller may write (RSVP / vote / suggest) to an invite-only
 * night: someone holding a named invite link, the host, an invited friend, or
 * anyone already holding an RSVP row (authed by user id, guest by their stored
 * rsvpId credential). New faces with just the *shared* link are turned away —
 * that's the point of the toggle.
 */
async function canReplyInviteOnly(
  night: GameNightRow,
  user: { id: string } | undefined,
  rsvpId: unknown,
  inviteToken: string | null
): Promise<boolean> {
  // Checked first, and for authed callers too: a host can hand the link to
  // anyone, account or not, and it admits them either way.
  if (await hasValidGuestInvite(night, inviteToken)) return true;
  const pool = getPool();
  if (user) {
    if (user.id === night.hostUserId) return true;
    const found = await pool.query(
      `SELECT 1 FROM game_night_invites WHERE night_id = $1 AND user_id = $2
       UNION ALL
       SELECT 1 FROM game_night_rsvps WHERE night_id = $1 AND user_id = $2
       LIMIT 1`,
      [night.id, user.id]
    );
    return found.rows.length > 0;
  }
  if (typeof rsvpId === 'string' && rsvpId.length > 0) {
    const found = await pool.query(
      `SELECT 1 FROM game_night_rsvps WHERE id = $1 AND night_id = $2 AND user_id IS NULL`,
      [rsvpId, night.id]
    );
    return found.rows.length > 0;
  }
  return false;
}

const INVITE_ONLY_ERROR = 'This game night is invite-only — ask the host for an invite.';
const BLOCKED_ERROR = "You can't reply to this game night.";

/** Whether the host has blocked this account from rejoining the night. */
async function isBlocked(nightId: string, userId: string): Promise<boolean> {
  const found = await getPool().query(
    `SELECT 1 FROM game_night_blocks WHERE night_id = $1 AND user_id = $2`,
    [nightId, userId]
  );
  return found.rows.length > 0;
}

/** Why poll/RSVP writes are refused, or null if the night is still open. */
function nightClosedError(night: GameNightRow): string | null {
  if (night.cancelledAt !== null) return 'This game night was cancelled.';
  if (night.startsAt < Date.now() - GRACE_MS) return 'This game night has already happened.';
  return null;
}

/** Validated 2–5 distinct candidate slots for a date poll, or an error string. */
function cleanOptionSlots(raw: unknown): number[] | string {
  if (!Array.isArray(raw) || raw.some((x) => !isValidStartsAt(x))) {
    return 'options must be an array of epoch-ms timestamps.';
  }
  const slots = raw as number[];
  if (new Set(slots).size !== slots.length) {
    return 'options must be distinct times.';
  }
  if (slots.length < MIN_OPTIONS || slots.length > MAX_HOST_OPTIONS) {
    return `Give ${MIN_OPTIONS}–${MAX_HOST_OPTIONS} candidate times to vote on.`;
  }
  return slots;
}

/** Recurring-series details attached to an occurrence's view (E125). */
interface SeriesInfo {
  id: string;
  token: string;
  endedAt: number | null;
}

async function seriesInfoOf(night: GameNightRow): Promise<SeriesInfo | null> {
  if (night.seriesId === null) return null;
  const rows = await getDb()
    .select()
    .from(gameNightSeries)
    .where(eq(gameNightSeries.id, night.seriesId))
    .limit(1);
  return rows.length > 0
    ? { id: rows[0].id, token: rows[0].token, endedAt: rows[0].endedAt }
    : null;
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * One week later, holding the wall-clock time steady in the given timezone —
 * "every Tue 7pm" stays 7pm across a DST change instead of drifting an hour.
 */
export function plusWeek(t: number, timezone: string | null): number {
  const naive = t + WEEK_MS;
  if (!timezone) return naive;
  try {
    const minutesOfDay = (ms: number): number => {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: timezone,
        hour12: false,
        hour: '2-digit',
        minute: '2-digit',
      }).formatToParts(ms);
      const h = Number(parts.find((p) => p.type === 'hour')!.value) % 24;
      const m = Number(parts.find((p) => p.type === 'minute')!.value);
      return h * 60 + m;
    };
    let diff = minutesOfDay(t) - minutesOfDay(naive);
    // The wall-clock delta is at most the DST hour; anything near ±24h is the
    // same delta wrapped across midnight.
    if (diff > 720) diff -= 1440;
    if (diff < -720) diff += 1440;
    return naive + diff * 60_000;
  } catch {
    return naive;
  }
}

/**
 * Lazy materialization (E125): make sure a live series has an upcoming,
 * non-cancelled occurrence. The new night is a copy of the series' *latest*
 * night — title, place, notes, timezone, format, and the invite list all
 * carry forward, so the latest occurrence IS the template and editing this week's
 * night is how the template evolves. Steps a week at a time past unmaterialized
 * weeks and canceled ("skipped") slots; the unique (series_id, starts_at)
 * index makes concurrent calls collapse into one row.
 */
async function ensureNextOccurrence(seriesId: string): Promise<void> {
  const pool = getPool();
  // Each pass inserts a slot or steps past a canceled one; 8 outlasts any
  // realistic chain of consecutively skipped weeks.
  for (let pass = 0; pass < 8; pass++) {
    const latestRes = await pool.query<{
      id: string;
      host_user_id: string;
      title: string;
      starts_at: string;
      timezone: string | null;
      location: string | null;
      notes: string | null;
      cancelled_at: string | null;
      invite_only: boolean;
      format: string | null;
      venue: NightVenue;
    }>(
      `SELECT id, host_user_id, title, starts_at, timezone, location, notes, cancelled_at, invite_only, format, venue
         FROM game_nights WHERE series_id = $1 ORDER BY starts_at DESC LIMIT 1`,
      [seriesId]
    );
    if (latestRes.rows.length === 0) return; // a series is always created with its first night
    const latest = latestRes.rows[0];
    const now = Date.now();
    if (Number(latest.starts_at) > now && latest.cancelled_at === null) return;
    let t = Number(latest.starts_at);
    do {
      t = plusWeek(t, latest.timezone);
    } while (t <= now);
    const inserted = await pool.query<{ id: string }>(
      `INSERT INTO game_nights (id, token, host_user_id, title, starts_at, timezone, location, notes, created_at, cancelled_at, series_id, invite_only, format, venue)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NULL, $10, $11, $12, $13)
       ON CONFLICT (series_id, starts_at) WHERE series_id IS NOT NULL DO NOTHING
       RETURNING id`,
      [
        crypto.randomUUID(),
        newToken(),
        latest.host_user_id,
        latest.title,
        t,
        latest.timezone,
        latest.location,
        latest.notes,
        now,
        seriesId,
        latest.invite_only,
        latest.format,
        latest.venue,
      ]
    );
    if (inserted.rows.length === 0) continue; // slot already exists (race, or canceled) — re-read
    const nightId = inserted.rows[0].id;
    // The standing invite list carries forward from the latest occurrence.
    await pool.query(
      `INSERT INTO game_night_invites (night_id, user_id, created_at)
       SELECT $1, user_id, $2 FROM game_night_invites WHERE night_id = $3`,
      [nightId, now, latest.id]
    );
    // Blocked accounts stay blocked on the next occurrence too.
    await pool.query(
      `INSERT INTO game_night_blocks (night_id, user_id, created_at)
       SELECT $1, user_id, $2 FROM game_night_blocks WHERE night_id = $3`,
      [nightId, now, latest.id]
    );
    // The host is going by definition, same as a hand-created night.
    const hostDisplayLabel = await resolveDisplayLabel(latest.host_user_id);
    await pool.query(
      `INSERT INTO game_night_rsvps (id, night_id, user_id, display_name, status, created_at, updated_at)
       VALUES ($1, $2, $3, $4, 'going', $5, $5)`,
      [crypto.randomUUID(), nightId, latest.host_user_id, hostDisplayLabel, now]
    );
    return;
  }
}

/**
 * The night a series link points at right now: the soonest upcoming
 * non-cancelled occurrence, falling back to the latest occurrence (so an
 * ended or fully skipped series still resolves — the pinned link never dies).
 */
async function resolveSeriesNight(seriesId: string): Promise<{ token: string } | null> {
  const pool = getPool();
  const upcoming = await pool.query<{ token: string }>(
    `SELECT token FROM game_nights
      WHERE series_id = $1 AND starts_at > $2 AND cancelled_at IS NULL
      ORDER BY starts_at ASC LIMIT 1`,
    [seriesId, Date.now()]
  );
  if (upcoming.rows.length > 0) return upcoming.rows[0];
  const latest = await pool.query<{ token: string }>(
    `SELECT token FROM game_nights WHERE series_id = $1 ORDER BY starts_at DESC LIMIT 1`,
    [seriesId]
  );
  return latest.rows[0] ?? null;
}

interface NightView {
  id: string;
  token: string;
  title: string;
  startsAt: number;
  timezone: string | null;
  location: string | null;
  notes: string | null;
  createdAt: number;
  cancelledAt: number | null;
  /** Only people already in (host, invitees, existing RSVPs) can reply. */
  inviteOnly: boolean;
  /** Optional play format (e.g. 'commander'); null = undecided. */
  format: string | null;
  venue: NightVenue;
  hostUsername: string;
  isHost: boolean;
  myStatus: RsvpStatus | null;
  /** Caller's own opt-in to THIS night's trade board (w5-tonight-trades).
   *  Never exposed for other attendees here — see routes/tonight-trades.ts. */
  myTradeOptIn: boolean;
  rsvps: RsvpView[];
  /** Invited friends who haven't responded yet (host sees who's pending). */
  awaiting: string[];
  /** Candidate date slots while polling; empty once a date is locked in. */
  options: OptionView[];
  /** The weekly series this night belongs to; null for a one-off night. */
  series: SeriesInfo | null;
  /** Host-only: usernames blocked from rejoining, alphabetical. Empty for
   *  non-hosts — mirrors how rsvp `id` is host-gated. */
  blocked: string[];
  /** Host-only: live named invite links (E208), oldest first. Carries the url
   *  (and therefore the credential), so it is gated exactly like rsvp ids —
   *  never exposed to another attendee. */
  guestInvites: GuestInviteView[];
}

interface GuestInviteView {
  id: string;
  label: string;
  url: string;
  /** Series-scoped: the link keeps working next week too. */
  weekly: boolean;
}

/** Load rsvps + unanswered invites + blocked usernames for a set of nights, keyed by night id. */
async function loadNightDetails(nightIds: string[]): Promise<{
  rsvpsByNight: Map<
    string,
    Array<{
      id: string;
      userId: string | null;
      username: string | null;
      displayName: string;
      status: RsvpStatus;
      tradeOptIn: boolean;
    }>
  >;
  awaitingByNight: Map<string, string[]>;
  blockedByNight: Map<string, string[]>;
  guestInvitesByNight: Map<string, GuestInviteView[]>;
}> {
  const rsvpsByNight = new Map<
    string,
    Array<{
      id: string;
      userId: string | null;
      username: string | null;
      displayName: string;
      status: RsvpStatus;
      tradeOptIn: boolean;
    }>
  >();
  const awaitingByNight = new Map<string, string[]>();
  const blockedByNight = new Map<string, string[]>();
  const guestInvitesByNight = new Map<string, GuestInviteView[]>();
  if (nightIds.length === 0) {
    return { rsvpsByNight, awaitingByNight, blockedByNight, guestInvitesByNight };
  }
  const pool = getPool();
  const rsvps = await pool.query<{
    id: string;
    night_id: string;
    user_id: string | null;
    username: string | null;
    display_name: string;
    status: RsvpStatus;
    trade_opt_in: boolean;
  }>(
    `SELECT r.id, r.night_id, r.user_id, u.username, r.display_name, r.status, r.trade_opt_in
       FROM game_night_rsvps r
       LEFT JOIN users u ON u.id = r.user_id
      WHERE r.night_id = ANY($1) ORDER BY r.created_at ASC`,
    [nightIds]
  );
  for (const r of rsvps.rows) {
    const arr = rsvpsByNight.get(r.night_id) ?? [];
    arr.push({
      id: r.id,
      userId: r.user_id,
      username: r.username,
      displayName: r.display_name,
      status: r.status,
      tradeOptIn: r.trade_opt_in,
    });
    rsvpsByNight.set(r.night_id, arr);
  }
  const awaiting = await pool.query<{ night_id: string; username: string }>(
    `SELECT i.night_id, u.username FROM game_night_invites i
       JOIN users u ON u.id = i.user_id
      WHERE i.night_id = ANY($1)
        AND NOT EXISTS (
          SELECT 1 FROM game_night_rsvps r
           WHERE r.night_id = i.night_id AND r.user_id = i.user_id
        )
      ORDER BY u.username ASC`,
    [nightIds]
  );
  for (const a of awaiting.rows) {
    const arr = awaitingByNight.get(a.night_id) ?? [];
    arr.push(a.username);
    awaitingByNight.set(a.night_id, arr);
  }
  const blocked = await pool.query<{ night_id: string; username: string }>(
    `SELECT b.night_id, u.username FROM game_night_blocks b
       JOIN users u ON u.id = b.user_id
      WHERE b.night_id = ANY($1)
      ORDER BY u.username ASC`,
    [nightIds]
  );
  for (const b of blocked.rows) {
    const arr = blockedByNight.get(b.night_id) ?? [];
    arr.push(b.username);
    blockedByNight.set(b.night_id, arr);
  }
  // Night-scoped invites belong to that night; series-scoped ones belong to
  // every occurrence of the series, which is what makes the link survive the
  // week. One join covers both.
  const guestInvites = await pool.query<{
    night_id: string;
    id: string;
    label: string;
    token: string;
    weekly: boolean;
  }>(
    `SELECT n.id AS night_id, g.id, g.label, g.token, (g.series_id IS NOT NULL) AS weekly
       FROM game_nights n
       JOIN game_night_guest_invites g
         ON g.night_id = n.id OR g.series_id = n.series_id
      WHERE n.id = ANY($1) AND g.revoked_at IS NULL
      ORDER BY g.created_at ASC`,
    [nightIds]
  );
  for (const g of guestInvites.rows) {
    const arr = guestInvitesByNight.get(g.night_id) ?? [];
    arr.push({ id: g.id, label: g.label, url: guestInviteUrl(g.token), weekly: g.weekly });
    guestInvitesByNight.set(g.night_id, arr);
  }
  return { rsvpsByNight, awaitingByNight, blockedByNight, guestInvitesByNight };
}

function toNightView(
  night: GameNightRow,
  hostUsername: string,
  viewerId: string,
  rsvps: Array<{
    id: string;
    userId: string | null;
    username: string | null;
    displayName: string;
    status: RsvpStatus;
    tradeOptIn: boolean;
  }>,
  awaiting: string[],
  options: LoadedOption[],
  series: SeriesInfo | null,
  blocked: string[],
  guestInvites: GuestInviteView[]
): NightView {
  const mine = rsvps.find((r) => r.userId === viewerId);
  const isHost = night.hostUserId === viewerId;
  return {
    id: night.id,
    token: night.token,
    title: night.title,
    startsAt: night.startsAt,
    timezone: night.timezone,
    location: night.location,
    notes: night.notes,
    createdAt: night.createdAt,
    cancelledAt: night.cancelledAt,
    inviteOnly: night.inviteOnly,
    format: night.format,
    venue: night.venue,
    hostUsername,
    isHost,
    myStatus: mine?.status ?? null,
    myTradeOptIn: mine?.tradeOptIn ?? false,
    rsvps: rsvps.map((r) => ({
      // The rsvp id is the host's removal handle; for anyone else it stays
      // hidden (a guest's id is their edit credential).
      ...(isHost ? { id: r.id } : {}),
      displayName: r.displayName,
      status: r.status,
      isHost: r.userId !== null && r.userId === night.hostUserId,
      // Account-backed rsvps only — this whole view is authed-viewer-only
      // (every route returning NightView is requireAuth), so it's safe to
      // expose to any participant, unlike the public payload.
      ...(r.username !== null ? { username: r.username } : {}),
    })),
    awaiting,
    options: toOptionViews(options, (v) => v.userId === viewerId),
    series,
    // Host-only, mirroring the rsvp id gating just above. The invite urls
    // carry live credentials, so this gate is load-bearing, not cosmetic.
    blocked: isHost ? blocked : [],
    guestInvites: isHost ? guestInvites : [],
  };
}

/** Validate invitees are accepted friends of the caller. Returns cleaned ids or an error string. */
async function cleanInvitees(callerId: string, raw: unknown): Promise<string[] | string> {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.some((x) => typeof x !== 'string')) {
    return 'inviteUserIds must be an array of user ids.';
  }
  const ids = [...new Set(raw as string[])].filter((id) => id !== callerId);
  if (ids.length > MAX_INVITES) {
    return `You can invite up to ${MAX_INVITES} friends.`;
  }
  for (const id of ids) {
    // Also covers a non-existent id (no friendship row) — uniform 403 message.
    if (!(await areFriends(callerId, id))) {
      return 'You can only invite friends.';
    }
  }
  return ids;
}

/**
 * Create a game night; optionally invite friends. The host is auto-RSVP'd as
 * going. Passing `options` (2–5 epoch-ms slots) instead of `startsAt` starts
 * the night in a date-polling phase (E124): attendees vote on the slots and
 * the host locks one in later. While polling, `startsAt` mirrors the latest
 * candidate so the upcoming-list and grace-window queries need no special case.
 */
gameNightsRouter.post('/', hostWriteLimiter, requireOwner, async (req: Request, res: Response) => {
  const body = req.body as Record<string, unknown>;
  const title = cleanRequired(body.title, TITLE_MAX);
  if (!title) {
    return res.status(400).json({ error: `title is required (max ${TITLE_MAX} characters).` });
  }
  let optionSlots: number[] = [];
  if (body.options !== undefined) {
    const cleaned = cleanOptionSlots(body.options);
    if (typeof cleaned === 'string') {
      return res.status(400).json({ error: cleaned });
    }
    optionSlots = cleaned;
  }
  if (optionSlots.length === 0 && !isValidStartsAt(body.startsAt)) {
    return res.status(400).json({ error: 'startsAt must be a valid epoch-ms timestamp.' });
  }
  // A weekly series (E125) needs a set date to step from — a date poll decides
  // one occurrence, not the cadence.
  if (body.repeatsWeekly === true && optionSlots.length > 0) {
    return res
      .status(400)
      .json({ error: 'A weekly night needs a set date — you can vote on a single night instead.' });
  }
  const location = cleanOptional(body.location, LOCATION_MAX) ?? null;
  const notes = cleanOptional(body.notes, NOTES_MAX) ?? null;
  const format = cleanOptional(body.format, FORMAT_MAX) ?? null;
  const venue = cleanVenue(body.venue);
  if (venue === null) return res.status(400).json({ error: VENUE_ERROR });
  const invitees = await cleanInvitees(req.user!.id, body.inviteUserIds);
  if (typeof invitees === 'string') {
    const status = invitees === 'You can only invite friends.' ? 403 : 400;
    return res.status(status).json({ error: invitees });
  }

  const now = Date.now();
  const db = getDb();
  let series: SeriesInfo | null = null;
  if (body.repeatsWeekly === true) {
    series = { id: crypto.randomUUID(), token: newToken(), endedAt: null };
    await db.insert(gameNightSeries).values({
      id: series.id,
      token: series.token,
      hostUserId: req.user!.id,
      createdAt: now,
      endedAt: null,
    });
  }
  const night = {
    id: crypto.randomUUID(),
    token: newToken(),
    hostUserId: req.user!.id,
    title,
    startsAt: optionSlots.length > 0 ? Math.max(...optionSlots) : (body.startsAt as number),
    timezone: cleanTimezone(body.timezone),
    location,
    notes,
    createdAt: now,
    cancelledAt: null,
    seriesId: series?.id ?? null,
    inviteOnly: body.inviteOnly === true,
    format,
    venue,
  };
  await db.insert(gameNights).values(night);
  if (optionSlots.length > 0) {
    await db.insert(gameNightOptions).values(
      optionSlots.map((startsAt) => ({
        id: crypto.randomUUID(),
        nightId: night.id,
        startsAt,
        proposedBy: null,
        createdAt: now,
      }))
    );
  }
  if (invitees.length > 0) {
    await db
      .insert(gameNightInvites)
      .values(invitees.map((userId) => ({ nightId: night.id, userId, createdAt: now })));
  }
  // The host is going by definition — keeps tallies and the attendee list honest.
  const hostDisplayLabel = await resolveDisplayLabel(req.user!.id);
  // Best-effort email per invitee (T117) — never blocks or fails the
  // request; see notify.ts for the verified/opted-in gating.
  for (const userId of invitees) {
    void notifyUser(userId, 'game_night_invite', {
      fromLabel: hostDisplayLabel,
      path: `/gn/${night.token}`,
      nightTitle: night.title,
    }).catch(() => {});
  }
  await db.insert(gameNightRsvps).values({
    id: crypto.randomUUID(),
    nightId: night.id,
    userId: req.user!.id,
    displayName: hostDisplayLabel,
    status: 'going',
    createdAt: now,
    updatedAt: now,
  });

  const { rsvpsByNight, awaitingByNight, blockedByNight, guestInvitesByNight } =
    await loadNightDetails([night.id]);
  const optionsByNight = await loadNightOptions([night.id]);
  res.status(201).json({
    night: toNightView(
      night,
      hostDisplayLabel,
      req.user!.id,
      rsvpsByNight.get(night.id) ?? [],
      awaitingByNight.get(night.id) ?? [],
      optionsByNight.get(night.id) ?? [],
      series,
      blockedByNight.get(night.id) ?? [],
      guestInvitesByNight.get(night.id) ?? []
    ),
  });
});

/**
 * The caller's game nights: hosting, invited to, or RSVP'd to (e.g. joined via
 * link while signed in). Upcoming plus a 24h grace window; soonest first.
 * Canceled nights stay listed until they age out so invitees see the cancellation.
 */
gameNightsRouter.get('/', requireAuth, publicLimiter, async (req: Request, res: Response) => {
  const pool = getPool();
  // Lazy materialization (E125): before listing, make sure every live series
  // the caller is part of has its next occurrence — reading the list is the
  // trigger, no cron. A user's series count is tiny, so N small queries is fine.
  const liveSeries = await pool.query<{ id: string }>(
    `SELECT s.id FROM game_night_series s
      WHERE s.ended_at IS NULL
        AND (s.host_user_id = $1
          OR EXISTS (SELECT 1 FROM game_nights n
                       JOIN game_night_invites i ON i.night_id = n.id
                      WHERE n.series_id = s.id AND i.user_id = $1)
          OR EXISTS (SELECT 1 FROM game_nights n
                       JOIN game_night_rsvps r ON r.night_id = n.id
                      WHERE n.series_id = s.id AND r.user_id = $1))`,
    [req.user!.id]
  );
  for (const s of liveSeries.rows) {
    await ensureNextOccurrence(s.id);
  }
  const rows = await pool.query<{
    id: string;
    token: string;
    host_user_id: string;
    title: string;
    starts_at: string;
    timezone: string | null;
    location: string | null;
    notes: string | null;
    created_at: string;
    cancelled_at: string | null;
    series_id: string | null;
    invite_only: boolean;
    format: string | null;
    venue: NightVenue;
    host_username: string;
    host_display_name: string | null;
    series_token: string | null;
    series_ended_at: string | null;
  }>(
    `SELECT n.*, u.username AS host_username, u.display_name AS host_display_name,
            s.token AS series_token, s.ended_at AS series_ended_at
       FROM game_nights n
       JOIN users u ON u.id = n.host_user_id
       LEFT JOIN game_night_series s ON s.id = n.series_id
      WHERE n.starts_at >= $2
        AND (n.host_user_id = $1
          OR EXISTS (SELECT 1 FROM game_night_invites i
                      WHERE i.night_id = n.id AND i.user_id = $1)
          OR EXISTS (SELECT 1 FROM game_night_rsvps r
                      WHERE r.night_id = n.id AND r.user_id = $1))
      ORDER BY n.starts_at ASC`,
    [req.user!.id, Date.now() - GRACE_MS]
  );
  const { rsvpsByNight, awaitingByNight, blockedByNight, guestInvitesByNight } =
    await loadNightDetails(rows.rows.map((r) => r.id));
  const optionsByNight = await loadNightOptions(rows.rows.map((r) => r.id));
  const nights = rows.rows.map((r) =>
    toNightView(
      {
        id: r.id,
        token: r.token,
        hostUserId: r.host_user_id,
        title: r.title,
        startsAt: Number(r.starts_at),
        timezone: r.timezone,
        location: r.location,
        notes: r.notes,
        createdAt: Number(r.created_at),
        cancelledAt: r.cancelled_at === null ? null : Number(r.cancelled_at),
        seriesId: r.series_id,
        inviteOnly: r.invite_only,
        format: r.format,
        venue: r.venue,
      },
      r.host_display_name ?? r.host_username,
      req.user!.id,
      rsvpsByNight.get(r.id) ?? [],
      awaitingByNight.get(r.id) ?? [],
      optionsByNight.get(r.id) ?? [],
      r.series_id === null || r.series_token === null
        ? null
        : {
            id: r.series_id,
            token: r.series_token,
            endedAt: r.series_ended_at === null ? null : Number(r.series_ended_at),
          },
      blockedByNight.get(r.id) ?? [],
      guestInvitesByNight.get(r.id) ?? []
    )
  );
  res.json({ nights });
});

/** Edit a night (host only): details and/or additional friend invites. */
gameNightsRouter.patch(
  '/:id',
  hostWriteLimiter,
  requireOwner,
  async (req: Request, res: Response) => {
    const id = typeof req.params.id === 'string' ? req.params.id : '';
    const db = getDb();
    const found = await db
      .select()
      .from(gameNights)
      .where(and(eq(gameNights.id, id), eq(gameNights.hostUserId, req.user!.id)))
      .limit(1);
    if (found.length === 0) {
      // Non-host gets the same 404 as a bad id — don't confirm the night exists.
      return res.status(404).json({ error: 'Game night not found.' });
    }
    const night = found[0];
    if (night.cancelledAt !== null) {
      return res.status(400).json({ error: 'This game night was cancelled.' });
    }

    const body = req.body as Record<string, unknown>;
    const patch: Partial<typeof night> = {};
    if (body.title !== undefined) {
      const title = cleanRequired(body.title, TITLE_MAX);
      if (!title) {
        return res.status(400).json({ error: `title is required (max ${TITLE_MAX} characters).` });
      }
      patch.title = title;
    }
    const nightOptions = (await loadNightOptions([id])).get(id) ?? [];
    if (body.startsAt !== undefined) {
      if (nightOptions.length > 0) {
        // While polling, the date comes from the poll — lock in an option instead.
        return res
          .status(400)
          .json({ error: 'This night is voting on a date. Lock one in first.' });
      }
      if (!isValidStartsAt(body.startsAt)) {
        return res.status(400).json({ error: 'startsAt must be a valid epoch-ms timestamp.' });
      }
      patch.startsAt = body.startsAt;
    }
    if (body.timezone !== undefined) patch.timezone = cleanTimezone(body.timezone);
    if (body.location !== undefined)
      patch.location = cleanOptional(body.location, LOCATION_MAX) ?? null;
    if (body.notes !== undefined) patch.notes = cleanOptional(body.notes, NOTES_MAX) ?? null;
    if (body.format !== undefined) patch.format = cleanOptional(body.format, FORMAT_MAX) ?? null;
    if (body.venue !== undefined) {
      const venue = cleanVenue(body.venue);
      if (venue === null) return res.status(400).json({ error: VENUE_ERROR });
      patch.venue = venue;
    }
    if (body.inviteOnly !== undefined) {
      if (typeof body.inviteOnly !== 'boolean') {
        return res.status(400).json({ error: 'inviteOnly must be a boolean.' });
      }
      patch.inviteOnly = body.inviteOnly;
    }
    const invitees = await cleanInvitees(req.user!.id, body.addInviteUserIds);
    if (typeof invitees === 'string') {
      const status = invitees === 'You can only invite friends.' ? 403 : 400;
      return res.status(status).json({ error: invitees });
    }

    if (Object.keys(patch).length > 0) {
      await db.update(gameNights).set(patch).where(eq(gameNights.id, id));
    }
    if (invitees.length > 0) {
      const now = Date.now();
      await getPool().query(
        `INSERT INTO game_night_invites (night_id, user_id, created_at)
       SELECT $1, unnest($2::text[]), $3
       ON CONFLICT DO NOTHING`,
        [id, invitees, now]
      );
    }

    const updated = { ...night, ...patch };
    const hostDisplayLabel = await resolveDisplayLabel(req.user!.id);
    // Best-effort email per newly-added invitee (T117) — never blocks or
    // fails the request; see notify.ts for the verified/opted-in gating.
    for (const userId of invitees) {
      void notifyUser(userId, 'game_night_invite', {
        fromLabel: hostDisplayLabel,
        path: `/gn/${night.token}`,
        nightTitle: updated.title,
      }).catch(() => {});
    }
    const { rsvpsByNight, awaitingByNight, blockedByNight, guestInvitesByNight } =
      await loadNightDetails([id]);
    res.json({
      night: toNightView(
        updated,
        hostDisplayLabel,
        req.user!.id,
        rsvpsByNight.get(id) ?? [],
        awaitingByNight.get(id) ?? [],
        nightOptions,
        await seriesInfoOf(night),
        blockedByNight.get(id) ?? [],
        guestInvitesByNight.get(id) ?? []
      ),
    });
  }
);

/**
 * Lock in a poll option (host only): the night flips to the plain scheduled
 * shape — `startsAt` becomes the chosen slot and the options (with their
 * votes, via cascade) are deleted. Everything downstream (RSVPs, calendar,
 * OG unfurl) then behaves exactly like a night created with a single date.
 */
gameNightsRouter.post(
  '/:id/lock',
  hostWriteLimiter,
  requireOwner,
  async (req: Request, res: Response) => {
    const id = typeof req.params.id === 'string' ? req.params.id : '';
    const db = getDb();
    const found = await db
      .select()
      .from(gameNights)
      .where(and(eq(gameNights.id, id), eq(gameNights.hostUserId, req.user!.id)))
      .limit(1);
    if (found.length === 0) {
      return res.status(404).json({ error: 'Game night not found.' });
    }
    const night = found[0];
    if (night.cancelledAt !== null) {
      return res.status(400).json({ error: 'This game night was cancelled.' });
    }
    const body = req.body as Record<string, unknown>;
    const optionId = typeof body.optionId === 'string' ? body.optionId : '';
    const pool = getPool();
    const option = await pool.query<{ starts_at: string }>(
      `SELECT starts_at FROM game_night_options WHERE id = $1 AND night_id = $2`,
      [optionId, id]
    );
    if (option.rows.length === 0) {
      return res.status(400).json({ error: 'Pick one of the poll options to lock in.' });
    }
    const startsAt = Number(option.rows[0].starts_at);
    await pool.query(`UPDATE game_nights SET starts_at = $2 WHERE id = $1`, [id, startsAt]);
    await pool.query(`DELETE FROM game_night_options WHERE night_id = $1`, [id]);

    const hostDisplayLabel = await resolveDisplayLabel(req.user!.id);
    const { rsvpsByNight, awaitingByNight, blockedByNight, guestInvitesByNight } =
      await loadNightDetails([id]);
    res.json({
      night: toNightView(
        { ...night, startsAt },
        hostDisplayLabel,
        req.user!.id,
        rsvpsByNight.get(id) ?? [],
        awaitingByNight.get(id) ?? [],
        [],
        await seriesInfoOf(night),
        blockedByNight.get(id) ?? [],
        guestInvitesByNight.get(id) ?? []
      ),
    });
  }
);

/**
 * Open a date vote on an existing night (host only) — E124's poll attached
 * after creation, so a series occurrence (or any scheduled night) can ask
 * "should we move this one?". Everything downstream — voting, suggesting,
 * lock-in — is the existing poll machinery untouched.
 */
gameNightsRouter.post(
  '/:id/poll',
  hostWriteLimiter,
  requireOwner,
  async (req: Request, res: Response) => {
    const id = typeof req.params.id === 'string' ? req.params.id : '';
    const db = getDb();
    const found = await db
      .select()
      .from(gameNights)
      .where(and(eq(gameNights.id, id), eq(gameNights.hostUserId, req.user!.id)))
      .limit(1);
    if (found.length === 0) {
      return res.status(404).json({ error: 'Game night not found.' });
    }
    const night = found[0];
    const closed = nightClosedError(night);
    if (closed) {
      return res.status(400).json({ error: closed });
    }
    if (((await loadNightOptions([id])).get(id) ?? []).length > 0) {
      return res.status(400).json({ error: 'This night is already voting on a date.' });
    }
    const cleaned = cleanOptionSlots((req.body as Record<string, unknown>).options);
    if (typeof cleaned === 'string') {
      return res.status(400).json({ error: cleaned });
    }
    const now = Date.now();
    await db.insert(gameNightOptions).values(
      cleaned.map((startsAt) => ({
        id: crypto.randomUUID(),
        nightId: id,
        startsAt,
        proposedBy: null,
        createdAt: now,
      }))
    );
    // The polling invariant: while voting, startsAt mirrors the latest candidate.
    const startsAt = Math.max(...cleaned);
    await getPool().query(`UPDATE game_nights SET starts_at = $2 WHERE id = $1`, [id, startsAt]);

    const hostDisplayLabel = await resolveDisplayLabel(req.user!.id);
    const { rsvpsByNight, awaitingByNight, blockedByNight, guestInvitesByNight } =
      await loadNightDetails([id]);
    res.status(201).json({
      night: toNightView(
        { ...night, startsAt },
        hostDisplayLabel,
        req.user!.id,
        rsvpsByNight.get(id) ?? [],
        awaitingByNight.get(id) ?? [],
        (await loadNightOptions([id])).get(id) ?? [],
        await seriesInfoOf(night),
        blockedByNight.get(id) ?? [],
        guestInvitesByNight.get(id) ?? []
      ),
    });
  }
);

/**
 * Stop a series repeating (host only). Existing occurrences — including the
 * already-materialized upcoming one — stay as plain nights; the series link
 * keeps resolving to the latest of them instead of going dead.
 */
gameNightsRouter.delete(
  '/series/:id',
  hostWriteLimiter,
  requireOwner,
  async (req: Request, res: Response) => {
    const id = typeof req.params.id === 'string' ? req.params.id : '';
    const updated = await getDb()
      .update(gameNightSeries)
      .set({ endedAt: Date.now() })
      .where(
        and(
          eq(gameNightSeries.id, id),
          eq(gameNightSeries.hostUserId, req.user!.id),
          isNull(gameNightSeries.endedAt)
        )
      )
      .returning({ id: gameNightSeries.id });
    if (updated.length === 0) {
      // Non-host gets the same 404 as a bad id — don't confirm the series exists.
      return res.status(404).json({ error: 'Series not found.' });
    }
    res.status(204).end();
  }
);

/**
 * Resolve a stable series link (E125) to the night it currently points at —
 * the pinnable /gn/s/:token URL. Reading it materializes the next occurrence
 * when one is due, so a pinned link stays fresh even if the host never opens
 * the app. Token contract mirrors nights: unknown 404s; an ended series stays
 * resolvable to its last night.
 */
gameNightsRouter.get(
  '/public/series/:token',
  publicLimiter,
  async (req: Request, res: Response) => {
    const token = typeof req.params.token === 'string' ? req.params.token : '';
    const rows = await getPool().query<{ id: string; ended_at: string | null }>(
      `SELECT id, ended_at FROM game_night_series WHERE token = $1`,
      [token]
    );
    if (rows.rows.length === 0) {
      return res.status(404).json({ error: 'Game night not found.' });
    }
    const series = rows.rows[0];
    if (series.ended_at === null) {
      await ensureNextOccurrence(series.id);
    }
    const night = await resolveSeriesNight(series.id);
    if (!night) {
      return res.status(404).json({ error: 'Game night not found.' });
    }
    res.json({ nightToken: night.token });
  }
);

/**
 * Resolve a named invite link (E208) to the night it admits you to. Returns
 * nothing but that night's token — the SPA then stores the credential locally
 * and redirects, so the token spends exactly one hop in a document URL.
 *
 * Unknown, revoked, or dangling → 404, the same stealthy contract as every
 * other token here. A series-scoped invite materializes the next occurrence on
 * read, exactly like the /gn/s/:token resolve, so a pinned link stays fresh.
 */
gameNightsRouter.get(
  '/public/invites/:token',
  publicLimiter,
  async (req: Request, res: Response) => {
    const token = typeof req.params.token === 'string' ? req.params.token : '';
    const rows = await getPool().query<{ night_token: string | null; series_id: string | null }>(
      `SELECT n.token AS night_token, g.series_id
       FROM game_night_guest_invites g
       LEFT JOIN game_nights n ON n.id = g.night_id
      WHERE g.token = $1 AND g.revoked_at IS NULL`,
      [token]
    );
    if (rows.rows.length === 0) {
      return res.status(404).json({ error: 'Game night not found.' });
    }
    const invite = rows.rows[0];
    if (invite.night_token !== null) {
      return res.json({ nightToken: invite.night_token });
    }
    if (invite.series_id === null) {
      return res.status(404).json({ error: 'Game night not found.' });
    }
    const series = await getPool().query<{ ended_at: string | null }>(
      `SELECT ended_at FROM game_night_series WHERE id = $1`,
      [invite.series_id]
    );
    if (series.rows.length === 0) {
      return res.status(404).json({ error: 'Game night not found.' });
    }
    if (series.rows[0].ended_at === null) {
      await ensureNextOccurrence(invite.series_id);
    }
    const night = await resolveSeriesNight(invite.series_id);
    if (!night) {
      return res.status(404).json({ error: 'Game night not found.' });
    }
    res.json({ nightToken: night.token });
  }
);

/**
 * Remove an attendee (host only) — any RSVP row except the host's own. Their
 * pending invite (if any) goes with it, so on an invite-only night removal
 * also revokes reply access; on an open night they could re-join via the link,
 * which is the soft semantics we want. Votes cascade with the rsvp row.
 *
 * `?block=1` additionally blocks the account from rejoining via the public
 * link — only meaningful for account-backed rows: a guest's rsvp id is a
 * bearer credential removal already destroys, so there's no stable identity
 * left to block (400, and the guest row is left alone for the client to
 * retry as a plain remove).
 */
gameNightsRouter.delete(
  '/:id/rsvps/:rsvpId',
  hostWriteLimiter,
  requireOwner,
  async (req: Request, res: Response) => {
    const id = typeof req.params.id === 'string' ? req.params.id : '';
    const rsvpId = typeof req.params.rsvpId === 'string' ? req.params.rsvpId : '';
    const block = req.query.block === '1';
    const found = await getDb()
      .select()
      .from(gameNights)
      .where(and(eq(gameNights.id, id), eq(gameNights.hostUserId, req.user!.id)))
      .limit(1);
    if (found.length === 0) {
      return res.status(404).json({ error: 'Game night not found.' });
    }
    const pool = getPool();
    const rsvp = await pool.query<{ user_id: string | null }>(
      `SELECT user_id FROM game_night_rsvps WHERE id = $1 AND night_id = $2`,
      [rsvpId, id]
    );
    if (rsvp.rows.length === 0) {
      return res.status(404).json({ error: 'RSVP not found.' });
    }
    const userId = rsvp.rows[0].user_id;
    if (userId === req.user!.id) {
      return res.status(400).json({ error: "You're the host — cancel the night instead." });
    }
    if (block && userId === null) {
      return res
        .status(400)
        .json({ error: "Guests can't be blocked — make the night invite-only instead." });
    }
    await pool.query(`DELETE FROM game_night_rsvps WHERE id = $1`, [rsvpId]);
    if (userId !== null) {
      await pool.query(`DELETE FROM game_night_invites WHERE night_id = $1 AND user_id = $2`, [
        id,
        userId,
      ]);
      if (block) {
        await pool.query(
          `INSERT INTO game_night_blocks (night_id, user_id, created_at)
         VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
          [id, userId, Date.now()]
        );
      }
    }
    res.status(204).end();
  }
);

/** Un-invite a friend who hasn't replied yet (host only), by username. */
gameNightsRouter.delete(
  '/:id/invites/:username',
  hostWriteLimiter,
  requireOwner,
  async (req: Request, res: Response) => {
    const id = typeof req.params.id === 'string' ? req.params.id : '';
    const username = typeof req.params.username === 'string' ? req.params.username : '';
    const found = await getDb()
      .select()
      .from(gameNights)
      .where(and(eq(gameNights.id, id), eq(gameNights.hostUserId, req.user!.id)))
      .limit(1);
    if (found.length === 0) {
      return res.status(404).json({ error: 'Game night not found.' });
    }
    const deleted = await getPool().query(
      `DELETE FROM game_night_invites i USING users u
        WHERE i.night_id = $1 AND i.user_id = u.id AND u.username = $2`,
      [id, username]
    );
    if (deleted.rowCount === 0) {
      return res.status(404).json({ error: 'Invite not found.' });
    }
    res.status(204).end();
  }
);

/**
 * Mint a named invite link (E208) — the way to include someone with no
 * SpellControl account on an invite-only night. The host labels it with who
 * it's for ("Dave") so they can tell their outstanding links apart and revoke
 * the right one; the returned url is theirs to send however they like.
 *
 * A weekly occurrence mints against its SERIES, so the link keeps resolving to
 * the upcoming night week after week — same reasoning as the /gn/s/:token
 * stable link (E125). A one-off night mints against the night.
 */
gameNightsRouter.post(
  '/:id/guest-invites',
  hostWriteLimiter,
  requireOwner,
  async (req: Request, res: Response) => {
    const id = typeof req.params.id === 'string' ? req.params.id : '';
    const found = await getDb()
      .select()
      .from(gameNights)
      .where(and(eq(gameNights.id, id), eq(gameNights.hostUserId, req.user!.id)))
      .limit(1);
    if (found.length === 0) {
      return res.status(404).json({ error: 'Game night not found.' });
    }
    const night = found[0];
    const label = cleanRequired((req.body as Record<string, unknown>).label, NAME_MAX);
    if (label === null) {
      return res.status(400).json({ error: `label is required (max ${NAME_MAX} characters).` });
    }
    const seriesId = night.seriesId;
    const nightId = seriesId === null ? night.id : null;
    const pool = getPool();
    // NULL never matches, so this counts exactly the scope we're minting into.
    const count = await pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM game_night_guest_invites
      WHERE revoked_at IS NULL AND (night_id = $1 OR series_id = $2)`,
      [nightId, seriesId]
    );
    if (Number(count.rows[0].n) >= MAX_INVITES) {
      return res.status(400).json({ error: `You can have up to ${MAX_INVITES} invite links.` });
    }
    const token = newToken();
    const inviteId = crypto.randomUUID();
    await pool.query(
      `INSERT INTO game_night_guest_invites (id, night_id, series_id, token, label, created_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
      [inviteId, nightId, seriesId, token, label, Date.now()]
    );
    res.status(201).json({ invite: { id: inviteId, label, url: guestInviteUrl(token) } });
  }
);

/**
 * Revoke a named invite link (host only). Soft — the link dies immediately,
 * but any RSVP that person already left stays put as an ordinary guest row,
 * removable with the existing attendee handle. Un-inviting and un-attending
 * stay separate, deliberate actions.
 */
gameNightsRouter.delete(
  '/:id/guest-invites/:inviteId',
  hostWriteLimiter,
  requireOwner,
  async (req: Request, res: Response) => {
    const id = typeof req.params.id === 'string' ? req.params.id : '';
    const inviteId = typeof req.params.inviteId === 'string' ? req.params.inviteId : '';
    const found = await getDb()
      .select()
      .from(gameNights)
      .where(and(eq(gameNights.id, id), eq(gameNights.hostUserId, req.user!.id)))
      .limit(1);
    if (found.length === 0) {
      return res.status(404).json({ error: 'Game night not found.' });
    }
    const night = found[0];
    const revoked = await getPool().query(
      `UPDATE game_night_guest_invites SET revoked_at = $1
        WHERE id = $2 AND revoked_at IS NULL AND (night_id = $3 OR series_id = $4)`,
      [Date.now(), inviteId, night.id, night.seriesId]
    );
    if (revoked.rowCount === 0) {
      return res.status(404).json({ error: 'Invite link not found.' });
    }
    res.status(204).end();
  }
);

/** Unblock a previously-blocked account (host only), by username. */
gameNightsRouter.delete(
  '/:id/blocks/:username',
  hostWriteLimiter,
  requireOwner,
  async (req: Request, res: Response) => {
    const id = typeof req.params.id === 'string' ? req.params.id : '';
    const username = typeof req.params.username === 'string' ? req.params.username : '';
    const found = await getDb()
      .select()
      .from(gameNights)
      .where(and(eq(gameNights.id, id), eq(gameNights.hostUserId, req.user!.id)))
      .limit(1);
    if (found.length === 0) {
      return res.status(404).json({ error: 'Game night not found.' });
    }
    const deleted = await getPool().query(
      `DELETE FROM game_night_blocks b USING users u
        WHERE b.night_id = $1 AND b.user_id = u.id AND u.username = $2`,
      [id, username]
    );
    if (deleted.rowCount === 0) {
      return res.status(404).json({ error: 'Block not found.' });
    }
    res.status(204).end();
  }
);

/**
 * Cancel a night (host only) — the link keeps working and shows the canceled
 * state. With `?hard=1` the night is deleted outright instead: gone from
 * everyone's list and the link 404s (invites/RSVPs/options cascade). Hard
 * delete is refused for a live weekly occurrence — the next read would just
 * re-materialize the slot; skip the week or stop the series instead.
 */
gameNightsRouter.delete(
  '/:id',
  hostWriteLimiter,
  requireOwner,
  async (req: Request, res: Response) => {
    const id = typeof req.params.id === 'string' ? req.params.id : '';
    const db = getDb();
    if (req.query.hard === '1') {
      const found = await db
        .select()
        .from(gameNights)
        .where(and(eq(gameNights.id, id), eq(gameNights.hostUserId, req.user!.id)))
        .limit(1);
      if (found.length === 0) {
        return res.status(404).json({ error: 'Game night not found.' });
      }
      const series = await seriesInfoOf(found[0]);
      if (series !== null && series.endedAt === null) {
        return res.status(400).json({
          error: 'This night repeats weekly — skip this week or stop the series instead.',
        });
      }
      await db.delete(gameNights).where(eq(gameNights.id, id));
      return res.status(204).end();
    }
    const updated = await db
      .update(gameNights)
      .set({ cancelledAt: Date.now() })
      .where(
        and(
          eq(gameNights.id, id),
          eq(gameNights.hostUserId, req.user!.id),
          isNull(gameNights.cancelledAt)
        )
      )
      .returning({ id: gameNights.id });
    if (updated.length === 0) {
      return res.status(404).json({ error: 'Game night not found.' });
    }
    res.status(204).end();
  }
);

async function findNightByToken(
  token: string
): Promise<{ night: GameNightRow; hostUsername: string; series: SeriesInfo | null } | null> {
  const pool = getPool();
  const rows = await pool.query<{
    id: string;
    token: string;
    host_user_id: string;
    title: string;
    starts_at: string;
    timezone: string | null;
    location: string | null;
    notes: string | null;
    created_at: string;
    cancelled_at: string | null;
    series_id: string | null;
    invite_only: boolean;
    format: string | null;
    venue: NightVenue;
    host_username: string;
    series_token: string | null;
    series_ended_at: string | null;
  }>(
    `SELECT n.*, u.username AS host_username, s.token AS series_token, s.ended_at AS series_ended_at
       FROM game_nights n
       JOIN users u ON u.id = n.host_user_id
       LEFT JOIN game_night_series s ON s.id = n.series_id
      WHERE n.token = $1`,
    [token]
  );
  if (rows.rows.length === 0) return null;
  const r = rows.rows[0];
  return {
    night: {
      id: r.id,
      token: r.token,
      hostUserId: r.host_user_id,
      title: r.title,
      startsAt: Number(r.starts_at),
      timezone: r.timezone,
      location: r.location,
      notes: r.notes,
      createdAt: Number(r.created_at),
      cancelledAt: r.cancelled_at === null ? null : Number(r.cancelled_at),
      seriesId: r.series_id,
      inviteOnly: r.invite_only,
      format: r.format,
      venue: r.venue,
    },
    // Live-read (not a seed default): every consumer of this shared lookup —
    // the /gn/:token landing view and the OG unfurl title — prefers the
    // host's display name, same propagation as friends/leaderboard.
    hostUsername: await resolveDisplayLabel(r.host_user_id),
    series:
      r.series_id === null || r.series_token === null
        ? null
        : {
            id: r.series_id,
            token: r.series_token,
            endedAt: r.series_ended_at === null ? null : Number(r.series_ended_at),
          },
  };
}

/**
 * Public read — anyone with the link, no account needed. `myRsvp` resolves the
 * caller's own row (authed: by user id; guest: by the `rsvpId` their client
 * stored when they first RSVP'd) so the page can render "you're going" state.
 * Other attendees' row ids are never exposed — a guest rsvpId is the bearer
 * credential for editing that RSVP.
 */
gameNightsRouter.get(
  '/public/:token',
  publicLimiter,
  optionalAuth,
  async (req: Request, res: Response) => {
    const token = typeof req.params.token === 'string' ? req.params.token : '';
    const found = await findNightByToken(token);
    if (!found) {
      return res.status(404).json({ error: 'Game night not found.' });
    }
    const { night, hostUsername, series } = found;
    const db = getDb();
    const rsvps = await db
      .select()
      .from(gameNightRsvps)
      .where(eq(gameNightRsvps.nightId, night.id))
      .orderBy(gameNightRsvps.createdAt);

    // The guest's stored rsvp id is a credential (E119): it arrives as the
    // `X-Rsvp-Id` header, with the `?rsvpId=` query kept for one release so an
    // already-open guest tab keeps resolving. Both paths gate on the same
    // `userId === null` guest check below and in canReplyInviteOnly.
    const rsvpIdParam: unknown = req.get('X-Rsvp-Id') || req.query.rsvpId;
    const guestRsvpId = typeof rsvpIdParam === 'string' && rsvpIdParam ? rsvpIdParam : undefined;

    let myRsvp: { id: string; displayName: string; status: RsvpStatus } | null = null;
    if (req.user) {
      const mine = rsvps.find((r) => r.userId === req.user!.id);
      if (mine) myRsvp = { id: mine.id, displayName: mine.displayName, status: mine.status };
    } else if (guestRsvpId) {
      const mine = rsvps.find((r) => r.id === guestRsvpId && r.userId === null);
      if (mine) myRsvp = { id: mine.id, displayName: mine.displayName, status: mine.status };
    }

    const options = (await loadNightOptions([night.id])).get(night.id) ?? [];
    // A blocked authed viewer can never reply, invite-only or not; tell the
    // page up front so it can show "ask the host for an invite" instead of
    // a doomed form.
    const blocked = req.user ? await isBlocked(night.id, req.user.id) : false;
    const canRsvp =
      !blocked &&
      (!night.inviteOnly ||
        (await canReplyInviteOnly(night, req.user, guestRsvpId, guestInviteToken(req))));
    res.json({
      night: {
        token: night.token,
        title: night.title,
        startsAt: night.startsAt,
        timezone: night.timezone,
        location: night.location,
        notes: night.notes,
        cancelledAt: night.cancelledAt,
        inviteOnly: night.inviteOnly,
        format: night.format,
        venue: night.venue,
        hostUsername,
        series,
      },
      canRsvp,
      rsvps: rsvps.map((r) => ({
        displayName: r.displayName,
        status: r.status,
        isHost: r.userId !== null && r.userId === night.hostUserId,
      })),
      myRsvp,
      options: toOptionViews(options, (v) =>
        req.user ? v.userId === req.user.id : myRsvp !== null && v.rsvpId === myRsvp.id
      ),
    });
  }
);

/**
 * RSVP — signed in or not. Authed callers get one row per night (upserted).
 * Guests create a row and get its id back; presenting that id later updates
 * the same row (stale/unknown ids fall through to create, so a guest whose
 * stored id vanished still lands an RSVP instead of an error).
 */
gameNightsRouter.post(
  '/public/:token/rsvp',
  rsvpLimiter,
  optionalOwner,
  async (req: Request, res: Response) => {
    const token = typeof req.params.token === 'string' ? req.params.token : '';
    const found = await findNightByToken(token);
    if (!found) {
      return res.status(404).json({ error: 'Game night not found.' });
    }
    const { night } = found;
    if (req.user && (await isBlocked(night.id, req.user.id))) {
      return res.status(403).json({ error: BLOCKED_ERROR });
    }
    const closed = nightClosedError(night);
    if (closed) {
      return res.status(400).json({ error: closed });
    }
    const rsvpBody = req.body as Record<string, unknown>;
    if (
      night.inviteOnly &&
      !(await canReplyInviteOnly(night, req.user, rsvpBody.rsvpId, guestInviteToken(req)))
    ) {
      return res.status(403).json({ error: INVITE_ONLY_ERROR });
    }
    const polling = (await loadNightOptions([night.id])).get(night.id) ?? [];
    if (polling.length > 0) {
      // Going/maybe/declined refers to a locked date; while polling, votes are the reply.
      return res
        .status(400)
        .json({ error: 'This night is still voting on a date — check the times you can make.' });
    }

    const body = req.body as Record<string, unknown>;
    if (!isRsvpStatus(body.status)) {
      return res.status(400).json({ error: "status must be 'going', 'maybe', or 'declined'." });
    }
    const status = body.status;
    const displayName = cleanRequired(body.displayName, NAME_MAX);
    // Per-night trade-board opt-in (w5-tonight-trades): null = field absent,
    // never coerced from a truthy-but-wrong-typed value — COALESCE below
    // then leaves an existing opt-in untouched instead of resetting it.
    const tradeOptIn = typeof body.tradeOptIn === 'boolean' ? body.tradeOptIn : null;
    if (!req.user && tradeOptIn === true) {
      // Guests structurally can't participate — no synced lists/binders to
      // trade from. false/absent is always accepted as a silent no-op.
      return res.status(400).json({ error: "Sign in to join tonight's trades." });
    }

    const pool = getPool();
    const now = Date.now();

    if (req.user) {
      const name = displayName ?? (await resolveDisplayLabel(req.user.id));
      // trade_opt_in = COALESCE($7, existing) — NOT a bare assignment. This is
      // the single write path for every RSVP field, so an unrelated status
      // change (going → maybe) with no tradeOptIn in the body must never
      // reset a prior true opt-in back to false.
      const upsert = await pool.query<{ id: string; trade_opt_in: boolean }>(
        `INSERT INTO game_night_rsvps (id, night_id, user_id, display_name, status, trade_opt_in, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, COALESCE($7, false), $6, $6)
         ON CONFLICT (night_id, user_id) WHERE user_id IS NOT NULL
         DO UPDATE SET status = $5, display_name = $4,
                       trade_opt_in = COALESCE($7, game_night_rsvps.trade_opt_in),
                       updated_at = $6
         RETURNING id, trade_opt_in`,
        [crypto.randomUUID(), night.id, req.user.id, name, status, now, tradeOptIn]
      );
      return res.json({
        rsvp: {
          id: upsert.rows[0].id,
          displayName: name,
          status,
          tradeOptIn: upsert.rows[0].trade_opt_in,
        },
      });
    }

    // Guest path. Try updating their existing row first.
    if (typeof body.rsvpId === 'string' && body.rsvpId.length > 0) {
      const updated = await pool.query<{ id: string; display_name: string }>(
        `UPDATE game_night_rsvps
            SET status = $1, display_name = COALESCE($2, display_name), updated_at = $3
          WHERE id = $4 AND night_id = $5 AND user_id IS NULL
          RETURNING id, display_name`,
        [status, displayName, now, body.rsvpId, night.id]
      );
      if (updated.rows.length > 0) {
        const r = updated.rows[0];
        return res.json({ rsvp: { id: r.id, displayName: r.display_name, status } });
      }
    }
    if (!displayName) {
      return res
        .status(400)
        .json({ error: `displayName is required (max ${NAME_MAX} characters).` });
    }
    const count = await pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM game_night_rsvps WHERE night_id = $1`,
      [night.id]
    );
    if (Number(count.rows[0].n) >= MAX_RSVPS) {
      // Hard cap, no waitlist — no physical game night exceeds this.
      return res.status(400).json({ error: 'This game night is full.' });
    }
    const id = crypto.randomUUID();
    await pool.query(
      `INSERT INTO game_night_rsvps (id, night_id, user_id, display_name, status, created_at, updated_at)
       VALUES ($1, $2, NULL, $3, $4, $5, $5)`,
      [id, night.id, displayName, status, now]
    );
    res.status(201).json({ rsvp: { id, displayName, status } });
  }
);

/**
 * Cast the caller's votes — the full set of slots they can make (checkbox
 * semantics: the sent list replaces their previous votes; an empty list
 * retracts them all). Works signed in or as a guest, with the same identity
 * rules as RSVPs; guests get their rsvp credential back to store.
 */
gameNightsRouter.post(
  '/public/:token/votes',
  rsvpLimiter,
  optionalOwner,
  async (req: Request, res: Response) => {
    const token = typeof req.params.token === 'string' ? req.params.token : '';
    const found = await findNightByToken(token);
    if (!found) {
      return res.status(404).json({ error: 'Game night not found.' });
    }
    const { night } = found;
    if (req.user && (await isBlocked(night.id, req.user.id))) {
      return res.status(403).json({ error: BLOCKED_ERROR });
    }
    const closed = nightClosedError(night);
    if (closed) {
      return res.status(400).json({ error: closed });
    }
    if (
      night.inviteOnly &&
      !(await canReplyInviteOnly(
        night,
        req.user,
        (req.body as Record<string, unknown>).rsvpId,
        guestInviteToken(req)
      ))
    ) {
      return res.status(403).json({ error: INVITE_ONLY_ERROR });
    }
    const pool = getPool();
    const optionRows = await pool.query<{ id: string }>(
      `SELECT id FROM game_night_options WHERE night_id = $1`,
      [night.id]
    );
    if (optionRows.rows.length === 0) {
      return res.status(400).json({ error: 'Voting is closed — a date is locked in.' });
    }

    const body = req.body as Record<string, unknown>;
    const raw = body.optionIds;
    if (!Array.isArray(raw) || raw.some((x) => typeof x !== 'string')) {
      return res.status(400).json({ error: 'optionIds must be an array of option ids.' });
    }
    const valid = new Set(optionRows.rows.map((r) => r.id));
    const optionIds = [...new Set(raw as string[])];
    if (optionIds.some((id) => !valid.has(id))) {
      return res.status(400).json({ error: 'Unknown option id.' });
    }

    const resolved = await resolveVoterRsvp(night, req.user, body);
    if ('error' in resolved) {
      return res.status(resolved.status).json({ error: resolved.error });
    }
    const now = Date.now();
    await pool.query(
      `DELETE FROM game_night_votes
        WHERE rsvp_id = $1
          AND option_id IN (SELECT id FROM game_night_options WHERE night_id = $2)`,
      [resolved.rsvp.id, night.id]
    );
    if (optionIds.length > 0) {
      await pool.query(
        `INSERT INTO game_night_votes (option_id, rsvp_id, created_at)
         SELECT unnest($1::text[]), $2, $3`,
        [optionIds, resolved.rsvp.id, now]
      );
    }
    res.json({ rsvp: resolved.rsvp });
  }
);

/**
 * Suggest an extra time slot — any attendee can, flagged with their name so
 * the poll shows whose idea it was. Proposing implies being able to make it,
 * so the proposer is auto-voted for their slot.
 */
gameNightsRouter.post(
  '/public/:token/options',
  rsvpLimiter,
  optionalOwner,
  async (req: Request, res: Response) => {
    const token = typeof req.params.token === 'string' ? req.params.token : '';
    const found = await findNightByToken(token);
    if (!found) {
      return res.status(404).json({ error: 'Game night not found.' });
    }
    const { night } = found;
    if (req.user && (await isBlocked(night.id, req.user.id))) {
      return res.status(403).json({ error: BLOCKED_ERROR });
    }
    const closed = nightClosedError(night);
    if (closed) {
      return res.status(400).json({ error: closed });
    }
    if (
      night.inviteOnly &&
      !(await canReplyInviteOnly(
        night,
        req.user,
        (req.body as Record<string, unknown>).rsvpId,
        guestInviteToken(req)
      ))
    ) {
      return res.status(403).json({ error: INVITE_ONLY_ERROR });
    }
    const pool = getPool();
    const existing = await pool.query<{ starts_at: string }>(
      `SELECT starts_at FROM game_night_options WHERE night_id = $1`,
      [night.id]
    );
    if (existing.rows.length === 0) {
      return res.status(400).json({ error: 'Voting is closed — a date is locked in.' });
    }
    const body = req.body as Record<string, unknown>;
    if (!isValidStartsAt(body.startsAt)) {
      return res.status(400).json({ error: 'startsAt must be a valid epoch-ms timestamp.' });
    }
    if (existing.rows.some((r) => Number(r.starts_at) === body.startsAt)) {
      return res.status(400).json({ error: 'That time is already an option.' });
    }
    if (existing.rows.length >= MAX_OPTIONS) {
      return res.status(400).json({ error: `A poll can have up to ${MAX_OPTIONS} options.` });
    }

    const resolved = await resolveVoterRsvp(night, req.user, body);
    if ('error' in resolved) {
      return res.status(resolved.status).json({ error: resolved.error });
    }
    const now = Date.now();
    const optionId = crypto.randomUUID();
    await pool.query(
      `INSERT INTO game_night_options (id, night_id, starts_at, proposed_by, created_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [optionId, night.id, body.startsAt, resolved.rsvp.displayName, now]
    );
    await pool.query(
      `INSERT INTO game_night_votes (option_id, rsvp_id, created_at) VALUES ($1, $2, $3)`,
      [optionId, resolved.rsvp.id, now]
    );
    // Keep the polling invariant: the night's startsAt mirrors the latest slot.
    await pool.query(`UPDATE game_nights SET starts_at = GREATEST(starts_at, $2) WHERE id = $1`, [
      night.id,
      body.startsAt,
    ]);
    res.status(201).json({ rsvp: resolved.rsvp });
  }
);

/**
 * OG/Twitter unfurl metadata for `/gn/:token` — the link's group-chat preview
 * ("Friday commander — hosted by anna · Fri, Jul 10, 7:00 PM · 3 going").
 * Times render in the host's timezone when we have it, else date-only UTC so
 * we never unfurl a confidently wrong hour.
 */
export async function lookupGameNightLandingMeta(token: string): Promise<ShareLandingMeta | null> {
  const found = await findNightByToken(token);
  if (!found) return null;
  const { night, hostUsername } = found;
  const when = night.timezone
    ? new Intl.DateTimeFormat('en-US', {
        timeZone: night.timezone,
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      }).format(night.startsAt)
    : new Intl.DateTimeFormat('en-US', {
        timeZone: 'UTC',
        weekday: 'short',
        month: 'short',
        day: 'numeric',
      }).format(night.startsAt);
  const going = (
    await getPool().query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM game_night_rsvps WHERE night_id = $1 AND status = 'going'`,
      [night.id]
    )
  ).rows[0].n;
  const optionCount = Number(
    (
      await getPool().query<{ n: string }>(
        `SELECT COUNT(*) AS n FROM game_night_options WHERE night_id = $1`,
        [night.id]
      )
    ).rows[0].n
  );
  const description = night.cancelledAt
    ? `This game night was cancelled.`
    : optionCount > 0
      ? `Voting on a date — ${optionCount} times proposed. Vote on ${SITE_NAME} — no account needed.`
      : `${when}${night.location ? ` · ${night.location}` : ''} · ${going} going. RSVP on ${SITE_NAME} — no account needed.`;
  return {
    title: `${night.title} — hosted by ${hostUsername}`,
    description,
    url: `${ORIGIN}/gn/${token}`,
  };
}

/**
 * OG/Twitter unfurl for the stable series link `/gn/s/:token` — the current
 * occurrence's unfurl marked as weekly. Scraper reads materialize the next
 * occurrence too (idempotent), so a pinned link unfurls this week's night.
 */
export async function lookupGameNightSeriesLandingMeta(
  token: string
): Promise<ShareLandingMeta | null> {
  const rows = await getPool().query<{ id: string; ended_at: string | null }>(
    `SELECT id, ended_at FROM game_night_series WHERE token = $1`,
    [token]
  );
  if (rows.rows.length === 0) return null;
  const series = rows.rows[0];
  if (series.ended_at === null) {
    await ensureNextOccurrence(series.id);
  }
  const night = await resolveSeriesNight(series.id);
  if (!night) return null;
  const meta = await lookupGameNightLandingMeta(night.token);
  if (!meta) return null;
  return {
    ...meta,
    description: `Repeats weekly. ${meta.description}`,
    url: `${ORIGIN}/gn/s/${token}`,
  };
}
