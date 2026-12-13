/**
 * Route audit 2026-12-10 (CMD-H, inherited from CMD-G): POST
 * /api/commander/verify-sms answered `{ valid: true }` and recorded nothing,
 * and POST /api/create-subscription created the owner's account with
 * `phone_confirm: true` on the Register page's word. A caller that skipped the
 * SMS step got a confirmed phone on any number.
 *
 * verify-sms now returns a server-signed `phone_proof` bound to the phone, and
 * create-subscription creates a new account only with a proof for the phone
 * it is given.
 * Pre-fix run: CMDH_PRE=<copy of the tree before this lane>.
 */
import crypto from 'crypto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call } from './helpers/w2cHarness';
import { resetCmdh, routePath } from './helpers/cmdhHarness';

process.env.COMMANDER_SMS_HMAC_SECRET = 'cmdh-sms-secret';
process.env.TWILIO_ACCOUNT_SID = '';
process.env.PRELUDE_API_KEY = '';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) })));

const { default: createSubscription } = await import(routePath('pages/api/create-subscription.js'));
const { default: verifySms } = await import(routePath('pages/api/commander/verify-sms.js'));
const { signPhoneProof, verifyPhoneProof } = await import('../../src/lib/commander/phoneProof');

beforeEach(() => {
  const db = resetCmdh({ poker_venues: [], commander_subscriptions: [], commander_tables: [], commander_staff: [], profiles: [] });
  db.rpcHandlers.fn_a_banned_network_cannot_create_an_account = () => ({ data: {}, error: null });
});

const register = (ownerExtra) => call(createSubscription, {
  method: 'POST',
  headers: { 'x-real-ip': '198.51.100.20' },
  body: {
    selectedTier: 'club',
    existingAccount: false,
    clubInfo: { name: 'Proof Room', address: '3 Proof Ave', city: 'Reno', state: 'NV', tables: '2' },
    ownerInfo: { name: 'Owner', email: 'proof@owner.example', phone: '7025550123', password: 'Pw-long-enough-1', ...ownerExtra },
  },
});

describe('phone proof signing authority', () => {
  it('does not use the retired SMS provider token as a proof signing secret', () => {
    for (const key of ['COMMANDER_SMS_HMAC_SECRET','SMS_VERIFICATION_SECRET','COMMANDER_STAFF_SESSION_SECRET','SUPABASE_JWT_SECRET']) vi.stubEnv(key, '');
    vi.stubEnv('TWILIO_AUTH_TOKEN', 'retired-test-only-token');
    try { expect(signPhoneProof('7025550123')).toBeNull(); } finally { vi.unstubAllEnvs(); }
  });
});

describe('POST /api/create-subscription needs a verified phone for a new account', () => {
  it('restricted: no proof, no account', async () => {
    const res = await register({});
    expect(res.statusCode).toBe(400);
    expect(harness.db.authAdmin.created).toHaveLength(0);
  });
  it('restricted: a proof for a different phone, no account', async () => {
    const res = await register({ phone_proof: signPhoneProof('7025550999') });
    expect(res.statusCode).toBe(400);
    expect(harness.db.authAdmin.created).toHaveLength(0);
  });
  it('allowed: a proof for this phone registers', async () => {
    const res = await register({ phone_proof: signPhoneProof('(702) 555-0123') });
    expect(res.statusCode).toBe(200);
    expect(harness.db.authAdmin.created).toHaveLength(1);
  });
});

describe('POST /api/commander/verify-sms returns the proof the server checks', () => {
  it('a correct code returns a phone_proof valid for that phone only', async () => {
    const phone = '+17025550123';
    const code = '123456';
    const expiresAt = Date.now() + 5 * 60_000;
    const key = crypto.createHmac('sha256', 'cmdh-sms-secret').update('commander:verify-sms:v1').digest();
    const digest = crypto.createHmac('sha256', key).update(`${code}:${phone}:${expiresAt}`).digest('hex');
    const res = await call(verifySms, { method: 'POST', body: { action: 'verify', phone: '7025550123', code, hash: `${expiresAt}.${digest}` } });
    expect(res.statusCode).toBe(200);
    expect(res.body.valid).toBe(true);
    expect(verifyPhoneProof('7025550123', res.body.phone_proof)).toBe(true);
    expect(verifyPhoneProof('7025550124', res.body.phone_proof)).toBe(false);
  });
  it('a wrong code returns no proof', async () => {
    const res = await call(verifySms, { method: 'POST', body: { action: 'verify', phone: '7025550123', code: '000000', hash: `${Date.now() + 60_000}.${'a'.repeat(64)}` } });
    expect(res.statusCode).toBe(400);
    expect(res.body.phone_proof).toBeUndefined();
  });
});
