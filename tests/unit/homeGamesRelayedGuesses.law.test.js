// LAW: a join-code guess relayed by smarter.poker is counted on the person who
// made it, never on smarter.poker. HG-RELAY-CLIENT-ADDRESS-1
//
// 2026-12-21: wrong codes became counted per address in Postgres (PR #797).
// Every lookup smarter.poker relays reaches this site from smarter.poker's own
// address, so 30 wrong codes from anyone on smarter.poker would have locked
// the lookup for everyone using it for 15 minutes. Now a signed-in person is
// counted by account, and a signed-out one on the address smarter.poker saw,
// which it signs. An unsigned or bad signature falls back to the address this
// site sees: nothing is let through uncounted.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { harness, installPinLimiter } from './helpers/w2cHarness';
import { mockRes } from './helpers/memoryDb';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: {}, write: {} },
}));
vi.mock('../../src/lib/home-games/rpcBridge', () => ({ getUserScopedClient: () => harness.client() }));

const SECRET = 'test-only-relay-secret-0123456789';
const START = Date.UTC(2026, 11, 21, 18, 0, 0);
const HUB = '76.76.21.21';
const ANN = '00000000-0000-4000-8000-0000000000a1';

const relay = await import('../../src/lib/home-games/relayClientAddress.js');
const { default: handler } = await import('../../pages/api/home-games/join/[code].js');

let db;
let serial = 0;
const wrongCode = () => `ZZ${String(++serial).padStart(4, '0')}`;
const person = () => `203.0.113.${(++serial % 250) + 1}`;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(START);
  vi.stubEnv('SUPABASE_JWT_SECRET', SECRET);
  db = harness.reset({
    commander_home_groups: [{ id: 'group-1', name: 'Friday Game', club_code: 'ABC123', invite_code: 'INVITE99', is_active: true, is_private: true, settings: {} }],
    commander_home_members: [],
  });
  db.users['token-ann'] = { id: ANN };
  installPinLimiter(db);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

async function relayed(code, { from, token, header } = {}) {
  const res = mockRes();
  const signed = header !== undefined ? header : relay.signRelayClient({ address: from, code, secret: SECRET });
  await handler({
    method: 'GET', query: { code }, url: `/api/home-games/join/${code}`, cookies: {},
    headers: { 'x-real-ip': HUB, ...(signed ? { [relay.RELAY_CLIENT_HEADER]: signed } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    socket: { remoteAddress: '192.0.2.1' },
  }, res);
  return res;
}
const keys = () => db.rpcCalls.filter((c) => c.fn === 'fn_rate_limit_hit').map((c) => c.args.p_identifier);

describe('relayed lookups are counted on the real caller', () => {
  it('signing and verifying agree with the World Hub on a fixed vector', () => {
    const vector = 'v1.1797876000.MjAzLjAuMTEzLjk.4437fc5d2434945ef7e373835aeb77f698eff7352413f901f9cffac9c6e5320d';
    expect(relay.signRelayClient({ address: '203.0.113.9', code: 'ZZ0001', nowMs: START, secret: SECRET })).toBe(vector);
    const req = { headers: { [relay.RELAY_CLIENT_HEADER]: vector }, query: { code: 'ZZ0001' } };
    expect(relay.verifiedRelayClient(req, { nowMs: START, secret: SECRET })).toBe('203.0.113.9');
  });

  it('many signed-out people on smarter.poker each get their own allowance', async () => {
    for (let p = 0; p < 5; p += 1) {
      const from = person();
      for (let i = 0; i < 30; i += 1) expect((await relayed(wrongCode(), { from })).statusCode).toBe(404);
    }
    expect(keys().some((k) => k === `ip:${HUB}`)).toBe(false);
    expect((await relayed('ABC123', { from: person() })).statusCode).toBe(200);
  });

  it('one signed-out guesser is still locked after 30 wrong codes', async () => {
    const from = person();
    for (let i = 0; i < 30; i += 1) await relayed(wrongCode(), { from });
    expect((await relayed(wrongCode(), { from })).statusCode).toBe(429);
    expect((await relayed('ABC123', { from: person() })).statusCode).toBe(200);
  });

  it('a signed-in person is counted by account, whatever address they come from', async () => {
    for (let i = 0; i < 30; i += 1) await relayed(wrongCode(), { from: person(), token: 'token-ann' });
    expect(keys().every((k) => k === `user:${ANN}`)).toBe(true);
    expect((await relayed(wrongCode(), { from: person(), token: 'token-ann' })).statusCode).toBe(429);
  });

  for (const [name, header] of [
    ['missing', null],
    ['forged', 'v1.1797876000.MjAzLjAuMTEzLjk.' + '0'.repeat(64)],
    ['garbage', 'not-a-signature'],
  ]) {
    it(`a ${name} signature is counted on the address this site sees, never let through`, async () => {
      await relayed(wrongCode(), { header });
      expect(keys().at(-1)).toBe(`ip:${HUB}`);
    });
  }

  it('a signature for another code, a stale one, or another key is refused', () => {
    const at = (code, nowMs, secret = SECRET) => relay.verifiedRelayClient(
      { headers: { [relay.RELAY_CLIENT_HEADER]: relay.signRelayClient({ address: '203.0.113.9', code: 'ZZ0001', nowMs: START, secret: SECRET }) }, query: { code } },
      { nowMs, secret },
    );
    expect(at('ZZ0001', START)).toBe('203.0.113.9');
    expect(at('ZZ0002', START)).toBeNull();
    expect(at('ZZ0001', START + 61_000)).toBeNull();
    expect(at('ZZ0001', START, 'another-secret-entirely-0123456')).toBeNull();
    expect(relay.signRelayClient({ address: '203.0.113.9', code: 'ZZ0001', secret: 'short' })).toBeNull();
  });
});
