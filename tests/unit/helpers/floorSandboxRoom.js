/**
 * An in-memory Commander room that answers the staff routes the floor sandbox
 * workflow sends (src/lib/probe/floorSandboxWorkflow.mjs), with the same
 * rules the production functions enforce where the workflow depends on them:
 * one game per table, a closed game frees its table, close refuses seated
 * players, the must-move feeder chain, the dealer string, floor call states
 * and the venue scope of the signed staff session. Used by the unit tests and
 * by the spec's local fixture mode (FLOOR_SANDBOX_FAKE=1). No network.
 */
import { randomUUID } from 'node:crypto';

const ACTIVE_CALL = ['pending', 'acknowledged', 'en_route'];

export function createSandboxRoom({ venueId = 4242, sessionVenueId = venueId, isSandbox = true, tables = 2, dealers = 2,
  members = 2, activity = {}, realTable = false, realDealer = false, realMember = false, failOn = null,
  venueType = 'texas', scanInNoTime = true, tabletAccess = 'staff', leakTabletPii = false, badgeRefused = false, acceptsAnyCode = false, refusalNotRecorded = false } = {}) {
  const s = {
    venue: { id: venueId, is_sandbox: isSandbox, commander_enabled: true, name: 'Commander Floor Sandbox (Never A Real Room)' },
    tables: Array.from({ length: tables }, (_, i) => ({ id: randomUUID(), venue_id: venueId, table_number: i + 1,
      table_name: `Sandbox Table ${i + 1}`, max_seats: 9, status: 'available', mode: 'inactive', current_game_id: null,
      tournament_id: null, is_sandbox: !(realTable && i === 0) })),
    dealers: Array.from({ length: dealers }, (_, i) => ({ id: randomUUID(), venue_id: venueId,
      name: `Sandbox Dealer ${['One', 'Two', 'Three'][i] || i + 1}`, is_active: true, current_status: 'available',
      is_sandbox: !(realDealer && i === 0) })),
    members: Array.from({ length: members }, (_, i) => ({ id: randomUUID(), venue_id: venueId, first_name: 'Sandbox',
      last_name: `Seat ${['One', 'Two'][i] || i + 1}`, member_number: `SBX-${venueId}-${i + 1}`,
      qr_code: `SANDBOX-FLOOR-${venueId}-${i + 1}`, test_batch: realMember && i === 0 ? null : 'floor-sandbox',
      time_balance_minutes: 0, comp_balance: 0 })),
    staff: [{ id: randomUUID(), venue_id: venueId, display_name: 'Floor Sandbox Probe', role: 'manager', is_active: true, qr_code: `STAFF-${venueId}-probe` }],
    games: [], seats: [], tableSeats: [], rotations: [], calls: [], waitlist: [],
    tableChanges: [], directives: [], auditEntries: [], lastPushSnapshot: null, deviceTokens: [], maintenanceIssues: new Map(),
    activity: { cash_transactions: 0, comp_transactions: 0, time_purchases: 0, card_time_receipts: 0, jackpot_ledger: 0,
      subscriptions: 0, tournaments: 0, timed_sessions: 0, ...activity },
    writes: [],
    routeHits: new Map(),
  };

  const ok = (status, data) => ({ status, body: { success: true, data } });
  const fail = (status, message) => ({ status, body: { success: false, error: { message } } });
  const table = (id) => s.tables.find((t) => t.id === id);
  const tableByNum = (n) => s.tables.find((t) => t.table_number === Number(n));
  const game = (id) => s.games.find((g) => g.id === id);
  const seatsOf = (gameId) => s.seats.filter((x) => x.game_id === gameId);
  const occupied = (x) => x.status && x.status !== 'empty';
  const openRotation = (pred) => s.rotations.find((r) => !r.ended_at && pred(r));
  const recount = (g) => { g.current_players = seatsOf(g.id).filter(occupied).length; };

  function audit() {
    const count = (arr, pred) => arr.filter(pred).length;
    return {
      venue_id: venueId, venue_found: true, venue_is_sandbox: s.venue.is_sandbox, commander_enabled: true, venue_name: s.venue.name,
      tables_total: s.tables.length, tables_not_sandbox: count(s.tables, (t) => !t.is_sandbox),
      dealers_total: s.dealers.length, dealers_not_sandbox: count(s.dealers, (d) => !d.is_sandbox),
      members_total: s.members.length, members_not_sandbox: count(s.members, (m) => m.test_batch !== 'floor-sandbox'),
      members_with_balance: count(s.members, (m) => m.time_balance_minutes || m.comp_balance),
      ...s.activity,
      seats_with_buyin: count(s.seats, (x) => x.buyin_amount),
      open_games: count(s.games, (g) => g.status !== 'closed'),
      tables_not_available: count(s.tables, (t) => t.status !== 'available' || t.current_game_id || t.tournament_id),
      open_rotations: count(s.rotations, (r) => !r.ended_at),
      dealers_not_available: count(s.dealers, (d) => !d.is_active || d.current_status !== 'available'),
      open_floor_calls: count(s.calls, (c) => ACTIVE_CALL.includes(c.status)),
      active_waitlist: count(s.waitlist, (w) => ['waiting', 'called'].includes(w.status)),
      occupied_table_seats: count(s.tableSeats, occupied),
      occupied_game_seats: count(s.seats, (x) => occupied(x) && game(x.game_id)?.status !== 'closed'),
    };
  }

  function occupy(g, seatNumber, name) {
    const seat = seatsOf(g.id).find((x) => x.seat_number === seatNumber);
    seat.status = 'occupied'; seat.player_name = name; seat.seated_at = new Date().toISOString();
    const num = table(g.table_id).table_number;
    s.tableSeats = s.tableSeats.filter((x) => !(x.table_number === num && x.seat_number === seatNumber));
    s.tableSeats.push({ table_number: num, seat_number: seatNumber, status: 'occupied', player_name: name });
    recount(g);
  }

  function release(num, seatNumber) {
    const physical = s.tableSeats.find((x) => x.table_number === num && x.seat_number === seatNumber && occupied(x));
    if (!physical) return false;
    physical.status = 'empty'; physical.player_name = null;
    const t = tableByNum(num);
    for (const g of s.games.filter((x) => x.table_id === t?.id && x.status !== 'closed')) {
      const seat = seatsOf(g.id).find((x) => x.seat_number === seatNumber);
      if (seat) { seat.status = 'empty'; seat.player_name = null; }
      recount(g);
    }
    return true;
  }

  function pushString(body) {
    const inUse = s.tables.filter((t) => t.status === 'in_use').sort((a, b) => a.table_number - b.table_number);
    if (!inUse.length) return fail(409, 'Open A Table Before Advancing The String.');
    const incoming = s.dealers.find((d) => d.id === body.incoming_dealer_id && d.is_active && d.current_status !== 'off_duty'
      && !openRotation((r) => r.dealer_id === d.id));
    const slots = inUse.map((t) => ({ t, dealer: openRotation((r) => r.table_id === t.id)?.dealer_id || null }));
    const priorAssignments = slots.filter((x) => x.dealer).map((x) => ({ table_id: x.t.id, table_number: x.t.table_number, dealer_id: x.dealer }));
    const tick = new Date().toISOString();
    for (const slot of slots) { const r = openRotation((x) => x.table_id === slot.t.id); if (r) r.ended_at = tick; }
    let next = incoming?.id || null;
    let rotated = 0;
    const createdIds = [];
    for (const slot of slots) {
      if (next) {
        const rotId = randomUUID();
        createdIds.push(rotId);
        s.rotations.push({ id: rotId, venue_id: venueId, dealer_id: next, table_id: slot.t.id, table_number: slot.t.table_number, started_at: tick, ended_at: null });
        s.dealers.find((d) => d.id === next).current_status = 'dealing';
        rotated += 1;
      }
      next = slot.dealer;
    }
    if (next) Object.assign(s.dealers.find((d) => d.id === next), { current_status: 'on_break' });
    s.lastPushSnapshot = { pushedAt: tick, createdIds, priorAssignments, enteredDealerId: incoming?.id || null };
    return ok(200, { rotated_count: rotated });
  }

  function dealerChange(body) {
    const dealer = s.dealers.find((d) => d.id === body.dealer_id && d.is_active);
    if (!dealer) return fail(404, 'Dealer Not Found In This Room.');
    const mine = openRotation((r) => r.dealer_id === dealer.id);
    const tick = new Date().toISOString();
    if (['assign', 'push'].includes(body.action) && body.table_id) {
      const t = table(body.table_id);
      if (!t) return fail(404, 'Table Not Found In This Room.');
      for (const r of s.rotations.filter((x) => !x.ended_at && (x.dealer_id === dealer.id || x.table_id === t.id))) {
        r.ended_at = tick;
        if (r.dealer_id !== dealer.id) s.dealers.find((d) => d.id === r.dealer_id).current_status = 'available';
      }
      s.rotations.push({ id: randomUUID(), venue_id: venueId, dealer_id: dealer.id, table_id: t.id, table_number: t.table_number, started_at: tick, ended_at: null });
      dealer.current_status = 'dealing';
      return ok(201, { message: 'assigned' });
    }
    if (body.action === 'return' && mine) return fail(409, 'The Dealer Is At A Table.');
    if (mine) mine.ended_at = tick;
    dealer.current_status = body.action === 'break' ? 'on_break' : body.action === 'clock_off' ? 'off_duty' : 'available';
    return ok(200, { message: 'changed' });
  }

  const routes = [
    ['GET', /^\/api\/commander\/floor\/sandbox-status$/, () => ok(200, audit())],
    ['GET', /^\/api\/commander\/floor\/attention$/, () => ({
      status: 200,
      body: {
        success: true,
        feeds: {
          calls: { rows: s.calls.filter((c) => ACTIVE_CALL.includes(c.status)) },
          dealers: { rows: s.rotations.filter((r) => !r.ended_at) },
          moves: { rows: [] },
          tablets: { rows: [] },
          clocks: { rows: [] },
        },
        generated_at: new Date().toISOString(),
      },
    })],
    ['GET', /^\/api\/commander\/floor\/closeout-checklist$/, () => {
      const a = audit();
      const blocking = (a.open_games > 0 ? 1 : 0) + (a.tables_not_available > 0 ? 1 : 0) + (a.active_waitlist > 0 ? 1 : 0);
      return ok(200, { blocking_count: blocking, clear: blocking === 0, unavailable: [], items: [] });
    }],
    ['GET', /^\/api\/commander\/tables\/timeline$/, (_b, _m, q) => {
      const t = table(q.get('table_id'));
      if (!t) return fail(404, 'Table Not Found');
      const events = [];
      for (const c of s.calls.filter((x) => x.table_number === t.table_number)) {
        events.push({ kind: 'call_created', at: c.created_at || new Date().toISOString() });
        if (c.resolved_at) events.push({ kind: 'call_resolved', at: c.resolved_at });
      }
      return ok(200, { events, unavailable: [] });
    }],
    ['GET', /^\/api\/commander\/reports\/floor-shift$/, () => {
      const resolved = s.calls.filter((c) => c.status === 'resolved' && c.resolved_at);
      return ok(200, {
        floor_calls: {
          total: s.calls.length,
          open: s.calls.filter((c) => ACTIVE_CALL.includes(c.status)).length,
          resolve: resolved.length ? { recorded: true, measured: resolved.length, median_sec: 1, p90_sec: 1 } : { recorded: false },
        },
        dealer_breakdown: [],
        trend_comparison: { baseline_shifts: 0, call_claim_avg_sec: null, call_resolve_avg_sec: null, on_time_push_pct: null, must_move_avg_sec: null, peak_occupied_seats: null },
        unavailable: [],
      });
    }],
    ['GET', /^\/api\/commander\/dealers\/undo-push$/, () => ok(200, { eligible: Boolean(s.lastPushSnapshot), available: Boolean(s.lastPushSnapshot), preview: [] })],
    ['POST', /^\/api\/commander\/dealers\/undo-push$/, () => {
      if (!s.lastPushSnapshot) return fail(409, 'No Recent Push Available To Undo');
      const snap = s.lastPushSnapshot;
      const tick = new Date().toISOString();
      for (const r of s.rotations.filter((x) => !x.ended_at && snap.createdIds.includes(x.id))) r.ended_at = tick;
      const restoredDealers = new Set();
      for (const pa of snap.priorAssignments) {
        s.rotations.push({ id: randomUUID(), venue_id: venueId, dealer_id: pa.dealer_id, table_id: pa.table_id, table_number: pa.table_number, started_at: tick, ended_at: null });
        const dlr = s.dealers.find((d) => d.id === pa.dealer_id);
        if (dlr) dlr.current_status = 'dealing';
        restoredDealers.add(pa.dealer_id);
      }
      if (snap.enteredDealerId && !restoredDealers.has(snap.enteredDealerId)) {
        const entered = s.dealers.find((d) => d.id === snap.enteredDealerId);
        if (entered) entered.current_status = 'available';
      }
      s.lastPushSnapshot = null;
      s.auditEntries.push({ id: randomUUID(), action_type: 'dealer_push_undo', created_at: tick });
      return ok(200, { restored_count: snap.priorAssignments.length });
    }],
    ['POST', /^\/api\/commander\/dealers\/swap$/, (b) => {
      const rA = openRotation((r) => r.table_id === b.table_a);
      const rB = openRotation((r) => r.table_id === b.table_b);
      if (!rA || !rB) return fail(409, 'Both Tables Must Have Active Dealers To Swap');
      const tick = new Date().toISOString();
      rA.ended_at = tick;
      rB.ended_at = tick;
      s.rotations.push({ id: randomUUID(), venue_id: venueId, dealer_id: rB.dealer_id, table_id: rA.table_id, table_number: rA.table_number, started_at: tick, ended_at: null });
      s.rotations.push({ id: randomUUID(), venue_id: venueId, dealer_id: rA.dealer_id, table_id: rB.table_id, table_number: rB.table_number, started_at: tick, ended_at: null });
      s.auditEntries.push({ id: randomUUID(), action_type: 'dealer_swap', created_at: tick });
      return ok(200, { swapped: true });
    }],
    ['GET', /^\/api\/commander\/floor\/directives$/, () => {
      const active = s.directives.filter((d) => !d.dismissed);
      return ok(200, { active, recent: s.directives.filter((d) => d.dismissed) });
    }],
    ['POST', /^\/api\/commander\/floor\/directives$/, (b) => {
      const dir = { id: randomUUID(), target_tables: b.target_tables, message: b.message, priority: b.priority || 'normal', acks: {}, dismissed: false, created_at: new Date().toISOString() };
      s.directives.push(dir);
      return ok(201, { directive: dir });
    }],
    ['PATCH', /^\/api\/commander\/floor\/directives$/, (b) => {
      const dir = s.directives.find((d) => d.id === (b.directive_id || b.id));
      if (!dir) return fail(404, 'Directive Not Found');
      if (b.action === 'acknowledge') dir.acks[String(b.table_number)] = { acknowledged_at: new Date().toISOString() };
      if (b.action === 'dismiss') dir.dismissed = true;
      return ok(200, { directive: dir });
    }],
    ['GET', /^\/api\/commander\/floor\/audit$/, () => ok(200, { venue_id: venueId, total: s.auditEntries.length, entries: s.auditEntries })],
    ['GET', /^\/api\/commander\/floor\/table-changes$/, (_b, _m, q) => {
      const active = s.tableChanges.filter((x) => x.status === 'waiting');
      const previewId = q.get('preview_transfer_id');
      if (previewId) {
        const item = s.tableChanges.find((x) => x.id === previewId);
        if (!item) return fail(404, 'Request Not Found');
        const dstTbl = tableByNum(q.get('target_table_number') || item.to_table);
        const dstGame = dstTbl ? s.games.find((g) => g.table_id === dstTbl.id && g.status !== 'closed') : null;
        const openSeats = dstGame ? seatsOf(dstGame.id).filter((x) => !occupied(x)).map((x) => x.seat_number) : [];
        return ok(200, {
          venue_id: venueId, requests: active, active_requests: active, total_active: active.length,
          transfer_preview: { request_id: item.id, target_table_number: dstTbl?.table_number ?? null, open_seats: openSeats, can_execute_seat_move: Boolean(dstGame && openSeats.length) },
        });
      }
      return ok(200, { venue_id: venueId, requests: active, active_requests: active, recent_history: s.tableChanges.filter((x) => x.status !== 'waiting'), total_active: active.length });
    }],
    ['POST', /^\/api\/commander\/floor\/table-changes$/, (b) => {
      const item = { id: randomUUID(), player_name: b.player_name, from_table: b.from_table, to_table: b.to_table, game_type: b.game_type, stakes: b.stakes, status: 'waiting', requested_at: new Date().toISOString() };
      s.tableChanges.push(item);
      const active = s.tableChanges.filter((x) => x.status === 'waiting');
      return ok(201, { request: item, requests: active, active_requests: active, total_active: active.length });
    }],
    ['PATCH', /^\/api\/commander\/floor\/table-changes$/, (b) => {
      const item = s.tableChanges.find((x) => x.id === b.id);
      if (!item) return fail(404, 'Request Not Found');
      if (b.action === 'complete') {
        if (b.execute_seat_move || b.destination_seat_number != null) {
          const srcTbl = tableByNum(item.from_table);
          const dstTbl = tableByNum(b.target_table_number ?? item.to_table);
          const srcGame = srcTbl ? s.games.find((g) => g.table_id === srcTbl.id && g.status !== 'closed') : null;
          const dstGame = dstTbl ? s.games.find((g) => g.table_id === dstTbl.id && g.status !== 'closed') : null;
          const srcSeat = srcGame ? seatsOf(srcGame.id).find((x) => occupied(x) && x.player_name === item.player_name) : null;
          if (!srcGame || !dstGame || !srcSeat) return fail(409, 'Source Seat Or Destination Table Unavailable');
          const destSeatNum = Number(b.destination_seat_number) || seatsOf(dstGame.id).find((x) => !occupied(x))?.seat_number;
          if (!destSeatNum || occupied(seatsOf(dstGame.id).find((x) => x.seat_number === destSeatNum) || {})) return fail(409, 'Destination Seat Not Open');
          occupy(dstGame, destSeatNum, item.player_name);
          release(srcTbl.table_number, srcSeat.seat_number);
          item.transfer_receipt = { from_table: srcTbl.table_number, from_seat: srcSeat.seat_number, to_table: dstTbl.table_number, to_seat: destSeatNum };
        }
        item.status = 'completed';
      } else if (b.action === 'cancel') {
        item.status = 'cancelled';
      }
      const active = s.tableChanges.filter((x) => x.status === 'waiting');
      return ok(200, { request: item, requests: active, active_requests: active, total_active: active.length });
    }],
    ['GET', /^\/api\/commander\/floor\/readiness-check$/, () => ok(200, {
      ok: true, checked_at: new Date().toISOString(), db_latency_ms: 8, webpush_configured: true, staff_has_push: false,
      tablets: { total_paired: 0, online: 0, offline: 0, low_battery: 0, details: [] }, overall: 'ready',
    })],
    ['POST', /^\/api\/commander\/dealer\/device-token$/, (b) => {
      const tok = `sandbox-tok-${b.table_number}-${randomUUID().slice(0, 8)}`;
      s.deviceTokens.push({ token: tok, table_number: Number(b.table_number), revoked: false });
      return ok(201, { token: tok, table_number: Number(b.table_number), kind: b.kind || 'tablet' });
    }],
    ['DELETE', /^\/api\/commander\/dealer\/device-token$/, (b, _m, q) => {
      // Mirrors the live route: a room-wide revoke needs { unpair_all: true, venue_id }
      // in the body; any other target-less request is refused.
      const tn = Number(q.get('table_number'));
      const allDevices = b?.unpair_all === true && b?.venue_id != null && !tn && ![...q.keys()].length;
      if (!tn && !allDevices) return { status: 400, body: { success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid Or Conflicting Unpair Target' } } };
      for (const d of s.deviceTokens) {
        if (!tn || d.table_number === tn) d.revoked = true;
      }
      return ok(200, { revoked: true, scope: tn ? 'table' : 'room', table_number: tn || null, revoked_before_ms: Date.now() });
    }],
    ['GET', /^\/api\/commander\/tables\/maintenance$/, () => {
      const openIssues = [...s.maintenanceIssues.entries()].map(([table_id, issue]) => ({ table_id, ...issue }));
      return ok(200, { open_issues: openIssues, tables: s.tables, recent_events: [] });
    }],
    ['POST', /^\/api\/commander\/tables\/maintenance$/, (b) => {
      const t = table(b.table_id);
      if (!t) return fail(404, 'Table Not Found');
      if (t.current_game_id || t.status === 'in_use') return fail(409, 'Close Active Game Before Maintenance');
      const issue = { category: b.category || 'other', note: b.note || '', reported_at: new Date().toISOString(), resolved_at: null };
      t.status = 'maintenance';
      s.maintenanceIssues.set(t.id, issue);
      return ok(200, { table: t, issue });
    }],
    ['PATCH', /^\/api\/commander\/tables\/maintenance$/, (b) => {
      const t = table(b.table_id);
      if (!t) return fail(404, 'Table Not Found');
      s.maintenanceIssues.delete(t.id);
      if (t.status === 'maintenance') t.status = 'available';
      return ok(200, { table: t, resolved: { resolved_at: new Date().toISOString() }, maintenance_history: [] });
    }],
    ['POST', /^\/api\/commander\/table-assignments$/, (b) => {
      const t = table(b.table_id);
      if (!t) return fail(404, 'Table Not Found In This Room.');
      Object.assign(t, { status: 'available', mode: 'inactive', current_game_id: null, tournament_id: null });
      return ok(200, t);
    }],
    ['GET', /^\/api\/commander\/games\/venue\/(\d+)$/, () => ok(200, { games: s.games.filter((g) => g.status !== 'closed'), tables: s.tables })],
    ['POST', /^\/api\/commander\/games\/must-move-status$/, (b) => {
      const src = game(b.must_move_game_id); const dst = game(b.target_game_id);
      if (!src || !dst || src.parent_game_id !== dst.id || !src.is_must_move) return fail(409, 'The Feeder Chain Changed.');
      const from = seatsOf(src.id).find((x) => occupied(x) && (b.source_seat_number == null || x.seat_number === b.source_seat_number));
      if (!from) return fail(409, 'The Selected Player Changed.');
      const to = seatsOf(dst.id).find((x) => !occupied(x));
      const name = from.player_name;
      release(table(src.table_id).table_number, from.seat_number);
      occupy(dst, to.seat_number, name);
      return ok(200, { to_table: table(dst.table_id).table_number, to_seat: to.seat_number, from_table: table(src.table_id).table_number });
    }],
    ['GET', /^\/api\/commander\/games\/([0-9a-f-]{36})$/, (_b, m) => {
      const g = game(m[1]);
      return g ? ok(200, { game: { ...g, commander_tables: { table_number: table(g.table_id).table_number }, commander_seats: seatsOf(g.id) } }) : fail(404, 'Game Not Found');
    }],
    ['POST', /^\/api\/commander\/games$/, (b) => {
      const t = table(b.table_id);
      if (!t) return fail(404, 'Table Not Found In This Room.');
      if (t.status !== 'available' || t.current_game_id) return fail(409, 'This Table Is Already In Use.');
      if (b.parent_game_id && !game(b.parent_game_id)) return fail(409, 'The Feeder Needs A Live Parent.');
      const g = { id: randomUUID(), venue_id: venueId, table_id: t.id, game_type: b.game_type, stakes: b.stakes, status: 'waiting',
        is_must_move: !!b.parent_game_id, parent_game_id: b.parent_game_id || null, current_players: 0, settings: b.settings };
      s.games.push(g);
      for (let n = 1; n <= 9; n += 1) s.seats.push({ id: randomUUID(), game_id: g.id, seat_number: n, status: 'empty', buyin_amount: null });
      Object.assign(t, { status: 'in_use', mode: 'cash', current_game_id: g.id });
      return ok(201, { game: g });
    }],
    ['PATCH', /^\/api\/commander\/games\/([0-9a-f-]{36})$/, (b, m) => {
      const g = game(m[1]);
      if (!g) return fail(404, 'Game Not Found');
      if (b.status !== 'closed') return fail(400, 'Unsupported');
      const t = table(g.table_id);
      if (seatsOf(g.id).some(occupied) || s.tableSeats.some((x) => x.table_number === t.table_number && occupied(x))) {
        return fail(409, 'The Game Still Has Players Or Live Sessions.');
      }
      g.status = 'closed';
      if (t.current_game_id === g.id) Object.assign(t, { status: 'available', mode: 'inactive', current_game_id: null });
      return ok(200, { game: g });
    }],
    ['GET', /^\/api\/commander\/dealers\/rotations$/, () => ok(200, { rotations: s.rotations.filter((r) => !r.ended_at) })],
    ['POST', /^\/api\/commander\/dealers\/rotations$/, (b) => (b.action === 'push_string' ? pushString(b) : dealerChange(b))],
    ['GET', /^\/api\/commander\/dealers$/, () => ok(200, { dealers: s.dealers })],
    ['GET', /^\/api\/commander\/members$/, () => ok(200, { members: s.members.filter((x) => x.test_batch) })],
    ['GET', /^\/api\/commander\/floor-calls$/, (_b, _m, q) => {
      const statuses = (q.get('status') || ACTIVE_CALL.join(',')).split(',');
      return ok(200, s.calls.filter((c) => statuses.includes(c.status) && (!q.get('id') || c.id === q.get('id'))));
    }],
    ['POST', /^\/api\/commander\/floor-calls$/, (b) => {
      const call = { id: randomUUID(), venue_id: venueId, table_number: b.table_number, reason: b.reason, description: b.description, status: 'pending', responded_by: null, created_at: new Date().toISOString(), responded_at: null, resolved_at: null };
      s.calls.push(call);
      return ok(201, call);
    }],
    ['PUT', /^\/api\/commander\/floor-calls$/, (b) => {
      const call = s.calls.find((c) => c.id === b.id);
      if (!call) return fail(404, 'Floor Call Not Found');
      if (b.status !== 'pending' && call.responded_by && call.responded_by !== 'probe') {
        return fail(409, 'Another Operator Has Claimed This Call');
      }
      call.status = b.status;
      if (b.status === 'pending') {
        call.responded_by = null;
        call.responded_at = null;
        call.resolved_at = null;
      } else if (b.status === 'acknowledged') {
        call.responded_by = 'probe';
        call.responded_at = call.responded_at || new Date().toISOString();
      } else if (b.status === 'resolved') {
        if (!call.responded_by) {
          call.responded_by = 'probe';
          call.responded_at = call.responded_at || new Date().toISOString();
        }
        call.resolved_at = new Date().toISOString();
      }
      return ok(200, call);
    }],
    ['GET', /^\/api\/commander\/waitlist$/, () => ok(200, s.waitlist.filter((w) => ['waiting', 'called'].includes(w.status)))],
    ['POST', /^\/api\/commander\/waitlist$/, (b) => {
      const entry = { id: randomUUID(), venue_id: venueId, player_name: b.player_name, status: 'waiting', game_type: b.game_type, stakes: b.stakes };
      s.waitlist.push(entry);
      return ok(201, { entry });
    }],
    ['POST', /^\/api\/commander\/waitlist\/seat$/, (b) => {
      const entry = s.waitlist.find((w) => w.id === b.waitlist_id);
      const t = table(b.table_id);
      const g = s.games.find((x) => x.table_id === t?.id && x.status !== 'closed');
      if (!entry || !g) return fail(400, 'No Active Game');
      if (b.buyin_amount) seatsOf(g.id).find((x) => x.seat_number === b.seat_number).buyin_amount = b.buyin_amount;
      occupy(g, b.seat_number, entry.player_name);
      entry.status = 'seated';
      return ok(200, { seated: true });
    }],
    ['PATCH', /^\/api\/commander\/waitlist\/([0-9a-f-]{36})$/, (b, m) => {
      const entry = s.waitlist.find((w) => w.id === m[1]);
      if (!entry) return fail(404, 'Not Found');
      entry.status = b.status === 'cancelled' ? 'removed' : b.status;
      return ok(200, entry);
    }],
    ['GET', /^\/api\/commander\/dealer\/tablet-data$/, (_b, _m, q) => {
      const t = tableByNum(q.get('table'));
      if (!t) return fail(404, 'Table Not Found');
      const occupiedSeats = s.tableSeats
        .filter((x) => x.table_number === t.table_number && occupied(x))
        .sort((a, b) => a.seat_number - b.seat_number);
      const players = occupiedSeats.map((seat) => {
        const base = {
          session_id: `seat-${t.table_number}-${seat.seat_number}`,
          player_name: tabletAccess === 'public'
            ? String(seat.player_name || '').replace(/^(\S+)\s+(\S).*$/, '$1 $2.')
            : seat.player_name,
          table_number: t.table_number,
          seat_number: seat.seat_number,
          status: 'active',
          time_remaining: 0,
          is_tournament_player: false,
          membership_tier: tabletAccess === 'public' ? null : 'standard',
        };
        if (tabletAccess === 'staff' && seat.member_id) base.member_id = seat.member_id;
        if (leakTabletPii) {
          if (tabletAccess === 'public') base.member_id = 'leaked-public-member-id';
          else base.member_number = 'SBX-LEAKED-999';
        }
        return base;
      });
      const rot = openRotation((r) => r.table_id === t.id);
      const dlr = rot ? s.dealers.find((d) => d.id === rot.dealer_id) : null;
      return ok(200, {
        table: { ...t, house_rules: {} },
        players,
        dealer: dlr ? { id: dlr.id, name: dlr.name, started_at: rot.started_at } : null,
        access: tabletAccess,
        venue_type: venueType,
        venue_name: s.venue.name,
        tablet_ops: {
          default_tablet_language: 'en',
          idle_tablet_dim_minutes: 15,
          allow_freeroll_tablet_walkup_reg: false,
          auto_print_seat_ticket: false,
          unverified_alert_minutes: 10,
        },
        outgoing_move_orders: [],
        runner_requests: [],
        incoming_holds: [],
        high_hand_ticker: null,
        next_tournament: null,
        promotions: [],
        announcements: [],
        high_hand: null,
        waitlist_count: 0,
        ping_requested_at: null,
        active_directives: [],
      });
    }],
    ['GET', /^\/api\/commander\/staff$/, () => ok(200, { staff: s.staff })],
    ['POST', /^\/api\/commander\/dealer\/scan-in$/, (b) => {
      // The one real scan the probe sends is a code nobody owns, refused before any write.
      if (b.dry_run !== true) {
        if (s.staff.some((x) => x.qr_code === b.qr_code) || s.members.some((x) => x.qr_code === b.qr_code)) {
          return fail(400, 'The Sandbox Probe Never Scans A Real Badge Outside Check Mode');
        }
        if (!refusalNotRecorded) {
          s.auditEntries.push({ id: randomUUID(), action_type: 'dealer_scan', raw_action: 'dealer_scan_refused', created_at: new Date().toISOString() });
        }
        return { status: 404, body: { success: false, code: 'NOT_FOUND', error: 'This Code Is Not A Staff Badge Or Club Card Here' } };
      }
      // Production's sandbox cards have member_type 'employee', so they may deal.
      const card = s.members.find((x) => x.qr_code === b.qr_code);
      const badge = s.staff.find((x) => x.qr_code === b.qr_code)
        || (card && { display_name: `${card.first_name} ${card.last_name}`, role: 'dealer' })
        || (acceptsAnyCode && { display_name: 'Nobody', role: 'dealer' });
      if (!badge) return { status: 404, body: { success: false, code: 'NOT_FOUND', error: 'This Code Is Not A Staff Badge Or Club Card Here' } };
      if (badgeRefused) return { status: 422, body: { success: false, code: 'DEALER_RECORD_NOT_FOUND', error: 'Dealer Record Not Found In Active Roster' } };
      return ok(200, { dry_run: true, verified: true, dealer: { id: null, name: badge.display_name, role: badge.role, will_enroll: true } });
    }],
    ['POST', /^\/api\/commander\/dealer\/player-scan-in$/, (b) => {
      const code = String(b.qr_code || '').trim();
      if (!code || !b.table_number) return fail(400, 'QR Code And Table Number Are Required');
      const member = s.members.find(
        (m) => String(m.qr_code || '').toLowerCase() === code.toLowerCase()
          || String(m.member_number || '').toLowerCase() === code.toLowerCase()
      );
      if (!member) return fail(404, 'Member Not Found. QR Code Not Recognized.');
      const t = tableByNum(b.table_number);
      if (!t) return fail(404, 'Table Not Found At This Venue');
      const g = s.games.find((x) => x.table_id === t.id && x.status !== 'closed');
      if (!g) return fail(409, 'No Active Game On This Table');
      const playerName = `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Player';
      if (venueType === 'texas' && scanInNoTime) {
        return {
          status: 400,
          body: {
            success: false,
            error: 'No Time Remaining. Player Must Purchase Time First.',
            error_code: 'NO_TIME',
            member_name: playerName,
            member_id: member.id,
          },
        };
      }
      const seatNum = b.seat_number != null ? Number(b.seat_number) : 1;
      if (!Number.isInteger(seatNum) || seatNum < 1 || seatNum > (t.max_seats || 9)) {
        return fail(400, 'Seat Number Out Of Range');
      }
      const already = seatsOf(g.id).find((x) => x.seat_number === seatNum && occupied(x));
      if (already) return fail(409, `Seat ${seatNum} Is Occupied By ${already.player_name}`);
      // Mirror production player-scan-in: inserting a cash session row permanently increments timed_sessions.
      if (venueType !== 'texas') {
        s.activity.timed_sessions += 1;
      }
      occupy(g, seatNum, playerName);
      const phys = s.tableSeats.find((x) => x.table_number === t.table_number && x.seat_number === seatNum);
      if (phys) phys.member_id = member.id;
      return ok(200, {
        mode: 'cash',
        session_id: `seat-${t.table_number}-${seatNum}`,
        player_name: playerName,
        member_id: member.id,
        table_number: t.table_number,
        seat_number: seatNum,
        time_allocated_minutes: 0,
        time_minutes: 0,
        venue_type: venueType,
      });
    }],
    ['POST', /^\/api\/commander\/dealer\/player-unseat$/, (b) => (release(Number(b.table_number), Number(b.seat_number))
      ? ok(200, { unused_minutes_returned: 0 }) : fail(404, 'No Active Session Found'))],
  ];

  async function api(method, path, body = {}) {
    const url = new URL(path, 'http://room.invalid');
    const route = routes.find(([m, re]) => m === method && re.test(url.pathname));
    if (!route) return fail(404, `No route ${method} ${url.pathname}`);
    const venueParam = url.searchParams.get('venue_id') ?? body?.venue_id ?? url.pathname.match(/venue\/(\d+)$/)?.[1];
    // The signed staff session decides the venue; any other venue is refused.
    if (venueParam != null && String(venueParam) !== String(sessionVenueId)) return fail(403, 'You Are Not Staff At This Venue');
    if (String(sessionVenueId) !== String(venueId)) return fail(403, 'You Are Not Staff At This Venue');
    const hitKey = `${method} ${url.pathname}`;
    const hitNum = (s.routeHits.get(hitKey) || 0) + 1;
    s.routeHits.set(hitKey, hitNum);
    if (failOn && failOn.method === method && failOn.path.test(url.pathname) && (failOn.onCall == null || failOn.onCall === hitNum)) {
      return fail(500, 'Injected Failure');
    }
    if (method !== 'GET') {
      s.writes.push(hitKey);
    }
    return route[2](body || {}, url.pathname.match(route[1]), url.searchParams);
  }

  return { api, state: s, audit };
}
