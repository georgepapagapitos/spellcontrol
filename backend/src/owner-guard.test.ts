/**
 * Structural guard for the owner check (E1126): a route that writes for the
 * signed-in account takes `requireOwner`, never bare `requireAuth`, so a stale
 * tab showing account A can't act on account B. A new write route that forgets
 * fails here, with the route named, instead of shipping the hole again.
 *
 * Routes that stay on bare `requireAuth` are listed below with the reason.
 * Routes with no `requireAuth` at all (sign-in, sign-up, sign-out, OAuth,
 * public share and invite links, anonymous beacons, `optionalAuth` routes that
 * serve guests too, admin routes behind `requireAdmin`) are not in scope.
 */
import { describe, it, expect } from 'vitest';
import type { Router } from 'express';
import { requireAuth } from './auth';
import { requireOwner } from './owner-guard';

const ROUTER_MODULES = [
  './routes/activity',
  './routes/admin',
  './routes/admin-bracket-votes',
  './routes/aggregates',
  './routes/ai',
  './routes/auth',
  './routes/bracket-votes',
  './routes/brewers',
  './routes/card-images',
  './routes/card-lookup',
  './routes/combos',
  './routes/daily',
  './routes/discover',
  './routes/edhrec',
  './routes/events',
  './routes/feedback',
  './routes/follows',
  './routes/friends',
  './routes/game-nights',
  './routes/game-results',
  './routes/games',
  './routes/mpc',
  './routes/offline',
  './routes/pod-stats',
  './routes/pods',
  './routes/public',
  './routes/publications',
  './routes/reports',
  './routes/scanner',
  './routes/shares',
  './routes/spellbook',
  './routes/sync',
  './routes/tonight-trades',
  './routes/trades',
  './routes/users',
  './games/table-routes',
  './games/stream-routes',
];

/** Write routes that keep bare `requireAuth`, each with why. */
const LEFT_ALONE: Record<string, string> = {
  // The guest's own results, kept on the device while signed out and merged at
  // the next sign-in by design (promotion), so they are no account's to mismatch.
  'POST /results': 'guest results promoted at sign-in',
};

/** Reads the client persists into its own stores, so a stale tab must not take them. */
const GUARDED_READS = ['GET /', 'GET /mine'];

interface RouteInfo {
  key: string;
  router: string;
  method: string;
  path: string;
  handles: unknown[];
}

async function allRoutes(): Promise<RouteInfo[]> {
  const out: RouteInfo[] = [];
  for (const mod of ROUTER_MODULES) {
    const exports = (await import(mod)) as Record<string, unknown>;
    for (const [name, value] of Object.entries(exports)) {
      const router = value as Router | undefined;
      if (!name.endsWith('Router') || !router?.stack) continue;
      for (const layer of router.stack) {
        const route = (
          layer as unknown as {
            route?: {
              path: string;
              methods: Record<string, boolean>;
              stack: Array<{ handle: unknown }>;
            };
          }
        ).route;
        if (!route) continue;
        for (const method of Object.keys(route.methods)) {
          out.push({
            key: `${method.toUpperCase()} ${route.path}`,
            router: name,
            method: method.toUpperCase(),
            path: String(route.path),
            handles: route.stack.map((l) => l.handle),
          });
        }
      }
    }
  }
  return out;
}

describe('owner check coverage', () => {
  it('every write route behind requireAuth takes requireOwner instead', async () => {
    const routes = await allRoutes();
    const WRITE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
    const bare = routes.filter(
      (r) =>
        WRITE.has(r.method) &&
        r.handles.includes(requireAuth) &&
        !r.handles.includes(requireOwner) &&
        !(r.key in LEFT_ALONE)
    );
    expect(bare.map((r) => `${r.router} ${r.key}`)).toEqual([]);
  });

  it('is not vacuous: the guarded set is large and names the routes that matter', async () => {
    const routes = await allRoutes();
    const guarded = routes.filter((r) => r.handles.includes(requireOwner));
    expect(guarded.length).toBeGreaterThan(60);
    const named = new Set(guarded.map((r) => `${r.router} ${r.key}`));
    for (const expected of [
      'syncRouter GET /',
      'syncRouter POST /',
      'syncRouter POST /clear-collection',
      'gameResultsRouter POST /',
      'gameResultsRouter GET /mine',
      'bracketVotesRouter PUT /',
      'tradesRouter POST /',
      'tradesRouter POST /:id/counter',
      'sharesRouter POST /',
      'authRouter DELETE /me',
      'authRouter PATCH /me/username',
      'authRouter PATCH /profile',
      'authRouter PATCH /me/notify-email',
      'authRouter PATCH /me/collection-visibility',
      'aiRouter POST /deck-review',
    ]) {
      expect(named, expected).toContain(expected);
    }
    for (const read of GUARDED_READS) {
      expect(routes.some((r) => r.key === read && r.handles.includes(requireOwner))).toBe(true);
    }
  });

  it('keeps no stale entry in the left-alone list', async () => {
    const routes = await allRoutes();
    for (const key of Object.keys(LEFT_ALONE)) {
      expect(
        routes.some((r) => r.key === key && r.handles.includes(requireAuth)),
        key
      ).toBe(true);
    }
  });

  it('leaves sign-in, sign-up, sign-out, OAuth and /me unguarded', async () => {
    const routes = await allRoutes();
    const auth = routes.filter((r) => r.router === 'authRouter');
    for (const key of ['POST /login', 'POST /register', 'POST /logout', 'GET /me']) {
      const route = auth.find((r) => r.key === key);
      expect(route, key).toBeDefined();
      expect(route!.handles.includes(requireOwner), key).toBe(false);
    }
  });
});
