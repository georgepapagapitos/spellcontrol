import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GAME_CHANGERS_AS_OF, HARDCODED_GAME_CHANGERS } from '@spellcontrol/deck-metrics';
import { BRACKET_PATH, bracketLandingMeta } from './bracket-landing';
import { createStaticLandingHandler } from './shares/og';
import { isSpaRoute } from './spa-routes';
import { STATIC_URLS } from './sitemap';

describe('public bracket checker landing (E1090)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bracket-shell-'));
  fs.writeFileSync(
    path.join(dir, 'index.html'),
    '<html><head><title>SpellControl</title><meta name="description" content="home" /></head><body><div id="root"></div></body></html>'
  );
  const server = createServer(
    express().get(BRACKET_PATH, createStaticLandingHandler(dir, bracketLandingMeta()))
  );
  beforeAll(() => new Promise<void>((r) => server.listen(0, '127.0.0.1', r)));
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it('serves an indexable page with its own title, description and canonical', async () => {
    const res = await request(server).get('/bracket');
    expect(res.status).toBe(200);
    expect(res.text).toContain('<title>Commander bracket checker');
    expect(res.text).toContain('rel="canonical" href="https://spellcontrol.com/bracket"');
    expect(res.text).not.toContain('noindex');
    expect(res.text).not.toContain('content="home"');
  });

  it('puts the Game Changers list and its as-of date in the HTML a crawler fetches', async () => {
    const res = await request(server).get('/bracket');
    expect(res.text).toContain('<h1>Commander bracket checker</h1>');
    for (const name of HARDCODED_GAME_CHANGERS) {
      if (name.includes(' // ')) continue; // a double-faced card is listed once, by front face
      expect(res.text, name).toContain(`<li>${name.replace(/'/g, '&#39;')}</li>`);
    }
    expect(res.text).toContain('<p>59 cards.');
    expect(res.text.match(/<li>Tergrid/g)).toHaveLength(1);
    expect(GAME_CHANGERS_AS_OF).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    // The Dec 14, 2026 update (E1153): one card it added, one it removed.
    expect(res.text).toContain('<li>Mana Drain</li>');
    expect(res.text).not.toContain('<li>Consecrated Sphinx</li>');
    expect(res.text).toContain('Last checked against the official list on December 14, 2026');
  });

  it('names the December 2026 brackets in the crawler body (E1153)', async () => {
    const res = await request(server).get('/bracket');
    expect(res.text).toContain(
      'Updated for the Commander Brackets update of December 14, 2026: Exhibition, Battlecruiser, Clash, High-Power and Unlimited.'
    );
  });

  it('is a SPA route and in the sitemap', () => {
    expect(isSpaRoute(BRACKET_PATH)).toBe(true);
    expect(STATIC_URLS.map((u) => u.path)).toContain(BRACKET_PATH);
  });

  it('is registered in server.ts with the static landing handler', () => {
    const src = fs.readFileSync(path.join(__dirname, 'server.ts'), 'utf8');
    expect(src).toContain(
      'app.get(BRACKET_PATH, createStaticLandingHandler(SPA_DIR, bracketLandingMeta()))'
    );
  });
});
