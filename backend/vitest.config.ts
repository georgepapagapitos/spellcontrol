import { defineConfig } from 'vitest/config';

// Postgres-backed tests are always available — globalSetup resolves a URL via
// (explicit env → throwaway testcontainer), so coverage thresholds are
// unconditional. See vitest.global-setup.ts.
export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: ['src/**/*.test.ts'],
    globalSetup: ['./vitest.global-setup.ts'],
    setupFiles: ['./src/test-fetch-guard.ts'],
    // Every test here talks to a real Postgres and many register users through
    // bcrypt. Vitest's 5s default is comfortable for a single file and too
    // tight for the full suite across parallel workers on a loaded machine —
    // that combination is the other half of E239, where a few `Test timed out
    // in 5000ms` errors landed in different files each run and read as a
    // regression in whatever diff was in flight. These are not latency
    // assertions; a slow test should still pass.
    testTimeout: 20_000,
    coverage: {
      provider: 'v8',
      include: ['src/**'],
      exclude: [
        'src/server.ts',
        // Test infrastructure — only loaded by other tests, never shipped.
        'src/test-helpers.ts',
        'src/test-fetch-guard.ts',
        // Pure type / table declarations; v8 reports them as 0% even though
        // they have no executable code in the build output.
        'src/db/schema.ts',
        // Network + disk IO (Scryfall bulk fetch, gzip-and-write). Verified
        // via integration: the offline route tests stub fetch and walk the
        // build path; the schedule-refresh timer can't be unit-tested without
        // a fake clock that fights the real-DB suite.
        'src/offline/bulk-cache.ts',
        // Scanner ingest scripts: one-shot CLIs that stream Scryfall bulk JSON
        // and either pHash or CLIP-embed every art_crop. The bulk of each is
        // network + sharp + ONNX glue; the pure helpers (binary packing,
        // L2 normalize, int8 quantize) are tested directly. Including the
        // glue in coverage drags the global floor under 80% without
        // measuring anything we can act on.
        'src/scanner/hash-ingest.ts',
        'src/scanner/embedding-ingest.ts',
        // Benchmark stages that need the Git LFS embedding index and the ONNX
        // model; run by the manual benchmark workflow, not the default suite.
        'src/scanner/benchmark/heavy.ts',
        // Thin CLI wrappers around the ingests above + the combos ingest.
        'src/scripts/**',
        // Thin Anthropic API client — the single messages.create call site.
        // Everything testable (prompt assembly, hashing, route guards, cache,
        // quota) lives in ai/deck-review.ts and routes/ai.ts, which are
        // covered; the route tests mock this module.
        'src/ai/client.ts',
        // Non-JS fixture data (a checked-in CSV, not source) — `include:
        // ['src/**']` above sweeps it in, and v8/rolldown then tries to
        // parse it as a module and logs a harmless "Excluding it from
        // coverage" warning. Exclude it explicitly so CI output stays quiet.
        'src/parsers/fixtures/**',
        // Same for the EDHREC response fixtures (cut from real pages).
        'src/edhrec/__fixtures__/**',
      ],
      thresholds: { statements: 80, branches: 80, functions: 80, lines: 80 },
    },
  },
});
