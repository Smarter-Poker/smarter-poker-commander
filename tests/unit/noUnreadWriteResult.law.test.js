/**
 * NO UNREAD WRITE RESULT LAW (2026-12-06)
 *
 * supabase-js does not throw when Postgres rejects a write; it returns
 * `{ error }`. A bare `await supabase.from(t).update(...)` throws that away.
 * noSwallowedSupabaseError.law.test.js catches a destructure that omits
 * `error`, but a statement that destructures nothing slipped past it: 87 such
 * writes existed on 2026-12-06 and several were hiding real rejections
 * (session checkout freeing seats, promotion auto-expiry).
 *
 * Every awaited write must have its result read: assign it, or wrap it in
 * noteWrite() from src/lib/commander/writeGuard.js, which logs the failure and
 * records it in commander_system_log.
 */
process.env.COMMANDER_STAFF_SESSION_SECRET = process.env.COMMANDER_STAFF_SESSION_SECRET || 'unit-test-staff-session-secret-0123456789abcdef';
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { noteWrite } from '../../src/lib/commander/writeGuard';

const ROOT = join(__dirname, '..', '..');
const DIRS = ['pages/api', 'src/lib'];
const BARE_WRITE = /(^|[;{}]\s*\n?)([ \t]*)await\s+((?:getSupabase\(\)|supabase|sb|client|admin|getAdminClient\(\)|db)\s*(?:\n\s*)?\.from\([^;]*?);/gm;

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(js|jsx|mjs|ts)$/.test(entry.name)) out.push(full);
  }
  return out;
}

