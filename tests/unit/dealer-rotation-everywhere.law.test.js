// @vitest-environment jsdom
/**
 * LAWS from the 2026-12-23 dealer rotation audit. Each one names the defect it
 * keeps out, and each scans the source, so a new file cannot reintroduce it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
function files(dir, out = []) {
  for (const name of readdirSync(join(ROOT, dir))) {
    const full = join(ROOT, dir, name);
    if (statSync(full).isDirectory()) files(join(dir, name), out);
    else if (/\.jsx?$/.test(name)) out.push(relative(ROOT, full));
  }
  return out;
}

describe('every write that changes who is dealing tells the tablets and the TVs', () => {
  // Defect: seven endpoints told the tablets and none told the TVs; nine more
  // (close day, fair push, schedule, tournament push, archive, staff removal,
  // close game, break table, tablet end game) told neither.
  const DIRECT = /\.from\('commander_dealer_rotations'\)\s*\.(insert|update|delete|upsert)\(/;
  const RPC = /rpc\('(commander_floor_(push|dealer|swap_dealers|undo_push|close_cash|break)|commander_tablet_end_cash_game)'/;
  // Counts hands on a down; it does not change who deals.
  const NOT_A_MOVE = ['pages/api/dealer/hand-count.js'];
  const writers = files('pages/api').filter((f) => {
    const src = read(f);
    return (DIRECT.test(src) || RPC.test(src)) && !NOT_A_MOVE.includes(f);
  });

  it('finds the writers (the scan is not empty)', () => {
    expect(writers.length).toBeGreaterThanOrEqual(15);
    expect(writers).toContain('pages/api/close-day.js');
    expect(writers).toContain('pages/api/tournaments/[id]/dealers.js');
  });
  it.each(writers)('%s sends the room sync and waits for it', (f) => {
    expect(read(f)).toMatch(/await broadcast(TvDealerRotation|DealerRotationSync)\(\{/);
  });
  it('removing a dealer through Staff does too', () => {
    expect(read('pages/api/staff/[id].js').match(/await broadcastDealerRotationSync\(\{/g)).toHaveLength(2);
  });
});

describe('one down length and one late rule', () => {
  // Defect: 30 and 35 minutes were typed into nine screens and one browser.
  it('no screen times a dealer against a typed number', () => {
    const bad = [];
    for (const f of [...files('pages/commander'), ...files('src/components/commander')]) {
      read(f).split('\n').forEach((line, i) => {
        if (/\bmins(InDown)? >= (25|30|35)\b|\bPUSH_(THRESHOLD|WARNING) = \d/.test(line)) bad.push(`${f}:${i + 1}`);
      });
    }
    expect(bad).toEqual([]);
  });
});

describe('a table leaving play frees its dealer in the database', () => {
  const sql = read('supabase/migrations/20261223070500_commander_dealer_freed_when_table_leaves_play.sql');
  it('is a trigger on the table row, so no close path can forget it', () => {
    expect(sql).toMatch(/AFTER UPDATE OF status ON public\.commander_tables/);
    expect(sql).toMatch(/OLD\.status IN \('in_use', 'reserved'\) AND NEW\.status IN \('available', 'maintenance'\)/);
    expect(sql).toMatch(/BEFORE UPDATE OF is_active ON public\.commander_dealers/);
  });
  it('is proved on real PostgreSQL, failing without the migration first', () => {
    const ci = read('scripts/ci/test-floor-operations.sh');
    expect(ci).toMatch(/if psql [^\n]*dealer-freed-proof\.sql >\/dev\/null 2>&1; then/);
    expect(ci).toMatch(/-f "\$freed_migration" -f "\$freed_migration" -f tests\/fixtures\/dealer-freed-proof\.sql/);
  });
  it('closing the day counts the downs before it releases the tables', () => {
    const src = read('pages/api/close-day.js');
    expect(src.indexOf('counts.dealer_downs_ended =')).toBeLessThan(src.indexOf('counts.tables_released ='));
  });
});

describe('Dealer Rotation never hides a dealer', () => {
  it('lists a dealer left on a closed table with a way to release them', () => {
    const page = read('pages/commander/dealer-rotation.js');
    expect(page).toContain('strandedDealers.map(');
    expect(page).toContain('Release Dealer');
    expect(page).toContain("activeTables.filter((t) => t.status === 'in_use')");
  });
});

describe('staff screens hear a push made on another device', () => {
  const h = vi.hoisted(() => ({ subs: [], stop: vi.fn() }));
  vi.mock('../../src/lib/commander/tvRealtime', () => ({
    subscribeTvSignals: (venue, events, cb) => { h.subs.push({ venue, events, cb }); return h.stop; },
  }));
  let root;
  beforeEach(() => { h.subs.length = 0; h.stop.mockClear(); globalThis.IS_REACT_ACT_ENVIRONMENT = true; });
  afterEach(async () => { if (root) await act(async () => root.unmount()); root = null; });

  it('refetches on the signal, once on return for a hidden tab, and unsubscribes', async () => {
    const { default: useSignal } = await import('../../src/lib/commander/useDealerRotationSignal');
    const seen = vi.fn();
    const Probe = () => { useSignal(42, seen); return null; };
    root = createRoot(document.createElement('div'));
    await act(async () => { root.render(createElement(Probe)); });
    await vi.waitFor(() => expect(h.subs).toHaveLength(1));
    expect(h.subs[0]).toMatchObject({ venue: 42, events: ['dealer_rotation'] });
    h.subs[0].cb();
    expect(seen).toHaveBeenCalledTimes(1);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    h.subs[0].cb(); h.subs[0].cb();
    expect(seen).toHaveBeenCalledTimes(1);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(seen).toHaveBeenCalledTimes(2);
    hidden.mockRestore();
    await act(async () => root.unmount()); root = null;
    expect(h.stop).toHaveBeenCalledTimes(1);
  });

  it('is wired on every staff screen that shows dealers, and loads the client lazily', () => {
    for (const f of ['pages/commander/dealer-rotation.js', 'pages/commander/dealers.js', 'pages/commander/floor.js',
      'pages/commander/tables.js', 'src/components/commander/floor/FloorAttention.jsx']) {
      expect(read(f), f).toMatch(/useDealerRotationSignal\(/);
      expect(read(f), f).not.toMatch(/^import .*tvRealtime/m);
    }
    // The dashboard went 10 bytes over its first-load budget with the listener inline.
    const hook = read('src/lib/commander/useDealerRotationSignal.js');
    expect(hook).toContain("import('./dealerRotationSignal')");
    expect(hook.match(/^import /gm)).toHaveLength(1);
  });
});

describe('dealer break tables on the one board (integrates #845)', () => {
  const board = () => read('pages/commander/dealer-rotation.js');
  const panel = () => read('src/components/commander/dealers/PushStringPanel.jsx');

  it('marking a break table reaches the TVs as well as the tablets', () => {
    expect(read('pages/api/tables/dealer-break-table.js')).toMatch(/await broadcastDealerRotationSync\(\{/);
  });

  it('every finished or half-finished string push is announced, and awaited', () => {
    const src = read('pages/api/dealers/push-string.js');
    expect(src.match(/ommitted\) await announce\(\)/g)).toHaveLength(3);
    expect(src).not.toMatch(/ommitted\) announce\(\)/);
    expect(src).toContain("await broadcastTvDealerRotation({ venueId, reason: 'dealer_push_string' })");
  });

  it('the board can set break tables, badges them, and says when a timed break ends', () => {
    expect(panel()).toMatch(/isBoard && stringSlots\.length > 0[\s\S]{0,700}break-table-toggle-/);
    expect(panel()).toMatch(/isBoard && toBreakNames\.length > 0[\s\S]{0,120}push-string-to-break/);
    expect(board()).toContain('breakTables.ids.includes(String(table.id))');
    expect(board()).toContain('data-testid="break-table-back-in"');
  });
});
