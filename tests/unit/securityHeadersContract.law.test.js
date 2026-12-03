/**
 * Security Headers, Browser Capability & Service Worker / WebPush Contract Law (2026-12-03)
 *
 * Prevents regressions discovered during Forensic Pass 2:
 *   1. `Permissions-Policy` in `next.config.js` MUST allow `geolocation=(self)`
 *      whenever any Commander page invokes `navigator.geolocation` (Wave T GPS
 *      waitlist check-in in `pages/commander/waitlist/status/[id].js` was
 *      blocked in production by `geolocation=()`).
 *   2. `Content-Security-Policy` in `next.config.js` MUST permit Commander's
 *      actual browser capabilities:
 *        - `'wasm-unsafe-eval'` in `script-src` and `blob:` in `worker-src` +
 *          `connect-src` for ZXing PDF417 WASM & Tesseract.js worn-ID OCR workers
 *        - `frame-src` allowing `https://js.stripe.com` and `https://hooks.stripe.com`
 *        - `media-src` allowing `'self'`, `blob:`, and `data:` for blind clock audio
 *   3. `pages/_app.js` MUST NOT register `/sw.js` on the World Hub proxy host
 *      (`smarter.poker` / `www.smarter.poker`), where `/sw.js` is World Hub's
 *      Workbox worker instead of Commander's `public/sw.js`.
 *   4. `subscribeToCommanderPush()` MUST bound `navigator.serviceWorker.ready`
 *      with a timeout so it NEVER hangs indefinitely when no SW controls the page.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import nextConfig from '../../next.config.js';
import {
  isCommanderServiceWorkerHost,
  subscribeToCommanderPush,
} from '../../src/lib/commander/webPushClient.js';

const ROOT = join(__dirname, '..', '..');

function parseCspDirectives(csp) {
  const map = new Map();
  for (const part of String(csp || '').split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const [name, ...values] = trimmed.split(/\s+/);
    map.set(name.toLowerCase(), values);
  }
  return map;
}

describe('Commander security headers, SW origin guard, and WebPush non-hang contract', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  });

  it('Permissions-Policy grants geolocation=(self) for Commander GPS waitlist check-in', async () => {
    const waitlistStatusSrc = readFileSync(
      join(ROOT, 'pages', 'commander', 'waitlist', 'status', '[id].js'),
      'utf8',
    );
    expect(waitlistStatusSrc).toContain('navigator.geolocation');

    const headerRules = await nextConfig.headers();
    const commanderRules = headerRules.filter((r) => r.source.startsWith('/commander'));
    expect(commanderRules.length, 'Commander page header rules must exist').toBeGreaterThan(0);

    for (const commanderRule of commanderRules) {
      const permHeader = commanderRule.headers.find((h) => h.key === 'Permissions-Policy');
      expect(permHeader, `Permissions-Policy header must exist on ${commanderRule.source}`).toBeTruthy();
      expect(permHeader.value).toContain('geolocation=(self)');
      expect(permHeader.value).not.toMatch(/geolocation=\(\)/);
      expect(permHeader.value).toContain('camera=(self)');
    }
  });

  it('Content-Security-Policy permits Tesseract/ZXing WASM & blob workers, Stripe iframes, and clock audio', async () => {
    const headerRules = await nextConfig.headers();
    const commanderRules = headerRules.filter((r) => r.source.startsWith('/commander'));
    expect(commanderRules.length, 'Commander page header rules must exist').toBeGreaterThan(0);

    for (const commanderRule of commanderRules) {
      const cspHeader = commanderRule.headers.find((h) => h.key === 'Content-Security-Policy');
      expect(cspHeader, `Content-Security-Policy header must exist on ${commanderRule.source}`).toBeTruthy();

      const directives = parseCspDirectives(cspHeader.value);
      expect(directives.get('script-src')).toContain("'wasm-unsafe-eval'");
      expect(directives.get('worker-src')).toEqual(expect.arrayContaining(["'self'", 'blob:']));
      expect(directives.get('connect-src')).toEqual(expect.arrayContaining(["'self'", 'blob:', 'data:']));
      expect(directives.get('frame-src')).toEqual(
        expect.arrayContaining(['https://js.stripe.com', 'https://hooks.stripe.com']),
      );
      expect(directives.get('media-src')).toEqual(expect.arrayContaining(["'self'", 'blob:', 'data:']));
    }
  });

  it('pages/_app.js guards /sw.js registration against World Hub proxy hostnames', () => {
    const appSrc = readFileSync(join(ROOT, 'pages', '_app.js'), 'utf8');
    expect(appSrc).toContain("host === 'smarter.poker'");
    expect(appSrc).toContain("host === 'www.smarter.poker'");
    expect(isCommanderServiceWorkerHost('commander.smarter.poker')).toBe(true);
    expect(isCommanderServiceWorkerHost('localhost')).toBe(true);
    expect(isCommanderServiceWorkerHost('smarter.poker')).toBe(false);
    expect(isCommanderServiceWorkerHost('www.smarter.poker')).toBe(false);
  });

  it('subscribeToCommanderPush falls back cleanly instead of hanging when navigator.serviceWorker.ready never resolves', async () => {
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U';
    vi.stubGlobal('window', {
      location: { hostname: 'commander.smarter.poker' },
      Notification: { permission: 'granted', requestPermission: async () => 'granted' },
      PushManager: function PushManager() {},
    });
    vi.stubGlobal('Notification', window.Notification);
    vi.stubGlobal('navigator', {
      serviceWorker: {
        getRegistration: async () => undefined,
        ready: new Promise(() => {}), // W3C spec: never settles if no SW controls the page
      },
    });

    const start = Date.now();
    const result = await subscribeToCommanderPush({
      venueId: 1996,
      scope: 'waitlist',
      waitlistEntryId: '00000000-0000-0000-0000-000000000001',
      fetchImpl: vi.fn(),
      swReadyTimeoutMs: 40,
    });
    const elapsed = Date.now() - start;

    expect(result.ok).toBe(true);
    expect(result.mode).toBe('browser_notification_only');
    expect(result.warning).toMatch(/Service Worker/i);
    expect(elapsed).toBeLessThan(1500);
  });
});