export function findBareWrites(src, file) {
  const hits = [];
  let m;
  BARE_WRITE.lastIndex = 0;
  while ((m = BARE_WRITE.exec(src))) {
    const stmt = m[3];
    if (!/\.(insert|update|upsert|delete)\(/.test(stmt)) continue;
    if (/\.then\(|\.catch\(/.test(stmt)) continue;
    const line = src.slice(0, m.index + m[1].length).split('\n').length;
    hits.push(`${file}:${line}`);
  }
  return hits;
}

describe('no unread write result', () => {
  it('the scanner flags a bare awaited write and accepts a read or guarded one', () => {
    const bare = `{\n  await supabase.from('t').update({ a: 1 }).eq('id', id);\n}`;
    expect(findBareWrites(bare, 'f.js')).toHaveLength(1);
    const read = `{\n  const { error } = await supabase.from('t').update({ a: 1 }).eq('id', id);\n}`;
    expect(findBareWrites(read, 'f.js')).toHaveLength(0);
    const guarded = `{\n  noteWrite(await supabase.from('t').update({ a: 1 }).eq('id', id), 'x');\n}`;
    expect(findBareWrites(guarded, 'f.js')).toHaveLength(0);
    const select = `{\n  await supabase.from('t').select('id');\n}`;
    expect(findBareWrites(select, 'f.js')).toHaveLength(0);
  });

  it('no API route or library awaits a write without reading its result', () => {
    const hits = [];
    for (const dir of DIRS) {
      for (const file of walk(join(ROOT, dir))) {
        hits.push(...findBareWrites(readFileSync(file, 'utf8'), relative(ROOT, file)));
      }
    }
    expect(hits).toEqual([]);
  });

  it('noteWrite passes results through and never throws', () => {
    const ok = { data: [1], error: null };
    expect(noteWrite(ok, 'unit:ok')).toBe(ok);
    const failed = { data: null, error: { code: '23514', message: 'violates check constraint' } };
    expect(() => noteWrite(failed, 'unit:commander_system_log.insert')).not.toThrow();
    expect(noteWrite(failed, 'unit:commander_system_log.insert')).toBe(failed);
    expect(() => noteWrite(undefined, 'unit:undefined')).not.toThrow();
  });
});

/**
 * WAITLIST SELF-SERVICE CAPABILITY LAW (2026-12-06)
 *
 * Public feeds publish waitlist entry ids, and /waitlist/[id]/self-action and
 * /waitlist/checkin act for players with no account. Knowing the id must not
 * be enough: both require the HMAC capability from the holder's own link, and
 * the public venue feed must not expose the real id at all.
 */
describe('waitlist self-service needs the holder link, not just the id', async () => {
  const { signWaitlistSelfToken, verifyWaitlistSelfToken } = await import('../../src/lib/commander/auth');
  // The route modules are imported here, while the suite is collected, not
  // inside a test body: a cold transform of these handlers takes 15-40 s under
  // load, which used to blow the 5 s per-test timeout (Phase 6 P6-02).
  const { default: selfAction } = await import('../../pages/api/waitlist/[id]/self-action.js');
  const { default: checkin } = await import('../../pages/api/waitlist/checkin.js');
  const { publicEntryKey } = await import('../../pages/api/waitlist/venue/[venueId].js');
  const ID = '11111111-2222-4333-8444-555555555555';

  it('the capability verifies only for its own entry', () => {
    const k = signWaitlistSelfToken(ID);
    expect(k).toHaveLength(32);
    expect(verifyWaitlistSelfToken(ID, k)).toBe(true);
    expect(verifyWaitlistSelfToken('99999999-2222-4333-8444-555555555555', k)).toBe(false);
    expect(verifyWaitlistSelfToken(ID, '')).toBe(false);
    expect(verifyWaitlistSelfToken(ID, 'x'.repeat(32))).toBe(false);
    expect(verifyWaitlistSelfToken(ID, undefined)).toBe(false);
  });

  function mockRes() {
    const res = { statusCode: 200, headers: {}, body: null };
    res.setHeader = (k, v) => { res.headers[k] = v; };
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (b) => { res.body = b; return res; };
    return res;
  }

  it('self-action and checkin refuse a caller that only knows the id', async () => {
    const r1 = mockRes();
    await selfAction({ method: 'POST', headers: {}, query: { id: ID }, body: { venue_id: 1, action: 'pass' } }, r1);
    expect(r1.statusCode).toBe(403);
    expect(r1.body?.error?.code).toBe('LINK_REQUIRED');

    const r2 = mockRes();
    await checkin({ method: 'POST', headers: {}, query: {}, body: { waitlist_id: ID, venue_id: 1, action: 'extend' } }, r2);
    expect(r2.statusCode).toBe(403);
    expect(r2.body?.error?.code).toBe('LINK_REQUIRED');
  });

  it('the public venue waitlist feed never returns a real entry id', async () => {
    expect(publicEntryKey(ID)).not.toContain(ID.slice(0, 8));
    expect(publicEntryKey(ID)).toHaveLength(16);
    const src = readFileSync(join(ROOT, 'pages/api/waitlist/venue/[venueId].js'), 'utf8');
    expect(src).not.toMatch(/\bid:\s*entry\.id\b/);
  });
});

describe('must-move decline works on real seat rows', async () => {
  const { resolveMustMoveDeclineQueue } = await import('../../pages/api/games/[id]/must-move-decline.js');
  it("treats the stored 'occupied' status as a seated player", () => {
    const seats = [
      { id: 'a', seat_number: 2, status: 'occupied', seated_at: '2026-12-06T01:00:00Z', player_name: 'First In' },
      { id: 'b', seat_number: 4, status: 'occupied', seated_at: '2026-12-06T02:00:00Z', player_name: 'Second In' },
      { id: 'c', seat_number: 6, status: 'empty', seated_at: null },
    ];
    const r = resolveMustMoveDeclineQueue(seats, 2, 'back_of_queue');
    expect(r.declined?.player_name).toBe('First In');
    expect(r.next_candidate?.player_name).toBe('Second In');
    expect(r.ordered_queue.map((s) => s.id)).toEqual(['b', 'a']);
  });
});
