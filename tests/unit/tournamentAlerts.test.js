import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { dueAlerts, alertMessage, alertChannelsFromPreferences, runTournamentAlerts, levelRemainingSeconds } from '../../src/lib/commander/tournamentAlerts';
import { mintRelayTicket } from '../../src/lib/relay/relayTicket.js';

const NOW = Date.parse('2026-12-14T18:00:00Z');
const blinds = [
  { level: 1, small_blind: 100, big_blind: 200, duration: 20 },
  { level: 2, small_blind: 200, big_blind: 400, duration: 20 },
  { level: 3, small_blind: 300, big_blind: 600, duration: 20 },
];

// A tiny read/insert stand-in for the tables the sender touches.
function fakeDb(tables) {
  const inserts = [];
  const from = (name) => {
    const filters = [];
    const b = {
      select() { return b; }, order() { return b; }, limit() { return b; }, or() { return b; },
      is(c) { if (c === 'settings->>test_batch') filters.push((r) => !r.settings?.test_batch); return b; },
      eq(c, v) {
        const m = /^metadata->>(.+)$/.exec(c);
        filters.push((r) => String(m ? r.metadata?.[m[1]] : r[c]) === String(v)); return b;
      },
      in(c, v) { filters.push((r) => v.map(String).includes(String(r[c]))); return b; },
      not(c, op) { if (op === 'is') filters.push((r) => r[c] != null); return b; },
      insert(row) {
        if (row.id && (tables[name] || []).some((saved) => saved.id === row.id)) {
          return Promise.resolve({ error: { code: '23505', message: 'duplicate primary key' } });
        }
        inserts.push({ name, row }); (tables[name] = tables[name] || []).push(row);
        return Promise.resolve({ error: null });
      },
      then(ok, bad) { return Promise.resolve({ data: (tables[name] || []).filter((r) => filters.every((f) => f(r))), error: null }).then(ok, bad); },
    };
    return b;
  };
  return { from, inserts };
}

const event = (extra) => ({ id: 't1', venue_id: 7, name: 'Friday Deepstack', status: 'registration', scheduled_start: new Date(NOW + 30 * 60000).toISOString(),
  current_level: 0, blind_structure: blinds, late_registration_levels: 2, settings: {}, ...extra });
const entry = (id, player, extra = {}) => ({ id, tournament_id: 't1', player_id: player, status: 'registered', payment_method: null, cashier_staff_id: null, metadata: {}, ...extra });

describe('which reminders are due', () => {
  it('start soon: only inside the last 35 minutes before the start, and only before it starts', () => {
    expect(dueAlerts(event(), NOW)).toEqual([{ kind: 'start_soon', minutes: 30 }]);
    expect(dueAlerts(event({ scheduled_start: new Date(NOW + 50 * 60000).toISOString() }), NOW)).toEqual([]);
    expect(dueAlerts(event({ scheduled_start: new Date(NOW - 60000).toISOString() }), NOW)).toEqual([]);
    expect(dueAlerts(event({ status: 'running' }), NOW).some((a) => a.kind === 'start_soon')).toBe(false);
  });
  it('late registration closing: from the same countdown as the clock, only while it runs', () => {
    // Level 2 of 2 late-reg levels, 10 minutes left, clock running: closes in 10.
    const running = event({ status: 'running', current_level: 1, settings: { clock_state: { isRunning: true, levelStartedAt: new Date(NOW - 10 * 60000).toISOString(), pausedDuration: 0 } } });
    expect(levelRemainingSeconds(running, NOW)).toBe(600);
    expect(dueAlerts(running, NOW)).toEqual([{ kind: 'late_reg_closing', minutes: 10 }]);
    // Level 1: closes in 10 + 20 = 30 minutes, not yet.
    expect(dueAlerts({ ...running, current_level: 0 }, NOW)).toEqual([]);
    expect(dueAlerts({ ...running, late_reg_open: false }, NOW)).toEqual([]);
    // Paused clock: no countdown, no alert.
    expect(dueAlerts({ ...running, status: 'paused', settings: { clock_state: { isRunning: false, pausedAt: new Date(NOW).toISOString(), levelStartedAt: new Date(NOW - 10 * 60000).toISOString() } } }, NOW)).toEqual([]);
  });
  it('channels follow the room preferences: app and text on unless off, email off unless on', () => {
    expect(alertChannelsFromPreferences(null)).toEqual({ push: true, sms: true, email: false });
    expect(alertChannelsFromPreferences({ sms: false, email: true })).toEqual({ push: true, sms: false, email: true });
  });
  it('messages are plain and tell an unpaid player to check in at the cage', () => {
    expect(alertMessage('start_soon', { tournamentName: 'Friday', venueName: 'Test Room', minutes: 30, paid: false }).body)
      .toBe('Friday At Test Room Starts In About 30 Minutes. Show Your Check-In Code At The Cage To Pay And Get Seated.');
    expect(alertMessage('start_soon', { tournamentName: 'Friday', minutes: 30, paid: true }).body).toBe('Friday Starts In About 30 Minutes. See You At The Table.');
    expect(alertMessage('late_reg_closing', { tournamentName: 'Friday', minutes: 9 }).title).toBe('Late Registration Closing');
  });
});

