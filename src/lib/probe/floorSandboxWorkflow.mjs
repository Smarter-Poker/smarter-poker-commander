/**
 * FLOOR SANDBOX WORKFLOW (2026-12-11) - the real floor workflow, run against
 * production inside the sandbox venue only.
 *
 * Callers pass `api(method, path, body) -> { status, body }`, which sends the
 * request with the probe's own signed staff session (the Playwright spec runs
 * it inside the signed-in page; the unit tests pass an in-memory room). Every
 * write goes through the same staff routes the Commander screens use, so the
 * run exercises the production code paths and database functions.
 *
 * Order of a run (tests/e2e/floor-sandbox.spec.ts):
 *   guard  -> evaluateFloorSandboxGuard; a refusal writes nothing at all
 *   setup  -> restoreBaseline (idempotent: cancels open calls and list entries,
 *             unseats, closes games, returns dealers) and verifies all zero
 *   run    -> open a cash game on sandbox table 1, open a must-move feeder on
 *             table 2, assign a sandbox dealer, advance the dealer string,
 *             create/claim/resolve a floor call, seat a sandbox card on the
 *             feeder (no buy-in), must-move it to the main game, unseat it,
 *             close both games (feeder first) and release the tables, return
 *             the dealers, and verify the room is back at its baseline with
 *             no composition or ledger change
 *   finally-> guard again, then restoreBaseline, whatever happened above
 */
import {
  baselineDifferences, compositionChanges, evaluateFloorSandboxGuard, FloorSandboxRefusal,
  SANDBOX_MEMBER_BATCH,
} from './floorSandboxGuard.mjs';
import { DEVICE_REVOCATION_CACHE_TTL_MS } from '../commander/deviceRevocationCache.js';

export const SANDBOX_GAME = Object.freeze({ game_type: 'nlh', stakes: '1/2' });
export const FLOOR_CALL_REASON = 'floor_assistance';
const SEAT = 3;
const TABLET_PROBE_SEAT = 1;
// Each production server remembers a venue's removed tablets for the cache time, so
// a server that did not handle the removal may honour the old credential until then.
// The promise is that it stops inside that time (2026-12-26: asked instantly, the
// check raised eight false alarms in three days).
export const REVOKED_DEVICE_GRACE_MS = DEVICE_REVOCATION_CACHE_TTL_MS + 5_000;
const REVOKED_DEVICE_RETRY_MS = 1_000;
const requestId = () => globalThis.crypto.randomUUID();
const ACTIVE_CALL = ['pending', 'acknowledged', 'en_route'];
const FORBIDDEN_TABLET_PII_KEYS = Object.freeze([
  'member_number', 'email', 'phone', 'ssn', 'id_number', 'date_of_birth', 'address', 'pin',
]);
const FORBIDDEN_PUBLIC_TABLET_KEYS = Object.freeze([
  'member_id', 'entry_id', 'verified_by',
]);
const FORBIDDEN_DEALER_PII_KEYS = Object.freeze([
  'employee_id', 'email', 'phone', 'pin',
]);

/**
 * Verifies a `/api/commander/dealer/tablet-data` payload contains the expected
 * structure and leaks zero PII (especially in public/unpaired mode).
 */
export function assertTabletDataNoPiiLeak(tabletData, { expectedTableNumber = null } = {}) {
  if (!tabletData || typeof tabletData !== 'object' || Array.isArray(tabletData)) {
    throw new Error('Tablet data response was not an object');
  }
  if (expectedTableNumber != null && Number(tabletData?.table?.table_number) !== Number(expectedTableNumber)) {
    throw new Error(`Tablet data returned table ${tabletData?.table?.table_number ?? 'none'}, expected ${expectedTableNumber}`);
  }
  if (!Array.isArray(tabletData.players)) {
    throw new Error('Tablet data did not include a players array');
  }
  if (tabletData.tablet_ops != null && (typeof tabletData.tablet_ops !== 'object' || Array.isArray(tabletData.tablet_ops))) {
    throw new Error('Tablet data returned an invalid tablet_ops payload');
  }
  const isPublic = tabletData.access === 'public';
  for (const player of tabletData.players) {
    if (!player || typeof player !== 'object') continue;
    for (const key of FORBIDDEN_TABLET_PII_KEYS) {
      if (player[key] !== undefined && player[key] !== null && player[key] !== '') {
        throw new Error(`Tablet data leaked forbidden PII field "${key}" on player seat ${player.seat_number ?? '?'}`);
      }
    }
    if (isPublic) {
      for (const key of FORBIDDEN_PUBLIC_TABLET_KEYS) {
        if (player[key] !== undefined && player[key] !== null && player[key] !== '') {
          throw new Error(`Public tablet data leaked restricted field "${key}" on player seat ${player.seat_number ?? '?'}`);
        }
      }
      if (player.membership_tier !== undefined && player.membership_tier !== null) {
        throw new Error(`Public tablet data leaked membership_tier on player seat ${player.seat_number ?? '?'}`);
      }
    }
  }
  if (tabletData.dealer && typeof tabletData.dealer === 'object') {
    for (const key of FORBIDDEN_DEALER_PII_KEYS) {
      if (tabletData.dealer[key] !== undefined && tabletData.dealer[key] !== null && tabletData.dealer[key] !== '') {
        throw new Error(`Tablet data leaked forbidden dealer field "${key}"`);
      }
    }
  }
}

function errorText(res) {
  const err = res?.body?.error;
  const text = typeof err === 'string' ? err : err?.message || err?.code || '';
  return String(text).slice(0, 200);
}

