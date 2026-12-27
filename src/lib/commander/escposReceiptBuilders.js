/**
 * Pure ESC/POS byte encoder, Star Graphic Mode (Star TSP100III / TSP143III)
 * raster layout engine, QR/Code128 symbol builders, and Atkinson 1-bit dithering
 * helpers extracted from `src/lib/commander/escposPrinter.js` (P2-04).
 */
import { capitalizeReceiptLine, capitalizeReceiptText } from './receiptText';
import { receiptArtwork } from './receiptBrand';
import { encodeCode128B } from './code128Svg';
import QRCode from 'qrcode';

export const ESC = 0x1b;
export const GS = 0x1d;
export const LF = 0x0a;
export const LINE_WIDTH = 42;
export const STAR_RASTER_WIDTH = 576; // 80mm 203 DPI = 576 dots = 72 bytes/row
export const STAR_ROW_BYTES = STAR_RASTER_WIDTH / 8;

export const VALID_TOURNAMENT_TEMPLATES = Object.freeze([
  'classic-casino',
  'championship-mspt',
  'modern-high-contrast',
]);
export const DEFAULT_TOURNAMENT_TEMPLATE = 'classic-casino';

export const escposPayloads = new WeakMap();

const FALLBACK_POS_SETTINGS = Object.freeze({
  paperWidth: '80mm',
  density: 'normal',
  cutMode: 'partial',
  marginTrim: 'standard',
});

let _settingsProvider = () => FALLBACK_POS_SETTINGS;

export function setReceiptSettingsProvider(fn) {
  if (typeof fn === 'function') {
    _settingsProvider = fn;
  }
}

function readActiveSettings() {
  try {
    return _settingsProvider() || FALLBACK_POS_SETTINGS;
  } catch {
    return FALLBACK_POS_SETTINGS;
  }
}

export function sanitizeAscii(text) {
  return String(text ?? '')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u00B7|\u2022/g, '*')
    .replace(/[^\x20-\x7E]/g, ' ');
}

export function pushText(bytes, text) {
  const clean = sanitizeAscii(text);
  for (let i = 0; i < clean.length; i++) {
    bytes.push(clean.charCodeAt(i) & 0x7f);
  }
}

export function pushLine(bytes, text = '') {
  if (text) pushText(bytes, text);
  bytes.push(LF);
}

export function formatKeyValueLine(label, value, width = LINE_WIDTH) {
  const left = sanitizeAscii(label).trim();
  const right = sanitizeAscii(value).trim();
  if (!right) return left;
  if (!left) return right;
  const gap = width - left.length - right.length;
  if (gap >= 1) {
    return `${left}${' '.repeat(gap)}${right}`;
  }
  const maxLeft = Math.max(4, width - right.length - 1);
  return `${left.slice(0, maxLeft)} ${right}`;
}

export function sanitizeCanvasText(text) {
  return String(text ?? '')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\x00-\x1f\x7f]/g, ' ');
}

