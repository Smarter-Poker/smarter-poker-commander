/**
 * Waitlist arrivals (2026-12-23). "I'm Here" on the status page and texting
 * HERE both changed signup_method to 'checked_in', a value the database
 * refuses, so no web or app sign-up could check in. Real handlers over an
 * in-memory database that enforces the live CHECK constraints.
 */
import crypto from 'crypto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { harness, call } from './helpers/w2cHarness';
import { enforceChecks } from './helpers/enforceChecks';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: checkin, computeArrivalReliability } = await import('../../pages/api/waitlist/checkin.js');
const { default: smsReply } = await import('../../pages/api/waitlist/sms-reply.js');
const { default: entryRoute } = await import('../../pages/api/waitlist/[id].js');
const { signWaitlistSelfToken } = await import('../../src/lib/commander/auth');

const ID = '7d0f3f0e-6c1a-4a53-9a51-0f6f8a1c2b3d';
const IN_10_MIN = () => new Date(Date.now() + 10 * 60000).toISOString();
const row = () => harness.db.tables.commander_waitlist.find((r) => r.id === ID);
const seed = (entry = {}, venue = {}) => {
  harness.reset({
    commander_waitlist: [{
      id: ID, venue_id: 12, status: 'waiting', signup_method: 'web', player_name: 'Ada Lovelace', player_id: null,
      player_phone: '+15125550100', game_type: 'nlh', stakes: '1/3', position: 1, notes: null, checked_in_at: null,
      hold_expires_at: IN_10_MIN(), call_expires_at: null, arrival_extension_used: false, created_at: new Date().toISOString(), ...entry,
    }],
    poker_venues: [{ id: 12, name: 'Room Twelve', latitude: 38.1292, longitude: -85.782, ...venue }],
    commander_venue_settings: [{ venue_id: 12, desk_customization: {} }],
  });
  enforceChecks(harness.db);
};

const TOKEN = 'twilio-test-token';
const saved = process.env.TWILIO_AUTH_TOKEN;
beforeEach(() => { process.env.TWILIO_AUTH_TOKEN = TOKEN; vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => {
  if (saved === undefined) delete process.env.TWILIO_AUTH_TOKEN; else process.env.TWILIO_AUTH_TOKEN = saved;
  vi.restoreAllMocks();
});

const imHere = () => call(checkin, { method: 'POST', body: { waitlist_id: ID, venue_id: 12, action: 'checkin', k: signWaitlistSelfToken(ID), latitude: 38.1292, longitude: -85.782 } });
const text = (Body) => {
  const body = { From: '+15125550100', Body };
  const url = 'https://commander.smarter.poker/api/commander/waitlist/sms-reply';
  const signed = url + Object.keys(body).sort().reduce((acc, k) => acc + k + body[k], '');
  return call(smsReply, {
    method: 'POST', body,
    headers: { host: 'commander.smarter.poker', 'x-forwarded-proto': 'https', 'x-twilio-signature': crypto.createHmac('sha1', TOKEN).update(signed).digest('base64') },
  });
};

describe.each(['web', 'app', 'phone', 'walk_in'])('a %s sign-up can say they have arrived', (signup_method) => {
  it('from the status page', async () => {
    seed({ signup_method });
    const res = await imHere();
    expect(res.statusCode).toBe(200);
    expect(row()).toMatchObject({ signup_method, notes: '[Checked In: GPS 0m]' });
    expect(row().checked_in_at).toBeTruthy();
  });

  it('by text', async () => {
    seed({ signup_method });
    const res = await text('HERE');
    expect(res.statusCode).toBe(200);
    expect(row()).toMatchObject({ signup_method, notes: '[Checked In: SMS]' });
    expect(row().checked_in_at).toBeTruthy();
  });
});

it.each(['5125550100', '(512) 555-0100', '512-555-0100'])('finds the player whose number is on file as %s', async (player_phone) => {
  seed({ player_phone });
  await text('HERE');
  expect(row().checked_in_at).toBeTruthy();
});

describe('texting 15', () => {
  it('moves the hold the reply says it moved, once', async () => {
    const hold = IN_10_MIN();
    seed({ hold_expires_at: hold });
    const res = await text('15');
    expect(res.body.message).toMatch(/^Extended/);
    expect(Date.parse(row().hold_expires_at) - Date.parse(hold)).toBe(15 * 60000);
    expect(row().arrival_extension_used).toBe(true);
    expect((await text('15')).body.message).toMatch(/Already Applied/);
  });

  it('never claims to extend a hold that does not exist', async () => {
    seed({ signup_method: 'walk_in', hold_expires_at: null });
    const res = await text('15');
    expect(res.body.message).toMatch(/Nothing To Extend/);
    expect(row().notes).toBeNull();
  });

  it('tells a player whose hold ran out to see the desk', async () => {
    seed({ hold_expires_at: new Date(Date.now() - 60000).toISOString() });
    expect((await text('HERE')).body.message).toMatch(/See The Desk/);
    expect(row().checked_in_at).toBeNull();
  });
});

describe('the status page offers GPS check-in only where it can work', () => {
  const read = (headers = { 'x-waitlist-key': signWaitlistSelfToken(ID) }) => call(entryRoute, { query: { id: ID }, headers });

  it('says whether the room has coordinates', async () => {
    seed();
    expect((await read()).body.data.gps_checkin_available).toBe(true);
    seed({}, { latitude: null, longitude: null });
    expect((await read()).body.data.gps_checkin_available).toBe(false);
  });

  it('accepts the older coordinate columns, and says nothing to a stranger', async () => {
    seed({}, { latitude: null, longitude: null, lat: 38.1, lng: -85.7 });
    expect((await read()).body.data.gps_checkin_available).toBe(true);
    expect((await read({})).body.data).not.toHaveProperty('gps_checkin_available');
  });
});

describe('arrival reliability', () => {
  it("counts the stored no-show status, 'passed'", () => {
    const history = [{ status: 'seated' }, { status: 'passed' }, { status: 'passed' }, { status: 'removed' }];
    expect(computeArrivalReliability(history)).toMatchObject({ no_show_count: 2, total_resolved: 3, show_rate_pct: 33, badge: 'caution', cancelled_count: 1 });
  });
});
