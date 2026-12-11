/**
 * Staff second factor (2026-12-10, security lane W3-B).
 *
 * A Commander owner or manager adding, changing (role, permissions, PIN) or
 * removing staff asks for a second factor when the role's row in
 * public.staff_second_factor_policy is ON (Club Arena migration
 * 20261211030036 installs commander_owner and commander_manager OFF). The
 * factor is the platform sign-in's own assurance level: a Supabase session
 * confirmed with an authenticator code carries aal = 'aal2' in its signed JWT.
 * The staff session itself is not re-signed (law 3.3).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

vi.mock('@supabase/supabase-js', () => ({ createClient: () => { throw new Error('no client in this test'); } }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({ createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }) }));

import {
  STAFF_SECOND_FACTOR_SCOPES,
  _resetStaffSecondFactorPolicyCacheForTests,
  guardStaffSecondFactor,
  staffSecondFactorVerdict,
} from '../../src/lib/commander/auth';

const OWNER = '11111111-1111-4111-8111-111111111111';
const jwt = (claims) => {
  const enc = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
  return `${enc({ alg: 'HS256' })}.${enc({ sub: OWNER, role: 'authenticated', ...claims })}.sig`;
};
const req = (claims) => ({ headers: claims ? { authorization: `Bearer ${jwt(claims)}` } : {} });

function db({ rows = [], error = null, user = OWNER } = {}) {
  return {
    from: () => ({ select: () => ({ in: async () => ({ data: error ? null : rows, error }) }) }),
    auth: { getUser: async () => (user ? { data: { user: { id: user } }, error: null } : { data: { user: null }, error: { message: 'bad' } }) },
  };
}
const owner = { role: 'owner', linked_user_id: OWNER };

beforeEach(() => _resetStaffSecondFactorPolicyCacheForTests());

describe('staffSecondFactorVerdict', () => {
  it('maps owner to commander_owner, manager/admin to commander_manager and cage staff to commander_cashier', () => {
    expect(STAFF_SECOND_FACTOR_SCOPES).toEqual({
      owner: 'commander_owner', manager: 'commander_manager', admin: 'commander_manager',
      cashier: 'commander_cashier', dualrate: 'commander_cashier',
    });
  });

  it('row OFF (as installed) or table not installed yet: nothing is asked', async () => {
    expect(await staffSecondFactorVerdict(req({ aal: 'aal1' }), owner, { db: db({ rows: [{ scope: 'commander_owner', enforce: false }] }) })).toEqual({ ok: true });
    _resetStaffSecondFactorPolicyCacheForTests();
    expect(await staffSecondFactorVerdict(req(), owner, { db: db({ error: { code: '42P01', message: 'relation does not exist' } }) })).toEqual({ ok: true });
  });

  it('row ON: aal1 is refused, aal2 for the same account passes, another account is 401', async () => {
    const on = { rows: [{ scope: 'commander_owner', enforce: true }] };
    const aal1 = await staffSecondFactorVerdict(req({ aal: 'aal1' }), owner, { db: db(on) });
    expect(aal1).toMatchObject({ ok: false, status: 403, code: 'SECOND_FACTOR_REQUIRED' });
    expect(await staffSecondFactorVerdict(req({ aal: 'aal2' }), owner, { db: db(on) })).toEqual({ ok: true });
    expect(await staffSecondFactorVerdict(req({ aal: 'aal2' }), owner, { db: db({ ...on, user: '22222222-2222-4222-8222-222222222222' }) })).toMatchObject({ status: 401 });
    expect(await staffSecondFactorVerdict(req({ aal: 'aal2' }), owner, { db: db({ ...on, user: null }) })).toMatchObject({ status: 401 });
  });

  it('row ON: a PIN-only session (no platform sign-in) is refused and told to enrol', async () => {
    const v = await staffSecondFactorVerdict(req(), { role: 'manager' }, { db: db({ rows: [{ scope: 'commander_manager', enforce: true }] }) });
    expect(v).toMatchObject({ ok: false, status: 403, requiresEnrollment: true });
  });

  it('a role with no row (floor, dealer, cashier) is never asked', async () => {
    expect(await staffSecondFactorVerdict(req(), { role: 'floor' }, { db: db({ error: { message: 'down' } }) })).toEqual({ ok: true });
  });

  it('a policy that cannot be read is 503, never a pass', async () => {
    expect(await staffSecondFactorVerdict(req({ aal: 'aal2' }), owner, { db: db({ error: { code: '57014', message: 'timeout' } }) })).toMatchObject({ ok: false, status: 503 });
  });

  it('guardStaffSecondFactor writes the refusal with the requiresMfa signal', async () => {
    const res = { statusCode: 0, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
    const ok = await guardStaffSecondFactor(req({ aal: 'aal1' }), res, owner, { db: db({ rows: [{ scope: 'commander_owner', enforce: true }] }) });
    expect(ok).toBe(false);
    expect(res.statusCode).toBe(403);
    expect(res.body).toMatchObject({ success: false, requiresMfa: true, error: { code: 'SECOND_FACTOR_REQUIRED' } });
  });
});

describe('the staff writes ask; the staff read does not', () => {
  const src = (f) => readFileSync(resolve(__dirname, '../..', f), 'utf8');
  it('PATCH and DELETE /api/staff/[id] and POST /api/staff call the guard after the manager session', () => {
    const one = src('pages/api/staff/[id].js');
    expect(one.match(/if \(!\(await guardStaffSecondFactor\(req, res, authResult\.staff\)\)\) return undefined;/g)?.length).toBe(2);
    const list = src('pages/api/staff/index.js');
    const post = list.slice(list.indexOf('async function handlePost'));
    const get = list.slice(list.indexOf('async function handleGet'), list.indexOf('async function handlePost'));
    expect(post).toMatch(/guardStaffSecondFactor\(req, res, authResult\.staff\)/);
    expect(get).not.toMatch(/guardStaffSecondFactor/);
  });
});
