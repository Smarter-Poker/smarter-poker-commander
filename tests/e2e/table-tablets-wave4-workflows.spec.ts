import { test, expect, type BrowserContext, type Page, type Route } from '@playwright/test';
import { writeFile } from 'node:fs/promises';

// Table Tablets Wave 4 Closed-Loop Workflows & Two-Device Concurrency E2E Suite (2026-12-13)
//
// Deterministic mock-backed Playwright E2E coverage aligned with Lanes 1-4 contracts:
//   1. Two-Device Cage vs Dealer Race (409 SEAT_OCCUPIED) + Outgoing Move-Order Banner
//      on /commander/tablet/4 + Incoming Move badge & one-tap Verify on /commander/tablet/5
//   2. Batch "Verify Table Roster" (Verify All Present + Absent / Blinded-Off) via
//      POST /api/commander/tournaments/:id/tables/4/verify-batch + Dual-Operator Idempotent Verify
//   3. Offline Dealer Verify Queue & Auto-Flush with X-Idempotency-Key + Connection Sync Pill
//   4. Unified Sit Player (no duplicate Scan QR), High-Hand Pill, EN/ES Toggle,
//      Rapid-Seat auto-advance, Instant Remote Revoke credential wipe, Break Chip Count keypad
//      (25.5 + K -> 25,500), and Fleet Pairing QR Wall Sheet + Battery/Sync Telemetry badges

test.use({ serviceWorkers: 'block', video: 'off' });

const VENUE = 990042;
const TOURNAMENT_ID = '44444444-4444-4444-8444-444444444404';
const TABLE_4_ID = '11111111-1111-4111-8111-111111111104';
const TABLE_5_ID = '11111111-1111-4111-8111-111111111105';
const TABLE_2_ID = '11111111-1111-4111-8111-111111111102';
const CASH_GAME_2_ID = '22222222-2222-4222-8222-222222222202';

const ENTRY_1 = '55555555-5555-4555-8555-555555555501';
const ENTRY_2 = '55555555-5555-4555-8555-555555555502';
const ENTRY_3 = '55555555-5555-4555-8555-555555555503';

type MockTournamentSeat = {
  id: string;
  entry_id: string;
  session_id: string;
  tournament_id: string;
  user_id: string | null;
  player_name: string;
  table_number: number;
  seat_number: number;
  current_chips: number;
  is_tournament_player: boolean;
  status: string;
  verified: boolean;
  verified_at: string | null;
  pending_verification: boolean;
  incoming_move: boolean;
  incoming_move_from: number | null;
  absent_marked: boolean;
  blinded_off: boolean;
  bounties_collected: number;
  metadata: Record<string, unknown>;
};

type MockCashSeat = {
  id: string;
  session_id: string;
  player_name: string;
  member_id: string;
  seat_number: number;
  table_number: number;
  status: string;
  session_status: string;
  time_remaining: number;
  time_balance_minutes: number;
  membership_status: string;
  membership_tier: string;
  membership_required: boolean;
  membership_valid: boolean;
  membership_check_status: 'checked';
  time_required: boolean;
  has_time_clock: boolean;
  is_tournament_player: false;
};

type OutgoingMoveOrder = {
  entry_id: string;
  player_name: string;
  from_seat: number;
  to_table: number;
  to_seat: number;
  moved_at: string;
};

type Wave4RoomState = {
  t4Players: MockTournamentSeat[];
  t5Players: MockTournamentSeat[];
  t2Players: MockCashSeat[];
  t4MoveOrders: OutgoingMoveOrder[];
  t4RunnerRequests: Array<{ id: string; request_type: string; seat_number: number; player_name: string; status: string; details?: Record<string, unknown>; created_at: string }>;
  tabletDataUrls: string[];
  completedRunnerIds: string[];
  failVerifyWithNetworkReset: boolean;
  revokedTables: Set<number>;
  verifyCalls: Array<{ entryId: string; body: Record<string, unknown>; idempotencyKey: string }>;
  batchVerifyCalls: Array<{ tableNumber: number; body: Record<string, unknown>; idempotencyKey: string }>;
  scanInCalls: Array<{ body: Record<string, unknown>; status: number }>;
  chipCalls: Array<{ entryId: string; chips: number }>;
  pairingSheetCalls: Array<Record<string, unknown>>;
  redeemPairCalls: Array<Record<string, unknown>>;
  auditDrawerHeaders: Array<string>;
};

function makeTournamentSeat(overrides: Partial<MockTournamentSeat> & { entry_id: string; player_name: string; seat_number: number }): MockTournamentSeat {
  const verified = overrides.verified ?? false;
  const verifiedAt = verified ? (overrides.verified_at ?? new Date().toISOString()) : null;
  const tableNum = overrides.table_number ?? 4;
  return {
    id: overrides.entry_id,
    entry_id: overrides.entry_id,
    session_id: `tournament-${overrides.entry_id}`,
    tournament_id: TOURNAMENT_ID,
    user_id: null,
    player_name: overrides.player_name,
    table_number: tableNum,
    seat_number: overrides.seat_number,
    current_chips: overrides.current_chips ?? 25000,
    is_tournament_player: true,
    status: overrides.status ?? (verified ? 'active' : 'seated'),
    verified,
    verified_at: verifiedAt,
    pending_verification: overrides.pending_verification ?? !verified,
    incoming_move: overrides.incoming_move ?? false,
    incoming_move_from: overrides.incoming_move_from ?? null,
    absent_marked: overrides.absent_marked ?? false,
    blinded_off: overrides.blinded_off ?? false,
    bounties_collected: overrides.bounties_collected ?? 0,
    metadata: overrides.metadata ?? { verified_at: verifiedAt },
  };
}

function createWave4RoomState(): Wave4RoomState {
  return {
    t4Players: [],
    t5Players: [],
    t2Players: [],
    t4MoveOrders: [],
    t4RunnerRequests: [],
    tabletDataUrls: [],
    completedRunnerIds: [],
    failVerifyWithNetworkReset: false,
    revokedTables: new Set<number>(),
    verifyCalls: [],
    batchVerifyCalls: [],
    scanInCalls: [],
    chipCalls: [],
    pairingSheetCalls: [],
    redeemPairCalls: [],
    auditDrawerHeaders: [],
  };
}

