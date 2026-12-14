import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mintRelayTicket } from '../../src/lib/relay/relayTicket.js';

const inserts = [];
const fakeDb = { from: () => ({ insert: async (row) => { inserts.push(row); return { error: null }; } }) };
const runMock = vi.fn();
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => fakeDb }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/commander/tournamentWatch', async (importOriginal) => ({ ...(await importOriginal()), runTournamentWatch: (...a) => runMock(...a) }));
vi.mock('../../pages/api/tournaments/[id]/reconciliation', () => ({ buildReconciliation: vi.fn() }));
const route = (await import('../../pages/api/internal/tournament-watch.js')).default;

const SECRET = 'test-relay-secret-0123456789abcdef';
function res() {
  const r = { statusCode: 200, headers: {}, body: null };
  r.setHeader = (k, v) => { r.headers[k] = v; };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
}
const post = async (payload, ticket) => {
  const r = res();
  await route({ method: 'POST', headers: ticket === undefined ? {} : { 'x-relay-ticket': ticket }, body: { payload } }, r);
  return r;
};

describe('tournament watch route: only the hub relay can run it', () => {
  beforeEach(() => {
    process.env.SUPABASE_JWT_SECRET = SECRET;
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service';
    runMock.mockReset(); inserts.length = 0;
  });
  afterEach(() => { delete process.env.SUPABASE_JWT_SECRET; });

  it('refuses no ticket, a ticket for another purpose, and a ticket for a different body', async () => {
    const payload = '{"mode":"money"}';
    expect((await post(payload)).statusCode).toBe(401);
    expect((await post(payload, mintRelayTicket(SECRET, 'commander-floor-call-alerts', payload))).statusCode).toBe(401);
    expect((await post(payload, mintRelayTicket(SECRET, 'commander-tournament-watch', '{"mode":"live"}'))).statusCode).toBe(401);
    expect(runMock).not.toHaveBeenCalled();
  });

  it('refuses an unknown mode', async () => {
    const payload = '{"mode":"wipe"}';
    expect((await post(payload, mintRelayTicket(SECRET, 'commander-tournament-watch', payload))).statusCode).toBe(400);
  });

  it('answers 200 when clean and 500 with the problems when not, and records each run', async () => {
    const payload = '{"mode":"money"}';
    runMock.mockResolvedValueOnce({ ok: true, mode: 'money', checked: 3, problems: [] });
    expect((await post(payload, mintRelayTicket(SECRET, 'commander-tournament-watch', payload))).statusCode).toBe(200);
    runMock.mockResolvedValueOnce({ ok: false, mode: 'money', checked: 3, problems: [{ tournament_id: 't', code: 'OVER_SHORT', severity: 'error' }] });
    const bad = await post(payload, mintRelayTicket(SECRET, 'commander-tournament-watch', payload));
    expect(bad.statusCode).toBe(500);
    expect(bad.body.problems[0].code).toBe('OVER_SHORT');
    expect(inserts.map((r) => [r.job_name, r.status])).toEqual([
      ['/commander/internal/tournament-watch/money', 'success'], ['/commander/internal/tournament-watch/money', 'error'],
    ]);
  });
});
