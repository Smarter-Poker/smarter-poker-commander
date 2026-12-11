/**
 * Staff two-factor step-up reaches the gate (2026-12-11).
 *
 * #339/#345 put guardStaffSecondFactor / guardCageSecondFactor on staff
 * changes and every cage money write; with a role's policy row ON they refuse
 * 403 SECOND_FACTOR_REQUIRED unless the request's bearer is the staff row's
 * linked account with aal = 'aal2'. No Commander screen could enrol an
 * authenticator or confirm a code, and nothing in the client understood the
 * refusal, so the gate could never pass and no row could be turned on.
 *
 * These cases drive the REAL client wrapper (src/lib/commander/commanderFetch)
 * against a stubbed network whose "server" is the REAL gate
 * (staffSecondFactorVerdict from src/lib/commander/auth.js) with the row ON:
 *   - refused -> step-up -> the same request is sent again exactly once and
 *     its aal2 bearer passes the gate;
 *   - the step-up not finished (wrong code, then Cancel) -> no retry;
 *   - a second refusal -> no second prompt;
 *   - an unlinked staff profile tells the prompt so.
 * Each fails on the code before this change.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@supabase/supabase-js', () => ({ createClient: () => { throw new Error('no client in this test'); } }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({ createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }) }));

import { staffSecondFactorVerdict, staffSecondFactorStatus, _resetStaffSecondFactorPolicyCacheForTests } from '../../src/lib/commander/auth';
import { commanderFetch, commanderFetchJSON } from '../../src/lib/commander/commanderFetch';
import { _setSecondFactorAskForTests, retryAfterSecondFactor } from '../../src/lib/commander/secondFactorRetry';
import { startTotpEnrolment, verifyTotpCode, qrImageSrc } from '../../src/lib/commander/secondFactor';

const CASHIER_USER = '33333333-3333-4333-8333-333333333333';
const jwt = (claims) => {
  const enc = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
  return `${enc({ alg: 'HS256' })}.${enc({ sub: CASHIER_USER, role: 'authenticated', ...claims })}.sig`;
};
const AAL1 = jwt({ aal: 'aal1' });
const AAL2 = jwt({ aal: 'aal2' });
const cashier = { id: 'staff-1', role: 'cashier', linked_user_id: CASHIER_USER, venue_id: 7 };

/** The gate's database: the commander_cashier row ON, GoTrue knows the token's user. */
const gateDb = {
  from: () => ({ select: () => ({ in: async () => ({ data: [{ scope: 'commander_cashier', enforce: true }], error: null }) }) }),
  auth: { getUser: async () => ({ data: { user: { id: CASHIER_USER } }, error: null }) },
};

let store;
let sent;
beforeEach(() => {
  _resetStaffSecondFactorPolicyCacheForTests();
  store = { 'smarter-poker-auth': JSON.stringify({ access_token: AAL1 }), commander_staff: JSON.stringify({ venue_id: 7, id: 'staff-1', role: 'cashier' }) };
  globalThis.window = { location: { pathname: '/commander/cashier' }, dispatchEvent: () => true };
  globalThis.localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
  };
  Object.defineProperty(globalThis.localStorage, 'length', { get: () => Object.keys(store).length });
  sent = [];
  // The "server": the cage route's gate, run on exactly the headers the client sent.
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    const headers = Object.fromEntries(Object.entries(init?.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
    sent.push({ url, headers, body: init?.body });
    const verdict = await staffSecondFactorVerdict({ headers }, cashier, { db: gateDb });
    if (verdict.ok) return new Response(JSON.stringify({ success: true, data: { id: 'tx-1' } }), { status: 200 });
    return new Response(JSON.stringify({ success: false, error: { code: verdict.code, message: verdict.message }, requiresMfa: verdict.status === 403 }), { status: verdict.status });
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete globalThis.window;
  delete globalThis.localStorage;
  _setSecondFactorAskForTests(null);
});

const buyin = () => commanderFetch('/api/commander/sessions/s-1/buyin', {
  method: 'POST',
  body: JSON.stringify({ amount: 300, idempotency_key: 'k-1' }),
});

describe('a cage write refused for the second factor', () => {
  it('runs the step-up, then the same request is sent exactly once more and its aal2 bearer passes the gate', async () => {
    const ask = vi.fn(async () => {
      // what supabase-js mfa.verify does: the aal2 session lands in the shared storage key
      store['smarter-poker-auth'] = JSON.stringify({ access_token: AAL2 });
      return AAL2;
    });
    _setSecondFactorAskForTests(ask);

    const res = await buyin();

    expect(res.status).toBe(200);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(sent).toHaveLength(2);
    expect(sent[0].headers.authorization).toBe(`Bearer ${AAL1}`);
    expect(sent[1].headers.authorization).toBe(`Bearer ${AAL2}`);
    expect(sent[1].body).toBe(sent[0].body);
    expect(sent[1].headers['x-staff-session']).toBe(sent[0].headers['x-staff-session']);
  });

  it('the aal2 token from the step-up is the one sent, even if storage still holds the old token', async () => {
    _setSecondFactorAskForTests(async () => AAL2);
    const res = await buyin();
    expect(res.status).toBe(200);
    expect(sent[1].headers.authorization).toBe(`Bearer ${AAL2}`);
  });

  it('a step-up that never verifies (wrong code, then Cancel) is not retried', async () => {
    const ask = vi.fn(async () => null);
    _setSecondFactorAskForTests(ask);
    const res = await buyin();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(sent).toHaveLength(1);
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe('SECOND_FACTOR_REQUIRED');
  });

  it('a refusal after the retry comes back to the page: no second prompt, no third send', async () => {
    const ask = vi.fn(async () => AAL1); // a token that is still aal1
    _setSecondFactorAskForTests(ask);
    const res = await buyin();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(sent).toHaveLength(2);
    expect(res.status).toBe(403);
  });

  it('commanderFetchJSON rides the same step-up', async () => {
    _setSecondFactorAskForTests(async () => AAL2);
    const body = await commanderFetchJSON('/api/commander/cashier/fills', { method: 'POST', body: '{}' });
    expect(body).toMatchObject({ success: true });
    expect(sent).toHaveLength(2);
  });

  it('other 403s never prompt', async () => {
    const ask = vi.fn(async () => AAL2);
    _setSecondFactorAskForTests(ask);
    const refused = new Response(JSON.stringify({ success: false, error: { code: 'FORBIDDEN' } }), { status: 403 });
    const send = vi.fn();
    const out = await retryAfterSecondFactor('/x', {}, refused, { ask, send });
    expect(out).toBe(refused);
    expect(ask).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('an unlinked staff profile hands requiresEnrollment to the prompt', async () => {
    const ask = vi.fn(async () => null);
    const refused = new Response(JSON.stringify({ success: false, error: { code: 'SECOND_FACTOR_REQUIRED' }, requiresMfa: true, requiresEnrollment: true }), { status: 403 });
    await retryAfterSecondFactor('/x', {}, refused, { ask, send: vi.fn() });
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ requiresEnrollment: true }));
  });
});

