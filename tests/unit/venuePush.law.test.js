/**
 * VENUE PUSH LAW (2026-12-06)
 *
 * Commander's realtime was a postgres_changes subscription on tables that were
 * never in the Supabase realtime publication, so nothing was ever delivered
 * and devices only converged on their polling timers. Venue push replaces it:
 * a successful mutating request broadcasts which entities changed, and
 * VenuePushBridge relays that into the channel every useCommanderSync hook
 * listens on. These tests pin the contract on both halves.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  attachVenuePush,
  entitiesForPath,
  sendVenuePush,
  venueIdForRequest,
  venuePushTopic,
} from '../../src/lib/commander/venuePush';
import { relayVenuePush, resolveBridgeVenueId } from '../../src/components/commander/shared/VenuePushBridge';

const ROOT = join(__dirname, '..', '..');

function mockRes(statusCode = 200) {
  const res = { statusCode, ended: null };
  res.end = function end(...args) { res.ended = args; return res; };
  return res;
}

describe('venue push', () => {
  it('maps write routes to the entities screens subscribe to, and stays silent for sign-in plumbing', () => {
    expect(entitiesForPath('/api/commander/waitlist/seat')).toEqual(['waitlist', 'tables']);
    expect(entitiesForPath('/api/tournaments/abc/clock?x=1')).toEqual(['tournaments']);
    expect(entitiesForPath('/api/commander/cashier')).toEqual(['cashier']);
    expect(entitiesForPath('/api/commander/staff/verify-pin')).toEqual([]);
    expect(entitiesForPath('/api/commander/staff-session/renew')).toEqual([]);
    expect(entitiesForPath('/api/commander/displays/tv-1/heartbeat')).toEqual([]);
    expect(entitiesForPath('/api/commander/health')).toEqual([]);
  });

  it('every announced entity is one some screen actually subscribes to', () => {
    const subscribed = new Set();
    const walk = (dir) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(js|jsx)$/.test(e.name)) {
          for (const m of readFileSync(p, 'utf8').matchAll(/entities:\s*\[([^\]]*)\]/g)) {
            for (const v of m[1].matchAll(/'([a-z_]+)'/g)) subscribed.add(v[1]);
          }
        }
      }
    };
    walk(join(ROOT, 'pages'));
    walk(join(ROOT, 'src'));
    const src = readFileSync(join(ROOT, 'src/lib/commander/venuePush.js'), 'utf8');
    const announced = new Set();
    for (const m of src.matchAll(/:\s*\[((?:'[a-z_]+',?\s*)+)\]/g)) {
      for (const v of m[1].matchAll(/'([a-z_]+)'/g)) announced.add(v[1]);
    }
    expect(announced.size).toBeGreaterThan(10);
    expect([...announced].filter((e) => !subscribed.has(e))).toEqual([]);
  });

  it('resolves the venue from body, query, then the staff session header', () => {
    expect(venueIdForRequest({ body: { venue_id: '12' } })).toBe(12);
    expect(venueIdForRequest({ body: {}, query: { venue_id: '7' } })).toBe(7);
    expect(venueIdForRequest({ headers: { 'x-staff-session': JSON.stringify({ venue_id: 9 }) } })).toBe(9);
    expect(venueIdForRequest({ headers: { 'x-staff-session': 'not json' } })).toBe(null);
    expect(venueIdForRequest({ body: { venue_id: 'abc' } })).toBe(null);
  });

  it('sends one data-free broadcast on the venue topic and never throws', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 202 }));
    const env = { NEXT_PUBLIC_SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'k' };
    expect(await sendVenuePush(5, ['waitlist'], { fetchImpl, env })).toBe(true);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://x.supabase.co/realtime/v1/api/broadcast');
    const sent = JSON.parse(init.body).messages[0];
    expect(sent.topic).toBe(venuePushTopic(5));
    expect(Object.keys(sent.payload).sort()).toEqual(['entities', 'ts']);
    expect(await sendVenuePush(5, ['waitlist'], { fetchImpl: async () => { throw new Error('down'); }, env })).toBe(false);
    expect(await sendVenuePush(5, ['waitlist'], { fetchImpl, env: {} })).toBe(false);
  });

  it('holds a successful write response only until the push is sent, and skips failed or unrelated requests', async () => {
    const originalFetch = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (...a) => { calls.push(a); return { ok: true, status: 202 }; };
    process.env.NEXT_PUBLIC_SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://x.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'k';
    try {
      const ok = mockRes(200);
      attachVenuePush({ method: 'POST', url: '/api/commander/waitlist', body: { venue_id: 3 }, headers: {} }, ok);
      ok.end('body');
      expect(ok.ended).toBe(null);
      await new Promise((r) => setTimeout(r, 5));
      expect(ok.ended).toEqual(['body']);
      expect(calls).toHaveLength(1);

      const failed = mockRes(400);
      attachVenuePush({ method: 'POST', url: '/api/commander/waitlist', body: { venue_id: 3 }, headers: {} }, failed);
      failed.end('x');
      expect(failed.ended).toEqual(['x']);

      const read = mockRes(200);
      attachVenuePush({ method: 'GET', url: '/api/commander/waitlist', query: { venue_id: 3 }, headers: {} }, read);
      read.end('y');
      expect(read.ended).toEqual(['y']);
      expect(calls).toHaveLength(1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('the browser bridge relays each entity once per burst with a non-tab id', () => {
    const posted = [];
    const last = new Map();
    expect(relayVenuePush({ entities: ['waitlist', 'tables'] }, last, 1000, (m) => posted.push(m))).toBe(2);
    expect(relayVenuePush({ entities: ['waitlist'] }, last, 1100, (m) => posted.push(m))).toBe(0);
    expect(relayVenuePush({ entities: ['waitlist'] }, last, 1400, (m) => posted.push(m))).toBe(1);
    expect(posted[0]).toEqual({ type: 'data-changed', entity: 'waitlist', tabId: 'venue-push', ts: 1000 });
    expect(relayVenuePush(null, last, 2000, () => {})).toBe(0);
    expect(resolveBridgeVenueId({ venue_id: '44' }, null)).toBe(44);
    expect(resolveBridgeVenueId({}, { getItem: () => JSON.stringify({ venue_id: 8 }) })).toBe(8);
    expect(resolveBridgeVenueId({}, { getItem: () => 'bad' })).toBe(null);
  });

  it('is wired: the rate-limit gate attaches the push and _app mounts the bridge', () => {
    expect(readFileSync(join(ROOT, 'src/lib/apiRateLimit.js'), 'utf8')).toMatch(/attachVenuePush\(req, res\)/);
    const app = readFileSync(join(ROOT, 'pages/_app.js'), 'utf8');
    expect(app).toMatch(/shouldMountVenuePush\(router\.pathname\) && <VenuePushBridge \/>/);
  });
});