async function attachWave4Context(
  context: BrowserContext,
  baseURL: string | undefined,
  state: Wave4RoomState,
  opts: {
    tableNumber?: number; role?: string; tableTheme?: string;
    shotClockEnabled?: boolean; fleetShotClockActive?: boolean; shotClockSeconds?: number;
    tournamentName?: string; buyinAmount?: number; buyinFee?: number;
  } = {},
) {
  const origin = new URL(baseURL!).origin;
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) {
    throw new Error('Synthetic Wave 4 tablet workflows require a local server.');
  }

  const now = new Date().toISOString();
  const shotClock = {
    enabled: opts.shotClockEnabled === true,
    seconds: opts.shotClockSeconds ?? 30,
    time_bank_chips: 0,
    time_bank_seconds: 30,
    device_target: 'table_tablet',
  };
  const tabletOps = {
    default_tablet_language: 'en', idle_tablet_dim_minutes: 15,
    allow_freeroll_tablet_walkup_reg: false, auto_print_seat_ticket: false, unverified_alert_minutes: 10,
    ...(opts.tableTheme ? { table_theme: opts.tableTheme } : {}),
  };
  const tournament = {
    id: TOURNAMENT_ID,
    venue_id: VENUE,
    name: opts.tournamentName ?? 'Wave 4 Championship',
    status: 'running',
    buyin_amount: opts.buyinAmount ?? 150,
    buyin_fee: opts.buyinFee ?? 30,
    starting_chips: 25000,
    current_level: 1,
    blind_structure: [
      { level: 1, small_blind: 100, big_blind: 200, ante: 200, duration: 20 },
      { level: 2, small_blind: 200, big_blind: 400, ante: 400, duration: 20 },
    ],
    shot_clock: shotClock,
    settings: {
      clock_preset_id: 'navy', shot_clock: shotClock,
      shot_clock_enabled: shotClock.enabled, shot_clock_seconds: shotClock.seconds,
      shot_clock_time_banks: shotClock.time_bank_chips, shot_clock_time_bank_seconds: shotClock.time_bank_seconds,
      fleet_shot_clock_active: opts.fleetShotClockActive === true,
    },
  };

  await context.routeWebSocket((url) => !url.pathname.startsWith('/_next/'), (ws) => ws.close());

  await context.addInitScript(({ targetOrigin, venueId, tableNum, role }) => {
    if (location.origin !== targetOrigin) return;
    const exp = new Date(Date.now() + 864e5 * 7).toISOString();
    const venue = { id: venueId, name: 'Commander Wave 4 Club', timezone: 'America/Chicago' };
    localStorage.setItem('commander_venue', JSON.stringify(venue));
    localStorage.setItem(
      'commander_staff',
      JSON.stringify({
        id: `wave4-${role}`,
        user_id: `wave4-${role}`,
        role,
        venue_id: venueId,
        venue_name: venue.name,
        display_name: role === 'cashier' ? 'Cage Operator' : 'Floor Lead',
        auth_type: 'pin',
        pin_verified: true,
        sig: 'synthetic-wave4',
        session_ts: Date.now(),
        expires_at: exp,
      }),
    );
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: venueId, status: 'active', tier: 'enterprise' }));
    localStorage.setItem('commander_td_auto_print_ticket', 'false');
    localStorage.setItem('commander_tablet_lang', 'en');
    localStorage.setItem(
      'commander_device_credentials_v1',
      JSON.stringify({
        [`${venueId}:4`]: { token: 'tok-w4-table-4', expires_at: exp },
        [`${venueId}:5`]: { token: 'tok-w4-table-5', expires_at: exp },
        [`${venueId}:2`]: { token: 'tok-w4-table-2', expires_at: exp },
      }),
    );
    localStorage.setItem(
      'commander_device_token',
      JSON.stringify({ token: `tok-w4-table-${tableNum}`, venue_id: venueId, table_number: tableNum, kind: 'tablet' }),
    );
  }, { targetOrigin: origin, venueId: VENUE, tableNum: opts.tableNumber ?? 4, role: opts.role ?? 'owner' });

  await context.route('**/*', async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    const headers = {
      'access-control-allow-origin': origin,
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
    };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.origin !== origin) return route.fulfill({ status: 204, headers, body: '' });
    if (!url.pathname.startsWith('/api/')) return route.continue();

    const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
    const method = req.method();
    const ok = (data: unknown, status = 200) =>
      route.fulfill({
        status,
        headers,
        json: {
          success: true,
          data,
        },
      });
    const errRes = (status: number, code: string, message: string, extra: Record<string, unknown> = {}) =>
      route.fulfill({
        status,
        headers,
        json: {
          success: false,
          code,
          error: { code, message },
          message,
          ...extra,
        },
      });

    // POST /api/commander/tournaments/{tid}/register (Cage registration winning a contested seat)
    if (method === 'POST' && path === `/tournaments/${TOURNAMENT_ID}/register`) {
      const body = (req.postDataJSON() || {}) as Record<string, unknown>;
      const tNum = Number(body.table_number ?? 4);
      const sNum = Number(body.seat_number ?? 3);
      const list = tNum === 5 ? state.t5Players : state.t4Players;
      const existing = list.find((p) => p.seat_number === sNum);
      if (existing) {
        return errRes(409, 'SEAT_OCCUPIED', `Seat ${sNum} At Table ${tNum} Is Occupied By ${existing.player_name}`);
      }
      const created = makeTournamentSeat({
        entry_id: String(body.entry_id || ENTRY_3),
        player_name: String(body.player_name || 'Dana Cage'),
        table_number: tNum,
        seat_number: sNum,
        verified: false,
      });
      if (tNum === 5) state.t5Players.push(created);
      else state.t4Players.push(created);
      return ok({ entry: created, seat_assignment: { table_number: tNum, seat_number: sNum } }, 201);
    }

    // POST /api/commander/tournaments/{tid}/tables/{tableNum}/verify-batch
    const batchMatch = path.match(/^\/tournaments\/([^/]+)\/tables\/(\d+)\/verify-batch$/);
    if (method === 'POST' && batchMatch) {
      const tableNum = Number(batchMatch[2]);
      const body = (req.postDataJSON() || {}) as Record<string, unknown>;
      const idempKey = req.headers()['x-idempotency-key'] || String(body.idempotency_key || '');
      state.batchVerifyCalls.push({ tableNumber: tableNum, body, idempotencyKey: idempKey });

      const verifyIds = new Set(Array.isArray(body.verify_entry_ids) ? body.verify_entry_ids.map(String) : []);
      const absentIds = new Set(Array.isArray(body.absent_entry_ids) ? body.absent_entry_ids.map(String) : []);
      const stamp = new Date().toISOString();
      const targetList = tableNum === 5 ? state.t5Players : state.t4Players;
      const verifiedOut: MockTournamentSeat[] = [];
      const absentOut: MockTournamentSeat[] = [];

      for (const p of targetList) {
        if (verifyIds.has(p.entry_id)) {
          p.status = 'active';
          p.verified = true;
          p.verified_at = stamp;
          p.pending_verification = false;
          p.incoming_move = false;
          p.absent_marked = false;
          p.blinded_off = false;
          p.metadata = { verified_at: stamp };
          verifiedOut.push(p);
        } else if (absentIds.has(p.entry_id)) {
          p.status = 'seated';
          p.verified = false;
          p.verified_at = null;
          p.pending_verification = true;
          p.absent_marked = true;
          p.blinded_off = true;
          p.metadata = { verified_at: null, absent_marked_at: stamp, blinded_off: true };
          absentOut.push(p);
        }
      }
      return ok({
        verified: verifiedOut,
        absent: absentOut,
        skipped: [],
        counts: { verified: verifiedOut.length, absent: absentOut.length, skipped: 0 },
      });
    }

    // POST /api/commander/tournaments/{tid}/entries/{eid}/verify
    const verifyMatch = path.match(/^\/tournaments\/([^/]+)\/entries\/([^/]+)\/verify$/);
    if (method === 'POST' && verifyMatch) {
      if (state.failVerifyWithNetworkReset) {
        return route.abort('connectionreset');
      }
      const entryId = decodeURIComponent(verifyMatch[2]);
      const body = (req.postDataJSON() || {}) as Record<string, unknown>;
      const idempKey = req.headers()['x-idempotency-key'] || String(body.idempotency_key || '');
      state.verifyCalls.push({ entryId, body, idempotencyKey: idempKey });

      const stamp = new Date().toISOString();
      const target = [...state.t4Players, ...state.t5Players].find((p) => p.entry_id === entryId);
      const alreadyVerified = Boolean(target?.verified && !target?.incoming_move);
      if (target) {
        target.status = 'active';
        target.verified = true;
        target.verified_at = target.verified_at || stamp;
        target.pending_verification = false;
        target.incoming_move = false;
        target.absent_marked = false;
        target.blinded_off = false;
        target.metadata = { verified_at: target.verified_at };
      }
      state.t4MoveOrders = state.t4MoveOrders.filter((o) => o.entry_id !== entryId);
      return ok({
        entry: target || { id: entryId, entry_id: entryId, status: 'active' },
        verified: true,
        already_verified: alreadyVerified,
        status: 'active',
        verified_at: target?.verified_at || stamp,
        pending_verification: false,
      });
    }

    // PUT /api/commander/tournaments/{tid}/entries/{eid}/chips
    const chipsMatch = path.match(/^\/tournaments\/([^/]+)\/entries\/([^/]+)\/chips$/);
    if (method === 'PUT' && chipsMatch) {
      const entryId = decodeURIComponent(chipsMatch[2]);
      const body = (req.postDataJSON() || {}) as Record<string, unknown>;
      const chips = Number(body.chips ?? 0);
      state.chipCalls.push({ entryId, chips });
      const target = [...state.t4Players, ...state.t5Players].find((p) => p.entry_id === entryId);
      if (target) target.current_chips = chips;
      return ok({ entry: target || { id: entryId, current_chips: chips }, chips });
    }

    // POST /api/commander/tournaments/{tid}/move-player
    if (method === 'POST' && path === `/tournaments/${TOURNAMENT_ID}/move-player`) {
      const body = (req.postDataJSON() || {}) as Record<string, unknown>;
      const entryId = String(body.entry_id || '');
      const toTable = Number(body.to_table ?? 5);
      const toSeat = Number(body.to_seat ?? 2);
      const idx = state.t4Players.findIndex((p) => p.entry_id === entryId);
      if (idx < 0) return errRes(404, 'NOT_FOUND', 'Entry Not Found At Source Table');
      const [moved] = state.t4Players.splice(idx, 1);
      const fromTable = moved.table_number;
      const fromSeat = moved.seat_number;
      const movedAt = new Date().toISOString();
      moved.table_number = toTable;
      moved.seat_number = toSeat;
      moved.status = 'seated';
      moved.verified = false;
      moved.verified_at = null;
      moved.pending_verification = true;
      moved.incoming_move = true;
      moved.incoming_move_from = fromTable;
      moved.metadata = {
        verified_at: null,
        incoming_move: { from_table: fromTable, from_seat: fromSeat, to_table: toTable, to_seat: toSeat, moved_at: movedAt },
      };
      if (toTable === 5) state.t5Players.push(moved);
      else state.t4Players.push(moved);
      state.t4MoveOrders.push({
        entry_id: moved.entry_id,
        player_name: moved.player_name,
        from_seat: fromSeat,
        to_table: toTable,
        to_seat: toSeat,
        moved_at: movedAt,
      });
      return ok({ move: { from_table: fromTable, from_seat: fromSeat, to_table: toTable, to_seat: toSeat }, entry: moved });
    }

    // POST /api/commander/dealer/player-scan-in
    if (method === 'POST' && path === '/dealer/player-scan-in') {
      const body = (req.postDataJSON() || {}) as Record<string, unknown>;
      const tNum = Number(body.table_number);
      const sNum = Number(body.seat_number) || 1;
      const qr = String(body.qr_code || '');

      if (tNum === 4 || tNum === 5) {
        const list = tNum === 5 ? state.t5Players : state.t4Players;
        const occupant = list.find((p) => p.seat_number === sNum);
        if (occupant) {
          state.scanInCalls.push({ body, status: 409 });
          return errRes(409, 'SEAT_OCCUPIED', `Seat ${sNum} At Table ${tNum} Is Occupied By ${occupant.player_name}`);
        }
        const entry = makeTournamentSeat({
          entry_id: `55555555-5555-4555-8555-5555555555${String(sNum).padStart(2, '0')}`,
          player_name: qr.includes('RACE') ? 'Morgan Race' : `Scanned Player ${sNum}`,
          table_number: tNum,
          seat_number: sNum,
          verified: true,
        });
        list.push(entry);
        state.scanInCalls.push({ body, status: 200 });
        return ok({ mode: 'tournament', entry, player_name: entry.player_name, table_number: tNum, seat_number: sNum, current_chips: 25000, verified: true });
      }

      // Cash table 2
      const cashOcc = state.t2Players.find((p) => p.seat_number === sNum);
      if (cashOcc) {
        state.scanInCalls.push({ body, status: 409 });
        return errRes(409, 'SEAT_OCCUPIED', `Seat ${sNum} Is Occupied By ${cashOcc.player_name}`);
      }
      const cashPlayer: MockCashSeat = {
        id: `sess-cash-${sNum}`,
        session_id: `sess-cash-${sNum}`,
        player_name: qr.includes('001') ? 'Taylor Rapid One' : `Taylor Rapid ${sNum}`,
        member_id: `mem-cash-${sNum}`,
        seat_number: sNum,
        table_number: 2,
        status: 'active',
        session_status: 'active',
        time_remaining: 7200,
        time_balance_minutes: 120,
        membership_status: 'active',
        membership_tier: 'gold',
        membership_required: true,
        membership_valid: true,
        membership_check_status: 'checked',
        time_required: true,
        has_time_clock: true,
        is_tournament_player: false,
      };
      state.t2Players.push(cashPlayer);
      state.scanInCalls.push({ body, status: 200 });
      return ok({
        mode: 'cash',
        session: cashPlayer,
        session_id: cashPlayer.session_id,
        player_name: cashPlayer.player_name,
        table_number: 2,
        seat_number: sNum,
        time_allocated_minutes: 120,
        time_minutes: 120,
      });
    }

    // POST /api/commander/dealer/device-token (fleet_pairing_sheet & redeem_pairing_code)
    if (method === 'POST' && path === '/dealer/device-token') {
      const body = (req.postDataJSON() || {}) as Record<string, unknown>;
      const act = String(body.action || '').toLowerCase();
      if (act === 'fleet_pairing_sheet') {
        state.pairingSheetCalls.push(body);
        const nums = Array.isArray(body.table_numbers) && body.table_numbers.length > 0
          ? body.table_numbers.map(Number)
          : [2, 4, 5];
        const expiresAt = new Date(Date.now() + 15 * 60_000).toISOString();
        const items = nums.map((n) => ({
          table_number: n,
          table_name: `Table ${n}`,
          pairing_code: `PAIR-T${n}-W4`,
          pairing_label: `T${String(n).padStart(2, '0')}-W4`,
          pairing_url: `${origin}/commander/tablet/${n}?venue=${VENUE}&pair=PAIR-T${n}-W4`,
          qr_url: `${origin}/commander/tablet/${n}?venue=${VENUE}&pair=PAIR-T${n}-W4`,
          expires_at: expiresAt,
          expires_in_seconds: 900,
        }));
        return ok({ items, expires_at: expiresAt, expires_in_seconds: 900 });
      }
      if (act === 'redeem_pairing_code') {
        state.redeemPairCalls.push(body);
        const code = String(body.pairing_code || '');
        const tNum = Number(body.table_number || 4);
        if (!code || code === 'EXPIRED-CODE' || code === 'EXPIRED') {
          return errRes(401, 'PAIRING_CODE_EXPIRED', 'Pairing Code Expired Or Invalid - Regenerate Sheet');
        }
        const payloadB64 = Buffer.from(
          JSON.stringify({ v: 1, k: 'tablet', vn: String(VENUE), t: tNum, did: `dev-w4-t${tNum}` }),
          'utf8'
        ).toString('base64url');
        const minted = `${payloadB64}.w4sig`;
        return ok({
          device_token: minted,
          token: minted,
          venue_id: VENUE,
          table_number: tNum,
          expires_at: new Date(Date.now() + 864e5 * 180).toISOString(),
        });
      }
      return ok({ token: 'tok-single', venue_id: VENUE, table_number: Number(body.table_number || 4) }, 201);
    }

    // POST /api/commander/staff/verify-pin (Manager PIN for ephemeral Audit Drawer session)
    if (method === 'POST' && path === '/staff/verify-pin') {
      return ok({
        staff: {
          id: 'mgr-pin-1',
          user_id: 'mgr-pin-1',
          role: 'manager',
          venue_id: VENUE,
          display_name: 'Floor Manager',
          auth_type: 'pin',
          pin_verified: true,
          sig: 'synthetic-override-sig',
        },
      });
    }

    // GET /api/commander/tables/{n}/audit-drawer
    const auditMatch = path.match(/^\/tables\/(\d+)\/audit-drawer$/);
    if (method === 'GET' && auditMatch) {
      const hdr = req.headers()['x-staff-session'] || '';
      state.auditDrawerHeaders.push(hdr);
      if (!hdr) {
        return errRes(401, 'STAFF_REQUIRED', 'Staff PIN Required');
      }
      return ok({
        events: [
          {
            id: 'aud-1',
            kind: 'audit',
            action: 'verify_player',
            summary: 'Verified Seat 3 At Table 4',
            actor_name: 'Floor Manager',
            created_at: now,
            status: 'success',
          },
        ],
      });
    }

    // PATCH /api/commander/services/{id} (Runner request completion)
    const servicePatchMatch = path.match(/^\/services\/([^/]+)$/);
    if (method === 'PATCH' && servicePatchMatch) {
      const reqId = decodeURIComponent(servicePatchMatch[1]);
      state.completedRunnerIds.push(reqId);
      state.t4RunnerRequests = state.t4RunnerRequests.filter((r) => String(r.id) !== reqId);
      return ok({ id: reqId, status: 'completed' });
    }

    // GET /api/commander/dealer/tablet-data
    if (method === 'GET' && path === '/dealer/tablet-data') {
      state.tabletDataUrls.push(`${path}${url.search}`);
      const rawTable = url.searchParams.get('table');
      if (!rawTable || !Number.isInteger(Number(rawTable)) || Number(rawTable) < 1) {
        return errRes(400, 'VALIDATION_ERROR', 'Table Parameter Is Required');
      }
      const tNum = Number(rawTable);
      if (state.revokedTables.has(tNum)) {
        return errRes(401, 'DEVICE_CREDENTIAL_REVOKED', 'This Tablet Was Revoked By Floor Staff', {
          code: 'device_revoked',
          revoked: true,
        });
      }
      if (tNum === 2) {
        return ok({
          venue_name: 'Commander Wave 4 Club',
          venue_type: 'texas',
          table_policy: { membership_required: true, cash_time_billing_required: true },
          access: 'device',
          paired: true,
          table: {
            id: TABLE_2_ID,
            venue_id: VENUE,
            table_number: 2,
            table_name: 'Table 2',
            max_seats: 9,
            status: 'in_use',
            mode: 'cash',
            table_purpose: 'cash',
            game_type: 'NLH',
            stakes: '1/3',
            house_rules: {},
          },
          game: { id: CASH_GAME_2_ID, game_type: 'NLH', stakes: '1/3', status: 'running', max_players: 9 },
          players: state.t2Players,
          seats: state.t2Players,
          sessions: state.t2Players,
          dealer: { id: 'd-2', name: 'Jordan Dealer', started_at: now },
          promotions: [],
          announcements: [],
          high_hand: {
            id: 'hh-w4',
            player_name: 'Riley North',
            hand_rank: 'Quad Aces',
            hand_description: 'Quad Aces',
            notes: 'Quad Aces',
            prize_amount: 500,
            table_number: 2,
          },
          high_hand_ticker: {
            player_name: 'Riley North',
            hand_rank: 'Quad Aces',
            prize_amount: 500,
            ends_at: null,
            created_at: now,
          },
          waitlist_count: 2,
          outgoing_move_orders: [],
          runner_requests: [],
          incoming_holds: [],
          next_tournament: null,
          tablet_ops: tabletOps,
          ping_requested_at: null,
          active_directives: [],
        });
      }

      const players = tNum === 5 ? state.t5Players : state.t4Players;
      return ok({
        venue_name: 'Commander Wave 4 Club',
        venue_type: 'texas',
        table_policy: { membership_required: false, cash_time_billing_required: false },
        access: 'device',
        paired: true,
        table: {
          id: tNum === 5 ? TABLE_5_ID : TABLE_4_ID,
          venue_id: VENUE,
          table_number: tNum,
          table_name: `Table ${tNum}`,
          max_seats: 9,
          status: 'in_use',
          mode: 'tournament',
          table_purpose: 'tournament',
          tournament_id: TOURNAMENT_ID,
          game_type: 'NLH',
          house_rules: {},
        },
        tournament,
        players,
        seats: players,
        dealer: { id: 'd-1', name: 'Casey Dealer', started_at: now },
        promotions: [],
        announcements: [],
        high_hand: null,
        high_hand_ticker: null,
        waitlist_count: 0,
        outgoing_move_orders: tNum === 4 ? state.t4MoveOrders : [],
        runner_requests: tNum === 4 ? state.t4RunnerRequests : [],
        incoming_holds: [],
        next_tournament: null,
        tablet_ops: tabletOps,
        ping_requested_at: null,
        active_directives: [],
      });
    }

    if (method === 'GET' && path === '/tables/by-number') {
      const tNum = Number(url.searchParams.get('tableNumber') || '4');
      return ok({
        id: tNum === 5 ? TABLE_5_ID : tNum === 2 ? TABLE_2_ID : TABLE_4_ID,
        venue_id: VENUE,
        table_number: tNum,
        table_name: `Table ${tNum}`,
        max_seats: 9,
        status: 'in_use',
        mode: tNum === 2 ? 'cash' : 'tournament',
        table_purpose: tNum === 2 ? 'cash' : 'tournament',
        ...(tNum === 2 ? { stakes: '1/3' } : { tournament_id: TOURNAMENT_ID, tournament }),
        game_type: 'NLH',
        hands_dealt: 10,
      });
    }

    if (method === 'GET' && path === '/tables') {
      const cashGame = {
        id: CASH_GAME_2_ID,
        venue_id: VENUE,
        table_id: TABLE_2_ID,
        game_type: 'NLH',
        stakes: '1/3',
        status: 'running',
        current_players: state.t2Players.length,
        max_players: 9,
      };
      return ok({
        tables: [
          { id: TABLE_2_ID, venue_id: VENUE, table_number: 2, table_name: 'Table 2', max_seats: 9, status: 'in_use', mode: 'cash', table_purpose: 'cash', game_type: 'NLH', stakes: '1/3', commander_games: [cashGame] },
          { id: TABLE_4_ID, venue_id: VENUE, table_number: 4, table_name: 'Table 4', max_seats: 9, status: 'in_use', mode: 'tournament', table_purpose: 'tournament', tournament_id: TOURNAMENT_ID, tournament, game_type: 'NLH' },
          { id: TABLE_5_ID, venue_id: VENUE, table_number: 5, table_name: 'Table 5', max_seats: 9, status: 'in_use', mode: 'tournament', table_purpose: 'tournament', tournament_id: TOURNAMENT_ID, tournament, game_type: 'NLH' },
        ],
        games: [cashGame],
      });
    }

    if (method === 'GET' && path === `/tournaments/${TOURNAMENT_ID}/floor-view`) {
      const entries = [...state.t4Players, ...state.t5Players];
      return ok({
        server_now_ms: Date.now(),
        tournament,
        clock: {
          current_level: 1,
          display_level: 2,
          current_blinds: { small_blind: 200, big_blind: 400, ante: 400, is_break: false },
          next_blinds: { small_blind: 300, big_blind: 600, ante: 600 },
          clock_state: { status: 'running', remaining_seconds: 900 },
        },
        stats: { total_entries: entries.length, players_remaining: entries.length, average_stack: 25000, late_reg_open: true },
        alerts: {},
        tables: [
          { table_number: 4, max_seats: 9, player_count: state.t4Players.length, available_seats: 9 - state.t4Players.length, color: 'green', players: state.t4Players },
          { table_number: 5, max_seats: 9, player_count: state.t5Players.length, available_seats: 9 - state.t5Players.length, color: 'green', players: state.t5Players },
        ],
        entries,
        alternates: [],
        eliminated: [],
      });
    }

    if (method === 'GET' && path === `/tournaments/${TOURNAMENT_ID}/clock`) {
      return ok({
        tournament,
        currentBlind: { level: 2, smallBlind: 200, bigBlind: 400, ante: 400, isBreak: false },
        clock: { timeRemaining: 900, isRunning: true, isPaused: false },
      });
    }
    if (method === 'GET' && path === `/tournaments/${TOURNAMENT_ID}/hand-for-hand`) return ok({ active: false, completed_tables: [] });
    if (method === 'GET' && path === `/tournaments/${TOURNAMENT_ID}/auto-break`) return ok({ should_break: false });
    if (method === 'GET' && path === '/dealer/current') return ok({ dealer: { id: 'd-1', name: 'Casey Dealer', started_at: now } });
    if (method === 'GET' && path === '/dealer/sessions') return route.fulfill({ headers, json: { success: true, data: state.t2Players } });
    if (method === 'GET' && path === '/dealer/sessions-batch') return ok({ '2': state.t2Players });
    if (method === 'GET' && path === '/dealers/rotations') return ok({ rotations: [] });
    if (method === 'GET' && path === '/displays/status') {
      return route.fulfill({
        headers,
        json: {
          success: true,
          data: [
            {
              device_id: 'tablet-table-4',
              device_type: 'tablet',
              is_online: true,
              last_heartbeat: now,
            },
            {
              device_id: 'tablet-table-2',
              device_type: 'tablet',
              is_online: true,
              last_heartbeat: now,
            },
          ],
        },
      });
    }
    if (method === 'GET' && path === '/dealer/device-token') {
      return ok({
        devices: [
          {
            device_id: 'tablet-table-4',
            table_number: 4,
            is_online: true,
            last_heartbeat: now,
            low_battery: false,
            sync_degraded: false,
            telemetry: { battery_pct: 84, battery_charging: true, sync_mode: 'live', camera_permission: 'granted', telemetry_at: now },
          },
          {
            device_id: 'tablet-table-2',
            table_number: 2,
            is_online: true,
            last_heartbeat: now,
            low_battery: true,
            sync_degraded: true,
            telemetry: { battery_pct: 12, battery_charging: false, sync_mode: 'polling', camera_permission: 'denied', telemetry_at: now },
          },
        ],
      });
    }
    if (method === 'GET' && path === '/floor/directives') return ok({ active: [], recent: [] });
    if (method === 'GET' && path === '/player/table-concierge') return ok({ requests: [], pending_count: 0 });
    if (method === 'GET' && path === '/settings') return ok({
      venue_id: VENUE, security_gate_enabled: false,
      venue_profile: { id: VENUE, name: 'Commander Wave 4 Club', venue_type: 'texas' },
      desk_customization: { tablet_ops: tabletOps },
    });
    return ok({});
  });
}

