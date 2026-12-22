/**
 * GET /api/sync compresses its own page (E1171): a first pull is tens of MB of
 * deck rows, and the edge's compression left it several times larger than
 * brotli with a wide window does.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { get } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { createTestEnv, extractSessionCookie } from '../test-helpers';

let app: Server;
let cleanup: () => Promise<void>;
let cookie: string;

beforeAll(async () => {
  const env = await createTestEnv();
  app = env.app;
  cleanup = env.cleanup;
  const res = await request(app)
    .post('/api/auth/register')
    .send({ username: 'squeeze', password: 'correct horse battery', email: 's@example.test' });
  cookie = extractSessionCookie(res.headers['set-cookie'])!;
  const data = { name: 'Big deck', text: 'Draw a card. Untap target permanent. '.repeat(200) };
  await request(app)
    .post('/api/sync')
    .set('Cookie', cookie)
    .send({ upserts: [{ kind: 'deck', id: 'd1', data }] })
    .expect(200);
});

afterAll(async () => {
  if (cleanup) await cleanup();
});

/** The bytes as sent: supertest would decode them, and can't decode br on every Node. */
function raw(
  path: string,
  headers: Record<string, string> = {}
): Promise<{ status: number; headers: Record<string, unknown>; body: Buffer }> {
  const { port } = app.address() as AddressInfo;
  return new Promise((resolve, reject) => {
    get({ port, host: '127.0.0.1', path, headers: { cookie, ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () =>
        resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks) })
      );
    }).on('error', reject);
  });
}

const decode = { br: brotliDecompressSync, gzip: gunzipSync, identity: (b: Buffer) => b };

describe('GET /api/sync compression', () => {
  it.each([
    ['gzip, deflate, br, zstd', 'br'],
    ['br', 'br'],
    ['*', 'br'],
    ['gzip, deflate', 'gzip'],
    ['br;q=0, gzip', 'gzip'],
    ['br;q=0, gzip;q=0', 'identity'],
    ['identity', 'identity'],
    ['deflate', 'identity'],
    [undefined, 'identity'],
  ] as const)('Accept-Encoding %s gets %s', async (accept, expected) => {
    const plain = await raw('/api/sync?since=0');
    const res = await raw('/api/sync?since=0', accept ? { 'accept-encoding': accept } : {});

    expect(res.status).toBe(200);
    expect(res.headers['content-encoding']).toBe(expected === 'identity' ? undefined : expected);
    expect(res.headers.vary).toMatch(/Accept-Encoding/);
    expect(res.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(Number(res.headers['content-length'])).toBe(res.body.length);
    expect(decode[expected](res.body).toString()).toBe(plain.body.toString());
    if (expected !== 'identity') expect(res.body.length).toBeLessThan(plain.body.length / 4);
  });

  it('leaves a small pull uncompressed', async () => {
    const res = await raw('/api/sync?since=999999999', { 'accept-encoding': 'br, gzip' });
    expect(res.status).toBe(200);
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.headers.vary).toMatch(/Accept-Encoding/);
    expect(JSON.parse(res.body.toString())).toMatchObject({ rows: [], hasMore: false });
  });

  it('still answers a matching If-None-Match with 304', async () => {
    const headers = { 'accept-encoding': 'br' };
    const first = await raw('/api/sync?since=0', headers);
    const again = await raw('/api/sync?since=0', {
      ...headers,
      'if-none-match': String(first.headers.etag),
    });
    expect(again.status).toBe(304);
    expect(again.body.length).toBe(0);
  });
});
