import crypto from 'crypto';
import { createServer, type Server } from 'node:http';
import express from 'express';
import cookieParser from 'cookie-parser';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from './db/schema';
import { setDbForTesting, closeDb } from './db';
import { markDbReadyForTesting } from './db/readiness';
import { authRouter } from './routes/auth';
import { cardImagesRouter } from './routes/card-images';
import { cardLookupRouter } from './routes/card-lookup';
import { adminRouter } from './routes/admin';
import { adminBracketVotesRouter } from './routes/admin-bracket-votes';
import { syncRouter } from './routes/sync';
import { gamesRouter } from './routes/games';
import { gameResultsRouter } from './routes/game-results';
import { combosRouter } from './routes/combos';
import { aggregatesRouter } from './routes/aggregates';
import { sharesRouter } from './routes/shares';
import { feedbackRouter } from './routes/feedback';
import { offlineRouter } from './routes/offline';
import { scannerRouter } from './routes/scanner';
import { friendsRouter } from './routes/friends';
import { usersRouter } from './routes/users';
import { gameNightsRouter } from './routes/game-nights';
import { podsRouter } from './routes/pods';
import { podStatsRouter } from './routes/pod-stats';
import { tonightTradesRouter } from './routes/tonight-trades';
import { tradesRouter } from './routes/trades';
import { publicationsRouter } from './routes/publications';
import { FEATURE_TABLES_DDL } from './db/schema-feature-tables';
import { publicRouter } from './routes/public';
import { reportsRouter } from './routes/reports';
import { discoverRouter } from './routes/discover';
import { activityRouter } from './routes/activity';
import { followsRouter } from './routes/follows';
import { bracketVotesRouter } from './routes/bracket-votes';
import { dailyRouter } from './routes/daily';
import { brewersRouter } from './routes/brewers';
import { aiRouter } from './routes/ai';
import { eventsRouter } from './routes/events';
import { edhrecRouter } from './routes/edhrec';
import { mpcRouter } from './routes/mpc';
import { spellbookRouter } from './routes/spellbook';

/**
 * Returns the Postgres connection string for tests. vitest.global-setup.ts
 * guarantees `TEST_DATABASE_URL` is set before any worker spawns (explicit
 * env → dev container → throwaway testcontainer), so this is always defined
 * at test time.
 */
export function testDatabaseUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    throw new Error(
      'TEST_DATABASE_URL is not set — vitest.global-setup.ts should have set it. ' +
        'Did the testcontainer fail to start, or is this code running outside vitest?'
    );
  }
  return url;
}

export interface TestEnv {
  /**
   * A **listening** `http.Server`, not the bare Express app — see the note in
   * `createTestEnv` on why this must not be a function.
   */
  app: Server;
  pool: Pool;
  cleanup: () => Promise<void>;
}

/**
 * Spin up an Express app pointed at an isolated Postgres schema. Each test
 * file gets its own schema so they can run in parallel without colliding on
 * the shared `users` table.
 */
