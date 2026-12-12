/**
 * The one Commander blue (2026-12-12, owner direction).
 *
 * "any baby blue color like this needs to be swapped out with the blue color
 * from the 'Add Player' button on this page, make this change globally for all
 * Club Commander pages and sub pages."
 *
 * SD_BLUE is the face of the approved Add Player key (#1054AE; top-edge
 * highlight #3C82E0, bottom-edge shade #0B3672). CSS uses var(--sd-blue,
 * #1054ae); inline styles use SD_BLUE.
 *
 * Legibility rule: SD_BLUE is for fills, borders, bars, badges, rings and
 * glows. On the dark staff background it is too dark for text, so text and
 * small icons that used to be baby blue use the light text colour SD_TEXT.
 * A shared accent value (one colour used both as a fill and as text) is
 * written as SD_BLUE and its text use goes through legibleText(), which
 * turns SD_BLUE (with or without an alpha suffix) into SD_TEXT and leaves
 * every other colour (red, silver, a venue theme colour) unchanged.
 *
 * tests/unit/noBabyBlue.law.test.js keeps the baby blues out.
 */
export const SD_BLUE = '#1054AE';
export const SD_BLUE_HIGHLIGHT = '#3C82E0';
export const SD_BLUE_DEEP = '#0B3672';
export const SD_TEXT = '#F2F7FF';

const BLUE_RE = /^#1054ae(?:[0-9a-f]{2})?$/i;
const BLUE_RGB_RE = /^rgba?\(\s*16\s*,\s*84\s*,\s*174\b/i;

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