/** The response data, or a thrown error naming the step and the HTTP result. */
export function expectOk(res, what, statuses = [200, 201]) {
  if (!res || !statuses.includes(res.status) || res.body?.success === false) {
    throw new Error(`${what}: HTTP ${res?.status ?? 'none'} ${errorText(res)}`.trim());
  }
  return res.body?.data ?? res.body;
}

export async function readSandboxAudit(api) {
  return expectOk(await api('GET', '/api/commander/floor/sandbox-status'), 'Read the sandbox status');
}

/** Runs the guard; throws FloorSandboxRefusal (before any write) unless every rule holds. */
export async function assertSandbox(api, { configuredVenueId, sessionVenueId }) {
  let audit = null;
  try { audit = await readSandboxAudit(api); } catch { audit = null; }
  const verdict = evaluateFloorSandboxGuard({ configuredVenueId, sessionVenueId, audit });
  if (!verdict.ok) throw new FloorSandboxRefusal(verdict.reasons);
  return audit;
}

async function listRoom(api, venueId) {
  const data = expectOk(await api('GET', `/api/commander/games/venue/${venueId}`), 'List the sandbox games and tables');
  return { games: data?.games || [], tables: data?.tables || [] };
}

async function listOpenRotations(api, venueId) {
  const data = expectOk(await api('GET', `/api/commander/dealers/rotations?venue_id=${venueId}`), 'List the dealer rotations');
  return (data?.rotations || []).filter((r) => !r.ended_at);
}

async function listDealers(api, venueId) {
  const data = expectOk(await api('GET', `/api/commander/dealers?venue_id=${venueId}`), 'List the sandbox dealers');
  return data?.dealers || [];
}

async function returnDealers(api, venueId) {
  for (const rotation of await listOpenRotations(api, venueId)) {
    expectOk(await api('POST', '/api/commander/dealers/rotations', {
      venue_id: venueId, dealer_id: rotation.dealer_id, action: 'push', request_id: requestId(),
    }), 'Take a dealer off a sandbox table');
  }
  for (const dealer of await listDealers(api, venueId)) {
    if (dealer.is_active && (dealer.current_status || 'available') !== 'available') {
      expectOk(await api('POST', '/api/commander/dealers/rotations', {
        venue_id: venueId, dealer_id: dealer.id, action: 'return', request_id: requestId(),
      }), 'Return a sandbox dealer to available');
    }
  }
}

async function unseat(api, venueId, tableNumber, seatNumber) {
  const res = await api('POST', '/api/commander/dealer/player-unseat', { venue_id: venueId, table_number: tableNumber, seat_number: seatNumber });
  // 404: nothing left in the seat (already clear).
  if (res?.status !== 404) expectOk(res, `Unseat table ${tableNumber} seat ${seatNumber}`);
}

/**
 * Puts the sandbox back at its baseline. Idempotent and safe to repeat; every
 * write is a normal staff route scoped to the probe's own (sandbox) session.
 * Returns the live-state keys still not at the baseline (empty = clean).
 */
export async function restoreBaseline(api, venueId) {
  const calls = expectOk(await api('GET', `/api/commander/floor-calls?venue_id=${venueId}&status=${ACTIVE_CALL.join(',')}&limit=500`), 'List open floor calls');
  for (const call of Array.isArray(calls) ? calls : []) {
    if (ACTIVE_CALL.includes(call.status)) {
      let res = await api('PUT', '/api/commander/floor-calls', { id: call.id, status: 'cancelled', resolution: 'Floor Sandbox Reset' });
      // A call claimed by another staff id in an interrupted run must be released before it can be cancelled.
      if (res?.status === 409) {
        expectOk(await api('PUT', '/api/commander/floor-calls', { id: call.id, status: 'pending' }), 'Release a claimed sandbox floor call');
        res = await api('PUT', '/api/commander/floor-calls', { id: call.id, status: 'cancelled', resolution: 'Floor Sandbox Reset' });
      }
      expectOk(res, 'Cancel an open floor call');
    }
  }
  const list = expectOk(await api('GET', `/api/commander/waitlist?venue_id=${venueId}`), 'List the sandbox waitlist');
  for (const entry of Array.isArray(list) ? list : []) {
    if (['waiting', 'called'].includes(entry.status)) {
      expectOk(await api('PATCH', `/api/commander/waitlist/${entry.id}`, { status: 'cancelled' }), 'Remove a waitlist entry');
    }
  }
  const tcRes = await api('GET', `/api/commander/floor/table-changes?venue_id=${venueId}`);
  if (tcRes?.status === 200 && tcRes?.body?.success !== false) {
    const activeTc = tcRes.body?.data?.active_requests || tcRes.body?.data?.requests || [];
    for (const reqItem of Array.isArray(activeTc) ? activeTc : []) {
      if (reqItem?.id) {
        expectOk(await api('PATCH', '/api/commander/floor/table-changes', {
          venue_id: venueId, id: reqItem.id, action: 'cancel',
        }), 'Cancel an open sandbox table-change request');
      }
    }
  }
  const dirRes = await api('GET', `/api/commander/floor/directives?venue_id=${venueId}`);
  if (dirRes?.status === 200 && dirRes?.body?.success !== false) {
    const activeDirs = dirRes.body?.data?.active || [];
    for (const dir of Array.isArray(activeDirs) ? activeDirs : []) {
      if (dir?.id) {
        expectOk(await api('PATCH', '/api/commander/floor/directives', {
          venue_id: venueId, directive_id: dir.id, action: 'dismiss',
        }), 'Dismiss a stuck sandbox floor directive');
      }
    }
  }
  // Revoke any dangling sandbox device tokens left behind by an interrupted run.
  // Room-wide revoke must be explicit since the 2026-12-14 pairing hardening
  // (pages/api/dealer/device-token.js): { unpair_all: true, venue_id } in the body.
  const devRevokeRes = await api('DELETE', '/api/commander/dealer/device-token', { unpair_all: true, venue_id: Number(venueId) });
  if (devRevokeRes?.status !== 404) {
    expectOk(devRevokeRes, 'Revoke dangling sandbox device tokens');
  }
  const { games, tables } = await listRoom(api, venueId);
  const tableNumber = new Map(tables.map((t) => [String(t.id), t.table_number]));
  // Feeders first: a main game never closes under its feeder.
  const open = games.filter((g) => g.status !== 'closed').sort((a, b) => Number(!!b.is_must_move) - Number(!!a.is_must_move));
  for (const game of open) {
    const detail = expectOk(await api('GET', `/api/commander/games/${game.id}`), 'Read a sandbox game');
    const num = detail?.game?.commander_tables?.table_number ?? tableNumber.get(String(game.table_id));
    for (const seat of detail?.game?.commander_seats || []) {
      if (seat.status && seat.status !== 'empty' && num != null) await unseat(api, venueId, num, seat.seat_number);
    }
    expectOk(await api('PATCH', `/api/commander/games/${game.id}`, { status: 'closed' }), 'Close a sandbox game');
  }
  await returnDealers(api, venueId);
  let audit = await readSandboxAudit(api);
  if (audit.occupied_table_seats) {
    // A physical seat left without a game: clear it seat by seat.
    for (const table of tables) {
      for (let seat = 1; seat <= (table.max_seats || 9); seat += 1) await unseat(api, venueId, table.table_number, seat);
    }
    audit = await readSandboxAudit(api);
  }
  if (audit.tables_not_available) {
    // A table left in maintenance, reserved, or in_use with no open game: clear maintenance first, then release.
    const latest = await listRoom(api, venueId);
    for (const table of latest.tables) {
      if (table.status === 'maintenance') {
        expectOk(await api('PATCH', '/api/commander/tables/maintenance', {
          venue_id: venueId, table_id: table.id, action: 'resolve', resolution_note: 'Floor Sandbox Reset',
        }), `Resolve stuck sandbox maintenance on table ${table.table_number}`);
      } else if ((table.status || 'available') !== 'available' || table.current_game_id || table.tournament_id) {
        expectOk(await api('POST', '/api/commander/table-assignments', { table_id: table.id, request_id: requestId() }), `Release stuck sandbox table ${table.table_number}`);
      }
    }
    audit = await readSandboxAudit(api);
  }
  return baselineDifferences(audit);
}

