// E1168: the daily step in `prebuild` must never depend on Scryfall being up.
//
// On 2026-12-17 a bulk-data 503 failed the Fly deploy: the Docker build stage copies
// frontend/ but not backend/data/daily, so `--no-fetch` saw "nothing committed" and went
// to the network. These tests run the real script, as the build runs it, in a temp tree
// shaped like that build stage, with fetch stubbed to a 503 and to a network error.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const frontendDir = resolve(here, '..');
const repoRoot = resolve(frontendDir, '..');

const STUBS = {
  503: `globalThis.fetch = async (u) => { console.error('[stub] fetch ' + u); return new Response('down', { status: 503 }); };`,
  network: `globalThis.fetch = async (u) => { console.error('[stub] fetch ' + u); throw new TypeError('fetch failed'); };`,
};

let root;

/** frontend/{scripts,public,node_modules} and, unless `backend` is false, backend/data/daily. */
function makeTree({ backend }) {
  root = mkdtempSync(join(tmpdir(), 'daily-build-'));
  const fe = join(root, 'frontend');
  mkdirSync(join(fe, 'scripts'), { recursive: true });
  mkdirSync(join(fe, 'public'), { recursive: true });
  copyFileSync(
    join(here, 'refresh-daily-cards.mjs'),
    join(fe, 'scripts', 'refresh-daily-cards.mjs')
  );
  copyFileSync(
    join(frontendDir, 'public', 'daily-names.json'),
    join(fe, 'public', 'daily-names.json')
  );
  // 'junction' so the link needs no privilege on Windows; ignored elsewhere.
  symlinkSync(join(frontendDir, 'node_modules'), join(fe, 'node_modules'), 'junction');
  if (backend) {
    const old = '2000-01-01T00:00:00.000Z'; // stale, so a plain run tries to refresh
    const dir = join(root, 'backend', 'data', 'daily');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'cards.json'), JSON.stringify({ generatedAt: old, cards: [] }));
    writeFileSync(join(dir, 'pool.json'), JSON.stringify({ generatedAt: old, cards: [] }));
  }
  return fe;
}

function run(fe, stub, args) {
  const stubFile = join(root, `stub-${stub}.mjs`);
  writeFileSync(stubFile, STUBS[stub]);
  return spawnSync(
    process.execPath,
    ['--import', pathToFileURL(stubFile).href, 'scripts/refresh-daily-cards.mjs', ...args],
    { cwd: fe, encoding: 'utf8', timeout: 30_000 }
  );
}

beforeEach(() => {
  root = undefined;
});
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe('prebuild daily step with Scryfall down (E1168)', () => {
  for (const stub of ['503', 'network']) {
    it(`--no-fetch passes and never fetches in the Docker build stage (${stub})`, () => {
      const fe = makeTree({ backend: false });
      const before = readFileSync(join(fe, 'public', 'daily-names.json'), 'utf8');
      const r = run(fe, stub, ['--no-fetch']);
      expect(r.stderr).not.toContain('[stub] fetch');
      expect(r.status).toBe(0);
      expect(readFileSync(join(fe, 'public', 'daily-names.json'), 'utf8')).toBe(before);
    });

    it(`--no-fetch passes with no names file at all (${stub})`, () => {
      const fe = makeTree({ backend: false });
      rmSync(join(fe, 'public', 'daily-names.json'));
      const r = run(fe, stub, ['--no-fetch']);
      expect(r.stderr).not.toContain('[stub] fetch');
      expect(r.status).toBe(0);
    });

    it(`a plain refresh keeps the existing snapshots when the fetch fails (${stub})`, () => {
      const fe = makeTree({ backend: true });
      const r = run(fe, stub, []);
      expect(r.stderr).toContain('[stub] fetch');
      expect(r.status).toBe(0);
      expect(r.stderr).toContain('keeping the existing snapshots');
    });
  }
});

// The runtime half: the server never fetches the pool. It reads the committed last-good
// copy that the runtime image carries, so a Scryfall outage can't take the puzzle down.
describe('daily data at runtime', () => {
  it('the runtime image ships the committed backend/data/daily', () => {
    const dockerfile = readFileSync(join(repoRoot, 'backend', 'Dockerfile'), 'utf8');
    const runtime = dockerfile.slice(dockerfile.lastIndexOf('\nFROM '));
    expect(runtime).toContain('COPY backend/data/daily ./backend/data/daily');
  });

  it('the committed snapshots are usable', () => {
    const dir = join(repoRoot, 'backend', 'data', 'daily');
    const pool = JSON.parse(readFileSync(join(dir, 'pool.json'), 'utf8'));
    const cards = JSON.parse(readFileSync(join(dir, 'cards.json'), 'utf8'));
    expect(pool.cards.length).toBeGreaterThanOrEqual(500);
    expect(cards.cards.length).toBeGreaterThan(25_000);
  });
});