async function openEmptySeatScanner(page: Page, seatNumber: number) {
  const seatLocator = page.locator(`[aria-label^="Seat ${seatNumber} Open"], [data-seat="${seatNumber}"]`).first();
  await expect(seatLocator, `Open Seat ${seatNumber} should be visible`).toBeVisible({ timeout: 20_000 });
  await seatLocator.click();
}

async function fillAndSubmitScanCode(page: Page, qrCode: string) {
  const input = page
    .locator('input[placeholder*="QR" i], input[placeholder*="Member" i], input[placeholder*="Card" i], input[placeholder*="Code" i]')
    .last();
  await expect(input, 'Sit Player QR code input should be visible').toBeVisible({ timeout: 15_000 });
  await input.fill(qrCode);
  const submitBtn = page
    .getByRole('button', {
      name: /^(?:Seat|Sit Player|Seat Player|Seat & Verify|Seat & Register|Scan In|Scan & Seat|Register & Seat|Confirm|Check In|Submit)$/i,
    })
    .last();
  if (await submitBtn.isVisible({ timeout: 1500 }).catch(() => false)) {
    await submitBtn.click();
  } else {
    await input.press('Enter');
  }
}

test.describe('Table Tablets Wave 4 Workflows & Two-Device Concurrency', () => {
  test('1. Two-device Cage vs Dealer Seat 3 race (409 SEAT_OCCUPIED) + Move-Order Banner & Incoming Move Verify', async ({
    browser,
    baseURL,
  }) => {
    const state = createWave4RoomState();
    const cageContext = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block', recordVideo: undefined });
    const tabletContext = await browser.newContext({ viewport: { width: 1024, height: 768 }, serviceWorkers: 'block', recordVideo: undefined });

    try {
      await attachWave4Context(cageContext, baseURL, state, { tableNumber: 4, role: 'cashier' });
      await attachWave4Context(tabletContext, baseURL, state, { tableNumber: 4, role: 'owner' });

      const cagePage = await cageContext.newPage();
      const tabletPage = await tabletContext.newPage();

      await Promise.all([
        cagePage.goto(`${baseURL}/commander/td/${TOURNAMENT_ID}/register`),
        tabletPage.goto(`${baseURL}/commander/tablet/4`),
      ]);
      await expect(tabletPage.getByText(/Wave 4 Championship/i).first()).toBeVisible({ timeout: 25_000 });

      // Dealer opens Seat 3 QR scan modal on tabletPage while Cage simultaneously claims Table 4 Seat 3
      await openEmptySeatScanner(tabletPage, 3);
      const cageRes = await cagePage.evaluate(async ({ tid }) => {
        const r = await fetch(`/api/commander/tournaments/${tid}/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ player_name: 'Dana Cage', table_number: 4, seat_number: 3 }),
        });
        return { status: r.status, json: await r.json() };
      }, { tid: TOURNAMENT_ID });
      expect(cageRes.status).toBe(201);

      // Dealer submits conflicting QR scan onto Seat 3 -> server enforces single winner with 409 SEAT_OCCUPIED
      await fillAndSubmitScanCode(tabletPage, 'CMD-RACE-QR-003');
      await expect.poll(() => state.scanInCalls.length, { timeout: 10_000 }).toBe(1);
      expect(state.scanInCalls[0].status).toBe(409);
      await expect(tabletPage.getByText(/Seat 3 At Table 4 Is Occupied By Dana Cage/i).first()).toBeVisible({ timeout: 10_000 });

      // Close modal & verify winning Cage seat is intact (not corrupted by the failed scan)
      await tabletPage.keyboard.press('Escape');
      expect(state.t4Players).toHaveLength(1);
      expect(state.t4Players[0].player_name).toBe('Dana Cage');

      // Floor / Cage moves Dana Cage from Table 4 Seat 3 -> Table 5 Seat 2
      const moveRes = await cagePage.evaluate(async ({ tid, eid }) => {
        const r = await fetch(`/api/commander/tournaments/${tid}/move-player`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ entry_id: eid, to_table: 5, to_seat: 2 }),
        });
        return { status: r.status, json: await r.json() };
      }, { tid: TOURNAMENT_ID, eid: ENTRY_3 });
      expect(moveRes.status).toBe(200);

      // Source table (/commander/tablet/4) renders Move-Order Banner
      await tabletPage.reload();
      const moveBanner = tabletPage.locator('[data-testid="tablet-move-order-banner"]');
      await expect(moveBanner).toBeVisible({ timeout: 20_000 });
      await expect(moveBanner).toContainText(/Move Order:\s*Seat 3\s*-\s*Dana Cage\s*->\s*Table 5 Seat 2/i);

      // Destination table (/commander/tablet/5) renders Incoming Move badge + one-tap Verify
      await tabletPage.goto(`${baseURL}/commander/tablet/5`);
      await expect(tabletPage.getByText(/Dana Cage/i).first()).toBeVisible({ timeout: 20_000 });
      await expect(tabletPage.getByText(/Incoming Move/i).first()).toBeVisible({ timeout: 10_000 });
      const verifyBtn = tabletPage.getByRole('button', { name: /^Verify Dana Cage At Seat 2$|^Verify$/i }).first();
      await expect(verifyBtn).toBeVisible({ timeout: 10_000 });
      await verifyBtn.click();

      await expect.poll(() => state.verifyCalls.length, { timeout: 10_000 }).toBe(1);
      expect(state.verifyCalls[0].entryId).toBe(ENTRY_3);
      await expect(tabletPage.getByText(/Incoming Move/i)).toHaveCount(0, { timeout: 10_000 });
      await expect(tabletPage.getByText(/Dana Cage/i).first()).toBeVisible();
    } finally {
      await cageContext.close();
      await tabletContext.close();
    }
  });

  test('2. Batch "Verify Table Roster" (Verify All Present + Absent / Blinded-Off) and dual-operator idempotent Verify', async ({
    page,
    context,
    baseURL,
  }) => {
    const state = createWave4RoomState();
    state.t4Players = [
      makeTournamentSeat({ entry_id: ENTRY_1, player_name: 'Alex Alpha', seat_number: 1, verified: false }),
      makeTournamentSeat({ entry_id: ENTRY_2, player_name: 'Blake Beta', seat_number: 2, verified: false }),
      makeTournamentSeat({ entry_id: ENTRY_3, player_name: 'Casey Gamma', seat_number: 3, verified: false }),
    ];

    await attachWave4Context(context, baseURL, state, { tableNumber: 4 });
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto('/commander/tablet/4');

    const rosterBtn = page.locator('[data-testid="tablet-verify-roster-btn"]').or(page.getByRole('button', { name: /Verify Roster/i })).first();
    await expect(rosterBtn).toBeVisible({ timeout: 25_000 });
    await rosterBtn.click();

    await expect(page.getByText(/Verify Table 4 Roster/i).first()).toBeVisible({ timeout: 10_000 });
    // Uncheck Seat 3 (Casey Gamma) -> Absent / Blinded-Off
    const seat3Toggle = page.getByRole('button', { name: /Seat 3 Casey Gamma Present/i }).first();
    await expect(seat3Toggle).toBeVisible({ timeout: 10_000 });
    await seat3Toggle.click();

    const submitBatchBtn = page.getByRole('button', { name: /Verify All Present/i }).first();
    await expect(submitBatchBtn).toBeVisible({ timeout: 10_000 });
    await submitBatchBtn.click();

    await expect.poll(() => state.batchVerifyCalls.length, { timeout: 10_000 }).toBe(1);
    expect(state.batchVerifyCalls[0].tableNumber).toBe(4);
    expect(state.batchVerifyCalls[0].idempotencyKey).toBeTruthy();
    expect(state.batchVerifyCalls[0].body).toMatchObject({
      verify_entry_ids: [ENTRY_1, ENTRY_2],
      absent_entry_ids: [ENTRY_3],
    });

    // Verify UI transitions cleanly: 2 verified active seats + 1 Blinded Off seat
    await expect(page.getByText(/Blinded Off/i).first()).toBeVisible({ timeout: 10_000 });
    expect(state.t4Players.filter((p) => p.verified)).toHaveLength(2);
    expect(state.t4Players.filter((p) => p.absent_marked && p.blinded_off)).toHaveLength(1);

    // Dual-operator idempotent Verify on already-verified Seat 1 succeeds cleanly without error
    const replay = await page.evaluate(async ({ tid, eid }) => {
      const key = 'dual-op-idemp-key-001';
      const [a, b] = await Promise.all([
        fetch(`/api/commander/tournaments/${tid}/entries/${eid}/verify`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Idempotency-Key': key },
          body: JSON.stringify({ table_number: 4, seat_number: 1 }),
        }).then(async (r) => ({ status: r.status, body: await r.json() })),
        fetch(`/api/commander/tournaments/${tid}/entries/${eid}/verify`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Idempotency-Key': key },
          body: JSON.stringify({ table_number: 4, seat_number: 1 }),
        }).then(async (r) => ({ status: r.status, body: await r.json() })),
      ]);
      return { a, b };
    }, { tid: TOURNAMENT_ID, eid: ENTRY_1 });
    expect(replay.a.status).toBe(200);
    expect(replay.b.status).toBe(200);
    expect(replay.b.body?.data?.already_verified).toBe(true);
  });

  test('3. Offline Dealer Verify queue shows Syncing / 1 Queued pill and auto-flushes with X-Idempotency-Key on reconnect', async ({
    page,
    context,
    baseURL,
  }) => {
    const state = createWave4RoomState();
    state.t4Players = [
      makeTournamentSeat({ entry_id: ENTRY_3, player_name: 'Dana Cage', seat_number: 3, verified: false }),
    ];

    await attachWave4Context(context, baseURL, state, { tableNumber: 4 });
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto('/commander/tablet/4');

    await expect(page.getByText(/Dana Cage/i).first()).toBeVisible({ timeout: 25_000 });
    const syncPill = page.locator('[data-testid="tablet-sync-pill"]');
    await expect(syncPill).toBeVisible({ timeout: 10_000 });

    // Simulate network drop on Verify mutation
    state.failVerifyWithNetworkReset = true;
    const verifyBtn = page.getByRole('button', { name: /^Verify Dana Cage At Seat 3$|^Verify$/i }).first();
    await verifyBtn.click();

    await expect(page.locator('[data-testid="seat-syncing-badge"]').or(page.getByText(/Syncing\.\.\./i)).first()).toBeVisible({ timeout: 10_000 });
    await expect(syncPill).toContainText(/1 Queued|Offline/i, { timeout: 10_000 });
    expect(state.verifyCalls).toHaveLength(0);

    // Restore connectivity & trigger browser online event -> queued Verify replays with X-Idempotency-Key
    state.failVerifyWithNetworkReset = false;
    await page.evaluate(() => window.dispatchEvent(new Event('online')));

    await expect.poll(() => state.verifyCalls.length, { timeout: 15_000 }).toBe(1);
    expect(state.verifyCalls[0].entryId).toBe(ENTRY_3);
    expect(state.verifyCalls[0].idempotencyKey).toBeTruthy();
    await expect(page.getByText(/Pending Verify/i)).toHaveCount(0, { timeout: 10_000 });
    await expect(syncPill).not.toContainText(/1 Queued/i, { timeout: 10_000 });
  });

  test('4. Unified Sit Player, High-Hand Pill, EN/ES Toggle, Rapid Seat, Remote Revoke Wipe, Break Chip Count, & Fleet Pairing QR Sheet', async ({
    page,
    context,
    baseURL,
  }) => {
    const state = createWave4RoomState();
    state.t4Players = [
      makeTournamentSeat({ entry_id: ENTRY_3, player_name: 'Dana Cage', seat_number: 3, current_chips: 12000, verified: true }),
    ];

    await attachWave4Context(context, baseURL, state, { tableNumber: 2 });
    await page.setViewportSize({ width: 1280, height: 800 });

    // 4A. /commander/tablet/2: Unified Sit Player (no duplicate Scan QR), High Hand pill, EN/ES toggle, Rapid Seat, Remote Revoke Wipe
    await page.goto('/commander/tablet/2');
    await expect(page.getByRole('button', { name: /Sit Player/i }).first()).toBeVisible({ timeout: 25_000 });
    await expect(page.getByRole('button', { name: /^Scan QR$/i })).toHaveCount(0);

    const highHandPill = page.locator('[data-testid="tablet-high-hand-pill"]');
    await expect(highHandPill).toBeVisible({ timeout: 10_000 });
    await expect(highHandPill).toContainText(/High Hand.*Quad Aces/i);

    // Switch EN -> ES -> EN
    await page.getByRole('button', { name: /Switch Language To Spanish/i }).click();
    await expect(page.getByText(/Sentar Jugador/i).first()).toBeVisible({ timeout: 10_000 });
    await expect(highHandPill).toContainText(/Mano Alta/i);
    await page.getByRole('button', { name: /Switch Language To English/i }).click();
    await expect(page.getByText(/Sit Player/i).first()).toBeVisible({ timeout: 10_000 });

    // Open Sit Player modal on Seat 1 -> toggle Rapid Seat -> scan Seat 1 -> stays open & auto-advances to Seat 2
    await openEmptySeatScanner(page, 1);
    const rapidToggle = page.getByRole('button', { name: /Toggle Rapid Seat Auto-Next Seat/i });
    await expect(rapidToggle).toBeVisible({ timeout: 10_000 });
    await rapidToggle.click();

    await fillAndSubmitScanCode(page, 'CMD-RAPID-001');
    await expect.poll(() => state.scanInCalls.length, { timeout: 10_000 }).toBe(1);
    expect(state.scanInCalls[0].body).toMatchObject({ table_number: 2, seat_number: 1, qr_code: 'CMD-RAPID-001' });
    await expect(page.locator('[data-testid="rapid-seat-flash-banner"]')).toBeVisible({ timeout: 10_000 });
    // Modal stays open and advances to Seat 2
    await expect(page.getByText(/Sit Player.*Seat 2/i).first()).toBeVisible({ timeout: 10_000 });
    await page.keyboard.press('Escape');

    // Instant Remote Revoke Wipe on Table 2 (including seat timer PII & device credential)
    await page.evaluate((venueId) => {
      localStorage.setItem(
        `commander_seat_timers_${venueId}_t2`,
        JSON.stringify({ '1': { kind: 'tmw', label: 'Away / TMW (15m)', playerName: 'Taylor Rapid One', expiresAt: Date.now() + 60000 } }),
      );
    }, VENUE);
    state.revokedTables.add(2);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    const revokedScreen = page.locator('[data-testid="tablet-revoked-screen"], [data-testid="tablet-remote-revoked-screen"]').first();
    await expect(revokedScreen).toBeVisible({ timeout: 15_000 });
    const wipeCheck = await page.evaluate((venueId) => {
      const raw = localStorage.getItem('commander_device_credentials_v1');
      const map = raw ? JSON.parse(raw) : null;
      return {
        credRemaining: map ? (map[`${venueId}:2`] ?? null) : null,
        seatTimersRemaining: localStorage.getItem(`commander_seat_timers_${venueId}_t2`),
        staffRemaining: localStorage.getItem('commander_staff'),
      };
    }, VENUE);
    expect(wipeCheck.credRemaining).toBeNull();
    expect(wipeCheck.seatTimersRemaining).toBeNull();
    expect(wipeCheck.staffRemaining).toBeNull();

    // MEDIUM-1 regression: even if revoked state clears on server and an online/poll
    // fires with 200 public data, the revoked lockout stays locked & zero PII re-hydrates!
    state.revokedTables.delete(2);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForTimeout(400);
    await expect(revokedScreen).toBeVisible({ timeout: 5_000 });
    await expect(page.getByText(/Taylor Rapid One/i)).toHaveCount(0);

    // 4B. /commander/dealer/4: Break Chip Count keypad (25.5 + K -> 25,500)
    await page.goto('/commander/dealer/4');
    await expect(page.getByText(/Dana/i).first()).toBeVisible({ timeout: 25_000 });
    const chipCountBtn = page
      .locator('[data-testid="dealer-break-chip-count-btn"]')
      .or(page.getByRole('button', { name: /Break Chip Count/i }))
      .first();
    await expect(chipCountBtn).toBeVisible({ timeout: 10_000 });
    await chipCountBtn.click();

    await expect(page.getByText(/Break Chip Count.*Table 4/i).first()).toBeVisible({ timeout: 10_000 });
    await page.getByRole('button', { name: /^Clear$/i }).click();
    await page.getByRole('button', { name: /^2$/ }).click();
    await page.getByRole('button', { name: /^5$/ }).click();
    await page.getByRole('button', { name: /^\.$/ }).click();
    await page.getByRole('button', { name: /^5$/ }).click();
    await page.getByRole('button', { name: /^K\b/i }).click();
    await expect(page.locator('[data-testid="chip-count-draft-value"]')).toHaveText('25,500');

    await page.getByRole('button', { name: /Save & (Next|Finish)/i }).click();
    await expect.poll(() => state.chipCalls.length, { timeout: 10_000 }).toBe(1);
    expect(state.chipCalls[0]).toEqual({ entryId: ENTRY_3, chips: 25500 });

    // 4C. /commander/table-tablets: Battery/Sync Telemetry badges (via mergeDeviceTokenTelemetry) + Open Runner Queue + Pairing QR Wall Sheet modal
    state.t4RunnerRequests = [
      {
        id: 'run-req-1',
        request_type: 'rebuy_runner',
        seat_number: 3,
        player_name: 'Dana Cage',
        status: 'pending',
        details: { amount: 150 },
        created_at: new Date().toISOString(),
      },
    ];
    state.tabletDataUrls = [];
    await page.goto('/commander/table-tablets');
    await expect(
      page.locator('[data-testid="battery-badge-4"], [data-testid="table-card-telemetry-4"]').or(page.getByText(/84%/)).first(),
    ).toBeVisible({ timeout: 25_000 });
    await expect(
      page.locator('[data-testid="sync-mode-badge-4"]').or(page.getByText(/\bLive\b/)).first(),
    ).toBeVisible({ timeout: 10_000 });

    // Open Table 4 Fullscreen -> tap Seat 3 to open Player Menu -> verify Open Runner Queue loads via ?table=4 (never ?table_number=) and completes runner request
    const seat3Card = page.getByText(/Dana Cage/i).first();
    await expect(seat3Card).toBeVisible({ timeout: 15_000 });
    await seat3Card.click();
    await expect.poll(() => state.tabletDataUrls.some((u) => u.includes('?table=4') && !u.includes('table_number=')), { timeout: 10_000 }).toBe(true);
    await expect(page.getByRole('button', { name: /Close Fullscreen/i })).toBeVisible({ timeout: 10_000 });
    await page.getByText(/Dana Cage/i).last().click();
    await expect(page.getByText(/Rebuy Runner/i).first()).toBeVisible({ timeout: 10_000 });
    await page.getByRole('button', { name: /Mark Complete/i }).first().click();
    await expect.poll(() => state.completedRunnerIds.includes('run-req-1'), { timeout: 10_000 }).toBe(true);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /Close Fullscreen/i }).click();

    const pairingBtn = page
      .locator('[data-testid="open-pairing-qr-sheet-btn"]')
      .or(page.getByRole('button', { name: /Pairing QR/i }))
      .first();
    await expect(pairingBtn).toBeVisible({ timeout: 10_000 });
    await pairingBtn.click();

    await expect(page.getByText(/Pairing QR Wall Sheet/i).first()).toBeVisible({ timeout: 10_000 });
    await page.locator('[data-testid="generate-pairing-qr-sheet-btn"]').click();
    await expect.poll(() => state.pairingSheetCalls.length, { timeout: 10_000 }).toBe(1);
    expect(state.pairingSheetCalls[0]).toMatchObject({ action: 'fleet_pairing_sheet' });
    const tile4 = page.locator('[data-testid="pairing-qr-tile-4"]');
    await expect(tile4).toBeVisible({ timeout: 10_000 });
    await expect(tile4).toContainText('T04-W4');
    await expect(tile4).toContainText('Codes Expire In 15 Minutes');
    await expect(tile4).not.toContainText('PAIR-T4-W4');
    await expect(page.locator('[data-testid="print-qr-wall-sheet-btn"]')).toBeVisible({ timeout: 10_000 });

    // 4D. Short-lived ?pair= auto-exchange + URL strip & ephemeral Audit Drawer PIN isolation
    await page.goto(`/commander/tablet/4?venue=${VENUE}&pair=PAIR-T4-W4`);
    await expect.poll(() => state.redeemPairCalls.length, { timeout: 10_000 }).toBe(1);
    expect(state.redeemPairCalls[0]).toMatchObject({
      action: 'redeem_pairing_code',
      pairing_code: 'PAIR-T4-W4',
      table_number: 4,
    });
    await expect.poll(() => page.url(), { timeout: 10_000 }).not.toContain('pair=');

    // Clear commander_staff and verify Audit PIN never writes commander_staff to localStorage
    const auditBtn = page.getByRole('button', { name: /Table Audit Log/i });
    await expect(auditBtn).toBeVisible({ timeout: 20_000 });
    await page.evaluate(() => localStorage.removeItem('commander_staff'));
    await auditBtn.click();
    for (const digit of ['1', '2', '3', '4']) {
      await page.getByRole('button', { name: digit, exact: true }).last().click();
    }
    await page.getByRole('button', { name: /Unlock/i }).last().click();
    await expect.poll(() => state.auditDrawerHeaders.length, { timeout: 10_000 }).toBe(1);
    expect(state.auditDrawerHeaders[0]).toContain('mgr-pin-1');
    await expect(page.getByText(/Verified Seat 3 At Table 4/i).first()).toBeVisible({ timeout: 10_000 });
    const leakedStaff = await page.evaluate(() => localStorage.getItem('commander_staff'));
    expect(leakedStaff).toBeNull();
    // Closing the Audit Drawer immediately clears the ephemeral Manager PIN session
    await page.keyboard.press('Escape');
    await expect(page.getByText(/Verified Seat 3 At Table 4/i)).toHaveCount(0, { timeout: 10_000 });
    await auditBtn.click();
    await expect(page.getByText(/Enter Staff 4-Digit PIN/i).first()).toBeVisible({ timeout: 10_000 });
    await page.keyboard.press('Escape');
  });

  test('5. Expired ?pair=EXPIRED code returns 401 PAIRING_CODE_EXPIRED, shows error, strips URL, and stores no device token', async ({
    page,
    context,
    baseURL,
  }) => {
    const state = createWave4RoomState();
    state.t4Players = [makeTournamentSeat({ entry_id: ENTRY_3, player_name: 'Dana Cage', seat_number: 3, verified: true })];

    await attachWave4Context(context, baseURL, state, { tableNumber: 4 });
    // Start with NO existing device credential or staff session so we prove expired ?pair= never stores a token.
    await page.addInitScript(({ venueId }) => {
      try {
        localStorage.removeItem('commander_device_credentials_v1');
        localStorage.removeItem('commander_device_token');
        localStorage.removeItem(`commander_device_token_${venueId}_4`);
        localStorage.removeItem('commander_staff');
      } catch {}
    }, { venueId: VENUE });

    await page.goto(`/commander/tablet/4?venue=${VENUE}&pair=EXPIRED`);
    await expect.poll(() => state.redeemPairCalls.length, { timeout: 15_000 }).toBe(1);
    expect(state.redeemPairCalls[0]).toMatchObject({
      action: 'redeem_pairing_code',
      pairing_code: 'EXPIRED',
      table_number: 4,
    });
    await expect(page.getByText(/Pairing Code Expired|Expired Or Invalid/i).first()).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => page.url(), { timeout: 10_000 }).not.toContain('pair=');

    const storedAfterExpired = await page.evaluate((venueId) => {
      const mapRaw = localStorage.getItem('commander_device_credentials_v1');
      const map = mapRaw ? JSON.parse(mapRaw) : null;
      return {
        credFor4: map ? (map[`${venueId}:4`] ?? null) : null,
        legacyToken: localStorage.getItem('commander_device_token'),
      };
    }, VENUE);
    expect(storedAfterExpired.credFor4).toBeNull();
    expect(storedAfterExpired.legacyToken).toBeNull();
  });
});

test('dealer dispatch requires a real receipt and keeps Chip Runner separate from table changes', async ({ context, baseURL, page }) => {
  const state = createWave4RoomState();
  await attachWave4Context(context, baseURL, state, { tableNumber: 2 });
  const requests: string[] = [];
  const keys: string[] = [];
  await page.route('**/api/commander/floor-call', async route => {
    const req = route.request();
    const { dealer_request: reason, table_number } = req.postDataJSON();
    expect(table_number).toBe(2);
    requests.push(reason);
    keys.push(req.headers()['x-idempotency-key']);
    await route.fulfill({ json: requests.length === 1 ? { success: true } :
      { success: true, data: { id: reason, reason, status: 'pending' } } });
  });
  await page.goto('/commander/dealer/2');
  const floor = page.getByRole('button', { name: 'Floor!', exact: true });
  await floor.click({ timeout: 25000 });
  await expect(page.getByText(/Floor Assistance Request Failed/i)).toBeVisible();
  await floor.click();
  await expect(page.getByText('Floor Assistance · Pending').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Brush', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Dealer Break', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Chip Runner', exact: true }).click();
  await expect(page.getByText('Chip Runner · Pending').first()).toBeVisible();
  expect(requests).toEqual(['floor_assistance', 'floor_assistance', 'chip_fill']);
  expect(keys[0]).toBeTruthy();
  expect(keys[0]).toBe(keys[1]);
  expect(keys[1]).not.toBe(keys[2]);
  await page.goto('/commander/dealer/4');
  await expect(page.getByRole('button', { name: 'Chip Runner', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Brush', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Dealer Break', exact: true })).toHaveCount(0);
});

const referenceThemeCases = [
  { mode: 'tournament', theme: undefined },
  { mode: 'cash', theme: undefined },
  ...['midnight-reserve','arena-command','emerald-club','arctic-steel'].map(theme => ({ mode: 'tournament' as const, theme })),
] as const;
for (const { mode, theme } of referenceThemeCases) {
  test(`premium ${mode} fullscreen ${theme || "defaults to cobalt"}, fits the tablet, and opens a full-card hold menu`, async ({ context, baseURL, page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 832 });
    // Hold wall time steady for the cash badge while timers, hydration and
    // the real entrance animation continue normally.
    if (mode === 'cash') await page.clock.setFixedTime(Date.now());
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const state = createWave4RoomState();
    const names = ['Hugh Jennings', 'Onyx Ashcroft', 'Florencia Alvarado', 'Rune Deveraux', 'North Blackwood', 'Grove Grimaldi', 'Roderick Fairview'];
    state.t4Players = names.map((player_name, index) => makeTournamentSeat({
      entry_id: `55555555-5555-4555-8555-5555555555${String(index + 1).padStart(2, '0')}`,
      player_name, seat_number: index + 1, verified: true, current_chips: 25000 + index * 1500,
    }));
    state.t2Players = names.map((player_name, index) => ({
      id: `premium-cash-${index}`, session_id: `premium-cash-${index}`, member_id: `premium-member-${index}`,
      player_name, seat_number: index + 1, table_number: 2, status: 'active', session_status: 'active',
      time_remaining: index === 6 ? 10 : 7200, time_balance_minutes: index === 6 ? 10 / 60 : 120,
      membership_status: 'active', membership_tier: 'gold',
      membership_required: true, membership_valid: true, membership_check_status: 'checked',
      time_required: true, has_time_clock: true, is_tournament_player: false,
    }));
    await attachWave4Context(context, baseURL, state, {
      tableNumber: mode === 'cash' ? 2 : 4, tournamentName: 'Nightly Bounty', buyinAmount: 360, buyinFee: 40,
      tableTheme: theme, // No saved theme exercises the default.
    });
    await page.goto('/commander/table-tablets');
    // The miniature card opens its actual fullscreen table. The same player
    // name appears at both cash and tournament tables, so use the table number.
    const tableNumber = mode === 'cash' ? 2 : 4;
    const card = page.locator(`[data-testid="table-card-telemetry-${tableNumber}"]`).locator('..');
    await expect(card).toBeVisible({ timeout: 25_000 });
    await card.click();
    const fullscreen = page.locator('.tt-fullscreen');
    await expect(fullscreen).toBeVisible();
    // Geometry is measured after the real fullscreen entrance finishes.
    // Sampling its 200ms scale animation can report a smaller transient box.
    await expect(fullscreen).toHaveCSS('transform', 'none');
    await expect(fullscreen).toHaveAttribute('data-tablet-theme', theme || 'cobalt-edge');
    await expect(fullscreen.getByRole('button', { name: 'Brush', exact: true })).toHaveCount(0);
    await expect(fullscreen.getByRole('button', { name: 'Dealer Break', exact: true })).toHaveCount(0);
    await expect(fullscreen.getByRole('button', { name: 'Chip Runner', exact: true })).toBeVisible();
    await expect(fullscreen.getByRole('button', { name: 'Call Clock', exact: true })).toBeVisible();
    if (mode === 'tournament') {
      await expect(fullscreen.locator('.tt-felt-event')).toHaveText('$400 Nightly Bounty');
      await expect(fullscreen.locator('.tt-felt-venue')).toContainText('Commander Wave 4 Club');
      await expect(fullscreen.locator('.tt-felt-identity')).not.toContainText('TOURNAMENT');
    } else {
      await expect(fullscreen.locator('[data-seat="1"]')).toContainText(/1:59:|2:00:/);
      const urgentCashTime = fullscreen.locator('[data-seat="7"] .tt-cash-time');
      await expect(urgentCashTime).toHaveText('0:10');
      await expect(urgentCashTime).toHaveAttribute('data-urgent', 'true');
      expect(await urgentCashTime.evaluate(element => getComputedStyle(element).animationName)).toContain('tt-clock-warning');
      await expect(fullscreen.locator('[data-seat="1"] .tt-cash-time')).toHaveAttribute('data-urgent', 'false');
    }
    await expect(fullscreen.locator('[data-seat]')).toHaveCount(9);

    const geometry = await fullscreen.evaluate(root => {
      const bounds = (element: Element) => {
        const r = element.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom };
      };
      return {
        screen: bounds(root), header: bounds(root.querySelector('.tt-header')!), tray: bounds(root.querySelector('.tt-tray')!),
        seats: [...root.querySelectorAll('[data-seat]')].map(element => ({ seat: element.getAttribute('data-seat'), ...bounds(element) })),
        buttons: [...root.querySelectorAll('.tt-tray button')].map(element => ({ name: element.textContent, ...bounds(element) })),
        scrollWidth: root.scrollWidth,
      };
    });
    const geometryPath = testInfo.outputPath(`${mode}-tablet-geometry.json`);
    await writeFile(geometryPath, JSON.stringify(geometry, null, 2));
    await testInfo.attach(`${mode}-tablet-geometry`, { path: geometryPath, contentType: 'application/json' });
    expect(geometry.screen.width).toBe(1280);
    expect(geometry.screen.height).toBe(832);
    expect(geometry.scrollWidth).toBeLessThanOrEqual(1280);
    for (const seat of geometry.seats) {
      expect(seat.x, `Seat ${seat.seat} left edge`).toBeGreaterThanOrEqual(0);
      expect(seat.right, `Seat ${seat.seat} right edge`).toBeLessThanOrEqual(1280);
      expect(seat.y, `Seat ${seat.seat} clears header`).toBeGreaterThanOrEqual(geometry.header.bottom - 1);
      expect(seat.bottom, `Seat ${seat.seat} clears dock`).toBeLessThanOrEqual(geometry.tray.y + 1);
      expect(seat.width).toBeGreaterThanOrEqual(44);
      expect(seat.height).toBeGreaterThanOrEqual(44);
    }
    for (let i = 0; i < geometry.seats.length; i += 1) {
      for (const other of geometry.seats.slice(i + 1)) {
        const seat = geometry.seats[i];
        const overlapWidth = Math.min(seat.right, other.right) - Math.max(seat.x, other.x);
        const overlapHeight = Math.min(seat.bottom, other.bottom) - Math.max(seat.y, other.y);
        expect(overlapWidth > 1 && overlapHeight > 1, `Seats ${seat.seat} and ${other.seat} overlap`).toBe(false);
      }
    }
    for (const button of geometry.buttons) {
      expect(button.width, `${button.name} touch width`).toBeGreaterThanOrEqual(44);
      expect(button.height, `${button.name} touch height`).toBeGreaterThanOrEqual(44);
      expect(button.bottom).toBeLessThanOrEqual(832);
    }
    // Supplemental tools, including live floor dispatch, must not cover
    // the six service keys or make the manager controls unreachable.
    const coveredControls = await fullscreen.locator('.tt-tray button, .tt-header button').evaluateAll(buttons =>
      buttons.filter(button => {
        const rect = button.getBoundingClientRect();
        return !button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
      }).map(button => button.getAttribute('aria-label') || button.textContent));
    expect(coveredControls).toEqual([]);
    if (mode === 'tournament') {
      const chipLabels = fullscreen.locator('[data-seat] .ca-seat__meta').filter({ hasText: /Chips$/ });
      await expect(chipLabels).toHaveCount(7);
      expect(await chipLabels.evaluateAll(labels => labels.every(el => el.scrollWidth <= el.clientWidth + 1))).toBe(true);
    }
    const screenshotPath = testInfo.outputPath(`${mode}-${theme || "cobalt-edge"}-fullscreen.png`);
    await page.screenshot({ path: screenshotPath, animations: 'disabled' });
    await testInfo.attach(`${mode}-${theme || "cobalt-edge"}-fullscreen`, { path: screenshotPath, contentType: 'image/png' });

    const occupied = fullscreen.getByRole('button', { name: 'Seat 1 Hugh Jennings, Hold For Player Menu', exact: true });
    const seatBounds = await occupied.boundingBox();
    expect(seatBounds).not.toBeNull();
    // Hold the card's right padding, away from the portrait. Assert the menu
    // opens BEFORE pointerup, so a regular click cannot satisfy this test.
    await page.mouse.move(seatBounds!.x + seatBounds!.width - 8, seatBounds!.y + seatBounds!.height / 2);
    await page.mouse.down();
    try {
      await expect(page.getByRole('button', { name: 'Close Player Action Menu', exact: true })).toBeVisible({ timeout: 3_000 });
    } finally {
      await page.mouse.up();
    }
    await expect(page.getByRole('button', { name: 'Close Player Action Menu', exact: true })).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Move To Another Table', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: mode === 'cash' ? 'Remove Player' : 'Bust Player', exact: true })).toBeVisible();
    if (mode === 'tournament') await expect(page.getByRole('button', { name: 'Update Chip Count', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Close Player Action Menu', exact: true })).toHaveCount(0);

    // The reference is the locked tablet, not the manager's unlocked fleet.
    // Exercise the real lock action and validate that the artwork is delivered
    // as actual layered assets, with the roster and service controls still live.
    // Native fullscreen cannot be resized by Chromium. Exit only the browser's
    // fullscreen mode (not the table overlay or PIN lock), resize, then lock.
    await page.evaluate(async () => {
      if (document.fullscreenElement) await document.exitFullscreen();
    });
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(false);
    await page.setViewportSize({ width: 1536, height: 960 });
    await fullscreen.getByRole('button', { name: 'Lock Table Kiosk', exact: true }).click();
    await expect(fullscreen.getByRole('button', { name: 'Unlock', exact: true })).toBeVisible();
    await expect(fullscreen.locator('[data-seat]')).toHaveCount(9);
    await expect(fullscreen.getByRole('button', { name: 'Open Camera', exact: true })).toHaveCount(0);
    await expect(fullscreen.getByRole('button', { name: 'Update Stacks', exact: true })).toHaveCount(0);
    if (mode === 'tournament') {
      await expect(fullscreen.locator('.tt-tray button')).toHaveCount(6);
      for (const name of ['Call Floor', 'Chip Runner', 'Food / Drink', 'High Hand', 'Tournament Clock', 'Call Clock']) {
        await expect(fullscreen.locator('.tt-tray').getByRole('button', { name, exact: true })).toBeVisible();
      }
      const tools = fullscreen.getByRole('button', { name: 'Tournament Tools', exact: true });
      await expect(tools).toBeVisible();
      await tools.click();
      await expect(fullscreen.getByTestId('fullscreen-tag-moment-toggle')).toBeVisible();
      await expect(fullscreen.getByRole('button', { name: /^(Mute Sound|Turn Sound On)$/ })).toBeVisible();
      await expect(fullscreen.getByTestId('fullscreen-bag-photo-btn')).toBeVisible();
      const floorTools = fullscreen.getByTestId('fullscreen-w5-toggle');
      await expect(floorTools).toHaveAttribute('aria-expanded', 'false');
      await floorTools.click();
      await expect(fullscreen.getByTestId('fullscreen-w5-chip-fill')).toBeVisible();
      await expect(fullscreen.getByTestId('fullscreen-w5-color-up-runner')).toBeVisible();
      await floorTools.click();
      await expect(fullscreen.getByTestId('fullscreen-w5-chip-fill')).toHaveCount(0);
      if (!theme) {
        await fullscreen.getByTestId('fullscreen-tag-moment-toggle').click();
        await expect(fullscreen.getByTestId('fullscreen-feature-moment-strip')).toBeVisible();
        await tools.click();
        await fullscreen.getByTestId('fullscreen-tag-moment-toggle').click();
        await expect(fullscreen.getByTestId('fullscreen-feature-moment-strip')).toHaveCount(0);
        await tools.click();
        await fullscreen.getByTestId('fullscreen-bag-photo-btn').click();
        await expect(fullscreen.getByRole('button', {name: 'Close Bag Photo Proof'})).toBeVisible();
        await fullscreen.getByRole('button', {name: 'Close Bag Photo Proof'}).click();
      } else {
        await fullscreen.getByRole('button', { name: 'Close Tournament Tools', exact: true }).click();
      }
      await expect(fullscreen.locator('.tt-tray button')).toHaveCount(6);
    } else {
      await expect(fullscreen.getByRole('button', { name: 'Tournament Tools', exact: true })).toHaveCount(0);
      await fullscreen.getByRole('button', { name: 'Table Tools', exact: true }).click();
      await expect(fullscreen.getByRole('button', { name: /^(Mute Sound|Turn Sound On)$/ })).toBeVisible();
      await expect(fullscreen.getByTestId('fullscreen-tag-moment-toggle')).toHaveCount(0);
      await expect(fullscreen.getByTestId('fullscreen-bag-photo-btn')).toHaveCount(0);
      await fullscreen.getByRole('button', { name: 'Close Table Tools', exact: true }).click();
    }
    const occupancy = fullscreen.locator('.tt-occupancy');
    await expect(occupancy).toHaveText('7 / 9 Seated');
    expect(await occupancy.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await expect(fullscreen.getByRole('img', { name: 'Smarter.Poker', exact: true })).toBeVisible();
    await expect(fullscreen.locator('[data-tablet-theme-art]').first()).toHaveCSS('background-image', /tablet-reference-atlas/);
    // Seat and key rims must be continuous at the actual hardware size.
    // A cropped frame may look intact at one size and lose its edge at another.
    const artErrors = await fullscreen.evaluate(root => {
      const failures: string[] = [];
      const dealer = root.querySelector('.ca-seat--dealer .ca-seat__card')!;
      const card = dealer.getBoundingClientRect();
      const face = getComputedStyle(dealer).backgroundImage;
      if (!/dealer-(cobalt|arctic|club|arena)/.test(face)) failures.push('Missing dealer contour');
      for (const seat of root.querySelectorAll('[data-seat]')) {
        const number = seat.getAttribute('data-seat');
        const r = seat.getBoundingClientRect();
        if (Math.min(r.right, card.right) > Math.max(r.left, card.left)
          && Math.min(r.bottom, card.bottom) > Math.max(r.top, card.top)) failures.push('Dealer covers ' + number);
        for (const layer of ['::before', '::after']) {
          const paint = getComputedStyle(seat, layer);
          if (!paint.backgroundImage.includes('gradient') || paint.pointerEvents !== 'none') failures.push('Broken rim ' + number);
        }
      }
      for (const key of root.querySelectorAll<HTMLElement>('.tt-tray button[data-tablet-action]')) {
        const icon = key.querySelector<SVGSVGElement>('svg.tt-action-icon');
        if (!icon || icon.dataset.icon !== key.dataset.tabletAction || icon.getBoundingClientRect().width < 32
          || !getComputedStyle(key, '::before').backgroundImage.includes('gradient')
          || key.scrollHeight > key.clientHeight + 1) failures.push('Broken action key ' + key.dataset.tabletAction);
      }
      return failures;
    });
    expect(artErrors).toEqual([]);
    const lockedScreenshot = testInfo.outputPath(`${mode}-${theme || 'cobalt-edge'}-locked-reference.png`);
    await page.screenshot({ path: lockedScreenshot, animations: 'disabled' });
    await testInfo.attach('locked-reference', { path: lockedScreenshot, contentType: 'image/png' });
    expect(errors).toEqual([]);
  });
}

test('dealer shot clock stays hidden for an opted-out event even with a stale fleet activation', async ({ context, baseURL, page }) => {
  const state = createWave4RoomState();
  state.t4Players = [makeTournamentSeat({ entry_id: ENTRY_1, player_name: 'Hugh Jennings', seat_number: 1, verified: true })];
  await attachWave4Context(context, baseURL, state, { tableNumber: 4, shotClockEnabled: false, fleetShotClockActive: true });
  await page.goto('/commander/dealer/4');
  await expect(page.getByText(/Hugh Jennings/).first()).toBeVisible({ timeout: 25_000 });
  await expect(page.getByTestId('dealer-shot-clock-btn')).toHaveCount(0);
  await expect(page.locator('[data-satin-dialog="dealer-shot-clock"]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Brush', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Dealer Break', exact: true })).toHaveCount(0);
});

test('dealer shot clock flashes at ten seconds, pauses and resumes, and holds zero until Next Player', async ({ context, baseURL, page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 832 });
  const state = createWave4RoomState();
  state.t4Players = [makeTournamentSeat({ entry_id: ENTRY_1, player_name: 'Hugh Jennings', seat_number: 1, verified: true })];
  await attachWave4Context(context, baseURL, state, { tableNumber: 4, shotClockEnabled: true, shotClockSeconds: 30 });
  await page.clock.install();
  await page.goto('/commander/dealer/4');
  const start = page.getByTestId('dealer-shot-clock-btn');
  await expect(start).toBeVisible({ timeout: 25_000 });
  const currentTime = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(new Date(currentTime + 1_000));
  await start.click();
  const overlay = page.locator('[data-satin-dialog="dealer-shot-clock"]');
  const dial = overlay.getByRole('timer');
  const instrument = overlay.locator('.tt-clock-instrument');
  await expect(dial).toHaveAttribute('aria-label', 'Shot Clock: 30 Seconds');
  const geometry = await overlay.evaluate(sheet => {
    const bounds = (element: Element) => {
      const r = element.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom };
    };
    return {
      scrim: bounds(sheet.parentElement!), sheet: bounds(sheet),
      dial: bounds(sheet.querySelector('[role="timer"]')!),
    };
  });
  const geometryPath = testInfo.outputPath('dealer-shot-clock-geometry.json');
  await writeFile(geometryPath, JSON.stringify(geometry, null, 2));
  await testInfo.attach('dealer-shot-clock-geometry', { path: geometryPath, contentType: 'application/json' });
  expect(geometry.scrim.width).toBe(1280);
  expect(geometry.scrim.height).toBe(832);
  expect(Math.abs(geometry.sheet.x + geometry.sheet.width / 2 - 640)).toBeLessThanOrEqual(1);
  expect(geometry.sheet.x).toBeGreaterThanOrEqual(0);
  expect(geometry.sheet.right).toBeLessThanOrEqual(1280);
  expect(geometry.sheet.y).toBeGreaterThanOrEqual(0);
  expect(geometry.sheet.bottom).toBeLessThanOrEqual(832);
  expect(geometry.dial.x).toBeGreaterThanOrEqual(geometry.sheet.x);
  expect(geometry.dial.right).toBeLessThanOrEqual(geometry.sheet.right);
  expect(geometry.dial.bottom).toBeLessThanOrEqual(geometry.sheet.bottom);
  await page.clock.runFor(19_000);
  await expect(dial).toHaveAttribute('aria-label', 'Shot Clock: 11 Seconds');
  await expect(instrument).toHaveAttribute('data-urgent', 'false');
  await page.clock.runFor(1_000);
  await expect(dial).toHaveAttribute('aria-label', 'Shot Clock: 10 Seconds');
  await expect(instrument).toHaveAttribute('data-urgent', 'true');
  expect(await dial.evaluate(element => getComputedStyle(element).animationName)).toContain('tt-clock-warning');
  const urgentPath = testInfo.outputPath('dealer-shot-clock-final-ten.png');
  await page.screenshot({ path: urgentPath, animations: 'disabled' });
  await testInfo.attach('dealer-shot-clock-final-ten', { path: urgentPath, contentType: 'image/png' });
  await overlay.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(instrument).toHaveAttribute('data-paused', 'true');
  await expect(instrument).toHaveAttribute('data-urgent', 'false');
  await page.clock.runFor(45_000);
  await expect(dial).toHaveAttribute('aria-label', 'Shot Clock: 10 Seconds, Paused');
  await overlay.getByRole('button', { name: 'Resume', exact: true }).click();
  await page.clock.runFor(10_000);
  await expect(dial).toHaveAttribute('aria-label', 'Shot Clock: 0 Seconds');
  await expect(instrument).toHaveAttribute('data-expired', 'true');
  await expect(overlay.getByText("Time's Up. Awaiting Dealer.", { exact: true })).toBeVisible();
  await page.clock.runFor(5_000);
  await expect(dial).toHaveAttribute('aria-label', 'Shot Clock: 0 Seconds');
  const expiredPath = testInfo.outputPath('dealer-shot-clock-expired.png');
  await page.screenshot({ path: expiredPath, animations: 'disabled' });
  await testInfo.attach('dealer-shot-clock-expired', { path: expiredPath, contentType: 'image/png' });
  await overlay.getByRole('button', { name: 'Next Player (30s)', exact: true }).click();
  await expect(dial).toHaveAttribute('aria-label', 'Shot Clock: 30 Seconds');
  await expect(instrument).toHaveAttribute('data-expired', 'false');
  await expect(instrument).toHaveAttribute('data-urgent', 'false');
});

test('tablet player actions keep Cancel reachable and the header clear on a short light-mode tablet', async ({ context, baseURL, page }) => {
  await page.setViewportSize({ width: 1024, height: 700 });
  const state = createWave4RoomState();
  state.t4Players = [makeTournamentSeat({ entry_id: ENTRY_1, player_name: 'Sofia Mercado', seat_number: 7, verified: true, current_chips: 12000 })];
  await attachWave4Context(context, baseURL, state, { tableNumber: 4 });
  await page.goto('/commander/table-tablets?theme=light');
  const card = page.getByTestId('table-card-telemetry-4').locator('..');
  await expect(card).toBeVisible({ timeout: 25_000 });
  const theme = page.locator('meta[name="theme-color"]').first();
  const initialTint = await theme.getAttribute('content');
  await card.click();
  const fullscreen = page.locator('.tt-fullscreen');
  await expect(fullscreen).toHaveCSS('transform', 'none');
  await expect(theme).toHaveAttribute('content', '#040D18');
  const avatar = fullscreen.locator('[data-seat="7"] .ca-seat__avatar');
  const menu = page.getByRole('dialog', { name: 'Player Actions' });
  await avatar.hover();
  await page.mouse.down();
  try {
    await expect(menu).toBeVisible();
  } finally {
    await page.mouse.up();
  }
  await expect(menu.getByRole('button', { name: 'Add-On', exact: true })).toBeVisible();
  await expect(menu.locator('..')).toHaveCSS('backdrop-filter', 'none');
  await expect(fullscreen.locator('.tt-header')).toHaveCSS('backdrop-filter', 'none');
  const cancel = menu.getByRole('button', { name: 'Cancel', exact: true });
  await expect(cancel).toBeInViewport({ ratio: 1 });
  const clipped = await menu.locator('button').evaluateAll(buttons => buttons.filter(button => {
    const r = button.getBoundingClientRect();
    return r.height < 44 || !button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  }).map(button => button.textContent));
  expect(clipped).toEqual([]);
  await menu.getByRole('button', { name: 'Update Chip Count', exact: true }).click();
  await expect(cancel).toBeInViewport({ ratio: 1 });
  await cancel.click();
  await expect(menu).toHaveCount(0);
  await fullscreen.getByRole('button', { name: 'Close Fullscreen' }).click();
  await expect(fullscreen).toHaveCount(0);
  await expect(theme).toHaveAttribute('content', initialTint!);
});

test('fleet Call Clock keeps the selected player, flashes at ten seconds, and holds expiry for the dealer', async ({ context, baseURL, page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 832 });
  const state = createWave4RoomState();
  state.t4Players = [makeTournamentSeat({ entry_id: ENTRY_1, player_name: 'Hugh Jennings', seat_number: 1, verified: true })];
  // An ordinary called clock remains available when this event has no Shot Clock.
  await attachWave4Context(context, baseURL, state, { tableNumber: 4, shotClockEnabled: false });
  await page.clock.install();
  await page.goto('/commander/table-tablets');
  const card = page.getByTestId('table-card-telemetry-4').locator('..');
  await expect(card).toBeVisible({ timeout: 25_000 });
  await card.click();
  const fullscreen = page.locator('.tt-fullscreen');
  await expect(fullscreen).toBeVisible();
  await expect(fullscreen).toHaveCSS('transform', 'none');
  await expect(fullscreen.getByRole('button', { name: /^Shot Clock/ })).toHaveCount(0);
  await fullscreen.getByRole('button', { name: 'Call Clock', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Call Clock', exact: true });
  await dialog.getByLabel('Player', { exact: true }).selectOption({ label: 'Seat 1 · Hugh Jennings' });
  await dialog.getByLabel('Duration', { exact: true }).selectOption('30');
  const currentTime = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(new Date(currentTime + 1_000));
  await dialog.getByRole('button', { name: 'Start Clock', exact: true }).click();
  const dial = dialog.getByRole('timer');
  const instrument = dialog.locator('.tt-clock-instrument');
  const checkLayout = async () => {
    const geometry = await dialog.evaluate(root => {
      const bar = root.querySelector('.tt-call-toolbar')!.getBoundingClientRect();
      const timer = root.querySelector('[role="timer"]')!.getBoundingClientRect();
      const digits = root.querySelector('.tt-clock-dial__digits')!.getBoundingClientRect();
      const row = [...root.querySelectorAll('button, h2, p, [role="status"]')].map(el => el.getBoundingClientRect());
      return {
        top: bar.top,
        row: row.every(r => Math.abs((r.y + r.height / 2) - (bar.y + bar.height / 2)) < 2 && r.left >= 0 && r.right <= innerWidth),
        available: Math.min(innerWidth, innerHeight - bar.bottom),
        contained: timer.top >= bar.bottom && timer.bottom <= innerHeight && timer.left >= 0 && timer.right <= innerWidth,
        diameter: timer.width, height: timer.height, digitHeight: digits.height,
      };
    });
    expect(geometry.top).toBeLessThanOrEqual(1);
    expect(geometry.row).toBe(true);
    expect(geometry.contained).toBe(true);
    expect(geometry.diameter).toBeCloseTo(geometry.height, 0);
    expect(geometry.diameter).toBeGreaterThan(geometry.available * 0.93);
    expect(geometry.digitHeight).toBeGreaterThan(geometry.diameter * 0.6);
  };
  await expect(dialog.getByRole('heading', { name: 'Seat 1 · Hugh Jennings', exact: true })).toBeVisible();
  await expect(dial).toHaveAttribute('aria-label', 'Call Clock: 30 Seconds');
  await checkLayout();
  await expect(instrument).toHaveAttribute('data-urgent', 'false');
  await page.clock.runFor(20_000);
  await expect(dial).toHaveAttribute('aria-label', 'Call Clock: 10 Seconds');
  await expect(instrument).toHaveAttribute('data-urgent', 'true');
  expect(await dial.evaluate(element => getComputedStyle(element).animationName)).toContain('tt-clock-warning');
  const urgentPath = testInfo.outputPath('fleet-call-clock-final-ten.png');
  await page.screenshot({ path: urgentPath, animations: 'disabled' });
  await testInfo.attach('fleet-call-clock-final-ten', { path: urgentPath, contentType: 'image/png' });
  await dialog.getByRole('button', { name: 'Pause', exact: true }).click();
  await page.clock.runFor(5_000);
  await expect(dial).toHaveAttribute('aria-label', 'Call Clock: 10 Seconds, Paused');
  await checkLayout();
  await expect(instrument).toHaveAttribute('data-urgent', 'false');
  await dialog.getByRole('button', { name: 'Resume', exact: true }).click();
  await page.clock.runFor(10_000);
  await expect(dial).toHaveAttribute('aria-label', 'Call Clock: 0 Seconds');
  await expect(instrument).toHaveAttribute('data-expired', 'true');
  await expect(dialog.getByText("Time's Up. Awaiting Dealer.", { exact: true })).toBeVisible();
  await checkLayout();
  await page.clock.runFor(5_000);
  await expect(dial).toHaveAttribute('aria-label', 'Call Clock: 0 Seconds');
  const expiredPath = testInfo.outputPath('fleet-call-clock-expired.png');
  await page.screenshot({ path: expiredPath, animations: 'disabled' });
  await testInfo.attach('fleet-call-clock-expired', { path: expiredPath, contentType: 'image/png' });
  await dialog.getByRole('button', { name: 'Back To Table', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(fullscreen).toBeVisible();
});
