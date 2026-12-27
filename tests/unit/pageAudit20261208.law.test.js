/**
 * PAGE AUDIT 2026-12-08 LAW
 *
 * Every page was opened live (desktop as manager, phone width as floor) on QA
 * room 3708 with games, a waitlist and a running tournament. Each block below
 * pins one root cause found there, so the class cannot come back.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { sessionVenueName, signStaffSession } from '../../src/lib/commander/auth';
import { resolveClubName, PLACEHOLDER_CLUB_NAME } from '../../src/lib/commander/useClubBranding';
import { tableDisplayName } from '../../src/lib/commander/tableLabel';
import { LIVE_ENTRY_STATUSES, isLiveEntry } from '../../src/lib/commander/tournamentEntryStatus';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

function walk(dir, out = []) {
  for (const name of readdirSync(join(ROOT, dir))) {
    const rel = join(dir, name);
    if (statSync(join(ROOT, rel)).isDirectory()) walk(rel, out);
    else if (/\.(js|jsx|mjs)$/.test(name)) out.push(rel);
  }
  return out;
}

describe('every staff session carries the room name', () => {
  it('sessionVenueName reads a subscription or a venue row', () => {
    expect(sessionVenueName({ venue: { name: ' Club JAQK ' } })).toBe('Club JAQK');
    expect(sessionVenueName({ name: 'The Felt Society' })).toBe('The Felt Society');
    expect(sessionVenueName(null)).toBeNull();
    expect(sessionVenueName({ venue: { name: '' } })).toBeNull();
  });

  it('every place that mints a session passes venue_name', () => {
    const files = walk('pages/api').filter((f) => read(f).includes('signStaffSession({'));
    expect(files.length).toBeGreaterThanOrEqual(3);
    for (const f of files) {
      const src = read(f);
      const calls = src.split('signStaffSession({').slice(1).map((c) => c.slice(0, c.indexOf('})')));
      for (const call of calls) expect(call, `${f} mints a session without venue_name`).toMatch(/venue_name:/);
    }
  });

  it('venue_name is display-only: it is not a signed claim', () => {
    process.env.COMMANDER_STAFF_SESSION_SECRET = process.env.COMMANDER_STAFF_SESSION_SECRET || 'test-secret-for-law';
    const a = signStaffSession({ id: 's', user_id: 'u', venue_id: 7, role: 'owner', session_ts: 1, venue_name: 'A' });
    const b = signStaffSession({ id: 's', user_id: 'u', venue_id: 7, role: 'owner', session_ts: 1, venue_name: 'B' });
    expect(a.sig).toBe(b.sig);
  });

});

describe('screens show the real room name', () => {
  it('resolveClubName reads settings venue_profile, then the cached venue', () => {
    expect(resolveClubName({ venue_profile: { name: 'Club JAQK' } }, null)).toBe('Club JAQK');
    expect(resolveClubName({ venue_name: 'Wrong Field' }, { name: 'Cached Room' })).toBe('Cached Room');
    expect(resolveClubName({}, null)).toBeNull();
    expect(PLACEHOLDER_CLUB_NAME).toBe('Poker Room');
  });

  it('useClubBranding no longer reads fields that never exist', () => {
    const src = read('vendor/commander-shared/src/lib/commander/useClubBranding.js').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(src).not.toMatch(/staff\.venue_name/);
    expect(src).not.toMatch(/json\.data\.venue_name/);
    expect(src).toMatch(/club_name:/);
  });
});

describe('table labels', () => {
  it('drop a name that only repeats the number', () => {
    expect(tableDisplayName(1, 'Table 1')).toBe('Table 1');
    expect(tableDisplayName(3, ' table 3 ')).toBe('Table 3');
    expect(tableDisplayName(2, 'High Limit')).toBe('Table 2 · High Limit');
    expect(tableDisplayName(5, null)).toBe('Table 5');
  });

  it('no screen joins "Table N" to table_name by hand any more', () => {
    const files = [...walk('pages/commander'), ...walk('src/components')];
    const offenders = files.filter((f) => /Table \$?\{[^}]*\}\$?\{[^}]*table_name \?/.test(read(f)));
    expect(offenders).toEqual([]);
  });
});

describe('dead seat counters are never read', () => {
  it('no query selects commander_tables.player_count or occupied_seats', () => {
    const offenders = [];
    for (const f of walk('pages/api')) {
      const src = read(f);
      const re = /from\('commander_tables'\)\s*\.select\('([^']*)'\)/g;
      let m;
      while ((m = re.exec(src)) !== null) {
        if (/\b(player_count|occupied_seats)\b/.test(m[1])) offenders.push(f);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe('one definition of a live tournament entry', () => {
  it('is the four statuses, and the database counter uses the same four', () => {
    expect([...LIVE_ENTRY_STATUSES]).toEqual(['registered', 'seated', 'active', 'bagged']);
    const sql = read('supabase/migrations/20261208170200_commander_players_remaining_counts_every_live_entry.sql');
    const lists = [...sql.matchAll(/(?:AND|e\.)\s*status IN \(([^)]*)\)/g)].map((m) => m[1].replace(/['\s]/g, '').split(','));
    expect(lists.length).toBeGreaterThanOrEqual(3);
    for (const l of lists) expect(l).toEqual([...LIVE_ENTRY_STATUSES]);
    expect(isLiveEntry({ status: 'registered' })).toBe(true);
    expect(isLiveEntry({ status: 'eliminated' })).toBe(false);
  });

  it('no API route spells the list out by hand', () => {
    const offenders = walk('pages/api').filter((f) => read(f).includes("['registered', 'seated', 'active', 'bagged']"));
    expect(offenders).toEqual([]);
    expect(read('pages/api/tournaments/[id]/floor-view.js')).toMatch(/entries\.filter\(isLiveEntry\)/);
  });
});

describe('the database holds the rules the screens depend on', () => {
  it('audit rows name their actor at the table, for every writer', () => {
    const sql = read('supabase/migrations/20261208170000_commander_audit_logs_record_actor_name.sql');
    expect(sql).toMatch(/BEFORE INSERT ON public\.commander_audit_logs/);
    expect(sql).toMatch(/SELECT s\.display_name INTO NEW\.actor_name/);
  });

  it('closing a game frees its table and needs a close time', () => {
    const sql = read('supabase/migrations/20261208170100_commander_closed_game_frees_its_table.sql');
    expect(sql).toMatch(/AFTER UPDATE OF status ON public\.commander_games/);
    expect(sql).toMatch(/WHERE t\.current_game_id = NEW\.id/);
    expect(sql).toMatch(/CHECK \(status <> 'closed' OR closed_at IS NOT NULL\)/);
  });
});

// ── Period metrics count untimed (desk) cash play ──────────────────────────
const rows = {};
function q(table) {
  const chain = {
    select: () => chain, eq: () => chain, gte: () => chain, lte: () => chain,
    lt: () => chain, in: () => chain, or: () => chain, limit: () => chain, order: () => chain,
    then: (resolve, reject) => Promise.resolve({ data: rows[table] || [], error: null }).then(resolve, reject),
  };
  return chain;
}

describe('Reports count a rake room, not only timed seats', () => {
  beforeEach(() => {
    for (const k of Object.keys(rows)) delete rows[k];
  });

  it('table hours come from games that ran and cash players from desk seatings', async () => {
    const { computePeriodMetrics } = await import('../../src/lib/commander/periodMetrics');
    rows.commander_tables = [{ id: 't1', table_number: 1 }, { id: 't2', table_number: 2 }];
    rows.commander_games = [
      { id: 'g1', table_id: 't1', status: 'closed', started_at: '2026-12-08T10:00:00Z', closed_at: '2026-12-08T12:00:00Z' },
      { id: 'g2', table_id: 't2', status: 'closed', started_at: '2026-12-08T11:00:00Z', closed_at: '2026-12-08T12:00:00Z' },
      { id: 'g3', table_id: 't2', status: 'closed', started_at: '2026-12-08T09:00:00Z', closed_at: null },
    ];
    rows.commander_waitlist = [
      { id: 'w1', player_name: 'Alice', seated_at: '2026-12-08T10:05:00Z' },
      { id: 'w2', player_name: 'Bob', seated_at: '2026-12-08T10:06:00Z' },
    ];
    rows.commander_table_sessions = [
      { id: 's1', table_number: 1, member_id: 'm1', player_name: 'alice', started_at: '2026-12-08T10:10:00Z', ended_at: '2026-12-08T11:10:00Z' },
    ];
    const m = await computePeriodMetrics({ from: (t) => q(t) }, 7, '2026-12-08T06:00:00Z', '2026-12-08T13:00:00Z');
    expect(m.table_hours).toBe(3);
    expect(m.cash_players).toBe(2);
    expect(m.seat_hours).toBe(1);
  });
});

describe('one wait estimate on every screen (2026-12-08)', () => {
  it('withLiveWaits numbers each game+stakes line by list order and uses the room pace', async () => {
    const { withLiveWaits, groupWaitMinutes, averageWaitMinutes } = await import('../../src/lib/commander/waitEstimate');
    const rows = [
      { id: 'a', status: 'waiting', game_type: 'NLH', stakes: '$1/$2' },
      { id: 'b', status: 'called', game_type: 'NLH', stakes: '1/2' },
      { id: 'c', status: 'waiting', game_type: 'NLH', stakes: '1 / 2' },
      { id: 'd', status: 'waiting', game_type: 'PLO', stakes: '1/2' },
    ];
    const chain = { select() { return chain; }, eq() { return chain; }, gte() { return chain; }, order() { return chain; }, limit() { return chain; }, ilike() { return chain; }, then(r) { return Promise.resolve({ data: [], error: null }).then(r); } };
    const supabase = { from: () => chain };
    const out = await withLiveWaits(supabase, 'venue-live-wait-test', rows);
    expect(out.map((r) => r.place_in_line)).toEqual([1, undefined, 2, 1]);
    expect(out[0].live_wait_minutes).toBeGreaterThan(0);
    expect(out[2].live_wait_minutes).toBeGreaterThan(out[0].live_wait_minutes);
    expect(averageWaitMinutes([{ live_wait_minutes: 30 }, { live_wait_minutes: 60 }, {}])).toBe(45);
    expect(averageWaitMinutes([{}])).toBeNull();
    expect(groupWaitMinutes(out.slice(0, 3))).toBe(out[2].live_wait_minutes);
  });

  it('no screen multiplies a waiting count by a fixed per-player minute figure', () => {
    const tv = read('pages/commander/displays/waitlist.js');
    expect(tv).not.toMatch(/estWaitMinutesPerPlayer/);
    expect(tv).toMatch(/groupWaitMinutes\(/);
    const desk = read('src/components/commander/waitlist/DeskPowerPanel.jsx');
    expect(desk).toMatch(/live_wait_minutes/);
    const list = read('pages/api/waitlist/index.js');
    expect(list).toMatch(/withLiveWaits\(getSupabase\(\), venue_id, activeRows\)/);
  });
});

describe('no em dash in product copy (2026-12-08)', () => {
  // Owner rule: product copy never carries an em dash. 109 had crept into
  // toasts, banners, tickers and titles because nothing checked; this does.
  const walk = (dir) => readdirSync(join(ROOT, dir)).flatMap((n) => {
    const p = `${dir}/${n}`;
    return statSync(join(ROOT, p)).isDirectory() ? walk(p) : (/\.(jsx?|tsx?)$/.test(n) ? [p] : []);
  });
  const inComment = (line, i) => {
    const s = line.trimStart();
    if (/^(\/\/|\*|\/\*|\{\/\*)/.test(s)) return true;
    let j = line.indexOf('//');
    while (j !== -1 && j < i) {
      if (line[j - 1] !== ':') return true;
      j = line.indexOf('//', j + 2);
    }
    return false;
  };
  it('pages/commander and src/components/commander render none', () => {
    const hits = [];
    for (const f of [...walk('pages/commander'), ...walk('src/components/commander')]) {
      read(f).split('\n').forEach((line, n) => {
        const i = line.indexOf('—');
        if (i !== -1 && !inComment(line, i)) hits.push(`${f}:${n + 1}`);
      });
    }
    expect(hits).toEqual([]);
  });
  it('the staff translation table carries none', () => {
    expect(read('src/lib/commander/i18n/staff-es.json')).not.toMatch(/—/);
  });
});
