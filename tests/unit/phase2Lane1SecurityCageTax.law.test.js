/**
 * Commander Phase-2 Lane 1 — Security, Cage, Loss-Prevention, RFID Time-Lock,
 * Jurisdiction, Payroll & Encrypted Tax Law Suite
 *
 * Covers:
 *  - P2-08: Silent Cage & Front-Desk Duress / Panic PIN
 *  - P2-09: Denomination-Level Physical Chip Inventory & Counterfeit Street-Float Detector
 *  - P2-10: Delinquent Marker, NSF / Returned-ACH & Chargeback Cage Hold Gate
 *  - P2-11: Server-Enforced RFID Hole-Card Broadcast Time-Lock Buffer (>= 15m + Dual-Custody)
 *  - P2-12: Automated House Rathole Timer Enforcement
 *  - P2-13 & P2-14: Co-Seating Collusion / Bum-Hunt Graph & ONVIF/NVR T - 30s Deep-Links
 *  - P2-15: AAMVA Barcode Checksum, Jurisdiction Age-Gate & Cross-Alias Ban Matching
 *  - P2-20: Enforceable State Jurisdiction Presets & Nightly Audit-Chain SHA-256 Root Hash
 *  - P2-24: Unified Dealer & Dual-Rate Payroll Export (Gusto / ADP / Paychex)
 *  - P2-25: Paperless Tablet e-Signature W-9 / W-2G & Dual-Custody IRS Pub 1220 FIRE Export
 *  - P2-30: Stripe Terminal Physical Tap-to-Pay + Real-Time Sub-Threshold Structuring/Fraud Alerts
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import crypto from 'node:crypto';

import {
  DURESS_HASH_PREFIX,
  hashDuressPin,
  verifyDuressPinHash,
  validateDistinctDuressPin,
  findStaffByDuressPin,
  dispatchSilentDuressAlert,
} from '../../src/lib/commander/duressPin.js';
import {
  checkActiveFinancialHold,
  enforceFinancialHoldGate,
} from '../../src/lib/commander/financialHolds.js';
import {
  normalizeChipDenominations,
  enforceCashierPreWriteGuards,
  recordCashierPostWriteSideEffects,
} from '../../src/lib/commander/ratholeGuard.js';
import {
  buildNvrClipJumpUrl,
  resolveNvrCameraTarget,
} from '../../src/lib/commander/nvrDeepLink.js';
import {
  TinCryptoError,
  encryptTinV1,
  decryptTinV1,
  computeTinHmacSha256,
  extractTinLast4,
  sanitizeTaxEventRecord,
} from '../../src/lib/commander/tinCrypto.js';
import {
  IRS_PUB1220_RECORD_LEN,
  generateIrsFireW2gBatch,
} from '../../src/lib/commander/irsFireGenerator.js';
import {
  evaluateSubThresholdVoidCluster,
  detectOffHoursEditAnomaly,
  checkAndRecordCashierFraudAlerts,
} from '../../src/lib/commander/anomalyAlerts.js';
import { summarizeChipInventoryRows } from '../../pages/api/cashier/chip-inventory.js';
import { analyzeCoSeatingCollusionGraph } from '../../pages/api/reports/collusion-graph.js';
import {
  aggregateVenuePayroll,
  formatPayrollCsv,
} from '../../pages/api/exports/payroll.js';
import { computeBusinessDayAuditChainAnchor } from '../../pages/api/close-day.js';
import {
  __setStripeTerminalClientForTests,
} from '../../pages/api/cashier/terminal-intent.js';
import {
  verifyAamvaIntegrity,
  evaluateAgeGate,
  matchCrossAliasExclusion,
} from '@smarter-poker/commander-shared/lib/idscan/idCompliance.mjs';
import {
  validateVenueSettingsForJurisdiction,
  validateGameConfigForJurisdiction,
} from '@smarter-poker/commander-shared/lib/commander/jurisdictionRules';

const ROOT = process.cwd();
const readSrc = (rel) => readFileSync(join(ROOT, rel), 'utf8');

function createMockRes() {
  const headers = {};
  const res = {
    statusCode: 200,
    body: null,
    headers,
    headersSent: false,
    setHeader(k, v) {
      headers[k.toLowerCase()] = v;
    },
    getHeader(k) {
      return headers[k.toLowerCase()];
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
    send(payload) {
      res.body = payload;
      res.headersSent = true;
      return res;
    },
  };
  return res;
}

describe('P2-08: Silent Cage & Front-Desk Duress / Panic PIN', () => {
  it('hashes duress PINs with scrypt$v1$, verifies with timingSafeEqual, and rejects primary-PIN collisions', async () => {
    const hash = hashDuressPin('8291');
    expect(hash.startsWith(DURESS_HASH_PREFIX)).toBe(true);
    expect(hash.split('$')).toHaveLength(4);
    expect(verifyDuressPinHash('8291', hash)).toBe(true);
    expect(verifyDuressPinHash('8292', hash)).toBe(false);
    expect(verifyDuressPinHash('', hash)).toBe(false);

    // Reject identical primary PIN
    const samePrimary = await validateDistinctDuressPin({
      duressPin: '4927',
      primaryPinCode: '4927',
      staffId: 'st-1',
    });
    expect(samePrimary.ok).toBe(false);

    // Reject weak repeating PINs via isEnterableStaffPin
    const weakPin = await validateDistinctDuressPin({
      duressPin: '1111',
      primaryPinCode: '4927',
      staffId: 'st-1',
    });
    expect(weakPin.ok).toBe(false);

    // Valid distinct PIN passes
    const distinct = await validateDistinctDuressPin({
      duressPin: '8291',
      primaryPinCode: '4927',
      staffId: 'st-1',
    });
    expect(distinct.ok).toBe(true);
  });

  it('finds matching staff by duress_pin_hash and dispatches silent duress + T-30s surveillance alerts while swallowing errors', async () => {
    const h1 = hashDuressPin('7391');
    const h2 = hashDuressPin('5824');
    const mockSelect = {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              not: async () => ({
                data: [
                  { id: 'staff-a', venue_id: 77, role: 'cashier', display_name: 'Alice Cage', duress_pin_hash: h1, is_active: true },
                  { id: 'staff-b', venue_id: 77, role: 'manager', display_name: 'Bob Floor', duress_pin_hash: h2, is_active: true },
                ],
                error: null,
              }),
            }),
          }),
        }),
      }),
    };

    const matched = await findStaffByDuressPin(mockSelect, { venueId: 77, candidatePin: '5824' });
    expect(matched.staff?.id).toBe('staff-b');
    const missed = await findStaffByDuressPin(mockSelect, { venueId: 77, candidatePin: '9042' });
    expect(missed.staff).toBeNull();

    // Verify dispatchSilentDuressAlert writes duress alert + critical surveillance bookmark + notification
    const inserts = [];
    const alertSb = {
      from(table) {
        if (table === 'commander_staff') {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  in: async () => ({
                    data: [{ id: 'owner-1', user_id: '00000000-0000-4000-8000-000000000099', role: 'owner' }],
                    error: null,
                  }),
                }),
              }),
            }),
          };
        }
        return {
          insert(payload) {
            inserts.push({ table, payload });
            const resp = { data: { id: 'duress-1' }, error: null };
            return {
              ...resp,
              select: () => ({
                maybeSingle: async () => resp,
              }),
            };
          },
        };
      },
    };

    const dispatched = await dispatchSilentDuressAlert({
      supabase: alertSb,
      venueId: 77,
      staff: { id: 'staff-a', display_name: 'Alice Cage', role: 'cashier' },
      surface: 'cashier',
      stationId: 'cage-window-1',
      ipAddress: '10.0.0.15',
      nvrCameraMap: {
        provider: 'verkada',
        base_url: 'https://command.verkada.com',
        cage: { main: 'cam-cage-main' },
      },
      now: new Date('2026-12-26T22:00:30.000Z'),
    });

    expect(dispatched.dispatched).toBe(true);
    const duressInsert = inserts.find((i) => i.table === 'commander_duress_alerts');
    expect(duressInsert).toBeTruthy();
    expect(duressInsert.payload.venue_id).toBe(77);
    expect(duressInsert.payload.surface).toBe('cashier');

    const survInsert = inserts.find((i) => i.table === 'commander_surveillance_bookmarks');
    expect(survInsert).toBeTruthy();
    expect(survInsert.payload.severity).toBe('critical');
    expect(survInsert.payload.clip_jump_url).toContain('https://command.verkada.com');

    // Verify failure swallowing: throwing supabase NEVER rejects to caller
    const brokenSb = {
      from() {
        throw new Error('simulated DB outage');
      },
    };
    const swallowed = await dispatchSilentDuressAlert({
      supabase: brokenSb,
      venueId: 77,
      staff: { id: 'staff-a' },
    });
    expect(swallowed.dispatched).toBe(false);

    // Source invariant: verify-pin.js never leaks `duress: true` to client payload
    const verifyPinSrc = readSrc('pages/api/staff/verify-pin.js');
    expect(verifyPinSrc).toContain('dispatchSilentDuressAlert');
    expect(verifyPinSrc).not.toMatch(/duress\s*:\s*true/);

    // Source invariant: staff/[id].js strips duress_pin_hash and exposes boolean has_duress_pin
    const staffIdSrc = readSrc('pages/api/staff/[id].js');
    expect(staffIdSrc).toContain('has_duress_pin: Boolean(duress_pin_hash)');
    expect(staffIdSrc).toContain('pin_code, pin_hash, duress_pin_hash, qr_code, ...rest');
    expect(existsSync(join(ROOT, 'pages/api/cashier/duress-alerts.js'))).toBe(true);
  });
});

describe('P2-09 & P2-12: Denomination Chip Float Detector & Automated House Rathole Timer', () => {
  it('summarizes denomination chip inventory across vault, drawer, table_tray, street_float, and retired', () => {
    const summary = summarizeChipInventoryRows([
      { denomination_cents: 10000, location_type: 'vault', delta_count: 200 },
      { denomination_cents: 10000, location_type: 'vault', delta_count: -50 },
      { denomination_cents: 10000, location_type: 'drawer', delta_count: 50 },
      { denomination_cents: 10000, location_type: 'drawer', delta_count: -10 },
      { denomination_cents: 10000, location_type: 'street_float', delta_count: 10 },
      { denomination_cents: 50000, location_type: 'retired', delta_count: 2 },
    ]);

    expect(summary.totals.vault_usd).toBe(150 * 100);
    expect(summary.totals.drawer_usd).toBe(40 * 100);
    expect(summary.totals.street_float_usd).toBe(10 * 100);
    expect(summary.totals.retired_usd).toBe(2 * 500);
    expect(normalizeChipDenominations([{ denomination_cents: 10000, count: 5 }])).toEqual([
      { denomination_cents: 10000, count: 5 },
    ]);
  });

  it('blocks rathole under-minimum return buy-ins (409 RATHOLE_MIN_BUYIN_REQUIRED) and counterfeit street-float redemptions (409 CHIP_FLOAT_ANOMALY)', async () => {
    const futureExpiry = new Date(Date.now() + 2 * 3600_000).toISOString();
    const ratholeSb = {
      from(table) {
        if (table === 'commander_rathole_locks') {
          const chain = {
            select: () => chain,
            eq: () => chain,
            gt: () => chain,
            order: () => chain,
            limit: async () => ({
              data: [
                {
                  id: 'lock-1',
                  venue_id: 42,
                  member_id: 'mem-1',
                  game_type: 'nlh',
                  stakes: '2/5',
                  departing_stack_cents: 185000,
                  consumed_at: null,
                  expires_at: futureExpiry,
                },
              ],
              error: null,
            }),
          };
          return chain;
        }
        return { insert: async () => ({ error: null }) };
      },
    };

    const buyinRes = createMockRes();
    const blockedRathole = await enforceCashierPreWriteGuards(
      ratholeSb,
      { body: { game_type: 'NLH', stakes: '2/5' }, headers: {} },
      buyinRes,
      {
        venueId: 42,
        actorStaff: { id: 'cashier-1', role: 'cashier' },
        type: 'buy_in',
        amount: 500,
        memberId: 'mem-1',
      },
    );
    expect(blockedRathole).toBe(true);
    expect(buyinRes.statusCode).toBe(409);
    expect(buyinRes.body.code).toBe('RATHOLE_MIN_BUYIN_REQUIRED');
    expect(buyinRes.body.min_return_buyin).toBe(1850);

    // Cashout counterfeit / excess street-float detection via commander_check_chip_float_redemption RPC
    const bookmarks = [];
    const floatSb = {
      rpc: async (fnName) => {
        expect(fnName).toBe('commander_check_chip_float_redemption');
        return {
          data: {
            counterfeit_or_excess_float: true,
            anomalies: [{ denomination_cents: 100000, presented_qty: 8, street_float_qty: 2, excess_qty: 6 }],
          },
          error: null,
        };
      },
      from(table) {
        if (table === 'commander_venue_settings') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: { nvr_camera_map: null }, error: null }),
              }),
            }),
          };
        }
        return {
          insert: async (payload) => {
            bookmarks.push({ table, payload });
            return { error: null };
          },
        };
      },
    };

    const cashoutRes = createMockRes();
    const blockedFloat = await enforceCashierPreWriteGuards(
      floatSb,
      {
        body: {
          chip_denominations: [{ denomination_cents: 100000, count: 8 }],
        },
        headers: {},
      },
      cashoutRes,
      {
        venueId: 42,
        actorStaff: { id: 'cashier-1', role: 'cashier' },
        type: 'cash_out',
        amount: 8000,
        memberId: 'mem-1',
      },
    );
    expect(blockedFloat).toBe(true);
    expect(cashoutRes.statusCode).toBe(409);
    expect(cashoutRes.body.code).toBe('CHIP_FLOAT_ANOMALY');
    expect(bookmarks.some((b) => b.table === 'commander_surveillance_bookmarks')).toBe(true);

    // Post-write side effects record street_float movement & rathole lock on cashout
    const postInserts = [];
    const postSb = {
      from(table) {
        if (table === 'commander_venue_settings') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: { rathole_hours: 4, rathole_lock_minutes: 240 }, error: null }),
              }),
            }),
          };
        }
        return {
          insert: async (payload) => {
            postInserts.push({ table, payload });
            return { error: null };
          },
        };
      },
    };
    await recordCashierPostWriteSideEffects(
      postSb,
      {
        body: {
          game_type: 'NLH',
          stakes: '2/5',
          chip_denominations: [{ denomination_cents: 10000, count: 12 }],
        },
      },
      {
        venueId: 42,
        actorStaff: { id: 'cashier-1' },
        type: 'cash_out',
        amount: 1200,
        memberId: 'mem-1',
      },
    );
    expect(postInserts.some((i) => i.table === 'commander_chip_inventory_ledger')).toBe(true);
    expect(postInserts.some((i) => i.table === 'commander_rathole_locks')).toBe(true);
  });
});

describe('P2-10: Delinquent Marker, NSF / Returned-ACH & Chargeback Cage Hold Gate', () => {
  it('fails open ONLY for anonymous walk-ins and blocks active holds with 403 FINANCIAL_HOLD_ACTIVE across waitlist, tournaments, and comps', async () => {
    const anonResult = await checkActiveFinancialHold({}, { venueId: 55, memberId: null, playerId: null });
    expect(anonResult.blocked).toBe(false);

    const holdSb = {
      from(table) {
        if (table === 'commander_financial_holds') {
          const chain = {
            select: () => chain,
            eq: () => chain,
            then: undefined,
          };
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  eq: async () => ({
                    data: [
                      {
                        id: 'hold-1',
                        venue_id: 55,
                        member_id: 'mem-77',
                        hold_type: 'nsf_return',
                        amount_cents: 150000,
                        status: 'active',
                        reason: 'Returned ACH Buy-In',
                      },
                    ],
                    error: null,
                  }),
                }),
              }),
            }),
          };
        }
        if (table === 'commander_members') {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({ data: { id: 'mem-77', payment_hold: true }, error: null }),
                }),
              }),
            }),
          };
        }
        return {};
      },
    };

    const active = await checkActiveFinancialHold(holdSb, {
      venueId: 55,
      memberId: 'mem-77',
    });
    expect(active.blocked).toBe(true);
    expect(active.holds).toHaveLength(1);

    const res = createMockRes();
    const blocked = enforceFinancialHoldGate(res, active);
    expect(blocked).toBe(true);
    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('FINANCIAL_HOLD_ACTIVE');
    expect(res.body.error.message).toBe('Account Has An Active Cashier Hold. Please Settle At The Cashier Cage.');

    for (const gatedRoute of [
      'pages/api/waitlist/checkin.js',
      'pages/api/tournaments/[id]/register.js',
      'pages/api/comps/redeem.js',
    ]) {
      expect(readSrc(gatedRoute)).toContain('checkActiveFinancialHold');
    }
    expect(existsSync(join(ROOT, 'pages/api/cashier/financial-holds.js'))).toBe(true);
  });
});

describe('P2-11: Server-Enforced RFID Hole-Card Broadcast Time-Lock Buffer', () => {
  it('enforces MIN_STREAM_DELAY_MINUTES = 15, dual-custody security lock disable, and RPC-only released stream hand reads', () => {
    const ingestSrc = readSrc('pages/api/public/rfid-hand-ingest.js');
    expect(ingestSrc).toMatch(/const\s+MIN_STREAM_DELAY_MINUTES\s*=\s*15\b/);
    expect(ingestSrc).toContain("from('commander_stream_hand_buffer')");
    expect(ingestSrc).toContain('release_not_before: embargoUntil');

    const streamConfigSrc = readSrc('pages/api/streaming/[tableId]/config.js');
    expect(streamConfigSrc).toContain('DUAL_CUSTODY_REQUIRED');
    expect(streamConfigSrc).toContain('verifyDualCustody');
    expect(streamConfigSrc).toContain('Two-Person Manager Approval Required To Disable Hole-Card Security Lock');

    const streamTableSrc = readSrc('pages/api/public/stream-table.js');
    expect(streamTableSrc).toContain("rpc('commander_read_released_stream_hands'");
    expect(streamTableSrc).toContain('released_rfid_hands');
    expect(streamTableSrc).not.toContain("from('commander_stream_hand_buffer')");
  });
});

describe('P2-13 & P2-14: Co-Seating Collusion / Bum-Hunt Graph & ONVIF/NVR T - 30s Deep-Links', () => {
  it('builds HTTPS-only T - 30s deep-links across UniFi Protect, Verkada, Milestone, and Hikvision and rejects http/javascript URLs', () => {
    const eventTime = '2026-12-26T20:01:00.000Z'; // epoch 1798315260000 -> T-30s = 1798315230000
    const unifiUrl = buildNvrClipJumpUrl(
      {
        provider: 'unifi_protect',
        base_url: 'https://nvr.club.example',
        tables: { '4': 'cam-tbl-4' },
      },
      { tableNumber: 4, eventUtc: eventTime, preRollSeconds: 30 },
    );
    expect(unifiUrl).toContain('https://nvr.club.example/protect/timelapse/cam-tbl-4');
    expect(unifiUrl).toContain('start=1798315230000');

    const verkadaUrl = buildNvrClipJumpUrl(
      {
        provider: 'verkada',
        base_url: 'https://command.verkada.com',
        cage: { main: 'cam-cage-1' },
      },
      { cageWindow: 'main', eventUtc: eventTime, preRollSeconds: 30 },
    );
    expect(verkadaUrl).toContain('/cameras/cam-cage-1/history');
    expect(verkadaUrl).toContain('ts=1798315230');

    // Insecure http: or javascript: base URLs must return null
    expect(
      buildNvrClipJumpUrl(
        { provider: 'verkada', base_url: 'http://insecure.local', tables: { '1': 'cam-1' } },
        { tableNumber: 1, eventUtc: eventTime },
      ),
    ).toBeNull();
    expect(
      buildNvrClipJumpUrl(
        { provider: 'generic', base_url: 'javascript:alert(1)', tables: { '1': 'cam-1' } },
        { tableNumber: 1, eventUtc: eventTime },
      ),
    ).toBeNull();
  });

  it('flags statistically abnormal co-seating pairs (shared >= 4 & Jaccard >= 0.65 or <= 5m synchronized departures) with NVR T - 30s links', () => {
    const sessions = [];
    // 4 shared sessions on tables 1..4 where Partner A and Partner B arrive together and leave within 2 minutes
    for (let i = 0; i < 4; i++) {
      const startA = new Date(Date.UTC(2026, 11, 20 + i, 18, 0, 0)).toISOString();
      const endA = new Date(Date.UTC(2026, 11, 20 + i, 21, 0, 0)).toISOString();
      const endB = new Date(Date.UTC(2026, 11, 20 + i, 21, 2, 0)).toISOString();
      sessions.push(
        { id: `sa-${i}`, member_id: 'mem-alpha', player_name: 'Alpha Player', table_number: i + 1, check_in_at: startA, check_out_at: endA },
        { id: `sb-${i}`, member_id: 'mem-bravo', player_name: 'Bravo Player', table_number: i + 1, check_in_at: startA, check_out_at: endB },
      );
    }
    // Unrelated player Charlie on 1 session only
    sessions.push({
      id: 'sc-0',
      member_id: 'mem-charlie',
      player_name: 'Charlie Solo',
      table_number: 1,
      check_in_at: '2026-12-20T18:30:00.000Z',
      check_out_at: '2026-12-20T19:30:00.000Z',
    });

    const graph = analyzeCoSeatingCollusionGraph({
      playerSessions: sessions,
      nvrCameraMap: {
        provider: 'milestone',
        base_url: 'https://vms.cardroom.example',
        tables: { '4': 'cam-table-4' },
      },
    });

    expect(graph.flagged_pairs).toHaveLength(1);
    const flagged = graph.flagged_pairs[0];
    expect(flagged.shared_sessions).toBe(4);
    expect(flagged.jaccard_overlap).toBe(1);
    expect(flagged.synchronized_departures).toBe(4);
    expect(flagged.nvr_clip_url).toContain('https://vms.cardroom.example');
  });
});

describe('P2-15: AAMVA Barcode Checksum, Jurisdiction Age-Gate & Cross-Alias Ban Matching', () => {
  it('verifies AAMVA barcodes, enforces 21+ jurisdiction age-gates, and catches banned patrons across phone/email alias changes', () => {
    const spoofedAamva = '@\n\x1e\rANSI 636000080001DL00310180DLDAQ00000000\nDCSDOE\nDACJOHN\nDBB01011990\nDBA01012030\n';
    const check = verifyAamvaIntegrity(spoofedAamva, new Date('2026-12-26T12:00:00Z'));
    expect(check.valid).toBe(false);

    // 19-year-old allowed in 18+ Texas social club, rejected in 21+ California cardroom
    expect(
      evaluateAgeGate('2007-06-01', {
        jurisdictionPreset: 'texas_social_club',
        stateCode: 'TX',
        now: new Date('2026-12-26T12:00:00Z'),
      }).allowed,
    ).toBe(true);
    const underageCa = evaluateAgeGate('2007-06-01', {
      jurisdictionPreset: 'california_cardroom',
      stateCode: 'CA',
      now: new Date('2026-12-26T12:00:00Z'),
    });
    expect(underageCa.allowed).toBe(false);
    expect(underageCa.code).toBe('UNDERAGE_PATRON');

    // Cross-alias ban match: patron changes phone, email, and drops "Jr." suffix + hyphen
    const aliasMatch = matchCrossAliasExclusion(
      {
        first_name: 'Carlos',
        last_name: 'De La Cruz',
        date_of_birth: '1988-04-15',
        phone: '5125559999',
        email: 'brandnewburner@example.com',
      },
      [
        {
          id: 'excl-1',
          first_name: 'Carlos Jr',
          last_name: 'De-La-Cruz',
          date_of_birth: '1988-04-15',
          phone: '2145550101',
          email: 'old@example.com',
          lifted_at: null,
        },
      ],
    );
    expect(aliasMatch.matched).toBe(true);
    expect(aliasMatch.matchType).toBe('dob_name_alias');

    for (const signupRoute of ['pages/api/kiosk/member-signup.js', 'pages/api/members/index.js']) {
      const src = readSrc(signupRoute);
      expect(src).toContain('verifyAamvaIntegrity');
      expect(src).toContain('evaluateAgeGate');
      expect(src).toContain('matchCrossAliasExclusion');
      expect(src).toContain('UNDERAGE_PATRON');
      expect(src).toContain('SELF_EXCLUDED_PATRON');
    }
  });
});

describe('P2-20: Enforceable State Jurisdiction Presets & Nightly Audit-Chain Root Hash Receipt', () => {
  it('rejects illegal pot rake under texas_social_club / california_cardroom and over-cap buy-ins under charity_poker', () => {
    expect(
      validateVenueSettingsForJurisdiction({
        jurisdiction_preset: 'texas_social_club',
        default_rake_percent: 10,
      }).valid,
    ).toBe(false);

    expect(
      validateGameConfigForJurisdiction(
        { rake_percent: 5, max_buyin: 500 },
        { jurisdiction_preset: 'california_cardroom' },
      ).valid,
    ).toBe(false);

    expect(
      validateGameConfigForJurisdiction(
        { rake_percent: 0, max_buyin: 500 },
        { jurisdiction_preset: 'charity_poker', charity_max_buyin: 200 },
      ).valid,
    ).toBe(false);

    expect(readSrc('pages/api/settings.js')).toContain('validateVenueSettingsForJurisdiction');
    expect(readSrc('pages/api/settings.js')).toContain('JURISDICTION_RULE_VIOLATION');
    expect(readSrc('pages/api/games/index.js')).toContain('validateGameConfigForJurisdiction');
    expect(readSrc('pages/api/games/index.js')).toContain('JURISDICTION_RULE_VIOLATION');
  });

  it('computes deterministic SHA-256 root_hash over commander_audit_logs entry_hash chain on close-day', async () => {
    const h1 = 'a'.repeat(64);
    const h2 = 'b'.repeat(64);
    const expectedRoot = crypto
      .createHash('sha256')
      .update(`venue:77|date:2026-12-26|${h1}|${h2}`, 'utf8')
      .digest('hex');

    const mockSb = {
      from(table) {
        if (table === 'commander_audit_logs') {
          const q = {
            select: () => q,
            eq: () => q,
            gte: () => q,
            lt: () => q,
            order: () => q,
            limit: async () => ({
              data: [
                { id: '1', chain_seq: 1, entry_hash: h1, created_at: '2026-12-26T14:00:00Z' },
                { id: '2', chain_seq: 2, entry_hash: h2, created_at: '2026-12-26T15:00:00Z' },
              ],
              error: null,
            }),
          };
          return q;
        }
        if (table === 'commander_audit_chain_anchors') {
          const q = {
            select: () => q,
            eq: () => q,
            maybeSingle: async () => ({
              data: {
                anchor_date: '2026-12-26',
                venue_key: 77,
                head_seq: 2,
                head_hash: h2,
                verified: true,
              },
              error: null,
            }),
          };
          return q;
        }
        if (table === 'commander_venue_settings') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: { audit_anchor_email: 'owner@club.example' }, error: null }),
              }),
            }),
          };
        }
        if (table === 'commander_notifications') {
          return {
            insert: async () => ({ error: null }),
          };
        }
        return {};
      },
      rpc: async () => ({ data: 1, error: null }),
    };

    const anchor = await computeBusinessDayAuditChainAnchor(mockSb, {
      venueId: 77,
      targetCloseDate: '2026-12-26',
      runNightlyAnchorRpc: true,
    });
    expect(anchor.root_hash).toBe(expectedRoot);
    expect(anchor.entry_count).toBe(2);
    expect(anchor.verified).toBe(true);
    expect(anchor.anchor_email_queued).toBe(true);
  });
});

describe('P2-24: Unified Dealer & Dual-Rate Payroll Export (Gusto / ADP / Paychex)', () => {
  it('aggregates dealer hours, dual-rate floor hours, downs dealt, and tokes with formula-injection CSV sanitization', () => {
    const payrollRows = aggregateVenuePayroll({
      staffRows: [
        {
          id: 'st-1',
          display_name: '=CMD("calc")',
          role: 'dualrate',
          hourly_rate_cents: 1200,
          dual_rate_floor_cents: 2400,
        },
      ],
      clockRows: [
        {
          staff_id: 'st-1',
          clock_in: '2026-12-26T12:00:00.000Z',
          clock_out: '2026-12-26T17:00:00.000Z',
          break_minutes: 0,
          hours_worked: 5,
        },
        {
          staff_id: 'st-1',
          clock_in: '2026-12-26T17:00:00.000Z',
          clock_out: '2026-12-26T21:00:00.000Z',
          break_minutes: 0,
          hours_worked: 4,
        },
      ],
      rotationRows: [
        {
          dealer_id: 'st-1',
          duration_minutes: 150, // 2.5h dealing => remaining 6.5h floor
        },
      ],
      tokeRows: [
        {
          staff_id: 'st-1',
          settlement_type: 'tournament_toke_pool',
          gross_amount_cents: 32500,
          downs_dealt: 5,
        },
      ],
    });

    expect(payrollRows).toHaveLength(1);
    const emp = payrollRows[0];
    expect(emp.total_hours).toBe(9);
    expect(emp.dealing_hours).toBe(2.5);
    expect(emp.dual_rate_floor_hours).toBe(6.5);
    expect(emp.downs_dealt).toBe(1);
    expect(emp.toke_pool_tips_usd).toBe(325);
    expect(emp.gross_wages_usd).toBe(2.5 * 12 + 6.5 * 24);
    expect(emp.total_compensation_usd).toBe(2.5 * 12 + 6.5 * 24 + 325);

    for (const fmt of ['gusto', 'adp', 'paychex']) {
      const csv = formatPayrollCsv(payrollRows, fmt, { venueId: 77, endDate: '2026-12-26' });
      // Formula-injection prefix must be neutralized with leading single quote
      expect(csv).toContain("'=CMD");
      expect(csv).not.toMatch(/(?:^|,)"?=CMD/);
    }
  });
});

describe('P2-25: Paperless Tablet e-Signature W-9 / W-2G & IRS Pub 1220 FIRE Batch Export', () => {
  const TEST_ENV = {
    ACCOUNTING_TOKEN_KEY: Buffer.alloc(32, 0x5a).toString('hex'),
  };

  it('fails closed when ACCOUNTING_TOKEN_KEY is absent, encrypts/decrypts TINs bound to venueId, and strips ciphertext from GET responses', () => {
    expect(() => encryptTinV1('123-45-6789', { venueId: 91 }, {})).toThrow(TinCryptoError);

    const ct = encryptTinV1('123-45-6789', { venueId: 91 }, TEST_ENV);
    expect(ct.startsWith('v1:')).toBe(true);
    expect(ct).not.toContain('123456789');
    expect(extractTinLast4('123-45-6789')).toBe('6789');

    const hmac = computeTinHmacSha256('123-45-6789', { venueId: 91 }, TEST_ENV);
    expect(hmac).toMatch(/^[a-f0-9]{64}$/);

    // Correct venue decrypts; cross-venue AAD mismatch fails closed
    expect(decryptTinV1(ct, { venueId: 91 }, TEST_ENV)).toBe('123456789');
    expect(() => decryptTinV1(ct, { venueId: 92 }, TEST_ENV)).toThrow(TinCryptoError);

    // sanitizeTaxEventRecord strips tin_ciphertext_v1 and tin_hmac_sha256
    const clean = sanitizeTaxEventRecord({
      id: 'ev-1',
      tin_last4: '6789',
      tin_ciphertext_v1: ct,
      tin_hmac_sha256: hmac,
      signature_sha256: 'c'.repeat(64),
    });
    expect(clean.tin_ciphertext_v1).toBeUndefined();
    expect(clean.tin_hmac_sha256).toBeUndefined();
    expect(clean.has_encrypted_tin).toBe(true);
    expect(clean.tin_last4).toBe('6789');
  });

  it('generates exact 750-character fixed-width IRS Pub 1220 T / A / B / C / F Form W-2G records', () => {
    const batch = generateIrsFireW2gBatch({
      taxYear: 2026,
      payer: {
        tcc: 'CMD01',
        ein: '12-3456789',
        name: 'Smarter Poker Club LLC',
        address: '100 Main St',
        city: 'Austin',
        state: 'TX',
        zip: '78701',
      },
      events: [
        {
          id: 'ev-101',
          recipient_tin: '987654321',
          tin_type: 'ssn',
          player_name: 'Rivera Jordan',
          winner_address: '500 Congress Ave',
          winner_city: 'Austin',
          winner_state: 'TX',
          winner_zip: '78701',
          net_amount: 12500,
          withholding_amount: 3000,
          event_type: 'tournament_win',
          event_date: '2026-12-20',
          transaction_label: 'NLH MAIN EVENT',
        },
      ],
    });

    expect(batch.recordCount).toBe(5);
    expect(batch.payeeCount).toBe(1);
    expect(batch.lines.map((l) => l[0])).toEqual(['T', 'A', 'B', 'C', 'F']);
    for (const line of batch.lines) {
      expect(line.length).toBe(IRS_PUB1220_RECORD_LEN);
    }
    // B record contains decrypted 9-digit payee TIN at positions 12..20 (0-indexed 11..20)
    expect(batch.lines[2].slice(11, 20)).toBe('987654321');
    expect(readSrc('pages/api/tax/fire-export.js')).toContain('refuseWithoutDualCustody');
  });
});

describe('P2-30: Stripe Terminal Tap-to-Pay & Real-Time Sub-Threshold Structuring/Fraud Alerts', () => {
  afterEach(() => {
    __setStripeTerminalClientForTests(null);
    vi.restoreAllMocks();
  });

  it('detects >= 2 sub-threshold voids ($1,000..$2,999.99) within 4 hours by the same cashier and off-hours edits', async () => {
    const nowMs = Date.parse('2026-12-26T20:00:00.000Z');
    const cluster = evaluateSubThresholdVoidCluster(
      [
        { id: 'v1', amount: 1450, processed_by: 'cashier-9', voided_at: '2026-12-26T18:15:00.000Z' },
        { id: 'v3', amount: 50, processed_by: 'cashier-9', voided_at: '2026-12-26T19:50:00.000Z' },
      ],
      { staffId: 'cashier-9', currentAmount: 2200, currentTxId: 'v2', nowMs },
    );
    expect(cluster.triggered).toBe(true);
    expect(cluster.count).toBe(2);
    expect(cluster.totalAmountUsd).toBe(3650);

    const offHours = detectOffHoursEditAnomaly({
      roomOpen: false,
    });
    expect(offHours.triggered).toBe(true);

    const notifications = [];
    const mockSb = {
      from(table) {
        if (table === 'commander_cash_transactions') {
          const q = {
            select: () => q,
            eq: () => q,
            gte: () => q,
            lt: () => q,
            limit: async () => ({
              data: [
                { id: 'v1', amount: 1500, processed_by: 'cashier-9', voided_at: new Date().toISOString() },
              ],
              error: null,
            }),
          };
          return q;
        }
        if (table === 'commander_notifications') {
          return {
            insert: async (payload) => {
              notifications.push(payload);
              return { error: null };
            },
          };
        }
        return {};
      },
    };

    const alerts = await checkAndRecordCashierFraudAlerts(mockSb, {
      venueId: 88,
      actorStaff: { id: 'cashier-9', display_name: 'Sam Cashier', role: 'cashier' },
      actionKind: 'void',
      amount: 1800,
      transactionId: 'v2',
    });
    expect(alerts.alerted).toBe(true);
    expect(alerts.code).toBe('SUBTHRESHOLD_VOID_STRUCTURING');
    expect(notifications).toHaveLength(1);
    expect(notifications[0].notification_type).toBe('custom');
    expect(notifications[0].metadata.alert_kind).toBe('owner_structuring_void_alert');

    // Stripe Terminal route fail-closed check
    const terminalSrc = readSrc('pages/api/cashier/terminal-intent.js');
    expect(terminalSrc).toContain('STRIPE_TERMINAL_NOT_CONFIGURED');
    expect(terminalSrc).toContain("payment_method_types: ['card_present']");
    expect(terminalSrc).toContain("capture_method: 'automatic'");
  });
});