describe('sending', () => {
  const senders = () => ({
    push: vi.fn(async () => ({ id: 'push-1' })),
    sms: vi.fn(async () => ({ success: true })),
    email: vi.fn(async () => ({ ok: true })),
  });
  const base = () => ({
    commander_tournaments: [event()],
    poker_venues: [{ id: 7, name: 'Test Room', source: 'manual' }],
    commander_tournament_entries: [
      entry('e1', 'p1', { metadata: { self_registered_at: '2026-12-14T10:00:00Z' } }),
      entry('e2', 'p2', { metadata: { alerts_off: true } }),
      entry('e3', 'p3', { payment_method: 'cash' }),
    ],
    commander_player_preferences: [{ venue_id: 7, player_id: 'p3', notification_preferences: { push: false, sms: true, email: true } }],
    profiles: [
      { id: 'p1', phone: '+13125550101', phone_verified: true, email: 'p1@example.com', email_verified: true },
      { id: 'p3', phone: '+13125550103', phone_verified: false, email: 'p3@example.com', email_verified: true },
    ],
    commander_notifications: [],
  });

  it('sends each reminder once, only on channels the player allows, to verified contacts only', async () => {
    const tables = base();
    const s = senders();
    const first = await runTournamentAlerts(fakeDb(tables), { senders: s, nowMs: NOW });
    expect(first).toMatchObject({ ok: true, checked: 1, sent: 2 });
    // p1: app + text (verified). p2 switched this event off. p3: push off, phone not verified, email on.
    expect(s.push).toHaveBeenCalledTimes(1);
    expect(s.push.mock.calls[0][0].externalUserIds).toEqual(['p1']);
    expect(s.sms).toHaveBeenCalledTimes(1);
    expect(s.sms.mock.calls[0][0]).toBe('+13125550101');
    expect(s.sms.mock.calls[0][1]).toMatch(/Reply STOP To Opt Out\.$/);
    expect(s.email).toHaveBeenCalledTimes(1);
    expect(s.email.mock.calls[0][0].to).toBe('p3@example.com');
    expect(tables.commander_notifications.map((n) => [n.player_id, n.metadata.sub_type])).toEqual([['p1', 'start_soon'], ['p3', 'start_soon']]);

    const again = await runTournamentAlerts(fakeDb(tables), { senders: s, nowMs: NOW + 5 * 60000 });
    expect(again.sent).toBe(0);
    expect(s.push).toHaveBeenCalledTimes(1);
  });

  it('late registration closing goes only to players who have not paid at the cage', async () => {
    const tables = base();
    tables.commander_tournaments = [event({ status: 'running', current_level: 1, settings: { clock_state: { isRunning: true, levelStartedAt: new Date(NOW - 10 * 60000).toISOString(), pausedDuration: 0 } } })];
    const s = senders();
    tables.commander_tournament_entries.push(entry('e4', 'p4', { metadata: { self_registered_at: 't', satellite_seat_awarded: true } }));
    const out = await runTournamentAlerts(fakeDb(tables), { senders: s, nowMs: NOW });
    expect(out.sent).toBe(1);
    expect(tables.commander_notifications[0]).toMatchObject({ player_id: 'p1', metadata: { sub_type: 'late_reg_closing' } });
  });

  it('overlapping runs claim a reminder once even when both read an empty history', async () => {
    const tables = base();
    const s = senders();
    const summaries = await Promise.all([
      runTournamentAlerts(fakeDb(tables), { senders: s, nowMs: NOW }),
      runTournamentAlerts(fakeDb(tables), { senders: s, nowMs: NOW }),
    ]);
    expect(tables.commander_notifications).toHaveLength(2);
    expect(s.push).toHaveBeenCalledTimes(1);
    expect(s.sms).toHaveBeenCalledTimes(1);
    expect(s.email).toHaveBeenCalledTimes(1);
    expect(summaries.reduce((n, result) => n + result.sent, 0)).toBe(2);
  });

  it('skips sandbox and practice rooms', async () => {
    const tables = base();
    tables.poker_venues = [{ id: 7, name: 'Sandbox', source: 'floor_sandbox_probe' }];
    const s = senders();
    expect(await runTournamentAlerts(fakeDb(tables), { senders: s, nowMs: NOW })).toMatchObject({ checked: 0, sent: 0 });
    expect(s.push).not.toHaveBeenCalled();
  });

  it('counts refused and throwing providers without repeating an ambiguous delivery', async () => {
    const tables = base();
    const s = senders();
    s.push.mockImplementation(() => { throw new Error('provider unavailable'); });
    s.sms.mockResolvedValue({ success: false });
    const result = await runTournamentAlerts(fakeDb(tables), { senders: s, nowMs: NOW });
    expect(result).toMatchObject({ sent: 2, failed: 2, email: 1, push: 0, sms: 0 });
    expect((await runTournamentAlerts(fakeDb(tables), { senders: s, nowMs: NOW })).sent).toBe(0);
    expect(s.push).toHaveBeenCalledTimes(1);
  });
});

