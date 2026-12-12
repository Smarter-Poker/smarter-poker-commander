/**
 * The preview release smoke (scripts/smoke-preview.mjs, 2026-12-11): which
 * pages it opens, the hosts it refuses, and the fixture session it signs.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { SMOKE_ROUTES, previewOrigin, signFixtureSession, fixtureAnswer, isOwnNoise } from '../../scripts/smoke-preview.mjs';

const root = path.resolve(__dirname, '../..');
const pageFile = (route) => ['.js', '/index.js'].map((ext) => path.join(root, 'pages', route + ext)).find((f) => fs.existsSync(f));

describe('preview smoke', () => {
  it('opens the 20 Reports & Systems pages, each a real page', () => {
    expect(SMOKE_ROUTES).toHaveLength(20);
    expect(new Set(SMOKE_ROUTES).size).toBe(20);
    for (const r of SMOKE_ROUTES) expect(pageFile(r), r).toBeTruthy();
    for (const r of ['/commander/settings', '/commander/exports', '/commander/downloads', '/commander/reputation', '/commander/marketplace', '/commander/close-day']) {
      expect(SMOKE_ROUTES).toContain(r);
    }
  });

  it('runs against a preview or a local build, never production', () => {
    expect(previewOrigin('https://smarter-poker-commander-abc.vercel.app/commander').origin).toBe('https://smarter-poker-commander-abc.vercel.app');
    expect(previewOrigin('http://127.0.0.1:3204').origin).toBe('http://127.0.0.1:3204');
    expect(previewOrigin('https://commander.smarter.poker').error).toMatch(/Production/);
    expect(previewOrigin('https://smarter.poker/commander/reports').error).toMatch(/Production/);
    expect(previewOrigin('http://example.vercel.app').error).toMatch(/https/);
    expect(previewOrigin('').error).toBeTruthy();
  });

  it('signs only the fixture session, with the secret it is given, the way the PIN session is checked', async () => {
    expect(() => signFixtureSession('')).toThrow(/SMOKE_SESSION_SECRET/);
    const value = signFixtureSession('local-smoke-secret', 1_000_000);
    const [payload] = value.split('.');
    expect(JSON.parse(Buffer.from(payload, 'base64url').toString())).toEqual({ userId: 'preview-smoke-fixture', exp: 1_000_600 });
    const prev = process.env.COMMANDER_PIN_SESSION_SECRET;
    process.env.COMMANDER_PIN_SESSION_SECRET = 'local-smoke-secret';
    try {
      const { verifyPinSession } = await import('../../src/lib/auth/pinSession.js');
      const fresh = signFixtureSession('local-smoke-secret');
      expect(await verifyPinSession(fresh)).toBeTruthy();
      expect(await verifyPinSession(signFixtureSession('another-secret'))).toBeFalsy();
    } finally {
      if (prev === undefined) delete process.env.COMMANDER_PIN_SESSION_SECRET; else process.env.COMMANDER_PIN_SESSION_SECRET = prev;
    }
  });

  it('answers the pages from fixtures and reads no credentials', () => {
    expect(fixtureAnswer('/staff/verify-pin', 'GET').data.staff.role).toBe('owner');
    expect(fixtureAnswer('/anything', 'POST')).toEqual({ success: true, data: {} });
    const src = fs.readFileSync(path.join(root, 'scripts/smoke-preview.mjs'), 'utf8');
    expect(src).not.toMatch(/process\.env\.(PROBE_|SUPABASE_SERVICE|CRON_SECRET|[A-Z_]*PASSWORD|[A-Z_]*PIN\b)/);
    expect(src).toMatch(/process\.env\.SMOKE_SESSION_SECRET/);
    expect(isOwnNoise('Failed to load resource: net::ERR_BLOCKED_BY_CLIENT')).toBe(true);
    expect(isOwnNoise('TypeError: x is undefined')).toBe(false);
  });
});

describe('the no-credential API probe', () => {
  it('runs for a preview and is skipped for a local build unless asked', async () => {
    const { isLoopback } = await import('../../scripts/smoke-preview.mjs');
    expect(isLoopback('http://127.0.0.1:3204')).toBe(true);
    expect(isLoopback('https://smarter-poker-commander-abc.vercel.app')).toBe(false);
  });
});
