import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DISCOVER_PATH, discoverLandingMeta } from './discover-landing';
import { createStaticLandingHandler } from './shares/og';
import { isSpaRoute } from './spa-routes';
import { STATIC_URLS } from './sitemap';

describe('public deck browser landing (E265)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'discover-shell-'));
  fs.writeFileSync(
    path.join(dir, 'index.html'),
    '<html><head><title>SpellControl</title><meta name="description" content="home" /></head><body><div id="root"></div></body></html>'
  );
  const server = createServer(
    express().get(DISCOVER_PATH, createStaticLandingHandler(dir, discoverLandingMeta()))
  );
  beforeAll(() => new Promise<void>((r) => server.listen(0, '127.0.0.1', r)));
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it('serves an indexable page with its own title, description, canonical and og tags', async () => {
    const res = await request(server).get('/decks/discover');
    expect(res.status).toBe(200);
    expect(res.text).toContain('<title>Discover public Magic: The Gathering decks');
    expect(res.text).toContain('rel="canonical" href="https://spellcontrol.com/decks/discover"');
    expect(res.text).toContain(
      'property="og:title" content="Discover public Magic: The Gathering decks"'
    );
    expect(res.text).toContain(
      'property="og:url" content="https://spellcontrol.com/decks/discover"'
    );
    expect(res.text).not.toContain('noindex');
    expect(res.text).not.toContain('content="home"');
  });

  it('keeps the same tags and canonical for the precons view', async () => {
    const res = await request(server).get('/decks/discover?source=precons');
    expect(res.status).toBe(200);
    expect(res.text).toContain('rel="canonical" href="https://spellcontrol.com/decks/discover"');
  });

  it('puts a heading and links in the HTML a crawler fetches', async () => {
    const res = await request(server).get('/decks/discover');
    expect(res.text).toContain('<h1>Discover public decks</h1>');
    expect(res.text).toContain('href="/decks/discover?source=precons"');
    expect(res.text).toContain('href="/decks/discover/brewers"');
  });

  it('copy follows the voice rules', () => {
    const meta = discoverLandingMeta();
    for (const s of [meta.title, meta.description, meta.body ?? '']) {
      expect(s).not.toMatch(/[—!]|\.\.\.|\bplease\b|\bsimply\b/i);
    }
  });

  it('is a SPA route and in the sitemap', () => {
    expect(isSpaRoute(DISCOVER_PATH)).toBe(true);
    expect(STATIC_URLS.map((u) => u.path)).toContain(DISCOVER_PATH);
  });

  it('is registered in server.ts with the static landing handler', () => {
    const src = fs.readFileSync(path.join(__dirname, 'server.ts'), 'utf8');
    expect(src).toContain(
      'app.get(DISCOVER_PATH, createStaticLandingHandler(SPA_DIR, discoverLandingMeta()))'
    );
  });
});
