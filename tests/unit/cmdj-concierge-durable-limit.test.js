/**
 * Route audit 2026-12-10 (CMD-J): POST /api/player/table-concierge is public
 * (the table QR) and its only limit was in memory per network address, so
 * anyone could fill a room's 100-entry request queue and push real requests
 * out (CMD-G and CMD-H left it). New requests are now counted in Postgres per
 * table (10 in 10 minutes) and per room (60 in 10 minutes), refused when the
 * limiter cannot answer.
 * Pre-fix run: CMDJ_PRE=<copy of the tree before this lane>.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, installPinLimiter } from './helpers/w2cHarness';
import { resetCmdj, routePath } from './helpers/cmdjHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: concierge } = await import(routePath('pages/api/player/table-concierge.js'));
let limiter;
const TYPES = ['chip_runner', 'floor_ruling', 'drink_food'];

beforeEach(() => {
  const db = resetCmdj({
    commander_tables: Array.from({ length: 12 }, (_, i) => ({ id: `t-${i + 1}`, venue_id: 12, table_number: i + 1 })),
    commander_venue_settings: [{ venue_id: 12, desk_customization: {} }],
  });
  limiter = installPinLimiter(db);
});

const ask = (table, seat, type = 'floor_ruling') => call(concierge, { method: 'POST', body: { venue_id: 12, table_number: table, seat_number: seat, request_type: type } });
const queue = () => harness.db.tables.commander_venue_settings[0].desk_customization;

describe('POST /api/player/table-concierge', () => {
  it('restricted: the eleventh new request from one table in ten minutes is refused', async () => {
    const answers = [];
    // Distinct seat and type pairs, so none is the 60-second duplicate answer.
    for (let n = 0; n < 11; n += 1) answers.push((await ask(1, (n % 6) + 1, TYPES[Math.floor(n / 6)])).statusCode);
    expect(answers.slice(0, 10).every((c) => c < 300)).toBe(true);
    expect(answers[10]).toBe(429);
  });

  it('restricted: when the limiter cannot answer, nothing is queued', async () => {
    limiter.down = true;
    const res = await ask(2, 1);
    expect(res.statusCode).toBe(503);
    expect(JSON.stringify(queue())).not.toContain('"table_number":2');
  });

  it('allowed: a player request goes in', async () => {
    const res = await ask(3, 4, 'chip_runner');
    expect(res.statusCode).toBeLessThan(300);
  });
});
