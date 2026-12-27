/**
 * Phase 5 Lane B Regression Law Suite
 *
 * Covers all 7 Lane B deliverables end-to-end:
 *  - P5-04: Real-Time Apple & Google Wallet Live Push Triggers (`comps/redeem`, `waitlist/call`,
 *           `members/[id]`, `wallet/notify-update`, `walletLivePush`) + 1-tap Staff Push in
 *           `MemberWalletAndSeatPrefsModal.jsx` wired on `pages/commander/members.js`.
 *  - P5-07: Patron Seat Preferences Dual Staff + Bearer Player Self-Service Auth in
 *           `pages/api/seat-preferences.js` (`403` cross-player rejection, `NULL` `venue_id`
 *           in-place deduplication, room-then-NULL fallback), Member modal editor, and Brush Desk
 *           on-demand Seat Preference badges (`pages/commander/waitlist/desk.js`, `WaitlistSeatPicker.jsx`).
 *  - P5-08: 1-Click Batch Table Provisioning UI (`BatchProvisionTablesModal.jsx` + lazy gated mount
 *           on `pages/commander/tables.js`).
 *  - P5-09: Automated Shift-Handoff Live Hazard & Custody Pre-Fill (`ShiftSafetyCustodyChecklist.jsx`
 *           + lazy mount on `pages/commander/shift-handoff.js`).
 *  - P5-11: Offline QR Scanner WASM Pre-Warm (`ZXING_PRECACHE_URLS = ['/zxing/zxing_reader.wasm']`
 *           into `ZXING_WASM_CACHE_NAME = 'commander-qr-wasm-v1'`) in `public/sw.js` `install` listener.
 *  - P5-15 & P5-16: Monolith decompositions via `next/dynamic(..., { ssr: false })` across
 *           `pages/commander/dealer/[tableNumber].js` (`DealerTabletSecondaryModals.jsx`),
 *           `pages/commander/table-tablets.js` (lazy `import('../../src/lib/supabase')` +
 *           `TableTabletsSecondaryModals.jsx`), and `pages/commander/print-station.js`
 *           (`PrintStationSecondaryPanels.jsx`), plus `docs/phase5-es-lane-b.json` Spanish coverage.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(__dirname, '../..');
const readRepo = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// Hoisted mock state for real runtime execution of pages/api/seat-preferences.js
const seatPrefState = vi.hoisted(() => ({
  staffAuth: null,
  userAuth: null,
  apiKey: null,
  rows: [],
  sessionCountByVenuePlayer: {},
  waitlistCountByVenuePlayer: {},
  memberCountByVenueUser: {},
  nextId: 100,
}));

vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: {}, write: {} },
}));

vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: vi.fn(),
}));

vi.mock('../../src/lib/commander/serviceRoleKey', () => ({
  requireServiceRoleKey: () => 'test-service-role-key',
}));

vi.mock('../../src/lib/commander/auth', () => ({
  extractCommanderApiKey: () => seatPrefState.apiKey,
  guardStaff: vi.fn(async (_req, res) => {
    if (!seatPrefState.staffAuth) {
      res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Staff authentication required' } });
      return null;
    }
    return seatPrefState.staffAuth;
  }),
  guardUser: vi.fn(async (_req, res) => {
    if (!seatPrefState.userAuth) {
      res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Valid user Bearer token required' } });
      return null;
    }
    return seatPrefState.userAuth;
  }),
}));

function buildInMemorySeatPrefSupabase() {
  return {
    from(table) {
      const filters = [];
      let op = 'select';
      let selectOpts = {};
      let writePayload = null;
      let conflictCols = null;
      let limitCount = null;
      let orderCol = null;
      let orderAsc = true;

      const applyFilters = (list) => list.filter((row) => filters.every((fn) => fn(row)));

      const execute = () => {
        if (table === 'commander_player_sessions') {
          const matched = applyFilters(
            Object.entries(seatPrefState.sessionCountByVenuePlayer)
              .filter(([, cnt]) => cnt > 0)
              .map(([k]) => {
                const [v, p] = k.split('::');
                return { id: k, venue_id: Number(v), player_id: p };
              })
          );
          return { data: selectOpts?.head ? null : matched, count: matched.length, error: null };
        }
        if (table === 'commander_waitlist') {
          const matched = applyFilters(
            Object.entries(seatPrefState.waitlistCountByVenuePlayer)
              .filter(([, cnt]) => cnt > 0)
              .map(([k]) => {
                const [v, p] = k.split('::');
                return { id: k, venue_id: Number(v), player_id: p };
              })
          );
          return { data: selectOpts?.head ? null : matched, count: matched.length, error: null };
        }
        if (table === 'commander_members') {
          const matched = applyFilters(
            Object.entries(seatPrefState.memberCountByVenueUser)
              .filter(([, cnt]) => cnt > 0)
              .map(([k]) => {
                const [v, u] = k.split('::');
                return { id: k, venue_id: Number(v), user_id: u };
              })
          );
          return { data: selectOpts?.head ? null : matched, count: matched.length, error: null };
        }

        if (table !== 'commander_seat_preferences') {
          return { data: [], count: 0, error: null };
        }

        if (op === 'select') {
          let out = [...applyFilters(seatPrefState.rows)];
          if (orderCol) {
            out.sort((a, b) => {
              const av = String(a[orderCol] || '');
              const bv = String(b[orderCol] || '');
              return orderAsc ? av.localeCompare(bv) : bv.localeCompare(av);
            });
          }
          if (typeof limitCount === 'number') out = out.slice(0, limitCount);
          return { data: out, error: null };
        }

        if (op === 'upsert') {
          const item = { ...writePayload };
          if (conflictCols === 'player_id,venue_id' && item.venue_id !== null) {
            const idx = seatPrefState.rows.findIndex(
              (r) => String(r.player_id) === String(item.player_id) && r.venue_id === item.venue_id
            );
            if (idx >= 0) {
              seatPrefState.rows[idx] = { ...seatPrefState.rows[idx], ...item };
              return { data: [seatPrefState.rows[idx]], error: null };
            }
          }
          const created = { id: ++seatPrefState.nextId, ...item };
          seatPrefState.rows.push(created);
          return { data: [created], error: null };
        }

        if (op === 'insert') {
          const created = { id: ++seatPrefState.nextId, ...writePayload };
          seatPrefState.rows.push(created);
          return { data: [created], error: null };
        }

        if (op === 'update') {
          const targets = applyFilters(seatPrefState.rows);
          const updated = [];
          for (const t of targets) {
            Object.assign(t, writePayload);
            updated.push({ ...t });
          }
          return { data: updated, error: null };
        }

        if (op === 'delete') {
          const targets = new Set(applyFilters(seatPrefState.rows));
          seatPrefState.rows = seatPrefState.rows.filter((r) => !targets.has(r));
          return { data: [], error: null };
        }

        return { data: [], error: null };
      };

      const builder = {
        select(_cols, opts) {
          if (op === 'select') selectOpts = opts || {};
          return builder;
        },
        upsert(payload, opts) {
          op = 'upsert';
          writePayload = payload;
          conflictCols = opts?.onConflict || null;
          return builder;
        },
        insert(payload) {
          op = 'insert';
          writePayload = payload;
          return builder;
        },
        update(payload) {
          op = 'update';
          writePayload = payload;
          return builder;
        },
        delete() {
          op = 'delete';
          return builder;
        },
        eq(col, val) {
          filters.push((r) => r[col] === val || String(r[col]) === String(val));
          return builder;
        },
        is(col, val) {
          filters.push((r) => (val === null ? r[col] === null || r[col] === undefined : r[col] === val));
          return builder;
        },
        in(col, vals) {
          const set = new Set((vals || []).map((v) => String(v)));
          filters.push((r) => set.has(String(r[col])));
          return builder;
        },
        order(col, opts) {
          orderCol = col;
          orderAsc = opts?.ascending !== false;
          return builder;
        },
        limit(n) {
          limitCount = n;
          return builder;
        },
        async maybeSingle() {
          const res = execute();
          const arr = Array.isArray(res.data) ? res.data : [];
          return { data: arr[0] || null, error: res.error };
        },
        then(onFulfilled, onRejected) {
          return Promise.resolve(execute()).then(onFulfilled, onRejected);
        },
      };
      return builder;
    },
  };
}

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => buildInMemorySeatPrefSupabase(),
}));

import seatPreferencesHandler from '../../pages/api/seat-preferences';
import {
  dispatchWalletPassLiveNotifications,
  loadWalletRegistrationsForPush,
} from '../../src/lib/commander/walletLivePush';
import { SPANISH_COVERED_FILES, missingSpanish } from '../../scripts/staff-spanish-coverage.mjs';

function makeMockRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    headersSent: false,
    setHeader(k, v) {
      res.headers[k.toLowerCase()] = v;
    },
    status(code) {
      res.statusCode = code;
      return res;
    },
    json(payload) {
      res.body = payload;
      res.headersSent = true;
      return res;
    },
  };
  return res;
}

describe('P5-04: Real-Time Apple & Google Wallet Live Push Triggers + 1-Tap Staff Push', () => {
  it('dispatches reason metadata to APNs and Google Wallet relays and skips DB update when 0 registrations exist', async () => {
    const relayCalls = [];
    const fetchStub = vi.fn(async (url, init) => {
      relayCalls.push({ url, body: JSON.parse(init.body) });
      return { ok: true, status: 200 };
    });

    const summary = await dispatchWalletPassLiveNotifications({
      registrations: [
        {
          platform: 'apple',
          push_token: 'apns-tok-1',
          pass_type_identifier: 'pass.poker.smarter.commander',
          serial_number: '42-11111111-2222-4333-8444-555555555555-v1',
        },
        {
          platform: 'google',
          serial_number: '42-11111111-2222-4333-8444-555555555555-v1',
        },
      ],
      member: {
        id: '11111111-2222-4333-8444-555555555555',
        membership_tier: 'vip',
        comp_balance: 48.5,
        time_balance_minutes: 180,
        card_version: 2,
      },
      venueId: 42,
      reason: 'waitlist_seat_called',
      env: {
        APPLE_WALLET_APNS_WEBHOOK_URL: 'https://relay.example/apns',
        GOOGLE_WALLET_PATCH_WEBHOOK_URL: 'https://relay.example/google',
      },
      fetchImpl: fetchStub,
    });

    expect(summary.reason).toBe('waitlist_seat_called');
    expect(summary.apple_dispatched).toBe(1);
    expect(summary.google_dispatched).toBe(1);
    expect(relayCalls).toHaveLength(2);
    expect(relayCalls[0].body.reason).toBe('waitlist_seat_called');
    expect(relayCalls[1].body.reason).toBe('waitlist_seat_called');

    // Verify loadWalletRegistrationsForPush performs 0 update writes when registrations list is empty
    const updates = [];
    const mockSupabase = {
      from(table) {
        return {
          select() { return this; },
          eq() { return this; },
          limit() { return Promise.resolve({ data: [] }); },
          maybeSingle() {
            if (table === 'commander_members') {
              return Promise.resolve({ data: { id: 'm-1', venue_id: 42, comp_balance: 10 } });
            }
            return Promise.resolve({ data: null });
          },
          update(payload) {
            updates.push({ table, payload });
            return this;
          },
        };
      },
    };
    const loaded = await loadWalletRegistrationsForPush(mockSupabase, { venueId: 42, memberId: 'm-1' });
    expect(loaded.member?.id).toBe('m-1');
    expect(loaded.registrations).toEqual([]);
    expect(updates).toHaveLength(0);
  });

  it('wires non-blocking walletLivePush hooks in comps/redeem, waitlist/call, members/[id], and wallet/notify-update', () => {
    const redeemSrc = readRepo('pages/api/comps/redeem.js');
    expect(redeemSrc).toContain('dispatchWalletPassLiveNotifications');
    expect(redeemSrc).toContain("reason: 'comp_balance_updated'");
    expect(redeemSrc).toMatch(/catch\s*\(_walletErr\)\s*\{\s*\/\*[^*]*\*\/\s*\}/);

    const callSrc = readRepo('pages/api/waitlist/call.js');
    expect(callSrc).toContain('dispatchWalletPassLiveNotifications');
    expect(callSrc).toContain("reason: 'waitlist_seat_called'");
    expect(callSrc).toMatch(/catch\s*\(_walletErr\)\s*\{\s*\/\*[^*]*\*\/\s*\}/);

    const memberApiSrc = readRepo('pages/api/members/[id].js');
    expect(memberApiSrc).toContain('dispatchWalletPassLiveNotifications');
    expect(memberApiSrc).toContain("reason: 'member_tier_or_balance_updated'");
    expect(memberApiSrc).toMatch(/catch\s*\(_walletErr\)\s*\{\s*\/\*[^*]*\*\/\s*\}/);

    const notifySrc = readRepo('pages/api/wallet/notify-update.js');
    expect(notifySrc).toContain('reason: pushReason');

    const modalSrc = readRepo('src/components/commander/members/MemberWalletAndSeatPrefsModal.jsx');
    expect(modalSrc).toContain("'/api/commander/wallet/notify-update'");
    expect(modalSrc).toContain('Push Live Wallet Update');

    const membersPageSrc = readRepo('pages/commander/members.js');
    expect(membersPageSrc).toMatch(
      /const\s+MemberWalletAndSeatPrefsModal\s*=\s*dynamic\(\s*\(\)\s*=>\s*import\(['"]\.\.\/\.\.\/src\/components\/commander\/members\/MemberWalletAndSeatPrefsModal['"]\)\s*,\s*\{\s*ssr:\s*false\s*\}\s*\)/
    );
    expect(membersPageSrc).toContain('open-wallet-seat-prefs-btn');
  });
});

describe('P5-07: Patron Seat Preferences Dual Staff + Player Bearer Auth & Brush Desk Badges', () => {
  beforeEach(() => {
    seatPrefState.staffAuth = null;
    seatPrefState.userAuth = null;
    seatPrefState.apiKey = null;
    seatPrefState.rows = [];
    seatPrefState.sessionCountByVenuePlayer = {};
    seatPrefState.waitlistCountByVenuePlayer = {};
    seatPrefState.memberCountByVenueUser = {};
    seatPrefState.nextId = 100;
  });

  it('rejects unauthenticated callers with 401 and enforces staff venue membership scope', async () => {
    const unauthRes = makeMockRes();
    await seatPreferencesHandler({ method: 'GET', headers: {}, query: { player_id: 'p-1' } }, unauthRes);
    expect(unauthRes.statusCode).toBe(401);

    // Staff at venue 42 attempting to read a player with no record at venue 42 -> 403
    seatPrefState.staffAuth = { id: 'staff-42', venue_id: 42, role: 'brush' };
    const crossRes = makeMockRes();
    await seatPreferencesHandler(
      { method: 'GET', headers: { 'x-staff-session': 'tok' }, query: { player_id: 'p-stranger' } },
      crossRes
    );
    expect(crossRes.statusCode).toBe(403);

    // Enrolled member (commander_members.user_id) at venue 42 is permitted for staff read & write
    seatPrefState.memberCountByVenueUser['42::p-member-1'] = 1;
    const saveRes = makeMockRes();
    await seatPreferencesHandler(
      {
        method: 'POST',
        headers: { 'x-staff-session': 'tok' },
        body: {
          player_id: 'p-member-1',
          preferred_seats: [1, 9],
          left_handed: true,
          near_tv: true,
          away_from_tv: false,
          notes: 'Prefers dealer right',
        },
      },
      saveRes
    );
    expect(saveRes.statusCode).toBe(200);
    expect(saveRes.body?.data?.preferences).toMatchObject({
      player_id: 'p-member-1',
      venue_id: 42,
      preferred_seats: [1, 9],
      left_handed: true,
      near_tv: true,
    });
  });

  it('supports Bearer player self-service, rejects cross-player IDs with 403, and deduplicates NULL venue_id rows', async () => {
    seatPrefState.userAuth = { id: 'player-self-77' };

    // Cross-player GET -> 403 FORBIDDEN
    const crossGetRes = makeMockRes();
    await seatPreferencesHandler(
      {
        method: 'GET',
        headers: { authorization: 'Bearer valid-player-jwt' },
        query: { player_id: 'other-player-99' },
      },
      crossGetRes
    );
    expect(crossGetRes.statusCode).toBe(403);
    expect(crossGetRes.body?.error?.message).toBe('Players May Only Access Their Own Seat Preferences');

    // Cross-player POST -> 403 FORBIDDEN
    const crossPostRes = makeMockRes();
    await seatPreferencesHandler(
      {
        method: 'POST',
        headers: { authorization: 'Bearer valid-player-jwt' },
        body: { player_id: 'other-player-99', preferred_seats: [3] },
      },
      crossPostRes
    );
    expect(crossPostRes.statusCode).toBe(403);

    // Invalid venue_id -> 400
    const badVenueRes = makeMockRes();
    await seatPreferencesHandler(
      {
        method: 'POST',
        headers: { authorization: 'Bearer valid-player-jwt' },
        body: { venue_id: 'not-an-int', preferred_seats: [3] },
      },
      badVenueRes
    );
    expect(badVenueRes.statusCode).toBe(400);

    // Seed two legacy duplicate NULL venue_id rows to prove in-place update + duplicate cleanup
    seatPrefState.rows.push(
      {
        id: 1,
        player_id: 'player-self-77',
        venue_id: null,
        preferred_seats: [2],
        left_handed: false,
        near_tv: null,
        away_from_tv: null,
        notes: 'Old row',
        updated_at: '2026-12-01T00:00:00.000Z',
      },
      {
        id: 2,
        player_id: 'player-self-77',
        venue_id: null,
        preferred_seats: [4],
        left_handed: false,
        near_tv: null,
        away_from_tv: null,
        notes: 'Older duplicate row',
        updated_at: '2026-11-01T00:00:00.000Z',
      }
    );

    const selfSaveGlobalRes = makeMockRes();
    await seatPreferencesHandler(
      {
        method: 'POST',
        headers: { authorization: 'Bearer valid-player-jwt' },
        body: {
          preferred_seats: [1, 9, 1],
          left_handed: true,
          away_from_tv: true,
          notes: 'End cap quiet corner',
        },
      },
      selfSaveGlobalRes
    );
    expect(selfSaveGlobalRes.statusCode).toBe(200);

    const nullRowsAfterFirst = seatPrefState.rows.filter(
      (r) => r.player_id === 'player-self-77' && r.venue_id === null
    );
    expect(nullRowsAfterFirst).toHaveLength(1);
    expect(nullRowsAfterFirst[0]).toMatchObject({
      id: 1,
      preferred_seats: [1, 9],
      left_handed: true,
      away_from_tv: true,
      notes: 'End cap quiet corner',
    });

    // Room-specific override at venue 88 takes precedence over global NULL fallback on GET
    const selfSaveVenueRes = makeMockRes();
    await seatPreferencesHandler(
      {
        method: 'POST',
        headers: { authorization: 'Bearer valid-player-jwt' },
        body: { venue_id: 88, preferred_seats: [5], near_tv: true },
      },
      selfSaveVenueRes
    );
    expect(selfSaveVenueRes.statusCode).toBe(200);

    const getVenue88 = makeMockRes();
    await seatPreferencesHandler(
      {
        method: 'GET',
        headers: { authorization: 'Bearer valid-player-jwt' },
        query: { venue_id: '88' },
      },
      getVenue88
    );
    expect(getVenue88.statusCode).toBe(200);
    expect(getVenue88.body?.data?.preferences?.preferred_seats).toEqual([5]);

    // Room 99 with no room row falls back cleanly to the global NULL preference row ([1, 9])
    const getVenue99 = makeMockRes();
    await seatPreferencesHandler(
      {
        method: 'GET',
        headers: { authorization: 'Bearer valid-player-jwt' },
        query: { venue_id: '99' },
      },
      getVenue99
    );
    expect(getVenue99.statusCode).toBe(200);
    expect(getVenue99.body?.data?.preferences?.preferred_seats).toEqual([1, 9]);
  });

  it('wires on-demand Seat Preference fetch and badges on Waitlist Brush Desk & WaitlistSeatPicker', () => {
    const deskSrc = readRepo('pages/commander/waitlist/desk.js');
    expect(deskSrc).toContain('/api/commander/seat-preferences?player_id=');
    expect(deskSrc).toContain('seatPreferences={seatModalPrefs}');

    const pickerSrc = readRepo('src/components/commander/waitlist/WaitlistSeatPicker.jsx');
    expect(pickerSrc).toContain('waitlist-seat-pref-badges');
    expect(pickerSrc).toContain('Left-Handed');
    expect(pickerSrc).toContain('Near TV');
    expect(pickerSrc).toContain('Quiet Seat');
  });
});

describe('P5-08 & P5-09: Batch Table Provisioning UI & Shift-Handoff Live Hazard/Custody Pre-Fill', () => {
  it('lazy-loads BatchProvisionTablesModal on /commander/tables gated behind state', () => {
    const tablesSrc = readRepo('pages/commander/tables.js');
    expect(tablesSrc).toMatch(
      /const\s+BatchProvisionTablesModal\s*=\s*dynamic\(\s*\(\)\s*=>\s*import\(['"]\.\.\/\.\.\/src\/components\/commander\/tables\/BatchProvisionTablesModal['"]\)\s*,\s*\{\s*ssr:\s*false\s*\}\s*\)/
    );
    expect(tablesSrc).toContain('open-batch-provision-tables-btn');
    expect(tablesSrc).toContain('{showBatchProvisionModal && (');

    const modalSrc = readRepo('src/components/commander/tables/BatchProvisionTablesModal.jsx');
    expect(modalSrc).toContain('id="batch-provision-tables"');
    expect(modalSrc).toContain("'/api/commander/tables/provision-tables'");
  });

  it('lazy-loads ShiftSafetyCustodyChecklist on /commander/shift-handoff querying all 5 real hazard endpoints', () => {
    const handoffSrc = readRepo('pages/commander/shift-handoff.js');
    expect(handoffSrc).toMatch(
      /const\s+ShiftSafetyCustodyChecklist\s*=\s*dynamic\(\s*\(\)\s*=>\s*import\(['"]\.\.\/\.\.\/src\/components\/commander\/shift-handoff\/ShiftSafetyCustodyChecklist['"]\)\s*,\s*\{\s*ssr:\s*false\s*\}\s*\)/
    );
    expect(handoffSrc).toContain('<ShiftSafetyCustodyChecklist');

    const checklistSrc = readRepo('src/components/commander/shift-handoff/ShiftSafetyCustodyChecklist.jsx');
    expect(checklistSrc).toContain('/api/commander/floor-calls?venue_id=');
    expect(checklistSrc).toContain('/api/commander/cashier/financial-holds?venue_id=');
    expect(checklistSrc).toContain('/api/commander/custody/abandoned-chip-bags?venue_id=');
    expect(checklistSrc).toContain('/api/commander/compliance/sar-vault?venue_id=');
    expect(checklistSrc).toContain('/api/commander/dealer/device-token?venue_id=');
    expect(checklistSrc).toContain('Append Custody Summary To Handoff Notes');
  });
});

describe('P5-11: Offline QR Scanner WASM Pre-Warm in PWA Service Worker', () => {
  it('pre-warms /zxing/zxing_reader.wasm in commander-qr-wasm-v1 on install without failing SW install if WASM fetch rejects', async () => {
    const swSource = readRepo('public/sw.js');
    expect(swSource).toContain("ZXING_WASM_CACHE_NAME = 'commander-qr-wasm-v1'");
    expect(swSource).toContain("'/zxing/zxing_reader.wasm'");

    const listeners = {};
    const openedCaches = {};
    const sandbox = {
      URL,
      Request: class MockReq { constructor(u) { this.url = u; } },
      Response: class MockRes { constructor(b) { this.body = b; } },
      caches: {
        open: vi.fn(async (name) => {
          if (!openedCaches[name]) {
            openedCaches[name] = {
              added: [],
              addAll: vi.fn(async (urls) => {
                if (name === 'commander-qr-wasm-v1' && sandbox.__failZxing) {
                  throw new Error('offline wasm fetch failed');
                }
                openedCaches[name].added.push(...urls);
              }),
            };
          }
          return openedCaches[name];
        }),
        keys: vi.fn(async () => Object.keys(openedCaches)),
        delete: vi.fn(async () => true),
      },
      self: {
        location: { origin: 'https://commander.smarter.poker' },
        skipWaiting: vi.fn(),
        clients: { claim: vi.fn() },
        addEventListener: (type, fn) => { listeners[type] = fn; },
      },
    };

    vm.runInNewContext(swSource, sandbox);
    expect(typeof listeners.install).toBe('function');

    // 1. Online install pre-warms both shell and ZXing WASM caches
    let installPromise = null;
    listeners.install({ waitUntil: (p) => { installPromise = p; } });
    await installPromise;
    expect(openedCaches['commander-shell-v4']?.added).toContain('/manifest.json');
    expect(openedCaches['commander-qr-wasm-v1']?.added).toEqual(['/zxing/zxing_reader.wasm']);

    // 2. Resilient fallback: WASM failure never rejects the SW install event
    delete openedCaches['commander-qr-wasm-v1'];
    sandbox.__failZxing = true;
    let fallbackPromise = null;
    listeners.install({ waitUntil: (p) => { fallbackPromise = p; } });
    await fallbackPromise;
    expect(sandbox.self.skipWaiting).toHaveBeenCalledTimes(2);
  });
});

describe('P5-15, P5-16 & Spanish Coverage: Monolith Dynamic Splits, Lazy Supabase & Lane B Spanish JSON', () => {
  it('decomposes dealer/[tableNumber].js, table-tablets.js, and print-station.js via next/dynamic({ ssr: false }) and lazy-loads supabase on table-tablets', () => {
    const dealerSrc = readRepo('pages/commander/dealer/[tableNumber].js');
    expect(dealerSrc).toMatch(
      /const\s+DealerTabletSecondaryModals\s*=\s*dynamic\(\s*\(\)\s*=>\s*import\(['"]\.\.\/\.\.\/\.\.\/src\/components\/commander\/tablets\/DealerTabletSecondaryModals['"]\)\s*,\s*\{\s*ssr:\s*false\s*\}\s*\)/
    );
    expect(dealerSrc).not.toMatch(/^import\s+DealerTabletSecondaryModals\b/m);
    expect(fs.existsSync(path.join(ROOT, 'src/components/commander/tablets/DealerTabletSecondaryModals.jsx'))).toBe(true);

    const tableTabletsSrc = readRepo('pages/commander/table-tablets.js');
    expect(tableTabletsSrc).not.toMatch(/^import\s+\{\s*supabase\s*\}\s+from\s+['"]\.\.\/\.\.\/src\/lib\/supabase['"]/m);
    expect(tableTabletsSrc).toContain("import('../../src/lib/supabase')");
    expect(tableTabletsSrc).toMatch(
      /const\s+TableTabletsSecondaryModals\s*=\s*dynamic\(\s*\(\)\s*=>\s*import\(['"]\.\.\/\.\.\/src\/components\/commander\/tablets\/TableTabletsSecondaryModals['"]\)\s*,\s*\{\s*ssr:\s*false\s*\}\s*\)/
    );
    expect(fs.existsSync(path.join(ROOT, 'src/components/commander/tablets/TableTabletsSecondaryModals.jsx'))).toBe(true);

    const hooksSrc = readRepo('src/lib/commander/tabletDeviceHooks.js');
    expect(hooksSrc).toContain('./tabletCredentialClient');
    expect(hooksSrc).not.toContain('./deviceCredentialClient');

    const printStationSrc = readRepo('pages/commander/print-station.js');
    expect(printStationSrc).toMatch(
      /const\s+PrintStationSecondaryPanels\s*=\s*dynamic\(\s*\(\)\s*=>\s*import\(['"]\.\.\/\.\.\/src\/components\/commander\/print\/PrintStationSecondaryPanels['"]\)\s*,\s*\{\s*ssr:\s*false\s*\}\s*\)/
    );
    expect(fs.existsSync(path.join(ROOT, 'src/components/commander/print/PrintStationSecondaryPanels.jsx'))).toBe(true);
  });

  it('provides complete dash-free Spanish translations in docs/phase5-es-lane-b.json covering all touched & created Lane B UI', () => {
    const laneBEsRaw = readRepo('docs/phase5-es-lane-b.json');
    expect(laneBEsRaw).not.toMatch(/[\u2013\u2014]/);
    const laneBEs = JSON.parse(laneBEsRaw);
    const staffEs = JSON.parse(readRepo('src/lib/commander/i18n/staff-es.json'));
    const mergedDict = { ...staffEs, ...laneBEs };

    const laneBComponents = [
      'src/components/commander/members/MemberWalletAndSeatPrefsModal.jsx',
      'src/components/commander/tables/BatchProvisionTablesModal.jsx',
      'src/components/commander/shift-handoff/ShiftSafetyCustodyChecklist.jsx',
      'src/components/commander/print/PrintStationSecondaryPanels.jsx',
      'src/components/commander/tablets/DealerTabletSecondaryModals.jsx',
      'src/components/commander/tablets/TableTabletsSecondaryModals.jsx',
      'src/components/commander/waitlist/WaitlistSeatPicker.jsx',
    ];
    for (const rel of laneBComponents) {
      expect(readRepo(rel), `${rel} must contain zero em/en dashes`).not.toMatch(/[\u2013\u2014]/);
    }

    const missingInLaneB = missingSpanish(mergedDict, [...SPANISH_COVERED_FILES, ...laneBComponents]);
    expect(missingInLaneB.map((m) => `${m.file}:${m.line} ${m.text}`)).toEqual([]);
  });
});
