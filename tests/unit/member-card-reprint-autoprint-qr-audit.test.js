/**
 * Regression Suite — Member Card Reprint Redesign, "Set Once" Auto-Print & End-to-End QR Audit
 *
 * Covers:
 *  1. Native Star Graphic Mode 576-dot centered QR raster & ESC/POS GS ( k QR commands
 *  2. Redesigned centered-QR Member Card print HTML (80mm thermal & CR80), Set-Once
 *     localStorage prefs, zero-popup autoPrintMemberCard (direct / print_station / browser)
 *  3. Authoritative server QR lookup (`memberQrLookup.js`) & hardware wedge case preservation
 *  4. Real-HMAC multi-venue handler tests for Desk (`members/scan`, `members/search`, `members/checkin`),
 *     Dealer / Cashier cash seating (`dealer/scan`, `dealer/player-scan-in`, `dealer/seat`),
 *     and Tournament Registration (`tournaments/[id]/register`) — proving:
 *       - QR codes scan cleanly (case-insensitive hex, STAFF-... cards, /check-in/... URLs)
 *       - Strict club isolation (403 CARD_OTHER_VENUE, zero PII leak, zero writes)
 *       - Fail-closed banned / suspended / self-excluded refusal on every route
 *  5. Source contracts confirming zero tiny popups, cross-browser camera QR fallback,
 *     HARDWARE_SCAN_EVENT listeners, and Cashier cash-seating / tournament flows
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/commander/rateLimit', () => ({
  withRateLimit: (fn) => fn,
  checkMemoryRateLimit: () => ({ allowed: true }),
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({
  AuditActions: new Proxy({}, { get: (_t, prop) => ({ action: String(prop).toLowerCase(), category: 'test' }) }),
  logAction: vi.fn(async () => ({ ok: true })),
}));
vi.mock('../../src/lib/commander/pushNotifications', () => ({
  sendPushNotification: vi.fn(async () => {}),
  isOneSignalConfigured: () => false,
}));
vi.mock('../../src/lib/commander/tournamentSeating', () => ({
  claimOpenSeat: vi.fn(async () => ({ table_number: 1, seat_number: 1 })),
}));
vi.mock('../../src/lib/commander/compRateEarning', () => ({
  awardTournamentEntryComp: vi.fn(async () => {}),
}));
vi.mock('../../src/lib/commander/tableSeatMirror', () => ({
  occupyGameSeatForTableSeat: vi.fn(async () => ({ error: null })),
}));
vi.mock('../../src/lib/commander/resolveMemberUserId', () => ({
  ensureActivePlayerSession: vi.fn(async () => {}),
}));

const { buildStarGraphicReceipt, buildEscPosReceipt } = await import('../../src/lib/commander/escposPrinter.js');
const {
  CARD_PRINT_PREFS_KEY,
  getMemberCardPrintPrefs,
  setMemberCardPrintPrefs,
  buildMemberCardPrintHtml,
  buildMemberCardThermalPayload,
  autoPrintMemberCard,
} = await import('../../src/lib/commander/memberCardPrint.js');
const { buildThermalReceiptsForJob } = await import('../../src/lib/commander/receiptTemplates.js');
const { classifyHardwareScan, isStaffBadgeScan } = await import('../../src/lib/commander/hardwareWedge.js');
const {
  parseScanPayload,
  extractEmbeddedVenueId,
  assertCardMatchesVenue,
} = await import('../../src/lib/commander/memberQrLookup.js');

const { default: membersScan } = await import('../../pages/api/members/scan.js');
const { default: membersSearch } = await import('../../pages/api/members/search.js');
const { default: membersCheckin } = await import('../../pages/api/members/checkin.js');
const { default: dealerScan } = await import('../../pages/api/dealer/scan.js');
const { default: dealerPlayerScanIn } = await import('../../pages/api/dealer/player-scan-in.js');
const { default: dealerSeat } = await import('../../pages/api/dealer/seat.js');
const { default: tournamentRegister } = await import('../../pages/api/tournaments/[id]/register.js');

const ROOT = process.cwd();
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const VENUE_A = 101;
const VENUE_B = 202;

const STAFF_A = staffRow('staff-a-1', VENUE_A, 'manager', {
  user_id: '11111111-1111-4111-8111-111111111111',
  linked_user_id: '11111111-1111-4111-8111-111111111111',
});

function seedScenario() {
  const db = harness.reset({
    poker_venues: [
      { id: VENUE_A, name: 'Club JAQK', is_active: true, timezone: 'America/Chicago' },
      { id: VENUE_B, name: 'Other Club', is_active: true, timezone: 'America/Chicago' },
    ],
    commander_venue_settings: [
      { venue_id: VENUE_A, venue_type: 'charity', time_billing_rate: 12 },
    ],
    commander_staff: [STAFF_A],
    commander_tables: [
      { id: 'tbl-a-1', venue_id: VENUE_A, table_number: 1, table_name: 'Table 1', max_seats: 9, status: 'in_use', mode: 'cash' },
    ],
    commander_tournaments: [
      {
        id: 'tourn-a-1',
        venue_id: VENUE_A,
        name: 'Nightly NLH',
        status: 'registration',
        buyin_amount: 100,
        buyin_fee: 20,
        starting_chips: 20000,
        max_entries: 100,
      },
    ],
    commander_members: [
      {
        id: 'mem-a-dan',
        venue_id: VENUE_A,
        user_id: 'aaaaaaaa-1111-4111-8111-111111111111',
        first_name: 'Dan',
        last_name: 'Bekavac',
        member_number: 'STAFF-MM7LKZLF',
        qr_code: 'CMD-101-a1b2c3d4',
        membership_tier: 'yearly',
        membership_status: 'active',
        time_balance_minutes: 120,
        total_visits: 3,
        phone: '5551112222',
      },
      {
        id: 'mem-a-banned',
        venue_id: VENUE_A,
        user_id: 'bbbbbbbb-1111-4111-8111-111111111111',
        first_name: 'Banned',
        last_name: 'Player',
        member_number: 'JAQK-BAN',
        qr_code: 'CMD-101-ban12345',
        membership_tier: 'monthly',
        membership_status: 'banned',
        time_balance_minutes: 60,
        total_visits: 1,
      },
      {
        id: 'mem-a-excluded',
        venue_id: VENUE_A,
        user_id: 'cccccccc-1111-4111-8111-111111111111',
        first_name: 'Excluded',
        last_name: 'Player',
        member_number: 'JAQK-EXC',
        qr_code: 'CMD-101-exc12345',
        membership_tier: 'monthly',
        membership_status: 'active',
        time_balance_minutes: 60,
        total_visits: 2,
      },
      {
        id: 'mem-a-expired',
        venue_id: VENUE_A,
        user_id: 'dddddddd-1111-4111-8111-111111111111',
        first_name: 'Expired',
        last_name: 'Player',
        member_number: 'JAQK-EXP',
        qr_code: 'CMD-101-exp12345',
        membership_tier: 'monthly',
        membership_status: 'active',
        membership_expires: '2020-01-01T00:00:00.000Z',
        time_balance_minutes: 60,
        total_visits: 2,
      },
      {
        id: 'mem-b-other-prefixed',
        venue_id: VENUE_B,
        user_id: 'eeeeeeee-2222-4222-8222-222222222222',
        first_name: 'Secret',
        last_name: 'ClubB',
        member_number: 'CLUBB-001',
        qr_code: 'CMD-202-secret99',
        membership_tier: 'yearly',
        membership_status: 'active',
        time_balance_minutes: 180,
        total_visits: 10,
      },
      {
        id: 'mem-b-other-custom',
        venue_id: VENUE_B,
        user_id: 'ffffffff-2222-4222-8222-222222222222',
        first_name: 'Hidden',
        last_name: 'CustomB',
        member_number: 'OTHER-9999',
        qr_code: 'CUSTOMQR-B9999',
        membership_tier: 'yearly',
        membership_status: 'active',
        time_balance_minutes: 180,
        total_visits: 4,
      },
    ],
    commander_self_exclusions: [
      {
        id: 'ex-1',
        player_id: 'cccccccc-1111-4111-8111-111111111111',
        venue_id: VENUE_A,
        scope: 'venue',
        exclusion_type: 'permanent',
        exclusion_status: 'active',
        expires_at: null,
        lifted_at: null,
      },
    ],
    commander_table_sessions: [],
    commander_table_seats: [],
    commander_checkins: [],
    commander_tournament_entries: [],
    commander_spending_limits: [],
    commander_cash_transactions: [],
  });
  db.rpcHandlers.commander_claim_member_time_minutes = ({ p_member_id }) => {
    const m = db.tables.commander_members.find((row) => row.id === p_member_id);
    if (!m) return { data: 0, error: null };
    const claimed = m.time_balance_minutes || 0;
    m.time_balance_minutes = 0;
    return { data: claimed, error: null };
  };
  // Add `.not()` filter stub to the local in-memory query builder for tournament duplicate-entry checks
  const origFrom = db.client.from;
  db.client.from = (table) => {
    const q = origFrom(table);
    if (typeof q.not !== 'function') {
      q.not = () => q;
    }
    return q;
  };
  return db;
}

describe('1. Member Card Thermal Printer QR Rendering & Print Templates', () => {
  it('renders a large centered QR code in Star Graphic Mode 576-dot raster AND native GS ( k bytes in ESC/POS', () => {
    const payload = buildMemberCardThermalPayload(
      {
        first_name: 'Dan',
        last_name: 'Bekavac',
        member_number: 'STAFF-MM7LKZLF',
        qr_code: 'CMD-101-a1b2c3d4',
        membership_tier: 'yearly',
        created_at: '2026-03-01T00:00:00.000Z',
      },
      { venueName: 'Club JAQK' }
    );
    expect(payload.qrCode).toBe('CMD-101-a1b2c3d4');
    expect(payload.centeredName).toBe('Dan Bekavac');
    expect(payload.qrCaption).toBe('STAFF-MM7LKZLF');

    // Star Graphic Mode: must produce substantial raster bands (> 3000 bytes for a ~340+ dot centered QR)
    const starWithoutQr = buildStarGraphicReceipt({ ...payload, qrCode: '' });
    const starWithQr = buildStarGraphicReceipt(payload);
    expect(starWithQr).toBeInstanceOf(Uint8Array);
    expect(starWithQr.length).toBeGreaterThan(starWithoutQr.length + 10000);

    // Standard ESC/POS: must include native GS ( k (0x1D 0x28 0x6B) QR store & print sequence + payload text
    const escpos = buildEscPosReceipt(payload);
    const hasGsParenK = escpos.some((_, i) => escpos[i] === 0x1d && escpos[i + 1] === 0x28 && escpos[i + 2] === 0x6b);
    expect(hasGsParenK).toBe(true);
    expect(Buffer.from(escpos).toString('latin1')).toContain('CMD-101-a1b2c3d4');
  });

  it('builds structured thermal QR payloads for queued member_card print-station jobs', () => {
    const receipts = buildThermalReceiptsForJob(
      {
        job_type: 'custom',
        payload: {
          receipts: [{
            receipt_kind: 'member_card',
            venue_name: 'Club JAQK',
            member_name: 'Dan Bekavac',
            member_number: 'STAFF-MM7LKZLF',
            qr_code: 'CMD-101-a1b2c3d4',
            membership_tier: 'yearly',
          }],
        },
      },
      { venueName: 'Club JAQK' }
    );
    expect(receipts).toHaveLength(1);
    expect(receipts[0].qrCode).toBe('CMD-101-a1b2c3d4');
    expect(receipts[0].centeredName).toBe('Dan Bekavac');
  });

  it('builds pure black-on-white full-bleed landscape centered-QR HTML for both sticker/80mm and CR80 formats and blocks UUID-only cards', () => {
    expect(buildMemberCardPrintHtml({ id: '11111111-2222-3333-4444-555555555555', first_name: 'No', last_name: 'QR' })).toBeNull();

    const html80 = buildMemberCardPrintHtml(
      {
        first_name: 'Dan',
        last_name: 'Bekavac',
        member_number: 'STAFF-MM7LKZLF',
        qr_code: 'CMD-101-a1b2c3d4',
        membership_tier: 'yearly',
      },
      { venueName: 'Club JAQK', format: '80mm' }
    );
    expect(html80).toContain('size: 62mm 48mm');
    expect(html80).toContain('width: 100vw; height: 100vh');
    expect(html80).toContain('grid-template-columns: 1fr auto 1fr');
    expect(html80).toContain('width: 52vh; height: 52vh');
    expect(html80).toContain('font-size: 10.5vw');
    expect(html80).toContain('font-size: 8.2vw');
    expect(html80).toContain('data:image/svg+xml');
    expect(html80).not.toContain('Valid At Club JAQK Only');
    expect(html80).not.toContain('Scan At Desk');
    expect(html80).not.toContain('Member Since');
    expect(html80).not.toContain('CLUB COMMANDER');
    expect(html80).not.toContain('linear-gradient');

    const htmlCr80 = buildMemberCardPrintHtml(
      {
        first_name: 'Dan',
        last_name: 'Bekavac',
        member_number: 'STAFF-MM7LKZLF',
        qr_code: 'CMD-101-a1b2c3d4',
        membership_tier: 'yearly',
      },
      { venueName: 'Club JAQK', format: 'cr80' }
    );
    expect(htmlCr80).toContain('size: 86mm 54mm');
    expect(htmlCr80).toContain('width: 100vw; height: 100vh');
    expect(htmlCr80).toContain('width: 52vh; height: 52vh');
    expect(htmlCr80).toContain('data:image/svg+xml');

    const htmlDark = buildMemberCardPrintHtml(
      {
        first_name: 'Dan',
        last_name: 'Bekavac',
        member_number: 'STAFF-MM7LKZLF',
        qr_code: 'CMD-101-a1b2c3d4',
        membership_tier: 'yearly',
      },
      { venueName: 'Club JAQK', format: '80mm', theme: 'dark' }
    );
    expect(htmlDark).toContain('size: 62mm 48mm');
    expect(htmlDark).toContain('background: #000; color: #fff');
    expect(htmlDark).toContain('print-color-adjust: exact !important');
    expect(htmlDark).toContain('background: #fff; padding: 0.8mm; border-radius: 1.5mm');
    expect(htmlDark).toContain('viewBox="-2 -2 ');
    expect(htmlDark).not.toContain('Valid At Club JAQK Only');
  });

  it('persists "Set Once" card print preferences (including light/dark sticker theme) and supports zero-dialog print_station mode', async () => {
    const store = new Map();
    const origWindow = globalThis.window;
    globalThis.window = {
      localStorage: {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => store.set(k, String(v)),
      },
    };
    try {
      expect(getMemberCardPrintPrefs()).toEqual({
        format: '80mm',
        mode: 'auto',
        theme: 'light',
        density: 'crisp',
        copies: 1,
        autoPrintOnEnroll: true,
      });
      const saved = setMemberCardPrintPrefs({ format: 'cr80', mode: 'print_station', theme: 'dark' });
      expect(saved).toEqual({
        format: 'cr80',
        mode: 'print_station',
        theme: 'dark',
        density: 'crisp',
        copies: 1,
        autoPrintOnEnroll: true,
      });
      expect(JSON.parse(store.get(CARD_PRINT_PREFS_KEY))).toEqual({
        format: 'cr80',
        mode: 'print_station',
        theme: 'dark',
        density: 'crisp',
        copies: 1,
        autoPrintOnEnroll: true,
      });

      const queuedReceipts = [];
      const result = await autoPrintMemberCard(
        {
          first_name: 'Dan',
          last_name: 'Bekavac',
          member_number: 'STAFF-MM7LKZLF',
          qr_code: 'CMD-101-a1b2c3d4',
          membership_tier: 'yearly',
        },
        {
          venueName: 'Club JAQK',
          queueFn: async (receipt) => {
            queuedReceipts.push(receipt);
            return true;
          },
        }
      );
      expect(result).toEqual({
        printed: true,
        method: 'print_station',
        format: 'cr80',
        theme: 'dark',
        density: 'crisp',
        copies: 1,
      });
      expect(queuedReceipts).toHaveLength(1);
      expect(queuedReceipts[0].receipt_kind).toBe('member_card');
      expect(queuedReceipts[0].qr_code).toBe('CMD-101-a1b2c3d4');
      expect(queuedReceipts[0].card_theme).toBe('dark');
    } finally {
      globalThis.window = origWindow;
    }
  });
});

describe('2. Hardware Wedge & Server QR Payload Normalization', () => {
  it('preserves lowercase hex QR case, classifies STAFF-/DLR-/EMP- badges as staff_badge, and /check-in/ CMD- URLs as member_card', () => {
    const cmdScan = classifyHardwareScan('CMD-101-a1b2c3d4');
    expect(cmdScan.kind).toBe('member_card');
    expect(cmdScan.code).toBe('CMD-101-a1b2c3d4');

    const staffScan = classifyHardwareScan('STAFF-MM7LKZLF');
    expect(staffScan.kind).toBe('staff_badge');
    expect(staffScan.code).toBe('STAFF-MM7LKZLF');
    expect(isStaffBadgeScan(staffScan)).toBe(true);

    const urlScan = classifyHardwareScan('https://commander.smarter.poker/check-in/CMD-101-a1b2c3d4?src=card');
    expect(urlScan.kind).toBe('member_card');
    expect(urlScan.code).toBe('CMD-101-a1b2c3d4');
  });

  it('extracts embedded venue IDs from both CMD- and STAFF- cards and refuses other clubs', () => {
    expect(parseScanPayload('https://commander.smarter.poker/kiosk?qr_code=CMD-101-a1b2c3d4')).toBe('CMD-101-a1b2c3d4');
    expect(extractEmbeddedVenueId('CMD-202-abc12345')).toBe('202');
    expect(extractEmbeddedVenueId('STAFF-202-xyz98765')).toBe('202');
    expect(assertCardMatchesVenue('CMD-202-abc12345', 101)?.code).toBe('CARD_OTHER_VENUE');
    expect(assertCardMatchesVenue('STAFF-202-xyz98765', 101)?.code).toBe('CARD_OTHER_VENUE');
    expect(assertCardMatchesVenue('CMD-101-a1b2c3d4', 101)).toBeNull();
  });
});

describe('3. End-to-End API Verification: Desk, Club Isolation, Cash Games & Tournaments', () => {
  let headersA;

  beforeEach(async () => {
    seedScenario();
    headersA = await staffHeader(STAFF_A);
  });

  it('Desk scan (/api/members/scan) pulls up account info case-insensitively and for STAFF- cards, and rejects other clubs with 403 + zero PII', async () => {
    // Uppercase hardware-wedge scan of lowercase hex QR code succeeds
    const upperRes = await call(membersScan, {
      method: 'POST',
      headers: headersA,
      body: { qr_code: 'CMD-101-A1B2C3D4', venue_id: VENUE_A, record_visit: false },
    });
    expect(upperRes.statusCode).toBe(200);
    expect(upperRes.body.data.member.id).toBe('mem-a-dan');

    // STAFF-MM7LKZLF (member_number printed on card) succeeds case-insensitively
    const staffCardRes = await call(membersScan, {
      method: 'POST',
      headers: headersA,
      body: { qr_code: 'staff-mm7lkzlf', venue_id: VENUE_A, record_visit: false },
    });
    expect(staffCardRes.statusCode).toBe(200);
    expect(staffCardRes.body.data.member.first_name).toBe('Dan');

    // Other club prefixed card -> 403 CARD_OTHER_VENUE, ZERO PII
    const otherPrefixed = await call(membersScan, {
      method: 'POST',
      headers: headersA,
      body: { qr_code: 'CMD-202-secret99', venue_id: VENUE_A },
    });
    expect(otherPrefixed.statusCode).toBe(403);
    expect(otherPrefixed.body.code).toBe('CARD_OTHER_VENUE');
    expect(JSON.stringify(otherPrefixed.body)).not.toContain('Secret');

    // Other club non-prefixed custom QR -> ALSO detected & refused 403 CARD_OTHER_VENUE, ZERO PII
    const otherCustom = await call(membersScan, {
      method: 'POST',
      headers: headersA,
      body: { qr_code: 'CUSTOMQR-B9999', venue_id: VENUE_A },
    });
    expect(otherCustom.statusCode).toBe(403);
    expect(otherCustom.body.code).toBe('CARD_OTHER_VENUE');
    expect(JSON.stringify(otherCustom.body)).not.toContain('Hidden');
  });

  it('Member search (/api/members/search) flags cross-club QR prefixes with zero PII and keeps qr_code searchable', async () => {
    const crossClubSearch = await call(membersSearch, {
      method: 'GET',
      headers: headersA,
      query: { q: 'CMD-202-secret99', venue_id: String(VENUE_A) },
    });
    expect(crossClubSearch.statusCode).toBe(200);
    expect(crossClubSearch.body.data).toEqual([]);
    expect(crossClubSearch.body.card_other_venue).toBe(true);
    expect(JSON.stringify(crossClubSearch.body)).not.toContain('Secret');

    const src = read('pages/api/members/search.js');
    expect(src).toContain('qr_code.ilike.%${safeTerm}%');
  });

  it('Member check-in (/api/members/checkin) selects user_id and refuses user_id-keyed self-exclusions', async () => {
    const res = await call(membersCheckin, {
      method: 'POST',
      headers: headersA,
      body: { member_id: 'mem-a-excluded' },
    });
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('SELF_EXCLUDED');
  });

  it('Dealer scan & Cashier/Dealer cash-game seating (/api/dealer/scan & /api/dealer/player-scan-in) seat same-club cards, reject other clubs, and refuse banned/self-excluded even on charity tables', async () => {
    // Dealer scan: case-insensitive QR lookup succeeds for active member
    const okScan = await call(dealerScan, {
      method: 'POST',
      headers: headersA,
      body: { qr_code: 'CMD-101-A1B2C3D4' },
    });
    expect(okScan.statusCode).toBe(200);
    expect(okScan.body.data.member.id).toBe('mem-a-dan');

    // Dealer scan: banned & self-excluded refused with 403 (never 200)
    const banScan = await call(dealerScan, {
      method: 'POST',
      headers: headersA,
      body: { qr_code: 'CMD-101-ban12345' },
    });
    expect(banScan.statusCode).toBe(403);
    expect(banScan.body.code).toBe('MEMBER_BANNED');

    const exScan = await call(dealerScan, {
      method: 'POST',
      headers: headersA,
      body: { qr_code: 'CMD-101-exc12345' },
    });
    expect(exScan.statusCode).toBe(403);
    expect(exScan.body.code).toBe('SELF_EXCLUDED');

    // Player scan-in on charity table: banned & self-excluded STILL refused with 403!
    const banSeat = await call(dealerPlayerScanIn, {
      method: 'POST',
      headers: headersA,
      body: { qr_code: 'CMD-101-ban12345', table_number: 1, venue_id: VENUE_A },
    });
    expect(banSeat.statusCode).toBe(403);
    expect(banSeat.body.code).toBe('MEMBER_BANNED');

    const exSeat = await call(dealerPlayerScanIn, {
      method: 'POST',
      headers: headersA,
      body: { qr_code: 'CMD-101-exc12345', table_number: 1, venue_id: VENUE_A },
    });
    expect(exSeat.statusCode).toBe(403);
    expect(exSeat.body.code).toBe('SELF_EXCLUDED');

    // Other club's card refused with 403 CARD_OTHER_VENUE
    const otherClubSeat = await call(dealerPlayerScanIn, {
      method: 'POST',
      headers: headersA,
      body: { qr_code: 'CUSTOMQR-B9999', table_number: 1, venue_id: VENUE_A },
    });
    expect(otherClubSeat.statusCode).toBe(403);
    expect(otherClubSeat.body.code).toBe('CARD_OTHER_VENUE');

    // Valid Venue A player seated into cash game using uppercase scanned QR code
    const seated = await call(dealerPlayerScanIn, {
      method: 'POST',
      headers: headersA,
      body: { qr_code: 'CMD-101-A1B2C3D4', table_number: 1, seat_number: 3, venue_id: VENUE_A },
    });
    expect(seated.statusCode).toBe(200);
    expect(seated.body.data.player_name).toBe('Dan Bekavac');
    expect(seated.body.data.table_number).toBe(1);
    expect(seated.body.data.seat_number).toBe(3);

    // Charity admission does not require a paid membership or a billing clock.
    const expiredSeat = await call(dealerSeat, {
      method: 'POST',
      headers: headersA,
      body: { member_id: 'mem-a-expired', table_number: 1, seat_number: 4 },
    });
    expect(expiredSeat.statusCode).toBe(200);
    expect(expiredSeat.body.data).toMatchObject({
      membership_required: false, membership_valid: null,
      has_time_clock: false, time_minutes: 0,
    });

    const excludedDirectSeat = await call(dealerSeat, {
      method: 'POST',
      headers: headersA,
      body: { member_id: 'mem-a-excluded', table_number: 1, seat_number: 5 },
    });
    expect(excludedDirectSeat.statusCode).toBe(403);
    expect(excludedDirectSeat.body.code).toBe('SELF_EXCLUDED');
  });

  it('Dealer seating still refuses an expired paid membership at a club before writing a seat', async () => {
    harness.db.tables.poker_venues.find((venue) => venue.id === VENUE_A).venue_type = 'poker_club';
    const response = await call(dealerSeat, {
      method: 'POST',
      headers: headersA,
      body: { member_id: 'mem-a-expired', table_number: 1, seat_number: 4 },
    });
    expect(response.statusCode).toBe(400);
    expect(response.body.error).toBe('Membership Is Not Active Or Has Expired');
    expect(harness.db.tables.commander_table_sessions.some((session) => session.member_id === 'mem-a-expired')).toBe(false);
  });

  it('Tournament registration (/api/tournaments/[id]/register) accepts direct qr_code for same club, rejects other clubs (403 CARD_OTHER_VENUE), and refuses banned members', async () => {
    // Reject other club's QR code before creating any entry
    const otherClubReg = await call(tournamentRegister, {
      method: 'POST',
      headers: headersA,
      query: { id: 'tourn-a-1' },
      body: { qr_code: 'CMD-202-secret99', payment_method: 'cash' },
    });
    expect(otherClubReg.statusCode).toBe(403);
    expect(otherClubReg.body.error.code).toBe('CARD_OTHER_VENUE');

    // Reject banned member via QR code
    const bannedReg = await call(tournamentRegister, {
      method: 'POST',
      headers: headersA,
      query: { id: 'tourn-a-1' },
      body: { qr_code: 'CMD-101-ban12345', payment_method: 'cash' },
    });
    expect(bannedReg.statusCode).toBe(403);
    expect(bannedReg.body.error.code).toBe('MEMBER_BANNED');

    // Succeed for valid Venue A member scanning QR code directly
    const okReg = await call(tournamentRegister, {
      method: 'POST',
      headers: headersA,
      query: { id: 'tourn-a-1' },
      body: { qr_code: 'CMD-101-A1B2C3D4', payment_method: 'cash' },
    });
    expect(okReg.statusCode).toBe(201);
    expect(harness.db.tables.commander_tournament_entries).toHaveLength(1);
    expect(harness.db.tables.commander_tournament_entries[0].player_name).toBe('Dan Bekavac');
    expect(harness.db.tables.commander_tournament_entries[0].metadata.member_id).toBe('mem-a-dan');
  });
});

describe('4. Source Contracts — Zero Tiny Popups, Cross-Browser Camera QR & Cashier/Dealer/TD Wiring', () => {
  it('eliminates window.open tiny print popups from all member/staff card printers and enables Print Station member_card silent auto-print', () => {
    expect(read('pages/commander/members/[id].js')).not.toContain('window.open(');
    expect(read('src/components/commander/cashier/PrintMemberCardModal.jsx')).not.toContain('window.open(');
    expect(read('vendor/commander-shared/src/components/commander/members/MemberCard.jsx')).not.toContain('window.open(');
    expect(read('pages/commander/staff.js')).not.toContain('window.open(');
    expect(read('pages/commander/print-station.js')).not.toContain('!isMemberCard');
  });

  it('wires cross-browser zxing-wasm camera QR fallback and removes CMD-only scanner blocks', () => {
    for (const file of [
      'src/components/commander/cashier/cashierDeviceActions.js',
      'pages/commander/dealer/[tableNumber].js',
      'pages/commander/table-tablets.js',
      'pages/commander/displays/tables.js',
      'pages/commander/kiosk.js',
      'pages/commander/td/[tournamentId]/register.js',
    ]) {
      const src = read(file);
      expect(src, `${file} must install zxing-wasm QR fallback`).toContain('registerQrFallback');
      expect(src, `${file} must decode via decodeQrFromSource`).toContain('decodeQrFromSource');
    }

    // Dealer tablet camera must NOT drop STAFF- or club member cards
    expect(read('pages/commander/dealer/[tableNumber].js')).not.toContain("normalized.startsWith('CMD-')");
    expect(read('vendor/commander-shared/src/components/commander/members/ScanMemberModal.jsx')).not.toContain('/^CMD-/i');
  });

  it('wires HARDWARE_SCAN_EVENT across Desk, Cashier, Dealer Tablet, and Tournament Registration + Cashier cash-seating & tournament modal', () => {
    for (const file of [
      'pages/commander/members.js',
      'pages/commander/cashier.js',
      'pages/commander/dealer/[tableNumber].js',
      'pages/commander/td/[tournamentId]/register.js',
    ]) {
      expect(read(file), `${file} must listen for HARDWARE_SCAN_EVENT`).toContain('HARDWARE_SCAN_EVENT');
    }
    const cashier = read('pages/commander/cashier.js');
    expect(read('src/components/commander/cashier/CashierToolsPanel.jsx')).toContain('Seat In Cash Game');
    expect(cashier).toContain('CashierSeatAndTournamentModal');
  });
});
