import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { remoteHoldMinutes, remoteHoldExpiresAt, expireRemoteHolds, entrySource, HOLD_EXPIRED_NOTE } from '../../src/lib/commander/remoteHold.js';

// QA wave 2 A24 (2026-12-07): call-in "Expired" was drawn from a hard-coded
// 60 minutes on the desk only, and call-in names never left the list.

const T0 = Date.parse('2026-12-07T18:00:00Z');

describe('remote hold rule', () => {
  it('uses the room setting within bounds, else 60', () => {
    expect(remoteHoldMinutes({ desk_customization: { tc_config: { call_in_hold_minutes: 30 } } })).toBe(30);
    expect(remoteHoldMinutes({ desk_customization: { tc_config: { call_in_hold_minutes: 1 } } })).toBe(60);
    expect(remoteHoldMinutes(null)).toBe(60);
  });
  it('holds only waiting, unchecked call-in / phone / web entries', () => {
    const base = { status: 'waiting', created_at: new Date(T0).toISOString() };
    expect(remoteHoldExpiresAt({ ...base, signup_method: 'phone' }, 30)).toBe('2026-12-07T18:30:00.000Z');
    expect(remoteHoldExpiresAt({ ...base, signup_method: 'staff', notes: '[SOURCE:call_in]' }, 30)).toBe('2026-12-07T18:30:00.000Z');
    expect(remoteHoldExpiresAt({ ...base, signup_method: 'walk_in' }, 30)).toBeNull();
    expect(remoteHoldExpiresAt({ ...base, signup_method: 'phone', checked_in_at: 'x' }, 30)).toBeNull();
    expect(remoteHoldExpiresAt({ ...base, signup_method: 'phone', status: 'called' }, 30)).toBeNull();
    expect(entrySource({ signup_method: 'staff', notes: 'x [SOURCE:call_in]' })).toBe('call_in');
  });
});

describe('expireRemoteHolds', () => {
  it('stores overdue holds as passed with a note, leaves the rest', async () => {
    const rows = [
      { id: 'a', hold_expires_at: new Date(T0 - 60000).toISOString(), venue_id: 1, status: 'waiting', signup_method: 'phone', notes: null, created_at: new Date(T0 - 61 * 60000).toISOString(), checked_in_at: null },
      { id: 'b', venue_id: 1, status: 'waiting', signup_method: 'walk_in', notes: null, created_at: new Date(T0 - 61 * 60000).toISOString(), checked_in_at: null },
    ];
    const writes = [];
    const sb = {
      from(name) {
        const f = []; let upd = null;
        const api = {
          select() { return api; },
          eq(k, v) { f.push((r) => r[k] === v); return api; },
          is(k, v) { f.push((r) => r[k] === v); return api; },
          lte(k, v) { f.push(r => r[k] != null && r[k] <= v); return api; },
          update(p) { upd = p; return api; },
          maybeSingle() { return Promise.resolve({ data: name === 'commander_venue_settings' ? null : null, error: null }); },
          limit() { return Promise.resolve({ data: rows.filter((r) => f.every((fn) => fn(r))), error: null }); },
          then(res) {
            const hit = rows.filter((r) => f.every((fn) => fn(r)));
            hit.forEach((r) => { Object.assign(r, upd); writes.push(r.id); });
            return Promise.resolve({ data: hit.map((r) => ({ id: r.id })), error: null }).then(res);
          },
        };
        return api;
      },
    };
    const { expiredIds } = await expireRemoteHolds(sb, 1, T0);
    expect(expiredIds).toEqual(['a']);
    expect(rows[0].status).toBe('passed');
    expect(rows[0].notes).toBe(HOLD_EXPIRED_NOTE);
    expect(rows[1].status).toBe('waiting');
  });
});

describe('every screen reads the server hold', () => {
  it('desk and TV draw hold_expires_at; no hard-coded hour', () => {
    const desk = fs.readFileSync('pages/commander/waitlist/desk.js', 'utf8');
    const tv = fs.readFileSync('pages/commander/displays/waitlist.js', 'utf8');
    expect(desk).toMatch(/entry\.hold_expires_at/);
    expect(tv).toMatch(/entry\.hold_expires_at/);
    expect(desk).not.toMatch(/created_at\)\.getTime\(\) \+ 60 \* 60 \* 1000/);
    expect(tv).not.toMatch(/created_at\)\.getTime\(\) \+ 60 \* 60 \* 1000/);
  });
  it('list, entry and public reads expire on read', () => {
    expect(fs.readFileSync('pages/api/waitlist/index.js', 'utf8')).toMatch(/expireRemoteHolds\(/);
    expect(fs.readFileSync('pages/api/waitlist/[id].js', 'utf8')).toMatch(/expireRemoteHolds\(/);
    const pub = fs.readFileSync('pages/api/waitlist/venue/[venueId].js', 'utf8');
    expect(pub).toMatch(/expireRemoteHolds\(/);
    expect(pub).not.toMatch(/\.delete\(\)/);
  });
});

describe('online join uses the same hold', () => {
  it('public-join expires on read and never hard-deletes', () => {
    const src = fs.readFileSync('pages/api/waitlist/public-join.js', 'utf8');
    expect(src).toMatch(/expireRemoteHolds\(getSupabase\(\), venue_id\)/);
    expect(src).toMatch(/loadRemoteHoldMinutes\(/);
    expect(src).not.toMatch(/\.delete\(\)/);
  });
});

describe('signed-out remote join offers sign-in', () => {
  it('links to the platform sign-in and back to this page', () => {
    const src = fs.readFileSync('pages/commander/check-in/[code].js', 'utf8');
    expect(src).toMatch(/signIn: true/);
    expect(src).toMatch(/https:\/\/smarter\.poker\/auth\/login\?redirect=\$\{encodeURIComponent\(`\/commander\/check-in\/\$\{code\}`\)\}/);
  });
});