describe('the job route: only the hub relay can run it', () => {
  const runMock = vi.fn();
  let route;
  beforeEach(async () => {
    vi.resetModules();
    vi.doMock('../../src/lib/supabaseServerClient', () => ({ createClient: () => ({ from: () => ({ insert: async () => ({ error: null }) }) }) }));
    vi.doMock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
    vi.doMock('../../src/lib/commander/tournamentAlerts', async (orig) => ({ ...(await orig()), runTournamentAlerts: (...a) => runMock(...a) }));
    vi.doMock('../../src/lib/commander/pushNotifications', () => ({ sendPushNotification: vi.fn() }));
    vi.doMock('../../src/lib/commander/twilio', () => ({ sendSMS: vi.fn() }));
    process.env.SUPABASE_JWT_SECRET = 'alerts-secret';
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.invalid';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'svc';
    route = (await import('../../pages/api/internal/tournament-alerts.js')).default;
    runMock.mockReset();
  });
  afterEach(() => { vi.doUnmock('../../src/lib/commander/tournamentAlerts'); });
  const post = async (ticket, payload = '') => {
    const res = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
    await route({ method: 'POST', headers: ticket ? { 'x-relay-ticket': ticket } : {}, body: { payload } }, res);
    return res;
  };
  it('refuses no ticket and a ticket for another purpose', async () => {
    expect((await post(null)).statusCode).toBe(401);
    expect((await post(mintRelayTicket('alerts-secret', 'commander-tournament-watch', ''))).statusCode).toBe(401);
    expect(runMock).not.toHaveBeenCalled();
  });
  it('runs with a valid ticket and reports a failed read as a failure', async () => {
    runMock.mockResolvedValueOnce({ ok: true, checked: 2, sent: 1 });
    expect((await post(mintRelayTicket('alerts-secret', 'commander-tournament-alerts', ''))).statusCode).toBe(200);
    runMock.mockResolvedValueOnce({ ok: false, error: 'entry read failed: x' });
    expect((await post(mintRelayTicket('alerts-secret', 'commander-tournament-alerts', ''))).statusCode).toBe(500);
  });
});