export function normalizeReceipt(receipt) {
  const r = receipt && typeof receipt === 'object' ? receipt : {};
  const copyLabel = String(r.copyLabel ?? r.copy_label ?? '').trim();
  const copyNorm = copyLabel.toLowerCase();
  const rawFooter = Array.isArray(r.footer)
    ? r.footer.filter(Boolean).map((s) => String(s).trim())
    : (r.footer ? String(r.footer).split('\n').map((s) => s.trim()).filter(Boolean) : []);
  const footer = copyNorm
    ? rawFooter.filter((fl) => fl.toLowerCase() !== copyNorm)
    : rawFooter;
  return {
    venueLogoUrl: String(receiptArtwork(r.venueLogoUrl || r.venue_logo_url, r.venueName || r.venue_name, r.venue_id) || '').trim(),
    venueName: capitalizeReceiptText(r.venueName ?? r.venue_name ?? '').trim(),
    subtitle: capitalizeReceiptText(r.subtitle ?? '').trim(),
    title: capitalizeReceiptText(r.title ?? '').trim(),
    eventName: capitalizeReceiptText(r.eventName ?? r.event_name ?? '').trim(),
    eventSubtitle: capitalizeReceiptText(r.eventSubtitle ?? r.event_subtitle ?? '').trim(),
    centeredName: capitalizeReceiptText(r.centeredName ?? r.centered_name ?? '').trim(),
    qrCode: String(r.qrCode ?? r.qr_code ?? '').trim(),
    qrCaption: capitalizeReceiptText(r.qrCaption ?? r.qr_caption ?? '').trim(),
    lines: Array.isArray(r.lines) ? r.lines.filter((x) => x !== null && x !== undefined).map(capitalizeReceiptLine) : [],
    highlightBoxes: Array.isArray(r.highlightBoxes) ? r.highlightBoxes.filter(Boolean).map(capitalizeReceiptLine) : [],
    alternateCallout: r.alternateCallout && typeof r.alternateCallout === 'object' ? r.alternateCallout : null,
    totalLabel: String(r.totalLabel ?? 'TOTAL').trim() || 'TOTAL',
    total: r.total !== null && r.total !== undefined ? String(r.total).trim() : '',
    ticketNumber: String(r.ticketNumber ?? r.ticket_number ?? '').trim(),
    receivedLines: Array.isArray(r.receivedLines) ? r.receivedLines.filter(Boolean).map((s) => capitalizeReceiptText(s).trim()) : [],
    mediaRelease: capitalizeReceiptText(r.mediaRelease ?? '').trim(),
    disclaimer: capitalizeReceiptText(r.disclaimer ?? '').trim(),
    signatureLine: Boolean(r.signatureLine),
    signatureCaption: String(r.signatureCaption ?? r.signature_caption ?? '').trim() || 'FLOOR / PLAYER INITIALS',
    dualSignatures: Array.isArray(r.dualSignatures)
      ? r.dualSignatures.filter(Boolean).map((s) => String(s).trim()).slice(0, 2)
      : [],
    barcode1d: String(r.barcode1d ?? r.barcode_1d ?? '').trim(),
    barcodeCaption: String(r.barcodeCaption ?? r.barcode_caption ?? '').trim(),
    calibrationSwatches: Boolean(r.calibrationSwatches),
    reprintNumber: Number.isInteger(Number(r.reprintNumber ?? r.reprint_number)) && Number(r.reprintNumber ?? r.reprint_number) > 0
      ? Number(r.reprintNumber ?? r.reprint_number)
      : 0,
    reprintBanner: String(r.reprintBanner ?? r.reprint_banner ?? '').trim() || (
      Number.isInteger(Number(r.reprintNumber ?? r.reprint_number)) && Number(r.reprintNumber ?? r.reprint_number) > 0
        ? `*** REPRINT #${Number(r.reprintNumber ?? r.reprint_number)} ***`
        : '*** REPRINT ***'
    ),
    copyLabel,
    isReprint: Boolean(r.isReprint ?? r.is_reprint) || (Number.isInteger(Number(r.reprintNumber ?? r.reprint_number)) && Number(r.reprintNumber ?? r.reprint_number) > 0),
    templateId: VALID_TOURNAMENT_TEMPLATES.includes(r.templateId) ? r.templateId : '',
    paperWidth: r.paperWidth === '58mm' || r.paperWidth === '80mm' ? r.paperWidth : '',
    density: r.density === 'normal' || r.density === 'dark' || r.density === 'extra-dark' ? r.density : '',
    cutMode: r.cutMode === 'full' || r.cutMode === 'partial' ? r.cutMode : '',
    marginTrim: r.marginTrim === 'compact' || r.marginTrim === 'standard' ? r.marginTrim : '',
    footer: footer.map((line) => (/^Transaction #:/i.test(line) ? line : capitalizeReceiptText(line))),
  };
}

export function buildQrMatrix(payload) {
  const text = String(payload || '').trim();
  if (!text) return null;
  try {
    const { modules } = QRCode.create(text, { errorCorrectionLevel: 'M' });
    if (!modules || !modules.size || !modules.data) return null;
    return { size: modules.size, data: modules.data };
  } catch {
    return null;
  }
}

export function pushEscPosQrCode(bytes, payload, moduleSize = 8) {
  const clean = sanitizeAscii(payload).trim();
  if (!clean) return;
  const dataBytes = [];
  for (let i = 0; i < clean.length; i++) {
    dataBytes.push(clean.charCodeAt(i) & 0x7f);
  }
  const storeLen = dataBytes.length + 3;
  const pL = storeLen & 0xff;
  const pH = (storeLen >> 8) & 0xff;
  const clampedModule = Math.max(4, Math.min(10, Number(moduleSize) || 8));

  bytes.push(ESC, 0x61, 0x01); // Align center
  bytes.push(GS, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00);
  bytes.push(GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, clampedModule);
  bytes.push(GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, 0x31);
  bytes.push(GS, 0x28, 0x6b, pL, pH, 0x31, 0x50, 0x30, ...dataBytes);
  bytes.push(GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30);
  bytes.push(LF);
}

export function wrapAsciiLines(text, maxWidth) {
  const clean = sanitizeAscii(text).trim();
  if (!clean) return [];
  const words = clean.split(/\s+/);
  const out = [];
  let line = '';
  for (const w of words) {
    if (!line) {
      if (w.length <= maxWidth) {
        line = w;
      } else {
        for (let i = 0; i < w.length; i += maxWidth) {
          const slice = w.slice(i, i + maxWidth);
          if (i + maxWidth < w.length) out.push(slice);
          else line = slice;
        }
      }
    } else if (line.length + 1 + w.length <= maxWidth) {
      line = `${line} ${w}`;
    } else {
      out.push(line);
      line = w.length <= maxWidth ? w : w.slice(0, maxWidth);
    }
  }
  if (line) out.push(line);
  return out;
}

export function buildEscPosReceipt(receipt = {}, logoRows = []) {
  const r = normalizeReceipt(receipt);
  const paperWidth = r.paperWidth || readActiveSettings().paperWidth || '80mm';
  const lineWidth = paperWidth === '58mm' ? 32 : LINE_WIDTH;
  const bytes = [];
  const divider = '-'.repeat(lineWidth);
  const doubleDivider = '='.repeat(lineWidth);

  bytes.push(ESC, 0x40);
  if (logoRows.length) {
    const width = logoRows[0].length;
    bytes.push(GS, 0x76, 0x30, 0, width & 0xff, width >> 8, logoRows.length & 0xff, logoRows.length >> 8);
    for (const row of logoRows) bytes.push(...row);
  }

  if (r.isReprint) {
    bytes.push(ESC, 0x61, 0x01);
    bytes.push(ESC, 0x45, 0x01);
    pushLine(bytes, r.reprintBanner);
    bytes.push(ESC, 0x45, 0x00);
  }

  bytes.push(ESC, 0x61, 0x01);
  bytes.push(ESC, 0x45, 0x01);

  if (r.venueName) {
    bytes.push(GS, 0x21, 0x11);
    pushLine(bytes, r.venueName);
    bytes.push(GS, 0x21, 0x00);
  }

  if (r.subtitle) {
    bytes.push(ESC, 0x45, 0x00);
    pushLine(bytes, r.subtitle);
    bytes.push(ESC, 0x45, 0x01);
  }

  if (r.title) {
    for (const ln of wrapAsciiLines(r.title, lineWidth)) pushLine(bytes, ln);
  }

  if (r.eventName) {
    for (const ln of wrapAsciiLines(r.eventName, lineWidth)) pushLine(bytes, ln);
  }
  if (r.eventSubtitle) {
    bytes.push(ESC, 0x45, 0x00);
    for (const ln of wrapAsciiLines(r.eventSubtitle, lineWidth)) pushLine(bytes, ln);
  }

  bytes.push(ESC, 0x45, 0x00);
  if (r.venueName || r.title) {
    pushLine(bytes, doubleDivider);
  }

  if (r.alternateCallout) {
    bytes.push(ESC, 0x61, 0x01);
    bytes.push(ESC, 0x45, 0x01);
    bytes.push(GS, 0x21, 0x11);
    pushLine(
      bytes,
      `${sanitizeAscii(r.alternateCallout.label || 'ALTERNATE').toUpperCase()} ${sanitizeAscii(r.alternateCallout.value ?? '--')}`.trim()
    );
    bytes.push(GS, 0x21, 0x00);
    bytes.push(ESC, 0x45, 0x00);
    pushLine(bytes, divider);
  } else if (r.highlightBoxes.length > 0) {
    bytes.push(ESC, 0x61, 0x01);
    bytes.push(ESC, 0x45, 0x01);
    bytes.push(GS, 0x21, 0x11);
    const boxLine = r.highlightBoxes
      .map((b) => `${sanitizeAscii(b.label || '').toUpperCase()} ${sanitizeAscii(b.value ?? '--')}`.trim())
      .join('   ');
    pushLine(bytes, boxLine);
    bytes.push(GS, 0x21, 0x00);
    bytes.push(ESC, 0x45, 0x00);
    pushLine(bytes, divider);
  }

  if (r.centeredName) {
    bytes.push(ESC, 0x61, 0x01);
    bytes.push(ESC, 0x45, 0x01);
    bytes.push(GS, 0x21, 0x11);
    pushLine(bytes, r.centeredName.toUpperCase());
    bytes.push(GS, 0x21, 0x00);
    bytes.push(ESC, 0x45, 0x00);
    bytes.push(LF);
  }
  if (r.qrCode) {
    pushEscPosQrCode(bytes, r.qrCode, paperWidth === '58mm' ? 6 : 8);
    if (r.qrCaption) {
      bytes.push(ESC, 0x61, 0x01);
      bytes.push(ESC, 0x45, 0x01);
      pushLine(bytes, r.qrCaption);
      bytes.push(ESC, 0x45, 0x00);
    }
    if (r.lines.length > 0) pushLine(bytes, divider);
  }

  bytes.push(ESC, 0x61, 0x00);
  for (const item of r.lines) {
    if (typeof item === 'object') {
      const label = sanitizeAscii(item.label ?? item.key ?? '').trim();
      const value = sanitizeAscii(item.value ?? '').trim();
      if (label && value && label.length + value.length + 1 > lineWidth) {
        pushLine(bytes, label);
        for (const vLine of wrapAsciiLines(value, lineWidth)) {
          pushLine(bytes, vLine.padStart(lineWidth, ' '));
        }
      } else {
        pushLine(bytes, formatKeyValueLine(label, value, lineWidth));
      }
    } else {
      for (const ln of wrapAsciiLines(String(item), lineWidth)) pushLine(bytes, ln);
    }
  }

  if (r.total) {
    pushLine(bytes, divider);
    bytes.push(ESC, 0x45, 0x01);
    const totalLbl = sanitizeAscii(r.totalLabel || 'TOTAL').trim();
    const totalVal = sanitizeAscii(r.total).trim();
    if (totalLbl.length + totalVal.length + 1 > lineWidth) {
      pushLine(bytes, totalLbl);
      pushLine(bytes, totalVal.padStart(lineWidth, ' '));
    } else {
      pushLine(bytes, formatKeyValueLine(totalLbl, totalVal, lineWidth));
    }
    bytes.push(ESC, 0x45, 0x00);
  }

  if (r.receivedLines.length > 0) {
    pushLine(bytes, divider);
    bytes.push(ESC, 0x61, 0x00);
    for (const rl of r.receivedLines) {
      for (const ln of wrapAsciiLines(rl, lineWidth)) pushLine(bytes, ln);
    }
  }

  if (r.ticketNumber) {
    pushLine(bytes, divider);
    bytes.push(ESC, 0x61, 0x01);
    bytes.push(ESC, 0x45, 0x01);
    pushLine(bytes, r.ticketNumber);
    bytes.push(ESC, 0x45, 0x00);
  }

  if (r.mediaRelease) {
    pushLine(bytes, divider);
    bytes.push(ESC, 0x61, 0x01);
    for (const ln of wrapAsciiLines(r.mediaRelease, lineWidth)) pushLine(bytes, ln);
  }

  if (r.disclaimer) {
    if (!r.mediaRelease) pushLine(bytes, divider);
    bytes.push(ESC, 0x61, 0x01);
    for (const ln of wrapAsciiLines(r.disclaimer, lineWidth)) pushLine(bytes, ln);
  }

  if (r.signatureLine) {
    bytes.push(LF);
    bytes.push(ESC, 0x61, 0x01);
    pushLine(bytes, '_'.repeat(Math.min(lineWidth - 4, 28)));
    pushLine(bytes, r.signatureCaption.toUpperCase());
  }

  if (r.footer.length > 0) {
    pushLine(bytes, divider);
    bytes.push(ESC, 0x61, 0x01);
    for (const fl of r.footer) {
      for (const ln of wrapAsciiLines(fl, lineWidth)) pushLine(bytes, ln);
    }
  }

  if (r.isReprint) {
    bytes.push(ESC, 0x61, 0x01);
    bytes.push(ESC, 0x45, 0x01);
    pushLine(bytes, r.reprintBanner);
    bytes.push(ESC, 0x45, 0x00);
  }

  if (r.copyLabel) {
    bytes.push(ESC, 0x61, 0x01);
    bytes.push(ESC, 0x45, 0x01);
    pushLine(bytes, r.copyLabel.toUpperCase());
    bytes.push(ESC, 0x45, 0x00);
  }

  bytes.push(LF, LF, LF, LF);
  bytes.push(GS, 0x56, 0x01);

  const out = new Uint8Array(bytes);
  escposPayloads.set(out, r);
  return out;
}

const MINI_FONT_5X7 = {
  ' ': [0, 0, 0, 0, 0, 0, 0],
  '!': [4, 4, 4, 4, 4, 0, 4],
  '"': [10, 10, 0, 0, 0, 0, 0],
  '#': [10, 31, 10, 10, 31, 10, 0],
  '$': [4, 15, 20, 14, 5, 30, 4],
  '%': [25, 25, 2, 4, 8, 19, 19],
  '&': [12, 18, 20, 8, 21, 18, 13],
  "'": [4, 4, 8, 0, 0, 0, 0],
  '(': [2, 4, 8, 8, 8, 4, 2],
  ')': [8, 4, 2, 2, 2, 4, 8],
  '*': [0, 4, 21, 14, 21, 4, 0],
  '+': [0, 4, 4, 31, 4, 4, 0],
  ',': [0, 0, 0, 0, 4, 4, 8],
  '-': [0, 0, 0, 31, 0, 0, 0],
  '.': [0, 0, 0, 0, 0, 12, 12],
  '/': [1, 1, 2, 4, 8, 16, 16],
  '0': [14, 17, 19, 21, 25, 17, 14],
  '1': [4, 12, 4, 4, 4, 4, 14],
  '2': [14, 17, 1, 2, 4, 8, 31],
  '3': [31, 2, 4, 2, 1, 17, 14],
  '4': [2, 6, 10, 18, 31, 2, 2],
  '5': [31, 16, 30, 1, 1, 17, 14],
  '6': [6, 8, 16, 30, 17, 17, 14],
  '7': [31, 1, 2, 4, 8, 8, 8],
  '8': [14, 17, 17, 14, 17, 17, 14],
  '9': [14, 17, 17, 15, 1, 2, 12],
  ':': [0, 12, 12, 0, 12, 12, 0],
  ';': [0, 12, 12, 0, 12, 4, 8],
  '=': [0, 0, 31, 0, 31, 0, 0],
  '?': [14, 17, 1, 2, 4, 0, 4],
  '@': [14, 17, 23, 21, 23, 16, 14],
  A: [14, 17, 17, 31, 17, 17, 17],
  B: [30, 17, 17, 30, 17, 17, 30],
  C: [14, 17, 16, 16, 16, 17, 14],
  D: [28, 18, 17, 17, 17, 18, 28],
  E: [31, 16, 16, 30, 16, 16, 31],
  F: [31, 16, 16, 30, 16, 16, 16],
  G: [14, 17, 16, 23, 17, 17, 15],
  H: [17, 17, 17, 31, 17, 17, 17],
  I: [14, 4, 4, 4, 4, 4, 14],
  J: [7, 2, 2, 2, 2, 18, 12],
  K: [17, 18, 20, 24, 20, 18, 17],
  L: [16, 16, 16, 16, 16, 16, 31],
  M: [17, 27, 21, 21, 17, 17, 17],
  N: [17, 25, 21, 19, 17, 17, 17],
  O: [14, 17, 17, 17, 17, 17, 14],
  P: [30, 17, 17, 30, 16, 16, 16],
  Q: [14, 17, 17, 17, 21, 18, 13],
  R: [30, 17, 17, 30, 20, 18, 17],
  S: [15, 16, 16, 14, 1, 1, 30],
  T: [31, 4, 4, 4, 4, 4, 4],
  U: [17, 17, 17, 17, 17, 17, 14],
  V: [17, 17, 17, 17, 17, 10, 4],
  W: [17, 17, 17, 21, 21, 27, 17],
  X: [17, 17, 10, 4, 10, 17, 17],
  Y: [17, 17, 10, 4, 4, 4, 4],
  Z: [31, 1, 2, 4, 8, 16, 31],
};

export function resolveRasterMetrics(r) {
  const settings = readActiveSettings();
  const paperWidth = r.paperWidth || settings.paperWidth || '80mm';
  const density = r.density || settings.density || 'normal';
  const cutMode = r.cutMode || settings.cutMode || 'partial';
  const marginTrim = r.marginTrim || settings.marginTrim || 'standard';
  const widthDots = paperWidth === '58mm' ? 384 : STAR_RASTER_WIDTH;
  const rowBytes = widthDots / 8;
  const lumThreshold = density === 'extra-dark' ? 205 : (density === 'dark' ? 185 : 160);
  return { paperWidth, density, cutMode, marginTrim, widthDots, rowBytes, lumThreshold };
}

function rasterizeReceiptWithCanvas(r) {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
  const { widthDots, rowBytes, lumThreshold, paperWidth, marginTrim } = resolveRasterMetrics(r);
  const canvas = document.createElement('canvas');
  canvas.width = widthDots;
  const ctx = canvas.getContext ? canvas.getContext('2d') : null;
  if (!ctx || typeof ctx.getImageData !== 'function') return null;

  const isNarrow = paperWidth === '58mm';
  const isCompact = marginTrim === 'compact';
  const PAD_X = isNarrow ? 10 : 16;
  const INNER_W = widthDots - PAD_X * 2;
  const tpl = r.templateId || '';
  const isClassic = tpl === 'classic-casino';
  const isMspt = tpl === 'championship-mspt';
  const isPro = tpl === 'modern-high-contrast';
  const FONT_SERIF = ["'Times New Roman'", 'Georgia', 'serif'].join(', ');
  const FONT_SANS = ['Arial', 'Helvetica', 'sans-serif'].join(', ');
  const bodyFamily = (isClassic || isMspt) ? FONT_SERIF : FONT_SANS;
  const scaleFactor = isNarrow ? 0.74 : 1;
  const fontSz = (px) => Math.max(12, Math.round(px * scaleFactor));
  const dim = (px) => Math.max(2, Math.round(px * scaleFactor));
  const sz = fontSz;

  const ops = [];
  let y = isCompact ? 8 : 18;

  const pushWrapped = (text, font, lineH, align = 'center', maxW = INNER_W) => {
    ctx.font = font;
    const words = sanitizeCanvasText(text).trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) return;
    let line = '';
    for (const w of words) {
      const test = line ? `${line} ${w}` : w;
      if (ctx.measureText(test).width > maxW && line) {
        ops.push({ type: 'text', text: line, font, y, align, maxWidth: maxW });
        y += lineH;
        line = w;
      } else {
        line = test;
      }
    }
    if (line) {
      ops.push({ type: 'text', text: line, font, y, align, maxWidth: maxW });
      y += lineH;
    }
  };

  if (r.isReprint) {
    ops.push({ type: 'banner', text: sanitizeCanvasText(r.reprintBanner), y, height: dim(36), font: `900 ${fontSz(22)}px ${FONT_SANS}` });
    y += dim(44);
  }

  if (r.venueName) {
    pushWrapped(
      r.venueName.toUpperCase(),
      `900 ${sz(isClassic || isMspt ? 32 : 34)}px ${bodyFamily}`,
      dim(38),
      'center'
    );
  }
  if (r.subtitle) {
    pushWrapped(r.subtitle.toUpperCase(), `600 ${sz(19)}px ${bodyFamily}`, dim(24), 'center');
  }
  if (isMspt && (r.venueName || r.title)) {
    y += 4;
    ops.push({ type: 'double-rule', y });
    y += 12;
  }
  if (r.title) {
    y += 4;
    if (isPro) {
      ops.push({
        type: 'banner',
        text: sanitizeCanvasText(r.title).toUpperCase(),
        y,
        height: dim(42),
        font: `900 ${fontSz(23)}px ${FONT_SANS}`,
      });
      y += dim(50);
    } else {
      pushWrapped(r.title.toUpperCase(), `800 ${sz(24)}px ${bodyFamily}`, dim(30), 'center');
    }
  }
  if (r.eventName) {
    pushWrapped(r.eventName, `700 ${sz(23)}px ${bodyFamily}`, dim(28), 'center');
  }
  if (r.eventSubtitle) {
    pushWrapped(r.eventSubtitle, `600 ${sz(20)}px ${bodyFamily}`, dim(25), 'center');
  }
  if (!isPro && !isMspt && (r.venueName || r.title)) {
    y += 6;
    ops.push({ type: 'rule', y, solid: true });
    y += 14;
  } else if (isMspt) {
    y += 4;
  }

  const shouldShowBoxesAfterLines = isClassic || isMspt;

  const emitSeatBoxes = () => {
    if (r.alternateCallout) {
      y += 6;
      const altH = dim(56);
      ops.push({
        type: 'alternate',
        label: sanitizeCanvasText(r.alternateCallout.label || 'ALTERNATE'),
        value: sanitizeCanvasText(r.alternateCallout.value ?? '--'),
        y,
        height: altH,
        inverted: isPro,
        fontFamily: bodyFamily,
      });
      y += altH + dim(12);
      return;
    }
    if (r.highlightBoxes.length > 0) {
      const count = Math.min(r.highlightBoxes.length, 3);
      const gap = isNarrow ? 14 : 24;
      const boxW = Math.min(isNarrow ? 156 : 208, Math.floor((INNER_W - (count - 1) * gap) / count));
      const totalW = count * boxW + (count - 1) * gap;
      const startX = Math.floor((widthDots - totalW) / 2);
      const headerH = isPro ? dim(32) : dim(28);
      const bodyH = dim(76);
      ops.push({
        type: 'boxes',
        y,
        boxes: r.highlightBoxes.slice(0, count),
        boxW,
        gap,
        startX,
        headerH,
        bodyH,
        invertedHeader: isPro,
        fontFamily: bodyFamily,
      });
      y += headerH + bodyH + dim(14);
      if (!shouldShowBoxesAfterLines) {
        ops.push({ type: 'rule', y, solid: false });
        y += 14;
      }
    }
  };

  if (!shouldShowBoxesAfterLines) {
    emitSeatBoxes();
  }

  if (r.centeredName) {
    y += 4;
    pushWrapped(r.centeredName.toUpperCase(), `900 ${sz(30)}px ${bodyFamily}`, dim(36), 'center');
    y += 6;
  }

  if (r.qrCode && !shouldShowBoxesAfterLines && !isPro) {
    const qrMatrix = buildQrMatrix(r.qrCode);
    if (qrMatrix) {
      const quietModules = 4;
      const totalModules = qrMatrix.size + quietModules * 2;
      const maxQrPx = isNarrow ? 280 : 420;
      const modPx = Math.max(3, Math.floor(maxQrPx / totalModules));
      const qrDrawPx = qrMatrix.size * modPx;
      const quietPx = quietModules * modPx;
      const framePx = qrDrawPx + quietPx * 2;
      const qrX = Math.floor((widthDots - qrDrawPx) / 2);
      ops.push({
        type: 'qr',
        matrix: qrMatrix,
        modPx,
        x: qrX,
        y: y + quietPx,
      });
      y += framePx + 10;
    }
    if (r.qrCaption) {
      pushWrapped(r.qrCaption, `800 ${sz(22)}px monospace`, dim(28), 'center');
      y += 6;
    }
    if (r.lines.length > 0) {
      ops.push({ type: 'rule', y, solid: false });
      y += 14;
    }
  }

  for (const item of r.lines) {
    if (typeof item === 'object') {
      const label = sanitizeCanvasText(item.label ?? item.key ?? '').trim();
      const value = sanitizeCanvasText(item.value ?? '').trim();
      const labelFont = `${item.bold ? 800 : 600} ${fontSz(22)}px ${bodyFamily}`;
      const valueFont = `800 ${fontSz(22)}px ${bodyFamily}`;
      ctx.font = labelFont;
      const labelW = label ? ctx.measureText(label).width : 0;
      ctx.font = valueFont;
      const valueW = value ? ctx.measureText(value).width : 0;
      if (label && value && labelW + valueW + 16 > INNER_W) {
        ops.push({ type: 'text', text: label, font: labelFont, y, align: 'left', maxWidth: INNER_W });
        y += dim(26);
        pushWrapped(value, valueFont, dim(28), 'right', INNER_W);
      } else {
        ops.push({ type: 'kv', label, value, y, bold: Boolean(item.bold), fontFamily: bodyFamily });
        y += dim(30);
      }
    } else {
      const txt = sanitizeCanvasText(item).trim();
      if (/^[-=]{6,}$/.test(txt)) {
        ops.push({ type: 'rule', y: y + 6, solid: txt.startsWith('=') });
        y += 16;
      } else {
        pushWrapped(txt, `600 ${sz(22)}px ${bodyFamily}`, dim(28), 'left');
      }
    }
  }

  if (r.total) {
    y += 4;
    ops.push({ type: 'rule', y, solid: true });
    y += 14;
    const totalLabel = sanitizeCanvasText(r.totalLabel || 'TOTAL');
    const totalValue = sanitizeCanvasText(r.total);
    const totalFont = `900 ${fontSz(26)}px ${bodyFamily}`;
    ctx.font = totalFont;
    const totalLabelW = ctx.measureText(totalLabel).width;
    const totalValueW = ctx.measureText(totalValue).width;
    if (totalLabelW + totalValueW + 16 > INNER_W) {
      const compactTotalFont = `900 ${fontSz(21)}px ${bodyFamily}`;
      ctx.font = compactTotalFont;
      if (ctx.measureText(totalLabel).width + ctx.measureText(totalValue).width + 12 <= INNER_W) {
        ops.push({
          type: 'total',
          label: totalLabel,
          value: totalValue,
          y,
          font: compactTotalFont,
          fontFamily: bodyFamily,
        });
        y += dim(34);
      } else {
        ops.push({ type: 'text', text: totalLabel, font: compactTotalFont, y, align: 'left', maxWidth: INNER_W });
        y += dim(28);
        ops.push({ type: 'text', text: totalValue, font: totalFont, y, align: 'right', maxWidth: INNER_W });
        y += dim(36);
      }
    } else {
      ops.push({
        type: 'total',
        label: totalLabel,
        value: totalValue,
        y,
        font: totalFont,
        fontFamily: bodyFamily,
      });
      y += dim(40);
    }
  }

  if (shouldShowBoxesAfterLines) {
    if (!r.alternateCallout) {
      y += 4;
      ops.push({ type: 'rule', y, solid: true });
      y += 14;
    }
    emitSeatBoxes();
  }

  if (r.receivedLines.length > 0) {
    if (!r.alternateCallout) {
      y += 4;
      ops.push({ type: 'rule', y, solid: true });
      y += 12;
    }
    for (const rl of r.receivedLines) {
      pushWrapped(rl, `600 ${sz(20)}px ${bodyFamily}`, dim(26), 'left');
    }
  }

  if (r.ticketNumber) {
    y += 4;
    ops.push({ type: 'rule', y, solid: true });
    y += 10;
    pushWrapped(r.ticketNumber, `900 ${sz(28)}px ${bodyFamily}`, dim(34), 'center');
  }

  if (r.qrCode && (shouldShowBoxesAfterLines || isPro)) {
    const qrMatrix = buildQrMatrix(r.qrCode);
    if (qrMatrix) {
      const quietModules = 3;
      const totalModules = qrMatrix.size + quietModules * 2;
      const maxQrPx = isNarrow ? 210 : 260;
      const modPx = Math.max(3, Math.floor(maxQrPx / totalModules));
      const qrDrawPx = qrMatrix.size * modPx;
      const quietPx = quietModules * modPx;
      const framePx = qrDrawPx + quietPx * 2;
      const qrX = Math.floor((widthDots - qrDrawPx) / 2);
      ops.push({ type: 'qr', matrix: qrMatrix, modPx, x: qrX, y: y + quietPx });
      y += framePx + 6;
    }
    if (r.qrCaption) {
      pushWrapped(r.qrCaption, `700 ${sz(16)}px monospace`, dim(20), 'center');
    }
  }

  if (r.barcode1d) {
    try {
      const encoded128 = encodeCode128B(r.barcode1d);
      const quietModules = 8;
      const totalMod = encoded128.totalModules + quietModules * 2;
      const modPx = Math.max(1, Math.min(3, Math.floor((INNER_W - 8) / totalMod)));
      const drawW = encoded128.totalModules * modPx;
      const startX = Math.floor((widthDots - drawW) / 2);
      const barH = dim(62);
      y += 6;
      ops.push({ type: 'code128', widths: encoded128.widths, modPx, x: startX, y, height: barH });
      y += barH + 6;
      pushWrapped(r.barcodeCaption || r.barcode1d, `700 ${sz(16)}px monospace`, dim(20), 'center');
    } catch { /* skip non-ASCII 1D barcode */ }
  }

  if (r.calibrationSwatches) {
    y += 8;
    ops.push({ type: 'calibration', y, widthDots, padX: PAD_X, innerW: INNER_W, isNarrow, fontFamily: FONT_SANS, fontSz });
    y += dim(104);
  }

  if (r.mediaRelease) {
    y += 6;
    ops.push({ type: 'rule', y, solid: true });
    y += 10;
    pushWrapped(r.mediaRelease, `400 ${sz(16)}px ${bodyFamily}`, dim(20), 'center');
  }

  if (r.disclaimer) {
    y += 4;
    pushWrapped(r.disclaimer, `400 ${sz(16)}px ${bodyFamily}`, dim(20), 'center');
  }

  if (r.dualSignatures && r.dualSignatures.length > 0) {
    for (const sigCaption of r.dualSignatures) {
      y += isCompact ? 22 : 30;
      ops.push({ type: 'rule', y, solid: true });
      y += 8;
      pushWrapped(sigCaption.toUpperCase(), `600 ${sz(15)}px ${bodyFamily}`, dim(20), 'center');
    }
  } else if (r.signatureLine) {
    y += isCompact ? 20 : 28;
    ops.push({ type: 'rule', y, solid: true });
    y += 8;
    pushWrapped(r.signatureCaption.toUpperCase(), `600 ${sz(15)}px ${bodyFamily}`, dim(20), 'center');
  }

  if (r.footer.length > 0) {
    y += 4;
    ops.push({ type: 'rule', y, solid: false });
    y += 12;
    for (const fl of r.footer) {
      pushWrapped(fl, `600 ${sz(18)}px ${bodyFamily}`, dim(24), 'center');
    }
  }

  if (r.isReprint) {
    y += 6;
    pushWrapped(r.reprintBanner, `900 ${sz(22)}px ${FONT_SANS}`, dim(28), 'center');
  }

  if (r.copyLabel) {
    y += 6;
    pushWrapped(r.copyLabel.toUpperCase(), `800 ${sz(20)}px ${bodyFamily}`, dim(26), 'center');
  }

  y += isCompact ? 18 : 40;
  const height = Math.max(80, Math.min(y, 4096));
  canvas.height = height;

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, widthDots, height);
  ctx.fillStyle = '#000000';
  ctx.strokeStyle = '#000000';
  ctx.textBaseline = 'top';

  for (const op of ops) {
    if (op.type === 'text') {
      ctx.fillStyle = '#000000';
      ctx.font = op.font;
      ctx.textBaseline = 'top';
      ctx.textAlign = op.align === 'center' ? 'center' : (op.align === 'right' ? 'right' : 'left');
      const xPos = op.align === 'center' ? widthDots / 2 : (op.align === 'right' ? widthDots - PAD_X : PAD_X);
      ctx.fillText(op.text, xPos, op.y, op.maxWidth || INNER_W);
    } else if (op.type === 'banner') {
      ctx.fillStyle = '#000000';
      ctx.fillRect(PAD_X, op.y, INNER_W, op.height);
      ctx.fillStyle = '#FFFFFF';
      ctx.font = op.font;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(op.text, widthDots / 2, op.y + Math.round(op.height / 2) + 1, INNER_W - 12);
      ctx.textBaseline = 'top';
      ctx.fillStyle = '#000000';
    } else if (op.type === 'double-rule') {
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(PAD_X, op.y);
      ctx.lineTo(widthDots - PAD_X, op.y);
      ctx.moveTo(PAD_X, op.y + 5);
      ctx.lineTo(widthDots - PAD_X, op.y + 5);
      ctx.stroke();
    } else if (op.type === 'rule') {
      ctx.lineWidth = op.solid ? 3 : 2;
      ctx.setLineDash(op.solid ? [] : [8, 6]);
      ctx.beginPath();
      ctx.moveTo(PAD_X, op.y);
      ctx.lineTo(widthDots - PAD_X, op.y);
      ctx.stroke();
      ctx.setLineDash([]);
    } else if (op.type === 'alternate') {
      const altH = op.height || dim(56);
      const midY = op.y + Math.round(altH / 2) + 1;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      if (op.inverted) {
        ctx.fillStyle = '#000000';
        ctx.fillRect(PAD_X, op.y, INNER_W, altH);
        ctx.fillStyle = '#FFFFFF';
        ctx.font = `900 ${fontSz(30)}px ${op.fontFamily}`;
        ctx.fillText(`${op.label.toUpperCase()}   ${op.value}`, widthDots / 2, midY, INNER_W - 16);
        ctx.fillStyle = '#000000';
      } else {
        ctx.lineWidth = 3;
        ctx.strokeRect(PAD_X, op.y, INNER_W, altH);
        ctx.font = `900 ${fontSz(30)}px ${op.fontFamily}`;
        ctx.fillText(`${op.label}   ${op.value}`, widthDots / 2, midY, INNER_W - 16);
      }
      ctx.textBaseline = 'top';
    } else if (op.type === 'boxes') {
      const headerH = op.headerH || dim(30);
      const bodyH = op.bodyH || dim(76);
      op.boxes.forEach((box, idx) => {
        const bx = op.startX + idx * (op.boxW + op.gap);
        const cx = bx + op.boxW / 2;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        if (op.invertedHeader) {
          ctx.fillStyle = '#000000';
          ctx.fillRect(bx, op.y, op.boxW, headerH);
          ctx.fillStyle = '#FFFFFF';
          ctx.font = `800 ${fontSz(18)}px ${FONT_SANS}`;
          ctx.fillText(
            sanitizeCanvasText(box.label || '').toUpperCase(),
            cx,
            op.y + Math.round(headerH / 2) + 1,
            op.boxW - 10
          );
          ctx.fillStyle = '#000000';
          ctx.lineWidth = 4;
          ctx.strokeRect(bx, op.y + headerH, op.boxW, bodyH);
          ctx.font = `900 ${fontSz(52)}px ${FONT_SANS}`;
          ctx.fillText(
            sanitizeCanvasText(box.value ?? '--'),
            cx,
            op.y + headerH + Math.round(bodyH / 2) + 2,
            op.boxW - 12
          );
        } else {
          ctx.fillStyle = '#000000';
          ctx.font = `800 ${fontSz(20)}px ${op.fontFamily}`;
          ctx.fillText(
            sanitizeCanvasText(box.label || ''),
            cx,
            op.y + Math.round(headerH / 2),
            op.boxW - 8
          );
          ctx.lineWidth = 4;
          ctx.strokeRect(bx, op.y + headerH, op.boxW, bodyH);
          ctx.font = `900 ${fontSz(50)}px ${op.fontFamily}`;
          ctx.fillText(
            sanitizeCanvasText(box.value ?? '--'),
            cx,
            op.y + headerH + Math.round(bodyH / 2) + 2,
            op.boxW - 12
          );
        }
        ctx.textBaseline = 'top';
      });
    } else if (op.type === 'code128') {
      ctx.fillStyle = '#000000';
      let bx = op.x;
      for (let i = 0; i < op.widths.length; i += 1) {
        const w = op.widths[i] * op.modPx;
        if (i % 2 === 0) {
          ctx.fillRect(bx, op.y, w, op.height);
        }
        bx += w;
      }
    } else if (op.type === 'calibration') {
      const startX = op.padX;
      const rightX = op.widthDots - op.padX;
      ctx.fillStyle = '#000000';
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(startX, op.y + 8);
      ctx.lineTo(rightX, op.y + 8);
      ctx.stroke();
      const ticks = op.isNarrow ? 6 : 9;
      for (let t = 0; t <= ticks; t += 1) {
        const tx = Math.round(startX + (t * (rightX - startX)) / ticks);
        ctx.beginPath();
        ctx.moveTo(tx, op.y);
        ctx.lineTo(tx, op.y + (t === 0 || t === ticks ? 18 : 12));
        ctx.stroke();
      }
      const gap = 10;
      const swW = Math.floor((op.innerW - gap * 2) / 3);
      const swY = op.y + 24;
      const swH = 38;
      const labels = ['NORMAL', 'DARK', 'X-DARK'];
      labels.forEach((lbl, idx) => {
        const sx = startX + idx * (swW + gap);
        ctx.lineWidth = 2;
        ctx.strokeRect(sx, swY, swW, swH);
        const step = idx === 0 ? 4 : (idx === 1 ? 2 : 1);
        for (let py = swY + 4; py < swY + swH - 4; py += step) {
          for (let px = sx + 4; px < sx + swW - 4; px += step) {
            ctx.fillRect(px, py, 1, 1);
          }
        }
        ctx.font = `800 ${op.fontSz(14)}px ${op.fontFamily}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(lbl, sx + swW / 2, swY + swH + 4, swW);
      });
      ctx.font = `700 ${op.fontSz(13)}px ${op.fontFamily}`;
      ctx.textAlign = 'center';
      ctx.fillText('--- CUTTER ALIGNMENT MARK ---', op.widthDots / 2, swY + swH + 22, op.innerW);
    } else if (op.type === 'qr') {
      const { matrix, modPx, x, y: qy } = op;
      ctx.fillStyle = '#000000';
      for (let my = 0; my < matrix.size; my++) {
        for (let mx = 0; mx < matrix.size; mx++) {
          if (matrix.data[my * matrix.size + mx]) {
            ctx.fillRect(x + mx * modPx, qy + my * modPx, modPx, modPx);
          }
        }
      }
    } else if (op.type === 'kv') {
      ctx.fillStyle = '#000000';
      ctx.textBaseline = 'top';
      ctx.font = `${op.bold ? 800 : 600} ${fontSz(22)}px ${op.fontFamily}`;
      ctx.textAlign = 'left';
      ctx.fillText(op.label, PAD_X, op.y, INNER_W);
      ctx.font = `800 ${fontSz(22)}px ${op.fontFamily}`;
      ctx.textAlign = 'right';
      ctx.fillText(op.value, widthDots - PAD_X, op.y, INNER_W);
    } else if (op.type === 'total') {
      ctx.fillStyle = '#000000';
      ctx.textBaseline = 'top';
      ctx.font = op.font || `900 ${fontSz(26)}px ${op.fontFamily}`;
      ctx.textAlign = 'left';
      ctx.fillText(op.label, PAD_X, op.y, INNER_W);
      ctx.textAlign = 'right';
      ctx.fillText(op.value, widthDots - PAD_X, op.y, INNER_W);
    }
  }

  const img = ctx.getImageData(0, 0, widthDots, height).data;
  const rows = [];
  for (let rowY = 0; rowY < height; rowY++) {
    const rowBytesBuf = new Uint8Array(rowBytes);
    const rowOffset = rowY * widthDots * 4;
    for (let x = 0; x < widthDots; x++) {
      const p = rowOffset + x * 4;
      const lum = (img[p] * 77 + img[p + 1] * 150 + img[p + 2] * 29) >> 8;
      if (lum < lumThreshold) {
        rowBytesBuf[x >> 3] |= 0x80 >> (x & 7);
      }
    }
    rows.push(rowBytesBuf);
  }
  return { rows, rowBytes };
}

function rasterizeReceiptPureJs(r) {
  const { widthDots, rowBytes, paperWidth, marginTrim } = resolveRasterMetrics(r);
  const isCompact = marginTrim === 'compact';
  const maxCols = paperWidth === '58mm' ? 24 : 36;
  const textLines = [];
  if (r.isReprint) textLines.push({ text: r.reprintBanner, scale: 2, center: true, inverted: true });
  if (r.venueName) textLines.push({ text: r.venueName.toUpperCase(), scale: paperWidth === '58mm' ? 2 : 3, center: true });
  if (r.subtitle) textLines.push({ text: r.subtitle.toUpperCase(), scale: 2, center: true });
  if (r.title) textLines.push({ text: r.title.toUpperCase(), scale: 2, center: true, inverted: r.templateId === 'modern-high-contrast' });
  if (r.eventName) {
    for (const ln of wrapAsciiLines(r.eventName, maxCols)) textLines.push({ text: ln, scale: 2, center: true });
  }
  if (r.eventSubtitle) {
    for (const ln of wrapAsciiLines(r.eventSubtitle, maxCols)) textLines.push({ text: ln, scale: 2, center: true });
  }
  if (r.venueName || r.title) textLines.push({ rule: true });
  if (r.alternateCallout) {
    textLines.push({
      text: `${sanitizeAscii(r.alternateCallout.label || 'ALTERNATE').toUpperCase()} ${sanitizeAscii(r.alternateCallout.value ?? '--')}`,
      scale: paperWidth === '58mm' ? 2 : 3,
      center: true,
      inverted: r.templateId === 'modern-high-contrast',
    });
    textLines.push({ rule: true });
  } else if (r.highlightBoxes.length > 0) {
    const line = r.highlightBoxes
      .map((b) => `${sanitizeAscii(b.label || '').toUpperCase()} ${sanitizeAscii(b.value ?? '--')}`)
      .join('  ');
    textLines.push({ text: line, scale: paperWidth === '58mm' ? 2 : 3, center: true });
    textLines.push({ rule: true });
  }
  if (r.centeredName) {
    textLines.push({ text: r.centeredName.toUpperCase(), scale: paperWidth === '58mm' ? 2 : 3, center: true });
  }
  if (r.qrCode) {
    const qrMatrix = buildQrMatrix(r.qrCode);
    if (qrMatrix) {
      textLines.push({ qrMatrix });
    }
    if (r.qrCaption) {
      textLines.push({ text: r.qrCaption, scale: 2, center: true });
    }
    if (r.lines.length > 0) textLines.push({ rule: true });
  }
  for (const item of r.lines) {
    if (typeof item === 'object') {
      const lbl = sanitizeAscii(item.label ?? item.key ?? '').trim();
      const val = sanitizeAscii(item.value ?? '').trim();
      if (lbl && val && lbl.length + val.length + 1 > maxCols) {
        textLines.push({ text: lbl, scale: 2, center: false });
        for (const vLine of wrapAsciiLines(val, maxCols)) {
          textLines.push({ text: vLine, scale: 2, center: false });
        }
      } else {
        textLines.push({ text: formatKeyValueLine(lbl, val, maxCols), scale: 2, center: false });
      }
    } else {
      for (const ln of wrapAsciiLines(String(item), maxCols)) textLines.push({ text: ln, scale: 2, center: false });
    }
  }
  if (r.total) {
    textLines.push({ rule: true });
    textLines.push({ text: formatKeyValueLine(r.totalLabel || 'TOTAL', r.total, maxCols), scale: 2, center: false });
  }
  if (r.receivedLines.length > 0) {
    textLines.push({ rule: true });
    for (const rl of r.receivedLines) {
      for (const ln of wrapAsciiLines(rl, maxCols)) textLines.push({ text: ln, scale: 2, center: false });
    }
  }
  if (r.ticketNumber) {
    textLines.push({ rule: true });
    textLines.push({ text: r.ticketNumber, scale: 2, center: true });
  }
  if (r.mediaRelease) {
    textLines.push({ rule: true });
    for (const ln of wrapAsciiLines(r.mediaRelease, maxCols)) textLines.push({ text: ln, scale: 1, center: true });
  }
  if (r.disclaimer) {
    for (const ln of wrapAsciiLines(r.disclaimer, maxCols)) textLines.push({ text: ln, scale: 1, center: true });
  }
  if (r.signatureLine) {
    textLines.push({ rule: true });
    textLines.push({ text: r.signatureCaption.toUpperCase(), scale: 1, center: true });
  }
  if (r.footer.length > 0) {
    textLines.push({ rule: true });
    for (const fl of r.footer) {
      for (const ln of wrapAsciiLines(fl, maxCols)) textLines.push({ text: ln, scale: 2, center: true });
    }
  }
  if (r.isReprint) {
    textLines.push({ text: r.reprintBanner, scale: 2, center: true });
  }
  if (r.copyLabel) {
    textLines.push({ text: r.copyLabel.toUpperCase(), scale: 2, center: true });
  }

  const rows = [];
  const pushBlank = (n) => {
    for (let i = 0; i < n; i++) rows.push(new Uint8Array(rowBytes));
  };

  pushBlank(isCompact ? 4 : 12);
  for (const entry of textLines) {
    if (entry.qrMatrix) {
      const m = entry.qrMatrix;
      const quietModules = 4;
      const maxQrPx = paperWidth === '58mm' ? 280 : 420;
      const modPx = Math.max(3, Math.floor(maxQrPx / (m.size + quietModules * 2)));
      const qrDrawPx = m.size * modPx;
      const startX = Math.floor((widthDots - qrDrawPx) / 2);
      pushBlank(quietModules * modPx);
      for (let my = 0; my < m.size; my++) {
        const rowBytesBuf = new Uint8Array(rowBytes);
        for (let mx = 0; mx < m.size; mx++) {
          if (m.data[my * m.size + mx]) {
            const px0 = startX + mx * modPx;
            for (let dx = 0; dx < modPx; dx++) {
              const px = px0 + dx;
              if (px >= 0 && px < widthDots) {
                rowBytesBuf[px >> 3] |= 0x80 >> (px & 7);
              }
            }
          }
        }
        for (let dy = 0; dy < modPx; dy++) {
          rows.push(rowBytesBuf);
        }
      }
      pushBlank(quietModules * modPx);
      continue;
    }
    if (entry.rule) {
      const ruleRow = new Uint8Array(rowBytes);
      for (let x = 12; x < widthDots - 12; x++) {
        ruleRow[x >> 3] |= 0x80 >> (x & 7);
      }
      rows.push(ruleRow, ruleRow);
      pushBlank(isCompact ? 4 : 8);
      continue;
    }
    const scale = entry.scale || 2;
    const str = sanitizeAscii(entry.text).toUpperCase();
    const charW = 6 * scale;
    const maxChars = Math.max(1, Math.floor((widthDots - 24) / charW));
    const clipped = str.slice(0, maxChars);
    const totalPx = clipped.length * charW;
    const startX = entry.center ? Math.max(12, Math.floor((widthDots - totalPx) / 2)) : 12;

    if (entry.inverted) {
      const padBar = new Uint8Array(rowBytes);
      for (let x = 12; x < widthDots - 12; x++) padBar[x >> 3] |= 0x80 >> (x & 7);
      rows.push(padBar, padBar, padBar, padBar);
    }
    for (let gy = 0; gy < 7; gy++) {
      const rowBytesBuf = new Uint8Array(rowBytes);
      if (entry.inverted) {
        for (let x = 12; x < widthDots - 12; x++) rowBytesBuf[x >> 3] |= 0x80 >> (x & 7);
      }
      for (let ci = 0; ci < clipped.length; ci++) {
        const glyph = MINI_FONT_5X7[clipped[ci]] || MINI_FONT_5X7[' '];
        const bits = glyph[gy] || 0;
        const gx0 = startX + ci * charW;
        for (let bx = 0; bx < 5; bx++) {
          if (bits & (1 << (4 - bx))) {
            for (let sx = 0; sx < scale; sx++) {
              const px = gx0 + bx * scale + sx;
              if (px >= 0 && px < widthDots) {
                if (entry.inverted) {
                  rowBytesBuf[px >> 3] &= ~(0x80 >> (px & 7));
                } else {
                  rowBytesBuf[px >> 3] |= 0x80 >> (px & 7);
                }
              }
            }
          }
        }
      }
      for (let sy = 0; sy < scale; sy++) {
        rows.push(rowBytesBuf);
      }
    }
    if (entry.inverted) {
      const padBar = new Uint8Array(rowBytes);
      for (let x = 12; x < widthDots - 12; x++) padBar[x >> 3] |= 0x80 >> (x & 7);
      rows.push(padBar, padBar, padBar, padBar);
    }
    pushBlank(isCompact ? 3 : 6);
  }
  pushBlank(isCompact ? 8 : 24);
  return { rows, rowBytes };
}

function isAllZeroRow(row) {
  if (!row) return true;
  for (let i = 0; i < row.length; i += 1) {
    if (row[i] !== 0) return false;
  }
  return true;
}

export function decodeStarGraphicRasterStats(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  let totalDotRows = 0;
  let skippedBlankRows = 0;
  let rasterRowCommands = 0;
  let cutMode = 'partial';
  for (let i = 0; i < u8.length; i += 1) {
    if (u8[i] === ESC && u8[i + 1] === 0x2a && u8[i + 2] === 0x72) {
      const cmd = u8[i + 3];
      if (cmd === 0x45) {
        let j = i + 4;
        let digits = '';
        while (j < u8.length && u8[j] !== 0x00) {
          digits += String.fromCharCode(u8[j]);
          j += 1;
        }
        if (digits === '9') cutMode = 'full';
        i = j;
        continue;
      }
      if (cmd === 0x59) {
        let j = i + 4;
        let digits = '';
        while (j < u8.length && u8[j] !== 0x00) {
          digits += String.fromCharCode(u8[j]);
          j += 1;
        }
        const n = Number.parseInt(digits, 10) || 0;
        if (n > 0) {
          totalDotRows += n;
          skippedBlankRows += n;
        }
        i = j;
        continue;
      }
      if (cmd === 0x50) {
        let j = i + 4;
        while (j < u8.length && u8[j] !== 0x00) j += 1;
        i = j;
        continue;
      }
      i += 3;
      continue;
    }
    if (u8[i] === 0x62 && i + 2 < u8.length) {
      const len = u8[i + 1] | (u8[i + 2] << 8);
      if (i + 3 + len <= u8.length) {
        totalDotRows += 1;
        rasterRowCommands += 1;
        i += 2 + len;
      }
    }
  }
  return { totalDotRows, skippedBlankRows, rasterRowCommands, cutMode };
}

export function buildStarGraphicReceipt(receipt = {}, logoRows = []) {
  const r = normalizeReceipt(receipt);
  const { cutMode } = resolveRasterMetrics(r);
  const rendered = rasterizeReceiptWithCanvas(r) || rasterizeReceiptPureJs(r);
  const { rowBytes } = rendered;
  const rows = [...logoRows, ...rendered.rows];

  const eotCutSeq = cutMode === 'full'
    ? [ESC, 0x2a, 0x72, 0x45, 0x39, 0x00]
    : [ESC, 0x2a, 0x72, 0x45, 0x31, 0x33, 0x00];

  const header = [
    ESC, 0x2a, 0x72, 0x52,
    ESC, 0x2a, 0x72, 0x41,
    ESC, 0x2a, 0x72, 0x50, 0x30, 0x00,
    ...eotCutSeq,
  ];
  const trailer = [
    ESC, 0x0c, 0x04,
    ESC, 0x2a, 0x72, 0x42,
  ];

  const chunks = [new Uint8Array(header)];
  let totalLen = header.length + trailer.length;
  const rowStride = 3 + rowBytes;

  let i = 0;
  while (i < rows.length) {
    if (i > 0 && isAllZeroRow(rows[i])) {
      let blankRun = 1;
      while (i + blankRun < rows.length && isAllZeroRow(rows[i + blankRun])) {
        blankRun += 1;
      }
      if (blankRun >= 3) {
        const digits = String(blankRun);
        const moveCmd = new Uint8Array(5 + digits.length);
        moveCmd[0] = ESC;
        moveCmd[1] = 0x2a;
        moveCmd[2] = 0x72;
        moveCmd[3] = 0x59;
        for (let d = 0; d < digits.length; d += 1) {
          moveCmd[4 + d] = digits.charCodeAt(d);
        }
        moveCmd[4 + digits.length] = 0x00;
        chunks.push(moveCmd);
        totalLen += moveCmd.length;
        i += blankRun;
        continue;
      }
    }

    const rowBuf = new Uint8Array(rowStride);
    rowBuf[0] = 0x62;
    rowBuf[1] = rowBytes & 0xff;
    rowBuf[2] = (rowBytes >> 8) & 0xff;
    rowBuf.set(rows[i], 3);
    chunks.push(rowBuf);
    totalLen += rowStride;
    i += 1;
  }

  chunks.push(new Uint8Array(trailer));
  const out = new Uint8Array(totalLen);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

export function extractFallbackReceiptFromEscPos(bytes) {
  const lines = [];
  let current = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b === ESC || b === GS) {
      const next = bytes[i + 1];
      if (next === 0x40) { i += 1; continue; }
      i += 2;
      continue;
    }
    if (b === LF || b === 0x0d) {
      if (current.trim()) lines.push(current.trim());
      current = '';
      continue;
    }
    if (b >= 0x20 && b <= 0x7e) {
      current += String.fromCharCode(b);
    }
  }
  if (current.trim()) lines.push(current.trim());
  return {
    venueName: lines[0] || '',
    title: lines[1] || '',
    lines: lines.slice(2),
  };
}

export function ditherImageDataToMonoRows(rgba, srcWidth, srcHeight, rowBytes, options = {}) {
  const widthDots = rowBytes * 8;
  const threshold = Number.isFinite(options.threshold) ? options.threshold : 148;
  if (!rgba || srcWidth <= 0 || srcHeight <= 0 || widthDots <= 0) return [];

  let borderSamples = 0;
  let darkBorderSamples = 0;
  for (let y = 0; y < srcHeight; y += 1) {
    for (let x = 0; x < srcWidth; x += 1) {
      if (y !== 0 && y !== srcHeight - 1 && x !== 0 && x !== srcWidth - 1) continue;
      const p = (y * srcWidth + x) * 4;
      const a = rgba[p + 3];
      if (a < 24) continue;
      borderSamples += 1;
      const lum = rgba[p] * 0.299 + rgba[p + 1] * 0.587 + rgba[p + 2] * 0.114;
      if (lum < 58) darkBorderSamples += 1;
    }
  }
  const invertDarkBg = options.autoInvertDarkBg !== false
    && borderSamples >= 8
    && (darkBorderSamples / borderSamples) >= 0.7;

  const gray = new Float32Array(srcWidth * srcHeight);
  let minX = srcWidth;
  let minY = srcHeight;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < srcHeight; y += 1) {
    for (let x = 0; x < srcWidth; x += 1) {
      const p = (y * srcWidth + x) * 4;
      const a = rgba[p + 3] / 255;
      let lum = rgba[p] * 0.299 + rgba[p + 1] * 0.587 + rgba[p + 2] * 0.114;
      if (invertDarkBg) lum = 255 - lum;
      const composited = lum * a + 255 * (1 - a);
      gray[y * srcWidth + x] = composited;
      if (composited < 244) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) return [];

  const cropW = maxX - minX + 1;
  const cropH = maxY - minY + 1;
  const maxDrawW = Math.round(widthDots * 0.62);
  const maxDrawH = Number.isFinite(options.maxHeight) ? options.maxHeight : 124;
  const scale = Math.min(maxDrawW / cropW, maxDrawH / cropH, 1.5);
  const outW = Math.max(1, Math.min(widthDots, Math.round(cropW * scale)));
  const outH = Math.max(1, Math.min(maxDrawH, Math.round(cropH * scale)));
  const padLeft = Math.floor((widthDots - outW) / 2);
  const padBottom = Number.isFinite(options.padBottom) ? options.padBottom : 10;

  const work = new Float32Array(outW * outH);
  for (let y = 0; y < outH; y += 1) {
    const sy = Math.min(cropH - 1, Math.floor((y + 0.5) / scale));
    for (let x = 0; x < outW; x += 1) {
      const sx = Math.min(cropW - 1, Math.floor((x + 0.5) / scale));
      work[y * outW + x] = gray[(minY + sy) * srcWidth + (minX + sx)];
    }
  }

  const rows = [];
  for (let y = 0; y < outH; y += 1) {
    const row = new Uint8Array(rowBytes);
    for (let x = 0; x < outW; x += 1) {
      const idx = y * outW + x;
      const oldVal = work[idx];
      const isBlack = oldVal < threshold;
      const newVal = isBlack ? 0 : 255;
      if (isBlack) {
        const dx = padLeft + x;
        row[dx >> 3] |= 0x80 >> (dx & 7);
      }
      const err = (oldVal - newVal) / 8;
      if (x + 1 < outW) work[idx + 1] += err;
      if (x + 2 < outW) work[idx + 2] += err;
      if (y + 1 < outH) {
        const nextRow = idx + outW;
        if (x - 1 >= 0) work[nextRow - 1] += err;
        work[nextRow] += err;
        if (x + 1 < outW) work[nextRow + 1] += err;
      }
      if (y + 2 < outH) work[idx + outW * 2] += err;
    }
    rows.push(row);
  }
  for (let b = 0; b < padBottom; b += 1) {
    rows.push(new Uint8Array(rowBytes));
  }
  return rows;
}
