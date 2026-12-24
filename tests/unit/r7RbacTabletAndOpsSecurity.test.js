/**
 * Round 7 Slice R7-2 — RBAC, Table-Tablet Isolation, Comp Security, Receipt QR,
 * Cache-Control, Closed-Day/Idempotency, Pool Balance Eviction & SSRF Hardening Suite
 *
 * Regression coverage for every R7-2 root-cause fix:
 *  1. P0-3 Signed SEAT-MOVE-V2 HMAC transfer tokens (`hardwareWedge.js`, `seatTransferToken.js`)
 *     + table-tablet cross-table isolation & `denyTableStaff` on `pages/api/dealer/player-scan-in.js`
 *  2. P0-4 RBAC on `pages/api/comps/redeem.js` + physical QR scan enforcement on
 *     `pages/api/comps/kiosk-redeem.js` & lazy printer import / `qr_code` forwarding in
 *     `src/components/commander/kiosk/KioskCompRedemptionPanel.jsx`
 *  3. P1-4 End-to-end `jackpot` receipt verification across `receiptVerification.js`,
 *     `pages/api/promotions/jackpot-ledger.js`, and `pages/api/public/verify-receipt.js`
 *  4. P1-7 CDN cache poisoning prevention on `pages/api/displays/live-clock.js`
 *  5. P1-8 & P2-5 `denyTableStaff` on tournament verify/runner-request/verify-batch &
 *     `session-action.js`, closed-day + idempotency on `session-action.js add_time`,
 *     `ledger.view` RBAC on `jackpot-ledger.js` GET, and quiet-pool eviction prevention on
 *     `jackpot-ledger.js` + `solvency-forecast.js`
 *  6. P1-9 Multi-venue TV template cloning (`linked_user_id`, multi-row `commander_staff`,
 *     owner-only `commander_subscriptions`) on `pages/api/displays/templates.js`
 *  7. P2-2 Cross-venue UUID oracle elimination & conditional CAS on `pages/api/promotions/w2g-queue.js`
 *     + P2-3 DNS-rebinding SSRF prevention, redirect rejection, & optimistic CAS on
 *     `pages/api/streaming/health.js`
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetWithExtras } from './helpers/cmdbHarness';
import { resetCmdg } from './helpers/cmdgHarness';
import { installCompLedger } from './helpers/cmdiHarness';
import { clearVenueTimeZoneCache, clearVenueRolloverCache } from '../../src/lib/commander/venueTimeZone';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('../../src/lib/commander/audit', () => ({
  logAction: vi.fn(async () => null),
  logAudit: vi.fn(async () => null),
  AuditActions: {},
}));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));

import {
  buildSeatTransferToken,
  parseSeatTransferToken,
  classifyHardwareScan,
  isSeatTransferScan,
} from '../../src/lib/commander/hardwareWedge';
import {
  signSeatTransferToken,
  verifySeatTransferToken,
  getSigningSecret,
} from '../../src/lib/commander/seatTransferToken';
import {
  RECEIPT_KINDS,
  normalizeReceiptKind,
  signReceiptVerificationToken,
  verifyReceiptVerificationToken,
} from '../../src/lib/commander/receiptVerification';
import {
  signDeviceCredential,
  DEVICE_CREDENTIAL_HEADER,
} from '../../src/lib/commander/deviceCredential';

const { default: playerScanInHandler, hasActiveTableChangeAssignment } =
  await import('../../pages/api/dealer/player-scan-in.js');
const { default: sessionActionHandler } =
  await import('../../pages/api/dealer/session-action.js');
const { default: compsRedeemHandler } =
  await import('../../pages/api/comps/redeem.js');
const { default: kioskRedeemHandler } =
  await import('../../pages/api/comps/kiosk-redeem.js');
const { default: jackpotLedgerHandler } =
  await import('../../pages/api/promotions/jackpot-ledger.js');
const { default: solvencyForecastHandler } =
  await import('../../pages/api/promotions/solvency-forecast.js');
const { default: w2gQueueHandler } =
  await import('../../pages/api/promotions/w2g-queue.js');
const { default: verifyReceiptHandler } =
  await import('../../pages/api/public/verify-receipt.js');
const { default: liveClockHandler } =
  await import('../../pages/api/displays/live-clock.js');
const { default: templatesHandler } =
  await import('../../pages/api/displays/templates.js');
const { default: verifyEntryHandler } =
  await import('../../pages/api/tournaments/[id]/entries/[entryId]/verify.js');
const { default: runnerRequestHandler } =
  await import('../../pages/api/tournaments/[id]/entries/[entryId]/runner-request.js');
const { default: verifyBatchHandler } =
  await import('../../pages/api/tournaments/[id]/tables/[tableNumber]/verify-batch.js');
const {
  default: streamingHealthHandler,
  verifySafePublicHostDns,
  inspectSingleStreamHealth,
} = await import('../../pages/api/streaming/health.js');

const ROOT = join(__dirname, '..', '..');
const readSrc = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const VENUE_A = 12;
const VENUE_B = 24;
const TOURNEY_UUID = '11111111-1111-4111-8111-111111111111';
const ENTRY_UUID = '22222222-2222-4222-8222-222222222222';
const MEMBER_A_UUID = '33333333-3333-4333-8333-333333333333';
const MEMBER_B_UUID = '44444444-4444-4444-8444-444444444444';

const OWNER = staffRow('aaaa0001-0000-4000-8000-000000000001', VENUE_A, 'owner', {
  user_id: 'user-owner-a',
  display_name: 'Owner A',
});
const MANAGER = staffRow('aaaa0002-0000-4000-8000-000000000002', VENUE_A, 'manager', {
  user_id: 'user-mgr-a',
  display_name: 'Manager A',
});
const FLOOR = staffRow('aaaa0003-0000-4000-8000-000000000003', VENUE_A, 'floor', {
  user_id: 'user-floor-a',
  display_name: 'Floor A',
});
const CASHIER = staffRow('aaaa0004-0000-4000-8000-000000000004', VENUE_A, 'cashier', {
  user_id: 'user-cashier-a',
  display_name: 'Cashier A',
});
const DEALER = staffRow('aaaa0005-0000-4000-8000-000000000005', VENUE_A, 'dealer', {
  user_id: 'user-dealer-a',
  display_name: 'Dealer A',
});
const BRUSH = staffRow('aaaa0006-0000-4000-8000-000000000006', VENUE_A, 'brush', {
  user_id: 'user-brush-a',
  display_name: 'Brush A',
});
const SECURITY = staffRow('aaaa0007-0000-4000-8000-000000000007', VENUE_A, 'security', {
  user_id: 'user-security-a',
  display_name: 'Security A',
});

function makeTabletHeader(venueId, tableNumber, deviceId = `tab-${venueId}-${tableNumber}`) {
  const cred = signDeviceCredential({
    device_id: deviceId,
    venue_id: venueId,
    kind: 'tablet',
    table_number: tableNumber,
  });
  return { [DEVICE_CREDENTIAL_HEADER]: cred };
}

function makeTvHeader(venueId, deviceId = `tv-${venueId}-1`) {
  const cred = signDeviceCredential({
    device_id: deviceId,
    venue_id: venueId,
    kind: 'tv',
  });
  return { [DEVICE_CREDENTIAL_HEADER]: cred };
}

describe('1. P0-3 Signed SEAT-MOVE-V2 Token & Table-Tablet Isolation (player-scan-in)', () => {
  const prevPinSecret = process.env.COMMANDER_PIN_SESSION_SECRET;

  beforeEach(() => {
    process.env.COMMANDER_PIN_SESSION_SECRET = 'r7-2-seat-transfer-test-secret-0123456789';
  });

  afterEach(() => {
    if (prevPinSecret === undefined) delete process.env.COMMANDER_PIN_SESSION_SECRET;
    else process.env.COMMANDER_PIN_SESSION_SECRET = prevPinSecret;
  });

  it('keeps hardwareWedge.js browser-safe and parses both legacy unsigned v1 and signed v2 tokens', () => {
    const wedgeSrc = readSrc('src/lib/commander/hardwareWedge.js');
    expect(wedgeSrc).not.toMatch(/from\s+['"](?:node:)?crypto['"]/);
    expect(wedgeSrc).not.toMatch(/import\s+.*seatTransferToken/);

    const legacy = buildSeatTransferToken({
      venueId: VENUE_A,
      fromTable: 3,
      toTable: 5,
      toSeat: 2,
      memberId: MEMBER_A_UUID,
    });
    const parsedLegacy = parseSeatTransferToken(legacy);
    expect(parsedLegacy).toMatchObject({
      version: 1,
      signed: false,
      venueId: VENUE_A,
      fromTable: 3,
      toTable: 5,
      toSeat: 2,
      memberId: MEMBER_A_UUID,
    });

    const nowMs = Date.UTC(2026, 11, 13, 18, 0, 0);
    const signed = signSeatTransferToken({
      venueId: VENUE_A,
      fromTable: 3,
      toTable: 5,
      toSeat: 2,
      memberId: MEMBER_A_UUID,
      ttlSeconds: 900,
      nowMs,
    });
    expect(signed.startsWith(`SEAT-MOVE-V2-${VENUE_A}-3-5-2-${MEMBER_A_UUID}-`)).toBe(true);

    const parsedV2 = parseSeatTransferToken(signed);
    expect(parsedV2).toMatchObject({
      version: 2,
      signed: true,
      venueId: VENUE_A,
      fromTable: 3,
      toTable: 5,
      toSeat: 2,
      memberId: MEMBER_A_UUID,
    });
    expect(typeof parsedV2.exp).toBe('number');
    expect(parsedV2.sig).toMatch(/^[a-f0-9]{64}$/);

    const classified = classifyHardwareScan(signed);
    expect(classified.kind).toBe('seat_transfer');
    expect(isSeatTransferScan(classified)).toBe(true);
    expect(classified.transfer?.signed).toBe(true);

    // Verification: valid, unsigned rejected, tampered rejected, expired rejected, wrong venue/table rejected, missing secret fails closed
    expect(
      verifySeatTransferToken(signed, { expectedVenueId: VENUE_A, expectedToTable: 5, nowMs: nowMs + 60_000 })
    ).toMatchObject({ ok: true });

    expect(
      verifySeatTransferToken(legacy, { expectedVenueId: VENUE_A, expectedToTable: 5, nowMs })
    ).toMatchObject({ ok: false, status: 403, code: 'UNSIGNED_TRANSFER_TOKEN' });

    const tampered = signed.slice(0, -1) + (signed.endsWith('a') ? 'b' : 'a');
    expect(
      verifySeatTransferToken(tampered, { expectedVenueId: VENUE_A, expectedToTable: 5, nowMs })
    ).toMatchObject({ ok: false, status: 403, code: 'INVALID_TRANSFER_SIGNATURE' });

    expect(
      verifySeatTransferToken(signed, { expectedVenueId: VENUE_A, expectedToTable: 5, nowMs: nowMs + 901_000 })
    ).toMatchObject({ ok: false, status: 403, code: 'TRANSFER_TOKEN_EXPIRED' });

    expect(
      verifySeatTransferToken(signed, { expectedVenueId: VENUE_B, expectedToTable: 5, nowMs })
    ).toMatchObject({ ok: false, status: 403, code: 'CARD_OTHER_VENUE' });

    expect(
      verifySeatTransferToken(signed, { expectedVenueId: VENUE_A, expectedToTable: 8, nowMs })
    ).toMatchObject({ ok: false, status: 409, code: 'WRONG_TRANSFER_TABLE', assigned_table_number: 5 });

    // Missing signing secret fails closed on both sign and verify
    expect(getSigningSecret({})).toBeNull();
    expect(() => signSeatTransferToken({ venueId: VENUE_A, toTable: 5, memberId: MEMBER_A_UUID, env: {} })).toThrow();
    expect(
      verifySeatTransferToken(signed, { expectedVenueId: VENUE_A, expectedToTable: 5, nowMs, env: {} })
    ).toMatchObject({ ok: false, status: 503, code: 'TRANSFER_VERIFY_UNAVAILABLE' });
  });

  function seedPlayerScanIn({ deskCustomization = {}, activeSessionTable = 3 } = {}) {
    resetWithExtras({
      commander_staff: [OWNER, MANAGER, FLOOR, CASHIER, DEALER, SECURITY],
      commander_table_displays: [
        { id: 'd-tab-5', device_id: `tab-${VENUE_A}-5`, venue_id: VENUE_A, device_type: 'tablet', table_number: 5, is_active: true, config: {} },
      ],
      commander_tables: [
        { id: 'tbl-3', venue_id: VENUE_A, table_number: 3, max_seats: 9, mode: 'cash', table_purpose: 'cash', status: 'in_use' },
        { id: 'tbl-5', venue_id: VENUE_A, table_number: 5, max_seats: 9, mode: 'cash', table_purpose: 'cash', status: 'in_use' },
      ],
      commander_venue_settings: [
        { venue_id: VENUE_A, venue_type: 'texas', time_billing_rate: 12, desk_customization: deskCustomization },
      ],
      commander_members: [
        {
          id: MEMBER_A_UUID,
          venue_id: VENUE_A,
          user_id: 'usr-a',
          first_name: 'Alice',
          last_name: 'Sharp',
          qr_code: `CMD-${VENUE_A}-ALICEQR`,
          member_number: 'M-501',
          membership_status: 'active',
          time_balance_minutes: 60,
        },
      ],
      commander_self_exclusions: [],
      commander_table_sessions: [
        {
          id: 'sess-alice-1',
          venue_id: VENUE_A,
          member_id: MEMBER_A_UUID,
          player_name: 'Alice Sharp',
          table_number: activeSessionTable,
          seat_number: 4,
          status: 'active',
          time_allocated_minutes: 90,
          started_at: new Date().toISOString(),
        },
      ],
      commander_table_seats: [
        { venue_id: VENUE_A, table_number: activeSessionTable, seat_number: 4, status: 'occupied', player_name: 'Alice Sharp', member_id: MEMBER_A_UUID },
      ],
      commander_games: [],
      commander_seats: [],
    });
  }

  it('rejects cashier/security staff via denyTableStaff, blocks unsigned SEAT-MOVE & unauthorized cross-table move_existing on paired tablets, and allows signed SEAT-MOVE-V2 / active table-change / same-table move', async () => {
    seedPlayerScanIn({ activeSessionTable: 3 });

    // 1. Staff RBAC: cashier & security blocked 403 by denyTableStaff
    for (const blockedStaff of [CASHIER, SECURITY]) {
      const r = await call(playerScanInHandler, {
        method: 'POST',
        headers: await staffHeader(blockedStaff),
        body: { qr_code: `CMD-${VENUE_A}-ALICEQR`, table_number: 5, seat_number: 2, venue_id: VENUE_A },
      });
      expect(r.statusCode, blockedStaff.role).toBe(403);
    }

    const tab5Headers = makeTabletHeader(VENUE_A, 5);

    // 2. Paired tablet sending unsigned legacy SEAT-MOVE-... -> 403 UNSIGNED_TRANSFER_TOKEN
    const unsignedLegacy = buildSeatTransferToken({
      venueId: VENUE_A,
      fromTable: 3,
      toTable: 5,
      toSeat: 2,
      memberId: MEMBER_A_UUID,
    });
    const unsignedRes = await call(playerScanInHandler, {
      method: 'POST',
      headers: tab5Headers,
      body: { qr_code: unsignedLegacy, table_number: 5, seat_number: 2, venue_id: VENUE_A },
    });
    expect(unsignedRes.statusCode).toBe(403);
    expect(unsignedRes.body.code).toBe('UNSIGNED_TRANSFER_TOKEN');

    // 3. Paired tablet sending raw move_existing: true for player seated at Table 3 WITHOUT signed token or queue entry -> 403 CROSS_TABLE_MOVE_REQUIRES_AUTHORIZATION
    const rawStealRes = await call(playerScanInHandler, {
      method: 'POST',
      headers: tab5Headers,
      body: {
        qr_code: `CMD-${VENUE_A}-ALICEQR`,
        table_number: 5,
        seat_number: 2,
        venue_id: VENUE_A,
        move_existing: true,
      },
    });
    expect(rawStealRes.statusCode).toBe(403);
    expect(rawStealRes.body.code).toBe('CROSS_TABLE_MOVE_REQUIRES_AUTHORIZATION');
    expect(harness.db.tables.commander_table_sessions[0].table_number).toBe(3);

    // 4. Paired tablet with valid signed SEAT-MOVE-V2 token for WRONG source table -> 409 WRONG_TRANSFER_SOURCE_TABLE
    const wrongSourceToken = signSeatTransferToken({
      venueId: VENUE_A,
      fromTable: 8,
      toTable: 5,
      toSeat: 2,
      memberId: MEMBER_A_UUID,
    });
    const wrongSourceRes = await call(playerScanInHandler, {
      method: 'POST',
      headers: tab5Headers,
      body: { qr_code: wrongSourceToken, table_number: 5, venue_id: VENUE_A },
    });
    expect(wrongSourceRes.statusCode).toBe(409);
    expect(wrongSourceRes.body.code).toBe('WRONG_TRANSFER_SOURCE_TABLE');

    // 5. Paired tablet with valid signed SEAT-MOVE-V2 token (matching venue, fromTable 3, toTable 5) -> 200 moved!
    const validSignedToken = signSeatTransferToken({
      venueId: VENUE_A,
      fromTable: 3,
      toTable: 5,
      toSeat: 2,
      memberId: MEMBER_A_UUID,
    });
    const signedMoveRes = await call(playerScanInHandler, {
      method: 'POST',
      headers: tab5Headers,
      body: { qr_code: validSignedToken, table_number: 5, venue_id: VENUE_A },
    });
    expect(signedMoveRes.statusCode).toBe(200);
    expect(signedMoveRes.body.data.moved).toBe(true);
    expect(signedMoveRes.body.data.from_table).toBe(3);
    expect(signedMoveRes.body.data.table_number).toBe(5);
    expect(signedMoveRes.body.data.seat_number).toBe(2);

    // 6. Paired tablet same-table move_existing: true (Table 5 Seat 2 -> Table 5 Seat 7) -> 200 permitted!
    const sameTableRes = await call(playerScanInHandler, {
      method: 'POST',
      headers: tab5Headers,
      body: {
        qr_code: `CMD-${VENUE_A}-ALICEQR`,
        table_number: 5,
        seat_number: 7,
        venue_id: VENUE_A,
        move_existing: true,
      },
    });
    expect(sameTableRes.statusCode).toBe(200);
    expect(sameTableRes.body.data.table_number).toBe(5);
    expect(sameTableRes.body.data.seat_number).toBe(7);

    // 7. Paired tablet cross-table move_existing: true BACKED BY active table_change_queue assignment -> 200 permitted!
    seedPlayerScanIn({
      activeSessionTable: 3,
      deskCustomization: {
        table_change_queue: [
          {
            id: 'tc-1',
            member_id: MEMBER_A_UUID,
            player_name: 'Alice Sharp',
            from_table: 3,
            to_table: 5,
            status: 'waiting',
          },
        ],
      },
    });
    expect(
      hasActiveTableChangeAssignment(
        harness.db.tables.commander_venue_settings[0].desk_customization,
        { member: { id: MEMBER_A_UUID }, playerName: 'Alice Sharp', fromTable: 3, toTable: 5 }
      )
    ).toBe(true);
    const queuedMoveRes = await call(playerScanInHandler, {
      method: 'POST',
      headers: tab5Headers,
      body: {
        qr_code: `CMD-${VENUE_A}-ALICEQR`,
        table_number: 5,
        seat_number: 6,
        venue_id: VENUE_A,
        move_existing: true,
      },
    });
    expect(queuedMoveRes.statusCode).toBe(200);
    expect(queuedMoveRes.body.data.moved).toBe(true);
    expect(queuedMoveRes.body.data.table_number).toBe(5);
    expect(queuedMoveRes.body.data.seat_number).toBe(6);
  });
});

describe('2. P0-4 Comp Redemption RBAC & Physical QR Gate on Kiosk Comp Redeem', () => {
  beforeEach(() => {
    const db = resetWithExtras({
      commander_staff: [OWNER, MANAGER, FLOOR, CASHIER, DEALER, BRUSH, SECURITY],
      commander_venue_settings: [{ venue_id: VENUE_A, time_billing_rate: 12 }],
      commander_members: [
        {
          id: MEMBER_A_UUID,
          venue_id: VENUE_A,
          user_id: 'usr-a',
          first_name: 'Alice',
          last_name: 'Sharp',
          qr_code: `CMD-${VENUE_A}-ALICE99`,
          member_number: 'M-501',
          phone: '512-555-0101',
          comp_balance: 500,
          time_balance_minutes: 0,
          membership_status: 'active',
        },
        {
          id: MEMBER_B_UUID,
          venue_id: VENUE_A,
          user_id: 'usr-b',
          first_name: 'Bob',
          last_name: 'Other',
          qr_code: `CMD-${VENUE_A}-BOB99`,
          member_number: 'M-502',
          phone: '512-555-0102',
          comp_balance: 500,
          time_balance_minutes: 0,
          membership_status: 'active',
        },
      ],
      commander_self_exclusions: [],
      commander_comp_redemptions: [],
      commander_member_comp_log: [],
      commander_print_jobs: [],
    });
    installCompLedger(db);
  });

  it('blocks dealer/brush/security on GET and POST /api/comps/redeem while allowing cashier/floor/manager/owner', async () => {
    for (const blocked of [DEALER, BRUSH, SECURITY]) {
      const getRes = await call(compsRedeemHandler, {
        method: 'GET',
        query: { venue_id: String(VENUE_A) },
        headers: await staffHeader(blocked),
      });
      expect(getRes.statusCode, `GET ${blocked.role}`).toBe(403);

      const postRes = await call(compsRedeemHandler, {
        method: 'POST',
        headers: await staffHeader(blocked),
        body: {
          venue_id: VENUE_A,
          member_id: MEMBER_A_UUID,
          amount: 25,
          redemption_type: 'chips',
        },
      });
      expect(postRes.statusCode, `POST ${blocked.role}`).toBe(403);
    }

    // Cashier & floor allowed on GET and POST
    for (const allowed of [CASHIER, FLOOR]) {
      const getRes = await call(compsRedeemHandler, {
        method: 'GET',
        query: { venue_id: String(VENUE_A) },
        headers: await staffHeader(allowed),
      });
      expect(getRes.statusCode, `GET ${allowed.role}`).toBe(200);
    }

    const okPost = await call(compsRedeemHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: {
        venue_id: VENUE_A,
        member_id: MEMBER_A_UUID,
        amount: 25,
        redemption_type: 'chips',
        idempotency_key: 'redeem-rbac-ok-1',
      },
    });
    expect(okPost.statusCode).toBe(200);
  });

  it('requires verified physical QR card scan on kiosk-redeem for non-cashier roles, blocks UUID/phone/mismatched cards, and permits cashier/manager desk override', async () => {
    // Non-elevated kiosk session (brush / dealer / floor / security) WITHOUT qr_code -> 403 CARD_SCAN_REQUIRED
    for (const nonElevated of [BRUSH, DEALER, FLOOR, SECURITY]) {
      const noScan = await call(kioskRedeemHandler, {
        method: 'POST',
        headers: await staffHeader(nonElevated),
        body: {
          venue_id: VENUE_A,
          member_id: MEMBER_A_UUID,
          amount: 100,
          redemption_type: 'food_beverage',
          idempotency_key: `noscan-${nonElevated.role}`,
        },
      });
      expect(noScan.statusCode, nonElevated.role).toBe(403);
      expect(noScan.body.code).toBe('CARD_SCAN_REQUIRED');
    }

    const brushHeaders = await staffHeader(BRUSH);

    // Passing raw UUID as qr_code -> rejected (allowUuid: false -> 404)
    const uuidAsQr = await call(kioskRedeemHandler, {
      method: 'POST',
      headers: brushHeaders,
      body: {
        venue_id: VENUE_A,
        member_id: MEMBER_A_UUID,
        qr_code: MEMBER_A_UUID,
        amount: 20,
        redemption_type: 'food_beverage',
        idempotency_key: 'uuid-as-qr-1',
      },
    });
    expect(uuidAsQr.statusCode).toBe(404);

    // Passing phone as qr_code -> rejected (allowPhone: false -> 404)
    const phoneAsQr = await call(kioskRedeemHandler, {
      method: 'POST',
      headers: brushHeaders,
      body: {
        venue_id: VENUE_A,
        member_id: MEMBER_A_UUID,
        qr_code: '512-555-0101',
        amount: 20,
        redemption_type: 'food_beverage',
        idempotency_key: 'phone-as-qr-1',
      },
    });
    expect(phoneAsQr.statusCode).toBe(404);

    // Scanning Member B's card to drain Member A -> 403 SCAN_MEMBER_MISMATCH
    const mismatchRes = await call(kioskRedeemHandler, {
      method: 'POST',
      headers: brushHeaders,
      body: {
        venue_id: VENUE_A,
        member_id: MEMBER_A_UUID,
        qr_code: `CMD-${VENUE_A}-BOB99`,
        amount: 20,
        redemption_type: 'food_beverage',
        idempotency_key: 'mismatch-qr-1',
      },
    });
    expect(mismatchRes.statusCode).toBe(403);
    expect(mismatchRes.body.code).toBe('SCAN_MEMBER_MISMATCH');

    // Scanning Member A's real physical QR card -> 200 OK
    const validScanRes = await call(kioskRedeemHandler, {
      method: 'POST',
      headers: brushHeaders,
      body: {
        venue_id: VENUE_A,
        member_id: MEMBER_A_UUID,
        qr_code: `CMD-${VENUE_A}-ALICE99`,
        amount: 20,
        redemption_type: 'food_beverage',
        idempotency_key: 'valid-qr-1',
      },
    });
    expect(validScanRes.statusCode).toBe(200);

    // Elevated desk staff (cashier) WITHOUT qr_code -> desk override 200 OK
    const deskOverrideRes = await call(kioskRedeemHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: {
        venue_id: VENUE_A,
        member_id: MEMBER_A_UUID,
        amount: 15,
        redemption_type: 'food_beverage',
        idempotency_key: 'desk-override-1',
      },
    });
    expect(deskOverrideRes.statusCode).toBe(200);

    // KioskCompRedemptionPanel passes qr_code and lazy-loads escposPrinter + receiptTemplates
    const panelSrc = readSrc('src/components/commander/kiosk/KioskCompRedemptionPanel.jsx');
    expect(panelSrc).not.toMatch(/^\s*import\s+.*from\s+['"][^'"]*escposPrinter['"]/m);
    expect(panelSrc).not.toMatch(/^\s*import\s+.*from\s+['"][^'"]*receiptTemplates['"]/m);
    expect(panelSrc).toContain("import('../../../lib/commander/escposPrinter')");
    expect(panelSrc).toContain("import('../../../lib/commander/receiptTemplates')");
    expect(panelSrc).toContain('qr_code: scannedQr');
  });
});

describe('3. P1-4 Jackpot Pool Payout Receipt QR End-to-End Verification', () => {
  it('mints kind=jackpot in jackpot-ledger and verifies authentic payout rows from commander_jackpot_ledger', async () => {
    expect(RECEIPT_KINDS).toContain('jackpot');
    expect(normalizeReceiptKind('jackpot')).toBe('jackpot');
    expect(normalizeReceiptKind('jackpot_pool')).toBe('jackpot');

    const nowIso = new Date().toISOString();
    resetWithExtras({
      poker_venues: [{ id: VENUE_A, name: 'Club Twelve' }],
      commander_staff: [OWNER, MANAGER],
      commander_venue_settings: [
        { venue_id: VENUE_B, club_logo_url: '/foreign-club.webp' },
        { venue_id: VENUE_A, club_logo_url: '/club-twelve.webp', desk_customization: {} },
      ],
      commander_jackpot_ledger: [
        {
          id: 'jl-seed-1',
          venue_id: VENUE_A,
          pool_key: 'primary_bbj',
          entry_type: 'drop',
          amount_cents: 500000,
          balance_after_cents: 500000,
          notes: 'Daily drop',
          created_by: 'Manager A',
          created_at: nowIso,
        },
      ],
      commander_cash_transactions: [],
      commander_tax_events: [],
      commander_print_jobs: [],
      commander_audit_logs: [],
      commander_activity_log: [],
    });

    const payRes = await call(jackpotLedgerHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: {
        venue_id: VENUE_A,
        pool: 'primary_bbj',
        entry_type: 'payout',
        amount: 400,
        winner_name: 'Elena Vargas',
        note: '[Player: Elena Vargas] Quads Over Full House',
      },
    });
    expect(payRes.statusCode).toBe(200);
    const token = payRes.body.verification_token;
    expect(token).toBeTruthy();
    const decoded = verifyReceiptVerificationToken(token);
    expect(decoded).toEqual({
      valid: true,
      payload: { k: 'jackpot', id: payRes.body.data.entry.id, v: VENUE_A, a: 40000 },
    });

    // Public verify-receipt endpoint verifies the commander_jackpot_ledger row as authentic!
    const verifyRes = await call(verifyReceiptHandler, {
      method: 'GET',
      query: { t: token },
    });
    expect(verifyRes.statusCode).toBe(200);
    expect(verifyRes.body.data).toMatchObject({
      authentic: true,
      kind: 'jackpot',
      status: 'paid',
      amount: 400,
      amount_cents: 40000,
      voided: false,
      amount_mismatch: false,
      receipt_label: 'Primary Bad Beat Jackpot Payout',
      recipient_masked: 'Elena V.',
      venue_name: 'Club Twelve',
      venue_logo_url: '/club-twelve.webp',
    });

    // Non-payout ledger row ('drop') must NOT verify as an authentic payout receipt
    const dropToken = signReceiptVerificationToken({
      kind: 'jackpot',
      id: 'jl-seed-1',
      venueId: VENUE_A,
      amount: 5000,
    });
    const dropVerify = await call(verifyReceiptHandler, {
      method: 'GET',
      query: { t: dropToken },
    });
    expect(dropVerify.statusCode).toBe(200);
    expect(dropVerify.body.data).toMatchObject({
      authentic: false,
      voided: true,
      kind: 'jackpot',
    });
  });
});

describe('4. P1-7 CDN Cache-Control Protection on /api/displays/live-clock', () => {
  beforeEach(() => {
    resetCmdg({
      commander_staff: [MANAGER],
      poker_venues: [{ id: VENUE_A, name: 'Club Twelve' }],
      commander_venue_settings: [{ venue_id: VENUE_A, desk_customization: {} }],
      commander_table_displays: [
        { id: 'tv-1', device_id: `tv-${VENUE_A}-1`, venue_id: VENUE_A, device_type: 'tv', is_active: true, config: {} },
      ],
      commander_tournaments: [
        { id: TOURNEY_UUID, venue_id: VENUE_A, name: 'Nightly Freezeout', status: 'running', scheduled_start: new Date().toISOString() },
      ],
    });
  });

  it('sets private, no-store on header-derived authenticated responses and all errors, and public cache only on explicit ?venue_id= 200s', async () => {
    // 1. Explicit ?venue_id= query param -> 200 public cacheable
    const pubRes = await call(liveClockHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_A) },
    });
    expect(pubRes.statusCode).toBe(200);
    expect(pubRes.headers['cache-control']).toBe('public, max-age=5, stale-while-revalidate=10');

    // 2. No query param, venue derived from x-staff-session -> MUST be private, no-store!
    const staffDerived = await call(liveClockHandler, {
      method: 'GET',
      query: {},
      headers: await staffHeader(MANAGER),
    });
    expect(staffDerived.statusCode).toBe(200);
    expect(staffDerived.body.data.venue_id).toBe(String(VENUE_A));
    expect(staffDerived.headers['cache-control']).toBe('private, no-store');

    // 3. No query param, venue derived from x-device-credential -> MUST be private, no-store!
    const deviceDerived = await call(liveClockHandler, {
      method: 'GET',
      query: {},
      headers: makeTvHeader(VENUE_A),
    });
    expect(deviceDerived.statusCode).toBe(200);
    expect(deviceDerived.headers['cache-control']).toBe('private, no-store');

    // 4. Error responses (400 missing venue, 405 POST, 401 forged cred) -> ALWAYS private, no-store!
    const err400 = await call(liveClockHandler, { method: 'GET', query: {} });
    expect(err400.statusCode).toBe(400);
    expect(err400.headers['cache-control']).toBe('private, no-store');

    const err405 = await call(liveClockHandler, { method: 'POST', query: { venue_id: String(VENUE_A) } });
    expect(err405.statusCode).toBe(405);
    expect(err405.headers['cache-control']).toBe('private, no-store');

    const err401 = await call(liveClockHandler, {
      method: 'GET',
      query: {},
      headers: { [DEVICE_CREDENTIAL_HEADER]: 'forged.invalid-sig' },
    });
    expect(err401.statusCode).toBe(401);
    expect(err401.headers['cache-control']).toBe('private, no-store');
  });
});

describe('5. P1-8 & P2-5 Tournament/Session RBAC, Closed-Day/Idempotency & Quiet-Pool Balance Preservation', () => {
  it('enforces denyTableStaff on tournament verify, runner-request, and verify-batch while preserving paired device access', async () => {
    resetWithExtras({
      commander_staff: [DEALER, CASHIER, SECURITY],
      commander_tournaments: [
        { id: TOURNEY_UUID, venue_id: VENUE_A, name: 'Main Event', status: 'running', starting_chips: 20000, allows_rebuys: true, rebuy_amount: 100, rebuy_chips: 20000 },
      ],
      commander_tables: [
        { id: 't-1', venue_id: VENUE_A, table_number: 1, tournament_id: TOURNEY_UUID, mode: 'tournament' },
      ],
      commander_table_displays: [
        { id: 'tab-1', device_id: `tab-${VENUE_A}-1`, venue_id: VENUE_A, device_type: 'tablet', table_number: 1, is_active: true, config: {} },
      ],
      commander_tournament_entries: [
        { id: ENTRY_UUID, tournament_id: TOURNEY_UUID, player_name: 'Player One', table_number: 1, seat_number: 3, status: 'seated', current_chips: 20000, metadata: {} },
      ],
      commander_service_requests: [],
      commander_audit_logs: [],
    });

    for (const blocked of [CASHIER, SECURITY]) {
      const hdrs = await staffHeader(blocked);
      const r1 = await call(verifyEntryHandler, {
        method: 'POST',
        query: { id: TOURNEY_UUID, entryId: ENTRY_UUID },
        headers: hdrs,
        body: {},
      });
      expect(r1.statusCode, `verify ${blocked.role}`).toBe(403);

      const r2 = await call(runnerRequestHandler, {
        method: 'POST',
        query: { id: TOURNEY_UUID, entryId: ENTRY_UUID },
        headers: hdrs,
        body: { request_type: 'rebuy_runner' },
      });
      expect(r2.statusCode, `runner-request ${blocked.role}`).toBe(403);

      const r3 = await call(verifyBatchHandler, {
        method: 'POST',
        query: { id: TOURNEY_UUID, tableNumber: '1' },
        headers: hdrs,
        body: { verify_entry_ids: [ENTRY_UUID] },
      });
      expect(r3.statusCode, `verify-batch ${blocked.role}`).toBe(403);
    }

    // Paired table device credential still succeeds on verify-batch
    const devRes = await call(verifyBatchHandler, {
      method: 'POST',
      query: { id: TOURNEY_UUID, tableNumber: '1' },
      headers: makeTabletHeader(VENUE_A, 1),
      body: { verify_entry_ids: [ENTRY_UUID] },
    });
    expect(devRes.statusCode).toBe(200);
  });

  it('enforces denyTableStaff, refuseIfDayClosed, and idempotency_key deduplication on session-action add_time', async () => {
    // The venue time zone is cached per venue id; an earlier test's zone would
    // shift the business day against this UTC todayKey between 00:00 and 06:00 UTC.
    clearVenueTimeZoneCache();
    clearVenueRolloverCache(VENUE_A);
    // venueTimeZone caches a venue's zone for 10 minutes, and earlier tests in this file
    // read VENUE_A with no zone (Chicago fallback). Close both candidate business dates
    // so the result does not depend on the hour the suite runs (UTC and Chicago differ
    // from 6 PM to midnight Central).
    const todayKey = new Date().toISOString().slice(0, 10);
    const chicagoKey = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    let adjustSessionCalls = 0;
    let adjustMemberCalls = 0;

    const db = resetWithExtras({
      commander_staff: [DEALER, FLOOR, CASHIER, SECURITY],
      poker_venues: [{ id: VENUE_A, timezone: 'UTC' }],
      commander_venue_settings: [{ venue_id: VENUE_A, room_open: false }],
      commander_day_closes: [...new Set([todayKey, chicagoKey])].map((key, i) => ({ id: `dc-today-${i}`, venue_id: VENUE_A, close_date: key })),
      commander_members: [{ id: MEMBER_A_UUID, venue_id: VENUE_A, membership_status: 'active', membership_tier: 'standard' }],
      commander_tables: [{ id: 'tbl-2', venue_id: VENUE_A, table_number: 2, max_seats: 9, mode: 'cash' }],
      commander_table_sessions: [
        {
          id: 'sess-addtime-1',
          venue_id: VENUE_A,
          member_id: MEMBER_A_UUID,
          player_name: 'Alice Sharp',
          table_number: 2,
          seat_number: 1,
          status: 'active',
          time_allocated_minutes: 60,
          time_added_minutes: 0,
        },
      ],
      commander_time_purchases: [],
      commander_floor_operation_receipts: [],
    });
    db.uniqueKeys = {
      ...(db.uniqueKeys || {}),
      commander_floor_operation_receipts: ['venue_id', 'request_id'],
    };

    db.rpcHandlers.commander_adjust_session_added_minutes = (args) => {
      adjustSessionCalls += 1;
      const sess = db.tables.commander_table_sessions.find((s) => s.id === args.p_session_id);
      sess.time_added_minutes = (sess.time_added_minutes || 0) + Number(args.p_delta);
      return { data: sess.time_added_minutes, error: null };
    };
    db.rpcHandlers.commander_adjust_member_balances = () => {
      adjustMemberCalls += 1;
      return { data: null, error: null };
    };

    // 1. Cashier/security rejected 403 by denyTableStaff on pause & add_time
    for (const blocked of [CASHIER, SECURITY]) {
      const r = await call(sessionActionHandler, {
        method: 'POST',
        headers: await staffHeader(blocked),
        body: { table_number: 2, seat_number: 1, action: 'pause' },
      });
      expect(r.statusCode, blocked.role).toBe(403);
    }

    // 2. Closed business day blocks add_time with 409 DAY_CLOSED and ZERO RPC calls
    const closedRes = await call(sessionActionHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR),
      body: { table_number: 2, seat_number: 1, action: 'add_time', minutes: 60, idempotency_key: 'addtime-key-1' },
    });
    expect(closedRes.statusCode).toBe(409);
    expect(closedRes.body.code).toBe('DAY_CLOSED');
    expect(adjustSessionCalls).toBe(0);

    // 3. Reopen business day -> 1st add_time succeeds; 2nd with same idempotency_key replays without double RPC; changed minutes -> 409
    db.tables.commander_venue_settings[0].room_open = true;

    const firstAdd = await call(sessionActionHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR),
      body: { table_number: 2, seat_number: 1, action: 'add_time', minutes: 60, idempotency_key: 'addtime-key-1' },
    });
    expect(firstAdd.statusCode).toBe(200);
    expect(firstAdd.body.data.time_added_minutes).toBe(60);
    expect(adjustSessionCalls).toBe(1);
    expect(adjustMemberCalls).toBe(1);

    const replayAdd = await call(sessionActionHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR),
      body: { table_number: 2, seat_number: 1, action: 'add_time', minutes: 60, idempotency_key: 'addtime-key-1' },
    });
    expect(replayAdd.statusCode).toBe(200);
    expect(replayAdd.headers['idempotency-replayed']).toBe('true');
    expect(replayAdd.body.data.time_added_minutes).toBe(60);
    expect(adjustSessionCalls).toBe(1);
    expect(adjustMemberCalls).toBe(1);

    const changedAdd = await call(sessionActionHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR),
      body: { table_number: 2, seat_number: 1, action: 'add_time', minutes: 120, idempotency_key: 'addtime-key-1' },
    });
    expect(changedAdd.statusCode).toBe(409);
    expect(changedAdd.body.error.code).toBe('REQUEST_CHANGED');
    expect(adjustSessionCalls).toBe(1);
  });

  it('enforces ledger.view RBAC on jackpot-ledger GET and never evicts quiet pool balances on jackpot-ledger or solvency-forecast', async () => {
    const baseTime = Date.UTC(2026, 11, 1, 0, 0, 0);
    // Create 1 old quiet row for backup_bbj ($25,000) and splash_pot_pool ($4,000),
    // buried under 1,050 newer high_hand_pool drops (exceeding BOTH 200 and 1000 row limits!).
    const ledgerRows = [
      {
        id: 'jl-quiet-backup',
        venue_id: VENUE_A,
        pool_key: 'backup_bbj',
        entry_type: 'seed_in',
        amount_cents: 2500000,
        balance_after_cents: 2500000,
        created_by: 'Owner A',
        created_at: new Date(baseTime).toISOString(),
      },
      {
        id: 'jl-quiet-splash',
        venue_id: VENUE_A,
        pool_key: 'splash_pot_pool',
        entry_type: 'seed_in',
        amount_cents: 400000,
        balance_after_cents: 400000,
        created_by: 'Owner A',
        created_at: new Date(baseTime + 1000).toISOString(),
      },
    ];
    for (let i = 1; i <= 1050; i += 1) {
      ledgerRows.push({
        id: `jl-hot-hh-${i}`,
        venue_id: VENUE_A,
        pool_key: 'high_hand_pool',
        entry_type: 'drop',
        amount_cents: 100,
        balance_after_cents: i * 100,
        created_by: 'Manager A',
        created_at: new Date(baseTime + 10000 + i * 1000).toISOString(),
      });
    }

    resetWithExtras({
      commander_staff: [MANAGER, FLOOR, DEALER, BRUSH, SECURITY],
      // Stale/empty JSONB mirror ($0 for every pool) proves balances come from SQL per-pool reads!
      commander_venue_settings: [
        { venue_id: VENUE_A, desk_customization: { tc_config: { jackpot_pools: { pools: { primary_bbj: 0, backup_bbj: 0, high_hand_pool: 0, splash_pot_pool: 0 }, entries: [] } } } },
      ],
      commander_jackpot_ledger: ledgerRows,
      commander_progressive_jackpots: [
        { id: 'jp-1', venue_id: VENUE_A, name: 'Main BBJ', current_amount: 30000, seed_amount: 25000, status: 'active' },
      ],
      commander_member_comp_log: [],
      commander_comp_redemptions: [],
      commander_promotion_awards: [],
      commander_high_hands: [],
    });

    // 1. RBAC on jackpot-ledger GET: dealer/brush/security blocked 403
    for (const blocked of [DEALER, BRUSH, SECURITY]) {
      const r = await call(jackpotLedgerHandler, {
        method: 'GET',
        query: { venue_id: String(VENUE_A) },
        headers: await staffHeader(blocked),
      });
      expect(r.statusCode, blocked.role).toBe(403);
    }

    // 2. Floor GET returns ALL 4 pools' true balances (backup_bbj=$25,000 & splash_pot_pool=$4,000 NOT evicted!)
    const jlGet = await call(jackpotLedgerHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_A) },
      headers: await staffHeader(FLOOR),
    });
    expect(jlGet.statusCode).toBe(200);
    expect(jlGet.body.data.pools.backup_bbj).toBe(25000);
    expect(jlGet.body.data.pools.splash_pot_pool).toBe(4000);
    expect(jlGet.body.data.pools.high_hand_pool).toBe(1050);

    // 3. Solvency forecast ALSO retains quiet backup_bbj=$25,000 despite 1,050 newer high_hand_pool drops!
    const solGet = await call(solvencyForecastHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_A), days: '30' },
      headers: await staffHeader(FLOOR),
    });
    expect(solGet.statusCode).toBe(200);
    expect(solGet.body.data.backup_reserve_available_cents).toBe(2500000);
    expect(solGet.body.data.double_hit_house_exposure_cents).toBe(0);
  });
});

describe('6. P1-9 Multi-Venue TV Template Cloning (linked_user_id, multi-row staff, owner subscriptions)', () => {
  const VALID_TEMPLATE = {
    name: 'Group Standard Wall',
    slots: [
      {
        slot_label: 'Main Wall 1',
        display_mode: 'waitlist',
        rotation_screens: ['waitlist', 'high_hand'],
        rotation_interval: 30,
        orientation: 'landscape',
        rotation_deg: 0,
        overscan_pct: 0,
        stagger_index: 0,
        audio_chimes: true,
        voice_callouts: false,
        primary_audio: true,
      },
    ],
    room_settings: { bilingual_tv_mode: 'off' },
  };

  it('supports linked_user_id, multiple staff rows at target venue, and owner-only commander_subscriptions while blocking non-managers', async () => {
    const multiRowMgr = staffRow('bbbb0001-0000-4000-8000-000000000001', VENUE_A, 'manager', {
      user_id: null,
      linked_user_id: 'linked-uid-1',
    });
    const subOnlyOwner = staffRow('bbbb0002-0000-4000-8000-000000000002', VENUE_A, 'owner', {
      user_id: 'sub-owner-uid',
    });
    const floorOnlyMgr = staffRow('bbbb0003-0000-4000-8000-000000000003', VENUE_A, 'manager', {
      user_id: 'floor-only-uid',
    });

    resetCmdg({
      commander_staff: [
        multiRowMgr,
        subOnlyOwner,
        floorOnlyMgr,
        // Target venue B has TWO active rows for linked-uid-1 (floor + manager) -> .maybeSingle() used to crash PGRST116!
        staffRow('bbbb0010-0000-4000-8000-000000000010', VENUE_B, 'floor', { user_id: null, linked_user_id: 'linked-uid-1' }),
        staffRow('bbbb0011-0000-4000-8000-000000000011', VENUE_B, 'manager', { user_id: null, linked_user_id: 'linked-uid-1' }),
        // floorOnlyMgr only has floor role at VENUE_B
        staffRow('bbbb0012-0000-4000-8000-000000000012', VENUE_B, 'floor', { user_id: 'floor-only-uid' }),
      ],
      commander_subscriptions: [
        // subOnlyOwner owns VENUE_B via subscription with NO commander_staff row at VENUE_B
        { id: 'sub-b-1', venue_id: VENUE_B, owner_id: 'sub-owner-uid', status: 'active' },
      ],
      commander_venue_settings: [
        { venue_id: VENUE_A, desk_customization: {} },
        { venue_id: VENUE_B, desk_customization: {} },
      ],
      commander_table_displays: [
        { id: 'tv-b-1', venue_id: VENUE_B, device_id: 'tv-b-main', device_name: 'Lobby TV 1', device_type: 'tv', display_mode: 'rotation', config: {} },
      ],
    });

    // 1. Multi-row linked_user_id manager succeeds cloning to VENUE_B
    const multiRes = await call(templatesHandler, {
      method: 'POST',
      headers: await staffHeader(multiRowMgr),
      body: { action: 'clone', venue_id: VENUE_A, target_venue_id: VENUE_B, template: VALID_TEMPLATE },
    });
    expect(multiRes.statusCode).toBe(200);
    expect(multiRes.body.data.target_venue_id).toBe(VENUE_B);
    expect(multiRes.body.data.applied_count).toBe(1);

    // 2. Owner-only subscription account (no commander_staff row at VENUE_B) succeeds cloning to VENUE_B
    const subRes = await call(templatesHandler, {
      method: 'POST',
      headers: await staffHeader(subOnlyOwner),
      body: { action: 'clone', venue_id: VENUE_A, target_venue_id: VENUE_B, template: VALID_TEMPLATE },
    });
    expect(subRes.statusCode).toBe(200);
    expect(subRes.body.data.applied_count).toBe(1);

    // 3. Manager of VENUE_A who is only floor at VENUE_B is refused 403
    const deniedRes = await call(templatesHandler, {
      method: 'POST',
      headers: await staffHeader(floorOnlyMgr),
      body: { action: 'clone', venue_id: VENUE_A, target_venue_id: VENUE_B, template: VALID_TEMPLATE },
    });
    expect(deniedRes.statusCode).toBe(403);
  });
});

describe('7. P2-2 w2g-queue Oracle/CAS & P2-3 streaming/health DNS-Rebinding SSRF + Optimistic CAS', () => {
  it('eliminates cross-venue UUID existence oracle (returns 404 not 403) and enforces conditional CAS on w2g-queue', async () => {
    const nowIso = new Date().toISOString();
    resetWithExtras({
      commander_staff: [MANAGER],
      commander_tax_events: [
        {
          id: 'tx-venue-a',
          venue_id: VENUE_A,
          event_type: 'high_hand',
          event_date: '2026-12-13',
          gross_amount: 1500,
          buy_in: 0,
          net_amount: 1500,
          tin_status: null,
          w2g_generated: false,
          created_at: nowIso,
        },
        {
          id: 'tx-venue-b-secret',
          venue_id: VENUE_B,
          event_type: 'high_hand',
          event_date: '2026-12-13',
          gross_amount: 5000,
          buy_in: 0,
          net_amount: 5000,
          tin_status: null,
          w2g_generated: false,
          created_at: nowIso,
        },
      ],
    });

    const mgrHeaders = await staffHeader(MANAGER);

    // Cross-venue UUID MUST return identical 404 NOT_FOUND as a nonexistent UUID (no 403 existence oracle!)
    const crossRes = await call(w2gQueueHandler, {
      method: 'POST',
      headers: mgrHeaders,
      body: { venue_id: VENUE_A, action: 'update_tin_status', ids: ['tx-venue-b-secret'], tin_status: 'on_file' },
    });
    const missingRes = await call(w2gQueueHandler, {
      method: 'POST',
      headers: mgrHeaders,
      body: { venue_id: VENUE_A, action: 'update_tin_status', ids: ['tx-does-not-exist'], tin_status: 'on_file' },
    });
    expect(crossRes.statusCode).toBe(404);
    expect(crossRes.body.error.code).toBe('NOT_FOUND');
    expect(missingRes.statusCode).toBe(404);
    expect(missingRes.body.error.code).toBe('NOT_FOUND');

    // Simulate TOCTOU race: between SELECT and UPDATE, another request marks tx-venue-a as w2g_generated=true.
    // Intercept harness.db.client.from so the row transitions right before the CAS UPDATE runs.
    const origFrom = harness.db.client.from;
    let racedOnce = false;
    harness.db.client.from = (table) => {
      const q = origFrom(table);
      if (table === 'commander_tax_events') {
        const origUpdate = q.update.bind(q);
        q.update = (patch) => {
          if (!racedOnce) {
            racedOnce = true;
            const target = harness.db.tables.commander_tax_events.find((r) => r.id === 'tx-venue-a');
            if (target) target.w2g_generated = true;
          }
          return origUpdate(patch);
        };
      }
      return q;
    };

    try {
      const raceRes = await call(w2gQueueHandler, {
        method: 'POST',
        headers: mgrHeaders,
        body: { venue_id: VENUE_A, action: 'update_tin_status', ids: ['tx-venue-a'], tin_status: 'on_file' },
      });
      expect(raceRes.statusCode).toBe(409);
      expect(raceRes.body.error.code).toBe('CONCURRENT_STATE_CONFLICT');
      // Already-filed row's tin_status must NOT have been mutated!
      expect(harness.db.tables.commander_tax_events.find((r) => r.id === 'tx-venue-a').tin_status).toBeNull();
    } finally {
      harness.db.client.from = origFrom;
    }
  });

  it('blocks DNS-rebinding SSRF IPs & redirects in streaming/health and enforces optimistic CAS on sync_lobby_tv', async () => {
    // 1. DNS-rebinding SSRF unit checks
    const privateAnswers = [
      [{ address: '127.0.0.1', family: 4 }],
      [{ address: '169.254.169.254', family: 4 }],
      [{ address: '10.0.0.8', family: 4 }],
      [{ address: '192.168.1.1', family: 4 }],
      [{ address: '::1', family: 6 }],
      [{ address: '::ffff:169.254.169.254', family: 6 }],
      [{ address: 'fc00::1', family: 6 }],
      [{ address: 'fe80::1', family: 6 }],
      // Mixed public + private answer MUST still be rejected!
      [{ address: '93.184.216.34', family: 4 }, { address: '127.0.0.1', family: 4 }],
    ];
    for (const ans of privateAnswers) {
      const verdict = await verifySafePublicHostDns('rebind.example.com', {
        lookupImpl: async () => ans,
      });
      expect(verdict.safe, JSON.stringify(ans)).toBe(false);
    }

    // Public IPv4/IPv6 resolves safe
    const pubVerdict = await verifySafePublicHostDns('stream.example.com', {
      lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
    });
    expect(pubVerdict.safe).toBe(true);

    // 2. inspectSingleStreamHealth MUST NOT invoke fetchImpl when DNS resolves to metadata IP
    const fetchSpy = vi.fn(async () => ({ ok: true, status: 200 }));
    const ssrfRes = await inspectSingleStreamHealth(
      { table_id: 't1', table_number: 1, status: 'live', overlay_config: { watchUrl: 'https://rebind.attacker.test/live' } },
      {
        env: {},
        fetchImpl: fetchSpy,
        lookupImpl: async () => [{ address: '169.254.169.254', family: 4 }],
      }
    );
    expect(ssrfRes.reachable).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();

    // 3. inspectSingleStreamHealth MUST reject 302 redirects on custom HTTPS watchUrl
    const redirectFetch = vi.fn(async () => ({
      ok: false,
      status: 302,
      headers: { get: () => 'http://169.254.169.254/latest/meta-data/' },
    }));
    const redirectRes = await inspectSingleStreamHealth(
      { table_id: 't2', table_number: 2, status: 'live', overlay_config: { watchUrl: 'https://public.stream.example/watch' } },
      {
        env: {},
        fetchImpl: redirectFetch,
        lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
      }
    );
    expect(redirectFetch).toHaveBeenCalledTimes(1);
    expect(redirectRes.reachable).toBe(false);

    // 4. Optimistic CAS on POST /api/streaming/health action=sync_lobby_tv
    resetCmdg({
      commander_staff: [FLOOR],
      commander_table_displays: [
        {
          id: 'disp-cas',
          venue_id: VENUE_A,
          device_id: 'tv-lobby-cas',
          device_name: 'Lobby TV',
          device_type: 'tv',
          display_mode: 'waitlist',
          rotation_screens: ['waitlist'],
          rotation_interval: 30,
          config: {},
          updated_at: '2026-12-13T10:00:00.000Z',
        },
      ],
    });

    const staleRes = await call(streamingHealthHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR),
      body: {
        venue_id: VENUE_A,
        action: 'sync_lobby_tv',
        device_id: 'tv-lobby-cas',
        mode: 'live',
        expected_updated_at: '2026-12-13T09:00:00.000Z',
      },
    });
    expect(staleRes.statusCode).toBe(409);
    expect(staleRes.body.code).toBe('CONCURRENT_MODIFICATION');
    expect(harness.db.tables.commander_table_displays[0].display_mode).toBe('waitlist');
  });
});