export async function createTestEnv(): Promise<TestEnv> {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-test-secret-test';
  const schemaName = `t_${crypto.randomBytes(6).toString('hex')}`;
  const url = testDatabaseUrl();
  // The schema has to exist before any pooled connection can select into it,
  // and this bootstrap pool is thrown away immediately afterwards.
  const bootstrap = new Pool({ connectionString: url, max: 1 });
  await bootstrap.query(`CREATE SCHEMA IF NOT EXISTS ${schemaName}`);
  await bootstrap.end();

  /**
   * search_path is a **connection startup parameter**, not something we set
   * afterwards.
   *
   * This used to be `pool.on('connect', (c) => c.query('SET search_path …'))`,
   * which races: node-postgres emits `connect` and hands the client straight to
   * whoever is waiting — it does not await the listener. Under full-suite load
   * (parallel workers, `max: 4`, new connections opening while queries queue) a
   * query could therefore run *before* the SET landed and fall through to the
   * default `"$user", public` — i.e. against whatever real database the dev box
   * has on 5432. The `.catch(() => {})` on that SET then swallowed any failure,
   * so it surfaced only as an unrelated-looking flake much later (a register
   * returning 400 in `friends.test.ts`, green on the next run).
   *
   * Passing `options` makes Postgres itself apply it as the connection opens,
   * before a single query can be issued on it. No race, nothing to swallow.
   */
  const pool = new Pool({
    connectionString: url,
    max: 4,
    options: `-c search_path=${schemaName}`,
  });
  await pool.query(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT,
      email TEXT,
      email_verified BOOLEAN NOT NULL DEFAULT false,
      role TEXT NOT NULL DEFAULT 'user',
      created_at BIGINT NOT NULL,
      auto_linked_at BIGINT,
      display_name TEXT,
      bio TEXT,
      avatar_card_id TEXT,
      avatar_card_name TEXT,
      avatar_image_url TEXT,
      profile_hidden_at BIGINT,
      ai_opt_in BOOLEAN NOT NULL DEFAULT false,
      ai_daily_limit INTEGER,
      ai_access BOOLEAN NOT NULL DEFAULT false,
      inbox_seen_at BIGINT,
      notify_email BOOLEAN NOT NULL DEFAULT true,
      username_changed_at BIGINT,
      collection_visibility TEXT DEFAULT 'public',
      sessions_valid_after BIGINT,
      is_official BOOLEAN NOT NULL DEFAULT false,
      pinned_deck_slug TEXT,
      show_game_record BOOLEAN NOT NULL DEFAULT false
    );
    CREATE UNIQUE INDEX users_email_idx ON users(email);
    CREATE TABLE username_history (
      username TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      released_at BIGINT NOT NULL,
      reserved_until BIGINT NOT NULL
    );
    CREATE INDEX username_history_user_idx ON username_history(user_id);
    CREATE TABLE ai_reviews (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      feature TEXT NOT NULL,
      input_hash TEXT NOT NULL,
      model TEXT NOT NULL,
      content TEXT NOT NULL,
      input_tokens INTEGER NOT NULL,
      output_tokens INTEGER NOT NULL,
      cache_write_tokens INTEGER NOT NULL DEFAULT 0,
      cache_read_tokens INTEGER NOT NULL DEFAULT 0,
      created_at BIGINT NOT NULL,
      deck_id TEXT,
      prompt_version TEXT,
      fetched_names JSONB,
      question TEXT,
      grounding JSONB,
      deck_snapshot JSONB
    );
    CREATE UNIQUE INDEX ai_reviews_key_idx ON ai_reviews(user_id, feature, input_hash);
    CREATE INDEX ai_reviews_user_day_idx ON ai_reviews(user_id, created_at);
    CREATE TABLE auth_identities (
      provider TEXT NOT NULL,
      provider_subject TEXT NOT NULL,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at BIGINT NOT NULL,
      PRIMARY KEY (provider, provider_subject)
    );
    CREATE INDEX auth_identities_user_idx ON auth_identities(user_id);
    CREATE TABLE auth_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      purpose TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      email TEXT,
      expires_at BIGINT NOT NULL,
      used_at BIGINT,
      created_at BIGINT NOT NULL
    );
    CREATE INDEX auth_tokens_user_purpose_idx ON auth_tokens(user_id, purpose);
    CREATE SEQUENCE user_data_rev_seq;
    CREATE TABLE user_imports (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      data JSONB,
      rev BIGINT NOT NULL,
      deleted_at BIGINT,
      updated_at BIGINT NOT NULL,
      PRIMARY KEY (user_id, id)
    );
    CREATE INDEX user_imports_rev_idx ON user_imports(user_id, rev);
    CREATE TABLE user_cards (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      import_id TEXT NOT NULL,
      data JSONB,
      rev BIGINT NOT NULL,
      deleted_at BIGINT,
      updated_at BIGINT NOT NULL,
      PRIMARY KEY (user_id, id)
    );
    CREATE INDEX user_cards_rev_idx ON user_cards(user_id, rev);
    CREATE INDEX user_cards_import_idx ON user_cards(user_id, import_id);
    CREATE INDEX user_cards_oracle_idx
      ON user_cards (user_id, (data->>'oracleId')) WHERE deleted_at IS NULL;
    CREATE TABLE user_binders (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      data JSONB,
      rev BIGINT NOT NULL,
      deleted_at BIGINT,
      updated_at BIGINT NOT NULL,
      PRIMARY KEY (user_id, id)
    );
    CREATE INDEX user_binders_rev_idx ON user_binders(user_id, rev);
    CREATE TABLE user_decks (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      data JSONB,
      rev BIGINT NOT NULL,
      deleted_at BIGINT,
      updated_at BIGINT NOT NULL,
      PRIMARY KEY (user_id, id)
    );
    CREATE INDEX user_decks_rev_idx ON user_decks(user_id, rev);
    CREATE TABLE user_games (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      data JSONB,
      rev BIGINT NOT NULL,
      deleted_at BIGINT,
      updated_at BIGINT NOT NULL,
      PRIMARY KEY (user_id, id)
    );
    CREATE INDEX user_games_rev_idx ON user_games(user_id, rev);
    CREATE TABLE user_lists (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      data JSONB,
      rev BIGINT NOT NULL,
      deleted_at BIGINT,
      updated_at BIGINT NOT NULL,
      PRIMARY KEY (user_id, id)
    );
    CREATE INDEX user_lists_rev_idx ON user_lists(user_id, rev);
    CREATE TABLE user_cubes (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      data JSONB,
      rev BIGINT NOT NULL,
      deleted_at BIGINT,
      updated_at BIGINT NOT NULL,
      PRIMARY KEY (user_id, id)
    );
    CREATE INDEX user_cubes_rev_idx ON user_cubes(user_id, rev);
    CREATE TABLE game_sessions (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      host_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status TEXT NOT NULL,
      state JSONB NOT NULL,
      version INTEGER NOT NULL DEFAULT 0,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL,
      discord_channel_id TEXT
    );
    CREATE INDEX game_sessions_host_idx ON game_sessions(host_user_id);
    CREATE INDEX game_sessions_updated_idx ON game_sessions(updated_at);
    CREATE TABLE combos (
      id TEXT PRIMARY KEY,
      identity TEXT NOT NULL,
      produces JSONB NOT NULL,
      prerequisites JSONB,
      description TEXT,
      mana_needed TEXT,
      popularity INTEGER NOT NULL DEFAULT 0,
      legalities JSONB NOT NULL,
      card_count INTEGER NOT NULL,
      bracket INTEGER,
      bracket_tag TEXT,
      templates JSONB,
      template_queries JSONB,
      updated_at BIGINT NOT NULL
    );
    CREATE TABLE combo_cards (
      combo_id TEXT NOT NULL REFERENCES combos(id) ON DELETE CASCADE,
      oracle_id TEXT NOT NULL,
      card_name TEXT NOT NULL,
      quantity INTEGER NOT NULL DEFAULT 1,
      position INTEGER NOT NULL,
      PRIMARY KEY (combo_id, oracle_id)
    );
    CREATE INDEX combo_cards_oracle_idx ON combo_cards(oracle_id);
    CREATE TABLE combo_ingest_runs (
      id TEXT PRIMARY KEY,
      started_at BIGINT NOT NULL,
      finished_at BIGINT,
      combos_written INTEGER,
      source TEXT NOT NULL,
      error TEXT
    );
    CREATE TABLE shares (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      resource_id TEXT NOT NULL DEFAULT '',
      created_at BIGINT NOT NULL,
      revoked_at BIGINT,
      audience TEXT NOT NULL DEFAULT 'link',
      addressee_id TEXT REFERENCES users(id) ON DELETE SET NULL
    );
    CREATE INDEX shares_user_idx ON shares(user_id);
    CREATE INDEX shares_resource_idx ON shares(user_id, kind, resource_id);
    CREATE INDEX shares_audience_idx ON shares(user_id, audience) WHERE revoked_at IS NULL;
    CREATE INDEX shares_addressee_idx ON shares(addressee_id) WHERE addressee_id IS NOT NULL;
    CREATE TABLE deck_feedback (
      id TEXT PRIMARY KEY,
      share_token TEXT NOT NULL REFERENCES shares(token) ON DELETE CASCADE,
      owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      deck_id TEXT NOT NULL,
      author_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      author_name TEXT NOT NULL,
      comment TEXT NOT NULL DEFAULT '',
      bracket_suggestion INTEGER,
      suggestions JSONB NOT NULL,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL,
      bracket_scheme TEXT
    );
    CREATE INDEX deck_feedback_deck_idx ON deck_feedback(owner_user_id, deck_id);
    CREATE INDEX deck_feedback_token_idx ON deck_feedback(share_token);
    CREATE TABLE game_nights (
      id TEXT PRIMARY KEY,
      token TEXT NOT NULL UNIQUE,
      host_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      starts_at BIGINT NOT NULL,
      timezone TEXT,
      location TEXT,
      notes TEXT,
      created_at BIGINT NOT NULL,
      cancelled_at BIGINT
    );
    CREATE INDEX game_nights_host_idx ON game_nights(host_user_id);
    CREATE INDEX game_nights_starts_idx ON game_nights(starts_at);
    CREATE TABLE game_night_invites (
      night_id TEXT NOT NULL REFERENCES game_nights(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at BIGINT NOT NULL,
      PRIMARY KEY (night_id, user_id)
    );
    CREATE INDEX game_night_invites_user_idx ON game_night_invites(user_id);
    CREATE TABLE game_night_rsvps (
      id TEXT PRIMARY KEY,
      night_id TEXT NOT NULL REFERENCES game_nights(id) ON DELETE CASCADE,
      user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      display_name TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL
    );
    CREATE INDEX game_night_rsvps_night_idx ON game_night_rsvps(night_id);
    CREATE UNIQUE INDEX game_night_rsvps_user_idx
      ON game_night_rsvps(night_id, user_id) WHERE user_id IS NOT NULL;
    ALTER TABLE game_night_rsvps ADD COLUMN trade_opt_in BOOLEAN NOT NULL DEFAULT false;
    CREATE TABLE game_night_options (
      id TEXT PRIMARY KEY,
      night_id TEXT NOT NULL REFERENCES game_nights(id) ON DELETE CASCADE,
      starts_at BIGINT NOT NULL,
      proposed_by TEXT,
      created_at BIGINT NOT NULL
    );
    CREATE INDEX game_night_options_night_idx ON game_night_options(night_id);
    CREATE TABLE game_night_votes (
      option_id TEXT NOT NULL REFERENCES game_night_options(id) ON DELETE CASCADE,
      rsvp_id TEXT NOT NULL REFERENCES game_night_rsvps(id) ON DELETE CASCADE,
      created_at BIGINT NOT NULL,
      PRIMARY KEY (option_id, rsvp_id)
    );
    CREATE INDEX game_night_votes_rsvp_idx ON game_night_votes(rsvp_id);
    CREATE TABLE game_night_series (
      id TEXT PRIMARY KEY,
      token TEXT NOT NULL UNIQUE,
      host_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at BIGINT NOT NULL,
      ended_at BIGINT
    );
    ALTER TABLE game_nights ADD COLUMN series_id TEXT REFERENCES game_night_series(id) ON DELETE SET NULL;
    CREATE UNIQUE INDEX game_nights_series_slot_idx
      ON game_nights(series_id, starts_at) WHERE series_id IS NOT NULL;
    ALTER TABLE game_nights ADD COLUMN invite_only BOOLEAN NOT NULL DEFAULT FALSE;
    CREATE TABLE game_night_blocks (
      night_id TEXT NOT NULL REFERENCES game_nights(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at BIGINT NOT NULL,
      PRIMARY KEY (night_id, user_id)
    );
    CREATE INDEX game_night_blocks_user_idx ON game_night_blocks(user_id);
    ALTER TABLE game_nights ADD COLUMN format TEXT;
    ALTER TABLE game_nights ADD COLUMN venue TEXT NOT NULL DEFAULT 'table';
    CREATE TABLE game_night_guest_invites (
      id TEXT PRIMARY KEY,
      night_id TEXT REFERENCES game_nights(id) ON DELETE CASCADE,
      series_id TEXT REFERENCES game_night_series(id) ON DELETE CASCADE,
      token TEXT NOT NULL UNIQUE,
      label TEXT NOT NULL,
      created_at BIGINT NOT NULL,
      revoked_at BIGINT,
      CHECK ((night_id IS NULL) <> (series_id IS NULL))
    );
    CREATE INDEX game_night_guest_invites_night_idx ON game_night_guest_invites(night_id);
    CREATE INDEX game_night_guest_invites_series_idx ON game_night_guest_invites(series_id);
    CREATE TABLE friendships (
      requester_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      addressee_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status TEXT NOT NULL,
      created_at BIGINT NOT NULL,
      accepted_at BIGINT,
      PRIMARY KEY (requester_id, addressee_id)
    );
    CREATE INDEX friendships_addressee_idx ON friendships(addressee_id);
    CREATE INDEX friendships_status_idx ON friendships(status);
    CREATE UNIQUE INDEX friendships_pair_idx
      ON friendships (LEAST(requester_id, addressee_id), GREATEST(requester_id, addressee_id));
    CREATE TABLE trade_offers (
      id TEXT PRIMARY KEY,
      proposer_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      recipient_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      proposer_cards JSONB NOT NULL,
      recipient_cards JSONB NOT NULL,
      proposer_settled_at BIGINT,
      recipient_settled_at BIGINT,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL,
      resolved_at BIGINT,
      proposer_hidden_at BIGINT,
      recipient_hidden_at BIGINT
    );
    CREATE INDEX trade_offers_recipient_idx ON trade_offers(recipient_id, status);
    CREATE INDEX trade_offers_proposer_idx ON trade_offers(proposer_id, status);
    CREATE TABLE pods (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at BIGINT NOT NULL
    );
    CREATE INDEX pods_owner_idx ON pods(owner_user_id);
    CREATE TABLE pod_members (
      pod_id TEXT NOT NULL REFERENCES pods(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status TEXT NOT NULL,
      invited_at BIGINT NOT NULL,
      joined_at BIGINT,
      PRIMARY KEY (pod_id, user_id)
    );
    CREATE INDEX pod_members_user_idx ON pod_members(user_id);

    CREATE TABLE game_results (
      session_id TEXT PRIMARY KEY,
      code TEXT NOT NULL,
      format TEXT NOT NULL,
      starting_life INTEGER NOT NULL,
      winner_seat INTEGER,
      winner_user_id TEXT,
      started_at BIGINT,
      ended_at BIGINT NOT NULL,
      duration_ms BIGINT NOT NULL,
      participants JSONB NOT NULL,
      notable_events JSONB,
      summary JSONB,
      created_at BIGINT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'online',
      recorded_by_user_id TEXT,
      host_user_id TEXT,
      coop_outcome TEXT,
      horde_id TEXT,
      turn_order TEXT,
      commander_damage_enabled BOOLEAN,
      poison_enabled BOOLEAN
    );
    CREATE INDEX game_results_participants_idx ON game_results USING GIN (participants);
    CREATE INDEX game_results_ended_idx ON game_results(ended_at DESC);
    CREATE INDEX game_results_recorded_by_idx ON game_results(recorded_by_user_id);
    CREATE INDEX game_results_host_idx ON game_results(host_user_id);
    CREATE TABLE game_result_hidden (
      session_id TEXT NOT NULL,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      hidden_at BIGINT NOT NULL,
      PRIMARY KEY (session_id, user_id)
    );
    CREATE INDEX game_result_hidden_user_idx ON game_result_hidden(user_id);
    CREATE TABLE app_migrations (
      name TEXT PRIMARY KEY,
      applied_at BIGINT NOT NULL
    );
    CREATE TABLE deck_publications (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      deck_id TEXT NOT NULL,
      slug TEXT NOT NULL,
      deck_name TEXT NOT NULL,
      format TEXT NOT NULL,
      commander_name TEXT,
      commander_image_normal TEXT,
      og_art_crop TEXT,
      color_identity JSONB NOT NULL DEFAULT '[]',
      bracket INTEGER,
      estimated_bracket INTEGER,
      estimated_bracket_floor BOOLEAN NOT NULL DEFAULT false,
      bracket_scheme TEXT,
      card_count INTEGER NOT NULL DEFAULT 0,
      view_count INTEGER NOT NULL DEFAULT 0,
      copy_count INTEGER NOT NULL DEFAULT 0,
      like_count INTEGER NOT NULL DEFAULT 0,
      deck_rev BIGINT NOT NULL DEFAULT 0,
      published_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL,
      unpublished_at BIGINT,
      moderated_at BIGINT,
      PRIMARY KEY (user_id, deck_id)
    );
    CREATE UNIQUE INDEX deck_publications_slug_idx ON deck_publications(slug);
    ${FEATURE_TABLES_DDL}
    CREATE INDEX deck_publications_public_idx
      ON deck_publications(updated_at DESC) WHERE unpublished_at IS NULL;
    CREATE INDEX deck_publications_published_idx
      ON deck_publications (published_at DESC) WHERE unpublished_at IS NULL;
    CREATE INDEX deck_publications_copy_count_idx
      ON deck_publications (copy_count DESC) WHERE unpublished_at IS NULL;
    CREATE INDEX deck_publications_view_count_idx
      ON deck_publications (view_count DESC) WHERE unpublished_at IS NULL;
    CREATE INDEX deck_publications_like_count_idx
      ON deck_publications (like_count DESC) WHERE unpublished_at IS NULL;
    CREATE INDEX deck_publications_commander_prefix_idx
      ON deck_publications (lower(commander_name) text_pattern_ops) WHERE unpublished_at IS NULL;
    CREATE TABLE user_follows (
      follower_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      followee_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at BIGINT NOT NULL,
      PRIMARY KEY (follower_id, followee_id),
      CHECK (follower_id <> followee_id)
    );
    CREATE INDEX user_follows_followee_idx ON user_follows (followee_id, created_at DESC);
    CREATE TABLE daily_results (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      puzzle_date TEXT NOT NULL,
      solved BOOLEAN NOT NULL,
      guesses INTEGER NOT NULL,
      created_at BIGINT NOT NULL,
      PRIMARY KEY (user_id, puzzle_date)
    );
    CREATE INDEX daily_results_date_idx ON daily_results (puzzle_date);
    CREATE TABLE daily_puzzles (
      puzzle_date TEXT PRIMARY KEY,
      number INTEGER NOT NULL,
      name TEXT NOT NULL,
      payload JSONB NOT NULL,
      created_at BIGINT NOT NULL
    );
    CREATE TABLE daily_progress (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      puzzle_date TEXT NOT NULL,
      guesses JSONB NOT NULL DEFAULT '[]',
      gave_up BOOLEAN NOT NULL DEFAULT false,
      updated_at BIGINT NOT NULL,
      PRIMARY KEY (user_id, puzzle_date)
    );
    CREATE TABLE deck_likes (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      slug TEXT NOT NULL,
      deck_owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at BIGINT NOT NULL,
      PRIMARY KEY (user_id, slug)
    );
    CREATE INDEX deck_likes_owner_idx ON deck_likes (deck_owner_id, created_at DESC);
    CREATE TABLE deck_bookmarks (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      slug TEXT NOT NULL,
      deck_owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at BIGINT NOT NULL,
      PRIMARY KEY (user_id, slug)
    );
    CREATE INDEX deck_bookmarks_user_idx ON deck_bookmarks (user_id, created_at DESC);
    CREATE TABLE content_reports (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      target_id TEXT NOT NULL,
      target_owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      reporter_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      reason TEXT NOT NULL,
      created_at BIGINT NOT NULL,
      resolved_at BIGINT,
      resolution TEXT
    );
    CREATE INDEX content_reports_unresolved_idx ON content_reports(created_at) WHERE resolved_at IS NULL;
    CREATE INDEX content_reports_owner_idx ON content_reports(target_owner_id);

    CREATE TABLE aggregate_rollup_runs (
      id TEXT PRIMARY KEY,
      started_at BIGINT NOT NULL,
      finished_at BIGINT,
      commanders_written INTEGER,
      error TEXT
    );
    CREATE TABLE commander_stats (
      commander_key TEXT PRIMARY KEY,
      commander_name TEXT NOT NULL,
      partner_name TEXT,
      commander_oracle_id TEXT NOT NULL,
      partner_oracle_id TEXT,
      deck_count INTEGER NOT NULL,
      new_last_7d INTEGER NOT NULL DEFAULT 0,
      avg_bracket REAL,
      bracket_sample_count INTEGER NOT NULL DEFAULT 0,
      budget_low_count INTEGER,
      budget_mid_count INTEGER,
      budget_high_count INTEGER,
      computed_at BIGINT NOT NULL
    );
    CREATE INDEX commander_stats_new7d_idx ON commander_stats(new_last_7d DESC);
    CREATE TABLE commander_card_inclusion (
      commander_key TEXT NOT NULL REFERENCES commander_stats(commander_key) ON DELETE CASCADE,
      oracle_id TEXT NOT NULL,
      card_name TEXT NOT NULL,
      deck_count INTEGER NOT NULL,
      rank INTEGER NOT NULL,
      PRIMARY KEY (commander_key, oracle_id)
    );
    CREATE INDEX commander_card_inclusion_rank_idx ON commander_card_inclusion(commander_key, rank);
    CREATE TABLE edhrec_top_lists (
      list_key TEXT PRIMARY KEY,
      entries JSONB NOT NULL,
      source_url TEXT NOT NULL,
      fetched_at BIGINT NOT NULL,
      checked_at BIGINT NOT NULL
    );
    CREATE TABLE event_counts (
      day DATE NOT NULL,
      name TEXT NOT NULL,
      path TEXT NOT NULL,
      count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (day, name, path)
    );
    CREATE TABLE error_counts (
      day DATE NOT NULL,
      path TEXT NOT NULL,
      kind TEXT NOT NULL,
      message TEXT NOT NULL,
      frame TEXT NOT NULL DEFAULT '',
      count INTEGER NOT NULL DEFAULT 0,
      last_seen TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (day, path, kind, message, frame)
    );
    CREATE INDEX error_counts_last_seen_idx ON error_counts(last_seen);
    CREATE TABLE vital_counts (
      day DATE NOT NULL,
      path TEXT NOT NULL,
      metric TEXT NOT NULL,
      rating TEXT NOT NULL,
      count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (day, path, metric, rating)
    );
    CREATE TABLE suggestion_counts (
      day DATE NOT NULL,
      surface TEXT NOT NULL,
      action TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      rank SMALLINT NOT NULL DEFAULT 0,
      commander TEXT NOT NULL,
      partner TEXT NOT NULL DEFAULT '',
      card_in TEXT NOT NULL DEFAULT '',
      card_out TEXT NOT NULL DEFAULT '',
      commander_name TEXT NOT NULL DEFAULT '',
      count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (day, surface, action, reason, rank, commander, partner, card_in, card_out)
    );
  `);

  const db = drizzle(pool, { schema });
  setDbForTesting(pool, db);
  // The schema above is in place, so code that checks the boot gate
  // (db/readiness.ts; e.g. the events router) behaves as on a ready server.
  markDbReadyForTesting();

  const app = express();
  app.use(cookieParser());
  app.use(express.json({ limit: '10mb' }));
  app.use('/api/auth', authRouter);
  app.use('/api/admin/bracket-votes', adminBracketVotesRouter);
  app.use('/api/admin', adminRouter);
  app.use('/api/sync', syncRouter);
  app.use('/api/games', gamesRouter);
  app.use('/api/game-results', gameResultsRouter);
  app.use('/api/combos', combosRouter);
  app.use('/api/aggregates', aggregatesRouter);
  app.use('/api/edhrec', edhrecRouter);
  app.use('/api/mpc', mpcRouter);
  app.use('/api/spellbook', spellbookRouter);
  app.use('/api/shares', sharesRouter);
  app.use('/api/feedback', feedbackRouter);
  app.use('/api/offline', offlineRouter);
  app.use('/api/scanner', scannerRouter);
  app.use('/api/friends', friendsRouter);
  app.use('/api/users', usersRouter);
  app.use('/api/game-nights', gameNightsRouter);
  app.use('/api/pods', podsRouter);
  app.use('/api/pods', podStatsRouter);
  app.use('/api/tonight-trades', tonightTradesRouter);
  app.use('/api/trades', tradesRouter);
  app.use('/api/publications', publicationsRouter);
  app.use('/api/public/brewers', brewersRouter);
  app.use('/api/public', publicRouter);
  app.use('/api/follows', followsRouter);
  app.use('/api/bracket-votes', bracketVotesRouter);
  app.use('/api/daily', dailyRouter);
  app.use('/api/reports', reportsRouter);
  app.use('/api/discover', discoverRouter);
  app.use('/api/activity', activityRouter);
  app.use('/api/ai', aiRouter);
  app.use('/api/events', eventsRouter);
  app.use('/api/cards', cardImagesRouter);
  app.use('/api/cards', cardLookupRouter);

  /**
   * Hand tests a **listening server**, never the bare Express app.
   *
   * supertest's `Test` constructor wraps any *function* it is given in a fresh
   * `http.createServer(app)` and then, in `serverAddress()`, calls
   * `app.listen(0)` when the server has no address yet. An Express app is a
   * function, so `request(app)` used to bind a brand-new ephemeral port on
   * **every single request** — ~1100 binds per suite run.
   *
   * `listen(0)` with no host binds the **wildcard** address. The kernel will
   * happily assign a port that some other process already holds on
   * `127.0.0.1` specifically, because `(*, port)` and `(127.0.0.1, port)` are
   * different tuples — no EADDRINUSE. supertest then connects to
   * `127.0.0.1:<port>`, and BSD routes that to the **more specific** binding:
   * the squatter, not us. The request never reaches Express, and whatever the
   * squatter answers becomes the test's result.
   *
   * That is issue #1494: a Brother printer driver (`HttpToUsbBridge`) listens
   * on `127.0.0.1:50000` — inside macOS's ephemeral range (49152–65535) — and
   * replies `400 BadRequest` with an empty body to anything it doesn't
   * understand. Roughly 3 runs in 8 drew port 50000 for some request, and that
   * one assertion failed with an unexplained 400, in a different file each
   * time, always green on re-run.
   *
   * Binding **127.0.0.1 explicitly** closes it: the kernel will not hand out a
   * port already bound on the same address, so a collision is impossible.
   * Passing the listening server (not the app) also means supertest reuses it
   * via `serverAddress()`'s `if (!addr)` guard, so the whole file shares one
   * port instead of burning one per request.
   */
  const server = createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  return {
    app: server,
    pool,
    cleanup: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await pool.query(`DROP SCHEMA ${schemaName} CASCADE`);
      await closeDb();
    },
  };
}

/** Pull the session cookie value out of a Set-Cookie header. */
export function extractSessionCookie(setCookie: string | string[] | undefined): string | null {
  if (!setCookie) return null;
  const headers = Array.isArray(setCookie) ? setCookie : [setCookie];
  for (const h of headers) {
    const match = /(?:^|; )(spellcontrol_session=[^;]+)/.exec(h);
    if (match) return match[1];
  }
  return null;
}

/**
 * Test helper that lets a suite express the user's full sync state in the
 * old "one big blob" shape and applies it to the new per-entity sync API.
 * Computes the diff against the current server state — rows in the body get
 * upserted, rows that exist on the server but are missing from the body get
 * tombstoned — so callers can keep writing `setSnapshot(cookie, { decks: [] })`
 * to mean "delete every deck" without thinking about deltas.
 *
 * Only used by share / OG / sync route integration tests. Returns the post-
 * apply cursor (handy when a test needs to assert progress).
 */
import type request from 'supertest';

/**
 * Use the same shape supertest's `request()` returns. `TestAgent` is exposed
 * as a named type on the default export; the SuperTest<Test> alias the
 * older docs reference no longer matches the agent type since v7.
 */
type SuperTestAgent = ReturnType<typeof request>;

export interface SnapshotShape {
  collection?: {
    cards?: Array<Record<string, unknown>>;
    importHistory?: Array<Record<string, unknown>>;
    lists?: Array<Record<string, unknown>>;
    [k: string]: unknown;
  } | null;
  binders?: Array<Record<string, unknown>>;
  decks?: Array<Record<string, unknown>>;
  games?: Array<Record<string, unknown>>;
  cubes?: Array<Record<string, unknown>>;
}

export async function setSnapshotViaSyncApi(
  http: SuperTestAgent,
  cookie: string,
  body: SnapshotShape
): Promise<number> {
  const pull = await http.get('/api/sync?since=0&limit=5000').set('Cookie', cookie);
  if (pull.status !== 200) {
    throw new Error(`setSnapshotViaSyncApi: pull failed with ${pull.status}`);
  }
  const liveByKind: Record<string, Set<string>> = {};
  for (const r of pull.body.rows as Array<{ kind: string; id: string; deletedAt: number | null }>) {
    if (r.deletedAt == null) {
      (liveByKind[r.kind] ??= new Set<string>()).add(r.id);
    }
  }

  const desired = {
    card: (body.collection?.cards ?? []) as Array<{ copyId: string; importId?: string }>,
    import: (body.collection?.importHistory ?? []) as Array<{ id: string }>,
    list: (body.collection?.lists ?? []) as Array<{ id: string }>,
    binder: (body.binders ?? []) as Array<{ id: string }>,
    deck: (body.decks ?? []) as Array<{ id: string }>,
    game: (body.games ?? []) as Array<{ id: string }>,
    cube: (body.cubes ?? []) as Array<{ id: string }>,
  };

  const upserts: Array<{ kind: string; id: string; data: unknown; importId?: string }> = [];
  const desiredIds: Record<string, Set<string>> = {};

  for (const c of desired.card) {
    upserts.push({ kind: 'card', id: c.copyId, data: c, importId: c.importId ?? '' });
    (desiredIds.card ??= new Set<string>()).add(c.copyId);
  }
  for (const e of desired.import) {
    upserts.push({ kind: 'import', id: e.id, data: e });
    (desiredIds.import ??= new Set<string>()).add(e.id);
  }
  for (const e of desired.list) {
    upserts.push({ kind: 'list', id: e.id, data: e });
    (desiredIds.list ??= new Set<string>()).add(e.id);
  }
  for (const e of desired.binder) {
    upserts.push({ kind: 'binder', id: e.id, data: e });
    (desiredIds.binder ??= new Set<string>()).add(e.id);
  }
  for (const e of desired.deck) {
    upserts.push({ kind: 'deck', id: e.id, data: e });
    (desiredIds.deck ??= new Set<string>()).add(e.id);
  }
  for (const e of desired.game) {
    upserts.push({ kind: 'game', id: e.id, data: e });
    (desiredIds.game ??= new Set<string>()).add(e.id);
  }
  for (const e of desired.cube) {
    upserts.push({ kind: 'cube', id: e.id, data: e });
    (desiredIds.cube ??= new Set<string>()).add(e.id);
  }

  const deletions: Array<{ kind: string; id: string }> = [];
  for (const [kind, ids] of Object.entries(liveByKind)) {
    const keep = desiredIds[kind] ?? new Set<string>();
    for (const id of ids) {
      if (!keep.has(id)) deletions.push({ kind, id });
    }
  }

  if (upserts.length === 0 && deletions.length === 0) return 0;
  const res = await http.post('/api/sync').set('Cookie', cookie).send({ upserts, deletions });
  if (res.status !== 200) {
    throw new Error(
      `setSnapshotViaSyncApi: POST failed with ${res.status} — ${JSON.stringify(res.body)}`
    );
  }
  return res.body.cursor as number;
}
