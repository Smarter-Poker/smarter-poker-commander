/**
 * Route audit 2026-12-10, POST /api/settings/kiosk-exit: the Kiosk Exit PIN
 * (four to eight digits) was checked behind a per-instance limit only. The
 * kiosk runs on a staff session, so the player standing at it could walk the
 * PINs and leave kiosk mode into that staff session. Wrong PINs now draw on
 * the durable budget every other PIN prompt of the session uses
 * (pinGuessBudget.js), and a budget that cannot answer refuses.
 * Real handler, real auth.js, in-memory database.
 * Pre-fix run: CMDA_KIOSK=<path to the origin/main copy> npx vitest run <this file>
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/staffAudit', () => ({ recordStaffAction: vi.fn(async () => {}) }));

const { default: kioskExit } = await import(process.env.CMDA_KIOSK || '../../pages/api/settings/kiosk-exit.js');

const BRUSH = staffRow('brush-a', 12, 'brush');
const BRUSH_B = staffRow('brush-b', 34, 'brush');
let limiter;

beforeEach(() => {
  harness.reset({
    commander_staff: [BRUSH, BRUSH_B],
    commander_venue_settings: [
      { venue_id: 12, desk_customization: { tc_config: { kiosk_exit_pin: '7391' } } },
      { venue_id: 34, desk_customization: { tc_config: { kiosk_exit_pin: '2468' } } },
    ],
  });
  limiter = installPinLimiter(harness.db);
});

const tryPin = async (pin, row = BRUSH) => call(kioskExit, { method: 'POST', headers: await staffHeader(row), body: { pin } });

describe('POST /api/settings/kiosk-exit', () => {
  it('restricted: the exit PIN cannot be walked from the kiosk session', async () => {
    let unlocked = false;
    let refused = 0;
    for (let guess = 0; guess < 10000 && !unlocked; guess += 1) {
      const res = await tryPin(String(guess).padStart(4, '0'));
      if (res.statusCode === 200) unlocked = true;
      if (res.statusCode === 429) { refused += 1; if (refused > 20) break; }
    }
    expect(unlocked).toBe(false);
    expect(refused).toBeGreaterThan(0);
  });

  it('restricted: once locked, the right PIN is refused too, until the lock ends', async () => {
    for (let i = 0; i < 9; i += 1) await tryPin(`000${i}`);
    const res = await tryPin('7391');
    expect(res.statusCode).toBe(429);
    expect(typeof res.body.error).toBe('string');
  });

  it('restricted: a budget that cannot be read refuses instead of checking', async () => {
    limiter.down = true;
    const res = await tryPin('7391');
    expect(res.statusCode).toBe(503);
  });

  it('allowed: the right PIN unlocks, and a few typos do not lock the kiosk', async () => {
    expect((await tryPin('1111')).statusCode).toBe(401);
    expect((await tryPin('2222')).statusCode).toBe(401);
    const res = await tryPin('7391');
    expect(res.statusCode).toBe(200);
    expect(res.body.data).toEqual({ unlocked: true, required: true });
  });

  it('allowed: asking with no PIN (is one set?) is never counted', async () => {
    for (let i = 0; i < 30; i += 1) expect((await tryPin('')).statusCode).toBe(401);
    expect((await tryPin('7391')).statusCode).toBe(200);
  });

  it('allowed: one room\'s lock does not touch another room\'s kiosk', async () => {
    for (let i = 0; i < 12; i += 1) await tryPin(`000${i % 10}`);
    expect((await tryPin('2468', BRUSH_B)).statusCode).toBe(200);
  });
});
