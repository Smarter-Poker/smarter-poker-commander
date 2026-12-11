/** Browser-only, deterministic image composition. Imported only after a venue resolves. */
export const DESK_SIGN = Object.freeze({
  // Coordinates are in the approved 960 x 400 source image. Adjust with the art.
  // The whole sign stays inside the central 320px visible in the desktop crop.
  x: 180, y: 248, width: 600, height: 96,
  shearX: 0, shearY: 0,
  padding: 10, maxFontSize: 50, minFontSize: 20,
});

const FONT_FAMILY = 'Arial, sans-serif';
const MAX_NAME_GRAPHEMES = 160;
const MAX_IMAGE_BYTES = 1024 * 1024;
const ELLIPSIS = '\u2026';

function graphemes(value) {
  if (typeof Intl.Segmenter === 'function') {
    return Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(value), part => part.segment);
  }
  // Older embedded browsers: preserve combining marks, variation selectors and
  // joined sequences instead of cutting a UTF-16 surrogate or joined character.
  const parts = [];
  for (const char of value) {
    if (parts.length && (/\p{M}|[\uFE00-\uFE0F\u200D]/u.test(char) || parts[parts.length - 1].endsWith('\u200D'))) {
      parts[parts.length - 1] += char;
    } else parts.push(char);
  }
  return parts;
}

export function normalizeDeskName(value) {
  if (typeof value !== 'string') return '';
  // Bound segmentation work before measuring. Never alter the stored venue name.
  const clipped = value.length > 2048;
  const text = value.slice(0, 2048).replace(/[\uD800-\uDBFF]$/u, '').normalize('NFC')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu, '')
    .replace(/\s+/gu, ' ').trim();
  const parts = graphemes(text);
  return parts.length > MAX_NAME_GRAPHEMES || clipped
    ? `${parts.slice(0, MAX_NAME_GRAPHEMES - 1).join('')}${ELLIPSIS}` : text;
}

export function deskTextDirection(text) {
  for (const char of text) {
    if (/\p{L}/u.test(char)) return /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/u.test(char) ? 'rtl' : 'ltr';
  }
  return 'ltr';
}

function splitLines(text, measure, size, width) {
  const parts = graphemes(text);
  // Prefer word boundaries. Names without spaces can break between graphemes.
  let positions = parts.flatMap((part, i) => part === ' ' && i ? [i] : []);
  if (!positions.length) positions = parts.slice(1).map((_, i) => i + 1);
  let best;
  let score = Infinity;
  for (const i of positions) {
    const lines = [parts.slice(0, i).join('').trim(), parts.slice(i).join('').trim()];
    const widest = Math.max(...lines.map(line => measure(line, size)));
    if (lines.every(Boolean) && widest <= width && widest < score) {
      best = lines;
      score = widest;
    }
  }
  return best;
}

/** Pure fitting logic; measurements come from the actual Canvas font in production. */
export function fitDeskName(value, measure, sign = DESK_SIGN) {
  const text = normalizeDeskName(value);
  if (!text) return { lines: [], fontSize: sign.minFontSize, direction: 'ltr', truncated: false };
  const width = sign.width - sign.padding * 2;
  const height = sign.height - sign.padding * 2;
  const direction = deskTextDirection(text);
  for (let size = sign.maxFontSize; size >= sign.minFontSize; size -= 1) {
    if (size * 1.15 <= height && measure(text, size) <= width) {
      return { lines: [text], fontSize: size, direction, truncated: text.endsWith(ELLIPSIS) };
    }
    if (size * 2.3 <= height) {
      const lines = splitLines(text, measure, size, width);
      if (lines) return { lines, fontSize: size, direction, truncated: text.endsWith(ELLIPSIS) };
    }
  }
  const parts = graphemes(text);
  let lo = 0;
  let hi = parts.length;
  while (lo < hi) {
    const count = Math.ceil((lo + hi) / 2);
    if (measure(`${parts.slice(0, count).join('')}${ELLIPSIS}`, sign.minFontSize) <= width) lo = count;
    else hi = count - 1;
  }
  return { lines: [`${parts.slice(0, lo).join('').trimEnd()}${ELLIPSIS}`], fontSize: sign.minFontSize, direction, truncated: true };
}

