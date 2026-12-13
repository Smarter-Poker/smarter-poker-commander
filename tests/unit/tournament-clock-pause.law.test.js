/**
 * Tournament Clock Pause / Resume Controls Regression Law Test
 *
 * Ensures directors can pause and resume any running tournament clock directly from:
 *   1. Tournament Clocks page (/commander/displays?filter=clock)
 *   2. Live Tournament Clock Display (/commander/tournaments/[id]/clock-display)
 *   3. Tournament Director Control Center (/commander/td/[tournamentId])
 *   4. Tournament Director Clock screen (/commander/td/[tournamentId]/clock)
 *   5. Tournament Clock API (/api/tournaments/[id]/clock)
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

describe('Tournament clock pause and resume controls', () => {
  it('Tournament Clocks page (/commander/displays?filter=clock) wires Pause/Resume/Start Clock SatinButton per event', () => {
    const src = read('pages/commander/displays/index.js');
    expect(src).toContain('isTournamentDirector');
    expect(src).toContain('handleTournamentClockToggle');
    expect(src).toContain('/api/commander/tournaments/${t.id}/clock');
    expect(src).toContain("'Pause Clock'");
    expect(src).toContain("'Resume Clock'");
    expect(src).toContain("'Start Clock'");
    expect(src).toContain('extraAction={canDirectClock ?');
  });

  it('Live Clock Display (/commander/tournaments/[id]/clock-display) surfaces direct Pause/Resume controls for directors without affecting TVs or previews', () => {
    const src = read('pages/commander/tournaments/[id]/clock-display.js');
    const board = read('src/components/commander/displays/TournamentClockBoard.jsx');
    expect(board).toContain('controls = null');
    expect(board).toContain('{controls}');
    expect(src).toContain('isTournamentDirector');
    expect(src).toContain('showDirectClockActions');
    expect(src).toContain('!previewParam && !isPublicMode && !router.query.device_id && canDirectClock');
    expect(src).toContain('data-clock-staff-controls="1"');
    expect(src).toContain("playAction === 'pause' ? 'Pause Clock'");
    expect(src).toContain('clockAction(playAction)');
  });

  it('Tournament Director Control Center (/commander/td/[tournamentId]) exposes Pause/Resume Clock in Floor Controls and Live Clock Bar', () => {
    const src = read('pages/commander/td/[tournamentId]/index.js');
    expect(src).toContain('handleClockPauseResume');
    expect(src).toContain("body: JSON.stringify({ action })");
    expect(src).toContain("isClockRunning ? 'Pause Clock' : 'Resume Clock'");
    expect(src).toContain("isClockRunning ? 'Pause Clock' : isClockPaused ? 'Resume Clock' : 'Start Clock'");
    expect(src).toContain('PAUSED');
  });

  it('Tournament Director Clock screen (/commander/td/[tournamentId]/clock) uses high-contrast white Pause control with visible label and paused banner', () => {
    const src = read('pages/commander/td/[tournamentId]/clock.js');
    expect(src).toContain('Clock Paused');
    expect(src).toContain('Resume Clock');
    expect(src).toContain('Pause</span>');
    expect(src).not.toContain('Pause className="w-10 h-10 text-[#0A1829]"');
  });

  it('Clock API (/api/tournaments/[id]/clock) allows pausing hand_for_hand and guarantees levelStartedAt on pause', () => {
    const src = read('pages/api/tournaments/[id]/clock.js');
    expect(src).toContain("const RUNNING_STATES = ['running', 'final_table', 'hand_for_hand'];");
    expect(src).toContain("const ACTIVE_STATES = ['running', 'paused', 'final_table', 'hand_for_hand'];");
    expect(src).toContain('levelStartedAt: clockState.levelStartedAt || pauseNow');
  });
});
