/**
 * Phase 7 Lane B Forensic Root-Cause & Regression Law Suite (P7-07 .. P7-12, P7-24)
 *
 * Locks:
 *  - P7-07: Bump-Screen KDS top-level table/seat persistence, user_id -> member_id bridge,
 *           cross-table / same-table / unseated table-break reroute badges, and KDS rendering.
 *  - P7-08: Brush Desk & Open Game WebPush-first seat-call unification ([id]/call.js),
 *           manual force_manual SMS Backup override (process-failover.js & desk.js),
 *           and status/[id].js automatic ack-call POST.
 *  - P7-09: TBLPRES1 At-Seat QR commander_table_transfer_requests wired into
 *           TableChangeBoardPanel, TableChangeDrawer, and Floor map screen.
 *  - P7-10: rerouteOpenServiceRequestsOnSeatMove wired across all 7 cash seat-vacate /
 *           game-close / waitlist-seat routes + table-break-solver.js.
 *  - P7-11: KioskTournamentPanel mounted in kiosk.js with device/staff credential headers,
 *           interest-pools propose/join aliases + open-game.js Player Game-Starter Pools,
 *           ShiftHandoverPanel in shift-handoff.js, BB-Fair Table-Break Solver in tables.js,
 *           and No-Show Cascade Pager in waitlist/desk.js.
 *  - P7-12: Semantic <main> landmarks on all 7 Domain 2 standalone pages (never on role="button")
 *           and 100% Spanish coverage across Lane B + Domain 2 surfaces in docs/phase7-es-lane-b.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import {
  rerouteOpenServiceRequestsOnSeatMove,
  extractServiceRequestRerouteBadge,
} from '../../src/lib/commander/serviceRequestReroute';
import { rerouteServiceRequestsForSeatMoves } from '../../pages/api/floor/table-break-solver';
import { missingSpanish } from '../../scripts/staff-spanish-coverage.mjs';

const ROOT = path.resolve(__dirname, '../..');

function readRepoFile(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function walkJsFiles(relDir) {
  const full = path.join(ROOT, relDir);
  if (!fs.existsSync(full)) return [];
  return fs
    .readdirSync(full, { recursive: true })
    .map((entry) => `${relDir}/${entry}`.replaceAll('\\', '/'))
    .filter((file) => /\.jsx?$/.test(file))
    .sort();
}

function buildMockServiceRequestSupabase(initialRows = []) {
  const rows = initialRows.map((row) => structuredClone(row));
  const updates = [];

  return {
    rows,
    updates,
    from(table) {
      expect(table).toBe('commander_service_requests');
      const state = {
        mode: 'select',
        patch: null,
        eqFilters: {},
        inFilters: {},
      };

      const builder = {
        select() {
          if (state.mode !== 'update') state.mode = 'select';
          return builder;
        },
        update(patch) {
          state.mode = 'update';
          state.patch = patch;
          return builder;
        },
        eq(col, val) {
          state.eqFilters[col] = val;
          return builder;
        },
        in(col, vals) {
          state.inFilters[col] = vals;
          return builder;
        },
        order() {
          return builder;
        },
        limit() {
          return Promise.resolve(execute());
        },
        then(resolve, reject) {
          return Promise.resolve(execute()).then(resolve, reject);
        },
      };

      function matches(row) {
        for (const [col, val] of Object.entries(state.eqFilters)) {
          if (String(row[col]) !== String(val)) return false;
        }
        for (const [col, vals] of Object.entries(state.inFilters)) {
          if (!vals.map(String).includes(String(row[col]))) return false;
        }
        return true;
      }

      function execute() {
        const matched = rows.filter(matches);
        if (state.mode === 'update') {
          for (const r of matched) {
            Object.assign(r, structuredClone(state.patch));
            updates.push({ id: r.id, patch: structuredClone(state.patch) });
          }
          return { data: matched, error: null };
        }
        return { data: matched, error: null };
      }

      return builder;
    },
  };
}

describe('P7-07: Bump-Screen KDS top-level coordinates, user->member bridge & reroute badges', () => {
  it('persists top-level table_number and seat_number in services/request.js and services/index.js', () => {
    const requestSrc = readRepoFile('pages/api/services/request.js');
    const indexSrc = readRepoFile('pages/api/services/index.js');

    expect(requestSrc).toMatch(/\.insert\(\{[\s\S]*?table_number:\s*cleanTableNumber[\s\S]*?seat_number:\s*cleanSeatNumber/);
    expect(indexSrc).toMatch(/\.insert\(\{[\s\S]*?table_number:\s*cleanTableNumber[\s\S]*?seat_number:\s*cleanSeatNumber/);
  });

  it('reroutes tickets stored only in top-level table_number/seat_number and mirrors top-level patch columns', async () => {
    const sb = buildMockServiceRequestSupabase([
      {
        id: 'req-top-1',
        venue_id: 1996,
        player_id: 'user-11',
        member_id: 'mem-11',
        request_type: 'food',
        status: 'pending',
        table_number: 3,
        seat_number: 2,
        rerouted_from_table: null,
        rerouted_at: null,
        details: { item: 'Club Sandwich' },
        notes: 'No Mayo',
      },
    ]);

    const res = await rerouteOpenServiceRequestsOnSeatMove(sb, {
      venueId: 1996,
      moves: [
        {
          fromTableNumber: 3,
          fromSeatNumber: 2,
          toTableNumber: 8,
          toSeatNumber: 6,
          playerId: 'user-11',
          memberId: 'mem-11',
        },
      ],
      reason: 'table_transfer',
    });

    expect(res.ok).toBe(true);
    expect(res.rerouted).toBe(1);
    expect(res.updatedIds).toEqual(['req-top-1']);
    expect(sb.updates).toHaveLength(1);
    expect(sb.updates[0].patch.table_number).toBe(8);
    expect(sb.updates[0].patch.seat_number).toBe(6);
    expect(sb.updates[0].patch.rerouted_from_table).toBe(3);
    expect(typeof sb.updates[0].patch.rerouted_at).toBe('string');
    expect(extractServiceRequestRerouteBadge(sb.rows[0])).toBe('Moved T3 S2 To T8 S6');
  });

  it('handles same-table seat moves, unseated table breaks, and re-seating onto a new table', async () => {
    const sb = buildMockServiceRequestSupabase([
      {
        id: 'req-same-1',
        venue_id: 1996,
        status: 'preparing',
        table_number: 5,
        seat_number: 1,
        details: { table_number: 5, seat_number: 1, member_id: 'mem-22' },
        notes: '',
      },
    ]);

    // 1. Same-table seat move (T5 S1 -> T5 S7)
    const sameRes = await rerouteOpenServiceRequestsOnSeatMove(sb, {
      venueId: 1996,
      moves: [
        {
          fromTableNumber: 5,
          fromSeatNumber: 1,
          toTableNumber: 5,
          toSeatNumber: 7,
          memberId: 'mem-22',
        },
      ],
      reason: 'seat_move',
    });
    expect(sameRes.rerouted).toBe(1);
    expect(extractServiceRequestRerouteBadge(sb.rows[0])).toBe('Moved T5 S1 To T5 S7');

    // 2. Unseat / table break (T5 S7 -> null)
    const unseatRes = await rerouteOpenServiceRequestsOnSeatMove(sb, {
      venueId: 1996,
      moves: [
        {
          fromTableNumber: 5,
          fromSeatNumber: 7,
          toTableNumber: null,
          toSeatNumber: null,
          memberId: 'mem-22',
        },
      ],
      reason: 'cash_game_closed',
    });
    expect(unseatRes.rerouted).toBe(1);
    expect(sb.rows[0].table_number).toBeNull();
    expect(sb.rows[0].seat_number).toBeNull();
    expect(sb.rows[0].details.unseated).toBe(true);
    expect(extractServiceRequestRerouteBadge(sb.rows[0])).toBe('Table Broke From T5 S7 (Unseated)');

    // 3. Re-seat from waitlist onto Table 10 Seat 4 (fromTableNumber: null -> T10 S4)
    const reseatRes = await rerouteOpenServiceRequestsOnSeatMove(sb, {
      venueId: 1996,
      moves: [
        {
          fromTableNumber: null,
          fromSeatNumber: null,
          toTableNumber: 10,
          toSeatNumber: 4,
          memberId: 'mem-22',
        },
      ],
      reason: 'waitlist_seated',
    });
    expect(reseatRes.rerouted).toBe(1);
    expect(sb.rows[0].table_number).toBe(10);
    expect(sb.rows[0].seat_number).toBe(4);
    expect(sb.rows[0].details.unseated).toBe(false);
    expect(extractServiceRequestRerouteBadge(sb.rows[0])).toBe('Moved T5 S7 To T10 S4');
  });

  it('bridges commander_members.user_id -> member_id in services/kds.js and renders unseated + reroute_label in commander/kds.js', () => {
    const kdsApiSrc = readRepoFile('pages/api/services/kds.js');
    const kdsUiSrc = readRepoFile('pages/commander/kds.js');

    expect(kdsApiSrc).toContain("from('commander_members')");
    expect(kdsApiSrc).toContain(".in('user_id', playerIds)");
    expect(kdsApiSrc).toContain('Boolean(details.unseated)');
    expect(kdsApiSrc).toContain('extractServiceRequestRerouteBadge(');
    expect(kdsApiSrc).toContain('reroute_label: rerouteLabel || null');
    expect(kdsApiSrc).toContain('unseated: isUnseated');

    expect(kdsUiSrc).toContain("'Unseated (Table Broke)'");
    expect(kdsUiSrc).toContain('ticket.reroute_label');
    expect(kdsUiSrc).not.toMatch(/[\u2013\u2014]/);
  });
});

describe('P7-08: Waitlist WebPush-First Seat-Call Unification & Manual SMS Backup Override', () => {
  it('wires deliverSeatCallWebPushFirst + dispatchWalletPassLiveNotifications and clears stale ack timestamps in waitlist/[id]/call.js', () => {
    const src = readRepoFile('pages/api/waitlist/[id]/call.js');
    expect(src).toContain('deliverSeatCallWebPushFirst');
    expect(src).toContain('dispatchWalletPassLiveNotifications');
    expect(src).toContain('webpush_ack_at: null');
    expect(src).toContain('sms_failover_due_at: null');
    expect(src).toContain('sms_failover_sent_at: null');
    expect(src).toContain('recordSeatSms(');
    expect(src).toContain('sendWebPushToPlayer');
  });

  it('supports waitlist_id + force_manual immediate SMS override in waitlist/process-failover.js', () => {
    const failoverSrc = readRepoFile('pages/api/waitlist/process-failover.js');
    expect(failoverSrc).toContain('force_manual === true');
    expect(failoverSrc).toContain('waitlist_id');
    expect(failoverSrc).toContain('if (!forceManual)');
    expect(failoverSrc).toContain("lte('sms_failover_due_at', nowIso)");
  });

  it('passes waitlist_id + force_manual from desk.js and gates Awaiting Push Ack on active deferral', () => {
    const deskSrc = readRepoFile('pages/commander/waitlist/desk.js');
    const statusSrc = readRepoFile('pages/commander/waitlist/status/[id].js');

    expect(deskSrc).toContain('waitlist_id: entry.id');
    expect(deskSrc).toContain('force_manual: true');
    expect(deskSrc).toContain('Boolean(entry.sms_failover_due_at)');

    expect(statusSrc).toContain("'/api/commander/waitlist/ack-call'");
    expect(statusSrc).toContain('Bearer ${token}');
    expect(statusSrc).toContain('waitlist_id: id');
  });
});

describe('P7-09: At-Seat QR commander_table_transfer_requests wired into Brush Desk & Floor', () => {
  it('wires GET and PATCH /api/commander/waitlist/table-transfer into TableChangeBoardPanel, TableChangeDrawer, and floor.js', () => {
    const boardSrc = readRepoFile('src/components/commander/waitlist/TableChangeBoardPanel.jsx');
    const drawerSrc = readRepoFile('src/components/commander/waitlist/TableChangeDrawer.jsx');
    const floorSrc = readRepoFile('pages/commander/floor.js');

    for (const src of [boardSrc, drawerSrc]) {
      expect(src).toContain('/api/commander/waitlist/table-transfer?venue_id=');
      expect(src).toContain("'/api/commander/waitlist/table-transfer'");
      expect(src).toContain("method: 'PATCH'");
      expect(src).not.toMatch(/[\u2013\u2014]/);
    }
    expect(boardSrc).toContain('QR Verified');
    expect(drawerSrc).toContain('At-Seat QR');

    expect(floorSrc).toContain('TableChangeBoardPanel');
    expect(floorSrc).toContain('/api/commander/waitlist/table-transfer?venue_id=');
    expect(floorSrc).toContain('floor-toggle-table-transfers');
  });
});

describe('P7-10: Cash Unseat / Game Close / Waitlist Seat / Table-Break Solver Service Reroutes', () => {
  const REQUIRED_REROUTE_ROUTES = [
    'pages/api/dealer/player-unseat.js',
    'pages/api/dealer/sessions/[id]/end.js',
    'pages/api/floor/seat-hold-action.js',
    'pages/api/dealer/end-game.js',
    'pages/api/games/[id].js',
    'pages/api/floor/stale-session-quarantine.js',
    'pages/api/waitlist/[id]/seat.js',
    'pages/api/floor/table-break-solver.js',
  ];

  it.each(REQUIRED_REROUTE_ROUTES)('wires rerouteOpenServiceRequestsOnSeatMove in %s', (routePath) => {
    const src = readRepoFile(routePath);
    expect(src).toContain('rerouteOpenServiceRequestsOnSeatMove');
  });

  it('delegates table-break-solver rerouteServiceRequestsForSeatMoves to canonical rerouteOpenServiceRequestsOnSeatMove', async () => {
    const sb = buildMockServiceRequestSupabase([
      {
        id: 'solver-ticket-1',
        venue_id: 1996,
        status: 'pending',
        table_number: 6,
        seat_number: 3,
        details: { table_number: 6, seat_number: 3 },
        notes: '',
      },
    ]);

    const rerouted = await rerouteServiceRequestsForSeatMoves(sb, {
      venueId: 1996,
      moves: [{ from_table: 6, from_seat: 3, to_table: 2, to_seat: 8, player_name: 'Alex' }],
      reason: 'bb_fair_table_break',
    });

    expect(rerouted).toEqual([{ id: 'solver-ticket-1' }]);
    expect(sb.rows[0].table_number).toBe(2);
    expect(sb.rows[0].seat_number).toBe(8);
    expect(sb.rows[0].rerouted_from_table).toBe(6);
  });
});

describe('P7-11: Kiosk Tournaments, Interest Pools, ShiftHandoverPanel, BB-Fair Solver & Cascade Pager', () => {
  it('mounts KioskTournamentPanel on staff-supervised TD Register (keeping unattended kiosk.js free of money registration per Wave W) and forwards x-device-credential / x-staff-session headers', () => {
    const tdRegSrc = readRepoFile('pages/commander/td/[tournamentId]/register.js');
    const kioskSrc = readRepoFile('pages/commander/kiosk.js');
    const panelSrc = readRepoFile('src/components/commander/kiosk/KioskTournamentPanel.jsx');

    expect(kioskSrc).not.toContain('KioskTournamentPanel');
    expect(tdRegSrc).toContain("import('../../../../src/components/commander/kiosk/KioskTournamentPanel')");
    expect(tdRegSrc).toContain('staffHeader={getStaffSession()}');

    expect(panelSrc).toContain('DEVICE_CREDENTIAL_HEADER');
    expect(panelSrc).toContain("'x-staff-session'");
    expect(panelSrc).toContain('headers: requestHeaders');
    expect(panelSrc).toContain("headers: { 'Content-Type': 'application/json', ...requestHeaders }");
  });

  it('accepts propose/join aliases in games/interest-pools.js and wires Player Game-Starter Pools in open-game.js', () => {
    const apiSrc = readRepoFile('pages/api/games/interest-pools.js');
    const uiSrc = readRepoFile('pages/commander/open-game.js');

    expect(apiSrc).toMatch(/rawAction\s*===\s*'propose'\s*\?\s*'create_pool'/);
    expect(apiSrc).toMatch(/rawAction\s*===\s*'join'\s*\?\s*'commit'/);

    expect(uiSrc).toContain('Player Game-Starter Pools');
    expect(uiSrc).toContain('/api/commander/games/interest-pools?venue_id=');
    expect(uiSrc).toContain("action: 'launch_table'");
  });

  it('mounts ShiftHandoverPanel in shift-handoff.js, BB-Fair Table-Break Solver in tables.js, and No-Show Cascade Pager in waitlist/desk.js', () => {
    const handoffSrc = readRepoFile('pages/commander/shift-handoff.js');
    const tablesSrc = readRepoFile('pages/commander/tables.js');
    const solverDrawerSrc = readRepoFile('src/components/commander/tables/TableBalanceAdvisorDrawer.jsx');
    const deskSrc = readRepoFile('pages/commander/waitlist/desk.js');

    expect(handoffSrc).toContain("import('../../src/components/commander/floor/ShiftHandoverPanel')");
    expect(handoffSrc).toContain('<ShiftHandoverPanel');

    expect(tablesSrc).toContain('BB-Fair Table-Break Solver');
    expect(tablesSrc).toContain("'/api/commander/floor/table-break-solver'");
    expect(solverDrawerSrc).toContain('BB-Fair Table-Break Solver');
    expect(solverDrawerSrc).toContain("'/api/commander/floor/table-break-solver'");
    expect(solverDrawerSrc).toContain('id="cash-table-balance-advisor-drawer"');

    expect(deskSrc).toContain('No-Show Cascade Pager');
    expect(deskSrc).toContain("'/api/commander/waitlist/cascade-pager'");
  });
});

describe('P7-12: Semantic <main> Landmarks & Domain 2 Spanish Dictionary (docs/phase7-es-lane-b.json)', () => {
  const DOMAIN2_STANDALONE_PAGES = [
    'pages/commander/waitlist/desk.js',
    'pages/commander/dealer/[tableNumber].js',
    'pages/commander/tablet/[tableNumber].js',
    'pages/commander/player/[tableNumber].js',
    'pages/commander/lobby.js',
    'pages/commander/waitlist/status/[id].js',
    'pages/commander/check-in/[code].js',
  ];

  it.each(DOMAIN2_STANDALONE_PAGES)('renders semantic <main> landmark (never on role="button") in %s', (pagePath) => {
    const src = readRepoFile(pagePath);
    expect(src).toMatch(/<main[\s>]/);
    expect(src).toContain('</main>');
    // Ensure <main ...> never carries role="button"
    const mainOpenTags = src.match(/<main\b[^>]*>/g) || [];
    expect(mainOpenTags.length).toBeGreaterThan(0);
    for (const tag of mainOpenTags) {
      expect(tag).not.toMatch(/role\s*=\s*["'{][^"'}]*button/);
    }
  });

  it('validates docs/phase7-es-lane-b.json invariants and achieves 0 missing Spanish strings across Lane B & Domain 2', () => {
    const staffEs = JSON.parse(readRepoFile('src/lib/commander/i18n/staff-es.json'));
    const laneBEs = JSON.parse(readRepoFile('docs/phase7-es-lane-b.json'));

    const entries = Object.entries(laneBEs);
    expect(entries.length).toBeGreaterThan(100);

    const placeholdersOf = (str) => (String(str).match(/\{\{\w+\}\}/g) || []).sort().join(',');

    for (const [k, v] of entries) {
      expect(typeof v, `value type for ${k}`).toBe('string');
      expect(v.trim().length, `non-empty value for ${k}`).toBeGreaterThan(0);
      expect(v, `v !== k for ${k}`).not.toBe(k);
      expect(v, `no < or > in ${k}`).not.toMatch(/[<>]/);
      expect(v, `no en/em dash in ${k}`).not.toMatch(/[\u2013\u2014]/);
      expect(placeholdersOf(v), `matching placeholders for ${k}`).toBe(placeholdersOf(k));
    }

    const domain2ComponentDirs = [
      'floor',
      'tables',
      'waitlist',
      'dealers',
      'tablets',
      'tablet',
      'print',
      'time',
      'staff',
      'kiosk',
      'mustmove',
      'ops',
      'games',
    ];

    const targetFiles = new Set([
      'pages/commander/dealer/[tableNumber].js',
      'pages/commander/must-move.js',
      'pages/commander/tablet/[tableNumber].js',
      'pages/commander/dealer-portal.js',
      'pages/commander/switchover.js',
      'pages/commander/floor-calls.js',
      'pages/commander/open-game.js',
      'pages/commander/floor.js',
      'pages/commander/table-assignments.js',
      'pages/commander/kds.js',
      'pages/commander/tables.js',
      'pages/commander/kiosk.js',
      'pages/commander/shift-handoff.js',
      'pages/commander/waitlist/desk.js',
      'src/components/commander/FloorRequestsPanel.jsx',
    ]);

    for (const dir of domain2ComponentDirs) {
      for (const file of walkJsFiles(`src/components/commander/${dir}`)) {
        targetFiles.add(file);
      }
    }

    const existingTargets = [...targetFiles].filter((f) => fs.existsSync(path.join(ROOT, f)));
    const mergedDict = { ...staffEs, ...laneBEs };
    const missing = missingSpanish(mergedDict, existingTargets);
    expect(missing.map((m) => `${m.file}:${m.line} ${m.text}`)).toEqual([]);
  });
});