/** Draw letters into the desk surface, never a separate DOM label or flat badge. */
export function drawDeskName(context, venueName, sign = DESK_SIGN) {
  const fit = fitDeskName(venueName, (text, size) => {
    context.font = `600 ${size}px ${FONT_FAMILY}`;
    return context.measureText(text).width;
  }, sign);
  if (!fit.lines.length) return fit;
  context.save();
  context.transform(1, sign.shearY, sign.shearX, 1, sign.x, sign.y);
  context.beginPath();
  context.rect(0, 0, sign.width, sign.height);
  context.clip();
  context.font = `600 ${fit.fontSize}px ${FONT_FAMILY}`;
  context.direction = fit.direction;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  const metallic = context.createLinearGradient(0, 8, 0, sign.height - 8);
  metallic.addColorStop(0, '#b8cbd0');
  metallic.addColorStop(0.42, '#DFE9F2');
  metallic.addColorStop(0.6, '#8da4ad');
  metallic.addColorStop(1, '#bfd0d0');
  const lineHeight = fit.fontSize * 1.15;
  fit.lines.forEach((line, i) => {
    const y = sign.height / 2 + (i - (fit.lines.length - 1) / 2) * lineHeight;
    context.fillStyle = 'rgba(0, 6, 11, .8)';
    context.fillText(line, sign.width / 2 + 0.8, y + 1.1);
    context.fillStyle = 'rgba(233, 247, 250, .35)';
    context.fillText(line, sign.width / 2 - 0.5, y - 0.6);
    context.fillStyle = metallic;
    context.fillText(line, sign.width / 2, y);
  });
  context.restore();
  return fit;
}

function abortError() {
  const error = new Error('Desk Artwork Rendering Cancelled');
  error.name = 'AbortError';
  return error;
}

function abortable(promise, signal) {
  if (signal.aborted) return Promise.reject(signal.reason || abortError());
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason || abortError());
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

async function readArtwork(url, signal) {
  const response = await fetch(url, { signal, mode: 'cors', credentials: 'omit', redirect: 'error' });
  if (!response.ok || !/^image\/webp(?:;|$)/i.test(response.headers.get('content-type') || '')
    || Number(response.headers.get('content-length')) > MAX_IMAGE_BYTES) {
    throw new Error('Desk Artwork Could Not Be Loaded');
  }
  const reader = response.body.getReader();
  const parts = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_IMAGE_BYTES) throw new Error('Desk Artwork Is Too Large');
      parts.push(value);
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  return new Blob(parts, { type: 'image/webp' });
}

/** Returns a private in-memory raster. Only the fixed public artwork is fetched. */
export async function renderDeskArtwork({ assetUrl, venueName, signal, width = 960 }) {
  const name = normalizeDeskName(venueName);
  if (!name) return null;
  if (width !== 480 && width !== 960) throw new Error('Unsupported Desk Artwork Size');
  const url = new URL(assetUrl, window.location.origin);
  if (![window.location.origin, 'https://commander.smarter.poker'].includes(url.origin)
    || !/^\/images\/commander\/cobalt-edge\/waitlist(?:-[a-z0-9]+)*-(?:480|960)\.webp$/i.test(url.pathname)
    || url.username || url.password || url.hash || [...url.searchParams.keys()].some(key => key !== 'v')) {
    throw new Error('Unsupported Desk Artwork Source');
  }
  const controller = new AbortController();
  const abort = () => controller.abort(abortError());
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  const timeout = setTimeout(() => controller.abort(new Error('Desk Artwork Rendering Timed Out')), 8000);
  let sourceUrl;
  try {
    const blob = await readArtwork(url.href, controller.signal);
    sourceUrl = URL.createObjectURL(blob);
    const image = new Image();
    image.src = sourceUrl;
    await abortable(image.decode(), controller.signal);
    if (!((image.naturalWidth === 960 && image.naturalHeight === 400)
      || (image.naturalWidth === 480 && image.naturalHeight === 200))) {
      throw new Error('Unexpected Desk Artwork Dimensions');
    }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = width * 400 / 960;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Desk Artwork Rendering Is Unavailable');
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    context.save();
    context.scale(width / 960, width / 960);
    drawDeskName(context, name);
    context.restore();
    // Lossless output preserves the original pixels outside the engraved sign.
    // This Blob stays in the browser and is never uploaded or publicly cached.
    const result = await abortable(new Promise(resolve => canvas.toBlob(resolve, 'image/png')), controller.signal);
    if (!result) throw new Error('Desk Artwork Could Not Be Encoded');
    return result;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
    controller.abort();
    if (sourceUrl) URL.revokeObjectURL(sourceUrl);
  }
}
