/**
 * LAW: Tournament clock displays (both direct TV output and TD clock mirrors)
 * never render the global site header.
 *
 * Found 2026-12-06: the mirror framed the TV clock screen with ?preview=1, and
 * the framed screen drew the whole site header again on top of the clock.
 * Hardened 2026-12-12: owner direction forbids the global header on ANY display
 * or TV-connected page (including direct clock-display and ?preview=1 mirror).
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import { runInNewContext } from 'node:vm';

describe('clock mirror header law', () => {
  const app = fs.readFileSync('pages/_app.js', 'utf8');
  const control = fs.readFileSync('pages/commander/td/[tournamentId]/clock.js', 'utf8');

  it('the control screen frames the display as a preview', () => {
    expect(control).toMatch(/clock-display\?preview=1/);
  });

  it('the app omits the global header on clock-display in both direct TV and preview mirror modes', () => {
    const set = (name) => app.match(new RegExp(`^const ${name} = new Set\\(\\[[\\s\\S]*?\\]\\);$`, 'm'))[0];
    const predicate = (name) => app.match(new RegExp(`^export function ${name}\\([\\s\\S]*?^\\}`, 'm'))[0].replace(/^export /, '');
    const shouldShow = runInNewContext(
      [...['PUBLIC_SCREEN_ROUTES', 'DISPLAY_AND_TV_ROUTES', 'OUTPUT_ONLY_ROUTES'].map(set),
        ...['isPublicScreenRoute', 'isDisplayOrTvRoute', 'shouldShowPublicHeader'].map(predicate), 'shouldShowPublicHeader'].join('\n')
    );
    expect(app).toContain("'/commander/tournaments/[id]/clock-display'");
    expect(shouldShow('/commander/tournaments/[id]/clock-display')).toBe(false);
    expect(shouldShow('/commander/tournaments/[id]/clock-display', { preview: '1' })).toBe(false);
    expect(shouldShow('/commander/tournaments/[id]/clock-display', { preview: 'true' })).toBe(false);
  });
});
