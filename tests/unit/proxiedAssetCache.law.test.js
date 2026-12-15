/**
 * PROXIED-ORIGIN ASSET & CACHE-CONTROL LAW (2026-12-12)
 *
 * Ensures static global-header atlases, header scene banners, and WASM/OCR
 * assets carry explicit Cache-Control headers and explicit Smarter.Poker
 * CORS origin rules so both commander.smarter.poker and proxied
 * smarter.poker/commander/* routes load cleanly without 404s or wildcard CORS.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import nextConfig from '../../next.config.js';

const ROOT = join(__dirname, '..', '..');

describe('proxied-origin asset caching and CORS contract', () => {
  it('sets immutable cache headers on content-hashed global header and WASM/OCR assets', async () => {
    const rules = await nextConfig.headers();
    const headerVal = (source, key) => {
      const rule = rules.find((r) => r.source === source);
      return rule?.headers?.find((h) => h.key.toLowerCase() === key.toLowerCase())?.value;
    };

    expect(headerVal('/images/global-header/:path*', 'cache-control')).toContain('immutable');
    expect(headerVal('/zxing/:path*', 'cache-control')).toContain('immutable');
    expect(headerVal('/tesseract/:path*', 'cache-control')).toContain('immutable');
    expect(headerVal('/audio/announcements/:path*', 'cache-control')).toBe('public, max-age=31536000, immutable');
    expect(headerVal('/audio/announcements/:path*', 'access-control-allow-origin')).toBe('https://smarter.poker');
    expect(headerVal('/images/smarterdesign/headers/:path*', 'cache-control')).toContain('stale-while-revalidate');
    expect(headerVal('/images/commander/:path*', 'cache-control')).toContain('stale-while-revalidate');
  });

  it('never emits wildcard Access-Control-Allow-Origin and prefixes cross-origin header assets', async () => {
    const rules = await nextConfig.headers();
    for (const rule of rules) {
      for (const h of rule.headers || []) {
        if (h.key.toLowerCase() === 'access-control-allow-origin') {
          expect(h.value).not.toBe('*');
        }
      }
    }

    const skin = readFileSync(join(ROOT, 'src/components/commander/shared/approvedHeaderSkin.js'), 'utf8');
    const imgHeader = readFileSync(join(ROOT, 'src/components/commander/shared/CommanderImageHeader.jsx'), 'utf8');
    expect(skin).toContain('NEXT_PUBLIC_COMMANDER_ASSET_PREFIX');
    expect(imgHeader).toContain('NEXT_PUBLIC_COMMANDER_ASSET_PREFIX');
  });
});
