/**
 * Phase 5: Responsible Gaming auto-suppression and automated member texts.
 * src/lib/commander/rgSuppression.js, src/lib/commander/memberMessages.js,
 * pages/api/internal/member-messages.js, pages/api/memberships/member-messages.js.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import {
  evaluateRgSuppression, checkRgSuppression, isActiveVoluntaryLimit,
  stripRewardsEncouragement, stripLadderEncouragement,
} from '../../src/lib/commander/rgSuppression';
import {
  normalizeMemberMessageSettings, readMemberMessageSettings, isQuietHour, localHour, expiryStage,
  messagesDueForMember, buildMemberMessageBody, runRoomMemberMessages, DEFAULT_MEMBER_MESSAGE_SETTINGS,
} from '../../src/lib/commander/memberMessages';
import { mintRelayTicket } from '../../src/lib/relay/relayTicket';

const root = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const MEMBER_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';

/**
 * Chainable Supabase double. `tables[name]` is either rows (array) or a
 * function (state) -> { data, error }. Every filter is recorded on state.
 */
function fakeDb({ tables = {}, rpc = {} } = {}) {
  const calls = { rpc: [], updates: [] };
  const builder = (name) => {
    const state = { name, filters: [], update: null };
    const resolve = () => {
      const t = tables[name];
      if (typeof t === 'function') return t(state);
      return { data: t ?? [], error: null };
    };
    const b = {
      select: () => b, eq: (c, v) => { state.filters.push(['eq', c, v]); return b; },
      in: (c, v) => { state.filters.push(['in', c, v]); return b; }, is: () => b, or: () => b, not: () => b,
      gte: () => b, lte: () => b, gt: () => b, order: () => b, limit: () => b,
      update: (v) => { state.update = v; calls.updates.push({ name, v }); return b; },
      maybeSingle: async () => {
        const r = resolve();
        return { data: Array.isArray(r.data) ? r.data[0] || null : r.data, error: r.error || null };
      },
      then: (ok, bad) => Promise.resolve(resolve()).then(ok, bad),
    };
    return b;
  };
  return {
    calls,
    from: builder,
    rpc: async (fn, args) => {
      calls.rpc.push([fn, args]);
      const h = rpc[fn];
      return typeof h === 'function' ? h(args) : h || { data: null, error: null };
    },
  };
}

const cleanMember = { id: MEMBER_ID, venue_id: 7, user_id: USER_ID, membership_status: 'active', notes: '' };

