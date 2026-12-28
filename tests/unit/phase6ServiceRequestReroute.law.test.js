/**
 * PHASE 6 LANE A LAW TESTS (2026-12-28)
 *
 * Covers:
 *  - P6-01: Open food/drink/service requests automatically follow cash &
 *    tournament seat moves and table breaks (`serviceRequestReroute.js`,
 *    `ServiceRequestsDispatchPanel.jsx`, `service-queue.js`, and all cash +
 *    tournament seat-move/break routes).
 *  - Schema-manifest verification (`commander-schema-manifest.json` ->
 *    `commander_service_requests`).
 *  - Spanish i18n dictionary validation (`docs/phase6-es-lane-a.json`).
 *  - P6-04: Cold-boot First-Load JS dynamic import cuts (`td/[tournamentId]/clock.js`,
 *    `kiosk.js`, `tournaments/[id]/clock-display.js`, `members.js`).
 */
// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  rerouteOpenServiceRequestsOnSeatMove,
  extractServiceRequestRerouteBadge,
  formatServiceRerouteLabel,
  OPEN_SERVICE_REQUEST_STATUSES,
} from '../../src/lib/commander/serviceRequestReroute';

const ROOT = join(__dirname, '..', '..');
const readRepo = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const commanderFetchMock = vi.fn();
vi.mock('../../src/lib/commander/commanderFetch', () => ({
  commanderFetch: (...args) => commanderFetchMock(...args),
}));

import ServiceRequestsDispatchPanel from '../../src/components/commander/floor/ServiceRequestsDispatchPanel';

/**
 * Lightweight in-memory Supabase table harness for `commander_service_requests`
 * supporting `.select().eq().in().order().limit()` and `.update().eq().eq().in()`.
 */
function createServiceRequestDb(initialRows = [], { selectError = null, updateError = null } = {}) {
  const rows = initialRows.map((r) => ({
    ...r,
    details: r.details && typeof r.details === 'object' ? JSON.parse(JSON.stringify(r.details)) : r.details,
  }));
  const writes = [];

  const supabase = {
    rows,
    writes,
    from(table) {
      expect(table).toBe('commander_service_requests');
      let mode = 'select';
      let updatePayload = null;
      const filters = [];

      const applyFilters = (list) =>
        list.filter((row) =>
          filters.every((fn) => fn(row))
        );

      const builder = {
        select() {
          if (mode !== 'update') mode = 'select';
          return builder;
        },
        update(patch) {
          mode = 'update';
          updatePayload = patch;
          return builder;
        },
        eq(col, val) {
          filters.push((r) => String(r[col]) === String(val));
          return builder;
        },
        in(col, vals) {
          const set = new Set((vals || []).map(String));
          filters.push((r) => set.has(String(r[col])));
          return builder;
        },
        order() {
          return builder;
        },
        limit() {
          return builder;
        },
        maybeSingle() {
          return builder.then((res) => ({
            data: Array.isArray(res.data) ? res.data[0] || null : res.data,
            error: res.error,
          }));
        },
        then(resolve, reject) {
          if (mode === 'select') {
            if (selectError) {
              return Promise.resolve({ data: null, error: selectError }).then(resolve, reject);
            }
            return Promise.resolve({ data: applyFilters(rows), error: null }).then(resolve, reject);
          }
          if (updateError) {
            return Promise.resolve({ data: null, error: updateError }).then(resolve, reject);
          }
          const matched = applyFilters(rows);
          for (const target of matched) {
            Object.assign(target, updatePayload);
            writes.push({ id: target.id, patch: updatePayload });
          }
          return Promise.resolve({ data: matched, error: null }).then(resolve, reject);
        },
      };
      return builder;
    },
  };

  return supabase;
}

