/**
 * The floor sandbox probe (2026-12-11): the guard that decides whether the
 * scheduled production floor run may write anywhere, and the workflow itself
 * against an in-memory room (tests/unit/helpers/floorSandboxRoom.js).
 * The database side (flags, triggers, audit, provisioning, the real floor
 * functions back to baseline) is proven by scripts/ci/test-floor-sandbox.sh.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  evaluateFloorSandboxGuard, baselineDifferences, compositionChanges, parseVenueId,
  ACTIVITY_KEYS, COMPOSITION_KEYS, LIVE_KEYS, FloorSandboxRefusal,
} from '../../src/lib/probe/floorSandboxGuard.mjs';
import {
  assertSandbox, restoreBaseline, runFloorSandbox, teardownFloorSandbox, loadSandboxRoom,
  assertTabletDataNoPiiLeak,
} from '../../src/lib/probe/floorSandboxWorkflow.mjs';
import { createSandboxRoom } from './helpers/floorSandboxRoom.js';

const ROOT = join(__dirname, '..', '..');
const VENUE = 4242;

function cleanAudit(overrides = {}) {
  const audit = { venue_id: VENUE, venue_found: true, venue_is_sandbox: true, commander_enabled: true,
    tables_total: 2, dealers_total: 2, members_total: 2 };
  for (const key of [...COMPOSITION_KEYS, ...ACTIVITY_KEYS, ...LIVE_KEYS]) audit[key] = 0;
  return { ...audit, ...overrides };
}
// Arguments are explicit (no defaults) so an undefined id is really tested.
function guard(audit, ...ids) {
  const [configuredVenueId, sessionVenueId] = ids.length ? [ids[0], ids.length > 1 ? ids[1] : VENUE] : [String(VENUE), VENUE];
  return evaluateFloorSandboxGuard({ configuredVenueId, sessionVenueId, audit });
}

describe('floor sandbox guard', () => {
  it('accepts a clean, flagged sandbox whose id matches the variable and the session', () => {
    expect(guard(cleanAudit())).toEqual({ ok: true, reasons: [] });
  });

  it('refuses when SANDBOX_VENUE_ID is missing or not a venue id', () => {
    for (const raw of [undefined, '', '0', '-3', 'abc', '12.5', '1e3', ' ', '99999999999']) {
      expect(guard(cleanAudit(), raw).ok, String(raw)).toBe(false);
    }
    expect(parseVenueId(' 4242 ')).toBe(4242);
  });

  it('refuses the wrong venue: variable, session and audit must all name the same one', () => {
    expect(guard(cleanAudit(), '1996').reasons.join()).toMatch(/staff session is for venue 4242, not the sandbox venue 1996/);
    expect(guard(cleanAudit(), String(VENUE), 1996).ok).toBe(false);
    expect(guard(cleanAudit(), String(VENUE), undefined).ok).toBe(false);
    expect(guard(cleanAudit({ venue_id: 1996 })).reasons.join()).toMatch(/audit describes venue 1996/);
  });

  it('refuses a venue that is not flagged sandbox in the database, or missing, or without Commander', () => {
    expect(guard(cleanAudit({ venue_is_sandbox: false })).reasons.join()).toMatch(/not flagged sandbox in the database/);
    expect(guard(cleanAudit({ venue_is_sandbox: 'true' })).ok).toBe(false);
    expect(guard(cleanAudit({ venue_found: false })).ok).toBe(false);
    expect(guard(cleanAudit({ commander_enabled: false })).ok).toBe(false);
    expect(guard(null).ok).toBe(false);
    expect(guard([]).ok).toBe(false);
  });

  it('refuses any real money, chip, time, comp, jackpot, billing or tournament activity', () => {
    for (const key of ACTIVITY_KEYS) {
      const verdict = guard(cleanAudit({ [key]: 1 }));
      expect(verdict.ok, key).toBe(false);
      expect(verdict.reasons).toHaveLength(1);
    }
  });

  it('refuses a non-sandbox table, dealer or member, or a member holding time or comps', () => {
    for (const key of COMPOSITION_KEYS) expect(guard(cleanAudit({ [key]: 1 })).ok, key).toBe(false);
  });

  it('fails closed on any count it could not read', () => {
    for (const key of [...COMPOSITION_KEYS, ...ACTIVITY_KEYS, 'tables_total']) {
      expect(guard(cleanAudit({ [key]: null })).ok, key).toBe(false);
      expect(guard(cleanAudit({ [key]: undefined })).ok, key).toBe(false);
      expect(guard(cleanAudit({ [key]: '0' })).ok, key).toBe(false);
    }
  });

  it('refuses a room too small for the workflow', () => {
    expect(guard(cleanAudit({ tables_total: 1 })).ok).toBe(false);
    expect(guard(cleanAudit({ dealers_total: 1 })).ok).toBe(false);
    expect(guard(cleanAudit({ members_total: 0 })).ok).toBe(false);
  });

  it('does not refuse live floor state (setup restores it), but reports it as off-baseline', () => {
    const dirty = cleanAudit({ open_games: 2, open_floor_calls: 1 });
    expect(guard(dirty).ok).toBe(true);
    expect(baselineDifferences(dirty)).toEqual(['open_games', 'open_floor_calls']);
    expect(baselineDifferences(cleanAudit())).toEqual([]);
    expect(baselineDifferences(null)).toEqual([...LIVE_KEYS]);
    expect(compositionChanges(cleanAudit(), cleanAudit({ cash_transactions: 1 }))).toEqual(['cash_transactions']);
  });
});

describe('floor sandbox workflow (in-memory room)', () => {
  const guardInput = (room, configured = String(VENUE)) => ({ configuredVenueId: configured, sessionVenueId: room.state.venue.id });

  it('runs the whole floor workflow and leaves the room exactly at its baseline', async () => {
    const room = createSandboxRoom({ venueId: VENUE });
    const steps = [];
    const checkpoints = [];
    await assertSandbox(room.api, guardInput(room));
    const result = await runFloorSandbox({
      api: room.api, venueId: VENUE, runTag: 'unit',
      step: async (name, fn) => { steps.push(name); return fn(); },
      ui: { checkpoint: async (name) => { checkpoints.push(name); } },
    });
    expect(steps).toEqual([
      'Bring the sandbox to its baseline', 'Read the sandbox room', 'Open a cash game on Sandbox Table 1',
      'Open a must-move feeder on Sandbox Table 2', 'Assign Sandbox Dealer One to table 1', 'Advance the dealer rotation',
      'Create, claim and resolve a floor call', 'Must-move Sandbox Seat One from the feeder to the main game',
      'Unseat the sandbox card', 'Verify table tablet QR scan-in and unseat (tablet_qr_and_verify)',
      'Verify dealer badge scan-in (dealer_scan_check)',
      'Close both games and release the tables', 'Return the dealers',
      'Verify the sandbox is back at its starting state',
    ]);
    expect(checkpoints).toEqual(['tables-after-open', 'dealer-rotation-after-push', 'must-move-after-move', 'tables-after-close']);
    expect(result.moved).toEqual({ table: 1, seat: 1 });
    expect(result.tableChanged).toEqual({ table: 2, seat: 4 });
    expect(result.tabletQrAndVerify).toEqual({ table: 1, seat: 1, mode: 'texas_no_time_fallback', hasTabletOps: true });
    expect(room.audit().timed_sessions).toBe(0);
    expect(room.state.directives.length).toBeGreaterThanOrEqual(1);
    expect(room.state.directives.every((d) => d.dismissed)).toBe(true);
    expect(room.state.auditEntries.some((e) => e.action_type === 'dealer_push_undo')).toBe(true);
    expect(room.state.auditEntries.some((e) => e.action_type === 'dealer_swap')).toBe(true);
    expect(baselineDifferences(room.audit())).toEqual([]);
    expect(room.state.calls[0].status).toBe('resolved');
    expect(room.state.calls[0].resolved_at).toBeTruthy();
    expect(room.state.seats.every((x) => !x.buyin_amount)).toBe(true);
    expect(room.state.writes).toContain('POST /api/commander/games/must-move-status');
    expect(room.state.writes).toContain('POST /api/commander/dealers/swap');
    expect(room.state.writes).toContain('POST /api/commander/floor/table-changes');
    expect(room.state.writes).toContain('POST /api/commander/dealer/player-scan-in');
    expect(room.state.writes).toContain('POST /api/commander/dealer/player-unseat');
    expect(room.state.writes).toContain('DELETE /api/commander/dealer/device-token');
    expect(room.state.writes).toContain('POST /api/commander/tables/maintenance');
    expect(room.state.writes).toContain('PATCH /api/commander/tables/maintenance');
  });

  it('fails when a manager badge is refused at a table, the 2026-12-22 fault', async () => {
    const room = createSandboxRoom({ venueId: VENUE, badgeRefused: true });
    await expect(runFloorSandbox({ api: room.api, venueId: VENUE, runTag: 'unit-badge' }))
      .rejects.toThrow(/Check a sandbox staff badge at the table: HTTP 422/);
  });

  it('fails when a code that belongs to nobody is accepted as a dealer', async () => {
    const room = createSandboxRoom({ venueId: VENUE, acceptsAnyCode: true });
    await expect(runFloorSandbox({ api: room.api, venueId: VENUE, runTag: 'unit-nobody' }))
      .rejects.toThrow(/An unknown code was not refused as a dealer: HTTP 200/);
  });

  it('fails when a refused dealer scan leaves no record', async () => {
    const room = createSandboxRoom({ venueId: VENUE, refusalNotRecorded: true });
    await expect(runFloorSandbox({ api: room.api, venueId: VENUE, runTag: 'unit-unrecorded' }))
      .rejects.toThrow(/A refused dealer scan was not recorded in the audit trail/);
  });

  it('completes tablet_qr_and_verify cleanly on Texas zero-balance sandbox rooms without writing timed sessions', async () => {
    const room = createSandboxRoom({ venueId: VENUE, venueType: 'texas', scanInNoTime: true });
    await assertSandbox(room.api, guardInput(room));
    const result = await runFloorSandbox({ api: room.api, venueId: VENUE, runTag: 'unit-texas' });
    expect(result.tabletQrAndVerify).toEqual({ table: 1, seat: 1, mode: 'texas_no_time_fallback', hasTabletOps: true });
    expect(room.audit().timed_sessions).toBe(0);
    expect(baselineDifferences(room.audit())).toEqual([]);
  });

  it('skips player-scan-in on non-Texas venues so commander_table_sessions can never gain a row if venue settings drift', async () => {
    const room = createSandboxRoom({ venueId: VENUE, venueType: 'charity', scanInNoTime: false });
    await assertSandbox(room.api, guardInput(room));
    const result = await runFloorSandbox({ api: room.api, venueId: VENUE, runTag: 'unit-charity-guard' });
    expect(result.tabletQrAndVerify).toEqual({
      table: 1,
      seat: 1,
      mode: 'non_texas_zero_session_fallback',
      hasTabletOps: true,
    });
    expect(room.state.writes).not.toContain('POST /api/commander/dealer/player-scan-in');
    expect(room.audit().timed_sessions).toBe(0);
    expect(baselineDifferences(room.audit())).toEqual([]);
  });

  it('fails closed to zero-session fallback when tablet-data omits venue_type', async () => {
    const room = createSandboxRoom({ venueId: VENUE, venueType: '' });
    await assertSandbox(room.api, guardInput(room));
    const result = await runFloorSandbox({ api: room.api, venueId: VENUE, runTag: 'unit-missing-vtype' });
    expect(result.tabletQrAndVerify).toEqual({
      table: 1,
      seat: 1,
      mode: 'non_texas_zero_session_fallback',
      hasTabletOps: true,
    });
    expect(room.state.writes).not.toContain('POST /api/commander/dealer/player-scan-in');
    expect(room.audit().timed_sessions).toBe(0);
    expect(baselineDifferences(room.audit())).toEqual([]);
  });

  it('unseats Seat 1 in finally even when tablet_qr_and_verify fails mid-step after scan-in', async () => {
    // Call #1 to tablet-data is Step A (initial check); call #2 is right after player-scan-in seats Seat 1.
    const room = createSandboxRoom({
      venueId: VENUE,
      failOn: { method: 'GET', path: /\/dealer\/tablet-data$/, onCall: 2 },
    });
    await assertSandbox(room.api, guardInput(room));
    await expect(runFloorSandbox({ api: room.api, venueId: VENUE, runTag: 'unit-midfail' }))
      .rejects.toThrow(/Verify scanned player appears in tablet-data: HTTP 500/);
    // Even before teardownFloorSandbox runs, the step's own finally block immediately cleared Seat 1.
    expect(room.audit().occupied_table_seats).toBe(0);
    expect(room.audit().occupied_game_seats).toBe(0);
    expect(await teardownFloorSandbox(room.api, guardInput(room))).toEqual({ restored: true });
    expect(baselineDifferences(room.audit())).toEqual([]);
  });

  it('rejects tablet-data payloads that leak PII on staff or public responses', () => {
    expect(() => assertTabletDataNoPiiLeak({
      access: 'public',
      table: { table_number: 1 },
      tablet_ops: {},
      players: [{ seat_number: 1, player_name: 'Sandbox S.', membership_tier: null }],
      dealer: { name: 'Sandbox D.' },
    }, { expectedTableNumber: 1 })).not.toThrow();

    expect(() => assertTabletDataNoPiiLeak({
      access: 'staff',
      table: { table_number: 1 },
      players: [{ seat_number: 1, player_name: 'Sandbox Seat One', member_number: 'SBX-1' }],
    })).toThrow(/leaked forbidden PII field "member_number"/);

    expect(() => assertTabletDataNoPiiLeak({
      access: 'public',
      table: { table_number: 1 },
      players: [{ seat_number: 1, player_name: 'Sandbox S.', member_id: 'secret-uuid', membership_tier: null }],
    })).toThrow(/Public tablet data leaked restricted field "member_id"/);

    expect(() => assertTabletDataNoPiiLeak({
      access: 'staff',
      table: { table_number: 1 },
      players: [],
      dealer: { name: 'Sandbox Dealer One', employee_id: 'EMP-99' },
    })).toThrow(/leaked forbidden dealer field "employee_id"/);
  });

  it('restoreBaseline recovers a floor call claimed by another staff member and a stuck reserved table', async () => {
    const room = createSandboxRoom({ venueId: VENUE });
    const [t1] = room.state.tables;
    t1.status = 'reserved';
    const created = (await room.api('POST', '/api/commander/floor-calls', { venue_id: VENUE, table_number: 1, reason: 'floor_assistance' })).body.data;
    room.state.calls.find((c) => c.id === created.id).status = 'acknowledged';
    room.state.calls.find((c) => c.id === created.id).responded_by = 'other-staff-id';
    expect(baselineDifferences(room.audit())).toEqual(expect.arrayContaining(['tables_not_available', 'open_floor_calls']));
    expect(await restoreBaseline(room.api, VENUE)).toEqual([]);
    expect(room.state.calls[0].status).toBe('cancelled');
    expect(t1.status).toBe('available');
  });

  it('refuses before writing anything: unflagged venue, wrong id, real activity, real member', async () => {
    const cases = [
      [createSandboxRoom({ venueId: VENUE, isSandbox: false }), String(VENUE)],
      [createSandboxRoom({ venueId: VENUE }), '1996'],
      [createSandboxRoom({ venueId: VENUE, activity: { cash_transactions: 3 } }), String(VENUE)],
      [createSandboxRoom({ venueId: VENUE, realMember: true }), String(VENUE)],
      [createSandboxRoom({ venueId: VENUE, realTable: true }), String(VENUE)],
      [createSandboxRoom({ venueId: VENUE, sessionVenueId: 1996 }), String(VENUE)],
    ];
    for (const [room, configured] of cases) {
      await expect(assertSandbox(room.api, guardInput(room, configured))).rejects.toBeInstanceOf(FloorSandboxRefusal);
      expect(room.state.writes).toEqual([]);
      // Teardown re-checks the guard and writes nothing either.
      expect((await teardownFloorSandbox(room.api, guardInput(room, configured))).restored).toBe(false);
      expect(room.state.writes).toEqual([]);
    }
  });

  it('setup is idempotent: a room left dirty by an interrupted run is brought back to the baseline', async () => {
    const room = createSandboxRoom({ venueId: VENUE });
    const [t1, t2] = room.state.tables;
    const open = async (body) => (await room.api('POST', '/api/commander/games', { venue_id: VENUE, game_type: 'nlh', stakes: '1/2', ...body })).body.data.game;
    const main = await open({ table_id: t1.id });
    await open({ table_id: t2.id, parent_game_id: main.id, is_must_move: true });
    const entry = (await room.api('POST', '/api/commander/waitlist', { venue_id: VENUE, player_name: 'Sandbox Seat One' })).body.data.entry;
    await room.api('POST', '/api/commander/waitlist/seat', { waitlist_id: entry.id, table_id: t2.id, seat_number: 5 });
    await room.api('POST', '/api/commander/waitlist', { venue_id: VENUE, player_name: 'Sandbox Seat Two' });
    await room.api('POST', '/api/commander/dealers/rotations', { venue_id: VENUE, dealer_id: room.state.dealers[0].id, table_id: t1.id, action: 'assign' });
    await room.api('POST', '/api/commander/dealers/rotations', { venue_id: VENUE, dealer_id: room.state.dealers[1].id, action: 'break' });
    await room.api('POST', '/api/commander/floor-calls', { venue_id: VENUE, table_number: 1, reason: 'floor_assistance' });
    expect(baselineDifferences(room.audit()).length).toBeGreaterThan(5);
    expect(await restoreBaseline(room.api, VENUE)).toEqual([]);
    expect(await restoreBaseline(room.api, VENUE)).toEqual([]);
  });

  it('a failure mid-run still ends with the room restored by teardown', async () => {
    const room = createSandboxRoom({ venueId: VENUE, failOn: { method: 'POST', path: /must-move-status$/ } });
    await assertSandbox(room.api, guardInput(room));
    await expect(runFloorSandbox({ api: room.api, venueId: VENUE, runTag: 'unit' })).rejects.toThrow(/Move the card to the main game: HTTP 500/);
    expect(baselineDifferences(room.audit()).length).toBeGreaterThan(0);
    expect(await teardownFloorSandbox(room.api, guardInput(room))).toEqual({ restored: true });
    expect(baselineDifferences(room.audit())).toEqual([]);
  });

  it('re-checks every table and dealer on the client before the first write', async () => {
    const room = createSandboxRoom({ venueId: VENUE, realDealer: true });
    await expect(loadSandboxRoom(room.api, VENUE)).rejects.toBeInstanceOf(FloorSandboxRefusal);
    const small = createSandboxRoom({ venueId: VENUE, tables: 1 });
    await expect(loadSandboxRoom(small.api, VENUE)).rejects.toThrow(/2 available tables/);
  });
});

describe('floor sandbox wiring', () => {
  const workflow = readFileSync(join(ROOT, '.github/workflows/floor-sandbox-probe.yml'), 'utf8');
  const spec = readFileSync(join(ROOT, 'tests/e2e/floor-sandbox.spec.ts'), 'utf8');
  const provision = readFileSync(join(ROOT, 'scripts/sandbox/provision-floor-sandbox.sql'), 'utf8');

  it('the scheduled job reads the venue from SANDBOX_VENUE_ID and skips with a notice until it is set', () => {
    expect(workflow).toMatch(/cron: '\d{1,2} \* \* \* \*'/);
    expect(workflow).toMatch(/workflow_dispatch:/);
    expect(workflow).toMatch(/SANDBOX_VENUE_ID: \$\{\{ vars\.SANDBOX_VENUE_ID \}\}/);
    expect(workflow).toMatch(/::notice title=Floor sandbox probe skipped::/);
    expect(workflow).toMatch(/labels: 'floor-sandbox-probe'/);
    expect(workflow).not.toMatch(/continue-on-error: true\s*\n\s*run: npx playwright/);
  });

  it('the spec never hardcodes a venue and always tears down', () => {
    expect(spec).toMatch(/process\.env\.SANDBOX_VENUE_ID/);
    expect(spec).not.toMatch(/SANDBOX_VENUE_ID\s*\|\|\s*['"]?\d/);
    expect(spec).toMatch(/finally/);
    expect(spec).toMatch(/teardownFloorSandbox/);
    expect(spec).toMatch(/assertSandbox/);
  });

  it('provisioning creates no billing, chips, ledger rows or Club Arena players', () => {
    const code = provision.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n');
    expect(code).not.toMatch(/commander_subscriptions|stripe|cash_transactions|comp_transactions|jackpot|time_purchases|chip|tournament/i);
    expect(code).toMatch(/is_sandbox/);
    expect(code).toMatch(/'floor-sandbox'/);
    expect(code).not.toMatch(/@[a-z0-9-]+\.[a-z]/i);
  });
});