describe('Responsible Gaming verdict', () => {
  it('suppresses statuses, note tags, exclusions, cool-offs and voluntary limits', () => {
    expect(evaluateRgSuppression({ member: cleanMember }).suppressed).toBe(false);
    for (const status of ['suspended', 'banned', 'self_excluded', 'excluded']) {
      expect(evaluateRgSuppression({ member: { ...cleanMember, membership_status: status } })).toEqual({ suppressed: true, reason: 'member_status' });
    }
    expect(evaluateRgSuppression({ member: { ...cleanMember, notes: '[SELF_EXCLUSION:type=cooling_off;until=permanent]' } }).suppressed).toBe(true);
    expect(evaluateRgSuppression({ member: cleanMember, exclusion: { excluded: true, exclusion_type: 'cooling_off' } }).reason).toBe('cool_off');
    expect(evaluateRgSuppression({ member: cleanMember, exclusion: { excluded: false, unavailable: true } }).suppressed).toBe(true);
    expect(evaluateRgSuppression({ member: cleanMember, limitRows: [{ enabled: true, time_limit_hours: 4 }] }).reason).toBe('voluntary_limit');
    expect(evaluateRgSuppression({ member: cleanMember, limitRows: [{ enabled: false, daily_limit: 100 }] }).suppressed).toBe(false);
    expect(evaluateRgSuppression({ failed: true }).suppressed).toBe(true);
    expect(evaluateRgSuppression({ member: null }).suppressed).toBe(true);
  });

  it('a limit row counts only when enabled with a limit or a cool-off', () => {
    expect(isActiveVoluntaryLimit({ enabled: true, daily_limit: 0, weekly_limit: null })).toBe(false);
    expect(isActiveVoluntaryLimit({ cooling_off_enabled: true })).toBe(true);
    expect(isActiveVoluntaryLimit({ loss_limit: 50 })).toBe(true);
  });

  it('reads the database and fails closed on any read error', async () => {
    const ok = fakeDb({ tables: { commander_members: [cleanMember], commander_self_exclusions: [], commander_spending_limits: [] } });
    expect((await checkRgSuppression(ok, { venueId: 7, memberId: MEMBER_ID })).suppressed).toBe(false);

    const limited = fakeDb({ tables: { commander_members: [cleanMember], commander_self_exclusions: [], commander_spending_limits: [{ enabled: true, session_limit: 200 }] } });
    expect(await checkRgSuppression(limited, { venueId: 7, memberId: MEMBER_ID })).toEqual({ suppressed: true, reason: 'voluntary_limit' });

    const excluded = fakeDb({ tables: {
      commander_members: [cleanMember],
      commander_self_exclusions: [{ id: 'x', player_id: USER_ID, venue_id: 7, scope: 'venue', exclusion_type: 'cooling_off', exclusion_status: 'active' }],
      commander_spending_limits: [],
    } });
    expect((await checkRgSuppression(excluded, { venueId: 7, memberId: MEMBER_ID })).suppressed).toBe(true);

    const broken = fakeDb({ tables: { commander_members: [cleanMember], commander_self_exclusions: [], commander_spending_limits: () => ({ data: null, error: { code: '500' } }) } });
    expect(await checkRgSuppression(broken, { venueId: 7, memberId: MEMBER_ID })).toEqual({ suppressed: true, reason: 'check_unavailable' });

    const memberDown = fakeDb({ tables: { commander_members: () => ({ data: null, error: { code: 'x' } }) } });
    expect((await checkRgSuppression(memberDown, { venueId: 7, memberId: MEMBER_ID })).suppressed).toBe(true);
    expect((await checkRgSuppression(null, { venueId: 7, memberId: MEMBER_ID })).suppressed).toBe(true);
  });

  it('strips every nudge and keeps the member record', () => {
    const r = stripRewardsEncouragement({ tier: 'Gold', points: 900, next_tier: 'Platinum', next_tier_label: 'Platinum', points_to_next: 100, hours_to_next: 1, promo_multiplier: 2, promo_multiplier_label: 'Double', recent_tier_up: { id: 'e' } });
    expect(r).toMatchObject({ tier: 'Gold', points: 900, next_tier: null, points_to_next: 0, hours_to_next: 0, promo_multiplier: 1, encouragement_suppressed: true });
    expect(r.recent_tier_up).toBeUndefined();
    const l = stripLadderEncouragement({ tiers: [{ tier: 'Gold' }], promo_multiplier: 2, bonus_windows: [{}], streak_bonus: 5, season_reset: { days_left: 2 } });
    expect(l).toMatchObject({ tiers: [{ tier: 'Gold' }], promo_multiplier: 1, bonus_windows: [], streak_bonus: 0, season_reset: null });
  });

  it('is applied on Kiosk, check-in, Check My Rewards and the player portal; the TV ladder has no member', () => {
    for (const f of ['pages/api/kiosk/account.js', 'pages/api/checkin/self.js', 'pages/api/memberships/public-rewards.js', 'pages/api/player/my-promos-comps.js']) {
      const src = read(f);
      expect(src, f).toMatch(/checkRgSuppression\(/);
      expect(src, f).toMatch(/stripRewardsEncouragement\(/);
    }
    expect(read('pages/api/memberships/public-rewards.js')).toMatch(/stripLadderEncouragement\(ladder\)/);
    expect(read('pages/commander/rewards/[venueId].js')).toMatch(/encouragement_suppressed/);
    expect(read('pages/api/displays/takeover.js')).not.toMatch(/commander_member_play_rewards/);
  });
});

describe('member text rules', () => {
  it('settings default off and validate ranges', () => {
    expect(readMemberMessageSettings(null)).toEqual({ ...DEFAULT_MEMBER_MESSAGE_SETTINGS });
    expect(readMemberMessageSettings({ tc_config: { member_messages: { enabled: true } } }).enabled).toBe(true);
    expect(normalizeMemberMessageSettings({ near_tier_hours: 20 }).error).toMatch(/0\.5 To 10/);
    expect(normalizeMemberMessageSettings({ quiet_start: 25 }).error).toMatch(/Quiet/);
    expect(normalizeMemberMessageSettings({ cooldown_hours: 0 }).error).toMatch(/Cooldown/);
    expect(normalizeMemberMessageSettings({ enabled: 'yes' }).value.enabled).toBe(false);
  });

  it('quiet hours wrap midnight and an unknown hour is quiet', () => {
    expect(isQuietHour(22, 21, 10)).toBe(true);
    expect(isQuietHour(9, 21, 10)).toBe(true);
    expect(isQuietHour(10, 21, 10)).toBe(false);
    expect(isQuietHour(15, 13, 14)).toBe(false);
    expect(isQuietHour(13, 13, 14)).toBe(true);
    expect(isQuietHour(3, 5, 5)).toBe(false);
    expect(isQuietHour(null, 21, 10)).toBe(true);
    expect(localHour('America/Chicago', Date.parse('2026-12-14T18:00:00Z'))).toBe(12);
  });

  it('expiry stages: 7, 3, 1 days and grace', () => {
    const now = Date.parse('2026-12-14T18:00:00Z');
    const at = (days) => new Date(now + days * 86400000).toISOString();
    expect(expiryStage(at(8), 0, now)).toBe(null);
    expect(expiryStage(at(6.5), 0, now)).toBe('expiry_7');
    expect(expiryStage(at(2), 0, now)).toBe('expiry_3');
    expect(expiryStage(at(0.5), 0, now)).toBe('expiry_1');
    expect(expiryStage(at(-0.5), 24, now)).toBe('expiry_grace');
    expect(expiryStage(at(-0.5), 0, now)).toBe(null);
    expect(expiryStage(at(-2), 24, now)).toBe(null);
  });

  it('orders what is due, most urgent first, with renewal-aware keys', () => {
    const now = Date.parse('2026-12-14T18:00:00Z');
    const member = { membership_tier: 'monthly', membership_status: 'active', membership_expires: new Date(now + 2 * 86400000).toISOString() };
    const due = messagesDueForMember({
      member, settings: DEFAULT_MEMBER_MESSAGE_SETTINGS, nowMs: now,
      earned: { configured: true, enabled: true, next_tier: 'Gold', next_tier_label: 'Gold', hours_to_next: 1.5, cadence_bucket: '2026' },
      tierEvents: [{ id: 'ev1', new_tier_label: 'Silver', created_at: new Date(now - 3600000).toISOString() }],
    });
    expect(due.map((d) => d.kind)).toEqual(['tier_up', 'expiry_3', 'almost_next_tier']);
    expect(due[1].key).toBe(`expiry_3:${member.membership_expires}`);
    expect(due[2].key).toBe('almost_next_tier:Gold:2026');
    const far = messagesDueForMember({ member: {}, settings: DEFAULT_MEMBER_MESSAGE_SETTINGS, nowMs: now, earned: { next_tier: 'Gold', hours_to_next: 5 } });
    expect(far).toEqual([]);
    const stale = messagesDueForMember({ member: {}, settings: DEFAULT_MEMBER_MESSAGE_SETTINGS, nowMs: now, tierEvents: [{ id: 'old', created_at: new Date(now - 5 * 86400000).toISOString() }] });
    expect(stale).toEqual([]);
  });

  it('texts are short, plain and carry the STOP line', () => {
    const emoji = /\p{Extended_Pictographic}/u;
    for (const kind of ['almost_next_tier', 'tier_up', 'expiry_7', 'expiry_3', 'expiry_1', 'expiry_grace']) {
      const body = buildMemberMessageBody(kind, { venueName: 'The Lodge'.repeat(10), tierLabel: 'Gold', nextTierLabel: 'Platinum', hoursToNext: 1.2, planName: 'Monthly', expiresAt: '2026-12-20T06:00:00Z', graceHours: 48 });
      expect(body.length).toBeGreaterThan(20);
      expect(body.length).toBeLessThanOrEqual(320);
      expect(body).toMatch(/Reply STOP To Opt Out\.$/);
      expect(emoji.test(body)).toBe(false);
    }
    expect(buildMemberMessageBody('almost_next_tier', { venueName: 'Lodge', nextTierLabel: 'Gold', hoursToNext: 1.2 })).toBe('Lodge: you are about 1.5 hours of play from Gold. Reply STOP To Opt Out.');
  });
});

describe('room run', () => {
  const venue = { id: 7, name: 'Lodge', timezone: 'America/Chicago' };
  const noon = Date.parse('2026-12-14T18:00:00Z'); // 12:00 Chicago
  const on = (extra = {}) => ({ desk_customization: { tc_config: { member_messages: { enabled: true, ...extra } } } });
  const expiring = { ...cleanMember, first_name: 'Ann', phone: '3125550100', membership_tier: 'monthly', membership_expires: new Date(noon + 2 * 86400000).toISOString() };

  const roomDb = ({ member = expiring, limits = [], claim } = {}) => fakeDb({
    tables: {
      commander_table_sessions: [],
      commander_members: (s) => ({ data: [member], error: null }),
      commander_membership_plans: [{ tier: 'monthly', name: 'Monthly' }],
      commander_self_exclusions: [],
      commander_spending_limits: limits,
      commander_player_preferences: [],
      commander_member_message_log: [],
    },
    rpc: { commander_member_message_claim: claim || (() => ({ data: { claimed: true, id: 'log1' }, error: null })) },
  });

  it('does nothing when switched off or in quiet hours', async () => {
    const send = vi.fn();
    expect((await runRoomMemberMessages(roomDb(), { venue, settingsRow: {}, nowMs: noon, send })).skipped_room).toBe('switched_off');
    const night = Date.parse('2026-12-15T04:00:00Z'); // 22:00 Chicago
    expect((await runRoomMemberMessages(roomDb(), { venue, settingsRow: on(), nowMs: night, send })).skipped_room).toBe('quiet_hours');
    expect(send).not.toHaveBeenCalled();
  });

  it('sends the expiry reminder once claimed and records the result', async () => {
    const send = vi.fn(async () => ({ sent: true }));
    const db = roomDb();
    const r = await runRoomMemberMessages(db, { venue, settingsRow: on({ tier_up: false, almost_next_tier: false }), nowMs: noon, send });
    expect(r.sent).toBe(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toMatchObject({ venueId: 7, phone: '3125550100', userId: USER_ID });
    expect(send.mock.calls[0][0].body).toMatch(/^Lodge: your Monthly plan ends Dec 16\./);
    const claim = db.calls.rpc.find(([fn]) => fn === 'commander_member_message_claim')[1];
    expect(claim).toMatchObject({ p_kind: 'expiry_3', p_cooldown_hours: 24 });
    expect(db.calls.updates.find((u) => u.name === 'commander_member_message_log').v.status).toBe('sent');
  });

  it('never texts a suppressed member', async () => {
    const send = vi.fn(async () => ({ sent: true }));
    const r = await runRoomMemberMessages(roomDb({ limits: [{ enabled: true, daily_limit: 300 }] }), { venue, settingsRow: on(), nowMs: noon, send });
    expect(send).not.toHaveBeenCalled();
    expect(r.skipped.rg_suppressed).toBe(1);
    const r2 = await runRoomMemberMessages(roomDb({ member: { ...expiring, membership_status: 'active', notes: '[SELF_EXCLUSION:type=self_exclusion;until=permanent]' } }), { venue, settingsRow: on(), nowMs: noon, send });
    expect(r2.skipped.rg_suppressed).toBe(1);
    expect(send).not.toHaveBeenCalled();
  });

  it('respects the cooldown claim and marks passing failures for retry', async () => {
    const send = vi.fn(async () => ({ sent: false, reason: 'sms_network_error' }));
    const cooled = await runRoomMemberMessages(roomDb({ claim: () => ({ data: { claimed: false, reason: 'cooldown' }, error: null }) }), { venue, settingsRow: on(), nowMs: noon, send });
    expect(cooled.skipped.cooldown).toBe(1);
    expect(send).not.toHaveBeenCalled();
    const db = roomDb();
    await runRoomMemberMessages(db, { venue, settingsRow: on(), nowMs: noon, send });
    expect(db.calls.updates.find((u) => u.name === 'commander_member_message_log').v.status).toBe('retry');
    const noPhone = await runRoomMemberMessages(roomDb({ member: { ...expiring, phone: '' } }), { venue, settingsRow: on(), nowMs: noon, send });
    expect(noPhone.skipped.no_phone).toBe(1);
  });

  it('dry run claims and sends nothing', async () => {
    const send = vi.fn();
    const db = roomDb();
    const r = await runRoomMemberMessages(db, { venue, settingsRow: on(), nowMs: noon, send, dry: true });
    expect(r.skipped.due_expiry_3).toBe(1);
    expect(db.calls.rpc.some(([fn]) => fn === 'commander_member_message_claim')).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });
});

describe('internal route and settings route', () => {
  beforeEach(() => { vi.resetModules(); });

  it('the internal route refuses a call without a valid relay ticket', async () => {
    process.env.SUPABASE_JWT_SECRET = 'test-secret';
    const { default: handler } = await import('../../pages/api/internal/member-messages.js');
    const res = { statusCode: 0, headers: {}, body: null, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
    await handler({ method: 'POST', headers: {}, body: { payload: '' }, socket: {} }, res);
    expect(res.statusCode).toBe(401);
    const wrongPurpose = mintRelayTicket('test-secret', 'commander-floor-call-alerts', '');
    const res2 = { ...res, statusCode: 0 };
    await handler({ method: 'POST', headers: { 'x-relay-ticket': wrongPurpose }, body: { payload: '' }, socket: {} }, res2);
    expect(res2.statusCode).toBe(401);
  });

  it('settings writes are manager-only, venue-scoped and use the optimistic desk write', () => {
    const src = read('pages/api/memberships/member-messages.js');
    expect(src).toMatch(/guardStaff\(req, res\)/);
    expect(src).toMatch(/denyCrossVenue\(/);
    expect(src).toMatch(/denyUnlessRole\(res, staff, MANAGER_ROLES/);
    expect(src).toMatch(/patchDeskKeyIfUnchanged/);
    expect(src).toMatch(/'private, no-store'/);
    const internal = read('pages/api/internal/member-messages.js');
    expect(internal).toMatch(/RELAY_PURPOSE_MEMBER_MESSAGES/);
    expect(read('vercel.json')).not.toMatch(/member-messages/);
  });

  it('the Membership Plans page shows the settings to managers with Satin controls', () => {
    expect(read('pages/commander/membership-plans.js')).toMatch(/<MemberMessagesSettings venueId=\{venueId\} \/>/);
    const ui = read('src/components/commander/members/MemberMessagesSettings.jsx');
    expect(ui).toMatch(/SatinChip/);
    expect(ui).toMatch(/SatinButton/);
    expect(ui).not.toMatch(/memberMessages'/);
  });
});
