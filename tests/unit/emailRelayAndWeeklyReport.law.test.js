/**
 * LAW: Commander sends email through ONE sender (src/lib/commander/emailSender.js),
 * which hands the message to the World Hub's relay with a signed ticket when
 * this project has no email key of its own. And the weekly owner email reports
 * the last full Monday-to-Sunday week, never an empty one, never to nobody.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  mintRelayTicket, verifyRelayTicket, RELAY_PURPOSE_EMAIL, RELAY_PURPOSE_WEEKLY_REPORT,
} from '../../src/lib/relay/relayTicket.js';
import { emailTransport, sendCommanderEmail } from '../../src/lib/commander/emailSender.js';
import {
  lastFullWeek, weekHasActivity, collectOwnerEmails, buildWeeklyOwnerEmail,
} from '../../src/lib/commander/weeklyOwnerReport.js';

const root = path.resolve(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

describe('relay ticket', () => {
  it('pins one vector shared with the World Hub copy', () => {
    expect(mintRelayTicket('test-secret', RELAY_PURPOSE_EMAIL, '{"a":1}', 1800000000000))
      .toBe('r1.1800000000000.' + require('node:crypto').createHmac('sha256', 'test-secret')
        .update(`commander-email|1800000000000|${require('node:crypto').createHash('sha256').update('{"a":1}').digest('hex')}`).digest('hex'));
  });
  it('accepts its own ticket and refuses a changed body, purpose, secret or an old one', () => {
    const now = 1800000000000;
    const t = mintRelayTicket('s', RELAY_PURPOSE_EMAIL, 'body', now);
    expect(verifyRelayTicket(t, 's', RELAY_PURPOSE_EMAIL, 'body', now).ok).toBe(true);
    expect(verifyRelayTicket(t, 's', RELAY_PURPOSE_EMAIL, 'other', now).reason).toBe('bad_signature');
    expect(verifyRelayTicket(t, 's', RELAY_PURPOSE_WEEKLY_REPORT, 'body', now).reason).toBe('bad_signature');
    expect(verifyRelayTicket(t, 'x', RELAY_PURPOSE_EMAIL, 'body', now).reason).toBe('bad_signature');
    expect(verifyRelayTicket(t, 's', RELAY_PURPOSE_EMAIL, 'body', now + 6 * 60 * 1000).reason).toBe('expired');
    expect(verifyRelayTicket('garbage', 's', RELAY_PURPOSE_EMAIL, 'body', now).reason).toBe('malformed');
    expect(verifyRelayTicket(t, '', RELAY_PURPOSE_EMAIL, 'body', now).reason).toBe('no_secret');
  });
});

describe('email sender', () => {
  it('uses its own key when present, the relay otherwise, and says so when neither exists', () => {
    expect(emailTransport({ RESEND_API_KEY: 'k', SUPABASE_JWT_SECRET: 's' })).toBe('direct');
    expect(emailTransport({ SUPABASE_JWT_SECRET: 's' })).toBe('relay');
    expect(emailTransport({})).toBe(null);
  });
  it('hands the relay a signed payload the hub can verify', async () => {
    let seen = null;
    const fetchImpl = async (url, init) => { seen = { url, init }; return { ok: true, json: async () => ({ ok: true, id: 'e1' }) }; };
    const out = await sendCommanderEmail(
      { to: 'owner@example.com', subject: 'Hi', html: '<p>x</p>' },
      { env: { SUPABASE_JWT_SECRET: 'sec' }, fetchImpl },
    );
    expect(out).toMatchObject({ ok: true, id: 'e1', transport: 'relay' });
    expect(seen.url).toBe('https://smarter.poker/api/internal/commander-email');
    const body = JSON.parse(seen.init.body);
    expect(verifyRelayTicket(seen.init.headers['x-relay-ticket'], 'sec', RELAY_PURPOSE_EMAIL, body.payload).ok).toBe(true);
    expect(JSON.parse(body.payload).to).toEqual(['owner@example.com']);
  });
  it('never throws and never sends to a bad address', async () => {
    const boom = async () => { throw new Error('network down'); };
    expect((await sendCommanderEmail({ to: 'a@b.co', subject: 's', html: 'h' }, { env: { SUPABASE_JWT_SECRET: 's' }, fetchImpl: boom })).ok).toBe(false);
    expect((await sendCommanderEmail({ to: 'not-an-email', subject: 's', html: 'h' }, { env: { SUPABASE_JWT_SECRET: 's' }, fetchImpl: boom })).error).toBe('No Email Address Available');
    expect((await sendCommanderEmail({ to: 'a@b.co', subject: 's', html: 'h' }, { env: {} })).error).toBe('Email Provider Not Configured');
  });
  it('is the only file that talks to the email provider', () => {
    for (const f of ['pages/api/notifications/send.js', 'pages/api/schedule/broadcast.js', 'pages/api/onboarding/request.js', 'pages/api/notifications/eod-digest.js']) {
      const src = read(f);
      expect(src, f).not.toMatch(/api\.resend\.com/);
      expect(src, f).toMatch(/sendCommanderEmail\(/);
    }
  });
});

describe('weekly owner report', () => {
  it('reports the last full Monday-to-Sunday week', () => {
    expect(lastFullWeek('2026-12-07')).toEqual({ start: '2026-11-30', end: '2026-12-06', prevStart: '2026-11-23', prevEnd: '2026-11-29' });
    expect(lastFullWeek('2026-12-08').start).toBe('2026-11-30');
    expect(lastFullWeek('2026-12-13').start).toBe('2026-11-30');
    expect(lastFullWeek('2026-12-14').start).toBe('2026-12-07');
  });
  it('sends nothing for an empty week', () => {
    expect(weekHasActivity({ total_players: 0, table_hours: 0, tournaments_run: 0, revenue: 0 })).toBe(false);
    expect(weekHasActivity({ total_players: 1 })).toBe(true);
    expect(weekHasActivity(null)).toBe(false);
  });
  it('collects owner emails once each and drops junk', () => {
    expect(collectOwnerEmails(
      [{ email: 'Owner@Room.com', linked_user_id: 'u1' }, { email: null, user_id: 'u2' }],
      { u1: 'owner@room.com', u2: 'second@room.com' },
      ['extra@room.com', 'nope', { email: 'obj@room.com' }],
    )).toEqual(['owner@room.com', 'second@room.com', 'extra@room.com', 'obj@room.com']);
  });
  it('writes the numbers plainly and escapes the room name', () => {
    const out = buildWeeklyOwnerEmail({
      venueName: 'Aces <b>Room</b>',
      week: { start: '2026-11-30', end: '2026-12-06' },
      current: { revenue: 1250.5, total_players: 80, table_hours: 120.5, tournaments_run: 3, cash_players: 60, tournament_entries: 45,
        revenue_breakdown: { time_revenue: 900, membership_revenue: 100.5, tournament_fees: 250, tournament_prize_pools: 4000 } },
      prev: { revenue: 1000, total_players: 80, table_hours: 0, tournaments_run: 6 },
    });
    expect(out.subject).toMatch(/^Aces <b>Room<\/b>: Your Week \(Nov 30 - Dec 6, 2026\)$/);
    expect(out.html).not.toContain('<b>Room</b>');
    expect(out.html).toContain('$1,250.50');
    // Each figure against the week before, with the change (round 3, 2026-12-11).
    expect(out.text).toContain('House Revenue: $1,250.50 (Week Before: $1,000.00; Up $250.50 (+25%))');
    expect(out.text).toContain('Players: 80 (Week Before: 80; No Change)');
    expect(out.text).toContain('Table Hours: 120.5 (Week Before: 0; Up 120.5 (None Before))');
    expect(out.text).toContain('Tournaments Run: 3 (Week Before: 6; Down 3 (-50%))');
    expect(out.text).toContain('Cash Game Players: 60 (Week Before: 0; Up 60 (None Before))');
    expect(out.html).toContain('Week Before</td>');
  });
  it('the route refuses anything without a valid ticket and records each week once', () => {
    const src = read('pages/api/internal/weekly-owner-report.js');
    expect(src).toMatch(/verifyRelayTicket\(req\.headers\['x-relay-ticket'\], secret, RELAY_PURPOSE_WEEKLY_REPORT, payload\)/);
    expect(src).toMatch(/already_sent/);
    expect(src).toMatch(/no_activity/);
    expect(src).toMatch(/switched_off/);
  });
  it('every ticket call, a refused one too, leaves a record nobody has to catch in a log', () => {
    const src = read('pages/api/internal/weekly-owner-report.js');
    expect(src).toMatch(/export const CRON_JOB_NAME = '\/commander\/internal\/weekly-owner-report';/);
    expect(src).toMatch(/recordRun\(null, \{ startedAt, ok: false, error: `ticket refused: \$\{ticket\.reason\}` \}\)/);
    expect(src).toMatch(/from\('cron_execution_log'\)\.insert/);
  });
  it('a manager can send only their own room, and only through the manager guard', () => {
    const src = read('pages/api/internal/weekly-owner-report.js');
    expect(src).toMatch(/const staff = await guardManager\(req, res\);/);
    expect(src).toMatch(/\.eq\('id', staff\.venue_id\)/);
    expect(read('pages/commander/settings.js')).toContain('sendWeeklyReportNow,');
    expect(read('src/components/commander/settings/SettingsSecondarySections.jsx')).toMatch(/Send Last Week's Report Now/);
  });
});
