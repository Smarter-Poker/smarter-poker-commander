/**
 * LAW: the Tournament Director's clock mirror shows the clock.
 *
 * Found 2026-12-06: the mirror frames the TV clock screen with ?preview=1, and
 * the framed screen drew the whole site header again on top of the clock.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';

describe('clock mirror header law', () => {
  const app = fs.readFileSync('pages/_app.js', 'utf8');
  const control = fs.readFileSync('pages/commander/td/[tournamentId]/clock.js', 'utf8');

  it('the control screen frames the display as a preview', () => {
    expect(control).toMatch(/clock-display\?preview=1/);
  });

  it('the app omits the global bar on a clock mirror and preserves it on the direct clock', () => {
    expect(app).toMatch(/pathname === '\/commander\/tournaments\/\[id\]\/clock-display' && \['1', 'true'\]\.includes\(query\.preview\)\) return false/);
    expect(app).toContain('<PublicGlobalHeader publicScreen />');
  });
});
