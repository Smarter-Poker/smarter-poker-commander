import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { isTableChangeRequest } from '../../pages/api/games/must-move-status.js';

const dealer = fs.readFileSync('pages/commander/dealer/[tableNumber].js', 'utf8');
const player = fs.readFileSync('pages/commander/player/[tableNumber].js', 'utf8');
const print = fs.readFileSync('pages/commander/print-station.js', 'utf8')
  + '\n' + fs.readFileSync('src/components/commander/print/PrintStationQuickModals.jsx', 'utf8');

describe('A18: dialogs are dialogs and Escape closes them', () => {
  for (const [name, src] of [['dealer', dealer], ['player', player], ['print station', print]]) {
    it(`${name}: every overlay is a modal dialog`, () => {
      const overlays = src.split('\n').filter((l) => l.includes('className="fixed inset-0'));
      const usesSatinDialog = src.includes('<SatinDialog');
      expect(overlays.length > 0 || usesSatinDialog).toBe(true);
      for (const l of overlays) {
        if (l.includes('items-end sm:items-center')) continue; // inner panel carries the role
        expect(l).toMatch(/role="dialog" aria-modal="true"/);
      }
      if (overlays.length > 0) expect(src).toMatch(/useEscapeToClose\(/);
    });
  }
  it('dealer seat buttons are labelled', () => {
    // 2026-12-22: the + leads with the scan in cash and tournaments alike.
    expect(dealer).toContain('aria-label={`Seat ${pos.seat} Open - Scan A Player In`}');
    expect(dealer).toMatch(/aria-label=\{`Seat \$\{pos\.seat\} - \$\{player\.player_name/);
  });
});

describe('A17: dealer header shows the game in capitals', () => {
  it('uppercases the game type', () => {
    expect(dealer).not.toMatch(/\{table\?\.game_type \|\| 'NLH'\}/);
    expect(dealer).toMatch(/String\(table\?\.game_type \|\| 'NLH'\)\.toUpperCase\(\)/);
  });
});

describe('A19: only the newest dealer fetch writes the seats', () => {
  it('guards setSeatedPlayers with a sequence', () => {
    expect(dealer).toMatch(/sessionsJson\.success && !isStale\(\)/);
  });
});

describe('A25: table-change requests are not waiting players for must-move', () => {
  it('recognises the [TC:] marker', () => {
    expect(isTableChangeRequest({ notes: '[TC:T1 S4] Table Change From Table 1 Seat 4' })).toBe(true);
    expect(isTableChangeRequest({ notes: 'walk-in' })).toBe(false);
  });
});
