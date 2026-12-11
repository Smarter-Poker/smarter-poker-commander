/**
 * The one Commander blue (2026-12-11, owner direction).
 *
 * "use the same color blue that is inside this '+add table' button. replace
 * any and all baby blue with that color blue ... globally inside of club
 * commander."
 *
 * SD_BLUE is the face of the approved Add Table key (sampled #2D53D3; key
 * highlight #3B71E5, deep lower face #101D51). CSS uses var(--sd-blue,
 * #2d53d3); inline styles use SD_BLUE.
 *
 * Legibility rule: SD_BLUE is for fills, borders, bars, badges, rings and
 * glows. On the dark staff background it is too dark for text, so text and
 * small icons that used to be baby blue use the light text colour SD_TEXT.
 * A shared accent value (one colour used both as a fill and as text) is
 * written as SD_BLUE and its text use goes through legibleText(), which
 * turns SD_BLUE (with or without an alpha suffix) into SD_TEXT and leaves
 * every other colour (red, amber, silver, a venue theme colour) unchanged.
 *
 * tests/unit/noBabyBlue.law.test.js keeps the baby blues out.
 */
export const SD_BLUE = '#2D53D3';
export const SD_BLUE_HIGHLIGHT = '#3B71E5';
export const SD_BLUE_DEEP = '#101D51';
export const SD_TEXT = '#F2F7FF';

const BLUE_RE = /^#2d53d3(?:[0-9a-f]{2})?$/i;
const BLUE_RGB_RE = /^rgba?\(\s*45\s*,\s*83\s*,\s*211\b/i;

/** True for SD_BLUE in hex (any case, optional alpha) or rgb()/rgba() form. */
export function isSdBlue(color) {
  if (typeof color !== 'string') return false;
  const c = color.trim();
  return BLUE_RE.test(c) || BLUE_RGB_RE.test(c);
}

/** The colour to use for text that would otherwise be `color`. */
export function legibleText(color) {
  return isSdBlue(color) ? SD_TEXT : color;
}