/** The room the run needs, re-checked on the client: every table and dealer flagged sandbox. */
export async function loadSandboxRoom(api, venueId) {
  const { tables } = await listRoom(api, venueId);
  const notSandbox = tables.filter((t) => t.is_sandbox !== true);
  if (notSandbox.length) throw new FloorSandboxRefusal([`table ${notSandbox[0].table_number} is not flagged sandbox`]);
  const freeTables = tables.filter((t) => (t.status || 'available') === 'available' && !t.current_game_id)
    .sort((a, b) => a.table_number - b.table_number);
  const dealers = (await listDealers(api, venueId)).filter((d) => d.is_active);
  if (dealers.some((d) => d.is_sandbox !== true)) throw new FloorSandboxRefusal(['a dealer is not flagged sandbox']);
  dealers.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const roster = expectOk(await api('GET', `/api/commander/members?venue_id=${venueId}&test_data=only&limit=10`), 'List the sandbox cards');
  const members = (roster?.members || []).filter((m) => m.test_batch === undefined || m.test_batch === SANDBOX_MEMBER_BATCH);
  if (freeTables.length < 2) throw new Error(`The sandbox needs 2 available tables; ${freeTables.length} available`);
  if (dealers.length < 2) throw new Error(`The sandbox needs 2 active dealers; ${dealers.length} active`);
  if (!members.length) throw new Error('The sandbox has no floor-sandbox member card');
  const card = members[0];
  return {
    tables: freeTables.slice(0, 2),
    dealers: dealers.slice(0, 2),
    playerName: `${card.first_name || ''} ${card.last_name || ''}`.trim(),
    memberId: card.id || null,
    memberQrCode: card.qr_code || card.member_number || null,
  };
}

const seatOf = (game, name) => (game?.commander_seats || []).find((s) => s.status === 'occupied' && s.player_name === name);

/**
 * The whole floor run. `step(name, fn)` wraps each stage (Playwright test.step
 * plus a screenshot); `ui` optionally drives the real screens:
 *   ui.resolveFloorCall({ description }) - claim and resolve on /commander/floor-calls
 *   ui.checkpoint(name, { path, expectText }) - open a screen, assert, screenshot
 */
