import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import { planTableBreak, describeBreakPlan, breakTableThenClose } from '../../src/lib/commander/breakTable.js';

// QA wave 2 A22 (2026-12-07): closing a cash table with players seated just
// dropped them. A break moves them to open seats in the same game, or to the
// top of its list, before the close.

describe('planTableBreak', () => {
  const players = [
    { seat_number: 4, player_name: 'Bob' },
    { seat_number: 1, player_name: 'Ann' },
    { seat_number: 7, player_name: 'Cy' },
  ];
  it('fills the destination with the most open seats first, lowest seat first', () => {
    const plan = planTableBreak(players, [
      { table_number: 2, game_id: 'g2', open_seats: [6, 3] },
      { table_number: 3, game_id: 'g3', open_seats: [9] },
    ]);
    expect(plan.moves).toEqual([
      { from_seat: 1, player_name: 'Ann', to_table: 2, to_seat: 3, game_id: 'g2' },
      { from_seat: 4, player_name: 'Bob', to_table: 2, to_seat: 6, game_id: 'g2' },
      { from_seat: 7, player_name: 'Cy', to_table: 3, to_seat: 9, game_id: 'g3' },
    ]);
    expect(plan.waitlist).toEqual([]);
  });
  it('sends players without a seat to the list in seat order', () => {
    const plan = planTableBreak(players, [{ table_number: 2, game_id: 'g2', open_seats: [5] }]);
    expect(plan.moves.map((m) => m.player_name)).toEqual(['Ann']);
    expect(plan.waitlist.map((w) => w.player_name)).toEqual(['Bob', 'Cy']);
  });
  it('describes the plan for the confirm dialog', () => {
    const text = describeBreakPlan({ game_type: 'nlh', stakes: '$1/$2', moves: [{ player_name: 'Ann', to_table: 2, to_seat: 3 }], waitlist: [{ player_name: 'Bob' }] });
    expect(text).toBe('Ann To Table 2 Seat 3; Bob To The Top Of The NLH $1/$2 List');
  });
});

describe('breakTableThenClose', () => {
  const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve({ success: true, data }) });
  it('breaks, then closes, when players are seated', async () => {
    const calls = [];
    const fetcher = vi.fn((url, init) => { calls.push(JSON.parse(init.body)); return ok({ moves: [{ player_name: 'Ann', to_table: 2, to_seat: 3 }], waitlist: [] }); });
    const close = vi.fn();
    let confirmed;
    await breakTableThenClose({ fetcher, gameId: 'g1', tableNumber: 1, confirm: (m, yes, o) => { confirmed = { m, o }; return yes(); }, close, onError: vi.fn(), closeConfirmMessage: 'Close?' });
    expect(confirmed.m).toMatch(/Break Table 1: Ann To Table 2 Seat 3/);
    expect(confirmed.o.confirmLabel).toBe('Break And Close');
    expect(calls).toEqual([{ dry_run: true }, {}]);
    expect(close).toHaveBeenCalledTimes(1);
  });
  it('an empty table just closes with the plain confirm', async () => {
    const close = vi.fn();
    let msg;
    await breakTableThenClose({ fetcher: () => ok({ moves: [], waitlist: [] }), gameId: 'g1', tableNumber: 1, confirm: (m, yes) => { msg = m; return yes(); }, close, onError: vi.fn(), closeConfirmMessage: 'Close Table 1?' });
    expect(msg).toBe('Close Table 1?');
    expect(close).toHaveBeenCalledTimes(1);
  });
});

describe('close paths use the break', () => {
  it('floor action sheet and tables page', () => {
    expect(fs.readFileSync('src/components/commander/tables/FloorTableActionSheet.jsx', 'utf8')).toMatch(/breakTableThenClose\(/);
    expect(fs.readFileSync('pages/commander/tables.js', 'utf8')).toMatch(/breakTableThenClose\(/);
  });
});
