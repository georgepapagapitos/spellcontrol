import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { STATIC_URLS, buildSitemapXml } from './sitemap';
import { BRACKET_PATH } from './bracket-landing';
import { DISCOVER_PATH } from './discover-landing';

describe('buildSitemapXml', () => {
  it('emits every static page and escapes dynamic paths', () => {
    const xml = buildSitemapXml([
      ...STATIC_URLS,
      { path: '/d/a&b', lastmod: Date.UTC(2026, 8, 7, 12), priority: 0.7 },
    ]);
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain('<loc>https://spellcontrol.com/</loc>');
    expect(xml).toContain('<loc>https://spellcontrol.com/guides/import-moxfield.html</loc>');
    expect(xml).toContain('<loc>https://spellcontrol.com/d/a&amp;b</loc>');
    expect(xml).toContain('<lastmod>2026-09-07</lastmod>');
    expect(xml).toContain('<priority>0.7</priority>');
    expect((xml.match(/<url>/g) ?? []).length).toBe(STATIC_URLS.length + 1);
  });
});

describe('static landings', () => {
  // Every fixed public page server.ts gives its own head tags is a page meant
  // for search, so it belongs in the sitemap. A new landing fails here until
  // its path constant is added below and its path is in STATIC_URLS (E265).
  const LANDING_PATHS: Record<string, string> = { BRACKET_PATH, DISCOVER_PATH };

  it('lists every static landing registered in server.ts', () => {
    const src = readFileSync(join(__dirname, 'server.ts'), 'utf8');
    const names = [...src.matchAll(/app\.get\((\w+), createStaticLandingHandler\(/g)].map(
      (m) => m[1]
    );
    expect(names.length).toBeGreaterThan(0);
    const listed = new Set(STATIC_URLS.map((u) => u.path));
    for (const name of names) {
      expect(LANDING_PATHS, name).toHaveProperty(name);
      expect(listed, name).toContain(LANDING_PATHS[name]);
    }
  });
});

describe('static guides', () => {
  const dir = join(__dirname, '../../frontend/public/guides');
  const pages = readdirSync(dir).filter((f) => f.endsWith('.html') && f !== 'index.html');

  it('lists every guide page in the sitemap', () => {
    const listed = new Set(STATIC_URLS.map((u) => u.path));
    for (const page of pages) expect(listed, page).toContain(`/guides/${page}`);
  });

  it('links every guide page from the guides index', () => {
    const index = readFileSync(join(dir, 'index.html'), 'utf8');
    for (const page of pages) {
      expect(index, page).toContain(`href="/guides/${page}"`);
    }
  });
});
