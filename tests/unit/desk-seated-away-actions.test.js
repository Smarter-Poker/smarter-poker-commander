import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { seatOnlyAwayUpdate, SEAT_ONLY_ACTIONS } from '../../pages/api/dealer/session-action.js';
import { seatOnlyPlayers } from '../../src/lib/commander/tableSeatMirror.js';

// QA wave 2 A6 (2026-12-07): Pause, Meal Break and Missed Blind answered 404
// "No Active Session" for every player seated from the waitlist desk. Their
// away state and missed blinds now live on commander_table_seats.

const NOW = '2026-12-07T20:00:00.000Z';

describe('seat-only away actions', () => {
  it('covers the four timer-style actions', () => {
    expect([...SEAT_ONLY_ACTIONS].sort()).toEqual(['meal_break', 'missed_blinds', 'pause', 'resume']);
  });
  it('pause marks the seat away from now', () => {
    expect(seatOnlyAwayUpdate({ away_status: null }, 'pause', NOW)).toEqual({ update: { away_status: 'paused', away_since: NOW } });
  });
  it('pause on a meal break asks to resume first', () => {
    expect(seatOnlyAwayUpdate({ away_status: 'meal_break', player_name: 'Ann' }, 'pause', NOW).error).toMatch(/Meal Break/);
  });
  it('meal break keeps the start of an existing pause', () => {
    const r = seatOnlyAwayUpdate({ away_status: 'paused', away_since: '2026-12-07T19:50:00.000Z' }, 'meal_break', NOW);
    expect(r.update).toEqual({ away_status: 'meal_break', away_since: '2026-12-07T19:50:00.000Z' });
  });
  it('resume clears the away state; resume when in play is a no-op', () => {
    expect(seatOnlyAwayUpdate({ away_status: 'paused' }, 'resume', NOW).update).toEqual({ away_status: null, away_since: null });
    expect(seatOnlyAwayUpdate({ away_status: null }, 'resume', NOW)).toEqual({ update: null, note: 'Already active' });
  });
  it('missed blind counts up', () => {
    expect(seatOnlyAwayUpdate({ missed_blinds: 2 }, 'missed_blinds', NOW).update).toEqual({ missed_blinds: 3 });
    expect(seatOnlyAwayUpdate({}, 'missed_blinds', NOW).update).toEqual({ missed_blinds: 1 });
  });
});

describe('tablets show the desk-seated away state', () => {
  it('maps away_status and missed_blinds onto the tablet player', () => {
    const [p] = seatOnlyPlayers([], [{ seat_number: 3, player_name: 'Ann', away_status: 'meal_break', away_since: NOW, missed_blinds: 2 }], 1);
    expect(p.session_status).toBe('meal_break');
    expect(p.paused_at).toBe(NOW);
    expect(p.missed_blinds).toBe(2);
    expect(p.is_untimed_seat).toBe(true);
  });
  it('a seat in play reads active', () => {
    const [p] = seatOnlyPlayers([], [{ seat_number: 3, player_name: 'Ann' }], 1);
    expect(p.session_status).toBe('active');
    expect(p.missed_blinds).toBe(0);
  });
});

describe('migration', () => {
  const sql = fs.readFileSync('supabase/migrations/20261207203800_table_seat_away_state.sql', 'utf8');
  it('is idempotent and clears the state when a seat is emptied', () => {
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS away_status/);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS missed_blinds integer NOT NULL DEFAULT 0/);
    expect(sql).toMatch(/DROP TRIGGER IF EXISTS trg_commander_table_seat_clears_away_state/);
    expect(sql).toMatch(/NEW\.status IS DISTINCT FROM 'occupied'/);
  });
});