describe('first load', () => {
  it('commanderFetch loads the retry only on a 403 (no static import of the second-factor modules)', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../../src/lib/commander/commanderFetch.js', import.meta.url), 'utf8');
    expect(src).not.toMatch(/^import[^;]*secondFactor/m);
    expect(src).toMatch(/await import\('\.\/secondFactorRetry'\)/);
  });
});

describe('the factor steps', () => {
  const mfa = (good = '123456') => ({
    listFactors: vi.fn(async () => ({ data: { all: [{ id: 'stale', factor_type: 'totp', status: 'unverified' }] }, error: null })),
    unenroll: vi.fn(async () => ({ data: {}, error: null })),
    enroll: vi.fn(async () => ({ data: { id: 'new', totp: { qr_code: 'data:image/svg+xml;utf-8,<svg/>', secret: 'ABCDEFGH' } }, error: null })),
    challenge: vi.fn(async () => ({ data: { id: 'ch' }, error: null })),
    verify: vi.fn(async ({ code }) => (code === good ? { data: { access_token: AAL2 }, error: null } : { data: null, error: { message: 'Invalid TOTP code entered' } })),
  });

  it('an unenrolled account gets a fresh factor (stale half-enrolment removed first)', async () => {
    const m = mfa();
    const e = await startTotpEnrolment(m);
    expect(m.unenroll).toHaveBeenCalledWith({ factorId: 'stale' });
    expect(e).toMatchObject({ factorId: 'new', secret: 'ABCDEFGH' });
  });

  it('the QR from supabase-js (raw SVG after the prefix) is escaped so a # colour cannot cut the image URL', () => {
    expect(qrImageSrc('data:image/svg+xml;utf-8,<svg fill="#fff"/>'))
      .toBe(`data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg fill="#fff"/>')}`);
    expect(qrImageSrc('data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA');
  });

  it('a wrong code is refused and hands back no token', async () => {
    const m = mfa();
    expect(await verifyTotpCode(m, 'new', '000000')).toMatchObject({ ok: false });
    expect(await verifyTotpCode(m, 'new', '12345')).toMatchObject({ ok: false });
    expect(await verifyTotpCode(m, 'new', '123456')).toEqual({ ok: true, accessToken: AAL2 });
  });
});

describe('the Settings panel status', () => {
  it('names the caller role row and whether it is ON', async () => {
    expect(await staffSecondFactorStatus(cashier, { loadPolicy: async () => ({ commander_cashier: true }) }))
      .toEqual({ role: 'cashier', scope: 'commander_cashier', required: true, linked: true });
    expect(await staffSecondFactorStatus({ role: 'dealer' }, { loadPolicy: async () => ({}) }))
      .toEqual({ role: 'dealer', scope: null, required: false, linked: false });
    expect(await staffSecondFactorStatus({ role: 'owner', user_id: 'u' }, { loadPolicy: async () => { throw new Error('down'); } }))
      .toMatchObject({ scope: 'commander_owner', required: null });
  });
});
