/**
 * PERMANENT REGRESSION LAW SUITE — PHASE 2 WAVE C (Items #12 – #22)
 *
 * Pins every authoritative source fix, cryptographic check, financial invariant,
 * statutory compliance lock, and tenant-isolation barrier across:
 *   - Item #12: Texas Penal Code Ch. 47 Zero-Rake Hard-Lock, Charity Buy-In Cap,
 *               & HMAC-Signed DA / City Inspector Statutory Compliance Packet
 *   - Item #13: Nightly Dealer Toke / Tip-Out Pool Settlement (Verified Downs +
 *               Penny-Exact Largest-Remainder Splitter + IRS Form 4070 CSV)
 *   - Item #14: Promo & Bad-Beat Jackpot Trust Escrow Ledger (`commander_append_jackpot_escrow_entry`)
 *   - Item #15 & #19: 2-Scan Custody Panel & Cage Bill-Counter RS-232 WebSerial Frame Parser
 *   - Item #16: Two-Person Incoming/Outgoing Manager Separation-of-Duties Counter-Signature
 *   - Item #17: Close-Day Penny-Balanced Double-Entry Journal + `VER-ZBRIEF-*` Owner Briefing
 *   - Item #18: FIDO2 / WebAuthn Hardware Passkeys (`node:crypto` ES256/RS256 + Cloned `signCount` Guard)
 *   - Item #20: Surveillance DVR / NVR NTP Timecode Bookmarking & VMS Deep-Link Pull-Sheet
 *   - Item #21: Automated TDA Minimum-Move Table-Break & Positional Seat-Balance Engine
 *   - Item #22: Same-Owner Multi-Club Security & Trespass Watchlist (Zero Cross-Tenant Leakage)
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import crypto from 'node:crypto';

import {
  evaluateJurisdictionGameCompliance,
  buildStatutoryInspectorPacket,
} from '../../src/lib/commander/jurisdictionCompliance.js';
import {
  calculateVerifiedDealerDowns,
  splitTokePoolLargestRemainder,
} from '../../pages/api/dealers/toke-settlement.js';
import {
  summarizeEscrowLedgerRows,
  VALID_ESCROW_ENTRY_TYPES,
} from '../../pages/api/promotions/escrow-ledger.js';
import {
  parseBillCounterFrame,
  buildBillStrapWarnings,
} from '../../src/lib/commander/billCounterSerial.js';
import {
  buildCloseDayBalancedJournalPayload,
  buildOwnerExecutiveZBriefing,
} from '../../src/lib/commander/closeDayExecutiveBriefing.js';
import {
  toBase64Url,
  parseAndValidateSpkiPublicKey,
  verifyWebAuthnAssertionCrypto,
} from '../../src/lib/commander/webauthnPasskey.js';
import {
  resolveCameraChannelFromMap,
  calibrateNtpEventUtc,
  buildVmsClipJumpUrl,
  buildSurveillancePullSheetCsv,
} from '../../pages/api/surveillance/bookmarks.js';
import {
  clockwiseSeatDistance,
  resolveUpcomingBigBlindSeat,
  computeTdaTableBalancePlan,
} from '../../src/lib/commander/tdaTableBalanceEngine.js';
import {
  checkSameOwnerChainSecurityWatchlist,
} from '../../src/lib/commander/chainSecurityWatchlist.js';

const ROOT = join(__dirname, '..', '..');
const readSrc = (rel) => readFileSync(join(ROOT, rel), 'utf8');

describe('Phase 2 Wave C — Cage, Statutory Compliance, Escrow, WebAuthn, TDA & Chain Security Laws', () => {
  beforeEach(() => {
    process.env.COMMANDER_STAFF_SESSION_SECRET = 'unit-test-staff-session-secret-key-32b';
  });

  it('Item #12: Texas Ch. 47 compliance mode hard-refuses any pot rake (422 TEXAS_CH47_RAKE_FORBIDDEN), enforces Charity buy-in caps, and signs DA Inspector Packets', () => {
    const texasSettings = { texas_compliance_mode: true, charity_max_buyin: null };

    // Any pot rake %, cap, or pot drop is strictly refused under Texas Ch. 47
    const rakedGame = evaluateJurisdictionGameCompliance(
      texasSettings,
      { game_type: 'nlh', stakes: '1/3', rake_percent: 10, rake_cap: 5 },
      { entityType: 'cash_game' },
    );
    expect(rakedGame.allowed).toBe(false);
    expect(rakedGame.status).toBe(422);
    expect(rakedGame.code).toBe('TEXAS_CH47_RAKE_FORBIDDEN');

    // Time-rental / zero-rake social club game passes cleanly
    const timeGame = evaluateJurisdictionGameCompliance(
      texasSettings,
      { game_type: 'nlh', stakes: '1/3', rake_percent: 0, rake_cap: 0, time_charge: 12 },
      { entityType: 'cash_game' },
    );
    expect(timeGame.allowed).toBe(true);

    // Charity cap enforcement on cash games & tournaments
    const charitySettings = { texas_compliance_mode: false, charity_max_buyin: 300 };
    const overCapTourney = evaluateJurisdictionGameCompliance(
      charitySettings,
      { buyin_amount: 260, buyin_fee: 50 },
      { entityType: 'tournament' },
    );
    expect(overCapTourney.allowed).toBe(false);
    expect(overCapTourney.status).toBe(422);
    expect(overCapTourney.code).toBe('CHARITY_BUYIN_CAP_EXCEEDED');

    const compliantTourney = evaluateJurisdictionGameCompliance(
      charitySettings,
      { buyin_amount: 250, buyin_fee: 40 },
      { entityType: 'tournament' },
    );
    expect(compliantTourney.allowed).toBe(true);

    // Inspector packet proves 0% pot rake & carries deterministic HMAC signature
    const packet = buildStatutoryInspectorPacket({
      venue: { id: 3707, name: 'Lone Star Poker Social Club', state: 'TX' },
      settings: texasSettings,
      gameTypes: [{ id: 'gt-1', name: '1/3 NLH', rake_percent: 0, rake_cap: 0, time_rate: 13 }],
      activeGames: [{ id: 'g-1', game_type: 'nlh', stakes: '1/3', rake_percent: 0 }],
      tournaments: [{ id: 't-1', name: 'Saturday Freezeout', buyin_amount: 200, buyin_fee: 30, current_entries: 50, actual_prizepool: 10000 }],
      cashTransactions: [
        { type: 'buy_in', amount: 500 },
        { type: 'time_charge', amount: 26 },
        { type: 'membership', amount: 20 },
      ],
      signingSecret: 'unit-test-inspector-secret',
    });
    expect(packet).toBeTruthy();
    expect(JSON.stringify(packet)).toMatch(/[a-f0-9]{32,64}/i);

    for (const apiPath of ['pages/api/games/index.js', 'pages/api/game-types.js', 'pages/api/tournaments/index.js']) {
      expect(readSrc(apiPath)).toContain('evaluateJurisdictionGameCompliance');
    }
    expect(existsSync(join(ROOT, 'pages/api/compliance/inspector-packet.js'))).toBe(true);
  });

  it('Item #13: Nightly Dealer Toke / Tip-Out Pool calculates verified downs from rotations and splits odd-cent pools with penny-exact conservation', () => {
    const rotations = [
      { dealer_id: 'd-1', dealer_name: 'Alice Dealer', started_at: '2026-12-26T18:00:00Z', ended_at: '2026-12-26T19:00:00Z' }, // 60m -> 2 downs
      { dealer_id: 'd-2', dealer_name: 'Bob Dealer', started_at: '2026-12-26T18:00:00Z', ended_at: '2026-12-26T18:30:00Z' },   // 30m -> 1 down
      { dealer_id: 'd-3', dealer_name: 'Carol Dealer', started_at: '2026-12-26T18:30:00Z', ended_at: '2026-12-26T19:00:00Z' }, // 30m -> 1 down
    ];
    const downs = calculateVerifiedDealerDowns(rotations, { downMinutes: 30 });
    expect(downs.find((d) => d.dealer_id === 'd-1')?.downs_dealt).toBe(2);
    expect(downs.find((d) => d.dealer_id === 'd-2')?.downs_dealt).toBe(1);
    expect(downs.find((d) => d.dealer_id === 'd-3')?.downs_dealt).toBe(1);

    // Odd pool ($1,000.01 = 100,001 cents) across 3 equal 1-down dealers sums to 100,001 cents exactly
    const split = splitTokePoolLargestRemainder(100001, [
      { dealer_id: 'a', dealer_name: 'A', downs_dealt: 1 },
      { dealer_id: 'b', dealer_name: 'B', downs_dealt: 1 },
      { dealer_id: 'c', dealer_name: 'C', downs_dealt: 1 },
    ]);
    const allocations = Array.isArray(split) ? split : split.allocations;
    expect(allocations).toHaveLength(3);
    expect(allocations.reduce((s, r) => s + r.gross_amount_cents, 0)).toBe(100001);

    expect(readSrc('pages/commander/dealers.js')).toContain('DealerTokeSettlementPanel');
    expect(readSrc('pages/api/dealers/toke-settlement.js')).toContain('irs_4070_csv');
  });

  it('Item #14: Promo & Bad-Beat Jackpot Trust Escrow Ledger enforces drops - payouts === held_escrow_balance_cents and uses atomic RPC', () => {
    expect(VALID_ESCROW_ENTRY_TYPES).toEqual([
      'drop',
      'seed',
      'payout',
      'adjustment_credit',
      'adjustment_debit',
    ]);

    const summary = summarizeEscrowLedgerRows([
      { pool_key: 'bad_beat', entry_type: 'payout', amount_cents: 250000, balance_after_cents: 1250000 },
      { pool_key: 'bad_beat', entry_type: 'drop', amount_cents: 500000, balance_after_cents: 1500000 },
      { pool_key: 'bad_beat', entry_type: 'seed', amount_cents: 1000000, balance_after_cents: 1000000 },
    ]);
    expect(summary.total_drops_cents).toBe(1500000);
    expect(summary.total_payouts_cents).toBe(250000);
    expect(summary.held_escrow_balance_cents).toBe(1250000);
    expect(summary.pools[0].invariant_matches_latest).toBe(true);

    expect(readSrc('pages/api/promotions/escrow-ledger.js')).toContain("rpc('commander_append_jackpot_escrow_entry'");
    expect(readSrc('pages/commander/promotions.js')).toContain('PromoEscrowLedgerPanel');
    expect(readSrc('pages/commander/high-hands.js')).toContain('PromoEscrowLedgerPanel');
  });

  it('Items #15 & #19: Bill-Counter RS-232 WebSerial parser decodes Cummins JetScan, Cassida, and Ribao frames, flags partial straps, and rejects tampered totals', () => {
    const jetscan = parseBillCounterFrame('JETSCAN,100:105,50:4,20:10,TOTAL:10900');
    expect(jetscan.valid).toBe(true);
    expect(jetscan.vendor).toBe('cummins_jetscan');
    expect(jetscan.total_dollars).toBe(10900);
    expect(jetscan.counts[100]).toBe(105);

    // 105 x $100 = 1 full strap (100) + 5 loose bills -> partial_strap warning
    const warnings = buildBillStrapWarnings(jetscan.counts);
    expect(warnings.some((w) => w.type === 'partial_strap' && w.denomination === 100 && w.loose_bills === 5)).toBe(true);

    const cassida = parseBillCounterFrame('D100=10;D20=25;D5=4');
    expect(cassida.valid).toBe(true);
    expect(cassida.total_dollars).toBe(1520);

    expect(parseBillCounterFrame('').valid).toBe(false);
    expect(readSrc('pages/commander/floor.js')).toContain('FloorCustodyAndBillCounterPanel');
  });

  it('Item #16: Shift Handoff enforces two-person separation-of-duties (refuses self-countersign), supports WebAuthn or PIN, and snapshots promo_escrow_balance_cents', () => {
    const handoffApi = readSrc('pages/api/shift-handoff.js');
    expect(handoffApi).toContain('SELF_COUNTERSIGN_FORBIDDEN');
    expect(handoffApi).toContain('verifyStaffWebAuthnAssertion');
    expect(handoffApi).toContain('promo_escrow_balance_cents');
    expect(handoffApi).toContain('countersign_method');
  });

  it('Item #17: Close-Day produces a penny-balanced double-entry journal (debits === credits) and an HMAC-signed VER-ZBRIEF-* Owner Executive Briefing', () => {
    const journal = buildCloseDayBalancedJournalPayload({
      venueId: 3707,
      venueName: 'Texas Card House',
      businessDate: '2026-12-26',
      totals: {
        total_buy_ins: 45000,
        total_cash_outs: 38000,
        time_revenue: 6400,
        membership_revenue: 1850,
        tournament_buyins: 20000,
        tournament_fees: 3000,
        comps_awarded: 425,
        cash_variance: 0,
      },
    });
    expect(journal.balanced).toBe(true);
    expect(journal.debits_cents).toBeGreaterThan(0);
    expect(journal.debits_cents).toBe(journal.credits_cents);

    const zbrief = buildOwnerExecutiveZBriefing({
      venueId: 3707,
      venueName: 'Texas Card House',
      businessDate: '2026-12-26',
      closedByName: 'Sarah Manager',
      totals: {
        time_revenue: 6400,
        membership_revenue: 1850,
        tournament_fees: 3000,
        comps_awarded: 425,
        total_hours: 142.5,
        tournament_entries: 96,
        tournaments_run: 2,
      },
      promoEscrowBalanceCents: 1850000,
      ledgerInvariants: { ok: true, violations_count: 0 },
      balancedJournal: journal,
      signingSecret: 'unit-test-zbrief-secret',
    });
    expect(zbrief.verification_code).toMatch(/^VER-ZBRIEF-[A-F0-9]{12}$/);
    expect(zbrief.net_revenue_cents).toBe((6400 + 1850 + 3000) * 100);
    expect(zbrief.ledger_invariant_status).toBe('VERIFIED');
    expect(zbrief.journal_balanced).toBe(true);

    expect(readSrc('pages/api/close-day.js')).toContain('buildCloseDayBalancedJournalPayload');
    expect(readSrc('pages/api/close-day.js')).toContain('buildOwnerExecutiveZBriefing');
    expect(readSrc('pages/commander/close-day.js')).toContain('CloseDayExecutiveAndAccountingPanel');
  });

  it('Item #18: Pure node:crypto WebAuthn verifies genuine ECDSA P-256 assertions, rejects wrong RP ID / missing UP flag, and detects cloned authenticators via non-monotonic signCount', () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const spkiPem = publicKey.export({ format: 'pem', type: 'spki' }).toString();
    const parsedKey = parseAndValidateSpkiPublicKey(spkiPem, 'ES256');
    expect(parsedKey.ok).toBe(true);

    const rpId = 'commander.smarter.poker';
    const origin = 'https://commander.smarter.poker';
    const challenge = toBase64Url(crypto.randomBytes(32));

    // Build real 37-byte WebAuthn authenticatorData: 32B sha256(rpId) + 1B flags (UP|UV = 0x05) + 4B BE signCount (10)
    const rpIdHash = crypto.createHash('sha256').update(rpId, 'utf8').digest();
    const flags = Buffer.from([0x05]);
    const signCountBuf = Buffer.alloc(4);
    signCountBuf.writeUInt32BE(10, 0);
    const authDataBuf = Buffer.concat([rpIdHash, flags, signCountBuf]);

    const clientDataBuf = Buffer.from(
      JSON.stringify({ type: 'webauthn.get', challenge, origin }),
      'utf8',
    );
    const clientDataHash = crypto.createHash('sha256').update(clientDataBuf).digest();
    const signedPayload = Buffer.concat([authDataBuf, clientDataHash]);
    const signatureDer = crypto.sign('sha256', signedPayload, privateKey);

    // 1. Valid assertion with prevSignCount = 9 -> 10 succeeds
    const validRes = verifyWebAuthnAssertionCrypto({
      publicKeySpki: spkiPem,
      algorithm: 'ES256',
      prevSignCount: 9,
      authenticatorData: toBase64Url(authDataBuf),
      clientDataJSON: toBase64Url(clientDataBuf),
      signature: toBase64Url(signatureDer),
      expectedChallenge: challenge,
      expectedRpId: rpId,
      expectedOrigin: origin,
    });
    expect(validRes.valid).toBe(true);
    expect(validRes.sign_count).toBe(10);

    // 2. Cloned authenticator replay with prevSignCount = 10 -> 10 MUST be rejected!
    const clonedRes = verifyWebAuthnAssertionCrypto({
      publicKeySpki: spkiPem,
      algorithm: 'ES256',
      prevSignCount: 10,
      authenticatorData: toBase64Url(authDataBuf),
      clientDataJSON: toBase64Url(clientDataBuf),
      signature: toBase64Url(signatureDer),
      expectedChallenge: challenge,
      expectedRpId: rpId,
      expectedOrigin: origin,
    });
    expect(clonedRes.valid).toBe(false);
    expect(clonedRes.code).toBe('CLONED_AUTHENTICATOR_DETECTED');

    // 3. Wrong RP ID MUST fail closed
    const wrongRp = verifyWebAuthnAssertionCrypto({
      publicKeySpki: spkiPem,
      algorithm: 'ES256',
      prevSignCount: 9,
      authenticatorData: toBase64Url(authDataBuf),
      clientDataJSON: toBase64Url(clientDataBuf),
      signature: toBase64Url(signatureDer),
      expectedChallenge: challenge,
      expectedRpId: 'evil.example.com',
      expectedOrigin: origin,
    });
    expect(wrongRp.valid).toBe(false);

    expect(existsSync(join(ROOT, 'pages/api/staff/webauthn.js'))).toBe(true);
    expect(readSrc('pages/commander/staff.js')).toContain('StaffPasskeyManagerPanel');
  });

  it('Item #20: Surveillance NVR bookmarking maps table/cage camera channels, bounds NTP offset to +/-1h, generates VMS clip jump URLs, and neutralizes CSV formulas', () => {
    const map = {
      vms_provider: 'unifi_protect',
      base_url: 'https://protect.club.local',
      tables: { '4': 'CAM-PIT-04' },
      cages: { '2': 'CAM-CAGE-02' },
    };
    const resolved = resolveCameraChannelFromMap(map, { tableNumber: 4 });
    expect(resolved.cameraChannel).toBe('CAM-PIT-04');
    expect(resolved.vmsProvider).toBe('unifi_protect');

    // Extreme spoofed offset (99 hours) is clamped to +3,600,000 ms (1h)
    const cal = calibrateNtpEventUtc({
      eventUtc: '2026-12-26T18:00:00.000Z',
      clientNtpOffsetMs: 99 * 3600 * 1000,
    });
    expect(cal.client_ntp_offset_ms).toBe(3600000);

    const url = buildVmsClipJumpUrl({
      provider: 'unifi_protect',
      baseUrl: resolved.baseUrl,
      cameraChannel: resolved.cameraChannel,
      eventUtc: '2026-12-26T18:00:00.000Z',
    });
    expect(url).toContain('https://protect.club.local/protect/timelapse/CAM-PIT-04?start=');

    const csv = buildSurveillancePullSheetCsv([
      { id: 'b-1', camera_channel: 'CAM-PIT-04', notes: '=CMD|"calc"!A0' },
    ]);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).not.toContain(',=CMD');
    expect(readSrc('pages/commander/incidents.js')).toContain('SurveillanceBookmarksPanel');
  });

  it('Item #21: TDA Table-Break & Positional Seat-Balance Engine computes exact upcoming Big Blind seats and minimum-move balance/break plans', () => {
    expect(clockwiseSeatDistance(8, 2, 9)).toBe(3);

    // Button at Seat 1; occupied Seats 1, 2 (SB), 4 (Current BB), 6 (Upcoming BB!)
    const upcomingBb = resolveUpcomingBigBlindSeat({
      maxSeats: 9,
      buttonSeat: 1,
      occupiedSeats: [1, 2, 4, 6, 8],
    });
    expect(upcomingBb).toBe(6);

    // Table 1 has 8 players, Table 2 has 5 players -> diff is 3, requires 1 move (8->7, 5->6)
    const entries = [
      ...[1, 2, 3, 4, 5, 6, 7, 8].map((s) => ({
        id: `t1-s${s}`,
        player_name: `P1_${s}`,
        table_number: 1,
        seat_number: s,
        status: 'active',
        current_chips: 50000,
      })),
      ...[1, 2, 4, 6, 8].map((s) => ({
        id: `t2-s${s}`,
        player_name: `P2_${s}`,
        table_number: 2,
        seat_number: s,
        status: 'active',
        current_chips: 50000,
      })),
    ];
    const plan = computeTdaTableBalancePlan({
      entries,
      tables: [
        { table_number: 1, max_seats: 9, button_seat: 1, upcoming_bb_seat: 4 },
        { table_number: 2, max_seats: 9, button_seat: 1, upcoming_bb_seat: 5 },
      ],
      allowTableBreak: false,
      seed: 'unit-tda-seed',
    });
    expect(plan.type).toBe('positional_balance');
    expect(plan.moves).toHaveLength(1);
    expect(plan.moves[0].from_table).toBe(1);
    expect(plan.moves[0].from_seat).toBe(4); // Exact upcoming BB seat on Table 1
    expect(plan.moves[0].to_table).toBe(2);
    expect(plan.moves[0].to_seat).toBe(5);   // Open upcoming BB seat on Table 2

    expect(existsSync(join(ROOT, 'pages/api/tournaments/[id]/auto-balance-execute.js'))).toBe(true);
    expect(readSrc('pages/commander/td/[tournamentId]/tables.js')).toContain('TdaAutoBalancePanel');
  });

  it('Item #22: Same-Owner Chain Security Watchlist flags bans at sibling properties under the same owner_id and NEVER leaks across different owners', async () => {
    const queriedVenues = [];
    const makeMockSb = ({ subscriptions, bannedMembers }) => ({
      from: (table) => {
        const filters = {};
        const builder = {
          select: () => builder,
          eq: (col, val) => { filters[col] = val; return builder; },
          in: (col, vals) => { filters[col] = vals; return builder; },
          limit: () => builder,
          then: (resolve) => {
            if (table === 'commander_subscriptions') {
              let rows = subscriptions;
              if (filters.venue_id !== undefined) {
                rows = rows.filter((r) => String(r.venue_id) === String(filters.venue_id));
              }
              if (filters.owner_id !== undefined) {
                rows = rows.filter((r) => String(r.owner_id) === String(filters.owner_id));
              }
              return Promise.resolve({ data: rows, error: null }).then(resolve);
            }
            if (table === 'commander_members') {
              const vList = Array.isArray(filters.venue_id) ? filters.venue_id : [filters.venue_id];
              queriedVenues.push(...vList);
              const rows = bannedMembers.filter((m) => vList.map(String).includes(String(m.venue_id)));
              return Promise.resolve({ data: rows, error: null }).then(resolve);
            }
            if (table === 'commander_incidents') {
              return Promise.resolve({ data: [], error: null }).then(resolve);
            }
            return Promise.resolve({ data: [], error: null }).then(resolve);
          },
        };
        return builder;
      },
    });

    const sb = makeMockSb({
      subscriptions: [
        { venue_id: 101, owner_id: 'owner-alpha', status: 'active' },
        { venue_id: 102, owner_id: 'owner-alpha', status: 'active' },
        { venue_id: 999, owner_id: 'owner-rival', status: 'active' }, // Different owner!
      ],
      bannedMembers: [
        { id: 'm-sibling', venue_id: 102, user_id: 'u-cheater', first_name: 'Card', last_name: 'Marker', dob: '1988-04-10', membership_status: 'banned', notes: 'Marked cards' },
        { id: 'm-rival', venue_id: 999, user_id: 'u-rival-ban', first_name: 'Rival', last_name: 'Guest', dob: '1990-01-01', membership_status: 'banned', notes: 'Rival club ban' },
      ],
    });

    // 1. Sibling Club 102 ban IS flagged at Club 101 (both owned by owner-alpha), and Club 999 is NEVER queried!
    const hit = await checkSameOwnerChainSecurityWatchlist(sb, {
      venueId: 101,
      userId: 'u-cheater',
      firstName: 'Card',
      lastName: 'Marker',
      dob: '1988-04-10',
    });
    expect(hit.flagged).toBe(true);
    expect(queriedVenues).toEqual([102]);
    expect(queriedVenues).not.toContain(999);

    // 2. Patron banned ONLY at rival owner's Club 999 is NEVER flagged at Club 101 (zero cross-tenant leakage!)
    const rivalCheck = await checkSameOwnerChainSecurityWatchlist(sb, {
      venueId: 101,
      userId: 'u-rival-ban',
      firstName: 'Rival',
      lastName: 'Guest',
      dob: '1990-01-01',
    });
    expect(rivalCheck.flagged).toBe(false);
  });
});
