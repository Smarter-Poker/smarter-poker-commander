/**
 * Rehearsal Mode (2026-12-13): the sample tournament simulator is
 * deterministic and walks through every moment a live clock reacts to.
 * src/lib/commander/clockRehearsalSim.js, ClockRehearsal.jsx.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  REHEARSAL_MOMENTS, REHEARSAL_PLACES_PAID, REHEARSAL_SPEEDS, REHEARSAL_STRUCTURE, REHEARSAL_TOTAL_SECONDS,
  advanceRehearsal, rehearsalBoardProps, simulateRehearsal,
} from '../../src/lib/commander/clockRehearsalSim';
import { CLOCK_SHOW_WHEN, clockShowWhen } from '../../src/lib/commander/clockLayout';

const at = id => REHEARSAL_MOMENTS.find(m => m.id === id).at;
// The same facts the board's Show When rules read: facts plus the board's own counts.
const rules = elapsed => {
  const state = simulateRehearsal(elapsed);
  const { facts, board } = rehearsalBoardProps(state, {}, Date.UTC(2026, 11, 13, 2));
  const data = { ...facts, playersRemaining: board.playersRemaining };
  return CLOCK_SHOW_WHEN.map(r => r.id).filter(id => id !== 'always' && clockShowWhen(id, data));
};

describe('rehearsal simulator', () => {
  it('is deterministic: the same second always gives the same moment', () => {
    for (const t of [0, 1, 599, 1200, 4321, 9999, 14000, REHEARSAL_TOTAL_SECONDS]) {
      expect(simulateRehearsal(t)).toEqual(simulateRehearsal(t));
      expect(JSON.stringify(rehearsalBoardProps(simulateRehearsal(t), {}, 5).board))
        .toBe(JSON.stringify(rehearsalBoardProps(simulateRehearsal(t), {}, 5).board));
    }
  });

  it('runs a whole 14 level event with two breaks, the second a color up', () => {
    expect(REHEARSAL_STRUCTURE.filter(r => !r.is_break)).toHaveLength(14);
    expect(REHEARSAL_STRUCTURE.filter(r => r.is_break).map(r => r.label)).toEqual(['Break', 'Color Up Break']);
    expect(REHEARSAL_TOTAL_SECONDS).toBe((14 * 20 + 2 * 15) * 60);
    expect(simulateRehearsal(REHEARSAL_TOTAL_SECONDS).finished).toBe(true);
    expect(simulateRehearsal(-50).elapsed).toBe(0);
    expect(simulateRehearsal(1e9).elapsed).toBe(REHEARSAL_TOTAL_SECONDS);
  });

  it('advances levels and counts each level down', () => {
    expect(simulateRehearsal(0)).toMatchObject({ levelNumber: 1, remainingSeconds: 1200, onBreak: false });
    expect(simulateRehearsal(1199)).toMatchObject({ levelNumber: 1, remainingSeconds: 1 });
    expect(simulateRehearsal(1200)).toMatchObject({ levelNumber: 2, remainingSeconds: 1200 });
    const levels = [];
    for (let t = 0; t < REHEARSAL_TOTAL_SECONDS; t += 60) levels.push(simulateRehearsal(t).levelNumber);
    expect(levels.every((l, i) => i === 0 || l >= levels[i - 1])).toBe(true);
    expect(Math.max(...levels)).toBe(14);
  });

  it('arrives at a break, closes late registration, reaches the bubble, the money and the final table', () => {
    expect(simulateRehearsal(at('break'))).toMatchObject({ onBreak: true, levelNumber: 4 });
    expect(rules(at('break'))).toEqual(expect.arrayContaining(['on_break', 'registration_open']));

    expect(simulateRehearsal(at('late_reg_closes')).lateRegOpen).toBe(true);
    expect(simulateRehearsal(at('late_reg_closes') + 30).lateRegOpen).toBe(false);
    expect(rules(at('late_reg_closes') + 30)).not.toContain('registration_open');

    expect(rules(at('color_up'))).toContain('before_color_up');

    const bubble = simulateRehearsal(at('bubble'));
    expect(bubble.players).toBe(REHEARSAL_PLACES_PAID + 1);
    expect(bubble.handForHand).toBe(true);
    expect(rules(at('bubble'))).toContain('near_bubble');
    expect(rules(at('bubble'))).not.toContain('in_money');
    expect(rehearsalBoardProps(bubble).board.status).toBe('HAND FOR HAND');

    expect(simulateRehearsal(at('in_money')).inMoney).toBe(true);
    expect(rules(at('in_money'))).toContain('in_money');
    expect(rules(at('in_money'))).not.toContain('near_bubble');

    expect(simulateRehearsal(at('final_table')).players).toBe(9);
    expect(rules(at('final_table'))).toEqual(expect.arrayContaining(['final_table', 'in_money']));
  });

  it('grows the field through late registration then only ever shrinks it', () => {
    const entries = [], players = [];
    for (let t = 0; t <= REHEARSAL_TOTAL_SECONDS; t += 30) {
      const s = simulateRehearsal(t);
      entries.push(s.entries);
      players.push(s.players);
      expect(s.players).toBeLessThanOrEqual(s.entries);
      expect(s.eliminated).toBe(s.entries - s.players);
    }
    expect(entries.every((e, i) => i === 0 || e >= entries[i - 1])).toBe(true);
    const closed = Math.ceil(at('late_reg_closes') / 30) + 1;
    expect(players.slice(closed).every((p, i, list) => i === 0 || p <= list[i - 1])).toBe(true);
    expect(players[players.length - 1]).toBe(2);
  });

  it('moments are in order and each jump lands where it says', () => {
    const times = REHEARSAL_MOMENTS.map(m => m.at);
    expect([...times].sort((a, b) => a - b)).toEqual(times);
    expect(REHEARSAL_MOMENTS.map(m => m.label)).toEqual(['Start', 'First Break', 'Late Registration Closes', 'Color Up', 'Bubble', 'In The Money', 'Final Table']);
  });

  it('plays at 1x, 10x and 60x and stops at the end', () => {
    expect(REHEARSAL_SPEEDS).toEqual([1, 10, 60]);
    expect(advanceRehearsal(0, 1000, 1)).toBe(1);
    expect(advanceRehearsal(0, 1000, 10)).toBe(10);
    expect(advanceRehearsal(0, 1000, 60)).toBe(60);
    expect(advanceRehearsal(0, 1000, 999)).toBe(1);
    expect(advanceRehearsal(REHEARSAL_TOTAL_SECONDS - 5, 60000, 60)).toBe(REHEARSAL_TOTAL_SECONDS);
  });

  it('labels everything as sample data and fills every tile through the live facts builder', () => {
    const { facts, board } = rehearsalBoardProps(simulateRehearsal(at('final_table')), { show_next_round: true }, 1);
    expect(facts.sampleMode).toBe(true);
    expect(board.leaders.every(p => /^Sample Player /.test(p.name))).toBe(true);
    expect(facts.placesPaid).toBe(15);
    expect(facts.nextPayout).toBeGreaterThan(0);
    expect(facts.seatingRows.length).toBeGreaterThan(0);
    expect(board.payouts.every(p => p.place <= 9)).toBe(true);
    expect(rehearsalBoardProps(simulateRehearsal(0), { show_next_round: false }).board.nextRound).toBeNull();
  });

  it('the rehearsal player makes no requests, plays no sound and counts no usage', () => {
    const src = readFileSync('src/components/commander/displays/ClockRehearsal.jsx', 'utf8');
    for (const banned of ['fetch(', 'commanderFetch', 'soundEngine', 'playSound', 'Audio(', 'clock-preset-usage', 'speechSynthesis']) {
      expect(src, banned).not.toContain(banned);
    }
    // The live clock screen's usage counter already skips previews and rehearsals.
    const display = readFileSync('pages/commander/tournaments/[id]/clock-display.js', 'utf8');
    expect(display).toMatch(/if \(!presetId \|\| previewParam \|\| rehearsalScene \|\| dealerView \|\| usageCountedRef\.current === presetId\) return;/);
  });
});
