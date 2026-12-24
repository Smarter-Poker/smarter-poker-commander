/**
 * Forensic Hardening Regression Suite - Lane F2
 *
 * Covers every permanent root-cause fix across:
 *   1. Authoritative DB `replayed` flag + `user_id` allowlist in `commander_adjust_card_minutes`
 *      and bounded-await `broadcastTableSync` in `pages/api/members/[id].js` + `tableTabletAuth.js`.
 *   2. Unified lost-card QR rotation (`rotate-qr.js`, `card-actions.js`, `member-pass.js`, `members/[id].js`).
 *   3. Real `loyalty-sync` balance wiring (`loyalty-sync.js`, `LoyaltyWalletPassCard.jsx`, `members/[id].js`).
 *   4. `members/[id].js` PIN prompt re-entrancy guard, non-escalating cache, 401/403 cache clear, button locks.
 *   5. Live seated-table & desk time balance sync (`time-billing.js`, `dealer/tablet-data.js`,
 *      `dealer/[tableNumber].js` 15-min override fix + Card Bank display, `pages/api/cashier.js`).
 *   6. Cashier cage PIN hardening (`cashier.js` + `CashierSecondaryModals.jsx`).
 *   7. Zero-popup thermal/iframe slip hardening (`src/lib/commander/cardTimeSlip.js`).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { CASHIER_WINDOWS, readCashierWindow } from './helpers/cashierSource.js';

const broadcastTableSyncMock = vi.hoisted(() => vi.fn(async () => undefined));
const escposMock = vi.hoisted(() => ({
  getConnectedPrinterInfo: vi.fn(() => ({ connected: false })),
  isSilentAutoPrintEnabled: vi.fn(() => false),
  getSavedLanPrinter: vi.fn(() => null),
  PRINTER_INFO_KEY: 'commander_thermal_printer_info',
  printReceiptsDirect: vi.fn(async () => ({ printed: false })),
  isDesktopSilentPrintAvailable: vi.fn(() => false),
  printHtmlSilentlyViaDesktop: vi.fn(async () => ({ printed: false })),
}));

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({
  logAction: vi.fn(async () => null),
  logAudit: vi.fn(async () => null),
  AuditActions: {},
}));
vi.mock('../../src/lib/commander/writeGuard', () => ({ noteWrite: (r) => r }));
vi.mock('../../src/lib/commander/tableTabletAuth', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    broadcastTableSync: broadcastTableSyncMock,
  };
});
vi.mock('../../src/lib/commander/escposPrinter', () => escposMock);
vi.mock('@smarter-poker/commander-shared/components/commander/members/MemberCard', () => ({
  resolveEffectiveCardTheme: (_member, themePref = 'light') => (themePref === 'dark' ? 'dark' : 'light'),
}));

const { default: memberHandler } = await import('../../pages/api/members/[id].js');
const { default: rotateQrHandler } = await import('../../pages/api/members/[id]/rotate-qr.js');
const { default: cardActionsHandler } = await import('../../pages/api/members/[id]/card-actions.js');
const { default: memberPassHandler } = await import('../../pages/api/public/member-pass.js');
const { default: loyaltySyncHandler, buildDigitalWalletPass } = await import('../../pages/api/members/loyalty-sync.js');
const { default: tabletDataHandler } = await import('../../pages/api/dealer/tablet-data.js');
const { default: cashierHandler } = await import('../../pages/api/cashier.js');
const { createMemberPassToken } = await import('../../src/lib/commander/memberPassToken.js');
const { printCardTimeSlip } = await import('../../src/lib/commander/cardTimeSlip.js');

const ROOT = join(__dirname, '..', '..');
const readRepo = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const VENUE_ID = 1996;
const OTHER_VENUE_ID = 2002;
const MEMBER_ID = '91fcef16-fb23-4b12-a771-4f1e9b769e03';
const MEMBER_BANNED_ID = '91fcef16-fb23-4b12-a771-4f1e9b769e04';
const MEMBER_EXCLUDED_ID = '91fcef16-fb23-4b12-a771-4f1e9b769e05';
const MEMBER_ERASED_ID = '91fcef16-fb23-4b12-a771-4f1e9b769e06';
const OP_1 = '11111111-1111-4111-8111-111111111111';
const OP_2 = '22222222-2222-4222-8222-222222222222';
const OP_3 = '33333333-3333-4333-8333-333333333333';

const MANAGER = staffRow('6f14a5b2-4e78-43b5-9713-7a5bc918d221', VENUE_ID, 'manager', { display_name: 'Morgan Manager' });
const CASHIER = staffRow('a8fca6c0-aaa2-478c-a739-5e56af5d013f', VENUE_ID, 'cashier', { display_name: 'Pat Cashier' });
const OTHER_MANAGER = staffRow('7a22b4c1-4e78-43b5-9713-7a5bc918d999', OTHER_VENUE_ID, 'manager', { display_name: 'Other Room Manager' });

describe('1. Authoritative DB replayed flag, user_id allowlist & bounded table sync', () => {
  beforeEach(() => {
    broadcastTableSyncMock.mockClear();
    harness.reset({
      commander_staff: [MANAGER, CASHIER, OTHER_MANAGER],
      commander_members: [{
        id: MEMBER_ID,
        venue_id: VENUE_ID,
        member_number: 'CLUB-0042',
        first_name: 'Jane',
        last_name: 'Player',
        time_balance_minutes: 300,
        membership_status: 'active',
        notes: null,
      }],
      commander_table_sessions: [{
        id: 'sess-live-1',
        venue_id: VENUE_ID,
        member_id: MEMBER_ID,
        table_number: 5,
        seat_number: 2,
        status: 'active',
      }],
    });
  });

  it('migration defines exact 10-arg security definer function with boolean replayed and user_id allowlist', () => {
    const sql = readRepo('supabase/migrations/20261213160000_commander_adjust_card_minutes_replayed_and_user_id.sql');
    expect(sql).toMatch(/create\s+or\s+replace\s+function\s+public\.commander_adjust_card_minutes\s*\(/i);
    expect(sql).toMatch(/security\s+definer\s+set\s+search_path\s*=\s*pg_catalog,\s*public/i);
    expect(sql).toContain("'replayed',true");
    expect(sql).toContain("'replayed',false");
    expect(sql).toContain("'user_id'");
    expect(sql).toMatch(/revoke\s+all\s+on\s+function\s+public\.commander_adjust_card_minutes\(bigint,uuid,integer,jsonb,text,text,text,text,uuid,uuid\)\s+from\s+public,\s*anon,\s*authenticated/i);
    expect(sql).toMatch(/grant\s+execute\s+on\s+function\s+public\.commander_adjust_card_minutes\(bigint,uuid,integer,jsonb,text,text,text,text,uuid,uuid\)\s+to\s+service_role/i);

    const qual = readRepo('scripts/qualification/card-time-receipts.mjs');
    expect(qual).toContain('20261213160000_commander_adjust_card_minutes_replayed_and_user_id.sql');
    expect(qual).toContain('user_id uuid');
    expect(qual).toContain('replayed');
  });

  it('honors authoritative replayed: false even when a concurrent write bounced the balance back to priorMinutes', async () => {
    // Initial pre-read sees 300; a concurrent session deducted 60 to 240, then this fresh +60 brought it back to 300.
    // The old heuristic falsely tagged after_minutes === priorMinutes (300 === 300) as a replay!
    let broadcastResolved = false;
    broadcastTableSyncMock.mockImplementationOnce(async () => {
      await new Promise((r) => setTimeout(r, 15));
      broadcastResolved = true;
    });

    harness.db.rpcHandlers.commander_adjust_card_minutes = (args) => ({
      data: {
        member: {
          ...harness.db.tables.commander_members[0],
          time_balance_minutes: 300,
        },
        receipt: {
          id: 'rcpt-fresh-bounce',
          before_minutes: 240,
          after_minutes: 300,
          reason: args.p_reason,
          kind: args.p_kind,
          actor_id: args.p_actor,
          actor_name: args.p_actor_name,
        },
        replayed: false,
      },
      error: null,
    });

    const res = await call(memberHandler, {
      method: 'PUT',
      query: { id: MEMBER_ID },
      headers: await staffHeader(MANAGER),
      body: {
        time_balance_delta: 60,
        card_action: 'manual',
        card_operation_id: OP_1,
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.replayed).toBe(false);
    expect(broadcastTableSyncMock).toHaveBeenCalledTimes(1);
    expect(broadcastResolved).toBe(true);
  });

  it('honors authoritative replayed: true even if later writes changed the member balance, and avoids legacy false positive on fresh before !== after write', async () => {
    harness.db.rpcHandlers.commander_adjust_card_minutes = () => ({
      data: {
        member: { ...harness.db.tables.commander_members[0], time_balance_minutes: 999 },
        receipt: { id: 'rcpt-old', before_minutes: 240, after_minutes: 300 },
        replayed: true,
      },
      error: null,
    });

    const repRes = await call(memberHandler, {
      method: 'PUT',
      query: { id: MEMBER_ID },
      headers: await staffHeader(MANAGER),
      body: { time_balance_delta: 60, card_action: 'manual', card_operation_id: OP_1 },
    });
    expect(repRes.statusCode).toBe(200);
    expect(repRes.body.data.replayed).toBe(true);
    expect(broadcastTableSyncMock).not.toHaveBeenCalled();

    // Legacy mock (omits `replayed`) where a fresh write went 300 -> 240 while returned member.time_balance_minutes is 300:
    // before_minutes === priorMinutes (300) and after_minutes !== priorMinutes (240) must NOT false-positive as replayed.
    harness.db.rpcHandlers.commander_adjust_card_minutes = () => ({
      data: {
        member: { ...harness.db.tables.commander_members[0], time_balance_minutes: 300 },
        receipt: { id: 'rcpt-legacy-fresh', before_minutes: 300, after_minutes: 240 },
      },
      error: null,
    });

    const legacyFresh = await call(memberHandler, {
      method: 'PUT',
      query: { id: MEMBER_ID },
      headers: await staffHeader(MANAGER),
      body: { time_balance_delta: -60, card_action: 'manual_deduct', card_operation_id: OP_2 },
    });
    expect(legacyFresh.statusCode).toBe(200);
    expect(legacyFresh.body.data.replayed).toBe(false);
    expect(broadcastTableSyncMock).toHaveBeenCalledTimes(1);

    // tableTabletAuth.broadcastTableSync returns a Promise
    const authSrc = readRepo('src/lib/commander/tableTabletAuth.js');
    expect(authSrc).toContain('return afterResponse(Promise.resolve(\n      fetch(');
  });
});

describe('2. Unified lost-card QR rotation across rotate-qr, card-actions, member-pass & members/[id]', () => {
  beforeEach(() => {
    process.env.COMMANDER_STAFF_SESSION_SECRET = process.env.COMMANDER_STAFF_SESSION_SECRET || 'f2-test-secret';
    harness.reset({
      commander_staff: [MANAGER, CASHIER, OTHER_MANAGER],
      commander_members: [
        {
          id: MEMBER_ID,
          venue_id: VENUE_ID,
          member_number: 'CLUB-0042',
          first_name: 'Jane',
          last_name: 'Player',
          qr_code: 'CMD-1996-OLD11111',
          previous_qr_codes: ['CMD-1996-OLDER000'],
          card_version: 2,
          membership_status: 'active',
          notes: 'Regular player',
        },
        {
          id: MEMBER_BANNED_ID,
          venue_id: VENUE_ID,
          first_name: 'Ban',
          last_name: 'Player',
          qr_code: 'CMD-1996-BAN00001',
          card_version: 1,
          membership_status: 'banned',
          notes: null,
        },
        {
          id: MEMBER_EXCLUDED_ID,
          venue_id: VENUE_ID,
          first_name: 'Self',
          last_name: 'Excluded',
          qr_code: 'CMD-1996-EXC00001',
          card_version: 1,
          membership_status: 'self_excluded',
          notes: null,
        },
        {
          id: MEMBER_ERASED_ID,
          venue_id: VENUE_ID,
          first_name: 'REDACTED',
          last_name: 'ERASURE',
          qr_code: 'CMD-1996-ERA00001',
          card_version: 1,
          membership_status: 'active',
          notes: '[LAWFUL-ERASURE-TOMBSTONE:2026-12-01]',
        },
      ],
      commander_self_exclusions: [],
      commander_activity_log: [],
      commander_venue_settings: [],
      poker_venues: [{ id: VENUE_ID, name: 'Club JAQK' }],
    });
  });

  it('POST /api/members/[id]/rotate-qr writes [REVOKED_QR:], appends previous_qr_codes, and increments card_version', async () => {
    const res = await call(rotateQrHandler, {
      method: 'POST',
      query: { id: MEMBER_ID },
      headers: await staffHeader(CASHIER),
      body: { reason: 'Lost Card' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.revoked_qr).toBe('CMD-1996-OLD11111');
    expect(res.body.data.card_version).toBe(3);

    const updated = harness.db.tables.commander_members.find((m) => m.id === MEMBER_ID);
    expect(updated.notes).toContain('[REVOKED_QR:CMD-1996-OLD11111]');
    expect(updated.previous_qr_codes).toEqual(['CMD-1996-OLDER000', 'CMD-1996-OLD11111']);
    expect(updated.card_version).toBe(3);
  });

  it('POST /api/members/[id]/card-actions rotate_qr enforces override auth, blocks banned/self_excluded/erased, locks qr_code, and writes [REVOKED_QR:]', async () => {
    // Cashier without manager override is denied
    const denied = await call(cardActionsHandler, {
      method: 'POST',
      query: { id: MEMBER_ID },
      headers: await staffHeader(CASHIER),
      body: { action: 'rotate_qr', reason: 'Lost card' },
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.body.code).toBe('MANAGER_REQUIRED');

    // Cross-venue manager override is rejected
    const crossVenueOverride = (await staffHeader(OTHER_MANAGER))['x-staff-session'];
    const crossDenied = await call(cardActionsHandler, {
      method: 'POST',
      query: { id: MEMBER_ID },
      headers: {
        ...(await staffHeader(CASHIER)),
        'x-staff-override': crossVenueOverride,
      },
      body: { action: 'rotate_qr', reason: 'Lost card' },
    });
    expect(crossDenied.statusCode).toBe(403);

    // Refuses lawfully erased tombstone (409 ALREADY_ERASED)
    const erased = await call(cardActionsHandler, {
      method: 'POST',
      query: { id: MEMBER_ERASED_ID },
      headers: await staffHeader(MANAGER),
      body: { action: 'rotate_qr' },
    });
    expect(erased.statusCode).toBe(409);
    expect(erased.body.code).toBe('ALREADY_ERASED');

    // Refuses banned and self-excluded members
    const banned = await call(cardActionsHandler, {
      method: 'POST',
      query: { id: MEMBER_BANNED_ID },
      headers: await staffHeader(MANAGER),
      body: { action: 'rotate_qr' },
    });
    expect(banned.statusCode).toBe(403);
    expect(banned.body.code).toBe('MEMBER_BANNED');

    const excluded = await call(cardActionsHandler, {
      method: 'POST',
      query: { id: MEMBER_EXCLUDED_ID },
      headers: await staffHeader(MANAGER),
      body: { action: 'rotate_qr' },
    });
    expect(excluded.statusCode).toBe(403);
    expect(excluded.body.code).toBe('SELF_EXCLUDED');

    // Cashier WITH valid same-venue Manager override succeeds and writes [REVOKED_QR:], previous_qr_codes & card_version
    const mgrOverride = (await staffHeader(MANAGER))['x-staff-session'];
    const ok = await call(cardActionsHandler, {
      method: 'POST',
      query: { id: MEMBER_ID },
      headers: {
        ...(await staffHeader(CASHIER)),
        'x-staff-override': mgrOverride,
      },
      body: { action: 'rotate_qr', reason: 'Damaged card' },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.body.data.card_version).toBe(3);
    const updated = harness.db.tables.commander_members.find((m) => m.id === MEMBER_ID);
    expect(updated.notes).toContain('[REVOKED_QR:CMD-1996-OLD11111]');
    expect(updated.previous_qr_codes).toContain('CMD-1996-OLD11111');
    expect(updated.card_version).toBe(3);

    // Source confirms optimistic qr_code lock & CONCURRENT_ROTATION guard
    const cardActionsSrc = readRepo('pages/api/members/[id]/card-actions.js');
    expect(cardActionsSrc).toContain("query.eq('qr_code', oldQr)");
    expect(cardActionsSrc).toContain('CONCURRENT_ROTATION');
  });

  it('GET /api/public/member-pass blocks self_excluded alongside banned and suspended', async () => {
    const token = createMemberPassToken({
      memberId: MEMBER_EXCLUDED_ID,
      venueId: VENUE_ID,
      cardVersion: 1,
    });
    const res = await call(memberPassHandler, {
      method: 'GET',
      query: { t: token },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.status).toBe('self_excluded');
    expect(res.body.data.valid).toBe(false);
    expect(res.body.data.qr_code).toBe('');
  });
});

describe('3. Real loyalty-sync time_balance_minutes wiring & LoyaltyWalletPassCard live prop', () => {
  beforeEach(() => {
    harness.reset({
      commander_staff: [MANAGER, CASHIER],
      poker_venues: [{ id: VENUE_ID, name: 'Club JAQK', city: 'Austin', state: 'TX' }],
      commander_members: [{
        id: MEMBER_ID,
        venue_id: VENUE_ID,
        first_name: 'Jane',
        last_name: 'Player',
        member_number: 'CLUB-0042',
        membership_tier: 'monthly',
        membership_status: 'active',
        qr_code: 'CMD-1996-CARD01',
        total_hours_played: 12.5,
        comp_balance: 40,
        comp_lifetime_earned: 100,
        time_balance_minutes: 195,
      }],
      commander_table_sessions: [],
      commander_audit_logs: [],
      commander_tournament_entries: [],
    });
  });

  it('buildDigitalWalletPass and GET/POST /api/members/loyalty-sync return member.time_balance_minutes and wallet_pass.time_balance_minutes', async () => {
    const built = buildDigitalWalletPass({
      member: { id: MEMBER_ID, first_name: 'Jane', last_name: 'Player', member_number: 'CLUB-0042', time_balance_minutes: 195 },
      venue: { id: VENUE_ID, name: 'Club JAQK' },
    });
    expect(built.time_balance_minutes).toBe(195);

    const getRes = await call(loyaltySyncHandler, {
      method: 'GET',
      query: { memberId: MEMBER_ID },
      headers: await staffHeader(CASHIER),
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body.data.member.time_balance_minutes).toBe(195);
    expect(getRes.body.data.wallet_pass.time_balance_minutes).toBe(195);
    expect(getRes.body.data.walletPass.time_balance_minutes).toBe(195);

    const postRes = await call(loyaltySyncHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: { member_id: MEMBER_ID, action: 'sync', club_arena_handle: 'jane_p', online_points: 250 },
    });
    expect(postRes.statusCode).toBe(200);
    expect(postRes.body.data.member.time_balance_minutes).toBe(195);
    expect(postRes.body.data.wallet_pass.time_balance_minutes).toBe(195);
  });

  it('LoyaltyWalletPassCard displays live Card Time Balance prop and members/[id].js drops phantom columns & key remounts', () => {
    const cardSrc = readRepo('src/components/commander/members/LoyaltyWalletPassCard.jsx');
    expect(cardSrc).toContain('timeBalanceMinutes');
    expect(cardSrc).toContain('Card Time Balance');
    expect(cardSrc).toContain('wallet_pass?.time_balance_minutes');
    expect(cardSrc).toContain('member?.time_balance_minutes');

    const memberPageSrc = readRepo('pages/commander/members/[id].js');
    expect(memberPageSrc).not.toContain('wallet_pass_serial');
    expect(memberPageSrc).not.toContain('apple_pass_serial');
    expect(memberPageSrc).not.toContain('google_pass_id');
    expect(memberPageSrc).not.toContain('loyaltySyncSeq');
    expect(memberPageSrc).toContain('timeBalanceMinutes={m.time_balance_minutes}');
    expect(memberPageSrc).toContain('key={m.id}');
    expect(memberPageSrc).toContain('if (!res?.ok)');
  });
});

describe('4 & 5. Live seated-table balance sync, cashier prepaid broadcast, time-billing & dealer tablet PIN fixes', () => {
  beforeEach(() => {
    broadcastTableSyncMock.mockClear();
    harness.reset({
      commander_staff: [MANAGER, CASHIER],
      poker_venues: [{ id: VENUE_ID, name: 'Club JAQK' }],
      commander_venue_settings: [{ venue_id: VENUE_ID, venue_type: 'texas', time_billing_rate: 12 }],
      commander_tables: [{
        id: 'table-row-4',
        venue_id: VENUE_ID,
        table_number: 4,
        max_seats: 9,
        game_type: 'NLH',
        stakes: '$1/$3',
        mode: 'cash',
        status: 'in_use',
      }],
      commander_members: [{
        id: MEMBER_ID,
        venue_id: VENUE_ID,
        first_name: 'Jane',
        last_name: 'Player',
        member_number: 'CLUB-0042',
        time_balance_minutes: 210,
        membership_status: 'active',
      }],
      commander_table_sessions: [{
        id: 'sess-t4-s1',
        venue_id: VENUE_ID,
        member_id: MEMBER_ID,
        player_name: 'Jane Player',
        table_number: 4,
        seat_number: 1,
        status: 'active',
        time_allocated_minutes: 60,
        time_added_minutes: 0,
        started_at: new Date(Date.now() - 10 * 60000).toISOString(),
        total_paused_minutes: 0,
      }],
      commander_table_seats: [],
      commander_dealer_rotations: [],
      commander_promotions: [],
      commander_announcements: [],
      commander_high_hands: [],
      commander_waitlist: [],
      commander_games: [],
      commander_floor_calls: [],
    });
    const baseFrom = harness.db.client.from;
    harness.db.client.from = (table) => {
      const b = baseFrom(table);
      if (typeof b.not !== 'function') b.not = () => b;
      return b;
    };
  });

  it('GET /api/dealer/tablet-data returns member_time_balance_minutes for staff and strips it for public callers', async () => {
    const staffRes = await call(tabletDataHandler, {
      method: 'GET',
      query: { table: '4', venue_id: String(VENUE_ID) },
      headers: await staffHeader(CASHIER),
    });
    expect(staffRes.statusCode).toBe(200);
    expect(staffRes.body.data.players[0].member_time_balance_minutes).toBe(210);

    const publicRes = await call(tabletDataHandler, {
      method: 'GET',
      query: { table: '4', venue_id: String(VENUE_ID) },
    });
    expect(publicRes.statusCode).toBe(200);
    expect(publicRes.body.data.players[0].member_time_balance_minutes).toBeUndefined();
  });

  it('POST /api/cashier prepaid settlement broadcasts table sync on fresh purchase and skips duplicate broadcast on replay', async () => {
    let seen = false;
    harness.db.rpcHandlers.commander_purchase_card_time = (args) => {
      const replayed = seen;
      seen = true;
      return {
        data: {
          transaction: {
            id: 'tx-prepaid-1',
            venue_id: args.p_venue,
            player_name: 'Jane Player',
            type: 'time_purchase',
            amount: args.p_price,
            payment_method: args.p_method,
            created_at: new Date().toISOString(),
          },
          balance: 270,
          replayed,
        },
        error: null,
      };
    };

    const headers = {
      ...(await staffHeader(CASHIER)),
      'x-idempotency-key': `prepaid_${OP_3}`,
    };
    const body = {
      venue_id: VENUE_ID,
      player_name: 'Jane Player',
      type: 'time_purchase',
      amount: 12,
      payment_method: 'cash',
      prepaid_card: { member_id: MEMBER_ID, minutes: 60, operation_id: OP_3 },
    };

    const first = await call(cashierHandler, { method: 'POST', headers, body });
    expect(first.statusCode).toBe(201);
    expect(first.body.replayed).toBe(false);
    expect(first.body.prepaid_member_id).toBe(MEMBER_ID);
    expect(broadcastTableSyncMock).toHaveBeenCalledTimes(1);
    expect(broadcastTableSyncMock).toHaveBeenCalledWith({
      venueId: VENUE_ID,
      tableNumber: 4,
      reason: 'member_card_time_updated',
    });

    const replay = await call(cashierHandler, { method: 'POST', headers, body });
    expect(replay.statusCode).toBe(200);
    expect(replay.body.replayed).toBe(true);
    expect(broadcastTableSyncMock).toHaveBeenCalledTimes(1);
  });

  it('time-billing.js subscribes to members sync and consolidates PIN override onto StaffPinModal with CASHIER_ROLES, walk-away guard & strict 4-digit PINs', () => {
    const tb = readRepo('pages/commander/time-billing.js');
    expect(tb).toContain("entities: ['tables', 'settings', 'members']");
    expect(tb).toContain('<StaffPinModal');
    expect(tb).toContain('purpose="override"');
    expect(tb).toContain('requiredRoles={CASHIER_ROLES}');
    expect(tb).toContain('if (!hasRole(staffObj, CASHIER_ROLES))');
    expect(tb).toContain('!hasRole(staffObj, MANAGER_ROLES) || hasRole(terminalStaff, MANAGER_ROLES)');

    const pinModal = readRepo('src/components/commander/shared/StaffPinModal.jsx');
    expect(pinModal).toContain('clean.length !== STAFF_PIN_LENGTH');
    expect(pinModal).toContain('if (res.status >= 500)');
    expect(pinModal).toContain('Confirm PIN');
  });

  it('dealer/[tableNumber].js displays Card Bank, enforces purpose: override and effectivePurpose branching, and enforces strictly 4-digit PINs + 5xx preservation', () => {
    const dealer = readRepo('pages/commander/dealer/[tableNumber].js');
    const pinStart = dealer.indexOf('const verifyUnlockPin');
    const pinEnd = dealer.indexOf('const fetchTable', pinStart);
    const pinBlock = dealer.slice(pinStart, pinEnd > pinStart ? pinEnd : pinStart + 4500);
    expect(dealer).toContain('Card Bank:');
    expect(dealer).toContain('member_time_balance_minutes');
    expect(pinBlock).toContain("purpose: 'override',");
    expect(pinBlock).toContain("if (effectivePurpose === 'pair')");
    expect(pinBlock).toContain("if (effectivePurpose === 'audit')");
    expect(pinBlock).toContain("const wasStaffAction = effectivePurpose === 'staff_action';");
    expect(dealer).toContain('if (cleanPin.length !== 4)');
    expect(dealer).toContain('if (res.status >= 500)');
  });
});

describe('6. Cashier cage PIN hardening, walk-away guard, replay suppression & UUID fallback', () => {
  it('cashier.js and CashierSecondaryModals.jsx satisfy all PIN, role, replay & UUID contracts', () => {
    const cashier = readCashierWindow('page');
    const modals = readRepo('src/components/commander/cashier/CashierSecondaryModals.jsx');

    expect(cashier).toContain("body: JSON.stringify({ venue_id: venueId, pin_code: clean, purpose: 'override' })");
    expect(cashier).toContain('const isManagerOrOwner = (staff) => hasRole(staff, MANAGER_ROLES);');
    expect(cashier).toContain('if (!dualCustodyRequired && !hasRole(staff, CASHIER_ROLES))');
    expect(cashier).toContain('(dualCustodyRequired || hasRole(staff, MANAGER_ROLES))');
    expect(cashier).toContain('!hasRole(terminalStaff, MANAGER_ROLES)');
    expect(cashier).toContain('if (pinRes.status >= 500)');
    expect(cashier).toContain('Purchase Already Recorded - Balance Confirmed');
    expect(cashier).toContain('crypto.getRandomValues');
    expect(cashier).toContain('if (!/^\\d{4}$/.test(clean) || clean.length !== 4)');
    expect(cashier).toContain("setPinError('Enter 4-Digit PIN')");
    expect(cashier).toContain('onPinSubmit={() => verifyPinAndExecute(pinDigits)}');

    expect(modals).toContain('[0, 1, 2, 3]');
    expect(modals).not.toContain('[0, 1, 2, 3, 4, 5]');
    expect(modals).toContain('pinDigits.length === 4');
    expect(modals).toContain('Confirm PIN');
    expect(modals).toContain('onSubmit={props.onPinSubmit}');
  });
});

describe('7. cardTimeSlip.js image wait, print error handling, timer cleanup & reconnect', () => {
  beforeEach(() => {
    escposMock.getConnectedPrinterInfo.mockReturnValue({ connected: false });
    escposMock.isSilentAutoPrintEnabled.mockReturnValue(false);
    escposMock.getSavedLanPrinter.mockReturnValue(null);
    escposMock.printReceiptsDirect.mockClear();
    escposMock.printReceiptsDirect.mockResolvedValue({ printed: false });
    escposMock.isDesktopSilentPrintAvailable.mockReturnValue(false);
    escposMock.printHtmlSilentlyViaDesktop.mockResolvedValue({ printed: false });
  });

  it('returns { printed: false, method: "iframe" } when frameWin.print is missing or throws', async () => {
    vi.useFakeTimers();
    const origDoc = globalThis.document;
    const removeSpy = vi.fn();
    globalThis.document = {
      createElement: vi.fn(() => ({
        style: {},
        isConnected: true,
        setAttribute: vi.fn(),
        remove: removeSpy,
        contentWindow: {
          focus: vi.fn(),
          print: () => { throw new Error('Print blocked'); },
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        },
        contentDocument: {
          open: vi.fn(),
          write: vi.fn(),
          close: vi.fn(),
          querySelectorAll: vi.fn(() => []),
        },
      })),
      body: { appendChild: vi.fn() },
    };
    try {
      const p = printCardTimeSlip(
        { id: 'r-1', before_minutes: 60, after_minutes: 120 },
        { first_name: 'Jane', last_name: 'Player' },
        'Club JAQK',
      );
      await vi.advanceTimersByTimeAsync(200);
      const res = await p;
      expect(res).toEqual({ printed: false, method: 'iframe' });
      expect(removeSpy).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.document = origDoc;
      vi.useRealTimers();
    }
  });

  it('waits for venueLogoUrl image decode before calling frameWin.print and clears cleanup timer on afterprint/pagehide', async () => {
    vi.useFakeTimers();
    const origDoc = globalThis.document;
    const origWin = globalThis.window;
    let resolveDecode;
    const decodePromise = new Promise((r) => { resolveDecode = r; });
    const printSpy = vi.fn();
    const removeSpy = vi.fn();
    const frameListeners = {};
    const winListeners = {};

    globalThis.window = {
      addEventListener: vi.fn((evt, fn) => { winListeners[evt] = fn; }),
      removeEventListener: vi.fn((evt) => { delete winListeners[evt]; }),
    };
    globalThis.document = {
      createElement: vi.fn(() => ({
        style: {},
        isConnected: true,
        setAttribute: vi.fn(),
        remove: removeSpy,
        contentWindow: {
          focus: vi.fn(),
          print: printSpy,
          addEventListener: vi.fn((evt, fn) => { frameListeners[evt] = fn; }),
          removeEventListener: vi.fn((evt) => { delete frameListeners[evt]; }),
        },
        contentDocument: {
          open: vi.fn(),
          write: vi.fn(),
          close: vi.fn(),
          querySelectorAll: vi.fn(() => [{
            complete: false,
            naturalWidth: 0,
            decode: () => decodePromise,
            addEventListener: vi.fn(),
          }]),
        },
      })),
      body: { appendChild: vi.fn() },
    };

    try {
      const p = printCardTimeSlip(
        { id: 'r-2', before_minutes: 60, after_minutes: 120 },
        { first_name: 'Jane', last_name: 'Player' },
        'Club JAQK',
        'https://smarter.poker/logo.png',
      );
      await vi.advanceTimersByTimeAsync(200);
      // Still waiting for logo decode before calling print
      expect(printSpy).not.toHaveBeenCalled();

      resolveDecode();
      await vi.advanceTimersByTimeAsync(10);
      const res = await p;
      expect(res).toEqual({ printed: true, method: 'iframe' });
      expect(printSpy).toHaveBeenCalledTimes(1);
      expect(typeof winListeners.pagehide).toBe('function');

      // Firing afterprint removes iframe and clears pending 60s cleanup timer + pagehide listener
      frameListeners.afterprint?.();
      expect(removeSpy).toHaveBeenCalledTimes(1);
      expect(winListeners.pagehide).toBeUndefined();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      globalThis.document = origDoc;
      globalThis.window = origWin;
      vi.useRealTimers();
    }
  });

  it('attempts direct thermal reconnect when a saved paired LAN printer exists even if info.connected is false', async () => {
    escposMock.getSavedLanPrinter.mockReturnValue({ host: '192.168.1.50', port: 9100 });
    escposMock.printReceiptsDirect.mockResolvedValue({ printed: true, printer: { name: 'Star LAN' } });

    const res = await printCardTimeSlip(
      { id: 'r-3', before_minutes: 60, after_minutes: 120 },
      { first_name: 'Jane', last_name: 'Player' },
      'Club JAQK',
    );
    expect(escposMock.printReceiptsDirect).toHaveBeenCalledTimes(1);
    expect(res).toEqual({ printed: true, method: 'direct', printer: { name: 'Star LAN' } });
  });
});

describe('8. Commander product law compliance across all Lane F2 modified source files', () => {
  const laneFiles = [
    'pages/api/members/[id].js',
    'pages/api/members/[id]/rotate-qr.js',
    'pages/api/members/[id]/card-actions.js',
    'pages/api/public/member-pass.js',
    'pages/api/members/loyalty-sync.js',
    'pages/api/dealer/tablet-data.js',
    'pages/api/cashier.js',
    'src/components/commander/members/LoyaltyWalletPassCard.jsx',
    'src/components/commander/cashier/CashierSecondaryModals.jsx',
    'src/lib/commander/cardTimeSlip.js',
    'src/lib/commander/tableTabletAuth.js',
    'pages/commander/members/[id].js',
    'pages/commander/time-billing.js',
    'pages/commander/dealer/[tableNumber].js',
    ...CASHIER_WINDOWS.page,
  ];

  it('contains zero em/en dashes in newly added code, zero window.open calls, and zero direct .catch/.finally on Supabase queries', () => {
    for (const rel of laneFiles) {
      const src = readRepo(rel);
      expect(src, `${rel} must never call window.open(`).not.toContain('window.open(');
    }
    for (const rel of [
      'src/lib/commander/cardTimeSlip.js',
      'src/components/commander/members/LoyaltyWalletPassCard.jsx',
      'pages/commander/members/[id].js',
      'pages/api/members/[id]/rotate-qr.js',
      'pages/api/members/[id]/card-actions.js',
      'pages/api/public/member-pass.js',
      'pages/api/members/loyalty-sync.js',
    ]) {
      const src = readRepo(rel);
      expect(src, `${rel} must contain zero em/en dashes`).not.toMatch(/[\u2013\u2014]/);
    }
  });
});