export async function runFloorSandbox({ api, publicApi = null, venueId, runTag, step = (_n, fn) => fn(), ui = {}, clock = { now: () => Date.now(), sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }) } }) {
  const checkpoint = ui.checkpoint || (async () => {});
  const before = await step('Bring the sandbox to its baseline', async () => {
    const left = await restoreBaseline(api, venueId);
    if (left.length) throw new Error(`Setup could not restore the baseline: ${left.join(', ')}`);
    return readSandboxAudit(api);
  });
  const room = await step('Read the sandbox room', () => loadSandboxRoom(api, venueId));
  const [t1, t2] = room.tables;
  const [d1, d2] = room.dealers;
  const settings = { floor_sandbox_run: runTag };

  const main = await step(`Open a cash game on ${t1.table_name || `table ${t1.table_number}`}`, async () => {
    const data = expectOk(await api('POST', '/api/commander/games', {
      venue_id: venueId, table_id: t1.id, ...SANDBOX_GAME, max_players: 9, settings, request_id: requestId(),
    }), 'Open the sandbox main game', [201]);
    const room2 = await listRoom(api, venueId);
    const table = room2.tables.find((t) => t.id === t1.id);
    if (table?.current_game_id !== data.game.id || table?.status !== 'in_use') throw new Error('The table was not assigned to the new game');
    await checkpoint('tables-after-open', { path: '/commander/tables' });
    return data.game;
  });
  const feeder = await step(`Open a must-move feeder on ${t2.table_name || `table ${t2.table_number}`}`, async () => {
    const data = expectOk(await api('POST', '/api/commander/games', {
      venue_id: venueId, table_id: t2.id, ...SANDBOX_GAME, max_players: 9, is_must_move: true,
      parent_game_id: main.id, settings, request_id: requestId(),
    }), 'Open the sandbox feeder game', [201]);
    if (data.game.parent_game_id !== main.id || data.game.is_must_move !== true) throw new Error('The feeder is not linked to the main game');
    return data.game;
  });

  await step(`Assign ${d1.name} to table ${t1.table_number}`, async () => {
    expectOk(await api('POST', '/api/commander/dealers/rotations', {
      venue_id: venueId, dealer_id: d1.id, table_id: t1.id, action: 'assign', request_id: requestId(),
    }), 'Assign the sandbox dealer', [201]);
    const at = (await listOpenRotations(api, venueId)).find((r) => r.table_id === t1.id);
    if (at?.dealer_id !== d1.id) throw new Error('The dealer assignment did not take');
  });
  await step('Advance the dealer rotation', async () => {
    const pushed = expectOk(await api('POST', '/api/commander/dealers/rotations', {
      venue_id: venueId, action: 'push_string', incoming_dealer_id: d2.id, request_id: requestId(),
    }), 'Advance the dealer string');
    const open = await listOpenRotations(api, venueId);
    const onT1 = open.find((r) => r.table_id === t1.id)?.dealer_id;
    const onT2 = open.find((r) => r.table_id === t2.id)?.dealer_id;
    if (onT1 !== d2.id || onT2 !== d1.id) {
      throw new Error(`The rotation did not advance (table ${t1.table_number}: ${onT1 ?? 'none'}, table ${t2.table_number}: ${onT2 ?? 'none'}, rotated ${pushed?.rotated_count})`);
    }
    const undoPreview = expectOk(await api('GET', `/api/commander/dealers/undo-push?venue_id=${venueId}`), 'Preview recent dealer push undo');
    if (undoPreview?.eligible !== true) {
      throw new Error(`Expected dealer undo-push preview to be eligible immediately after push_string (got eligible=${String(undoPreview?.eligible)})`);
    }
    expectOk(await api('POST', '/api/commander/dealers/undo-push', {
      venue_id: venueId, request_id: requestId(),
    }), 'Atomically undo recent sandbox dealer push');
    const undone = await listOpenRotations(api, venueId);
    if (undone.find((r) => r.table_id === t1.id)?.dealer_id !== d1.id || undone.some((r) => r.table_id === t2.id)) {
      throw new Error('Atomic dealer undo-push did not restore prior sandbox assignments');
    }
    expectOk(await api('POST', '/api/commander/dealers/rotations', {
      venue_id: venueId, action: 'push_string', incoming_dealer_id: d2.id, request_id: requestId(),
    }), 'Re-advance the dealer string after atomic undo');
    expectOk(await api('POST', '/api/commander/dealers/swap', {
      venue_id: venueId, table_a: t1.id, table_b: t2.id, override_certification: true, request_id: requestId(),
    }), 'Atomically swap sandbox dealers between tables');
    const swapped = await listOpenRotations(api, venueId);
    if (swapped.find((r) => r.table_id === t1.id)?.dealer_id !== d1.id || swapped.find((r) => r.table_id === t2.id)?.dealer_id !== d2.id) {
      throw new Error('Dealer swap did not exchange the two active sandbox tables');
    }
    await checkpoint('dealer-rotation-after-push', { path: '/commander/dealer-rotation', expectText: [d1.name, d2.name] });
  });

  await step('Create, claim and resolve a floor call', async () => {
    const description = `Floor Sandbox Probe ${runTag}`;
    const call = expectOk(await api('POST', '/api/commander/floor-calls', {
      venue_id: venueId, table_number: t1.table_number, reason: FLOOR_CALL_REASON, priority: 'normal',
      description, called_by: 'Floor Sandbox Probe', allow_duplicate: true,
    }), 'Create the floor call', [201]);
    if (ui.resolveFloorCall) {
      await ui.resolveFloorCall({ description, id: call.id });
    } else {
      expectOk(await api('PUT', '/api/commander/floor-calls', { id: call.id, status: 'acknowledged' }), 'Claim the floor call');
      expectOk(await api('PUT', '/api/commander/floor-calls', { id: call.id, status: 'resolved', resolution: 'Issue Resolved' }), 'Resolve the floor call');
    }
    const rows = expectOk(await api('GET', `/api/commander/floor-calls?venue_id=${venueId}&status=resolved&id=${call.id}`), 'Read the floor call back');
    const row = (Array.isArray(rows) ? rows : []).find((r) => r.id === call.id);
    if (row?.status !== 'resolved' || !row.responded_by || !row.resolved_at) {
      throw new Error(`The floor call is ${row?.status ?? 'missing'} (responded_by=${row?.responded_by ?? 'none'}, resolved_at=${row?.resolved_at ?? 'none'})`);
    }
    const attention = expectOk(await api('GET', `/api/commander/floor/attention?venue_id=${venueId}`), 'Read combined floor attention');
    if (!attention?.feeds || attention.feeds.calls?.unavailable || attention.feeds.dealers?.unavailable) {
      throw new Error('Floor attention returned unavailable feeds during active sandbox play');
    }
    const timeline = expectOk(await api('GET', `/api/commander/tables/timeline?table_id=${t1.id}`), 'Read table timeline after floor call');
    if (!Array.isArray(timeline?.events) || !timeline.events.some((e) => e.kind === 'call_resolved')) {
      throw new Error('Table timeline did not record call_resolved after resolving the floor call');
    }
    const report = expectOk(await api('GET', `/api/commander/reports/floor-shift?venue_id=${venueId}`), 'Read floor shift report after floor call');
    if (report?.floor_calls?.resolve?.recorded !== true) {
      throw new Error('Floor shift report did not record call resolution time');
    }
    if (!Array.isArray(report?.dealer_breakdown) || !report?.trend_comparison) {
      throw new Error('Floor shift report did not include dealer_breakdown and trend_comparison');
    }
    const createdTc = expectOk(await api('POST', '/api/commander/floor/table-changes', {
      venue_id: venueId, player_name: room.playerName, from_table: t2.table_number,
      to_table: t1.table_number, game_type: 'NLH', stakes: SANDBOX_GAME.stakes,
    }), 'Add sandbox table-change request', [200, 201]);
    const tcId = createdTc?.request?.id;
    if (!tcId) throw new Error('Table-change request did not return an id');
    const tcList = expectOk(await api('GET', `/api/commander/floor/table-changes?venue_id=${venueId}`), 'Read sandbox table-change queue');
    if (!(tcList?.active_requests || []).some((r) => r.id === tcId)) {
      throw new Error('Table-change queue did not return the new sandbox request');
    }
    expectOk(await api('PATCH', '/api/commander/floor/table-changes', {
      venue_id: venueId, id: tcId, action: 'cancel',
    }), 'Cancel sandbox table-change request');
    const sentDir = expectOk(await api('POST', '/api/commander/floor/directives', {
      venue_id: venueId,
      target_tables: [t1.table_number],
      message: `Sandbox Directive ${runTag}`,
      priority: 'normal',
    }), 'Send floor-to-table sandbox directive', [200, 201]);
    const dirId = sentDir?.directive?.id;
    if (!dirId) throw new Error('Floor directive creation did not return a directive id');
    expectOk(await api('PATCH', '/api/commander/floor/directives', {
      venue_id: venueId, directive_id: dirId, table_number: t1.table_number, action: 'acknowledge',
    }), 'Acknowledge sandbox floor directive');
    expectOk(await api('PATCH', '/api/commander/floor/directives', {
      venue_id: venueId, directive_id: dirId, action: 'dismiss',
    }), 'Dismiss sandbox floor directive');
    const auditFeed = expectOk(await api('GET', `/api/commander/floor/audit?venue_id=${venueId}`), 'Read unified room-wide floor audit trail');
    if (!Array.isArray(auditFeed?.entries)) {
      throw new Error('Floor audit endpoint did not return an entries array');
    }
  });

  const moved = await step(`Must-move ${room.playerName} from the feeder to the main game`, async () => {
    const entry = expectOk(await api('POST', '/api/commander/waitlist', {
      venue_id: venueId, ...SANDBOX_GAME, player_name: room.playerName, signup_method: 'staff',
      notes: `Floor sandbox probe ${runTag}`,
    }), 'Add the sandbox card to the list', [200, 201]);
    const entryId = entry?.id ?? entry?.entry?.id;
    if (!entryId) throw new Error('The waitlist did not return an entry');
    // No buy-in: the sandbox never holds chips.
    expectOk(await api('POST', '/api/commander/waitlist/seat', { waitlist_id: entryId, table_id: t2.id, seat_number: SEAT }), 'Seat the sandbox card on the feeder');
    const onFeeder = expectOk(await api('GET', `/api/commander/games/${feeder.id}`), 'Read the feeder');
    if (!seatOf(onFeeder.game, room.playerName)) throw new Error('The card is not seated on the feeder');
    const result = expectOk(await api('POST', '/api/commander/games/must-move-status', {
      must_move_game_id: feeder.id, target_game_id: main.id, source_seat_number: SEAT, request_id: requestId(),
    }), 'Move the card to the main game');
    const onMain = expectOk(await api('GET', `/api/commander/games/${main.id}`), 'Read the main game');
    const seat = seatOf(onMain.game, room.playerName);
    if (!seat || result?.to_table !== t1.table_number) throw new Error('The card did not arrive on the main game');
    const after = expectOk(await api('GET', `/api/commander/games/${feeder.id}`), 'Read the feeder again');
    if (seatOf(after.game, room.playerName)) throw new Error('The card is still on the feeder');
    // Wave 3: exercise atomic Table-Change seat transfer moving the card back to Table 2 Seat 4.
    const tcBack = expectOk(await api('POST', '/api/commander/floor/table-changes', {
      venue_id: venueId, player_name: room.playerName, from_table: t1.table_number,
      to_table: t2.table_number, game_type: 'NLH', stakes: SANDBOX_GAME.stakes,
    }), 'Queue atomic sandbox table-change transfer', [200, 201]);
    const tcBackId = tcBack?.request?.id;
    if (!tcBackId) throw new Error('Atomic table-change queue did not return an id');
    const tcPreview = expectOk(
      await api('GET', `/api/commander/floor/table-changes?venue_id=${venueId}&preview_transfer_id=${tcBackId}`),
      'Preview atomic sandbox table-change transfer',
    );
    if (tcPreview?.transfer_preview?.can_execute_seat_move !== true) {
      throw new Error('Atomic table-change preview did not confirm an open seat move');
    }
    const tcMoveSeat = 4;
    expectOk(await api('PATCH', '/api/commander/floor/table-changes', {
      venue_id: venueId,
      id: tcBackId,
      action: 'complete',
      target_table_number: t2.table_number,
      destination_seat_number: tcMoveSeat,
      execute_seat_move: true,
      request_id: requestId(),
    }), 'Execute atomic sandbox table-change seat transfer');
    const backOnFeeder = expectOk(await api('GET', `/api/commander/games/${feeder.id}`), 'Read feeder after atomic table-change');
    const movedBackSeat = seatOf(backOnFeeder.game, room.playerName);
    if (!movedBackSeat || movedBackSeat.seat_number !== tcMoveSeat) {
      throw new Error('Atomic table-change transfer did not seat the card on Table 2 Seat 4');
    }
    const afterMainClear = expectOk(await api('GET', `/api/commander/games/${main.id}`), 'Read main game after atomic table-change');
    if (seatOf(afterMainClear.game, room.playerName)) {
      throw new Error('Atomic table-change transfer left the card on Table 1');
    }
    await checkpoint('must-move-after-move', { path: '/commander/must-move' });
    return {
      moved: { table: t1.table_number, seat: seat.seat_number },
      tableChanged: { table: t2.table_number, seat: movedBackSeat.seat_number },
    };
  });

  await step('Unseat the sandbox card', async () => {
    await unseat(api, venueId, moved.tableChanged.table, moved.tableChanged.seat);
    const onFeederAfter = expectOk(await api('GET', `/api/commander/games/${feeder.id}`), 'Read the feeder after unseat');
    if (seatOf(onFeederAfter.game, room.playerName)) throw new Error('The card is still seated');
  });

  const tabletQrAndVerify = await step('Verify table tablet QR scan-in and unseat (tablet_qr_and_verify)', async () => {
    // Step A: Verify GET /api/commander/dealer/tablet-data responds 200 with players/tablet_ops and zero PII leak.
    const initialTablet = expectOk(
      await api('GET', `/api/commander/dealer/tablet-data?table=${t1.table_number}&venue_id=${venueId}`),
      'Read sandbox table tablet data',
      [200],
    );
    assertTabletDataNoPiiLeak(initialTablet, { expectedTableNumber: t1.table_number });

    // Step B: Resolve sandbox member QR code, exercise QR scan-in onto Table 1 Seat 1, verify
    // player appears in tablet-data, and unconditionally unseat Seat 1 in finally.
    let qrCode = room.memberQrCode;
    if (!qrCode) {
      const fallbackRoster = expectOk(
        await api('GET', `/api/commander/members?venue_id=${venueId}&limit=1`),
        'Fetch sandbox member QR code',
      );
      const fallbackCard = (fallbackRoster?.members || [])[0];
      qrCode = fallbackCard?.qr_code || fallbackCard?.member_number || null;
    }
    if (!qrCode) throw new Error('The sandbox member card has no QR code or member number');

    const isTexasVenue = String(initialTablet?.venue_type || '').trim().toLowerCase() === 'texas';
    let scanMode = 'player_scan_in';
    let stepErr = null;
    const seatViaZeroSessionWaitlist = async () => {
      const wl = expectOk(await api('POST', '/api/commander/waitlist', {
        venue_id: venueId, ...SANDBOX_GAME, player_name: room.playerName, signup_method: 'staff',
        notes: `Floor sandbox tablet probe ${runTag}`,
      }), 'Queue sandbox card for zero-money tablet check', [200, 201]);
      const wlId = wl?.id ?? wl?.entry?.id;
      if (!wlId) throw new Error('The waitlist did not return an entry for the tablet probe');
      expectOk(await api('POST', '/api/commander/waitlist/seat', {
        waitlist_id: wlId, table_id: t1.id, seat_number: TABLET_PROBE_SEAT,
      }), 'Seat sandbox card on table 1 seat 1 for tablet check');
    };

    try {
      if (!isTexasVenue) {
        // Non-Texas venues (e.g. charity/home_game) bypass the time-balance check in
        // player-scan-in and insert a commander_table_sessions row immediately, which
        // would permanently increment timed_sessions on production sandbox venue 3711.
        // Skip player-scan-in and verify live tablet-data + player-unseat via the
        // zero-session waitlist seat path instead.
        scanMode = 'non_texas_zero_session_fallback';
        await seatViaZeroSessionWaitlist();
      } else {
        const scanRes = await api('POST', '/api/commander/dealer/player-scan-in', {
          venue_id: venueId,
          qr_code: qrCode,
          table_number: t1.table_number,
          seat_number: TABLET_PROBE_SEAT,
        });
        const errCode = scanRes?.body?.error_code || scanRes?.body?.error?.code;
        if (scanRes?.status === 400 && errCode === 'NO_TIME') {
          // Production Texas-mode sandbox cards hold 0 time minutes (zero-money invariant):
          // player-scan-in verified auth, QR lookup, compliance, and the zero-time guard
          // without creating a commander_table_sessions row. Complete live tablet-data and
          // player-unseat verification via the zero-money seat path so timed_sessions stays 0.
          scanMode = 'texas_no_time_fallback';
          await seatViaZeroSessionWaitlist();
        } else {
          expectOk(scanRes, 'Scan sandbox member onto table 1 seat 1', [200, 201]);
        }
      }

      const seatedTablet = expectOk(
        await api('GET', `/api/commander/dealer/tablet-data?table=${t1.table_number}&venue_id=${venueId}`),
        'Verify scanned player appears in tablet-data',
        [200],
      );
      assertTabletDataNoPiiLeak(seatedTablet, { expectedTableNumber: t1.table_number });
      const seatedMatch = (seatedTablet.players || []).find(
        (p) => Number(p.seat_number) === TABLET_PROBE_SEAT && p.player_name === room.playerName,
      );
      if (!seatedMatch) {
        throw new Error(`Tablet data for table ${t1.table_number} did not list ${room.playerName} at seat ${TABLET_PROBE_SEAT}`);
      }
      if (typeof publicApi === 'function') {
        const publicSeated = expectOk(
          await publicApi('GET', `/api/commander/dealer/tablet-data?table=${t1.table_number}&venue_id=${venueId}`),
          'Verify unauthenticated tablet-data stays public with zero PII leak',
          [200],
        );
        if (publicSeated?.access !== 'public') {
          throw new Error(`Unauthenticated tablet-data returned access="${publicSeated?.access ?? 'none'}", expected "public"`);
        }
        assertTabletDataNoPiiLeak(publicSeated, { expectedTableNumber: t1.table_number });
      }
    } catch (err) {
      stepErr = err;
      throw err;
    } finally {
      try {
        await unseat(api, venueId, t1.table_number, TABLET_PROBE_SEAT);
      } catch (cleanupErr) {
        if (!stepErr) throw cleanupErr;
      }
    }

    const clearedTablet = expectOk(
      await api('GET', `/api/commander/dealer/tablet-data?table=${t1.table_number}&venue_id=${venueId}`),
      'Verify player-unseat cleared table 1 seat 1 from tablet-data',
      [200],
    );
    assertTabletDataNoPiiLeak(clearedTablet, { expectedTableNumber: t1.table_number });
    if ((clearedTablet.players || []).some((p) => Number(p.seat_number) === TABLET_PROBE_SEAT)) {
      throw new Error(`Table ${t1.table_number} seat ${TABLET_PROBE_SEAT} was still present in tablet-data after player-unseat`);
    }

    return {
      table: t1.table_number,
      seat: TABLET_PROBE_SEAT,
      mode: scanMode,
      hasTabletOps: Boolean(initialTablet.tablet_ops && typeof initialTablet.tablet_ops === 'object'),
    };
  });

  // 2026-12-22: dealer scan-in was broken for every floor, manager and owner
  // badge and nothing here noticed. Check mode runs the real badge, role and
  // roster rules and writes nothing, so the sandbox baseline is untouched.
  const dealerScan = await step('Verify dealer badge scan-in (dealer_scan_check)', async () => {
    const roster = expectOk(await api('GET', `/api/commander/staff?venue_id=${venueId}`), 'List the sandbox staff');
    const badge = (roster?.staff || []).find((s) => s.is_active !== false && /^STAFF-/i.test(String(s.qr_code || '')));
    if (!badge) throw new Error('No sandbox staff member has a badge code');
    const dealersBefore = (await listDealers(api, venueId)).length;
    const scan = (code) => api('POST', '/api/commander/dealer/scan-in', { venue_id: venueId, qr_code: code, dry_run: true });

    const accepted = expectOk(await scan(badge.qr_code), 'Check a sandbox staff badge at the table', [200]);
    if (accepted?.verified !== true || accepted?.dealer?.name !== badge.display_name) {
      throw new Error(`The ${badge.role} badge was not accepted for dealing`);
    }
    // The sandbox cards are employee cards, which may deal, so the refusal is
    // checked with a code that belongs to nobody.
    const refused = await scan(`SANDBOX-NOBODY-${venueId}`);
    if (refused?.status !== 404 || refused?.body?.success === true) {
      throw new Error(`An unknown code was not refused as a dealer: HTTP ${refused?.status ?? 'none'}`);
    }
    // Check mode records nothing, so one real scan proves a refusal reaches the
    // audit trail. The code belongs to nobody: it is refused before any table,
    // rotation or roster write, and the record is the only thing it leaves.
    const refusals = async () => {
      const feed = expectOk(await api('GET', `/api/commander/floor/audit?venue_id=${venueId}&limit=200`), 'Read the dealer scan records');
      return (feed?.entries || []).filter((e) => e.raw_action === 'dealer_scan_refused').map((e) => e.id);
    };
    const refusalsBefore = new Set(await refusals());
    const realRefusal = await api('POST', '/api/commander/dealer/scan-in', {
      venue_id: venueId, table_number: t1.table_number, qr_code: `SANDBOX-NOBODY-${venueId}`,
    });
    if (realRefusal?.status !== 404 || realRefusal?.body?.success === true) {
      throw new Error(`An unknown code was not refused at the table: HTTP ${realRefusal?.status ?? 'none'}`);
    }
    let recorded = false;
    for (let attempt = 0; attempt < 3 && !recorded; attempt += 1) {
      if (attempt > 0) await new Promise((resolve) => { setTimeout(resolve, 1000); });
      recorded = (await refusals()).some((id) => !refusalsBefore.has(id));
    }
    if (!recorded) throw new Error('A refused dealer scan was not recorded in the audit trail');
    if ((await listDealers(api, venueId)).length !== dealersBefore) throw new Error('The badge check changed the dealer roster');
    return { role: badge.role, unknownCodeRefused: true, refusalRecorded: true };
  });

  await step('Close both games and release the tables', async () => {
    for (const game of [feeder, main]) {
      expectOk(await api('PATCH', `/api/commander/games/${game.id}`, { status: 'closed' }), 'Close a sandbox game');
    }
    const { games, tables } = await listRoom(api, venueId);
    if (games.some((g) => g.id === main.id || g.id === feeder.id)) throw new Error('A closed game is still open');
    for (const t of [t1, t2]) {
      const table = tables.find((x) => x.id === t.id);
      if ((table?.status || 'available') !== 'available' || table?.current_game_id) throw new Error(`Table ${t.table_number} was not released`);
    }
    await checkpoint('tables-after-close', { path: '/commander/tables' });
  });

  await step('Return the dealers', () => returnDealers(api, venueId));

  return step('Verify the sandbox is back at its starting state', async () => {
    const readiness = expectOk(await api('GET', `/api/commander/floor/readiness-check?venue_id=${venueId}`), 'Run floor readiness check');
    if (readiness?.ok !== true || typeof readiness?.db_latency_ms !== 'number') {
      throw new Error('Floor readiness check did not return ok and db_latency_ms');
    }
    const minted = expectOk(await api('POST', '/api/commander/dealer/device-token', {
      kind: 'tablet', table_number: t2.table_number,
    }), 'Mint sandbox table tablet credential', [200, 201]);
    if (!minted?.token) throw new Error('Device token mint did not return a credential');
    let tokenRevoked = false;
    try {
      if (typeof publicApi === 'function') {
        const deviceBefore = expectOk(
          await publicApi('GET', `/api/commander/dealer/tablet-data?table=${t2.table_number}&venue_id=${venueId}`, undefined, {
            headers: { 'x-device-credential': minted.token },
          }),
          'Verify minted device credential grants device access before revoke',
          [200],
        );
        if (deviceBefore?.access !== 'device') {
          throw new Error(`Minted device credential returned access="${deviceBefore?.access ?? 'none'}", expected "device"`);
        }
        assertTabletDataNoPiiLeak(deviceBefore, { expectedTableNumber: t2.table_number });
      }
      const revoked = expectOk(await api('DELETE', `/api/commander/dealer/device-token?table_number=${t2.table_number}`), 'Revoke single sandbox table tablet');
      if (revoked?.revoked !== true || revoked?.scope !== 'table') {
        throw new Error('Single-table device revoke did not confirm table scope');
      }
      tokenRevoked = true;
      if (typeof publicApi === 'function') {
        const askAfter = async () => {
          const answer = await publicApi('GET', `/api/commander/dealer/tablet-data?table=${t2.table_number}&venue_id=${venueId}`, undefined, {
            headers: { 'x-device-credential': minted.token },
          });
          const data = answer?.body?.data ?? answer?.body;
          return {
            status: answer?.status,
            access: data?.access,
            refused: [401, 403].includes(answer?.status) || (answer?.status === 200 && data?.access === 'public'),
          };
        };
        const deadline = clock.now() + REVOKED_DEVICE_GRACE_MS;
        let after = await askAfter();
        // Only an answer that still grants the device waits. An error is never waited out.
        while (!after.refused && after.status === 200 && after.access === 'device' && clock.now() < deadline) {
          await clock.sleep(REVOKED_DEVICE_RETRY_MS);
          after = await askAfter();
        }
        if (!after.refused) {
          throw new Error(`Revoked device credential was not rejected or downgraded to public (HTTP ${after.status}, access=${after.access ?? 'none'}, ${REVOKED_DEVICE_GRACE_MS / 1000}s after removal)`);
        }
      }
    } finally {
      if (!tokenRevoked) {
        await api('DELETE', `/api/commander/dealer/device-token?table_number=${t2.table_number}`).catch(() => {});
      }
    }
    expectOk(await api('POST', '/api/commander/tables/maintenance', {
      venue_id: venueId, table_id: t2.id, category: 'shuffler_jam', note: 'Floor Sandbox Probe Check',
    }), 'Open sandbox table maintenance issue');
    const maint = expectOk(await api('GET', `/api/commander/tables/maintenance?venue_id=${venueId}`), 'List sandbox maintenance issues');
    if (!(maint?.open_issues || []).some((m) => m.table_id === t2.id)) {
      throw new Error('Maintenance log did not list the opened sandbox issue');
    }
    expectOk(await api('PATCH', '/api/commander/tables/maintenance', {
      venue_id: venueId, table_id: t2.id, action: 'resolve', resolution_note: 'Floor Sandbox Probe Cleared',
    }), 'Resolve sandbox table maintenance issue');
    const after = await readSandboxAudit(api);
    const left = baselineDifferences(after);
    const changed = compositionChanges(before, after);
    if (left.length || changed.length) {
      throw new Error(`The sandbox did not return to its starting state: ${[...left, ...changed].join(', ')}`);
    }
    const checklist = expectOk(await api('GET', `/api/commander/floor/closeout-checklist?venue_id=${venueId}`), 'Read closeout checklist at baseline');
    if (checklist?.blocking_count !== 0 || checklist?.clear !== true) {
      throw new Error(`Closeout checklist was not clear at baseline (blocking_count=${checklist?.blocking_count}, clear=${checklist?.clear})`);
    }
    return {
      before, after, main: main.id, feeder: feeder.id,
      moved: moved.moved, tableChanged: moved.tableChanged,
      tabletQrAndVerify, dealerScan,
    };
  });
}

/** Teardown for `finally`: guard again, then restore. Never throws past the caller's error. */
export async function teardownFloorSandbox(api, guardInput) {
  try {
    await assertSandbox(api, guardInput);
  } catch (err) {
    return { restored: false, error: `teardown skipped: ${err.message}` };
  }
  try {
    const left = await restoreBaseline(api, Number(guardInput.configuredVenueId));
    return left.length ? { restored: false, error: `still not at baseline: ${left.join(', ')}` } : { restored: true };
  } catch (err) {
    return { restored: false, error: err.message };
  }
}
