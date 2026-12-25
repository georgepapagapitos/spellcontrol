/**
 * Vitest setup file: a test may not reach the network. A `fetch` to anything
 * but this machine that no test stubbed is rejected, and the test that made it
 * fails, even when the code under test swallows the error (as the set list's
 * readers did, so shared binder tests waited on Scryfall unnoticed: E1258).
 * Stub it with `vi.spyOn(globalThis, 'fetch')` or `vi.stubGlobal`.
 */
import { afterAll, afterEach } from 'vitest';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '0.0.0.0', '[::1]']);
const realFetch = globalThis.fetch;
const blocked: string[] = [];

/** The blocked URLs so far, cleared. For a test that means to hit the guard. */
export function takeBlockedFetches(): string[] {
  return blocked.splice(0);
}

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.protocol === 'data:' || LOCAL_HOSTS.has(url.hostname)) return realFetch(input, init);
  blocked.push(url.href);
  throw new TypeError(`Unstubbed outside fetch in a test: ${url.href}`);
};

function failOnBlocked(): void {
  const urls = takeBlockedFetches();
  if (urls.length) throw new Error(`Unstubbed outside fetch in a test: ${urls.join(', ')}`);
}

afterEach(failOnBlocked);
// Calls made from a beforeAll, or after the last test ended.
afterAll(failOnBlocked);