describe('P6-01: Open Service Requests Follow Cash & Tournament Seat Moves and Table Breaks', () => {
  beforeEach(() => {
    commanderFetchMock.mockReset();
  });

  it('reroutes open KDS requests on a cash single seat move (T4 S7 -> T1 S3), stamps provenance, clears stale game/seat FKs, and leaves completed/cancelled/delivered tickets untouched', async () => {
    const db = createServiceRequestDb([
      {
        id: 'req-open-drink',
        venue_id: 42,
        player_id: 'user-1',
        game_id: 'game-old',
        seat_id: 'seat-old',
        request_type: 'drink',
        status: 'pending',
        kds_status: 'queued',
        notes: '1x Iced Coffee',
        details: { table_number: 4, seat_number: 7, table_id: 'tbl-4', player_name: 'Alex' },
        created_at: '2026-12-28T15:00:00Z',
      },
      {
        id: 'req-open-food',
        venue_id: 42,
        player_id: null,
        game_id: null,
        seat_id: null,
        request_type: 'food',
        status: 'in_progress',
        kds_status: 'prepping',
        notes: 'Club Sandwich',
        details: { table_number: 4, seat_number: 7, source: 'table_tablet' },
        created_at: '2026-12-28T15:02:00Z',
      },
      {
        id: 'req-completed',
        venue_id: 42,
        player_id: 'user-1',
        request_type: 'drink',
        status: 'completed',
        kds_status: 'delivered',
        notes: 'Water',
        details: { table_number: 4, seat_number: 7 },
        created_at: '2026-12-28T14:30:00Z',
      },
      {
        id: 'req-cancelled',
        venue_id: 42,
        player_id: 'user-1',
        request_type: 'food',
        status: 'cancelled',
        kds_status: 'cancelled',
        notes: 'Fries',
        details: { table_number: 4, seat_number: 7 },
        created_at: '2026-12-28T14:40:00Z',
      },
      {
        id: 'req-kds-delivered-pending-close',
        venue_id: 42,
        player_id: 'user-1',
        request_type: 'food',
        status: 'in_progress',
        kds_status: 'delivered',
        notes: 'Already Delivered Tacos',
        details: { table_number: 4, seat_number: 7 },
        created_at: '2026-12-28T14:45:00Z',
      },
      {
        id: 'req-other-seat',
        venue_id: 42,
        player_id: 'user-9',
        request_type: 'drink',
        status: 'pending',
        kds_status: 'queued',
        notes: 'Green Tea',
        details: { table_number: 4, seat_number: 2 },
        created_at: '2026-12-28T15:01:00Z',
      },
    ]);

    const res = await rerouteOpenServiceRequestsOnSeatMove(db, {
      venueId: 42,
      moves: [{ fromTableNumber: 4, fromSeatNumber: 7, toTableNumber: 1, toSeatNumber: 3, playerId: 'user-1' }],
      reason: 'cash_move_seat',
    });

    expect(res).toEqual({
      ok: true,
      rerouted: 2,
      updatedIds: ['req-open-drink', 'req-open-food'],
    });

    const drink = db.rows.find((r) => r.id === 'req-open-drink');
    expect(drink.details.table_number).toBe(1);
    expect(drink.details.seat_number).toBe(3);
    expect(drink.details.table_id).toBeNull();
    expect(drink.details.rerouted).toBe(true);
    expect(drink.details.reroute_label).toBe('Moved T4 S7 To T1 S3');
    expect(drink.details.previous_table_number).toBe(4);
    expect(drink.details.previous_seat_number).toBe(7);
    expect(drink.details.reroute_history).toHaveLength(1);
    expect(drink.notes).toBe('1x Iced Coffee | Moved T4 S7 To T1 S3');
    expect(drink.game_id).toBeNull();
    expect(drink.seat_id).toBeNull();

    const food = db.rows.find((r) => r.id === 'req-open-food');
    expect(food.details.table_number).toBe(1);
    expect(food.details.seat_number).toBe(3);
    expect(extractServiceRequestRerouteBadge(food)).toBe('Moved T4 S7 To T1 S3');

    // Terminal & other-seat tickets remain completely untouched
    expect(db.rows.find((r) => r.id === 'req-completed').details.table_number).toBe(4);
    expect(db.rows.find((r) => r.id === 'req-cancelled').details.table_number).toBe(4);
    expect(db.rows.find((r) => r.id === 'req-kds-delivered-pending-close').details.table_number).toBe(4);
    expect(db.rows.find((r) => r.id === 'req-other-seat').details.seat_number).toBe(2);
  });

  it('reroutes multiple open KDS orders in batch during a tournament table break (T5 -> T1/T2), handles two-player swaps cleanly, and annotates unseated breaks without corrupting integer fields', async () => {
    const db = createServiceRequestDb([
      {
        id: 'brk-1',
        venue_id: 77,
        player_id: 'p1',
        request_type: 'food',
        status: 'acknowledged',
        kds_status: 'prepping',
        notes: 'Steak Bowl',
        details: { table_number: 5, seat_number: 1 },
        created_at: '2026-12-28T16:00:00Z',
      },
      {
        id: 'brk-2',
        venue_id: 77,
        player_id: 'p2',
        request_type: 'drink',
        status: 'ready',
        kds_status: 'ready',
        notes: 'Espresso',
        details: { table_number: 5, seat_number: 4 },
        created_at: '2026-12-28T16:01:00Z',
      },
      {
        id: 'brk-unseated',
        venue_id: 77,
        player_id: 'p3',
        request_type: 'food',
        status: 'pending',
        kds_status: 'queued',
        notes: 'Burger',
        details: { table_number: 5, seat_number: 9 },
        created_at: '2026-12-28T16:02:00Z',
      },
      {
        id: 'swap-a',
        venue_id: 77,
        player_id: 'pa',
        request_type: 'drink',
        status: 'pending',
        kds_status: 'queued',
        notes: 'Soda',
        details: { table_number: 1, seat_number: 2 },
        created_at: '2026-12-28T16:03:00Z',
      },
      {
        id: 'swap-b',
        venue_id: 77,
        player_id: 'pb',
        request_type: 'drink',
        status: 'pending',
        kds_status: 'queued',
        notes: 'Lemonade',
        details: { table_number: 2, seat_number: 6 },
        created_at: '2026-12-28T16:04:00Z',
      },
    ]);

    const breakRes = await rerouteOpenServiceRequestsOnSeatMove(db, {
      venueId: 77,
      moves: [
        { fromTableNumber: 5, fromSeatNumber: 1, toTableNumber: 1, toSeatNumber: 8, playerId: 'p1' },
        { fromTableNumber: 5, fromSeatNumber: 4, toTableNumber: 2, toSeatNumber: 3, playerId: 'p2' },
        { fromTableNumber: 5, fromSeatNumber: 9, toTableNumber: null, toSeatNumber: null, playerId: 'p3' },
        { fromTableNumber: 1, fromSeatNumber: 2, toTableNumber: 2, toSeatNumber: 6, playerId: 'pa' },
        { fromTableNumber: 2, fromSeatNumber: 6, toTableNumber: 1, toSeatNumber: 2, playerId: 'pb' },
      ],
      reason: 'tournament_break_table',
    });

    expect(breakRes.ok).toBe(true);
    expect(breakRes.rerouted).toBe(5);

    expect(db.rows.find((r) => r.id === 'brk-1').details).toMatchObject({
      table_number: 1,
      seat_number: 8,
      reroute_label: 'Moved T5 S1 To T1 S8',
    });
    expect(db.rows.find((r) => r.id === 'brk-2').details).toMatchObject({
      table_number: 2,
      seat_number: 3,
      reroute_label: 'Moved T5 S4 To T2 S3',
    });

    const unseated = db.rows.find((r) => r.id === 'brk-unseated');
    expect(unseated.details).toMatchObject({
      table_number: null,
      seat_number: null,
      unseated: true,
      last_table_number: 5,
      last_seat_number: 9,
      reroute_label: 'Table Broke From T5 S9 (Unseated)',
    });
    expect(unseated.notes).toContain('Table Broke From T5 S9 (Unseated)');

    // Swap orders each hopped once without colliding
    expect(db.rows.find((r) => r.id === 'swap-a').details).toMatchObject({
      table_number: 2,
      seat_number: 6,
      reroute_label: 'Moved T1 S2 To T2 S6',
    });
    expect(db.rows.find((r) => r.id === 'swap-b').details).toMatchObject({
      table_number: 1,
      seat_number: 2,
      reroute_label: 'Moved T2 S6 To T1 S2',
    });
  });

  it('skips invalid/no-op moves idempotently and handles DB errors gracefully without throwing', async () => {
    const db = createServiceRequestDb([
      {
        id: 'req-1',
        venue_id: 10,
        request_type: 'drink',
        status: 'pending',
        details: { table_number: 3, seat_number: 5 },
      },
    ]);

    // No-op & invalid moves make zero DB writes
    const noop = await rerouteOpenServiceRequestsOnSeatMove(db, {
      venueId: 10,
      moves: [
        { fromTableNumber: 3, fromSeatNumber: 5, toTableNumber: 3, toSeatNumber: 5 },
        { fromTableNumber: null, fromSeatNumber: 2, toTableNumber: 1, toSeatNumber: 4 },
        { fromTableNumber: -1, fromSeatNumber: 2, toTableNumber: 1, toSeatNumber: 4 },
      ],
    });
    expect(noop).toEqual({ ok: true, rerouted: 0, updatedIds: [] });
    expect(db.writes).toHaveLength(0);

    const missingVenue = await rerouteOpenServiceRequestsOnSeatMove(db, {
      venueId: null,
      moves: [{ fromTableNumber: 3, fromSeatNumber: 5, toTableNumber: 1, toSeatNumber: 2 }],
    });
    expect(missingVenue).toEqual({ ok: true, rerouted: 0, updatedIds: [] });

    // Select failure does not throw
    const failingSelectDb = createServiceRequestDb([], {
      selectError: { code: '57014', message: 'statement timeout' },
    });
    const selRes = await rerouteOpenServiceRequestsOnSeatMove(failingSelectDb, {
      venueId: 10,
      moves: [{ fromTableNumber: 3, fromSeatNumber: 5, toTableNumber: 1, toSeatNumber: 2 }],
    });
    expect(selRes.ok).toBe(false);
    expect(selRes.rerouted).toBe(0);

    // Update failure does not throw
    const failingUpdateDb = createServiceRequestDb(
      [{ id: 'req-err', venue_id: 10, status: 'pending', details: { table_number: 3, seat_number: 5 } }],
      { updateError: { code: '40001', message: 'serialization failure' } }
    );
    const updRes = await rerouteOpenServiceRequestsOnSeatMove(failingUpdateDb, {
      venueId: 10,
      moves: [{ fromTableNumber: 3, fromSeatNumber: 5, toTableNumber: 1, toSeatNumber: 2 }],
    });
    expect(updRes.ok).toBe(false);
    expect(updRes.rerouted).toBe(0);
  });

  it('renders the Cobalt/Satin service-request-rerouted-badge on rerouted cards in ServiceRequestsDispatchPanel', async () => {
    commanderFetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        data: {
          requests: [
            {
              id: 'r-rerouted',
              request_type: 'drink',
              status: 'pending',
              created_at: new Date().toISOString(),
              notes: 'Iced Tea | Moved T4 S7 To T1 S3',
              details: {
                table_number: 1,
                seat_number: 3,
                rerouted: true,
                reroute_label: 'Moved T4 S7 To T1 S3',
              },
            },
            {
              id: 'r-normal',
              request_type: 'food',
              status: 'acknowledged',
              created_at: new Date().toISOString(),
              notes: 'Chicken Tenders',
              details: { table_number: 2, seat_number: 5 },
            },
          ],
        },
      }),
    });

    render(React.createElement(ServiceRequestsDispatchPanel, { venueId: 42 }));

    await waitFor(() => {
      expect(screen.getByTestId('service-request-rerouted-badge')).toBeTruthy();
    });
    const badges = screen.getAllByTestId('service-request-rerouted-badge');
    expect(badges).toHaveLength(1);
    expect(badges[0].textContent).toContain('Moved T4 S7 To T1 S3');
    expect(screen.getByText(/Table 1 • Seat 3/)).toBeTruthy();
    expect(formatServiceRerouteLabel({ fromTableNumber: 4, fromSeatNumber: 7, toTableNumber: 1, toSeatNumber: 3 })).toBe('Moved T4 S7 To T1 S3');
    expect(OPEN_SERVICE_REQUEST_STATUSES).toContain('pending');
  });
});

