/**
 * Route audit 2026-12-10, POST /api/notifications/send: any staff session
 * (dealer, cashier, brush, security) could text, email or push every member
 * of the room, or text one typed phone number, in the room's name. Messaging
 * players is the staff page's Send Notifications permission (owner, manager,
 * dual rate and floor by default; others only when granted). The route now
 * asks for it.
 * Real handler, real auth.js, in-memory database.
 * Pre-fix run: CMDA_NOTIFY=<path to the origin/main copy> npx vitest run <this file>
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));

const { default: send } = await import(process.env.CMDA_NOTIFY || '../../pages/api/notifications/send.js');

const DEALER = staffRow('dealer-a', 12, 'dealer');
const CASHIER = staffRow('cashier-a', 12, 'cashier');
const SECURITY = staffRow('sec-a', 12, 'security');
const FLOOR = staffRow('floor-a', 12, 'floor');
const MANAGER = staffRow('mgr-a', 12, 'manager');
const CASHIER_GRANTED = staffRow('cashier-g', 12, 'cashier', { permissions: { send_notifications: true } });
const FLOOR_REVOKED = staffRow('floor-r', 12, 'floor', { permissions: { send_notifications: false } });

beforeEach(() => {
  harness.reset({
    commander_staff: [DEALER, CASHIER, SECURITY, FLOOR, MANAGER, CASHIER_GRANTED, FLOOR_REVOKED],
    commander_members: [{ id: 'm-1', venue_id: 12, first_name: 'Pat', last_name: 'Player', user_id: 'user-1', phone: '5550100', membership_status: 'active' }],
    commander_waitlist: [{ id: 'w-1', venue_id: 12, player_id: 'user-1', player_name: 'Pat P', player_phone: '5550100', status: 'waiting' }],
    commander_notifications: [],
  });
});

const sent = () => harness.db.tables.commander_notifications;
const broadcast = async (row) => call(send, {
  method: 'POST',
  headers: await staffHeader(row),
  body: { type: 'announcement', target: 'waitlist', channels: ['in_app'], title: 'Hello', message: 'Free Chips At The Cage' },
});

describe('POST /api/notifications/send', () => {
  for (const [label, row] of [['dealer', DEALER], ['cashier', CASHIER], ['security', SECURITY], ['floor with the permission switched off', FLOOR_REVOKED]]) {
    it(`restricted: a ${label} session cannot message the room's players`, async () => {
      const res = await broadcast(row);
      expect(res.statusCode).toBe(403);
      expect(sent()).toHaveLength(0);
    });
  }

  it('restricted: a dealer session cannot text one typed phone number', async () => {
    const res = await call(send, {
      method: 'POST',
      headers: await staffHeader(DEALER),
      body: { type: 'custom', phone: '+15555550123', channels: ['in_app'], message: 'Call This Number' },
    });
    expect(res.statusCode).toBe(403);
    expect(sent()).toHaveLength(0);
  });

  for (const [label, row] of [['floor', FLOOR], ['manager', MANAGER], ['cashier granted Send Notifications', CASHIER_GRANTED]]) {
    it(`allowed: a ${label} session sends the broadcast`, async () => {
      const res = await broadcast(row);
      expect(res.statusCode).toBe(200);
    });
  }
});

it('keeps waitlist SMS retries on the current seat call', async () => {
  harness.db.tables.commander_notifications.push({ id:'seat-text', venue_id:12, notification_type:'called_for_seat',
    channel:'sms', status:'failed', metadata:{waitlist_id:'w-1'} });
  const result = await call(send,{method:'POST',headers:await staffHeader(FLOOR),body:{retry_notification_id:'seat-text'}});
  expect(result.statusCode).toBe(409);
  expect(result.body.error.code).toBe('USE_WAITLIST_DESK');
  expect(harness.db.tables.commander_notifications[0].status).toBe('failed');
});
