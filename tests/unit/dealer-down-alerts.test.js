/**
 * Dealer down rules and the room-wide sync (2026-12-22, owner direction):
 * "floor alerts for double downs and late pushes over 10 minutes... auto sync
 * to the tv screens and the table tablets".
 *
 * 1. The pure rules (src/lib/commander/dealerDownAlerts.js).
 * 2. The wall TV signal every dealer write sends (dealerRotationSync.js).
 * 3. The down length is a saved room setting, not a browser preference.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DEALER_DOWN_OPTIONS,
  DEFAULT_DEALER_DOWN_MINUTES,
  LATE_PUSH_GRACE_MINUTES,
  classifyDown,
  dealerDownAlerts,
  downCountLabel,
  downMinutesFromDesk,
  formatDownClock,
  minutesOnTable,
  normalizeDownMinutes,
  planFillOpenTables,
} from '../../src/lib/commander/dealerDownAlerts';

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const now = Date.parse('2026-12-22T20:00:00Z');
const at = (mins) => new Date(now - mins * 60000).toISOString();

describe('dealer down rules', () => {
  it('the late push point is 10 minutes over the down', () => {
    expect(LATE_PUSH_GRACE_MINUTES).toBe(10);
    expect(DEALER_DOWN_OPTIONS).toEqual([20, 30, 40]);
    expect(DEFAULT_DEALER_DOWN_MINUTES).toBe(30);
  });

  it('classifies a down: ok, soon, due, late, double', () => {
    expect(classifyDown(0, 30).state).toBe('ok');
    expect(classifyDown(24, 30).state).toBe('ok');
    expect(classifyDown(25, 30)).toMatchObject({ state: 'soon', left: 5 });
    expect(classifyDown(30, 30)).toMatchObject({ state: 'due', over: 0, downs: 1 });
    expect(classifyDown(39, 30).state).toBe('due');
    expect(classifyDown(40, 30)).toMatchObject({ state: 'late', over: 10 });
    expect(classifyDown(59, 30).state).toBe('late');
    expect(classifyDown(60, 30)).toMatchObject({ state: 'double', downs: 2 });
    expect(classifyDown(95, 30)).toMatchObject({ state: 'double', downs: 3 });
  });

  it('follows the room down length, and a 20 minute room reaches double before late', () => {
    expect(classifyDown(30, 40).state).toBe('ok');
    expect(classifyDown(50, 40).state).toBe('late');
    expect(classifyDown(30, 20).state).toBe('late');
    expect(classifyDown(40, 20).state).toBe('double');
  });

  it('never trusts a saved value that is not an option', () => {
    for (const bad of [0, -5, 15, 999, '', null, undefined, 'abc', NaN]) expect(normalizeDownMinutes(bad)).toBe(30);
    expect(normalizeDownMinutes('20')).toBe(20);
    expect(downMinutesFromDesk({ dealer_rotation: { down_minutes: 40 } })).toBe(40);
    expect(downMinutesFromDesk({ dealer_rotation: 'broken' })).toBe(30);
    expect(downMinutesFromDesk(null)).toBe(30);
    expect(classifyDown(NaN, 30)).toMatchObject({ state: 'ok', minutes: 0 });
    expect(classifyDown(-3, 30).state).toBe('ok');
  });

  it('reads a long down as hours, not as 649m', () => {
    expect(formatDownClock(42)).toBe('42m');
    expect(formatDownClock(60)).toBe('1h');
    expect(formatDownClock(649)).toBe('10h 49m');
    expect(formatDownClock(-4)).toBe('0m');
    expect(formatDownClock(22276)).toBe('15d 11h');
    expect(formatDownClock(1440)).toBe('1d');
    expect(downCountLabel(9)).toBe('9 Downs In A Row');
    expect(downCountLabel(742)).toBe('10+ Downs In A Row');
    expect(downCountLabel(1)).toBe('');
    expect(downCountLabel(2)).toBe('Double Down');
    expect(downCountLabel(3)).toBe('Triple Down');
    expect(downCountLabel(5)).toBe('5 Downs In A Row');
  });

  it('minutesOnTable is null for a missing or bad start, never negative', () => {
    expect(minutesOnTable(null, now)).toBeNull();
    expect(minutesOnTable('not a date', now)).toBeNull();
    expect(minutesOnTable(at(-5), now)).toBe(0);
    expect(minutesOnTable(at(12), now)).toBe(12);
  });
});

describe('floor alerts for the string', () => {
  const slots = [
    { table_id: 't1', table_number: 1, dealer_id: 'd1', dealer_name: 'Maria', started_at: at(12) },
    { table_id: 't2', table_number: 2, dealer_id: 'd2', dealer_name: 'Jenny', started_at: at(35) },
    { table_id: 't3', table_number: 3, dealer_id: null, dealer_name: null, started_at: null },
    { table_id: 't4', table_number: 4, dealer_id: 'd4', dealer_name: 'Marcus', started_at: at(42) },
    { table_id: 't5', table_number: 5, dealer_id: 'd5', dealer_name: 'Dan', started_at: at(65) },
    { table_id: 't6', table_number: 6, dealer_id: 'd6', dealer_name: 'Bad', started_at: 'nope' },
  ];

  it('lists double downs first, then late pushes; due-only and open tables are not alerts', () => {
    const alerts = dealerDownAlerts(slots, now, 30);
    expect(alerts.map((a) => [a.kind, a.table_number])).toEqual([['double_down', 5], ['late_push', 4]]);
    expect(alerts[0]).toMatchObject({ title: 'Double Down - Table 5', detail: 'Dan · 1h 5m On Table, No Push', downs: 2 });
    expect(alerts[1]).toMatchObject({ title: 'Late Push - Table 4', detail: 'Marcus · 12 Min Late', over: 12 });
  });

  it('is empty for an on-time room and for junk input', () => {
    expect(dealerDownAlerts(slots.slice(0, 1), now, 30)).toEqual([]);
    expect(dealerDownAlerts(null, now, 30)).toEqual([]);
    expect(dealerDownAlerts([null, {}, { dealer_id: 'x' }], now, 30)).toEqual([]);
  });
});

describe('Fill Open Tables plan', () => {
  const certified = (dealer, game) => !game || (dealer.certified_games || []).includes(game);
  const lineup = [
    { id: 'a', name: 'Aaliyah', certified_games: ['NLH'] },
    { id: 'b', name: 'David', certified_games: ['NLH', 'PLO'] },
    { id: 'c', name: 'Priya', certified_games: ['NLH'] },
  ];

  it('gives each open table the next rested dealer certified for its game, each dealer once', () => {
    const plan = planFillOpenTables(
      [{ id: 't3', table_number: 3, game_type: 'PLO' }, { id: 't6', table_number: 6, game_type: 'NLH' }],
      lineup,
      certified
    );
    expect(plan.assignments.map((a) => [a.table.table_number, a.dealer.name])).toEqual([[3, 'David'], [6, 'Aaliyah']]);
    expect(plan.unfilled).toEqual([]);
  });

  it('leaves a table open instead of seating an uncertified dealer, and stops when the line is empty', () => {
    const plan = planFillOpenTables(
      [{ id: 't1', table_number: 1, game_type: 'MIX' }, { id: 't2', table_number: 2, game_type: 'NLH' },
        { id: 't3', table_number: 3, game_type: 'NLH' }, { id: 't4', table_number: 4, game_type: 'NLH' },
        { id: 't5', table_number: 5, game_type: 'NLH' }],
      lineup,
      certified
    );
    expect(plan.assignments.map((a) => a.table.table_number)).toEqual([2, 3, 4]);
    expect(plan.unfilled.map((t) => t.table_number)).toEqual([1, 5]);
    expect(planFillOpenTables(null, null)).toEqual({ assignments: [], unfilled: [] });
  });
});

describe('every dealer write signals the wall TVs', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function loadSync() {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://127.0.0.1:1');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'unit-test-service-role-key');
    const fetchSpy = vi.fn(async () => ({ ok: true, status: 202 }));
    vi.stubGlobal('fetch', fetchSpy);
    const mod = await import('../../src/lib/commander/dealerRotationSync');
    const sent = () => fetchSpy.mock.calls.map(([url, init]) => ({ url, message: JSON.parse(init.body).messages[0] }));
    return { mod, fetchSpy, sent };
  }

  it('sends dealer_rotation on the channel the TVs subscribe to, with no names in it', async () => {
    const { mod, sent } = await loadSync();
    const { tvVenueChannelName, TV_REALTIME_EVENTS } = await import('../../src/lib/commander/tvRealtime');
    await mod.broadcastTvDealerRotation({ venueId: 42, reason: 'dealer_push_string', downMinutes: 20 });
    expect(sent()).toHaveLength(1);
    const { url, message } = sent()[0];
    expect(url).toBe('http://127.0.0.1:1/realtime/v1/api/broadcast');
    expect(message.topic).toBe(tvVenueChannelName(42));
    expect(TV_REALTIME_EVENTS).toContain(message.event);
    expect(message.event).toBe('dealer_rotation');
    expect(message.payload).toMatchObject({ venue_id: '42', event: 'dealer_rotation', reason: 'dealer_push_string', down_minutes: 20 });
    expect(Object.keys(message.payload).sort()).toEqual(['down_minutes', 'event', 'reason', 'ts', 'venue_id']);
  });

  it('one call reaches the tablets and the TVs', async () => {
    const { mod, sent } = await loadSync();
    await mod.broadcastDealerRotationSync({ venueId: 42, tableNumber: null, reason: 'dealer_down_minutes', downMinutes: 40 });
    expect(sent().map((s) => s.message.topic).sort()).toEqual(['commander-table-sync-42', 'commander-tv-venue-42']);
    const tablet = sent().find((s) => s.message.topic === 'commander-table-sync-42').message;
    // No table number: every table tablet in the room refreshes.
    expect(tablet).toMatchObject({ event: 'table_sync', payload: { table_number: null, reason: 'dealer_down_minutes' } });
  });

  it('never throws and never sends without a room, a key or a reachable transport', async () => {
    const { mod, fetchSpy } = await loadSync();
    await expect(mod.broadcastTvDealerRotation({})).resolves.toBeUndefined();
    await expect(mod.broadcastDealerRotationSync({ venueId: '' })).resolves.toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockImplementation(async () => { throw new Error('realtime down'); });
    await expect(mod.broadcastTvDealerRotation({ venueId: 42 })).resolves.toBeUndefined();
    await expect(mod.broadcastDealerRotationSync({ venueId: 42 })).resolves.toBeUndefined();
  });

  it('is called by every endpoint that changes who is dealing where', () => {
    for (const rel of [
      'pages/api/dealers/push-string.js',
      'pages/api/dealers/rotation.js',
      'pages/api/dealers/rotations.js',
      'pages/api/dealers/swap.js',
      'pages/api/dealers/undo-push.js',
      'pages/api/tables/dealer-scan.js',
      'pages/api/dealer/scan-in.js',
    ]) {
      const src = read(rel);
      expect(src, rel).toMatch(/import \{[^}]*broadcastTvDealerRotation[^}]*\} from '[./]+\/src\/lib\/commander\/dealerRotationSync';/);
      expect(src, rel).toMatch(/\bawait broadcastTvDealerRotation\(\{ venueId/);
      // The tablets' own broadcast stays next to it.
      expect(src, rel).toMatch(/\bbroadcastTableSync\(\{/);
    }
  });

  it('the wall TV boards that show dealers listen for that signal', () => {
    for (const rel of ['dealers', 'tables', 'waitlist', 'combined', 'floor-wallboard']) {
      expect(read(`pages/commander/displays/${rel}.js`), rel).toMatch(/events: \[[^\]]*'dealer_rotation'/);
    }
  });
});

describe('the TV labels exist in Spanish', () => {
  it('translates every state the dealer board can show', async () => {
    const { tvTranslate } = await import('../../src/lib/commander/tvBilingual');
    for (const en of ['PUSH DUE', 'LATE PUSH', 'DOUBLE DOWN', 'TRIPLE DOWN', '4 DOWNS IN A ROW', '10+ DOWNS IN A ROW']) {
      expect(tvTranslate(en, 'es'), en).not.toBe(en);
    }
  });
});

describe('the down length is a room setting on every screen', () => {
  it('no screen keeps its own down length in the browser any more', () => {
    for (const rel of ['pages/commander/dealer-rotation.js', 'src/components/commander/dealers/PushStringPanel.jsx']) {
      expect(read(rel), rel).not.toContain('cmd_push_interval_');
    }
    const panel = read('src/components/commander/dealers/PushStringPanel.jsx');
    expect(panel).toContain("action: 'set_down_minutes'");
    expect(panel).not.toMatch(/push-string\?[^`]*push_interval_minutes=/);
  });

  it('the push-string API reads and saves it through the one desk writer, supervisors only', () => {
    const api = read('pages/api/dealers/push-string.js');
    expect(api).toContain("'dealer_rotation:desk_customization->dealer_rotation'");
    expect(api).toMatch(/setDeskKey\(getSupabase\(\), \{\s*venueId,\s*path: \['dealer_rotation', 'down_minutes'\]/);
    expect(api).toMatch(/action === 'set_down_minutes'\) \{\s*if \(denyUnlessRole\(res, staff, SUPERVISOR_ROLES/);
    expect(api).toContain('alerts: dealerDownAlerts(stringSlots, Date.now(), pushIntervalMinutes)');
    expect(api).not.toContain('clampPushInterval(req.query');
  });

  it('the TV board and the table tablet time the dealer on it', () => {
    const tv = read('pages/commander/displays/dealers.js');
    expect(tv).toContain('normalizeDownMinutes(pushString.down_minutes)');
    expect(tv).not.toMatch(/elapsedMin >= DOWN_DURATION_MIN/);
    expect(read('pages/api/dealer/tablet-data.js')).toContain("'dealer_rotation:desk_customization->dealer_rotation'");
    expect(read('pages/commander/tablet/[tableNumber].js')).toContain('classifyDown(mins, dealer.down_minutes)');
    expect(read('pages/commander/dealer/[tableNumber].js')).toContain('classifyDown(mins, currentDealer.down_minutes)');
    const wallboard = read('pages/commander/displays/floor-wallboard.js');
    expect(wallboard).toContain('elapsedMin >= downMinutes');
    expect(wallboard).not.toContain('elapsedMin >= DOWN_DURATION_MIN');
    expect(read('pages/api/dealers/rotations.js')).toContain('down_minutes: await loadRoomDownMinutes(');
  });

  it('Dealer Rotation shows floor alerts, Fill Open Tables and one advance path', () => {
    const page = read('pages/commander/dealer-rotation.js');
    expect(page).toContain('aria-label="Floor Alerts"');
    expect(page).toContain('dealerDownAlerts(');
    expect(page).toContain('planFillOpenTables(');
    expect(page).toContain('variant="board"');
    expect(page).toContain('onRoomState={handleRoomState}');
    // Fill Open Tables assigns through the same audited action as a single assign.
    expect(page).toContain("await callAction(null, dealer.id, table.id, {}, { quiet: true });");
  });
});
