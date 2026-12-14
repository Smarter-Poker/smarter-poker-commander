/**
 * QA wave 2, agent F (2026-12-07): staff, settings, role access, audit trail,
 * dealers, marketplace. Each block pins one fix from the wave-2 list.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import {
  MANAGER_ROLES, SUPERVISOR_ROLES, WAITLIST_ROLES, INCIDENT_ROLES,
  TIME_BILLING_VIEW_ROLES, HIGH_HAND_VIEW_ROLES, hasRole,
} from '../../src/lib/commander/roleGuard';
import {
  effectiveVenueSettings, normalizeGameRateOverrides, timeRateFor, renderSmsTemplate,
} from '../../src/lib/commander/venueSettings';
import { rolesFor } from '../../src/lib/commander/promotionRoles';
import { resolveFloorCallReason, cleanFloorCallCategories } from '../../src/lib/commander/floorCallCategories';
import { planSeatCallNotifications, planTimeoutSms } from '../../src/lib/commander/seatCallNotify';
import { displayPlayerName, displayRefreshMs } from '../../src/lib/commander/displayPrivacy';
import { pickIncomingDealer } from '../../src/lib/commander/dealerString';
import { isSettableStaffPin, isEnterableStaffPin, STAFF_PIN_ENTRY_MESSAGE } from '../../src/lib/commander/staffPinRules';
import { buildStaffActivityRow } from '../../src/lib/commander/staffAudit';
import { isSeedListing, SEED_DEALER_LISTING_IDS, SEED_EQUIPMENT_LISTING_IDS } from '../../src/lib/commander/marketplaceSeed';
import { deskPatch } from './helpers/cmdRpcHarness';

const read = (p) => fs.readFileSync(p, 'utf8');

describe('D-3 club logo', () => {
  it('only owner, manager and floor supervisors may replace or remove it', () => {
    const src = read('pages/api/settings/logo.js');
    expect(src).toMatch(/denyUnlessRole\(res, staff, SUPERVISOR_ROLES, 'Changing The Club Logo'\)/);
    expect(src).not.toMatch(/guardWriteStaff/);
    for (const r of ['brush', 'cashier', 'dealer', 'security']) expect(hasRole({ role: r }, SUPERVISOR_ROLES)).toBe(false);
    expect(hasRole({ role: 'floor' }, SUPERVISOR_ROLES)).toBe(true);
  });
});

describe('D-4 reads match the screens', () => {
  it('role sets follow ROLE_ROUTE_ACCESS', () => {
    expect(hasRole({ role: 'dealer' }, INCIDENT_ROLES)).toBe(false);
    expect(hasRole({ role: 'cashier' }, INCIDENT_ROLES)).toBe(false);
    expect(hasRole({ role: 'security' }, INCIDENT_ROLES)).toBe(true);
    expect(hasRole({ role: 'dealer' }, TIME_BILLING_VIEW_ROLES)).toBe(false);
    expect(hasRole({ role: 'cashier' }, TIME_BILLING_VIEW_ROLES)).toBe(true);
    expect(hasRole({ role: 'dealer' }, HIGH_HAND_VIEW_ROLES)).toBe(false);
    expect(hasRole({ role: 'cashier' }, MANAGER_ROLES)).toBe(false);
  });
  it('each route checks its role set', () => {
    expect(read('pages/api/incidents.js')).toMatch(/denyUnlessRole\(res, staff, INCIDENT_ROLES/);
    expect(read('pages/api/incidents/[id].js')).toMatch(/denyUnlessRole\(res, staff, INCIDENT_ROLES/);
    expect(read('pages/api/shift-handoff.js')).toMatch(/denyUnlessRole\(res, _g, SUPERVISOR_ROLES, 'Shift Handoff'\)/);
    expect(read('pages/api/time-billing/sessions/index.js')).toMatch(/denyUnlessRole\(res, staff, TIME_BILLING_VIEW_ROLES/);
    // Since 2026-12-11 the high-hand routes read the same lists from promotionRoles.js.
    expect(read('pages/api/high-hands/index.js')).toMatch(/denyUnlessRole\(res, _g, rolesFor\('highhand\.view'\)/);
    expect(read('pages/api/high-hands/[id].js')).toMatch(/rolesFor\('highhand\.edit'\), 'Changing A High Hand'/);
    expect(rolesFor('highhand.view')).toEqual(HIGH_HAND_VIEW_ROLES);
    expect(rolesFor('highhand.edit')).toEqual(SUPERVISOR_ROLES);
    expect(read('pages/api/ai/churn-prediction.js')).toMatch(/denyUnlessRole\(res, staff, MANAGER_ROLES, 'Churn Prediction'\)/);
  });
});

// ── Settings handler with a fake database ──
const db = { row: null, upserts: [] };
function q(table) {
  const chain = {
    select() { return chain; }, eq() { return chain; }, in() { return chain; },
    upsert(row) { db.upserts.push(row); db.row = { ...(db.row || {}), ...row }; return chain; },
    update() { return chain; },
    async maybeSingle() {
      if (table === 'commander_venue_settings') return { data: db.row, error: null };
      if (table === 'poker_venues') return { data: { id: 3705, name: 'Room' }, error: null };
      return { data: null, error: null };
    },
    insert() { return chain; },
  };
  return chain;
}
let currentStaff = null;
// desk_customization keys are written through fn_commander_desk_patch since
// 2026-12-10 (lane CMD-RPC); the stand-in patches db.row as the database would.
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => ({
  from: q,
  rpc: async (fn, args) => (fn === 'fn_commander_desk_patch'
    ? { data: deskPatch({ tables: { commander_venue_settings: [db.row] } }, args), error: null }
    : { data: null, error: null }),
}) }));
vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: async () => currentStaff,
  guardManager: async (req, res) => {
    if (['owner', 'manager', 'admin'].includes(currentStaff?.role)) return currentStaff;
    res.status(403).json({ success: false, error: 'Manager Required' });
    return null;
  },
}));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: async () => null, logAudit: async () => null, AuditActions: { SETTINGS_UPDATE: {} } }));

function mockRes() {
  return {
    statusCode: 200, body: null, headers: {},
    setHeader(k, v) { this.headers[k] = v; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  };
}

const VAULT_ROW = {
  venue_id: 3705,
  room_open: true,
  call_timeout_minutes: 5,
  desk_customization: {
    headerColor: '#1981EC',
    gameTypes: ['NLH 1/3'],
    tc_config: { vault_state: { cash: 5000 }, player_boxes: [{ balance: 1000 }], jackpot_pools: { entries: [] } },
  },
};

describe('D-4 settings GET by role, A9/A11 interest list', () => {
  beforeEach(() => { db.row = JSON.parse(JSON.stringify(VAULT_ROW)); db.upserts = []; });

  it('a dealer gets the room settings without vault, player boxes or jackpot ledger', async () => {
    const { default: handler } = await import('../../pages/api/settings.js');
    currentStaff = { id: 's1', venue_id: 3705, role: 'dealer' };
    const res = mockRes();
    await handler({ method: 'GET', headers: {}, query: {} }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.call_timeout_minutes).toBe(5);
    expect(res.body.data.player_boxes).toBeUndefined();
    expect(res.body.data.jackpot_pools).toBeUndefined();
    expect(res.body.data.desk_customization.tc_config).toBeUndefined();
    expect(res.body.data.desk_customization.gameTypes).toEqual(['NLH 1/3']);
  });

  it('a manager still gets everything', async () => {
    const { default: handler } = await import('../../pages/api/settings.js');
    currentStaff = { id: 's2', venue_id: 3705, role: 'manager' };
    const res = mockRes();
    await handler({ method: 'GET', headers: {}, query: {} }, res);
    expect(res.body.data.player_boxes).toEqual([{ balance: 1000 }]);
    expect(res.body.data.desk_customization.tc_config.vault_state).toEqual({ cash: 5000 });
  });

  it('floor may change the interest list and nothing else', async () => {
    const { default: handler } = await import('../../pages/api/settings.js');
    currentStaff = { id: 's3', venue_id: 3705, role: 'floor' };
    const res = mockRes();
    await handler({ method: 'PUT', headers: {}, body: { desk_customization: { gameTypes: ['NLH 1/3', 'PLO 1/2'], headerColor: '#EF4444' } } }, res);
    expect(res.statusCode).toBe(200);
    const saved = db.row.desk_customization;
    expect(db.upserts.at(-1).desk_customization).toBeUndefined();
    expect(saved.gameTypes).toEqual(['NLH 1/3', 'PLO 1/2']);
    expect(saved.headerColor).toBe('#1981EC');
    expect(saved.tc_config.vault_state).toEqual({ cash: 5000 });
  });

  it('rejects oversized floor submissions without dropping games or truncating a label', async () => {
    const { default: handler } = await import('../../pages/api/settings.js');
    currentStaff = { id: 's3', venue_id: 3705, role: 'floor' };
    const games = Array.from({ length: 60 }, (_, i) => `GAME ${i + 1}/2`);
    games[0] = 'A'.repeat(60);
    const save = async gameTypes => {
      const res = mockRes();
      await handler({ method: 'PUT', headers: {}, body: { desk_customization: { gameTypes } } }, res);
      return res;
    };
    expect((await save(games)).statusCode).toBe(200);
    for (const invalid of [[...games, 'EXTRA 1/2'], ['A'.repeat(61)]]) {
      const res = await save(invalid);
      expect(res.statusCode).toBe(400);
      expect(res.body.success).toBe(false);
      expect(db.row.desk_customization.gameTypes).toEqual(games);
    }
  });

  it('floor still may not change any other setting, and a dealer not even the list', async () => {
    const { default: handler } = await import('../../pages/api/settings.js');
    currentStaff = { id: 's3', venue_id: 3705, role: 'floor' };
    let res = mockRes();
    await handler({ method: 'PUT', headers: {}, body: { max_tables: 99 } }, res);
    expect(res.statusCode).toBe(403);
    currentStaff = { id: 's4', venue_id: 3705, role: 'dealer' };
    res = mockRes();
    await handler({ method: 'PUT', headers: {}, body: { desk_customization: { gameTypes: ['X 1/2'] } } }, res);
    expect(res.statusCode).toBe(403);
  });

  it('D-16: overrides sent as an object save as a list', async () => {
    const { default: handler } = await import('../../pages/api/settings.js');
    currentStaff = { id: 's2', venue_id: 3705, role: 'manager' };
    const res = mockRes();
    await handler({ method: 'PUT', headers: {}, body: { game_rate_overrides: { 'PLO 2/5': { time_rate: 15, comp_rate: 2 } } } }, res);
    expect(res.statusCode).toBe(200);
    const saved = db.row.desk_customization.tc_config.game_rate_overrides;
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ game: 'PLO', stakes: '2/5', time_rate: 15, comp_rate: 2 });
  });
});

describe('A9 / A14 game and waitlist writes', () => {
  it('floor launches from the interest list; dealers cannot open games or remove names', () => {
    expect(read('pages/api/games/launch-interest.js')).toMatch(/denyUnlessRole\(res, staff, SUPERVISOR_ROLES, 'Launching A Game'\)/);
    expect(read('pages/api/games/index.js')).toMatch(/req\.method === 'POST' && denyUnlessRole\(res, _authResult, SUPERVISOR_ROLES, 'Opening A Game'\)/);
    expect(read('pages/api/games/[id].js')).toMatch(/'Closing A Game'/);
    const wl = read('pages/api/waitlist/[id].js');
    expect(wl).toMatch(/hasRole\(sessionResult\.staff, WAITLIST_ROLES\)/);
    expect(wl).toMatch(/denyUnlessRole\(res, staff, WAITLIST_ROLES, 'Changing The Waitlist'\)/);
    expect(hasRole({ role: 'dealer' }, WAITLIST_ROLES)).toBe(false);
    expect(hasRole({ role: 'brush' }, WAITLIST_ROLES)).toBe(true);
  });
});

describe('D-7 audit records', () => {
  it('the activity row is a Staff Action in the room', () => {
    const row = buildStaffActivityRow({ staff: { id: 'a', venue_id: '3705', display_name: 'Ana' }, message: 'Dealer Added: Bo', category: 'dealer', action: 'create', targetId: 7 });
    expect(row).toMatchObject({ venue_id: 3705, event_type: 'staff_action', actor_name: 'Ana', message: 'Dealer Added: Bo' });
    expect(row.metadata).toMatchObject({ category: 'dealer', action: 'create', target_id: '7' });
  });
  it('every listed change records one', () => {
    for (const f of [
      'pages/api/incidents.js', 'pages/api/incidents/[id].js', 'pages/api/shift-handoff.js',
      'pages/api/schedule/shifts.js', 'pages/api/dealers/index.js', 'pages/api/dealers/[id].js',
      'pages/api/room-presets.js', 'pages/api/settings/logo.js', 'pages/api/staff/generate-claim.js',
    ]) expect(read(f), f).toMatch(/recordStaffAction\(/);
    expect(read('pages/api/staff/generate-claim.js')).not.toMatch(/recordStaffAction\([\s\S]{0,300}token:/);
    expect(read('pages/commander/activity.js')).toMatch(/staff_action: \{ icon: ClipboardList/);
  });
});

describe('D-8 settings that now do something', () => {
  it('stored nulls take the defaults; limits are off until set', () => {
    const st = effectiveVenueSettings({ max_waitlist_size: null, default_seats_per_table: 8, default_starting_chips: null });
    expect(st.max_waitlist_size).toBeNull();
    expect(st.default_seats_per_table).toBe(8);
    expect(st.default_starting_chips).toBe(20000);
    expect(effectiveVenueSettings({ show_player_names_on_display: false }).show_player_names_on_display).toBe(false);
  });
  it('per-game overrides set the time rate', () => {
    const st = { time_billing_rate: 12, game_rate_overrides: [{ game: 'PLO', stakes: '2/5', time_rate: 15 }, { game: 'STUD', time_rate: 9 }] };
    expect(timeRateFor(st, 'plo', '$2/$5')).toBe(15);
    expect(timeRateFor(st, 'stud', '1/2')).toBe(9);
    expect(timeRateFor(st, 'nlh', '1/3')).toBe(12);
    expect(normalizeGameRateOverrides('bad')).toEqual([]);
  });
  it('the waitlist, tables, tournaments and wait estimate read the settings', () => {
    expect(read('pages/api/waitlist/index.js')).toMatch(/waitlistCapacity\(getSupabase\(\), venue_id\)/);
    expect(read('pages/api/waitlist/public-join.js')).toContain("access.mobile_waitlist_reason === 'full'");
    const tables = read('pages/api/tables/index.js');
    expect(tables).toMatch(/roomSettings\.default_seats_per_table/);
    expect(tables).toMatch(/roomSettings\.max_tables/);
    expect(read('pages/api/tournaments/index.js')).toMatch(/roomSettings\.default_starting_chips/);
    expect(read('pages/api/tournaments/index.js')).toMatch(/roomSettings\.late_reg_levels/);
    expect(read('src/lib/commander/waitEstimate.js')).toMatch(/default_wait_time_per_player/);
    expect(read('pages/api/time-billing/sessions/index.js')).toMatch(/timeRateFor\(effectiveVenueSettings\(settings\)/);
  });
  it('floor calls use the room categories', () => {
    expect(resolveFloorCallReason('Food & Drink', ['Floor', 'Food & Drink'])).toBe('food_beverage');
    expect(resolveFloorCallReason('Valet', ['Floor', 'Valet'])).toBe('Valet');
    expect(resolveFloorCallReason('Valet', ['Floor'])).toBeNull();
    expect(resolveFloorCallReason('chip_fill', [])).toBe('chip_fill');
    expect(cleanFloorCallCategories([])).toHaveLength(6);
    expect(read('pages/commander/floor-calls.js')).toMatch(/roomCategories\.map/);
  });
  it('TV boards hide surnames when names are off and use the refresh interval', () => {
    expect(displayPlayerName('maria garcia lopez', false)).toBe('maria L.');
    expect(displayPlayerName('Maria Garcia', true)).toBe('Maria Garcia');
    expect(displayRefreshMs(10)).toBe(10000);
    expect(displayRefreshMs(2)).toBe(30000);
    expect(read('pages/commander/displays/waitlist.js')).toMatch(/displayPlayerName\(entry\.player_name, showNames\)/);
    expect(read('pages/commander/displays/combined.js')).toMatch(/displayPlayerName\(p\.player_name, showNames\)/);
  });
  it('a locked kiosk only unlocks with the exit PIN', async () => {
    const { kioskPinMatches } = await import('../../pages/api/settings/kiosk-exit.js');
    expect(kioskPinMatches('2468', '2468')).toBe(true);
    expect(kioskPinMatches('2468', '1234')).toBe(false);
    expect(kioskPinMatches('2468', '')).toBe(false);
    expect(read('pages/commander/kiosk.js')).not.toMatch(/'0'\) window\.localStorage\.removeItem\('commander_kiosk_locked'\)/);
  });
  it('Open Game preselects the room default game and stakes', () => {
    expect(read('pages/commander/open-game.js')).toMatch(/roomDefaultGame/);
  });
  it('SMS: off switch, cooldown and template; push off switch (nothing is sent here)', () => {
    const base = { sms_notifications_enabled: true, push_notifications_enabled: true, sms_cooldown_minutes: 5, sms_seat_call_template: 'Seat ready at {{venue}}, {{timeout}} min' };
    const now = Date.parse('2026-12-07T20:00:00Z');
    let p = planSeatCallNotifications({ settings: base, entry: { player_phone: '+15550000000' }, venueName: 'QA Room', timeoutMinutes: 7, nowMs: now });
    expect(p).toMatchObject({ sendSms: true, sendPush: true, smsBody: 'Seat ready at QA Room, 7 min' });
    p = planSeatCallNotifications({ settings: { ...base, sms_notifications_enabled: false, push_notifications_enabled: false }, entry: { player_phone: '+1555' }, venueName: 'R', timeoutMinutes: 5, nowMs: now });
    expect(p).toMatchObject({ sendSms: false, smsReason: 'sms_disabled_in_settings', sendPush: false });
    p = planSeatCallNotifications({ settings: base, entry: { player_phone: '+1555', last_called_at: '2026-12-07T19:57:00Z' }, venueName: 'R', timeoutMinutes: 5, nowMs: now });
    expect(p).toMatchObject({ sendSms: false, smsReason: 'sms_cooldown' });
    const t = planTimeoutSms({ settings: { sms_timeout_template: 'Timed out at {{venue}}' }, previousStatus: 'called', nextStatus: 'no_show', phone: '+1555', venueName: 'R' });
    expect(t).toEqual({ send: true, reason: null, body: 'Timed out at R' });
    expect(renderSmsTemplate('{{venue}}/{{timeout}}', { venue: 'A', timeout: 3 })).toBe('A/3');
  });
});

describe('D-10 one next dealer', () => {
  it('picks the longest-rested free dealer, else the longest break, never the one going to break', () => {
    const dealers = [
      { id: 'a', current_status: 'on_break', break_started_at: '2026-12-07T18:00:00Z' },
      { id: 'b', current_status: 'on_break', break_started_at: '2026-12-07T19:00:00Z' },
      { id: 'c', current_status: 'dealing' },
    ];
    expect(pickIncomingDealer({ dealers, dealingIds: new Set(['c']), goingToBreakId: 'a' }).id).toBe('b');
    expect(pickIncomingDealer({ dealers: [...dealers, { id: 'd', current_status: 'available' }], dealingIds: ['c'] }).id).toBe('d');
    expect(read('pages/api/dealers/push-string.js')).toMatch(/pickIncomingDealer\(/);
    expect(read('pages/commander/dealer-rotation.js')).toMatch(/pickIncomingDealer\(/);
  });
  it('D-11 the push schedule reloads with the roster', () => {
    expect(read('pages/commander/dealers.js')).toMatch(/refreshKey=\{rosterVersion\}/);
    expect(read('src/components/commander/dealers/DealerRotationSchedulePanel.jsx')).toMatch(/\[loadSchedule, refreshKey\]/);
  });
});

describe('D-12 marketplace', () => {
  it('demo listings never list and never notify', () => {
    expect(SEED_DEALER_LISTING_IDS).toHaveLength(3);
    expect(SEED_EQUIPMENT_LISTING_IDS).toHaveLength(3);
    expect(isSeedListing('c6917251-d277-42ef-ac18-6d079d5a1080')).toBe(true);
    expect(isSeedListing('00000000-0000-0000-0000-000000000000')).toBe(false);
    expect(read('pages/api/marketplace/dealers.js')).toMatch(/not\('id', 'in', notInList\(SEED_DEALER_LISTING_IDS\)\)/);
    expect(read('pages/api/marketplace/equipment.js')).toMatch(/not\('id', 'in', notInList\(SEED_EQUIPMENT_LISTING_IDS\)\)/);
    expect(read('pages/api/marketplace/dealers/[id]/book.js')).toMatch(/dealer\.dealer_id && !isSeedListing\(dealer\.id\)/);
    expect(read('pages/api/marketplace/equipment/[id]/rent.js')).toMatch(/equipment\.vendor_id && !isSeedListing\(equipment\.id\)/);
  });
});

describe('D-14 .. D-19', () => {
  it('D-14 a manager is not offered Owner', () => {
    expect(read('pages/commander/staff.js')).toMatch(/r\.value !== 'owner' \|\| viewerRole === 'owner'/);
  });
  it('D-15 a cleared setting stays empty in the form', () => {
    const src = read('pages/commander/settings.js');
    expect(src).toMatch(/default_starting_chips: storedOrDefault\(d, 'default_starting_chips'\)/);
    expect(src).not.toMatch(/d\.default_starting_chips \?\? DEFAULT_SETTINGS/);
  });
  it('D-16 Enter adds a floor call category', () => {
    expect(read('pages/commander/settings.js')).toContain('addFloorCallType,');
    expect(read('src/components/commander/settings/SettingsSecondarySections.jsx')).toMatch(/e\.key === 'Enter'[\s\S]{0,80}addFloorCallType\(\)/);
  });
  it('D-17 one PIN rule (strictly 4 digits)', () => {
    expect(isSettableStaffPin('4829')).toBe(true);
    expect(isSettableStaffPin('123456')).toBe(false);
    expect(isEnterableStaffPin('4829')).toBe(true);
    expect(isEnterableStaffPin('123456')).toBe(false);
    expect(isEnterableStaffPin('123')).toBe(false);
    expect(read('pages/api/time-clock.js')).toMatch(/isEnterableStaffPin\(cleanPin\)/);
    expect(read('pages/api/staff/index.js')).toMatch(/validateNewStaffPin\(cleanPin\)/);
    expect(read('pages/api/staff/[id].js')).toMatch(/validateNewStaffPin\(cleanPin\)/);
    const modal = read('src/components/commander/auth/LoginAuthModals.jsx');
    expect(modal).not.toMatch(/4-6/);
    expect(modal).toMatch(/STAFF_PIN_ENTRY_MESSAGE/);
    expect(STAFF_PIN_ENTRY_MESSAGE).toBe('Enter Your 4-Digit Staff PIN');
  });
  it('D-18 a refused stored session says Session Expired', async () => {
    const store = { commander_staff: '{"forged":true}' };
    globalThis.localStorage = { getItem: (k) => store[k] ?? null, removeItem: (k) => { delete store[k]; } };
    const { staleStaffSessionRejected } = await import('../../src/lib/commander/staleStaffSession.js');
    expect(await staleStaffSessionRejected(async () => ({ status: 401 }))).toBe(true);
    expect(store.commander_staff).toBeUndefined();
    store.commander_staff = '{"ok":true}';
    expect(await staleStaffSessionRejected(async () => ({ status: 200 }))).toBe(false);
    delete globalThis.localStorage;
  });
  it('D-19 another room\'s comp balances answer 403', () => {
    expect(read('pages/api/comps/balances.js')).toMatch(/String\(verifiedStaff\.venue_id\) !== String\(venue_id\)[\s\S]{0,120}denyCrossVenue/);
  });
});
