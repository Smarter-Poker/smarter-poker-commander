/**
 * LAW: the Tournament Director's clock mirror shows the clock.
 *
 * Found 2026-12-06: the mirror frames the TV clock screen with ?preview=1, and
 * the framed screen drew the whole site header again on top of the clock.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';

describe('clock mirror header law', () => {
  const display = fs.readFileSync('pages/commander/tournaments/[id]/clock-display.js', 'utf8');
  const control = fs.readFileSync('pages/commander/td/[tournamentId]/clock.js', 'utf8');

  it('the control screen frames the display as a preview', () => {
    expect(control).toMatch(/clock-display\?preview=1/);
  });

  it('a preview hides both site headers, and only a preview does', () => {
    expect(display).toMatch(/\{previewParam && \(\s*<InlineStyle css=\{`\.standalone-approved-header, \[data-page-image-header\] \{ display: none !important; \}`\} \/>/);
  });

  it('the selectors still name the real header elements', () => {
    expect(fs.readFileSync('src/components/commander/shared/StandaloneGlobalHeader.jsx', 'utf8')).toContain('className="standalone-approved-header"');
    expect(fs.readFileSync('src/components/commander/shared/CommanderImageHeader.jsx', 'utf8')).toContain('data-page-image-header=""');
  });
});
