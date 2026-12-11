/**
 * Masthead title fit (2026-12-11).
 *
 * At 360-430px a long page name ("Tournament Leaderboards", "Responsible
 * Gaming") wrapped to two lines while short ones sat on one, so mastheads
 * read unevenly. The title is set in Arial Bold Italic, whose advance widths
 * are fixed and public (Liberation Sans is metric-identical, so the Linux
 * census renders the same widths an iPhone does). This module measures a
 * title in em; CommanderImageHeader puts that number on the h1 as
 * --cmd-title-em, and commander-smarterdesign.css sizes the title to
 * min(its normal size, the copy column's width / that many em), never below
 * HEADER_TITLE_FLOOR_REM. Below the floor the title wraps; it is never
 * truncated. On desktop the column is wide, so the normal size wins.
 *
 * Pinned by tests/unit/headerTitleFit.law.test.js.
 */

// Arial Bold (and Bold Italic, same advances) widths for ASCII 32-126, one
// base-36 digit each in 36ths of an em. Arial's advances are multiples of
// 1/18 em, so this is exact except ' (0.238 -> 0.25) and four glyphs within
// 0.003 em. Kept as a string: this module ships on every staff page and the
// first-load budget has no room for a 95-number array.
const ARIAL_BOLD_36THS = 'achkkwq9ccelacaakkkkkkkkkkcclllmzqqqqomsqakqmuqsosqomqoyoomcaclkckmkmkcmmaakawmmmmekcmkskkieael';
// Characters outside ASCII are measured as a wide capital (28/36 em, like O) so they never vanish.
const WIDE = 28;
// The title's letter-spacing in commander-smarterdesign.css.
export const HEADER_TITLE_TRACKING_EM = -0.03;
// The smallest size a long title steps down to before it is allowed to wrap.
export const HEADER_TITLE_FLOOR_REM = 1.05;
// Share of the copy column the title may use (italic overhang, drop shadow).
export const HEADER_TITLE_FILL = 0.96;

/** Width of `title` in em at the masthead's font and tracking. */
export function headerTitleEm(title) {
  const text = String(title || '');
  let w = 0;
  // Index loop, not for..of: the string iterator helper costs first-load bytes.
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i) - 32;
    w += (code >= 0 && code < 95 ? parseInt(ARIAL_BOLD_36THS[code], 36) : WIDE) / 36 + HEADER_TITLE_TRACKING_EM;
  }
  return Math.max(0.01, Math.ceil(w * 100) / 100);
}
