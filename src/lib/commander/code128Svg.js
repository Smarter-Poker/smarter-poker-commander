/**
 * Pure JavaScript ISO/IEC 15417 Code 128B SVG Encoder
 *
 * Used inside Settings -> Hardware / Socket Mobile S740 Setup Sheet so club managers
 * can scan or print genuine Socket Mobile `#FNB...` command barcodes with zero extra
 * runtime dependencies or client bundle bloat.
 */

// Standard 107 Code 128 symbol bar/space width patterns (each sums to 11 modules; Stop=106 sums to 13)
const CODE128_PATTERNS = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312',
  '132212', '221213', '221312', '231212', '112232', '122132', '122231', '113222',
  '123122', '123221', '223211', '221132', '221231', '213212', '223112', '312131',
  '311222', '321122', '321221', '312212', '322112', '322211', '212123', '212321',
  '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121',
  '313121', '211331', '231131', '213113', '213311', '213131', '311123', '311321',
  '331121', '312113', '312311', '332111', '314111', '221411', '431111', '111224',
  '111422', '121124', '121421', '141122', '141221', '112214', '112412', '122114',
  '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112',
  '421211', '212141', '214121', '412121', '111143', '111341', '131141', '114113',
  '114311', '411113', '411311', '113141', '114131', '311141', '411131', '211412',
  '211214', '211232', '2331112',
];

const START_CODE_B = 104;
const STOP_CODE = 106;

/**
 * Encode printable ASCII text (codes 32..126) into a Code 128B module run-length string.
 * Returns { codes, checksum, modules, totalModules }.
 */
export function encodeCode128B(text) {
  const input = String(text || '');
  if (!input) throw new Error('Code 128B Input Must Not Be Empty');
  const codes = [START_CODE_B];
  let checksum = START_CODE_B;
  for (let i = 0; i < input.length; i += 1) {
    const ascii = input.charCodeAt(i);
    if (ascii < 32 || ascii > 126) {
      throw new Error(`Unsupported Code 128B Character Code: ${ascii}`);
    }
    const val = ascii - 32;
    codes.push(val);
    checksum += val * (i + 1);
  }
  checksum %= 103;
  codes.push(checksum, STOP_CODE);

  const widths = [];
  let totalModules = 0;
  for (const code of codes) {
    const pattern = CODE128_PATTERNS[code];
    for (let j = 0; j < pattern.length; j += 1) {
      const w = Number(pattern[j]);
      widths.push(w);
      totalModules += w;
    }
  }
  return { codes, checksum, widths, totalModules };
}

/**
 * Build a crisp high-contrast SVG markup string for a Code 128B barcode.
 */
export function buildCode128Svg(text, { barHeight = 56, moduleWidth = 2, quietModules = 10 } = {}) {
  const { widths, totalModules } = encodeCode128B(text);
  const fullWidth = (totalModules + quietModules * 2) * moduleWidth;
  const fullHeight = barHeight + 8;
  let x = quietModules * moduleWidth;
  const rects = [];
  for (let i = 0; i < widths.length; i += 1) {
    const w = widths[i] * moduleWidth;
    if (i % 2 === 0) {
      rects.push(`<rect x="${x}" y="4" width="${w}" height="${barHeight}" fill="#000000"/>`);
    }
    x += w;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${fullWidth} ${fullHeight}" width="${fullWidth}" height="${fullHeight}" shape-rendering="crispEdges"><rect width="${fullWidth}" height="${fullHeight}" fill="#FFFFFF"/>${rects.join('')}</svg>`;
}

/**
 * Return an `<img>`-ready SVG data URI for a Code 128B barcode.
 */
export function buildCode128DataUrl(text, opts) {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(buildCode128Svg(text, opts))}`;
}

export default {
  encodeCode128B,
  buildCode128Svg,
  buildCode128DataUrl,
};
