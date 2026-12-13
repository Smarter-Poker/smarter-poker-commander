/**
 * TV Display Overlays Anti-Regression Law Test
 *
 * Every room TV display page must:
 *   1. Wrap its display board inside <TvOrientationFrame orientation={...}>.
 *   2. Mount <TvEmergencyOverlay>, <TvTakeoverOverlay>, and <TvDimOverlay>
 *      OUTSIDE <TvOrientationFrame>...</TvOrientationFrame> so portrait layout
 *      rules and board containers can never clip or trap emergency/takeover
 *      alerts or night-dim overlays.
 *   3. Pass `deviceConfig={deviceConfig}` to every <TvTakeoverOverlay> so
 *      per-TV audio chimes and voice callout flags are honored consistently.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(__dirname, '../..');
const read = (p) => readFileSync(resolve(ROOT, p), 'utf8');

const TV_DISPLAY_PAGES = [
  'pages/commander/displays/waitlist.js',
  'pages/commander/displays/promotions.js',
  'pages/commander/displays/leaderboard.js',
  'pages/commander/displays/combined.js',
  'pages/commander/displays/dealers.js',
  'pages/commander/displays/announcements.js',
  'pages/commander/displays/tables.js',
  'pages/commander/displays/floor-wallboard.js',
  'pages/commander/displays/cashier-customer.js',
  'pages/commander/displays/live-clock.js',
  'pages/commander/displays/l-bar.js',
  'pages/commander/lobby.js',
  'pages/commander/tournaments/[id]/clock-display.js',
  'pages/commander/tournaments/[id]/seating-display.js',
  'pages/commander/tournaments/[id]/structure-display.js',
];

const REQUIRED_OVERLAYS = ['TvEmergencyOverlay', 'TvTakeoverOverlay', 'TvDimOverlay'];

/**
 * Scan JSX tags for <TvOrientationFrame>, </TvOrientationFrame>, <TvDisplayShell>,
 * and overlay mounts, reporting whether each overlay mount occurred inside or
 * outside an open <TvOrientationFrame>.
 */
export function inspectTvOverlayPlacement(source) {
  const tokenRe = /<(\/)?(TvOrientationFrame|TvEmergencyOverlay|TvTakeoverOverlay|TvDimOverlay)\b([^>]*)>/g;
  let frameDepth = 0;
  let frameCount = 0;
  const mounts = {
    TvEmergencyOverlay: { inside: 0, outside: 0, tags: [] },
    TvTakeoverOverlay: { inside: 0, outside: 0, tags: [] },
    TvDimOverlay: { inside: 0, outside: 0, tags: [] },
  };

  let match;
  while ((match = tokenRe.exec(source)) !== null) {
    const isClosing = Boolean(match[1]);
    const name = match[2];
    const attrs = match[3] || '';
    if (name === 'TvOrientationFrame') {
      if (isClosing) {
        frameDepth = Math.max(0, frameDepth - 1);
      } else if (!attrs.trim().endsWith('/')) {
        frameDepth += 1;
        frameCount += 1;
      }
      continue;
    }
    if (isClosing) continue;
    const entry = mounts[name];
    if (!entry) continue;
    if (frameDepth > 0) entry.inside += 1;
    else entry.outside += 1;
    entry.tags.push(match[0]);
  }

  return { frameCount, unclosedFrames: frameDepth, mounts };
}

function inspectTvShellMounts(source) {
  const openTags = [...source.matchAll(/<TvDisplayShell\b[\s\S]*?>/g)].map((m) => m[0]);
  const closeCount = (source.match(/<\/TvDisplayShell>/g) || []).length;
  return { openTags, closeCount };
}

describe('Law: every TV display page mounts Emergency, Takeover & Dim overlays outside TvOrientationFrame', () => {
  it('parser self-test detects an overlay mounted inside TvOrientationFrame', () => {
    const badJsx = `
      <TvOrientationFrame orientation={orientation}>
        <div>Board</div>
        <TvEmergencyOverlay venueId={venueId} />
      </TvOrientationFrame>
      <TvDimOverlay config={deviceConfig} />
      <TvTakeoverOverlay venueId={venueId} deviceConfig={deviceConfig} />
    `;
    const report = inspectTvOverlayPlacement(badJsx);
    expect(report.frameCount).toBe(1);
    expect(report.mounts.TvEmergencyOverlay.inside).toBe(1);
    expect(report.mounts.TvEmergencyOverlay.outside).toBe(0);
    expect(report.mounts.TvDimOverlay.outside).toBe(1);
    expect(report.mounts.TvTakeoverOverlay.outside).toBe(1);
  });

  it('TvDisplayShell wraps content in TvOrientationFrame and mounts all 3 TV overlays outside it with deviceConfig', () => {
    const shellSrc = read('src/components/commander/displays/TvDisplayShell.jsx');
    const report = inspectTvOverlayPlacement(shellSrc);
    expect(report.frameCount).toBe(1);
    expect(report.unclosedFrames).toBe(0);
    for (const overlay of REQUIRED_OVERLAYS) {
      expect(report.mounts[overlay].inside, `TvDisplayShell must NOT mount <${overlay}> inside <TvOrientationFrame>`).toBe(0);
      expect(report.mounts[overlay].outside, `TvDisplayShell must mount <${overlay}> outside <TvOrientationFrame>`).toBe(1);
    }
    for (const tag of report.mounts.TvTakeoverOverlay.tags) {
      expect(tag).toContain('deviceConfig={deviceConfig}');
    }
  });

  for (const pagePath of TV_DISPLAY_PAGES) {
    it(`${pagePath} mounts all 3 TV overlays outside TvOrientationFrame via TvDisplayShell and passes deviceConfig`, () => {
      const src = read(pagePath);
      const shell = inspectTvShellMounts(src);
      const inline = inspectTvOverlayPlacement(src);

      expect(inline.unclosedFrames, `${pagePath} has unclosed <TvOrientationFrame>`).toBe(0);
      for (const overlay of REQUIRED_OVERLAYS) {
        expect(inline.mounts[overlay].inside, `${pagePath} must NOT mount <${overlay}> inside <TvOrientationFrame>`).toBe(0);
      }

      if (shell.openTags.length > 0) {
        expect(shell.openTags.length, `${pagePath} must close every <TvDisplayShell>`).toBe(shell.closeCount);
        for (const tag of shell.openTags) {
          expect(tag, `${pagePath} must pass deviceConfig={deviceConfig} to <TvDisplayShell>`).toContain('deviceConfig={deviceConfig}');
        }
      } else {
        expect(inline.frameCount, `${pagePath} must wrap display in <TvDisplayShell> or <TvOrientationFrame>`).toBeGreaterThanOrEqual(1);
        for (const overlay of REQUIRED_OVERLAYS) {
          expect(inline.mounts[overlay].outside).toBeGreaterThanOrEqual(1);
        }
      }
    });
  }

  it('pages/commander/displays/tables.js covers BOTH locked table kiosk and all-tables branches', () => {
    const shell = inspectTvShellMounts(read('pages/commander/displays/tables.js'));
    expect(shell.openTags.length).toBe(2);
    expect(shell.closeCount).toBe(2);
  });
});
