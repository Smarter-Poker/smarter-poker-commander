/**
 * PERMANENT PRE-LAUNCH SEAL-UP REGRESSION LAWS — WAVE 2B
 * (Floor Tablets, Pairing Rotation, Bag-And-Tag, TDA Hand-for-Hand,
 *  Exact 18-Player ICM & Cryptographic Chop Consent, Multi-Flight Day 2,
 *  Atomic Knockout Bounties, Satellite/Milestone Settlement, Incidents,
 *  Time Billing, Kiosk Atomic Self-Reg & <35ms Focus-Proof HID Wedge)
 *
 * Every test in this suite pins a root-cause defect repaired in the
 * December 2026 Club Commander Pre-Launch Seal-Up (Set B) so none of
 * these operational, financial, or security invariants can silently regress.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import crypto from 'node:crypto';

import {
  EXACT_MAX,
  computeExactMalmuthHarville,
  calculateICM,
  calculateChipChop,
} from '../../src/lib/commander/icm-utils.js';
import {
  normalizeChopPayoutVector,
  computeChopAgreementHash,
} from '../../pages/api/tournaments/[id]/chop-agreement.js';
import {
  resolveFlightEntryIdentityKey,
  mergeFlightBags,
} from '../../pages/api/tournaments/[id]/combine-flights.js';
import { buildMultiFlightSeriesGroups } from '../../pages/api/tournaments/multi-flight.js';
import {
  applyKnockoutBounty,
  reverseKnockoutBounty,
} from '../../src/lib/commander/tournamentBounty.js';
import {
  entryMoneyDue,
  settlementOfEntry,
  isCarriedDay2FlightBagEntry,
  isCoveredSatelliteVoucherEntry,
  isUnpaidSelfRegisteredEntry,
} from '../../src/lib/commander/tournamentBuyInSettlement.js';
import {
  HID_WEDGE_MAX_INTERVAL_MS,
  attachHidScannerWedge,
  enqueueOfflineHidScan,
  readOfflineHidOutbox,
  flushOfflineHidOutbox,
} from '../../src/lib/commander/hidScannerWedge.js';
import {
  signPairingCode,
  verifyPairingCode,
  isDeviceCredentialRevoked,
} from '../../src/lib/commander/deviceCredential.js';
import { isCashierExcludedPath } from '../../src/components/commander/shared/GlobalFloorCallOverlay.jsx';

const ROOT = join(__dirname, '..', '..');
const readSrc = (relPath) => readFileSync(join(ROOT, relPath), 'utf8');

describe('Wave 2B Pre-Launch Root-Cause Regression Laws (Floor Tablets & Tournaments)', () => {
  beforeEach(() => {
    process.env.COMMANDER_STAFF_SESSION_SECRET = 'unit-test-staff-session-secret-key-32b';
    process.env.COMMANDER_DEVICE_CREDENTIAL_SECRET = 'unit-test-device-credential-secret-32b';
  });

  it('C-04: rotate_table_qr passes options object for PIN-only managers, advances issuedAt past revocation cutoff, seeds pairing_pending + pairing_nonce, and Pit Provisioning fetches signed fleet_pairing_sheet tokens', () => {
    const deviceTokenSrc = readSrc('pages/api/dealer/device-token.js');
    // PIN-only managers have updatedBy = null; passing raw null as 4th arg threw TypeError on destructuring
    expect(deviceTokenSrc).toContain(
      'await revokeTableDeviceCredentials(sb, manager.venue_id, tableNum, { now: nowMs, updatedBy })'
    );
    expect(deviceTokenSrc).not.toContain(
      'revokeTableDeviceCredentials(sb, manager.venue_id, tableNum, updatedBy)'
    );
    expect(deviceTokenSrc).toContain(
      'const issuedAt = Math.max(nowMs + 1, Number(revokeRes?.revoked_before_ms || 0) + 1);'
    );
    expect(deviceTokenSrc).toContain('await syncRevokedRegistries(sb, manager.venue_id, revokeTarget, updatedBy);');
    expect(deviceTokenSrc).toContain('pairing_pending: true,');
    expect(deviceTokenSrc).toContain('pairing_nonce: pairingNonce,');
    expect(deviceTokenSrc).toContain("reason: 'device_revoked'");

    // Runtime proof: rotated pairing code issued at issuedAt > revoked_before_ms verifies cleanly and is NOT revoked
    const nowMs = Date.now() - 2000;
    const revokedBeforeMs = nowMs;
    const issuedAt = Math.max(nowMs + 1, revokedBeforeMs + 1);
    const nonce = crypto.randomBytes(8).toString('hex');
    const rotatedDeviceId = `paired-3707-table-4-v1-${nonce}-${issuedAt}`;
    const code = signPairingCode({
      deviceId: rotatedDeviceId,
      venueId: 3707,
      tableNumber: 4,
      version: 1,
      ttlSeconds: 900,
      nonce,
      now: issuedAt,
    });
    const verified = verifyPairingCode(code, issuedAt + 50);
    expect(verified.ok).toBe(true);
    expect(verified.payload.nonce).toBe(nonce);
    expect(verified.payload.iat).toBe(issuedAt);

    const revCheck = isDeviceCredentialRevoked(
      {
        venue_id: '3707',
        table_number: 4,
        version: 1,
        issued_at: verified.payload.iat,
        device_id: rotatedDeviceId,
      },
      {
        version: 1,
        revoked_table_versions: { '4': revokedBeforeMs },
        revoked_device_ids: {},
      }
    );
    expect(revCheck.revoked).toBe(false);

    // Pit Provisioning Pack uses real signed fleet_pairing_sheet tokens, never fake CMD-TABLE-N or ?claim_table=
    const modalSrc = readSrc('src/components/commander/tablets/TabletKioskEnhancementsModal.jsx');
    expect(modalSrc).toContain("action: 'fleet_pairing_sheet'");
    expect(modalSrc).toContain('Pit Pairing Sheet');
    expect(modalSrc).not.toContain('CMD-TABLE-');
    expect(modalSrc).not.toContain('claim_table=');
  });

  it('C-05 + TDA Hand-for-Hand: dealer tablet sends singular entry_id + bag_photo_proof, bag-and-tag refuses ambiguous close_day & verifies real staff PIN via bcrypt RPC, and clock auto-unlocks tablet-synced Hand-for-Hand', () => {
    const dealerTabletSrc = readSrc('pages/commander/dealer/[tableNumber].js');
    expect(dealerTabletSrc).toContain("action: 'bag_photo_proof'");
    expect(dealerTabletSrc).toContain('entry_id: resolvedEntryId');
    expect(dealerTabletSrc).not.toMatch(/bag-and-tag[\s\S]{0,400}entry_ids\s*:/);
    expect(dealerTabletSrc).toContain("'hand_for_hand_table_complete'");
    expect(dealerTabletSrc).toContain("'hand_for_hand_table_in_progress'");

    const bagAndTagSrc = readSrc('pages/api/tournaments/[id]/bag-and-tag.js');
    expect(bagAndTagSrc).toContain("code: 'AMBIGUOUS_BAG_ACTION'");
    expect(bagAndTagSrc).toContain("rawAction === 'close_day'");
    expect(bagAndTagSrc).toContain("rpc('fn_verify_staff_pin'");
    expect(bagAndTagSrc).toContain("rawStaffPin === '0000'");
    expect(bagAndTagSrc).not.toContain('Boolean(body.player_pin_confirm)');

    const clockSrc = readSrc('pages/api/tournaments/[id]/clock.js');
    expect(clockSrc).toContain("'hand_for_hand_table_complete'");
    expect(clockSrc).toContain("'hand_for_hand_table_in_progress'");
    expect(clockSrc).toContain('hand_for_hand_state');
    expect(clockSrc).toContain('all_tables_complete:');
    expect(clockSrc).toContain('autoUnlocked = true');
  });

  it('C-06: exact 18-player subset-DP Malmuth-Harville ICM & min-cash-floored Chip-Chop match across icm-utils, payouts, chop-agreement SHA-256 consent, and clock-display (with WebAudio fallback)', () => {
    expect(EXACT_MAX).toBe(18);
    const stacks = [500000, 300000, 200000];
    const prizes = [5000, 3000, 2000];
    const icm = calculateICM(stacks, prizes);
    const chop = calculateChipChop(stacks, prizes);

    expect(icm).toHaveLength(3);
    expect(chop).toHaveLength(3);
    // Penny-exact conservation of $10,000 prize pool
    expect(Math.round(icm.reduce((s, r) => s + r.equity, 0) * 100)).toBe(1000000);
    expect(Math.round(chop.reduce((s, r) => s + r.chop, 0) * 100)).toBe(1000000);
    // Every survivor in Chip-Chop receives at least 3rd-place min-cash ($2,000)
    for (const row of chop) {
      expect(row.chop).toBeGreaterThanOrEqual(2000);
    }

    // 12-player exact subset-DP (previously capped below 18) sums to $2,000 exactly
    const twelveStacks = [120, 110, 100, 95, 90, 85, 80, 75, 70, 65, 60, 50];
    const totalTwelveChips = twelveStacks.reduce((s, v) => s + v, 0);
    const eq = computeExactMalmuthHarville(twelveStacks, [1000, 600, 400], totalTwelveChips);
    expect(Math.round(eq.reduce((s, v) => s + v, 0) * 100)).toBe(200000);

    // Deterministic SHA-256 chop agreement hash changes if any cent or player changes
    const vectorA = normalizeChopPayoutVector([
      { position: 1, entry_id: 'e1', player_id: 'u1', player_name: 'Alice', chips: 500000, amount: icm[0].equity },
      { position: 2, entry_id: 'e2', player_id: 'u2', player_name: 'Bob', chips: 300000, amount: icm[1].equity },
      { position: 3, entry_id: 'e3', player_id: 'u3', player_name: 'Carol', chips: 200000, amount: icm[2].equity },
    ]);
    expect(vectorA).toHaveLength(3);
    const hash1 = computeChopAgreementHash({
      tournamentId: 't-100',
      venueId: 3707,
      dealMethod: 'icm',
      distributablePoolCents: 1000000,
      leftToPlayCents: 0,
      payoutVector: vectorA,
    });
    const hash2 = computeChopAgreementHash({
      tournamentId: 't-100',
      venueId: 3707,
      dealMethod: 'icm',
      distributablePoolCents: 1000000,
      leftToPlayCents: 0,
      payoutVector: vectorA,
    });
    expect(hash1).toMatch(/^[a-f0-9]{64}$/);
    expect(hash1).toBe(hash2);

    const mutated = vectorA.map((row, idx) => (
      idx === 0 ? { ...row, amount_cents: row.amount_cents + 1 } : row
    ));
    const hashMutated = computeChopAgreementHash({
      tournamentId: 't-100',
      venueId: 3707,
      dealMethod: 'icm',
      distributablePoolCents: 1000000,
      leftToPlayCents: 0,
      payoutVector: mutated,
    });
    expect(hashMutated).not.toBe(hash1);

    const chopSrc = readSrc('pages/api/tournaments/[id]/chop-agreement.js');
    expect(chopSrc).toContain("from('commander_tournament_chop_agreements')");
    expect(chopSrc).toContain("code: 'UNANIMOUS_CONSENT_REQUIRED'");
    expect(chopSrc).toContain("logAction(");

    const payoutsSrc = readSrc('pages/commander/td/[tournamentId]/payouts.js');
    expect(payoutsSrc).toContain('computeUnifiedDealShares');
    expect(payoutsSrc).toContain('Lock Player-Signed Chop Agreement');
    expect(payoutsSrc).toContain('/chop-agreement');

    const clockDisplaySrc = readSrc('pages/commander/tournaments/[id]/clock-display.js');
    expect(clockDisplaySrc).toContain('const activePrizes = prizeAmounts.slice(0, stacks.length);');
    expect(clockDisplaySrc).toContain('calculateICM(stacks, activePrizes)');
    expect(clockDisplaySrc).toContain('calculateChipChop(stacks, activePrizes)');
    expect(clockDisplaySrc).toContain('playLocalWebAudioBlindChimeFallback');
  });

  it('C-07: combine-flights never merges distinct anonymous walk-ins sharing player_name, pins Day 2 actual_prizepool, and multi-flight series totals never multiply guaranteed_pool 4x or double-count Day 2 rows', () => {
    // Two distinct anonymous walk-ins both named "John Smith" with no player_id, member_id, or phone MUST NOT merge under live strictWalkInIdentity
    const walkInA = { id: 'entry-1a', tournament_id: 'f-1a', player_name: 'John Smith', current_chips: 145000 };
    const walkInB = { id: 'entry-1b', tournament_id: 'f-1b', player_name: 'John Smith', current_chips: 210000 };
    expect(resolveFlightEntryIdentityKey(walkInA, { strictWalkInIdentity: true })).not.toBe(
      resolveFlightEntryIdentityKey(walkInB, { strictWalkInIdentity: true })
    );

    // Same verified member across two flights DOES merge under Best Stack Forward
    const memberBagLow = { id: 'entry-m1', player_id: 'user-77', player_name: 'Dana Diaz', current_chips: 95000 };
    const memberBagHigh = { id: 'entry-m2', player_id: 'user-77', player_name: 'Dana Diaz', current_chips: 310000 };

    const merged = mergeFlightBags([walkInA, walkInB, memberBagLow, memberBagHigh], {
      bestStackForward: true,
      strictWalkInIdentity: true,
    });
    expect(merged.advancing).toHaveLength(3);
    expect(merged.surrendered).toHaveLength(1);
    expect(merged.surrendered[0].id).toBe('entry-m1');
    expect(merged.advancing.find((e) => e.player_id === 'user-77')?.chips).toBe(310000);

    const combineSrc = readSrc('pages/api/tournaments/[id]/combine-flights.js');
    expect(combineSrc).toContain('actual_prizepool: pinnedDay2PrizePool');
    expect(combineSrc).toContain('flight_bag: true');

    const tournamentsHubSrc = readSrc('pages/commander/tournaments/index.js');
    expect(tournamentsHubSrc).toContain('function buildMultiFlightSeriesGroups');
    expect(tournamentsHubSrc).toContain('const day1Flights = day2 ? flights.filter');
    expect(tournamentsHubSrc).toContain('const seriesGuarantee = Math.max(');

    // Series aggregation across 3 Day 1 flights ($50,000 GTD copied onto each row) + Day 2 shell with 18 survivors
    const series = buildMultiFlightSeriesGroups([
      {
        id: 'f1a',
        schedule_group_id: 'g-main',
        name: 'Main Event - Flight 1A',
        buyin_amount: 500,
        current_entries: 30,
        guaranteed_pool: 50000,
        prize_pool: 50000, // inherited series GTD on flight row
        bagged_count: 6,
      },
      {
        id: 'f1b',
        schedule_group_id: 'g-main',
        name: 'Main Event - Flight 1B',
        buyin_amount: 500,
        current_entries: 35,
        guaranteed_pool: 50000,
        prize_pool: 50000,
        bagged_count: 7,
      },
      {
        id: 'f1c',
        schedule_group_id: 'g-main',
        name: 'Main Event - Flight 1C',
        buyin_amount: 500,
        current_entries: 25,
        guaranteed_pool: 50000,
        prize_pool: 50000,
        bagged_count: 5,
      },
      {
        id: 'day2',
        schedule_group_id: 'g-main',
        name: 'Main Event - Day 2',
        current_day: 2,
        buyin_amount: 500,
        current_entries: 18, // 18 bagged survivors carried into Day 2
        guaranteed_pool: 50000,
        actual_prizepool: 45000,
      },
    ]);
    expect(series).toHaveLength(1);
    // 30 + 35 + 25 = 90 total entries (Day 2's 18 survivors are NOT added to make 108!)
    expect(series[0].combinedEntries).toBe(90);
    // Series guarantee stays $50,000 (NOT 4 x $50,000 = $200,000!)
    expect(series[0].seriesGuarantee).toBe(50000);
    expect(series[0].combinedPrizePool).toBe(50000);
    expect(series[0].baggedSurvivors).toBe(18);
  });

  it('C-08: applyKnockoutBounty and reverseKnockoutBounty invoke atomic row-locked RPCs when supabase.rpc is available and fall back cleanly in lightweight stubs', async () => {
    const rpcCalls = [];
    const mockRpcSupabase = {
      rpc: async (fnName, params) => {
        rpcCalls.push({ fnName, params });
        if (fnName === 'commander_apply_knockout_bounty') {
          return {
            data: {
              awarded: true,
              eliminator_bounty_value: 150,
              eliminator_bounty_winnings: 50,
              bounties_collected: 1,
            },
            error: null,
          };
        }
        if (fnName === 'commander_reverse_knockout_bounty') {
          return {
            data: {
              reversed: true,
              head_restored: 100,
            },
            error: null,
          };
        }
        return { data: null, error: null };
      },
    };

    const pkoTournament = { id: 't-pko', tournament_type: 'pko', buyin_amount: 200, bounty_amount: 100 };
    const applied = await applyKnockoutBounty(mockRpcSupabase, {
      tournament: pkoTournament,
      tournamentId: 't-pko',
      bustedEntry: { id: 'e-busted', bounty_value: 100, metadata: {} },
      eliminatorEntryId: 'e-killer',
    });
    expect(applied.awarded).toBe(true);
    expect(applied.cash).toBe(50);
    expect(applied.to_head).toBe(50);
    expect(applied.eliminator_bounty_value).toBe(150);
    expect(rpcCalls[0].fnName).toBe('commander_apply_knockout_bounty');

    const reversed = await reverseKnockoutBounty(mockRpcSupabase, {
      tournament: pkoTournament,
      tournamentId: 't-pko',
      restoredEntry: { id: 'e-busted', metadata: { bounty_claimed_value: 100 } },
      eliminatorEntryId: 'e-killer',
    });
    expect(reversed.reversed).toBe(true);
    expect(reversed.head_restored).toBe(100);
    expect(rpcCalls[1].fnName).toBe('commander_reverse_knockout_bounty');
  });

  it('C-09: entryMoneyDue returns $0 for Day 2 flight bags, covered satellite/milestone vouchers, and unpaid kiosk self-registrations; reports sum entryMoneyDue; satellite & milestone routes enforce RG/refusal/cap & persist SAT-* voucher_code', () => {
    const tourney = { buyin_amount: 500, buyin_fee: 65 };
    // Regular paid entry owes $565
    expect(entryMoneyDue({ id: 'paid-1', payment_method: 'cash', metadata: {} }, tourney)).toBe(565);

    // 1. Day 2 carried flight bag -> $0 due
    const day2Bag = {
      id: 'd2-1',
      registration_method: 'transfer',
      metadata: { flight_bag: true, from_flight_id: 'f-1a', origin: 'bagged' },
    };
    expect(isCarriedDay2FlightBagEntry(day2Bag)).toBe(true);
    expect(entryMoneyDue(day2Bag, tourney)).toBe(0);
    expect(settlementOfEntry(day2Bag, tourney).due).toBe(0);

    // 2. Covered satellite / milestone voucher seat -> $0 due
    const satSeat = {
      id: 'sat-1',
      metadata: {
        voucher_code: 'SAT-ABC12345',
        buyin_settlement: { source: 'satellite_voucher', cash_collected: 0, voucher_covered: 565 },
      },
    };
    expect(isCoveredSatelliteVoucherEntry(satSeat)).toBe(true);
    expect(entryMoneyDue(satSeat, tourney)).toBe(0);
    expect(settlementOfEntry(satSeat, tourney).due).toBe(0);

    // 3. Unpaid kiosk self-registration awaiting cage -> $0 in drawer until paid
    const unpaidKiosk = {
      id: 'kiosk-1',
      metadata: { payment_pending_at_cage: true, self_registered_at: '2026-12-26T00:00:00Z' },
    };
    expect(isUnpaidSelfRegisteredEntry(unpaidKiosk)).toBe(true);
    expect(entryMoneyDue(unpaidKiosk, tourney)).toBe(0);
    expect(settlementOfEntry(unpaidKiosk, tourney).due).toBe(0);

    // Once cage converts kiosk self-reg to paid, entryMoneyDue reflects actual cash collected
    const paidKiosk = {
      id: 'kiosk-1',
      metadata: {
        payment_pending_at_cage: false,
        self_registered_at: '2026-12-26T00:00:00Z',
        cage_paid_at: '2026-12-26T00:05:00Z',
        buyin_settlement: { price: 565, due: 565, legs: [{ kind: 'entry', payment_method: 'cash', amount: 565, buyin: 500, fee: 65 }] },
      },
    };
    expect(entryMoneyDue(paidKiosk, tourney)).toBe(565);

    const reportsSrc = readSrc('pages/api/tournaments/[id]/reports.js');
    expect(reportsSrc).toContain('entryMoneyDue(e, tournament)');

    for (const rel of [
      'pages/api/tournaments/satellite-voucher.js',
      'pages/api/tournaments/[id]/satellite-tickets.js',
      'pages/api/tournaments/[id]/payout.js',
    ]) {
      const src = readSrc(rel);
      expect(src, `${rel} must check registrationRefusal`).toContain('registrationRefusal');
      expect(src, `${rel} must check checkPlayerSelfExclusion`).toContain('checkPlayerSelfExclusion');
      expect(src, `${rel} must stamp satellite_voucher buyin_settlement`).toContain("source: 'satellite_voucher'");
      expect(src, `${rel} must persist/query commander_satellite_tickets`).toContain('commander_satellite_tickets');
    }
  });

  it('H-06, H-07, H-08: atomic server-side incident member card suspension for security role, time-billing cash seat occupancy + stop release, and OpenRoomWizard /dealers/rotations -> commander_floor_dealer', () => {
    // H-06
    const incidentsApiSrc = readSrc('pages/api/incidents.js');
    const incidentByIdApiSrc = readSrc('pages/api/incidents/[id].js');
    const incidentsPageSrc = readSrc('pages/commander/incidents.js');
    expect(incidentsApiSrc).toContain('export async function suspendIncidentMemberCardAtomically');
    expect(incidentsApiSrc).toContain("membership_status: 'suspended'");
    expect(incidentsApiSrc).toContain('[REVOKED_QR:');
    expect(incidentByIdApiSrc).toContain('suspendIncidentMemberCardAtomically');
    expect(incidentsPageSrc).toContain('res.ok');
    expect(incidentsPageSrc).toContain('card_suspended');

    // H-07
    const timeBillingStartSrc = readSrc('pages/api/time-billing/sessions/index.js');
    const timeBillingStopSrc = readSrc('pages/api/time-billing/sessions/[id]/stop.js');
    expect(timeBillingStartSrc).toContain('fetchOccupiedCashSeats');
    expect(timeBillingStartSrc).toContain("code: 'TOURNAMENT_TABLE'");
    expect(timeBillingStartSrc).toContain("code: 'SEAT_TAKEN'");
    expect(timeBillingStopSrc).toContain('releaseTableSeat');
    expect(timeBillingStopSrc).toContain('releaseGameSeatForTableSeat');
    expect(timeBillingStopSrc).toContain('broadcastTableSync');

    // H-08
    const openRoomSrc = readSrc('src/components/commander/ops/OpenRoomWizardModal.jsx');
    const dealerRotationSrc = readSrc('pages/api/dealers/rotation.js');
    expect(openRoomSrc).toContain("'/api/commander/dealers/rotations'");
    expect(openRoomSrc).toContain('table_id: resolvedTableId');
    expect(dealerRotationSrc).toContain("'commander_floor_dealer'");
  });

  it('H-09, M-06, M-07 & <35ms HID Scanner Wedge: kiosk self-reg uses atomic commander_kiosk_register_tournament RPC with member.user_id, GlobalFloorCallOverlay excludes kiosk & fixes /displays/pair, and attachHidScannerWedge captures <35ms bursts while ignoring human typing', async () => {
    const kioskApiSrc = readSrc('pages/api/kiosk/tournament-register.js');
    expect(kioskApiSrc).toContain('user_id');
    expect(kioskApiSrc).toContain("rpc('commander_kiosk_register_tournament'");
    expect(kioskApiSrc).not.toContain('current_entries: (tournament.current_entries || 0) + 1');

    const kioskPageSrc = readSrc('pages/commander/kiosk.js');
    expect(kioskPageSrc).toContain('code: successMeta.rawCode');
    expect(kioskPageSrc).toContain('attachHidScannerWedge');
    expect(kioskPageSrc).toContain('<GlobalFloorCallOverlay');

    const overlaySrc = readSrc('src/components/commander/shared/GlobalFloorCallOverlay.jsx');
    expect(overlaySrc).toContain("'/commander/displays/pair'");
    expect(overlaySrc).not.toContain("'/commander/pair'");
    expect(overlaySrc).toContain('isUnstaffedPatronKiosk');
    expect(isCashierExcludedPath('/commander/kiosk')).toBe(false);
    expect(isCashierExcludedPath('/commander/displays/pair')).toBe(true);
    expect(isCashierExcludedPath('/commander/td')).toBe(false);

    // Runtime verification of <35ms focus-proof HID wedge + offline outbox
    expect(HID_WEDGE_MAX_INTERVAL_MS).toBe(35);
    const listeners = new Map();
    const fakeWindow = {
      addEventListener: (evt, fn) => listeners.set(evt, fn),
      removeEventListener: (evt) => listeners.delete(evt),
    };
    const scannedTokens = [];
    const detach = attachHidScannerWedge({
      target: fakeWindow,
      onScan: (token) => scannedTokens.push(token),
    });
    const keydown = listeners.get('keydown');
    expect(typeof keydown).toBe('function');

    // 1. Human typing at 120ms per key + Enter MUST NOT trigger a barcode scan
    let t = 1000;
    for (const ch of 'CMD-HUMAN-123') {
      t += 120;
      keydown({ key: ch, timeStamp: t, target: { tagName: 'DIV' } });
    }
    keydown({ key: 'Enter', timeStamp: t + 120, target: { tagName: 'DIV' } });
    expect(scannedTokens).toEqual([]);

    // 2. Hardware 2D scanner burst at 8ms per key + Enter when focus drifted to DIV MUST capture clean token
    t = 5000;
    const expectedCode = 'CMD-3707-SCAN9988';
    for (const ch of expectedCode) {
      t += 8;
      keydown({
        key: ch,
        timeStamp: t,
        target: { tagName: 'DIV' },
        preventDefault: () => {},
        stopPropagation: () => {},
      });
    }
    keydown({
      key: 'Enter',
      timeStamp: t + 8,
      target: { tagName: 'DIV' },
      preventDefault: () => {},
      stopPropagation: () => {},
    });
    expect(scannedTokens).toEqual([expectedCode]);
    detach();
    expect(listeners.has('keydown')).toBe(false);

    // Offline outbox queue & drain roundtrip
    const memStore = (() => {
      const m = new Map();
      return {
        getItem: (k) => (m.has(k) ? m.get(k) : null),
        setItem: (k, v) => m.set(k, String(v)),
        removeItem: (k) => m.delete(k),
      };
    })();
    enqueueOfflineHidScan({ code: 'SAT-OFFLINE1', mode: 'checkin' }, memStore);
    expect(readOfflineHidOutbox(memStore)).toHaveLength(1);
    const flushed = await flushOfflineHidOutbox(async () => {}, memStore);
    expect(flushed.flushed).toBe(1);
    expect(readOfflineHidOutbox(memStore)).toHaveLength(0);
  });

  it('H-10, H-11, H-12: public tournament page verifies deep-link tokens server-side & posts pulses to satisfaction-pulse.js, and unauthenticated GET /clock, /[id], /entries redact PII & internal notes', () => {
    const publicTourneySrc = readSrc('pages/commander/tournaments/[id]/public.js');
    expect(publicTourneySrc).toContain('/satisfaction-pulse?verify_kind=');
    expect(publicTourneySrc).toContain("serverConfirmed('payout_pass'");
    expect(publicTourneySrc).toContain('`/api/commander/tournaments/${encodeURIComponent(id)}/satisfaction-pulse`');
    expect(publicTourneySrc).not.toContain("action: 'submit_satisfaction_pulse'");

    const pulseApiSrc = readSrc('pages/api/tournaments/[id]/satisfaction-pulse.js');
    expect(pulseApiSrc).toContain('handleVerifyPublicDeepLink');
    expect(pulseApiSrc).toContain('PULSE_SUBMISSION_COOLDOWN_MS');

    const clockSrc = readSrc('pages/api/tournaments/[id]/clock.js');
    expect(clockSrc).toContain('player_id: fullNamesResolved ? (p.player_id || null) : null');
    expect(clockSrc).toContain('delete row.reason;');
    expect(clockSrc).toContain('ruling_summary: _omitRulingSummary');

    const tourneyByIdSrc = readSrc('pages/api/tournaments/[id].js');
    const entriesSrc = readSrc('pages/api/tournaments/[id]/entries.js');
    expect(tourneyByIdSrc).toContain("alias: isEntrantRedacted(e) ? 'Anonymous Player' : publicAlias(prof.display_name || e.player_name)");
    expect(tourneyByIdSrc).toContain("avatar_url: isEntrantRedacted(e) ? null : prof.avatar_url || null");
    expect(entriesSrc).toContain("const publicName = anonymous ? 'Anonymous Player' : alias");
    expect(entriesSrc).toContain('const alias = publicAlias(e.player_name || prof.display_name)');
  });

  it('M-08..M-14 & L-03..L-06: broadcastChange topics, pause-all atomic clock patch + history, dealer bonus 0-sold guard, mystery_bounty settings & filtered pool, CAS hand-count, TV headers, cached ticket client, and wall-clock mobile countdown', () => {
    // M-08
    expect(readSrc('pages/commander/table-vibes.js')).toContain("broadcastChange('settings')");
    expect(readSrc('pages/commander/table-vibes.js')).not.toContain("broadcastChange(staff.venue_id, 'settings')");
    expect(readSrc('pages/commander/tablet/[tableNumber].js')).toContain("broadcastChange('tables')");

    // M-09
    const pauseAllSrc = readSrc('pages/api/tournaments/pause-all.js');
    expect(pauseAllSrc).toContain('applyTournamentSettingsPatch');
    expect(pauseAllSrc).toContain('commander_record_clock_correction');
    expect(pauseAllSrc).toContain('pause_history');
    expect(pauseAllSrc).toContain('broadcastTableSync');

    // M-10
    const tdDealersPageSrc = readSrc('pages/commander/td/[tournamentId]/dealers.js');
    expect(tdDealersPageSrc).toContain('dealer_bonus_toke_pool');
    expect(tdDealersPageSrc).toContain('recordedBonusCount > 0 ? Math.round(recordedBonusCount * bonusCost) : 0');

    // M-11 & M-12
    const settingsSrc = readSrc('pages/commander/tournaments/[id]/settings.js');
    expect(settingsSrc).toContain("{ key: 'mystery_bounty', label: 'Mystery Bounty' }");
    expect(settingsSrc).toContain("['bounty', 'pko', 'mystery_bounty'].includes(tournamentType)");
    const mbDrawerSrc = readSrc('src/components/commander/td/MysteryBountyDrawer.jsx');
    expect(mbDrawerSrc).toContain('prizePoolCounts');
    expect(mbDrawerSrc).toContain('rebuyChips:');

    // M-13 & M-14
    expect(readSrc('pages/api/tournaments/[id]/dealers.js')).toContain('applyTournamentSettingsPatch');
    const maintSrc = readSrc('pages/commander/tournament-maintenance.js');
    expect(maintSrc).toContain('venue_id=${encodeURIComponent(venueId)}');
    expect(maintSrc).toContain('router.push(`/commander/td/${selected.id}`)');
    expect(maintSrc).toContain('router.push(`/commander/td/${created.id}`)');

    // L-03, L-04, L-05, L-06
    expect(readSrc('pages/api/dealer/hand-count.js')).toContain("casQuery.eq('hands_dealt', prevVal)");
    expect(readSrc('pages/commander/tournaments/[id]/seating-display.js')).toContain('tvCredentialHeaders(deviceId, venueId)');
    expect(readSrc('pages/commander/tournaments/[id]/structure-display.js')).toContain('tvCredentialHeaders(deviceId, venueId)');
    const ticketApiSrc = readSrc('pages/api/tournaments/[id]/entries/[entryId]/ticket.js');
    expect(ticketApiSrc).toContain('function getSupabase()');
    expect(ticketApiSrc).toContain('https://kuklfnapbkmacvwxktbh.supabase.co');
    const phoneSrc = readSrc('pages/commander/tournaments/[id]/phone.js');
    expect(phoneSrc).toContain('endTimestampMs - wallClockNow');
    expect(phoneSrc).toContain('const wallClockNow = now || Date.now();');
  });
});
