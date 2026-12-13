/**
 * 30-Foot / 50-Foot TV Distance-Legibility Optical Math
 *
 * Pure optical geometry (zero dependencies) for testing headline and body text
 * legibility across 55" / 65" / 75" / 85" 16:9 wall TVs viewed from 20 / 30 / 50 ft.
 *
 * Based on angular visual acuity (arcminutes):
 *  - 20/20 threshold is ~5 arcminutes (minimum resolvable letter).
 *  - Comfortable poker-room signage readability at a glance is >= 12 arcminutes.
 *  - Effortless across-the-room legibility is >= 22 arcminutes.
 */

export const TV_SCREEN_SIZES_INCHES = Object.freeze([55, 65, 75, 85]);
export const TV_VIEWING_DISTANCES_FEET = Object.freeze([20, 30, 50]);

// 16:9 diagonal-to-height ratio: 9 / sqrt(16^2 + 9^2) = 9 / sqrt(337) ~= 0.4902903378
const RATIO_16_9_HEIGHT = 9 / Math.sqrt(16 * 16 + 9 * 9);
const RATIO_16_9_WIDTH = 16 / Math.sqrt(16 * 16 + 9 * 9);

export const EXCELLENT_ARCMIN_THRESHOLD = 22;
export const READABLE_ARCMIN_THRESHOLD = 12;

/** Compute physical screen width and height in inches for a 16:9 TV diagonal. */
export function tvPhysicalDimensionsInches(screenInches = 65) {
  const diag = Math.max(24, Math.min(130, Number(screenInches) || 65));
  return {
    diagonalInches: diag,
    widthInches: Number((diag * RATIO_16_9_WIDTH).toFixed(2)),
    heightInches: Number((diag * RATIO_16_9_HEIGHT).toFixed(2)),
  };
}

/**
 * Evaluate viewing legibility of text rendered at `fontPx` on a `stageHeightPx`
 * (default 1080px) 16:9 TV canvas viewed from `distanceFeet`.
 *
 * Returns physical character height (inches), angular height (arcminutes),
 * `'excellent' | 'readable' | 'too_small'` rating, and recommended minimum px.
 */
export function evaluateTvViewingLegibility({
  screenInches = 65,
  distanceFeet = 30,
  fontPx = 48,
  stageHeightPx = 1080,
} = {}) {
  const diag = Math.max(24, Math.min(130, Number(screenInches) || 65));
  const distFt = Math.max(3, Math.min(150, Number(distanceFeet) || 30));
  const px = Math.max(6, Math.min(400, Number(fontPx) || 48));
  const stageH = Math.max(360, Number(stageHeightPx) || 1080);

  const screenHeightInches = diag * RATIO_16_9_HEIGHT;
  const charHeightInches = (px / stageH) * screenHeightInches;
  const distanceInches = distFt * 12;

  const radians = 2 * Math.atan(charHeightInches / (2 * distanceInches));
  const arcminutes = radians * (180 / Math.PI) * 60;

  let rating = 'too_small';
  if (arcminutes >= EXCELLENT_ARCMIN_THRESHOLD) {
    rating = 'excellent';
  } else if (arcminutes >= READABLE_ARCMIN_THRESHOLD) {
    rating = 'readable';
  }

  // Minimum px on this stage to hit the comfortable READABLE_ARCMIN_THRESHOLD
  const minReadableRad = (READABLE_ARCMIN_THRESHOLD / 60) * (Math.PI / 180);
  const minReadableCharIn = 2 * distanceInches * Math.tan(minReadableRad / 2);
  const recommendedMinFontPx = Math.ceil((minReadableCharIn / screenHeightInches) * stageH);

  // Relative visual preview scale factor normalized to a 65" TV at 20 ft (= 1.0)
  const baselineAngle = (65 * RATIO_16_9_HEIGHT) / (20 * 12);
  const currentAngle = screenHeightInches / distanceInches;
  const visualScale = Number(Math.max(0.28, Math.min(1.5, currentAngle / baselineAngle)).toFixed(3));

  return {
    screenInches: diag,
    distanceFeet: distFt,
    fontPx: px,
    stageHeightPx: stageH,
    screenHeightInches: Number(screenHeightInches.toFixed(2)),
    charHeightInches: Number(charHeightInches.toFixed(3)),
    arcminutes: Number(arcminutes.toFixed(2)),
    rating,
    recommendedMinFontPx,
    visualScale,
  };
}

/** Human-readable Title Case rating label for operator UI. */
export function legibilityRatingLabel(rating) {
  if (rating === 'excellent') return 'Excellent';
  if (rating === 'readable') return 'Readable';
  return 'Too Small';
}

const tvLegibility = {
  TV_SCREEN_SIZES_INCHES,
  TV_VIEWING_DISTANCES_FEET,
  EXCELLENT_ARCMIN_THRESHOLD,
  READABLE_ARCMIN_THRESHOLD,
  tvPhysicalDimensionsInches,
  evaluateTvViewingLegibility,
  legibilityRatingLabel,
};
export default tvLegibility;