describe('P6-01 & P6-04 Source-Contract, Schema-Manifest, and Spanish i18n Laws', () => {
  it('wires rerouteOpenServiceRequestsOnSeatMove into every cash and tournament seat-move & table-break producer', () => {
    const requiredProducers = [
      // Cash seat-move & break producers
      'pages/api/waitlist/move-seat.js',
      'pages/api/floor/table-changes.js',
      'pages/api/waitlist/table-changes.js',
      'pages/api/waitlist/table-transfer.js',
      'pages/api/waitlist/seat.js',
      'pages/api/games/must-move-status.js',
      'pages/api/games/[id]/break.js',
      'pages/api/dealer/session-action.js',
      'pages/api/dealer/player-scan-in.js',
      // Tournament seat-move & break producers
      'pages/api/tournaments/[id]/move-player.js',
      'pages/api/tournaments/[id]/entries/[entryId]/seat.js',
      'pages/api/tournaments/[id]/balance-execute.js',
      'pages/api/tournaments/[id]/auto-balance-execute.js',
      'pages/api/tournaments/[id]/break-table.js',
      'pages/api/tournaments/[id]/auto-break.js',
      'src/lib/commander/tournamentAutoBreak.js',
      'pages/api/tournaments/[id]/final-table.js',
      'pages/api/tournaments/[id]/seat-conflicts.js',
      'pages/api/tournaments/[id]/resume-day.js',
      'pages/api/tournaments/[id]/combine-flights.js',
      'pages/api/tournaments/[id]/entries/[entryId]/restore.js',
      'pages/api/tournaments/[id]/entries/[entryId]/promote.js',
      'pages/api/tournaments/[id]/eliminate.js',
    ];

    for (const rel of requiredProducers) {
      const src = readRepo(rel);
      expect(src, `${rel} must import serviceRequestReroute`).toContain('serviceRequestReroute');
      expect(src, `${rel} must invoke rerouteOpenServiceRequestsOnSeatMove(`).toContain(
        'rerouteOpenServiceRequestsOnSeatMove('
      );
    }
  });

  it('references ONLY real columns present on commander_service_requests in commander-schema-manifest.json', () => {
    const manifest = JSON.parse(readRepo('scripts/ci/commander-schema-manifest.json'));
    const allowedCols = new Set(Object.keys(manifest.tables.commander_service_requests));
    const src = readRepo('src/lib/commander/serviceRequestReroute.js');

    // 1. Validate every column in SERVICE_REQUEST_SELECT_COLUMNS
    const selectMatch = src.match(/SERVICE_REQUEST_SELECT_COLUMNS\s*=\s*['"]([^'"]+)['"]/);
    expect(selectMatch).not.toBeNull();
    const selectedCols = selectMatch[1].split(',').map((c) => c.trim()).filter(Boolean);
    for (const col of selectedCols) {
      expect(allowedCols.has(col), `Select column "${col}" missing from commander_service_requests manifest`).toBe(true);
    }

    // 2. Validate every .eq('col', ...) and .in('col', ...) column
    for (const m of src.matchAll(/\.(?:eq|in)\(\s*['"]([^'"]+)['"]/g)) {
      const col = m[1];
      expect(allowedCols.has(col), `Filter column "${col}" missing from commander_service_requests manifest`).toBe(true);
    }

    // 3. Validate every top-level key written in `const patch = { ... }`
    const patchBlock = src.match(/const patch = \{([\s\S]*?)\};/);
    expect(patchBlock).not.toBeNull();
    for (const m of patchBlock[1].matchAll(/\b([a-z_]+)\s*:/g)) {
      const col = m[1];
      expect(allowedCols.has(col), `Update column "${col}" missing from commander_service_requests manifest`).toBe(true);
    }
  });

  it('enforces Spanish dictionary rules on docs/phase6-es-lane-a.json', () => {
    expect(existsSync(join(ROOT, 'docs/phase6-es-lane-a.json'))).toBe(true);
    const dict = JSON.parse(readRepo('docs/phase6-es-lane-a.json'));
    const entries = Object.entries(dict);
    expect(entries.length).toBeGreaterThan(0);

    for (const [en, es] of entries) {
      expect(typeof es).toBe('string');
      expect(es.trim().length).toBeGreaterThan(0);
      expect(es, `Spanish value must differ from English key: ${en}`).not.toBe(en);
      expect(en).not.toMatch(/[<>]/);
      expect(es).not.toMatch(/[<>]/);
      expect(en).not.toMatch(/[\u2013\u2014]/);
      expect(es).not.toMatch(/[\u2013\u2014]/);
      const enVars = (en.match(/\{\{[^}]+\}\}/g) || []).sort();
      const esVars = (es.match(/\{\{[^}]+\}\}/g) || []).sort();
      expect(esVars, `Placeholder mismatch for key: ${en}`).toEqual(enVars);
    }
  });

  it('enforces P6-04 cold-boot dynamic import splits on clock.js, kiosk.js, clock-display.js, and members.js', () => {
    const tdClock = readRepo('pages/commander/td/[tournamentId]/clock.js');
    expect(tdClock).not.toMatch(/^\s*import\s+.*from\s+['"][^'"]*receiptTemplates['"]/m);
    expect(tdClock).toContain("await import('../../../../src/lib/commander/receiptTemplates')");

    const kiosk = readRepo('pages/commander/kiosk.js');
    expect(kiosk).not.toMatch(/^\s*import\s+.*from\s+['"][^'"]*receiptTemplates['"]/m);
    expect(kiosk).toContain("await import('../../src/lib/commander/receiptTemplates')");

    const clockDisplay = readRepo('pages/commander/tournaments/[id]/clock-display.js');
    for (const deferredMod of [
      'icm-utils',
      'clockRehearsal',
      'blindSpeechStitcher',
      'announcementVoices',
      'offlineBlindAudio',
      'offlineAudioCache',
      'paScheduler',
      'paAnnouncer',
    ]) {
      expect(
        clockDisplay,
        `clock-display.js must not statically import ${deferredMod}`
      ).not.toMatch(new RegExp(`^\\s*import\\s+.*from\\s+['"][^'"]*${deferredMod}['"]`, 'm'));
      expect(
        clockDisplay,
        `clock-display.js must dynamically import ${deferredMod}`
      ).toContain(`import('../../../../src/lib/commander/${deferredMod}')`);
    }

    const members = readRepo('pages/commander/members.js');
    expect(members).not.toMatch(/^\s*import\s+ScanMemberModal\s+from/m);
    expect(members).toMatch(/const\s+ScanMemberModal\s*=\s*dynamic\(/);
    expect(members).toContain('{showScanModal && (');

    expect(existsSync(join(ROOT, 'docs/changelog/2026-12-28-phase6-cold-boot-cuts.md'))).toBe(true);
  });
});
