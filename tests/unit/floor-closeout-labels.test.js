import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import {
  humanizeLabel, SEAT_STATES, SEAT_STATE_ORDER, seatAriaLabel,
  tableModeLabel, planBulkAssignment, describeBulkPlan,
  parseChangedTables, changedTablesNotice, tableUnavailableReason,
} from '../../src/lib/commander/floorLabels.js';

const read = p => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const titleCased = text => text.split(/\s+/).filter(Boolean).every(w => !/^[a-z]/.test(w));

// Floor closeout 2026-12-11: Held and Break seats shared a colour and a shape
// and were told apart only by a hover tooltip; bulk previews read
// "(inactive -> inactive)"; Open Game hid raw lowercase statuses in a fold.
describe('floor seat states', () => {
  it('gives every state its own shape and mark, so none relies on colour or hover', () => {
    const shapes = SEAT_STATE_ORDER.map(s => SEAT_STATES[s].shape);
    const marks = SEAT_STATE_ORDER.map(s => SEAT_STATES[s].mark);
    expect(new Set(shapes).size).toBe(SEAT_STATE_ORDER.length);
    expect(new Set(marks).size).toBe(SEAT_STATE_ORDER.length);
    expect(SEAT_STATES.Held.shape).not.toBe(SEAT_STATES.Break.shape);
    expect(SEAT_STATES.Held.mark).not.toBe(SEAT_STATES.Break.mark);
  });

  it('labels each seat in Title Case for screen readers', () => {
    expect(seatAriaLabel(3, 'Held')).toBe('Seat 3: Held');
    expect(seatAriaLabel(4, 'Break')).toBe('Seat 4: Break');
    expect(seatAriaLabel(5, 'nonsense')).toBe('Seat 5: Open');
    for (const s of SEAT_STATE_ORDER) expect(titleCased(SEAT_STATES[s].label)).toBe(true);
  });

  it('the Floor Map draws seats and a legend from the mapping, with no hover-only title', () => {
    const src = read('pages/commander/floor.js');
    expect(src).toContain('<SeatMark key={dot.seat} dot={dot} zoom={zoom} />');
    expect(src).toContain('SEAT_STATE_ORDER.map');
    expect(src).not.toMatch(/title=\{`Seat \$\{dot\.seat\}/);
    expect(src).not.toContain('Break / Held');
  });
});

describe('table mode labels and the bulk preview', () => {
  it('maps every mode to one Title Case label, with a readable fallback', () => {
    expect(tableModeLabel('inactive')).toBe('Inactive');
    expect(tableModeLabel(null)).toBe('Inactive');
    expect(tableModeLabel('cash')).toBe('Cash Game');
    expect(tableModeLabel('tournament')).toBe('Tournament');
    expect(tableModeLabel('sit_n_go')).toBe('Sit N Go');
    expect(humanizeLabel('out_of_service')).toBe('Out Of Service');
  });

  it('marks tables whose mode would not change and leaves them out of the changes', () => {
    const tables = [
      { id: 'a', table_number: 1, mode: 'inactive' },
      { id: 'b', table_number: 2, mode: 'cash' },
      { id: 'c', table_number: 3, mode: null },
    ];
    const plan = planBulkAssignment(tables, 'inactive');
    expect(plan.changes.map(c => c.table.id)).toEqual(['b']);
    expect(plan.unchanged.map(c => c.table.id)).toEqual(['a', 'c']);
    const text = describeBulkPlan(plan);
    expect(text).toBe('Apply 1 Change: Table 2 From Cash Game To Inactive. No Change, Already Inactive: Table 1, Table 3.');
    expect(text).not.toMatch(/inactive|\u2192|\u2014/);
  });

  it('treats a table already in the chosen tournament as unchanged and names tournaments', () => {
    const tournaments = [{ id: 't1', name: 'Main Event' }, { id: 't2', name: 'Turbo' }];
    const tables = [
      { id: 'a', table_number: 1, mode: 'tournament', tournament_id: 't1' },
      { id: 'b', table_number: 2, mode: 'tournament', tournament_id: 't2' },
    ];
    const plan = planBulkAssignment(tables, 'tournament', tournaments[0], tournaments);
    expect(describeBulkPlan(plan)).toBe('Apply 1 Change: Table 2 From Turbo To Main Event. No Change, Already Main Event: Table 1.');
  });
});

describe('changed-table rejection', () => {
  it('reads the table number from the floor transaction 409', () => {
    const json = { success: false, error: { code: 'FLOOR_OPERATION_REJECTED', message: 'Table 7 changed. Review the assignment again.' } };
    expect(parseChangedTables(json)).toEqual(['7']);
    expect(changedTablesNotice(['7'])).toBe('Table 7 Changed Since This Preview. Nothing Was Applied. Review The Updated Preview.');
  });

  it('collects every named table from per-table conflicts without duplicates', () => {
    const json = { success: false, error: 'Table 2 changed.', data: { conflicts: [
      { error: { message: 'Table 2 changed. Review the assignment again.' } },
      { error: { message: 'Table 12 changed. Review the assignment again.' } },
    ] } };
    expect(parseChangedTables(json)).toEqual(['2', '12']);
  });

  it('ignores other rejections', () => {
    expect(parseChangedTables({ error: { message: 'Table 4 has players or live sessions. Close them before bulk allocation.' } })).toEqual([]);
    expect(parseChangedTables(null)).toEqual([]);
    expect(changedTablesNotice([])).toBe('');
  });

  it('Table Assignments reloads the preview inside the dialog on a changed table', () => {
    const src = read('pages/commander/table-assignments.js');
    expect(src).toContain('parseChangedTables(json)');
    expect(src).toMatch(/reviewBulk\(mode, \{ tables: fresh\.tables/);
    expect(src).not.toContain("'inactive';\n    if (!target) return;");
  });
});

describe('open game unavailable reasons', () => {
  it('maps known statuses and Title Cases unknown ones', () => {
    expect(tableUnavailableReason({ id: 1, status: 'maintenance' })).toBe('Under Maintenance');
    expect(tableUnavailableReason({ id: 1, status: 'closed' })).toBe('Closed');
    expect(tableUnavailableReason({ id: 1, status: 'needs_new_felt' })).toBe('Needs New Felt');
    expect(tableUnavailableReason({ id: 1, status: 'available', tournament_id: 't' })).toBe('Assigned To A Tournament');
    expect(tableUnavailableReason({ id: 1, status: 'available' }, new Set([1]))).toBe('Already In Use');
    expect(tableUnavailableReason({ id: 1, status: 'available' })).toBeNull();
  });

  it('Open Game shows the reason beside each table instead of in a collapsed fold', () => {
    const src = read('pages/commander/open-game.js');
    expect(src).not.toContain('<summary className="cursor-pointer py-3">Unavailable Tables');
    expect(src).toContain('data-unavailable-table=""');
    expect(src).not.toMatch(/reason = t\.status;/);
  });
});

describe('table tools and small links', () => {
  it('links Dealer Rotation for the same table', () => {
    const src = read('src/components/commander/tables/TableToolLinks.jsx');
    expect(src).toContain("['Dealer Rotation', 'dealer-rotation']");
    expect(src).toContain('query: { tableId: table.id }');
  });

  it('Manage Must-Move is a client-side link and the move fallback is Title Case', () => {
    const tables = read('pages/commander/tables.js');
    // A plain click goes through the router the page already has; next/link would
    // push /commander/tables over its first-load budget.
    expect(tables).toMatch(/href="\/commander\/must-move"[\s\S]{0,600}router\.push\('\/commander\/must-move'\)/);
    expect(tables).not.toContain("from 'next/link'");
    expect(read('pages/commander/must-move.js')).not.toContain("|| 'player'");
  });
});
