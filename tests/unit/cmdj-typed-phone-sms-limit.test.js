/**
 * Route audit 2026-12-10 (CMD-J): POST /api/notifications/send texts a typed
 * phone number whatever a Send Notifications holder writes (the composer and
 * churn screens' feature). The only limit was in memory (20 a minute per
 * network address, reset by every new server instance). Texts to a typed
 * number are now counted in Postgres through fn_rate_limit_hit: 5 an hour per
 * destination number, 60 an hour per room, refused when the limiter cannot
 * answer. In-app sends and broadcasts are not counted.
 * Pre-fix run: CMDJ_PRE=<copy of the tree before this lane>.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';
import { resetCmdj, routePath } from './helpers/cmdjHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));

const { default: send } = await import(routePath('pages/api/notifications/send.js'));
const MANAGER = staffRow('mgr-j', 12, 'manager');
let limiter;

beforeEach(() => {
  const db = resetCmdj({ commander_staff: [MANAGER], commander_notifications: [] });
  limiter = installPinLimiter(db);
});

const text = async (phone, channels = ['sms']) => call(send, {
  method: 'POST',
  headers: await staffHeader(MANAGER),
  body: { type: 'promotion', channels, phone, message: 'Come Back Soon' },
});
const smsRows = () => harness.db.tables.commander_notifications.filter((r) => r.channel === 'sms');

describe('POST /api/notifications/send texts to a typed number', () => {
  it('restricted: the sixth text to one number in an hour is refused, and nothing is queued for it', async () => {
    for (let i = 0; i < 5; i += 1) {
      const ok = await text('(312) 555-0100');
      expect(ok.statusCode).toBe(201);
    }
    const sixth = await text('312-555-0100');
    expect(sixth.statusCode).toBe(429);
    expect(sixth.body.error.code).toBe('SMS_RATE_LIMITED');
    expect(smsRows()).toHaveLength(5);
  });

  it('restricted: when the limiter cannot answer, the text is refused (fail closed)', async () => {
    limiter.down = true;
    const res = await text('3125550101');
    expect(res.statusCode).toBe(503);
    expect(smsRows()).toHaveLength(0);
  });

  it('allowed: an in-app message with a phone on it is not counted as a text', async () => {
    limiter.down = true;
    const res = await text('3125550102', ['in_app']);
    expect(res.statusCode).toBe(201);
  });

  it('allowed: another number still gets its texts after one number is spent', async () => {
    for (let i = 0; i < 5; i += 1) await text('3125550103');
    const other = await text('3125550104');
    expect(other.statusCode).toBe(201);
  });
});
