/**
 * Structural guard for the owner check (E1126): a route that writes for the
 * signed-in account takes `requireOwner`, never bare `requireAuth`, and a write
 * that serves guests too but records `req.user` takes `optionalOwner`, never
 * bare `optionalAuth`. A new write route that forgets fails here, with the route
 * named, instead of shipping the hole again.
 *
 * The routers walked are found, not listed: every `.ts` file under `routes/`
 * and `games/*-routes.ts` is imported, and every export that is an Express
 * router is walked. A router that `server.ts` or `test-helpers.ts` mounts and
 * that this walk did not reach fails the test, so a new route file is covered
 * the day it is mounted.
 *
 * Exemptions are keyed `<router export> <METHOD> <path>` and carry the reason.
 * Routes with no auth middleware at all (sign-in, sign-up, sign-out, OAuth,
 * public share and invite links, anonymous beacons) are not writes for an
 * account, and admin routes behind `requireAdmin` are addressed by id from the
 * admin screens; neither is in scope here.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { optionalAuth, requireAuth } from './auth';
import { optionalOwner, requireOwner } from './owner-guard';
import { isRateLimiter } from './route-utils';

/** Write routes that keep a bare auth middleware, each with why. */
const LEFT_ALONE: Record<string, string> = {
  // A view beacon: `optionalAuth` only so the owner's own view is not counted.
  // It records no account data, and a reload on a public page would be noise.
  'publicRouter POST /decks/:slug/view': 'view beacon, records no account data',
};

const SRC = __dirname;
const WRITE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function routerFiles(): string[] {
  const files: string[] = [];
  for (const f of readdirSync(join(SRC, 'routes'))) {
    if (f.endsWith('.ts') && !f.includes('.test.')) files.push(`./routes/${f.slice(0, -3)}`);
  }
  for (const f of readdirSync(join(SRC, 'games'))) {
    if (f.endsWith('-routes.ts') && !f.includes('.test.')) files.push(`./games/${f.slice(0, -3)}`);
  }
  return files.sort();
}

interface RouteInfo {
  key: string;
  router: string;
  method: string;
  handles: unknown[];
}

interface Layer {
  route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: unknown }> };
  handle?: { stack?: Layer[] };
}

function walk(name: string, stack: Layer[], out: RouteInfo[]): void {
  for (const layer of stack) {
    if (layer.route) {
      for (const method of Object.keys(layer.route.methods)) {
        out.push({
          key: `${name} ${method.toUpperCase()} ${String(layer.route.path)}`,
          router: name,
          method: method.toUpperCase(),
          handles: layer.route.stack.map((l) => l.handle),
        });
      }
    } else if (Array.isArray(layer.handle?.stack)) {
      walk(name, layer.handle!.stack!, out); // a router mounted inside a router
    }
  }
}

async function allRoutes(): Promise<{ routes: RouteInfo[]; walked: Set<string> }> {
  const routes: RouteInfo[] = [];
  const walked = new Set<string>();
  for (const file of routerFiles()) {
    const exports = (await import(file)) as Record<string, unknown>;
    for (const [name, value] of Object.entries(exports)) {
      const stack = (value as { stack?: Layer[] } | undefined)?.stack;
      if (typeof value !== 'function' || !Array.isArray(stack)) continue;
      walked.add(name);
      walk(name, stack, routes);
    }
  }
  return { routes, walked };
}

/** Routers the app mounts: every `fooRouter` named on an `app.use(` line. */
function mountedRouters(file: string): string[] {
  const names = new Set<string>();
  for (const line of readFileSync(join(SRC, file), 'utf8').split('\n')) {
    if (!/\bapp\.use\(/.test(line)) continue;
    for (const m of line.matchAll(/\b(\w+Router)\b/g)) names.add(m[1]);
  }
  return [...names];
}

describe('owner check coverage', () => {
  it('walks every router the app mounts', async () => {
    const { walked } = await allRoutes();
    for (const file of ['server.ts', 'test-helpers.ts']) {
      const mounted = mountedRouters(file);
      expect(mounted.length, `${file} mounts routers`).toBeGreaterThan(20);
      expect(
        mounted.filter((name) => !walked.has(name)),
        `${file}: routers mounted but not walked`
      ).toEqual([]);
    }
  });

  it('every write behind requireAuth takes requireOwner instead', async () => {
    const { routes } = await allRoutes();
    const bare = routes.filter(
      (r) =>
        WRITE.has(r.method) &&
        r.handles.includes(requireAuth) &&
        !r.handles.includes(requireOwner) &&
        !(r.key in LEFT_ALONE)
    );
    expect(bare.map((r) => r.key)).toEqual([]);
  });

  it('every write behind optionalAuth takes optionalOwner instead', async () => {
    const { routes } = await allRoutes();
    const bare = routes.filter(
      (r) =>
        WRITE.has(r.method) &&
        r.handles.includes(optionalAuth) &&
        !r.handles.includes(optionalOwner) &&
        !(r.key in LEFT_ALONE)
    );
    expect(bare.map((r) => r.key)).toEqual([]);
  });

  it('keeps no stale entry in the left-alone list', async () => {
    const { routes } = await allRoutes();
    for (const key of Object.keys(LEFT_ALONE)) {
      const route = routes.find((r) => r.key === key);
      expect(route, key).toBeDefined();
      expect(
        route!.handles.includes(requireAuth) || route!.handles.includes(optionalAuth),
        key
      ).toBe(true);
    }
  });

  it('puts a rate limiter ahead of the owner check on every guarded route', async () => {
    const { routes } = await allRoutes();
    const late = routes.filter((r) => {
      const guard = r.handles.findIndex((h) => h === requireOwner || h === optionalOwner);
      if (guard < 0) return false;
      const limiter = r.handles.findIndex((h) => isRateLimiter(h));
      return limiter < 0 || limiter > guard;
    });
    expect(late.map((r) => r.key)).toEqual([]);
  });

  it('is not vacuous: the guarded set is large and names the routes that matter', async () => {
    const { routes } = await allRoutes();
    const guarded = new Set(
      routes
        .filter((r) => r.handles.includes(requireOwner) || r.handles.includes(optionalOwner))
        .map((r) => r.key)
    );
    expect(guarded.size).toBeGreaterThan(60);
    for (const expected of [
      'syncRouter GET /',
      'syncRouter POST /',
      'syncRouter POST /clear-collection',
      'gameResultsRouter POST /',
      'gameResultsRouter GET /mine',
      'dailyRouter POST /results',
      'dailyRouter POST /play',
      'reportsRouter POST /',
      'gameNightsRouter POST /public/:token/rsvp',
      'gameNightsRouter POST /public/:token/votes',
      'gameNightsRouter POST /public/:token/options',
      'feedbackRouter POST /public/:token',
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
      expect(guarded, expected).toContain(expected);
    }
  });

  it('leaves sign-in, sign-up, sign-out, OAuth and /me unguarded', async () => {
    const { routes } = await allRoutes();
    const auth = routes.filter((r) => r.router === 'authRouter');
    for (const key of ['POST /login', 'POST /register', 'POST /logout', 'GET /me']) {
      const route = auth.find((r) => r.key === `authRouter ${key}`);
      expect(route, key).toBeDefined();
      expect(route!.handles.includes(requireOwner), key).toBe(false);
    }
  });
});
