/**
 * Commander Receipt Templates
 *
 * ONE place that knows what a printed card looks like.
 *
 * WHY THIS EXISTS
 * ---------------
 * The seat-change card was copy-pasted into four screens
 * (td/[tournamentId]/tables.js, players.js, clock.js and
 * tournaments/[id]/break-manager.js). They drifted: three printed a 15px
 * "Dealer's Copy" card with a venue logo, the fourth printed an 12px card with
 * no logo but WITH the from-table and chip count. Every payload carries
 * from_table, from_seat and chips, and three of the four screens threw that
 * data away. A moving player also only ever got a dealer card, never one of
 * their own.
 *
 * Everything here is PURE: these functions build HTML strings and touch no
 * browser API, so the print station, the TD screens and any future server-side
 * renderer all produce byte-identical paper. `printHtml` is the only function
 * that talks to `window`, and it RETURNS FALSE when the popup is blocked so a
 * caller can requeue instead of silently losing the cards.
 */

import { JAQK_INK } from './jaqkReceiptInk';
import { solidReceiptLogo } from './receiptInk';
import { isClubJaqkDemoBrowserSession, dispatchJaqkVirtualPrintPreview } from './clubJaqkDemoSession';
import { capitalizeReceiptLine, capitalizeReceiptText, isLiteralReceiptValue } from './receiptText';
import { receiptArtwork, configuredReceiptLogo, DEFAULT_RECEIPT_LOGO_URL } from './receiptBrand';
import { PREPARED_PRINT_COPY } from './printDeliveryReview';
import { resolveConfiguredReceiptCopies } from './receiptCopyPolicy';
import { REBUY_RECEIPT } from './rebuyReceipt';
import { SEAT_SLIP_HASH_KEY, SEAT_SLIP_REFERENCE_PATTERN } from './seatSlipLink';
import { qrSymbol } from './qrSymbol';
import { buildCode128Svg } from './code128Svg';
import QRCode from 'qrcode';
import { payoutQr } from './payoutScan';

function payoutQrHtml(receipt) {
  const { qrCode, qrCaption } = payoutQr(receipt);
  return qrCode ? '<div style="text-align:center;margin:2mm 0">' + buildQrSvgMarkup(qrCode, 34) + '<div>' + escapeHtml(qrCaption) + '</div></div>' : '';
}

/* ── Escaping ─────────────────────────────────────────────────── */

/**
 * Receipt payloads carry player-supplied names. They are interpolated into a
 * document we then execute, so every value gets escaped.
 */
export function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Only allow image sources we are willing to load into the print window. */
function safeImageUrl(url) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  if (!/^(https?:\/\/|\/|data:image\/)/i.test(raw)) return '';
  return escapeHtml(raw);
}

export function receiptLogoHtml(url, venueName) {
  const logo = escapeHtml(configuredReceiptLogo(receiptArtwork(url, venueName)));
  return logo
    ? `<div class="logo-wrap" style="text-align:center;margin-bottom:2mm"><img src="${logo}" alt="" data-receipt-logo="1" crossorigin="anonymous" style="max-width:28mm;max-height:14mm;object-fit:contain;filter:grayscale(1) contrast(200%)" /></div>`
    : '';
}

const RECEIPT_VERIFY_TOKEN_RE = /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const DEFAULT_RECEIPT_PUBLIC_ORIGIN = 'https://commander.smarter.poker';

function resolveClientReceiptOrigin() {
  if (typeof window !== 'undefined' && window.location && /^https?:\/\//i.test(String(window.location.origin || ''))) {
    return String(window.location.origin).replace(/\/+$/, '');
  }
  const envOrigin = String(
    (typeof process !== 'undefined' && process.env && (process.env.COMMANDER_PUBLIC_ORIGIN || process.env.NEXT_PUBLIC_COMMANDER_ORIGIN)) || ''
  ).trim().replace(/\/+$/, '');
  if (/^https?:\/\/[^/\s]+$/i.test(envOrigin)) return envOrigin;
  return DEFAULT_RECEIPT_PUBLIC_ORIGIN;
}

export function resolveSeatSlipVerificationUrl(reference) {
  if (typeof reference !== 'string' || !SEAT_SLIP_REFERENCE_PATTERN.test(reference)) return '';
  return `${resolveClientReceiptOrigin()}/commander/verify-receipt${SEAT_SLIP_HASH_KEY}${reference}`;
}

const SEAT_SLIP_VERIFY_CAPTION = 'Staff: Scan To Check Current Seat';

/**
 * Pure client-safe verification URL resolver for printed receipts and thermal
 * QR payloads. Accepts a pre-built safe verification URL or a signed `v1.*.*`
 * token and always returns an absolute `https://` URL (or '' when absent/invalid)
 * so phone cameras can open scanned thermal/HTML QR codes directly.
 */
export function resolveReceiptVerificationUrl(receipt) {
  if (!receipt || typeof receipt !== 'object') return '';
  const directUrl = String(
    receipt.verification_url ?? receipt.verificationUrl ?? receipt.qr_verify_url ?? ''
  ).trim();
  if (directUrl) {
    if (/^https?:\/\/[^/\s]+\/commander\/verify-receipt\?t=[A-Za-z0-9_.%-]+$/i.test(directUrl)) {
      return directUrl;
    }
    if (/^\/commander\/verify-receipt\?t=[A-Za-z0-9_.%-]+$/i.test(directUrl)) {
      return `${resolveClientReceiptOrigin()}${directUrl}`;
    }
  }
  const token = String(receipt.verification_token ?? receipt.verificationToken ?? '').trim();
  if (token && RECEIPT_VERIFY_TOKEN_RE.test(token)) {
    return `${resolveClientReceiptOrigin()}/commander/verify-receipt?t=${encodeURIComponent(token)}`;
  }
  return '';
}

function renderQrSvgFromModules(modules) {
  const size = modules.size;
  const quiet = 2;
  const dim = size + quiet * 2;
  const parts = [];
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (modules.get(x, y)) parts.push(`M${x + quiet},${y + quiet}h1v1h-1z`);
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" shape-rendering="crispEdges" role="img" aria-label="Verification QR" style="width:28mm;height:28mm;display:inline-block;"><rect width="100%" height="100%" fill="#ffffff"/><path d="${parts.join('')}" fill="#000000"/></svg>`;
}

export function buildReceiptVerificationHtmlBlock(receipt) {
  const verifyUrl = resolveReceiptVerificationUrl(receipt);
  if (!verifyUrl) return '';
  const qrImg = safeImageUrl(receipt?.verification_qr_data_url ?? receipt?.verificationQrDataUrl ?? '');
  const qrBlock = qrImg
    ? `<div style="margin:2mm 0;"><img src="${qrImg}" alt="Verification QR" style="width:28mm;height:28mm;object-fit:contain;" /></div>`
    : `<div data-receipt-qr-slot="${escapeHtml(verifyUrl)}" style="margin:2mm 0;"></div>`;
  return `<div class="verify-block" data-receipt-verification-url="${escapeHtml(verifyUrl)}" style="margin-top:3mm;padding-top:2mm;border-top:1px dashed #000;text-align:center;">
  <div style="font-size:10px;font-weight:bold;letter-spacing:0.5px;">TAMPER-EVIDENT VERIFICATION</div>
  ${qrBlock}
  <div style="font-size:9px;word-break:break-all;margin-top:1mm;">${escapeHtml(verifyUrl)}</div>
</div>`;
}

function receiptVerificationHtmlBlock(receipt) {
  return buildReceiptVerificationHtmlBlock(receipt);
}

/* ── Formatting ───────────────────────────────────────────────── */

function fmtDate(ts) {
  const d = ts ? new Date(ts) : new Date();
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' });
}

function fmtTime(ts) {
  const d = ts ? new Date(ts) : new Date();
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
}

function fmtNumber(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return '';
  return num.toLocaleString();
}

function fmtMoney(v) {
  const num = Number(v);
  if (!Number.isFinite(num)) return '$ 0.00';
  return `$ ${num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function htmlDoc(title, css, body) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8" /><title>${escapeHtml(title)}</title>
<style>
body { text-transform: capitalize; }
.literal-receipt-value { text-transform: none; }
${css}
</style></head><body>
${body}
</body></html>`;
}

/* ── Seat Change Card ─────────────────────────────────────────── */

// Paper the dealer or the house files. It never carries the player's seat ticket.
// Only the dealer's paper authorizes a tournament seat scan. Unknown labels fail closed.
const dealerCopy = label => /^(?:dealer(?:['’]s)?(?: copy)?|copia del crupier)$/i.test(String(label || '').trim());
export const SEAT_TICKET_CAPTION = 'Scan At Your Table To Be Seated';

/**
 * Canonical 80mm seat-change card. Look is the tables.js card (the largest,
 * most legible of the four), extended with the moved-from line and the chip
 * count that every payload already carried.
 */
const SEAT_CHANGE_CSS = `
@page { margin: 0; size: 80mm auto; }
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: Arial, Helvetica, sans-serif; background: #fff; color: #000; font-size: 15px; }
.card { width: 72mm; margin: 0 auto; padding: 7mm 5mm 9mm; border-bottom: 2px dashed #000; page-break-after: always; }
.card:last-child { page-break-after: avoid; border-bottom: none; }
.logo-wrap { text-align: center; margin-bottom: 3mm; }
.logo-wrap img { max-width: 36mm; max-height: 20mm; object-fit: contain; }
.venue-name { text-align: center; font-size: 24px; font-weight: 900; letter-spacing: 1px; text-transform: uppercase; line-height: 1.1; margin-bottom: 1mm; }
.venue-location { text-align: center; font-size: 13px; letter-spacing: 1.5px; text-transform: uppercase; color: #444; margin-bottom: 2mm; }
.receipt-type { text-align: center; font-size: 13px; font-weight: bold; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 1.5mm; }
.tourn-name { text-align: center; font-size: 18px; font-weight: bold; margin-bottom: 4mm; }
.divider { border-top: 1px solid #000; margin: 4mm 0; }
.field-row { display: flex; align-items: baseline; margin: 4mm 0; font-size: 15px; }
.field-label { font-weight: bold; min-width: 20mm; }
.field-val { font-size: 17px; font-weight: bold; text-transform: uppercase; }
.boxes { display: flex; gap: 8mm; justify-content: center; margin: 7mm 0; }
.box-wrap { text-align: center; width: 90px; }
.box-title { font-size: 14px; font-weight: bold; margin-bottom: 1.5mm; }
.box-num { border: 2.5px solid #000; font-size: 30px; font-weight: 900; padding: 3mm 0; width: 90px; display: block; text-align: center; line-height: 1.1; }
.moved-from { text-align: center; font-size: 13px; font-weight: bold; margin-top: -3mm; margin-bottom: 2mm; }
.info-row { display: flex; justify-content: space-between; font-size: 14px; margin: 2mm 0; }
.footer-line { font-size: 13px; margin: 1.5mm 0; }
.customer-copy { text-align: center; font-size: 13px; font-weight: bold; letter-spacing: 1px; margin-top: 4mm; }
`.trim();

const NARROW_SEAT_CHANGE_CSS = `
@page { margin: 0; size: 58mm auto; }
.card { width: 52mm; padding: 4mm 2.5mm 5mm; }
.venue-name { font-size: 18px; letter-spacing: 0.5px; overflow-wrap: anywhere; }
.venue-location, .receipt-type { font-size: 11px; }
.tourn-name { font-size: 15px; overflow-wrap: anywhere; }
.field-label { min-width: 13mm; font-size: 12px; }
.field-val { font-size: 13px; min-width: 0; overflow-wrap: anywhere; }
.boxes { gap: 5mm; margin: 4mm 0; }
.box-wrap, .box-num { width: 18mm; }
.box-title, .moved-from, .footer-line, .customer-copy { font-size: 11px; }
.box-num { font-size: 24px; padding: 2mm 0; }
.info-row { font-size: 12px; }
`.trim();

/** One physical card for one move. */
function seatChangeCardFragment(r, copyLabel) {
  const receipt = r || {};
  const verifyUrl = dealerCopy(copyLabel) && !receipt.seat_ticket && resolveSeatSlipVerificationUrl(receipt.seat_slip_reference);
  const logo = receipt.venueLogoUrl || receipt.venue_logo_url;
  const location = [receipt.venue_city, receipt.venue_state].filter(Boolean).join(', ');
  const buyin = Number(receipt.buyin_amount);
  const hasFrom = receipt.from_table !== null && receipt.from_table !== undefined && receipt.from_table !== '';
  const chips = fmtNumber(receipt.chips);

  return `<div class="card">
  ${receiptLogoHtml(logo, receipt.venue_name || receipt.venueName)}
  <div class="venue-name">${escapeHtml(receipt.venue_name || 'Club')}</div>
  ${location ? `<div class="venue-location">${escapeHtml(location)}</div>` : ''}
  <div class="receipt-type">Tournament Seat Change Card</div>
  <div class="tourn-name">${escapeHtml(receipt.tournament_name || 'Tournament')}${Number.isFinite(buyin) && buyin > 0 ? ` - $${buyin.toLocaleString()}` : ''}</div>
  <div class="divider"></div>
  <div class="field-row"><span class="field-label">Name:</span><span class="field-val">&nbsp;${escapeHtml(receipt.player_name || 'Player')}</span></div>
  <div class="divider"></div>
  <div class="boxes">
    <div class="box-wrap"><div class="box-title">Table</div><span class="box-num">${escapeHtml(receipt.to_table)}</span></div>
    <div class="box-wrap"><div class="box-title">Seat</div><span class="box-num">${escapeHtml(receipt.to_seat)}</span></div>
  </div>
  ${hasFrom ? `<div class="moved-from">Moved From Table ${escapeHtml(receipt.from_table)}, Seat ${escapeHtml(receipt.from_seat)}</div>` : ''}
  ${chips ? `<div class="divider"></div><div class="info-row"><span>Chip Count:</span><span><b>${chips}</b></span></div>` : ''}
  <div class="divider"></div>
  <div class="footer-line">${escapeHtml(fmtDate(receipt.timestamp))}&nbsp;&nbsp;${escapeHtml(fmtTime(receipt.timestamp))}</div>
  ${verifyUrl ? `<div class="logo-wrap">${buildQrSvgMarkup(verifyUrl, 32)}<div>${SEAT_SLIP_VERIFY_CAPTION}</div></div>` : ''}
  ${!dealerCopy(copyLabel) ? '' : seatTicketHtmlBlock(receipt.seat_ticket)}
  <div class="customer-copy">${escapeHtml(copyLabel)}</div>
</div>`;
}

/**
 * Build the full print document for a set of seat-change receipts.
 * One destination dealer card per move, independent of registration copies.
 *
 * @param {Array} receipts
 * @param {object} [options]
 * @param {string} [options.title]
 * @returns {string} HTML document
 */
export function buildSeatChangeCardsHtml(receipts, options = {}) {
  const list = Array.isArray(receipts) ? receipts : [];
  const body = list.map(r => seatChangeCardFragment(r, "Dealer's Copy")).join('\n');

  const paperWidth = options.paperWidth || readStoredPosSettings().paperWidth;
  const css = paperWidth === '58mm' ? `${SEAT_CHANGE_CSS}\n${NARROW_SEAT_CHANGE_CSS}` : SEAT_CHANGE_CSS;
  return htmlDoc(options.title || 'Seat Change Cards', css, body);
}

/* ── Tournament Buy-In Receipt (3 Standard Casino Templates) ──── */

export const TOURNAMENT_RECEIPT_TEMPLATES = Object.freeze([
  Object.freeze({
    id: 'classic-casino',
    name: 'Classic Casino (Boxed)',
    shortName: 'Classic Boxed',
    badge: 'Potawatomi / Wynn Style',
    description: 'Formal casino serif layout with itemized buy-in breakdown, side-by-side boxed Table & Seat cards, centered entry number, and management footer.',
    highlights: ['Boxed Table & Seat Cards', 'Right-Aligned Buy-In Ledger', 'Centered Entry Sequence #'],
  }),
  Object.freeze({
    id: 'championship-mspt',
    name: 'Championship MSPT',
    shortName: 'Championship MSPT',
    badge: 'FireKeepers / WSOP Style',
    description: 'Major-series editorial layout with double-rule header, Flight/Day line, Entry #, Buy-In Method, Alternate callout, Media Likeness Release, and Floor Initials line.',
    highlights: ['Entry # & Buy-In Method', 'Alternate Queue Band', 'Media Release & Initials Line'],
  }),
  Object.freeze({
    id: 'modern-high-contrast',
    name: 'Modern High-Contrast Pro',
    shortName: 'Modern Pro',
    badge: 'Smarter.Poker Casino Pro',
    description: 'High-contrast sans-serif floor layout with heavy-framed header banner, Starting Stack pill, oversized Table & Seat split tiles, and inline Verification QR.',
    highlights: ['Oversized Split Table/Seat Tiles', 'Starting Stack Pill', 'Inline Verification QR'],
  }),
]);

const VALID_TEMPLATE_IDS = new Set(['classic-casino', 'championship-mspt', 'modern-high-contrast']);
export const STANDARD_TOURNAMENT_RECEIPT = 'classic-casino';
const RECEIPT_TEMPLATE_STORAGE_KEY = 'commander_tournament_receipt_template';
const POS_SETTINGS_KEY = 'commander_pos_print_settings';

function getSafeLocalStorage() {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage || null;
  } catch {
    return null;
  }
}
function readStoredPosSettings() {
  const defaults = {
    paperWidth: '80mm',
    density: 'normal',
    receiptLang: 'auto',
    dualCopyTournament: false,
    dualCopyCashier: false,
    cashDrawerKickCashier: false,
    cutMode: 'partial',
    marginTrim: 'standard',
    show1dBarcode: false,
    customDisclaimer: '',
    customMediaRelease: '',
  };
  const storage = getSafeLocalStorage();
  if (!storage) return defaults;
  try {
    const raw = storage.getItem(POS_SETTINGS_KEY);
    if (!raw) return defaults;
    const p = JSON.parse(raw);
    return {
      paperWidth: p?.paperWidth === '58mm' ? '58mm' : '80mm',
      density: p?.density === 'dark' || p?.density === 'extra-dark' ? p.density : 'normal',
      receiptLang: p?.receiptLang === 'es' || p?.receiptLang === 'en' ? p.receiptLang : 'auto',
      dualCopyTournament: Boolean(p?.dualCopyTournament),
      dualCopyCashier: Boolean(p?.dualCopyCashier),
      cashDrawerKickCashier: Boolean(p?.cashDrawerKickCashier),
      cutMode: p?.cutMode === 'full' ? 'full' : 'partial',
      marginTrim: p?.marginTrim === 'compact' ? 'compact' : 'standard',
      show1dBarcode: Boolean(p?.show1dBarcode),
      customDisclaimer: typeof p?.customDisclaimer === 'string' ? p.customDisclaimer.trim().slice(0, 280) : '',
      customMediaRelease: typeof p?.customMediaRelease === 'string' ? p.customMediaRelease.trim().slice(0, 280) : '',
    };
  } catch {
    return defaults;
  }
}

function resolveTemplateId(explicitId) {
  if (explicitId && VALID_TEMPLATE_IDS.has(explicitId)) return explicitId;
  const storage = getSafeLocalStorage();
  if (storage) {
    try {
      const saved = String(storage.getItem(RECEIPT_TEMPLATE_STORAGE_KEY) || '').trim();
      if (VALID_TEMPLATE_IDS.has(saved)) return saved;
    } catch { /* ignore */ }
  }
  return STANDARD_TOURNAMENT_RECEIPT;
}

function resolveReceiptLang(explicitLang) {
  if (explicitLang === 'es' || explicitLang === 'en') return explicitLang;
  const pref = readStoredPosSettings().receiptLang;
  if (pref === 'es' || pref === 'en') return pref;
  const storage = getSafeLocalStorage();
  if (storage) {
    try {
      if (String(storage.getItem('commander_staff_lang') || '').toLowerCase() === 'es') {
        return 'es';
      }
    } catch { /* ignore */ }
  }
  return 'en';
}

/** A rebuy reads as one, not as a buy-in. */
const REBUY_LABELS = {
  en: { receiptTitle: 'TOURNAMENT REBUY RECEIPT', buyIn: 'Rebuy', totalBuyInAmount: 'Total Rebuy Amount' },
  es: { receiptTitle: 'RECIBO DE RECOMPRA DE TORNEO', buyIn: 'Recompra', totalBuyInAmount: 'Total De La Recompra' },
};

export function getReceiptLabels(langArg) {
  const lang = resolveReceiptLang(langArg);
  if (lang === 'es') {
    return {
      lang: 'es',
      receiptTitle: 'RECIBO DE INSCRIPCIÓN',
      tournamentDate: 'Fecha Del Torneo',
      name: 'Nombre',
      memberId: 'ID De Socio',
      entryNumber: 'Número De Entrada',
      startingStack: 'Fichas Iniciales',
      buyIn: 'Inscripción',
      entryFee: 'Cuota De Entrada',
      houseFee: 'Cuota De Casa',
      dealerAddOn: 'Bono Al Crupier',
      totalBuyInAmount: 'Monto Total De Inscripción',
      buyInAmount: 'Monto De Inscripción',
      buyInMethod: 'Método De Pago',
      table: 'Mesa',
      seat: 'Asiento',
      alternate: 'Lista De Espera',
      receivedBy: 'Recibido Por',
      ticketNum: 'Boleto #',
      reprintBanner: '*** REIMPRESIÓN ***',
      initialsLine: 'Iniciales / Firma De Piso',
      verifyCaption: 'Escanear Para Verificar Recibo',
      seatTicketCaption: 'Escanea En Tu Mesa Para Sentarte',
      mediaReleaseFor: (venue) =>
        `El jugador autoriza a ${venue || 'esta sala'} y a sus socios el uso de fotos o video con su imagen sin compensación.`,
      disclaimer:
        'La administración se reserva el derecho de modificar, suspender o cancelar esta promoción a su entera discreción y sin previo aviso.',
      copies: {
        'PLAYER COPY': 'COPIA DEL JUGADOR',
        'HOUSE COPY': 'COPIA DE LA CASA',
        'CASHIER / CASINO COPY': 'COPIA DE CAJA / CASINO',
        'DEALER COPY': 'COPIA DEL CRUPIER',
        'CAGE COPY': 'COPIA DE CAJA',
        'RE-ENTRY COPY': 'COPIA DE REINGRESO',
      },
    };
  }
  return {
    lang: 'en',
    receiptTitle: 'TOURNAMENT BUY-IN RECEIPT',
    tournamentDate: 'Tournament Date',
    name: 'Name',
    memberId: 'Member ID',
    entryNumber: 'Entry Number',
    startingStack: 'Starting Stack',
    buyIn: 'Buy In',
    entryFee: 'Entry Fee',
    houseFee: 'House Fee',
    dealerAddOn: 'Dealer Add On',
    totalBuyInAmount: 'Total Buy In Amount',
    buyInAmount: 'Buy In Amount',
    buyInMethod: 'Buy In Method',
    table: 'Table',
    seat: 'Seat',
    alternate: 'Alternate',
    receivedBy: 'Received By',
    ticketNum: 'Ticket #',
    reprintBanner: '*** REPRINT ***',
    initialsLine: 'Floor / Player Initials',
    verifyCaption: 'Scan To Verify Receipt',
    seatTicketCaption: SEAT_TICKET_CAPTION,
    mediaReleaseFor: (venue) =>
      `Player consents and acknowledges to allow ${venue || 'this venue'} and its partners the right to use all photos or video that may contain player's image or likeness with no compensation.`,
    disclaimer:
      'Management reserves the right to modify, suspend, or cancel this promotion at its sole discretion and without prior notice.',
    copies: {
      'PLAYER COPY': 'PLAYER COPY',
      'HOUSE COPY': 'HOUSE COPY',
      'CASHIER / CASINO COPY': 'CASHIER / CASINO COPY',
      'DEALER COPY': 'DEALER COPY',
      'CAGE COPY': 'CAGE COPY',
      'RE-ENTRY COPY': 'RE-ENTRY COPY',
    },
  };
}

function buildBuyinCss(paperWidth = '80mm') {
  const isNarrow = paperWidth === '58mm';
  const pageMm = isNarrow ? '58mm' : '80mm';
  const bodyMm = isNarrow ? '52mm' : '72mm';
  const padCss = isNarrow ? '3.5mm 2.5mm' : '5mm 4mm';
  return `
@page { margin: 0; size: ${pageMm} auto; }
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: 'Times New Roman', Georgia, serif; margin: 0; padding: 0; background: #fff; color: #000; -webkit-print-color-adjust: exact; }
.receipt { width: ${bodyMm}; padding: ${padCss}; margin: 0 auto; background: #fff; color: #000; page-break-after: always; }
.receipt:last-child { page-break-after: avoid; }
.receipt-pro { font-family: Arial, Helvetica, sans-serif; }
.center { text-align: center; }
.reprint-banner { text-align: center; font-family: Arial, Helvetica, sans-serif; font-size: ${isNarrow ? '12px' : '14px'}; font-weight: 900; letter-spacing: 2px; border: 2.5px double #000; background: #F3F4F6; color: #000; padding: 1.5mm 2mm; margin-bottom: 3mm; text-transform: uppercase; }
.logo-wrap { text-align: center; margin-bottom: 2.5mm; }
.logo-wrap img { max-width: ${isNarrow ? '28mm' : '38mm'}; max-height: ${isNarrow ? '14mm' : '18mm'}; object-fit: contain; }
.venue-name { font-size: ${isNarrow ? '20px' : '26px'}; font-weight: bold; text-transform: uppercase; letter-spacing: 1.5px; margin-bottom: 0.8mm; line-height: 1.15; }
.venue-sub { font-size: ${isNarrow ? '11px' : '13px'}; letter-spacing: 2.5px; text-transform: uppercase; color: #333; margin-bottom: 1.5mm; }
.receipt-title { font-size: ${isNarrow ? '15px' : '19px'}; font-weight: bold; margin: 2.5mm 0 1mm; text-transform: uppercase; letter-spacing: 0.6px; }
.pro-title-bar { text-align: center; font-size: ${isNarrow ? '13px' : '16px'}; font-weight: 900; letter-spacing: 1.2px; text-transform: uppercase; border-top: 3.5px solid #000; border-bottom: 3.5px solid #000; background: #F3F4F6; color: #000; padding: 2mm 1.5mm; margin: 2.5mm 0 2mm; }
.event-name { font-size: ${isNarrow ? '14px' : '17px'}; font-weight: bold; margin: 1mm 0; line-height: 1.25; }
.event-flight { font-size: ${isNarrow ? '12px' : '15px'}; margin: 0.8mm 0 2mm; }
.stack-pill { display: inline-block; border: 2px solid #000; background: #F3F4F6; font-size: ${isNarrow ? '11px' : '13px'}; font-weight: 900; letter-spacing: 0.8px; padding: 1mm 3mm; margin: 1.5mm auto 2.5mm; text-transform: uppercase; }
.event-date { font-size: ${isNarrow ? '13px' : '16px'}; margin: 1.8mm 0; }
.event-date-label { font-weight: bold; }
.player-name { font-size: ${isNarrow ? '14px' : '17px'}; font-weight: bold; margin: 2mm 0 0; }
.player-name-pro { font-size: ${isNarrow ? '17px' : '21px'}; font-weight: 900; text-transform: uppercase; text-align: center; line-height: 1.15; margin: 2mm 0 1mm; }
.player-name-label { font-weight: bold; }
.player-id { font-size: ${isNarrow ? '13px' : '15px'}; margin: 0.5mm 0 1.5mm; padding-left: 3mm; }
.meta-line { font-size: ${isNarrow ? '13px' : '15px'}; margin: 1mm 0; }
.meta-label { font-weight: bold; }
.fin-row { display: flex; justify-content: flex-end; align-items: baseline; font-size: ${isNarrow ? '13px' : '16px'}; line-height: 1.75; }
.fin-label { font-weight: bold; text-align: right; margin-right: 2.5mm; }
.fin-value { min-width: ${isNarrow ? '19mm' : '24mm'}; text-align: right; font-weight: bold; }
.fin-total-row { display: flex; justify-content: flex-end; align-items: baseline; font-size: ${isNarrow ? '15px' : '18px'}; line-height: 1.95; font-weight: bold; }
.fin-total-label { font-weight: bold; text-align: right; margin-right: 2.5mm; }
.fin-total-value { min-width: ${isNarrow ? '19mm' : '24mm'}; text-align: right; font-weight: bold; }
.pro-ledger-row { display: flex; justify-content: space-between; align-items: baseline; font-size: ${isNarrow ? '12px' : '14px'}; line-height: 1.7; }
.pro-ledger-val { font-weight: bold; }
.pro-total-bar { display: flex; justify-content: space-between; align-items: baseline; font-size: ${isNarrow ? '15px' : '18px'}; font-weight: 900; border-top: 2.5px solid #000; border-bottom: 2.5px solid #000; background: #F3F4F6; padding: 1.8mm 2mm; margin: 2mm 0; }
.divider { border-top: 1px solid #000; margin: 2.5mm 0; }
.double-divider { border-top: 3px double #000; margin: 2.5mm 0; }
.seat-grid { display: flex; justify-content: center; gap: ${isNarrow ? '4mm' : '8mm'}; margin: 3.5mm 0; }
.seat-box { text-align: center; }
.seat-box-label { font-size: ${isNarrow ? '14px' : '17px'}; font-weight: bold; margin-bottom: 1mm; }
.seat-box-value { border: 2.5px solid #000; font-size: ${isNarrow ? '32px' : '42px'}; font-weight: bold; min-width: ${isNarrow ? '19mm' : '25mm'}; min-height: ${isNarrow ? '14mm' : '18mm'}; display: flex; align-items: center; justify-content: center; padding: 1.5mm 4mm; line-height: 1.05; }
.pro-seat-tile { border: 3px solid #000; min-width: ${isNarrow ? '20mm' : '27mm'}; text-align: center; }
.pro-seat-head { background: #E5E7EB; border-bottom: 2px solid #000; font-size: ${isNarrow ? '11px' : '13px'}; font-weight: 900; letter-spacing: 2px; text-transform: uppercase; padding: 1.2mm 2mm; }
.pro-seat-val { font-size: ${isNarrow ? '32px' : '42px'}; font-weight: 900; padding: 2mm 3mm; line-height: 1.05; }
.alt-band { display: flex; justify-content: space-between; align-items: baseline; font-size: ${isNarrow ? '20px' : '26px'}; font-weight: bold; padding: 3mm 4mm; margin: 4mm 0; border-top: 1.5px solid #000; border-bottom: 1.5px solid #000; }
.alt-band-pro { text-align: center; border: 3px solid #000; background: #F3F4F6; font-size: ${isNarrow ? '18px' : '24px'}; font-weight: 900; letter-spacing: 1.5px; text-transform: uppercase; padding: 2.5mm 3mm; margin: 3mm 0; }
.received { font-size: ${isNarrow ? '13px' : '15px'}; margin: 1.5mm 0; }
.received-label { font-weight: bold; }
.receipt-num { font-size: ${isNarrow ? '18px' : '22px'}; font-weight: bold; margin: 2mm 0; }
.media-release { font-size: ${isNarrow ? '10px' : '11px'}; color: #222; line-height: 1.35; margin: 2mm 1mm; text-align: center; }
.legal { font-size: ${isNarrow ? '10px' : '11px'}; color: #222; line-height: 1.35; margin: 2mm 1mm; text-align: center; }
.initials-wrap { margin: 4mm 1mm 2mm; }
.initials-line { border-bottom: 1.5px solid #000; height: 7mm; }
.initials-caption { font-size: 10px; text-transform: uppercase; letter-spacing: 1px; margin-top: 1mm; text-align: center; color: #333; }
.copy-label { font-size: ${isNarrow ? '12px' : '14px'}; font-weight: bold; letter-spacing: 2px; text-transform: uppercase; margin-top: 2.5mm; }
`.trim();
}

const COPY_LABEL_MAP = {
  // Receipts queued or saved before 2026-12-24 carry the old names.
  'CUSTOMER COPY': 'PLAYER COPY',
  'DEALER COPY': 'DEALER COPY',
  'CASHIER COPY': 'CAGE COPY',
  'HOUSE COPY': 'HOUSE COPY',
  'CASINO COPY': 'CASHIER / CASINO COPY',
  'RE-ENTRY COPY': 'RE-ENTRY COPY',
};

function resolveCopyLabel(copyLabel, labels) {
  const raw = String(copyLabel || 'PLAYER COPY').toUpperCase();
  const canonical = COPY_LABEL_MAP[raw] || raw;
  if (labels?.copies && labels.copies[canonical]) {
    return labels.copies[canonical];
  }
  return canonical;
}

function normalizeBuyinFields(receipt, copyLabel, options = {}) {
  const r = receipt || {};
  const templateId = resolveTemplateId(options.templateId);
  const pos = readStoredPosSettings();
  const paperWidth = options.paperWidth || r.paperWidth || r.paper_width || pos.paperWidth || '80mm';
  const density = options.density || r.density || pos.density || 'normal';
  const base = getReceiptLabels(options.lang || r.lang);
  const labels = r.receipt_kind === REBUY_RECEIPT ? { ...base, ...REBUY_LABELS[base.lang === 'es' ? 'es' : 'en'] } : base;

  const buyinAmount = Number(r.buyinAmount ?? r.buyin_amount ?? 0) || 0;
  const buyinFee = Number(r.buyinFee ?? r.buyin_fee ?? r.houseFee ?? r.house_fee ?? 0) || 0;
  const dealerAddon = Number(r.dealerAddon ?? r.dealer_addon ?? r.staffBonus ?? r.staff_bonus ?? 0) || 0;
  const explicitTotal = Number(r.totalAmount ?? r.total_amount);
  const total = Number.isFinite(explicitTotal) && explicitTotal > 0
    ? explicitTotal
    : (buyinAmount + buyinFee + dealerAddon);

  const scheduledStart = r.scheduledStart ?? r.scheduled_start ?? null;
  const locale = labels.lang === 'es' ? 'es-ES' : 'en-US';
  const tournDate = scheduledStart
    ? new Date(scheduledStart).toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' })
    : '';
  const tournTime = scheduledStart
    ? new Date(scheduledStart).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true }).toLowerCase()
    : '';

  const now = r.timestamp ? new Date(r.timestamp) : new Date();
  const stamp = Number.isNaN(now.getTime()) ? new Date() : now;
  const receivedDate = stamp.toLocaleDateString(locale, { month: 'long', day: 'numeric', year: 'numeric' });
  const receivedTime = stamp.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true }).toLowerCase();

  const venueName = String(r.venueName ?? r.venue_name ?? '').trim() || 'POKER ROOM';
  const venueLogoUrl = r.venueLogoUrl || r.venue_logo_url || '';
  const venueCity = r.venueCity ?? r.venue_city ?? '';
  const venueState = r.venueState ?? r.venue_state ?? '';
  const venueSubtitle = String(r.venueSubtitle ?? r.venue_subtitle ?? [venueCity, venueState].filter(Boolean).join(', ')).trim();

  const playerName = String(r.playerName ?? r.player_name ?? '').trim();
  const rawPlayerId = r.memberNumber ?? r.member_number ?? r.playerId ?? r.player_id ?? '';
  const playerId = rawPlayerId ? String(rawPlayerId).slice(-10) : '';
  const tournamentName = String(r.tournamentName ?? r.tournament_name ?? 'Tournament').trim();
  const flightName = String(r.flightName ?? r.flight_name ?? r.flight_label ?? '').trim();
  const startingChips = Number(r.startingChips ?? r.starting_chips ?? 0) || 0;
  const staffName = String(r.staffName ?? r.staff_name ?? r.receivedBy ?? r.received_by ?? '').trim();
  const tableNumber = r.tableNumber ?? r.table_number ?? '';
  const seatNumber = r.seatNumber ?? r.seat_number ?? '';
  const isAlternate = Boolean(r.isAlternate ?? r.is_alternate ?? (!tableNumber && !seatNumber && (r.alternateNumber || r.alternate_number)));
  const alternateNumber = String(r.alternateNumber ?? r.alternate_number ?? '').trim();
  const entryNumber = String(r.entryNumber ?? r.entry_number ?? '').trim();
  const receiptNum = String(r.receiptNum ?? r.receipt_num ?? entryNumber ?? '').trim();
  const buyinMethod = String(r.buyinMethod ?? r.buyin_method ?? r.paymentMethod ?? r.payment_method ?? '').trim().toUpperCase();
  const displayCopy = resolveCopyLabel(copyLabel ?? r.copyLabel ?? r.copy_label, labels);
  const isReprint = Boolean(options.isReprint ?? r.isReprint ?? r.is_reprint);
  const reprintNumber = Number.isInteger(Number(options.reprintNumber ?? r.reprintNumber ?? r.reprint_number))
    && Number(options.reprintNumber ?? r.reprintNumber ?? r.reprint_number) > 0
    ? Number(options.reprintNumber ?? r.reprintNumber ?? r.reprint_number)
    : 0;
  const rawCopy = String(copyLabel ?? r.copyLabel ?? r.copy_label ?? '');
  const seatTicket = !dealerCopy(rawCopy) ? '' : String(r.seatTicket ?? r.seat_ticket ?? '').trim();
  const reprintBanner = reprintNumber > 0
    ? (labels.lang === 'es' ? `*** REIMPRESIÓN #${reprintNumber} ***` : `*** REPRINT #${reprintNumber} ***`)
    : labels.reprintBanner;
  const show1dBarcode = Boolean(options.show1dBarcode ?? r.show1dBarcode ?? pos.show1dBarcode);
  const barcodeCode = show1dBarcode
    ? String(r.barcode1d ?? r.barcode_1d ?? entryNumber ?? receiptNum ?? playerId ?? '').replace(/[^\x20-\x7e]/g, '').trim().slice(0, 28)
    : '';
  const customMedia = String(options.customMediaRelease ?? pos.customMediaRelease ?? '').trim();
  const customDisc = String(options.customDisclaimer ?? pos.customDisclaimer ?? '').trim();
  const mediaRelease = String(r.mediaRelease ?? r.media_release ?? (customMedia || labels.mediaReleaseFor(venueName))).trim();
  const disclaimer = String(r.disclaimer ?? (customDisc || labels.disclaimer)).trim();

  return {
    r,
    templateId,
    paperWidth,
    density,
    cutMode: options.cutMode || r.cutMode || pos.cutMode || 'partial',
    marginTrim: options.marginTrim || r.marginTrim || pos.marginTrim || 'standard',
    labels,
    buyinAmount,
    buyinFee,
    dealerAddon,
    total,
    scheduledStart,
    tournDate,
    tournTime,
    receivedDate,
    receivedTime,
    venueName,
    venueLogoUrl,
    venueSubtitle,
    playerName,
    playerId,
    tournamentName,
    flightName,
    startingChips,
    staffName,
    tableNumber,
    seatNumber,
    isAlternate,
    alternateNumber,
    entryNumber,
    receiptNum,
    buyinMethod,
    displayCopy,
    isReprint,
    reprintNumber,
    reprintBanner,
    barcodeCode,
    dealerPaper: dealerCopy(rawCopy),
    seatTicket,
    mediaRelease,
    disclaimer,
  };
}

function seatTicketHtmlBlock(ticket, caption = SEAT_TICKET_CAPTION) {
  const svg = ticket ? buildQrSvgMarkup(ticket, 32) : '';
  return svg
    ? `<div data-seat-ticket-qr="true" style="text-align:center;margin:3mm 0 2mm;">${svg}<div style="font-size:12px;font-weight:bold;">${escapeHtml(caption)}</div></div>`
    : '';
}

function buildOptional1dBarcodeHtml(code) {
  const clean = String(code || '').replace(/[^\x20-\x7e]/g, '').trim();
  if (!clean) return '';
  try {
    const svg = buildCode128Svg(clean, { barHeight: 44, moduleWidth: 1.5, quietModules: 8 });
    return `<div class="barcode1d-wrap" data-barcode-1d="${escapeHtml(clean)}" style="text-align:center;margin:2mm 0;"><div style="display:inline-block;max-width:100%;overflow:hidden;">${svg}</div><div style="font-size:10px;font-family:monospace;letter-spacing:1px;">${escapeHtml(clean)}</div></div>`;
  } catch {
    return '';
  }
}

function buyinReceiptFragment(receipt, copyLabel, options = {}) {
  const f = normalizeBuyinFields(receipt, copyLabel, options);
  const L = f.labels;
  const verifyHtml = f.seatTicket ? seatTicketHtmlBlock(f.seatTicket, L.seatTicketCaption) : f.dealerPaper ? receiptVerificationHtmlBlock(f.r) : '';
  const barcode1dHtml = buildOptional1dBarcodeHtml(f.barcodeCode);
  const reprintHtml = f.isReprint ? `<div class="reprint-banner">${escapeHtml(f.reprintBanner)}</div>` : '';
  const logoHtml = receiptLogoHtml(f.venueLogoUrl, f.venueName);

  if (f.templateId === 'championship-mspt') {
    const seatOrAltHtml = f.isAlternate
      ? `<div class="alt-band"><span>${escapeHtml(L.alternate)}</span><span>${escapeHtml(f.alternateNumber || '--')}</span></div>`
      : `<div class="seat-grid">
          <div class="seat-box">
            <div class="seat-box-label">${escapeHtml(L.table)}</div>
            <div class="seat-box-value">${escapeHtml(f.tableNumber || '--')}</div>
          </div>
          <div class="seat-box">
            <div class="seat-box-label">${escapeHtml(L.seat)}</div>
            <div class="seat-box-value">${escapeHtml(f.seatNumber || '--')}</div>
          </div>
        </div>`;

    return `<div class="receipt receipt-mspt" data-receipt-template="championship-mspt">
${logoHtml}
${reprintHtml}
<div class="center venue-name">${escapeHtml(f.venueName)}</div>
${f.venueSubtitle ? `<div class="center venue-sub">${escapeHtml(f.venueSubtitle)}</div>` : ''}
<div class="double-divider"></div>
<div class="center receipt-title">${escapeHtml(L.receiptTitle)}</div>
<div class="center event-name">${escapeHtml(f.tournamentName)}</div>
${f.flightName ? `<div class="center event-flight">${escapeHtml(f.flightName)}</div>` : ''}

<div class="player-name"><span class="player-name-label">${escapeHtml(L.name)}:</span>  ${escapeHtml(f.playerName.toUpperCase())}</div>
${f.playerId ? `<div class="player-id">${escapeHtml(f.playerId)}</div>` : ''}
${(f.entryNumber || f.receiptNum) ? `<div class="meta-line"><span class="meta-label">${escapeHtml(L.entryNumber)}:</span>  ${escapeHtml(f.entryNumber || f.receiptNum)}</div>` : ''}
${f.scheduledStart ? `<div class="event-date"><span class="event-date-label">${escapeHtml(L.tournamentDate)}:</span>  ${escapeHtml(f.tournDate)}${f.tournTime ? `  ${escapeHtml(f.tournTime)}` : ''}</div>` : ''}

<div class="divider"></div>
${f.buyinAmount > 0 ? `<div class="fin-row"><span class="fin-label">${escapeHtml(L.buyIn)}:</span><span class="fin-value">${escapeHtml(fmtMoney(f.buyinAmount))}</span></div>` : ''}
${f.dealerAddon > 0 ? `<div class="fin-row"><span class="fin-label">${escapeHtml(L.dealerAddOn)}:</span><span class="fin-value">${escapeHtml(fmtMoney(f.dealerAddon))}</span></div>` : ''}
${f.buyinFee > 0 ? `<div class="fin-row"><span class="fin-label">${escapeHtml(L.houseFee)}:</span><span class="fin-value">${escapeHtml(fmtMoney(f.buyinFee))}</span></div>` : ''}
${f.total > 0 ? `<div class="fin-total-row"><span class="fin-total-label">${escapeHtml(L.buyInAmount)}:</span><span class="fin-total-value">${escapeHtml(fmtMoney(f.total))}</span></div>` : ''}
${f.buyinMethod ? `<div class="fin-row"><span class="fin-label">${escapeHtml(L.buyInMethod)}:</span><span class="fin-value">${escapeHtml(f.buyinMethod)}</span></div>` : ''}

${seatOrAltHtml}

<div class="divider"></div>
<div class="received"><span class="received-label">${escapeHtml(L.receivedBy)}:</span>  ${escapeHtml(f.staffName || '--')}</div>
<div class="received">${escapeHtml(f.receivedDate)}   ${escapeHtml(f.receivedTime)}</div>

<div class="divider"></div>
<div class="media-release">${escapeHtml(f.mediaRelease)}</div>
<div class="legal">${escapeHtml(f.disclaimer)}</div>
${verifyHtml}
${barcode1dHtml}
<div class="initials-wrap">
  <div class="initials-line"></div>
  <div class="initials-caption">${escapeHtml(L.initialsLine)}</div>
</div>
<div class="center copy-label">${escapeHtml(f.displayCopy)}</div>
</div>`;
  }

  if (f.templateId === 'modern-high-contrast') {
    const seatOrAltHtml = f.isAlternate
      ? `<div class="alt-band-pro">${escapeHtml(L.alternate)} #${escapeHtml(f.alternateNumber || '--')}</div>`
      : `<div class="seat-grid">
          <div class="pro-seat-tile">
            <div class="pro-seat-head">${escapeHtml(L.table)}</div>
            <div class="pro-seat-val">${escapeHtml(f.tableNumber || '--')}</div>
          </div>
          <div class="pro-seat-tile">
            <div class="pro-seat-head">${escapeHtml(L.seat)}</div>
            <div class="pro-seat-val">${escapeHtml(f.seatNumber || '--')}</div>
          </div>
        </div>`;

    return `<div class="receipt receipt-pro" data-receipt-template="modern-high-contrast">
${logoHtml}
${reprintHtml}
<div class="center venue-name">${escapeHtml(f.venueName)}</div>
${f.venueSubtitle ? `<div class="center venue-sub">${escapeHtml(f.venueSubtitle)}</div>` : ''}
<div class="pro-title-bar">${escapeHtml(L.receiptTitle)}</div>
<div class="center event-name">${escapeHtml(f.tournamentName)}</div>
${f.flightName ? `<div class="center event-flight">${escapeHtml(f.flightName)}</div>` : ''}
${f.startingChips > 0 ? `<div class="center"><span class="stack-pill">${escapeHtml(L.startingStack)}: ${escapeHtml(fmtNumber(f.startingChips))}</span></div>` : ''}

${seatOrAltHtml}

<div class="player-name-pro">${escapeHtml(f.playerName.toUpperCase())}</div>
<div class="center meta-line">${[
      f.playerId ? `${L.memberId}: ${f.playerId}` : '',
      (f.entryNumber || f.receiptNum) ? `${L.ticketNum} ${f.entryNumber || f.receiptNum}` : '',
    ].filter(Boolean).map(escapeHtml).join('  |  ')}</div>
${f.scheduledStart ? `<div class="center meta-line">${escapeHtml(L.tournamentDate)}: ${escapeHtml(f.tournDate)} ${escapeHtml(f.tournTime)}</div>` : ''}

<div class="divider"></div>
${f.buyinAmount > 0 ? `<div class="pro-ledger-row"><span>${escapeHtml(L.buyIn)}</span><span class="pro-ledger-val">${escapeHtml(fmtMoney(f.buyinAmount))}</span></div>` : ''}
${f.buyinFee > 0 ? `<div class="pro-ledger-row"><span>${escapeHtml(L.entryFee)}</span><span class="pro-ledger-val">${escapeHtml(fmtMoney(f.buyinFee))}</span></div>` : ''}
${f.dealerAddon > 0 ? `<div class="pro-ledger-row"><span>${escapeHtml(L.dealerAddOn)}</span><span class="pro-ledger-val">${escapeHtml(fmtMoney(f.dealerAddon))}</span></div>` : ''}
${f.buyinMethod ? `<div class="pro-ledger-row"><span>${escapeHtml(L.buyInMethod)}</span><span class="pro-ledger-val">${escapeHtml(f.buyinMethod)}</span></div>` : ''}
${f.total > 0 ? `<div class="pro-total-bar"><span>${escapeHtml(L.totalBuyInAmount)}</span><span>${escapeHtml(fmtMoney(f.total))}</span></div>` : ''}

<div class="received"><span class="received-label">${escapeHtml(L.receivedBy)}:</span>  ${escapeHtml(f.staffName || '--')}</div>
<div class="received">${escapeHtml(f.receivedDate)}   ${escapeHtml(f.receivedTime)}</div>
${verifyHtml}
${barcode1dHtml}
<div class="divider"></div>
<div class="legal">${escapeHtml(f.disclaimer)}</div>
<div class="center copy-label">${escapeHtml(f.displayCopy)}</div>
</div>`;
  }

  // Default: Classic Casino (Boxed) - Potawatomi / Wynn style
  const seatOrAltHtml = f.isAlternate
    ? `<div class="alt-band"><span>${escapeHtml(L.alternate)}</span><span>${escapeHtml(f.alternateNumber || '--')}</span></div>`
    : `<div class="seat-grid">
        <div class="seat-box">
          <div class="seat-box-label">${escapeHtml(L.table)}</div>
          <div class="seat-box-value">${escapeHtml(f.tableNumber || '--')}</div>
        </div>
        <div class="seat-box">
          <div class="seat-box-label">${escapeHtml(L.seat)}</div>
          <div class="seat-box-value">${escapeHtml(f.seatNumber || '--')}</div>
        </div>
      </div>`;

  return `<div class="receipt receipt-classic" data-receipt-template="classic-casino">
${logoHtml}
${reprintHtml}
<div class="center venue-name">${escapeHtml(f.venueName)}</div>
${f.venueSubtitle ? `<div class="center venue-sub">${escapeHtml(f.venueSubtitle)}</div>` : ''}

<div class="center receipt-title">${escapeHtml(L.receiptTitle)}</div>

<div class="center event-name">${escapeHtml(f.tournamentName)}</div>
${f.flightName ? `<div class="center event-flight">${escapeHtml(f.flightName)}</div>` : ''}

${f.scheduledStart ? `<div class="event-date"><span class="event-date-label">${escapeHtml(L.tournamentDate)}:</span>  ${escapeHtml(f.tournDate)}    ${escapeHtml(f.tournTime)}</div>` : ''}

<div class="player-name"><span class="player-name-label">${escapeHtml(L.name)}:</span>  ${escapeHtml(f.playerName.toUpperCase())}</div>
${f.playerId ? `<div class="player-id">${escapeHtml(f.playerId)}</div>` : ''}
${f.startingChips > 0 ? `<div class="meta-line"><span class="meta-label">${escapeHtml(L.startingStack)}:</span> ${escapeHtml(fmtNumber(f.startingChips))}</div>` : ''}

<div class="divider"></div>
${f.buyinAmount > 0 ? `<div class="fin-row"><span class="fin-label">${escapeHtml(L.buyIn)}:</span><span class="fin-value">${escapeHtml(fmtMoney(f.buyinAmount))}</span></div>` : ''}
${f.buyinFee > 0 ? `<div class="fin-row"><span class="fin-label">${escapeHtml(L.entryFee)}:</span><span class="fin-value">${escapeHtml(fmtMoney(f.buyinFee))}</span></div>` : ''}
${f.dealerAddon > 0 ? `<div class="fin-row"><span class="fin-label">${escapeHtml(L.dealerAddOn)}:</span><span class="fin-value">${escapeHtml(fmtMoney(f.dealerAddon))}</span></div>` : ''}
${f.total > 0 ? `<div class="fin-total-row"><span class="fin-total-label">${escapeHtml(L.totalBuyInAmount)}:</span><span class="fin-total-value">${escapeHtml(fmtMoney(f.total))}</span></div>` : ''}
${f.buyinMethod ? `<div class="fin-row"><span class="fin-label">${escapeHtml(L.buyInMethod)}:</span><span class="fin-value">${escapeHtml(f.buyinMethod)}</span></div>` : ''}

<div class="divider"></div>
${seatOrAltHtml}

<div class="received"><span class="received-label">${escapeHtml(L.receivedBy)}:</span>  ${escapeHtml(f.staffName)}</div>
<div class="received">${escapeHtml(f.receivedDate)}   ${escapeHtml(f.receivedTime)}</div>

<div class="divider"></div>
${(f.receiptNum || f.entryNumber) ? `<div class="center receipt-num">${escapeHtml(f.receiptNum || f.entryNumber)}</div>` : ''}
${verifyHtml}
${barcode1dHtml}
<div class="legal">${escapeHtml(f.disclaimer)}</div>

<div class="center copy-label">${escapeHtml(f.displayCopy)}</div>
</div>`;
}

/**
 * Single tournament buy-in receipt document (one copy).
 * Accepts camelCase (registration screen) or snake_case (queued payload) keys.
 *
 * @param {object} receipt
 * @param {string} [copyLabel]  'PLAYER COPY' | 'DEALER COPY' | 'CASHIER COPY' | any label
 * @param {object} [options]    { templateId?, paperWidth?, lang?, isReprint? }
 * @returns {string} HTML document
 */
export function buildBuyinReceiptHtml(receipt, copyLabel, options = {}) {
  const labels = getReceiptLabels(options.lang || receipt?.lang);
  const label = resolveCopyLabel(copyLabel ?? receipt?.copyLabel, labels);
  const paperWidth = options.paperWidth || receipt?.paperWidth || readStoredPosSettings().paperWidth || '80mm';
  return htmlDoc(label, buildBuyinCss(paperWidth), buyinReceiptFragment(receipt, copyLabel, options));
}

/**
 * Several buy-in receipts (or several copies) in one document. Used by the
 * floor print station, which prints a whole queued job in one shot.
 */
function tournamentCopiesForReceipt(receipt, options) {
  const copyLabel = receipt?.copyLabel ?? receipt?.copy_label;
  if (copyLabel) return [copyLabel];
  if (Array.isArray(options.copies) && options.copies.length) return options.copies;
  if (options.isReprint || options.disableDualCopy || receipt?.isReprint || receipt?.is_reprint) {
    return ['PLAYER COPY'];
  }
  return resolveConfiguredReceiptCopies('tournament');
}

export function buildBuyinReceiptsHtml(receipts, options = {}) {
  const list = Array.isArray(receipts) ? receipts : [];
  const pos = readStoredPosSettings();
  const paperWidth = options.paperWidth || pos.paperWidth || '80mm';
  const body = list
    .map(r => tournamentCopiesForReceipt(r, options).map(label => buyinReceiptFragment(r, label, options)).join('\n'))
    .join('\n');
  return htmlDoc(options.title || 'Buy-In Receipts', buildBuyinCss(paperWidth), body);
}

const SAMPLE_SEAT_TICKET = `TKT-V1.1.${'0'.repeat(32)}.${'0'.repeat(32)}.${'0'.repeat(32)}`;

/**
 * Build a realistic casino tournament buy-in sample payload for Print Station
 * live template previews and 1-click physical test prints.
 */
export function buildSampleTournamentReceipt({
  venueName = 'SMARTER.POKER CARD ROOM',
  venueCity = 'MILWAUKEE',
  venueState = 'WI',
  staffName = 'C Everson',
  templateId = 'classic-casino',
  lang,
} = {}) {
  const isMspt = templateId === 'championship-mspt';
  return {
    venue_name: venueName || 'SMARTER.POKER CARD ROOM',
    venue_city: venueCity || '',
    venue_state: venueState || '',
    tournament_name: isMspt
      ? 'MSPT Main Event Championship'
      : 'MSPT $265 Milestone Satellite',
    flight_name: isMspt ? 'Day 1A Flight' : 'Evening Flight',
    scheduled_start: '2026-05-01T20:00:00.000Z',
    player_name: 'DANIEL BEKAVAC JR',
    member_number: isMspt ? '964959' : '1039684',
    entry_number: isMspt ? '471' : '88',
    receipt_num: isMspt ? '471' : '88',
    buyin_amount: isMspt ? 970 : 222,
    buyin_fee: isMspt ? 100 : 33,
    dealer_addon: isMspt ? 40 : 10,
    starting_chips: isMspt ? 30000 : 20000,
    buyin_method: isMspt ? 'CHIPS' : 'CASH',
    table_number: '51',
    seat_number: '3',
    staff_name: staffName || 'Cage Desk',
    copy_label: 'PLAYER COPY',
    // Right size and shape for a print test. The signature is not real, so a
    // table refuses it.
    seat_ticket: SAMPLE_SEAT_TICKET,
    template_id: templateId,
    ...(lang ? { lang } : {}),
    timestamp: new Date().toISOString(),
  };
}

/* ── Action Receipt (rebuy, add-on, payout, chip race, custom) ── */

const ACTION_CSS = `
@page { margin: 0; size: 80mm auto; }
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: 'Times New Roman', Georgia, serif; margin: 0; color: #000; background: #fff; -webkit-print-color-adjust: exact; }
.r { width: 72mm; padding: 4mm; margin: 0 auto; page-break-after: always; border-bottom: 1px dashed #000; }
.r:last-child { page-break-after: avoid; border-bottom: none; }
.c { text-align: center; }
.b { font-weight: bold; }
.lg { font-size: 19px; }
.md { font-size: 13px; }
.sm { font-size: 11px; }
.badge { border-top: 2px solid #000; border-bottom: 2px solid #000; background: #F3F4F6; text-align: center; font-size: 13px; font-weight: bold; letter-spacing: 1px; padding: 1.5mm 1mm; margin: 2mm 0; text-transform: uppercase; }
.d { border-top: 1px dashed #000; margin: 2.5mm 0; }
.solid { border-top: 1.5px solid #000; margin: 2.5mm 0; }
.rw { display: flex; justify-content: space-between; font-size: 13px; margin: 1mm 0; }
.total-rw { display: flex; justify-content: space-between; font-size: 15px; font-weight: bold; border-top: 1.5px solid #000; border-bottom: 1.5px solid #000; padding: 1.5mm 0; margin: 2mm 0; }
.sig-wrap { margin-top: 5mm; }
.sig-line { border-bottom: 1.5px solid #000; height: 7mm; }
.sig-cap { text-align: center; font-size: 10px; letter-spacing: 1px; text-transform: uppercase; margin-top: 1mm; }
`.trim();

function resolveCasinoActionMeta(receipt) {
  const r = receipt || {};
  const raw = String(r.actionType ?? r.action_type ?? 'Receipt').trim();
  const key = raw.toLowerCase().replace(/[\s_-]+/g, '');
  const entryNum = Number(r.reentry_number ?? r.reentryNumber ?? r.entry_number ?? 0);
  if (key === 'reentry' || key === 'rebuy') {
    const label = entryNum > 1 ? `RE-ENTRY #${entryNum} RECEIPT` : `${raw.toUpperCase()} RECEIPT`;
    return { badge: label, needsDualSig: true, sigLabels: ['Player Signature', 'Floor / Cage Signature'], amountLabel: 'Re-Entry Amount' };
  }
  if (key === 'addon') {
    return { badge: 'TOURNAMENT ADD-ON RECEIPT', needsDualSig: false, sigLabels: ['Player Initials'], amountLabel: 'Add-On Amount' };
  }
  if (key === 'bounty' || key === 'bountyclaim') {
    return { badge: 'BOUNTY CLAIM RECEIPT', needsDualSig: true, sigLabels: ['Player Signature', 'Floor Signature'], amountLabel: 'Bounty Payout' };
  }
  if (key === 'chop' || key === 'deal' || key === 'chopdeal' || key === 'choppayout' || key === 'dealpayout' || key === 'icmchop' || key === 'icmdeal') {
    return { badge: 'CHOP / DEAL PAYOUT AGREEMENT', needsDualSig: true, sigLabels: ['Player Signature', 'Tournament Director Signature'], amountLabel: 'Agreed Payout' };
  }
  if (key === 'payout') {
    return { badge: 'TOURNAMENT PAYOUT RECEIPT', needsDualSig: true, sigLabels: ['Player Signature', 'Cage / Floor Signature'], amountLabel: 'Payout Amount' };
  }
  return { badge: `${raw.replace(/[_-]+/g, ' ').toUpperCase()} RECEIPT`, needsDualSig: false, sigLabels: [], amountLabel: 'Cost' };
}

function actionReceiptFragment(receipt) {
  const r = receipt || {};
  const meta = resolveCasinoActionMeta(r);
  const tournamentName = r.tournamentName ?? r.tournament_name ?? 'Tournament';
  const playerName = r.playerName ?? r.player_name ?? 'Player';
  const memberNum = String(r.memberNumber ?? r.member_number ?? '').trim();
  const tableNum = r.tableNumber ?? r.table_number ?? '';
  const seatNum = r.seatNumber ?? r.seat_number ?? '';
  const staffName = String(r.employee_name ?? r.staffName ?? r.staff_name ?? '').trim();
  const authorizerName = String(r.authorized_by ?? r.authorizerName ?? '').trim();
  const transactionNumber = String(r.transaction_number ?? r.transactionNumber ?? '').trim();
  const cost = r.cost ?? r.amount ?? null;
  const fee = r.fee ?? r.buyin_fee ?? null;
  const chips = r.chips ?? r.chips_added ?? null;
  const stampSource = r.timestamp ? new Date(r.timestamp) : new Date();
  const stamp = Number.isNaN(stampSource.getTime()) ? new Date() : stampSource;
  const costNum = Number(cost);
  const feeNum = Number(fee);
  const chipsNum = Number(chips);
  const extraLines = Array.isArray(r.lines) ? r.lines : [];
  const verificationHtml = payoutQrHtml(r) || receiptVerificationHtmlBlock(r);

  return `<div class="r" data-action-receipt="${escapeHtml(String(r.actionType ?? r.action_type ?? 'receipt').toLowerCase())}">
  ${receiptLogoHtml(r.venueLogoUrl || r.venue_logo_url, r.venueName || r.venue_name)}
  <div class="c b lg">${escapeHtml(r.venueName || r.venue_name || 'Club Commander')}</div>
  <div class="badge">${escapeHtml(r.receipt_label || meta.badge)}</div>
  <div class="c b md">${escapeHtml(tournamentName)}</div>
  <div class="solid"></div>
  <div class="c b lg" style="margin:1.5mm 0">${escapeHtml(String(playerName).toUpperCase())}</div>
  ${memberNum ? `<div class="c sm">Member #: ${escapeHtml(memberNum)}</div>` : ''}
  ${(tableNum || seatNum) ? `<div class="rw md"><span>Table / Seat:</span><span class="b">Table ${escapeHtml(tableNum || '--')} Seat ${escapeHtml(seatNum || '--')}</span></div>` : ''}
  <div class="d"></div>
  ${Number.isFinite(chipsNum) && chipsNum > 0 ? `<div class="rw md"><span>Chips Added:</span><span class="b">+${escapeHtml(chipsNum.toLocaleString())}</span></div>` : ''}
  ${Number.isFinite(feeNum) && feeNum > 0 ? `<div class="rw md"><span>House / Entry Fee:</span><span class="b">${escapeHtml(fmtMoney(feeNum))}</span></div>` : ''}
  ${extraLines.map(line => `<div class="rw md"><span>${escapeHtml(line?.label ?? '')}</span><span class="b">${escapeHtml(line?.value ?? line ?? '')}</span></div>`).join('')}
  ${Number.isFinite(costNum) && costNum > 0 ? `<div class="total-rw"><span>${escapeHtml(meta.amountLabel)}:</span><span>${escapeHtml(fmtMoney(costNum))}</span></div>` : ''}
  ${verificationHtml}
  ${meta.sigLabels.map((cap) => `<div class="sig-wrap"><div class="sig-line"></div><div class="sig-cap">${escapeHtml(cap)}</div></div>`).join('')}
  <div class="d"></div>
  <div class="c sm" style="margin-top:2mm">${escapeHtml(fmtDate(stamp))}  ${escapeHtml(fmtTime(stamp))}</div>
  ${transactionNumber ? `<div class="rw sm"><span>Transaction #:</span><span class="b">${escapeHtml(transactionNumber)}</span></div>` : ''}
  ${staffName ? `<div class="rw sm"><span>Employee:</span><span class="b">${escapeHtml(staffName)}</span></div>` : ''}
  ${authorizerName ? `<div class="rw sm"><span>Authorized By:</span><span class="b">${escapeHtml(authorizerName)}</span></div>` : ''}
  <div class="c sm" style="margin-top:1mm">Smarter.Poker</div>
</div>`;
}

/**
 * Build paired *** VOIDED *** receipt HTML (cashier or tournament refund/void)
 * referencing the original Receipt # with dual Cashier + Supervisor signature lines.
 */
export function buildVoidReceiptHtml(receipt = {}, options = {}) {
  const r = receipt || {};
  const labels = getReceiptLabels(options.lang || r.lang);
  const isEs = labels.lang === 'es';
  const venueName = String(r.venueName ?? r.venue_name ?? 'Club Commander').trim();
  const origReceipt = String(r.originalReceiptNumber ?? r.original_receipt_number ?? r.receiptNumber ?? r.receipt_number ?? r.txId ?? '--').trim();
  const transactionNumber = String(r.transactionNumber ?? r.transaction_number ?? '').trim();
  const authorizerName = String(r.authorizerName ?? r.authorized_by ?? '').trim();
  const amountNum = Math.abs(Number(r.amount ?? r.voidAmount ?? 0) || 0);
  const playerName = String(r.playerName ?? r.player_name ?? 'Player').trim();
  const txType = String(r.transactionType ?? r.transaction_type ?? r.type ?? 'Transaction').trim();
  const reason = String(r.reason ?? r.voidReason ?? 'Reason Unavailable').trim();
  const staffName = String(r.staffName ?? r.staff_name ?? 'Cashier').trim();
  const supervisorName = String(r.supervisorName ?? r.supervisor_name ?? '').trim();
  const stamp = r.timestamp ? new Date(r.timestamp) : new Date();
  const titleText = isEs ? '*** RECIBO ANULADO ***' : '*** VOIDED RECEIPT ***';

  const body = `<div class="r" data-void-receipt="true">
  ${receiptLogoHtml(r.venueLogoUrl || r.venue_logo_url, r.venueName || r.venue_name)}
  <div class="c b lg">${escapeHtml(venueName.toUpperCase())}</div>
  <div class="badge">${escapeHtml(titleText)}</div>
  <div class="rw md"><span>${isEs ? 'Recibo Original:' : 'Original Receipt #:'}</span><span class="b">${escapeHtml(origReceipt)}</span></div>
  ${transactionNumber ? `<div class="rw md"><span>${isEs ? 'Transacción #:' : 'Transaction #:'}</span><span class="b">${escapeHtml(transactionNumber)}</span></div>` : ''}
  <div class="rw md"><span>${isEs ? 'Tipo:' : 'Type:'}</span><span class="b">${escapeHtml(txType.toUpperCase())}</span></div>
  <div class="rw md"><span>${isEs ? 'Jugador:' : 'Player:'}</span><span class="b">${escapeHtml(playerName.toUpperCase())}</span></div>
  <div class="rw md"><span>${isEs ? 'Motivo:' : 'Reason:'}</span><span class="b">${escapeHtml(reason)}</span></div>
  <div class="total-rw"><span>${isEs ? 'MONTO ANULADO:' : 'VOIDED AMOUNT:'}</span><span>-${escapeHtml(fmtMoney(amountNum))}</span></div>
  <div class="rw sm"><span>${isEs ? 'Empleado:' : 'Employee:'}</span><span class="b">${escapeHtml(staffName)}</span></div>
  ${authorizerName || supervisorName ? `<div class="rw sm"><span>${authorizerName ? (isEs ? 'Autorizado Por:' : 'Authorized By:') : 'Supervisor:'}</span><span class="b">${escapeHtml(authorizerName || supervisorName)}</span></div>` : ''}
  <div class="rw sm"><span>${isEs ? 'Fecha / Hora:' : 'Date / Time:'}</span><span>${escapeHtml(fmtDate(stamp))} ${escapeHtml(fmtTime(stamp))}</span></div>
  <div class="sig-wrap"><div class="sig-line"></div><div class="sig-cap">${isEs ? 'FIRMA DEL CAJERO' : 'CASHIER SIGNATURE'}</div></div>
  <div class="sig-wrap"><div class="sig-line"></div><div class="sig-cap">${isEs ? 'FIRMA DEL SUPERVISOR' : 'SUPERVISOR SIGNATURE'}</div></div>
  <div class="d"></div>
  <div class="c sm">${isEs ? 'CONSERVAR EN CAJA PARA AUDITORÍA' : 'RETAIN IN CAGE FOR AUDIT'}</div>
</div>`;

  return htmlDoc(options.title || 'Voided Receipt', ACTION_CSS, body);
}

export function buildVoidThermalPayload(receipt = {}, options = {}) {
  const r = receipt || {};
  const labels = getReceiptLabels(options.lang || r.lang);
  const isEs = labels.lang === 'es';
  const origReceipt = String(r.originalReceiptNumber ?? r.original_receipt_number ?? r.receiptNumber ?? r.receipt_number ?? r.txId ?? '--').trim();
  const transactionNumber = String(r.transactionNumber ?? r.transaction_number ?? '').trim();
  const authorizerName = String(r.authorizerName ?? r.authorized_by ?? '').trim();
  const amountNum = Math.abs(Number(r.amount ?? r.voidAmount ?? 0) || 0);
  const stamp = r.timestamp ? new Date(r.timestamp) : new Date();
  return {
    venueName: String(r.venueName ?? r.venue_name ?? 'Club Commander').trim(),
    venueLogoUrl: r.venueLogoUrl || r.venue_logo_url || '',
    title: isEs ? '*** RECIBO ANULADO ***' : '*** VOIDED RECEIPT ***',
    templateId: 'modern-high-contrast',
    lines: [
      { label: isEs ? 'Recibo Original' : 'Original Receipt #', value: origReceipt, bold: true },
      ...(transactionNumber ? [{ label: isEs ? 'Transacción #' : 'Transaction #', value: transactionNumber }] : []),
      { label: isEs ? 'Tipo' : 'Type', value: String(r.transactionType ?? r.transaction_type ?? r.type ?? 'Transaction').toUpperCase() },
      { label: isEs ? 'Jugador' : 'Player', value: String(r.playerName ?? r.player_name ?? 'Player').toUpperCase(), bold: true },
      { label: isEs ? 'Motivo' : 'Reason', value: String(r.reason ?? r.voidReason ?? 'Reason Unavailable') },
      { label: isEs ? 'Empleado' : 'Employee', value: String(r.staffName ?? r.staff_name ?? 'Unavailable') },
      ...(authorizerName ? [{ label: isEs ? 'Autorizado Por' : 'Authorized By', value: authorizerName }]
        : r.supervisorName || r.supervisor_name ? [{ label: 'Supervisor', value: String(r.supervisorName || r.supervisor_name) }] : []),
      { label: isEs ? 'Fecha' : 'Date / Time', value: `${fmtDate(stamp)} ${fmtTime(stamp)}`.trim() },
    ],
    totalLabel: isEs ? 'MONTO ANULADO' : 'VOIDED AMOUNT',
    total: `-${fmtMoney(amountNum)}`,
    dualSignatures: isEs
      ? ['FIRMA DEL CAJERO', 'FIRMA DEL SUPERVISOR']
      : ['CASHIER SIGNATURE', 'SUPERVISOR SIGNATURE'],
    copyLabel: isEs ? 'COPIA DE ANULACIÓN' : 'VOID AUDIT COPY',
    footer: ['Smarter.Poker Club Commander'],
  };
}

/**
 * Build 80mm thermal Shift Close / Cage Z-Report Drop Tape HTML & thermal payload
 * designed to wrap directly around the physical cash drop bundle.
 */
export function buildCageZReportHtml(summary = {}, options = {}) {
  const s = summary || {};
  const venueName = String(s.venueName ?? s.venue_name ?? 'Club Commander').trim();
  const shiftLabel = String(s.shiftLabel ?? s.shift_label ?? s.date ?? fmtDate(new Date())).trim();
  const staffName = String(s.staffName ?? s.staff_name ?? s.closedBy ?? 'Cage Staff').trim();
  const stamp = s.timestamp ? new Date(s.timestamp) : new Date();
  const rows = [
    ['Chip Buy-Ins', s.chipBuyIns ?? s.cash_buyins ?? s.total_buyins ?? 0],
    ['Chip Cash-Outs', s.chipCashOuts ?? s.cash_outs ?? s.total_cashouts ?? 0],
    ['Tournament Buy-Ins', s.tournamentBuyIns ?? s.tournament_buyins ?? 0],
    ['Tournament Fees', s.tournamentFees ?? s.tournament_fees ?? 0],
    ['Dealer Add-Ons', s.dealerAddOns ?? s.dealer_addons ?? 0],
    ['Time Billing Sales', s.timeSales ?? s.time_revenue ?? 0],
    ['Memberships', s.membershipSales ?? s.membership_revenue ?? 0],
    ['Voids / Refunds', s.voidsTotal ?? s.voids_total ?? 0],
  ];
  const expectedDrawer = Number(s.expectedDrawer ?? s.expected_cash ?? s.expected_drawer ?? 0) || 0;
  const actualDrawer = Number(s.actualDrawer ?? s.actual_cash ?? s.actual_drawer ?? expectedDrawer) || 0;
  const variance = Number(s.variance ?? (actualDrawer - expectedDrawer)) || 0;
  // counted: false = nobody counted the drawer. The tape is wrapped round the
  // cash, so it must not say the expected amount was counted (2026-12-18).
  const counted = s.counted !== false;
  const varianceStr = counted ? `${variance >= 0 ? '+' : '-'}${fmtMoney(Math.abs(variance))}` : 'Not Counted';
  const actualStr = counted ? fmtMoney(actualDrawer) : 'Not Counted';

  const body = `<div class="r" data-cage-ztape="true">
  ${receiptLogoHtml(s.venueLogoUrl || s.venue_logo_url, s.venueName || s.venue_name)}
  <div class="c b lg">${escapeHtml(venueName.toUpperCase())}</div>
  <div class="badge">CAGE Z-REPORT DROP TAPE</div>
  <div class="rw sm"><span>Date / Shift:</span><span class="b">${escapeHtml(shiftLabel)}</span></div>
  <div class="rw sm"><span>Printed By:</span><span class="b">${escapeHtml(staffName)}</span></div>
  <div class="rw sm"><span>Timestamp:</span><span>${escapeHtml(fmtDate(stamp))} ${escapeHtml(fmtTime(stamp))}</span></div>
  <div class="solid"></div>
  ${rows.map(([label, val]) => `<div class="rw md"><span>${escapeHtml(label)}:</span><span class="b">${escapeHtml(fmtMoney(Number(val) || 0))}</span></div>`).join('')}
  <div class="solid"></div>
  <div class="rw md"><span>Expected Drawer:</span><span class="b">${escapeHtml(fmtMoney(expectedDrawer))}</span></div>
  <div class="rw md"><span>Actual Counted:</span><span class="b">${escapeHtml(actualStr)}</span></div>
  <div class="total-rw"><span>OVER / SHORT:</span><span>${escapeHtml(varianceStr)}</span></div>
  ${s.notes ? `<div class="sm" style="margin-top:2mm">Notes: ${escapeHtml(String(s.notes).slice(0, 160))}</div>` : ''}
  <div class="sig-wrap"><div class="sig-line"></div><div class="sig-cap">CASHIER SIGNATURE</div></div>
  <div class="sig-wrap"><div class="sig-line"></div><div class="sig-cap">MANAGER SIGNATURE</div></div>
  <div class="d"></div>
  <div class="c sm">WRAP AROUND CASH DROP BUNDLE</div>
</div>`;

  return htmlDoc(options.title || 'Cage Z-Report Drop Tape', ACTION_CSS, body);
}

export function buildCageZReportThermalPayload(summary = {}) {
  const s = summary || {};
  const venueName = String(s.venueName ?? s.venue_name ?? 'Club Commander').trim();
  const shiftLabel = String(s.shiftLabel ?? s.shift_label ?? s.date ?? fmtDate(new Date())).trim();
  const staffName = String(s.staffName ?? s.staff_name ?? s.closedBy ?? 'Cage Staff').trim();
  const stamp = s.timestamp ? new Date(s.timestamp) : new Date();
  const expectedDrawer = Number(s.expectedDrawer ?? s.expected_cash ?? s.expected_drawer ?? 0) || 0;
  const actualDrawer = Number(s.actualDrawer ?? s.actual_cash ?? s.actual_drawer ?? expectedDrawer) || 0;
  const variance = Number(s.variance ?? (actualDrawer - expectedDrawer)) || 0;
  // counted: false = nobody counted the drawer. The tape is wrapped round the
  // cash, so it must not say the expected amount was counted (2026-12-18).
  const counted = s.counted !== false;
  const varianceStr = counted ? `${variance >= 0 ? '+' : '-'}${fmtMoney(Math.abs(variance))}` : 'Not Counted';
  const actualStr = counted ? fmtMoney(actualDrawer) : 'Not Counted';

  return {
    venueName,
    venueLogoUrl: s.venueLogoUrl || s.venue_logo_url || '',
    title: 'CAGE Z-REPORT DROP TAPE',
    templateId: 'modern-high-contrast',
    lines: [
      { label: 'Date / Shift', value: shiftLabel, bold: true },
      { label: 'Printed By', value: staffName },
      { label: 'Timestamp', value: `${fmtDate(stamp)} ${fmtTime(stamp)}`.trim() },
      '--------------------------------',
      { label: 'Chip Buy-Ins', value: fmtMoney(Number(s.chipBuyIns ?? s.cash_buyins ?? s.total_buyins ?? 0) || 0) },
      { label: 'Chip Cash-Outs', value: fmtMoney(Number(s.chipCashOuts ?? s.cash_outs ?? s.total_cashouts ?? 0) || 0) },
      { label: 'Tourn Buy-Ins', value: fmtMoney(Number(s.tournamentBuyIns ?? s.tournament_buyins ?? 0) || 0) },
      { label: 'Tourn Fees', value: fmtMoney(Number(s.tournamentFees ?? s.tournament_fees ?? 0) || 0) },
      { label: 'Dealer Add-Ons', value: fmtMoney(Number(s.dealerAddOns ?? s.dealer_addons ?? 0) || 0) },
      { label: 'Time Sales', value: fmtMoney(Number(s.timeSales ?? s.time_revenue ?? 0) || 0) },
      { label: 'Memberships', value: fmtMoney(Number(s.membershipSales ?? s.membership_revenue ?? 0) || 0) },
      { label: 'Voids / Refunds', value: fmtMoney(Number(s.voidsTotal ?? s.voids_total ?? 0) || 0) },
      '--------------------------------',
      { label: 'Expected Drawer', value: fmtMoney(expectedDrawer), bold: true },
      { label: 'Actual Counted', value: actualStr, bold: true },
    ],
    totalLabel: 'OVER / SHORT',
    total: varianceStr,
    dualSignatures: ['CASHIER SIGNATURE', 'MANAGER SIGNATURE'],
    copyLabel: 'CAGE DROP COPY',
    footer: ['Wrap Around Cash Drop Bundle', 'Smarter.Poker'],
  };
}

/**
 * All-In-One 80mm POS Calibration & Scanner Test Card:
 * Normal / Dark / Extra-Dark thermal swatches, alignment ruler ticks,
 * scannable QR + Code 128B test targets, IP/MAC/Desktop metadata, and cutter mark.
 */
export function buildCalibrationThermalPayload(info = {}) {
  const pos = readStoredPosSettings();
  const stamp = info.timestamp ? new Date(info.timestamp) : new Date();
  const testCode = 'CMD-CAL-2026';
  return {
    venueName: info.venueName || 'SMARTER.POKER CARD ROOM',
    venueLogoUrl: info.venueLogoUrl || info.venue_logo_url || '',
    subtitle: 'POS CALIBRATION & SCANNER TEST CARD',
    title: 'STAR TSP100III CALIBRATION',
    templateId: 'modern-high-contrast',
    lines: [
      { label: 'Station', value: info.stationName || 'Primary Print Station' },
      { label: 'Printer IP', value: info.printerHost || 'Local / USB' },
      ...(info.printerMac ? [{ label: 'MAC Address', value: info.printerMac }] : []),
      ...(info.desktopVersion ? [{ label: 'Desktop App', value: `v${info.desktopVersion}` }] : []),
      { label: 'Paper / Cut', value: `${pos.paperWidth.toUpperCase()} / ${pos.cutMode.toUpperCase()}` },
      { label: 'Darkness', value: `${pos.density.toUpperCase()} (${pos.marginTrim.toUpperCase()})` },
      { label: 'Timestamp', value: `${fmtDate(stamp)} ${fmtTime(stamp)}`.trim() },
    ],
    qrCode: `https://commander.smarter.poker/commander/print-station?cal=${testCode}`,
    qrCaption: 'SCAN 2D QR TO TEST CAMERA / SCANNER',
    barcode1d: testCode,
    barcodeCaption: 'SCAN 1D CODE 128 TARGET',
    calibrationSwatches: true,
    copyLabel: 'CALIBRATION OK',
    footer: ['Club Commander POS v2.0', 'Smarter.Poker'],
  };
}

export function buildCalibrationCardHtml(info = {}) {
  const pos = readStoredPosSettings();
  const stamp = info.timestamp ? new Date(info.timestamp) : new Date();
  const testCode = 'CMD-CAL-2026';
  const barcodeHtml = buildOptional1dBarcodeHtml(testCode);
  const body = `<div class="r" data-calibration-card="true">
  ${receiptLogoHtml(info.venueLogoUrl || info.venue_logo_url, info.venueName || info.venue_name)}
  <div class="c b lg">${escapeHtml((info.venueName || 'SMARTER.POKER CARD ROOM').toUpperCase())}</div>
  <div class="badge">POS CALIBRATION &amp; SCANNER TEST CARD</div>
  <div class="rw sm"><span>Station:</span><span class="b">${escapeHtml(info.stationName || 'Primary Print Station')}</span></div>
  <div class="rw sm"><span>Printer IP:</span><span class="b">${escapeHtml(info.printerHost || 'Local / USB')}</span></div>
  ${info.printerMac ? `<div class="rw sm"><span>MAC:</span><span class="b">${escapeHtml(info.printerMac)}</span></div>` : ''}
  ${info.desktopVersion ? `<div class="rw sm"><span>Desktop:</span><span class="b">v${escapeHtml(info.desktopVersion)}</span></div>` : ''}
  <div class="rw sm"><span>Paper / Cut:</span><span class="b">${escapeHtml(`${pos.paperWidth} / ${pos.cutMode}`)}</span></div>
  <div class="rw sm"><span>Darkness:</span><span class="b">${escapeHtml(pos.density)}</span></div>
  <div class="solid"></div>
  <div style="display:flex;justify-content:space-between;gap:2mm;margin:2mm 0;text-align:center;font-size:10px;font-weight:bold;">
    <div style="flex:1;border:1.5px solid #000;padding:3mm 1mm;background:#F3F4F6;">NORMAL</div>
    <div style="flex:1;border:1.5px solid #000;padding:3mm 1mm;background:#E5E7EB;">DARK</div>
    <div style="flex:1;border:2px solid #000;padding:3mm 1mm;background:#D1D5DB;">X-DARK</div>
  </div>
  ${barcodeHtml}
  <div class="d"></div>
  <div class="c sm">--- CUTTER ALIGNMENT MARK ---</div>
  <div class="c sm" style="margin-top:1.5mm">${escapeHtml(fmtDate(stamp))}  ${escapeHtml(fmtTime(stamp))}</div>
</div>`;
  return htmlDoc('POS Calibration & Scanner Test Card', ACTION_CSS, body);
}

/**
 * Rebuy / add-on / payout / chip-race / custom card. This is the old
 * printBluetoothReceipt body, now shared.
 */
export function buildActionReceiptsHtml(receipts, options = {}) {
  const list = Array.isArray(receipts) ? receipts : [receipts].filter(Boolean);
  const title = options.title || 'Receipts';
  return htmlDoc(title, ACTION_CSS, list.map(actionReceiptFragment).join('\n'));
}

/* ── Tournament Final Results Sheet ───────────────────────────── */

const RESULTS_CSS = `
@page { margin: 0; size: 80mm auto; }
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: 'Courier New', monospace; background: #fff; color: #000; -webkit-print-color-adjust: exact; }
.sheet { width: 72mm; padding: 5mm 4mm 8mm; margin: 0 auto; page-break-after: always; }
.sheet:last-child { page-break-after: avoid; }
.c { text-align: center; }
.b { font-weight: bold; }
.venue { text-align: center; font-size: 18px; font-weight: bold; text-transform: uppercase; letter-spacing: 1px; line-height: 1.2; }
.venue-sub { text-align: center; font-size: 11px; letter-spacing: 2px; text-transform: uppercase; color: #333; margin-bottom: 2mm; }
.title { text-align: center; font-size: 13px; font-weight: bold; text-transform: uppercase; margin: 2mm 0 1mm; }
.tourn { text-align: center; font-size: 15px; font-weight: bold; margin-bottom: 1mm; }
.when { text-align: center; font-size: 11px; color: #333; margin-bottom: 2mm; }
.d { border-top: 1px dashed #000; margin: 2.5mm 0; }
.rw { display: flex; justify-content: space-between; font-size: 12px; line-height: 1.7; }
.winner { text-align: center; margin: 3mm 0; }
.winner-label { font-size: 11px; text-transform: uppercase; letter-spacing: 1px; }
.winner-name { font-size: 20px; font-weight: bold; text-transform: uppercase; line-height: 1.15; margin-top: 1mm; }
.winner-prize { font-size: 15px; font-weight: bold; margin-top: 1mm; }
.res { display: flex; align-items: baseline; font-size: 12px; line-height: 1.8; }
.res-pos { width: 9mm; font-weight: bold; }
.res-name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding-right: 2mm; }
.res-amt { font-weight: bold; text-align: right; min-width: 18mm; }
.foot { text-align: center; font-size: 10px; color: #333; margin-top: 3mm; line-height: 1.5; }
`.trim();

function ordinal(n) {
  const num = Number(n);
  if (!Number.isFinite(num) || num <= 0) return '';
  const rem100 = num % 100;
  if (rem100 >= 11 && rem100 <= 13) return `${num}th`;
  const rem10 = num % 10;
  if (rem10 === 1) return `${num}st`;
  if (rem10 === 2) return `${num}nd`;
  if (rem10 === 3) return `${num}rd`;
  return `${num}th`;
}

function fmtDollars(v) {
  const num = Number(v);
  if (!Number.isFinite(num)) return '';
  return `$${Math.round(num).toLocaleString()}`;
}

function resultsSheetFragment(receipt) {
  const r = receipt || {};
  const results = Array.isArray(r.results) ? r.results : [];
  const location = [r.venue_city ?? r.venueCity, r.venue_state ?? r.venueState]
    .filter(Boolean).join(', ');
  const tournamentName = r.tournament_name ?? r.tournamentName ?? 'Tournament';
  const startedAt = r.started_at ?? r.startedAt ?? null;
  const endedAt = r.ended_at ?? r.endedAt ?? null;
  const winner = results.find(x => Number(x?.position) === 1) || null;

  // Summary rows are only printed when the value is actually known, so a
  // sheet never asserts a zero prize pool that nobody entered.
  const summaryRows = [
    ['Entries', r.total_entries, v => Number(v).toLocaleString()],
    ['Rebuys', r.total_rebuys, v => Number(v).toLocaleString()],
    ['Add-Ons', r.total_addons, v => Number(v).toLocaleString()],
    ['Prize Pool', r.prize_pool, fmtDollars],
    ['Total Paid', r.total_paid, fmtDollars],
    ['Overlay', r.overlay, fmtDollars]
  ]
    .filter(([, value]) => value !== null && value !== undefined && Number.isFinite(Number(value)))
    .map(([label, value, fmt]) => `<div class="rw"><span>${escapeHtml(label)}:</span><span class="b">${escapeHtml(fmt(value))}</span></div>`)
    .join('');

  return `<div class="sheet">
  ${receiptLogoHtml(r.venueLogoUrl || r.venue_logo_url, r.venueName || r.venue_name)}
  <div class="venue">${escapeHtml(r.venue_name ?? r.venueName ?? 'Poker Room')}</div>
  ${location ? `<div class="venue-sub">${escapeHtml(location)}</div>` : ''}
  <div class="title">Official Final Results</div>
  <div class="tourn">${escapeHtml(tournamentName)}</div>
  <div class="when">${escapeHtml(fmtDate(startedAt || endedAt))}${endedAt ? ` &nbsp; Ended ${escapeHtml(fmtTime(endedAt))}` : ''}</div>
  <div class="d"></div>
  ${winner ? `<div class="winner">
    <div class="winner-label">Champion</div>
    <div class="winner-name">${escapeHtml(winner.player_name || 'Player')}</div>
    ${Number(winner.amount) > 0 ? `<div class="winner-prize">${escapeHtml(fmtDollars(winner.amount))}</div>` : ''}
  </div><div class="d"></div>` : ''}
  ${results.length > 0 ? results.map(row => `<div class="res">
    <span class="res-pos">${escapeHtml(ordinal(row?.position))}</span>
    <span class="res-name">${escapeHtml(row?.player_name || 'Player')}</span>
    <span class="res-amt">${Number(row?.amount) > 0 ? escapeHtml(fmtDollars(row.amount)) : '--'}</span>
  </div>`).join('') : '<div class="c">No Finishing Order Recorded</div>'}
  ${summaryRows ? `<div class="d"></div>${summaryRows}` : ''}
  <div class="d"></div>
  <div class="foot">Printed ${escapeHtml(fmtDate(r.timestamp))} ${escapeHtml(fmtTime(r.timestamp))}</div>
  <div class="foot">Smarter.Poker</div>
</div>`;
}

/**
 * Full tournament results sheet. One `receipt` describes one tournament and
 * carries a `results` array of { position, player_name, amount }.
 *
 * @param {object|object[]} receipt
 * @param {object} [options]
 * @returns {string} HTML document
 */
export function buildResultsHtml(receipt, options = {}) {
  const list = Array.isArray(receipt) ? receipt : [receipt].filter(Boolean);
  const title = options.title
    || list[0]?.tournament_name
    || list[0]?.tournamentName
    || 'Tournament Results';
  return htmlDoc(title, RESULTS_CSS, list.map(resultsSheetFragment).join('\n'));
}

/** A payout job is a results sheet only when it carries a finishing order. */
function isResultsReceipt(receipt) {
  if (!receipt) return false;
  if (receipt.receipt_kind === 'reconciliation') return false;
  if (receipt.receipt_kind === 'tournament_results') return true;
  return Array.isArray(receipt.results);
}

/* ── Cash Drawer Reconciliation Sheet ─────────────────────────── */

/**
 * The sheet the cage balances the drawer against at the end of an event.
 *
 * Deliberately NOT a summary. Every expected figure is printed next to the
 * actual one and the difference, because a reconciliation sheet that only
 * shows the totals tells a manager there is a problem without telling them
 * where. The over/short line is the last thing on the money block so it is the
 * figure the eye lands on, and every discrepancy is listed underneath in full.
 */
const RECONCILIATION_CSS = `
@page { margin: 0; size: 80mm auto; }
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: 'Courier New', monospace; background: #fff; color: #000; -webkit-print-color-adjust: exact; }
.sheet { width: 72mm; padding: 5mm 4mm 8mm; margin: 0 auto; page-break-after: always; }
.sheet:last-child { page-break-after: avoid; }
.c { text-align: center; }
.b { font-weight: bold; }
.venue { text-align: center; font-size: 18px; font-weight: bold; text-transform: uppercase; letter-spacing: 1px; line-height: 1.2; }
.venue-sub { text-align: center; font-size: 11px; letter-spacing: 2px; text-transform: uppercase; color: #333; margin-bottom: 2mm; }
.title { text-align: center; font-size: 13px; font-weight: bold; text-transform: uppercase; margin: 2mm 0 1mm; }
.tourn { text-align: center; font-size: 15px; font-weight: bold; margin-bottom: 1mm; }
.when { text-align: center; font-size: 11px; color: #333; margin-bottom: 2mm; }
.d { border-top: 1px dashed #000; margin: 2.5mm 0; }
.dd { border-top: 2px solid #000; margin: 2.5mm 0; }
.sec { font-size: 11px; font-weight: bold; text-transform: uppercase; letter-spacing: 1px; margin: 2mm 0 1mm; }
.rw { display: flex; justify-content: space-between; font-size: 12px; line-height: 1.7; }
.rw3 { display: flex; font-size: 11px; line-height: 1.7; }
.rw3 .lbl { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding-right: 1mm; }
.rw3 .n { width: 17mm; text-align: right; }
.big { display: flex; justify-content: space-between; font-size: 15px; font-weight: bold; line-height: 1.6; margin: 1.5mm 0; }
.ok { font-size: 15px; font-weight: bold; text-align: center; padding: 2mm 0; border: 2px solid #000; margin: 2mm 0; }
.bad { font-size: 15px; font-weight: bold; text-align: center; padding: 2mm 0; border: 3px double #000; margin: 2mm 0; }
.note { font-size: 10px; line-height: 1.45; margin: 1mm 0; }
.sign-label { font-size: 11px; font-weight: bold; text-transform: uppercase; letter-spacing: 1px; margin-top: 4mm; }
.sign-line { border-bottom: 1px solid #000; height: 8mm; }
.foot { text-align: center; font-size: 10px; color: #333; margin-top: 3mm; line-height: 1.5; }
`.trim();

/** Signed money, so a short line reads "-125" and not "125". */
function fmtSigned(v) {
  const num = Number(v);
  if (!Number.isFinite(num)) return '0';
  const rounded = Math.round(num * 100) / 100;
  const abs = Math.abs(rounded).toLocaleString(undefined, { maximumFractionDigits: 2 });
  if (rounded > 0) return `+$${abs}`;
  if (rounded < 0) return `-$${abs}`;
  return '$0';
}

function fmtCents(v) {
  const num = Number(v);
  if (!Number.isFinite(num)) return '$0';
  return `$${(Math.round(num * 100) / 100).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
}

/** Expected / actual / difference, three columns. */
function reconRow(label, expected, actual) {
  const diff = (Number(actual) || 0) - (Number(expected) || 0);
  return `<div class="rw3">
    <span class="lbl">${escapeHtml(label)}</span>
    <span class="n">${escapeHtml(fmtCents(expected))}</span>
    <span class="n">${escapeHtml(fmtCents(actual))}</span>
    <span class="n b">${escapeHtml(fmtSigned(diff))}</span>
  </div>`;
}

function reconciliationSheetFragment(receipt) {
  const r = receipt || {};
  const location = [r.venue_city ?? r.venueCity, r.venue_state ?? r.venueState].filter(Boolean).join(', ');
  const expIn = r.expected_in || {};
  const actIn = r.actual_in || {};
  const expOut = r.expected_out || {};
  const actOut = r.actual_out || {};
  const variance = r.variance || {};
  const derivation = r.derivation || {};
  const counts = r.counts || {};
  const overShort = Number(variance.over_short) || 0;
  const balanced = r.balanced === true;
  const discrepancies = Array.isArray(r.discrepancies) ? r.discrepancies : [];
  const unpaid = Array.isArray(r.unpaid_itm) ? r.unpaid_itm : [];
  const w2g = Array.isArray(r.w2g_candidates) ? r.w2g_candidates : [];

  const methodRows = Object.entries(actIn.by_payment_method || {})
    .map(([method, v]) => `<div class="rw"><span>${escapeHtml(method)} x${escapeHtml(String(v?.count ?? 0))}</span><span class="b">${escapeHtml(fmtCents(v?.amount))}</span></div>`)
    .join('');

  return `<div class="sheet">
  ${receiptLogoHtml(r.venueLogoUrl || r.venue_logo_url, r.venueName || r.venue_name)}
  <div class="venue">${escapeHtml(r.venue_name ?? r.venueName ?? 'Poker Room')}</div>
  ${location ? `<div class="venue-sub">${escapeHtml(location)}</div>` : ''}
  <div class="title">Cash Drawer Reconciliation</div>
  <div class="tourn">${escapeHtml(r.tournament_name ?? r.tournamentName ?? 'Tournament')}</div>
  <div class="when">${escapeHtml(fmtDate(r.started_at || r.timestamp))}${r.ended_at ? ` &nbsp; Ended ${escapeHtml(fmtTime(r.ended_at))}` : ''}</div>
  <div class="dd"></div>

  <div class="sec">Field</div>
  <div class="rw"><span>Entries</span><span class="b">${escapeHtml(fmtNumber(counts.entries) || '0')}</span></div>
  <div class="rw"><span>Rebuys</span><span class="b">${escapeHtml(fmtNumber(counts.rebuys) || '0')}</span></div>
  <div class="rw"><span>Add-Ons</span><span class="b">${escapeHtml(fmtNumber(counts.addons) || '0')}</span></div>
  ${Number(counts.reentries) > 0 ? `<div class="rw"><span>Re-Entries</span><span class="b">${escapeHtml(fmtNumber(counts.reentries))}</span></div>` : ''}

  <div class="d"></div>
  <div class="sec">Cash In</div>
  <div class="rw3"><span class="lbl b">Bucket</span><span class="n b">Exp</span><span class="n b">Act</span><span class="n b">Diff</span></div>
  ${reconRow(`Buy-Ins X${Number(expIn.buyins?.count) || 0}`, expIn.buyins?.amount, actIn.by_type?.buyin?.amount)}
  ${reconRow(`Rebuys X${Number(expIn.rebuys?.count) || 0}`, expIn.rebuys?.amount, actIn.by_type?.rebuy?.amount)}
  ${reconRow(`Add-Ons X${Number(expIn.addons?.count) || 0}`, expIn.addons?.amount, actIn.by_type?.addon?.amount)}
  <div class="d"></div>
  ${reconRow('Total In', expIn.total, actIn.total)}
  ${methodRows ? `<div class="d"></div><div class="sec">By Payment Method</div>${methodRows}` : ''}

  <div class="d"></div>
  <div class="sec">Pool Derivation</div>
  <div class="rw"><span>House Fees</span><span class="b">${escapeHtml(fmtCents(derivation.house_fees))}</span></div>
  ${Number(derivation.bounty_pool_collected) > 0 ? `<div class="rw"><span>Bounty Pool</span><span class="b">${escapeHtml(fmtCents(derivation.bounty_pool_collected))}</span></div>` : ''}
  <div class="rw"><span>Prize Pool Collected</span><span class="b">${escapeHtml(fmtCents(derivation.prize_pool_collected))}</span></div>
  ${Number(derivation.overlay) > 0 ? `<div class="rw"><span>Overlay</span><span class="b">${escapeHtml(fmtCents(derivation.overlay))}</span></div>` : ''}
  <div class="rw"><span>Effective Prize Pool</span><span class="b">${escapeHtml(fmtCents(derivation.effective_prize_pool))}</span></div>

  <div class="d"></div>
  <div class="sec">Cash Out</div>
  <div class="rw3"><span class="lbl b">Bucket</span><span class="n b">Exp</span><span class="n b">Act</span><span class="n b">Diff</span></div>
  ${reconRow('Payouts', expOut.payouts, actOut.by_type?.payout?.amount)}
  ${Number(expOut.bounty_winnings) > 0 ? reconRow('Bounty Winnings', expOut.bounty_winnings, 0) : ''}
  <div class="d"></div>
  ${reconRow('Total Out', expOut.total, actOut.total)}

  <div class="dd"></div>
  <div class="big"><span>Net Expected</span><span>${escapeHtml(fmtCents(variance.net?.expected))}</span></div>
  <div class="big"><span>Net Actual</span><span>${escapeHtml(fmtCents(variance.net?.actual))}</span></div>
  <div class="${balanced ? 'ok' : 'bad'}">
    ${balanced ? 'BALANCED' : `${escapeHtml(String(variance.over_short_label || (overShort > 0 ? 'Over' : 'Short')).toUpperCase())} ${escapeHtml(fmtSigned(overShort))}`}
  </div>

  ${discrepancies.length > 0 ? `<div class="d"></div><div class="sec">Discrepancies (${escapeHtml(String(discrepancies.length))})</div>
  ${discrepancies.map(d => `<div class="note">${escapeHtml(String(d?.severity || 'note').toUpperCase())}: ${escapeHtml(d?.message ?? '')}</div>`).join('')}` : ''}

  ${unpaid.length > 0 ? `<div class="d"></div><div class="sec">Unpaid In The Money (${escapeHtml(String(unpaid.length))})</div>
  ${unpaid.map(u => `<div class="rw"><span>${escapeHtml(ordinal(u?.finish_position) || '--')} ${escapeHtml(u?.player_name ?? 'Player')}</span><span class="b">${escapeHtml(fmtCents(u?.payout_amount || u?.scheduled_amount))}</span></div>`).join('')}` : ''}

  ${w2g.length > 0 ? `<div class="d"></div><div class="sec">W-2G Required (${escapeHtml(String(w2g.length))})</div>
  ${w2g.map(x => `<div class="rw"><span>${escapeHtml(x?.player_name ?? 'Player')}</span><span class="b">Net ${escapeHtml(fmtCents(x?.net_amount))}</span></div>`).join('')}
  <div class="note">Net Of That Entry Buy-In. Collect The Taxpayer Identification Number Before The Player Leaves.</div>` : ''}

  <div class="sign-label">Cashier Signature</div>
  <div class="sign-line"></div>
  <div class="sign-label">Manager Signature</div>
  <div class="sign-line"></div>

  <div class="d"></div>
  <div class="foot">Printed ${escapeHtml(fmtDate(r.timestamp))} ${escapeHtml(fmtTime(r.timestamp))}</div>
  <div class="foot">Smarter.Poker</div>
</div>`;
}

/**
 * Full cash drawer reconciliation sheet. One `receipt` is one tournament and
 * carries the payload returned by
 * GET /api/commander/tournaments/:id/reconciliation plus the venue fields.
 *
 * @param {object|object[]} receipt
 * @param {object} [options]
 * @returns {string} HTML document
 */
export function buildReconciliationHtml(receipt, options = {}) {
  const list = Array.isArray(receipt) ? receipt : [receipt].filter(Boolean);
  const title = options.title
    || (list[0]?.tournament_name ? `Reconciliation, ${list[0].tournament_name}` : 'Cash Drawer Reconciliation');
  return htmlDoc(title, RECONCILIATION_CSS, list.map(reconciliationSheetFragment).join('\n'));
}

/** A payout job is a reconciliation sheet only when its receipts say so. */
function isReconciliationReceipt(receipt) {
  return !!receipt && receipt.receipt_kind === 'reconciliation';
}

/* ── Bag And Tag Card (end of a multi-day flight) ─────────────── */

/**
 * The tag that goes into the bag with the player's chips overnight. It is the
 * only record the room has that a stack belongs to a specific player, so it
 * carries the name in the largest type on the card, the chip count, the day
 * that just finished and the table/seat the stack was counted at (the floor
 * verifies the count against that seat before the bag is sealed).
 */
const BAG_TAG_CSS = `
@page { margin: 0; size: 80mm auto; }
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: Arial, Helvetica, sans-serif; background: #fff; color: #000; font-size: 15px; }
.tag { width: 72mm; margin: 0 auto; padding: 7mm 5mm 9mm; border-bottom: 2px dashed #000; page-break-after: always; }
.tag:last-child { page-break-after: avoid; border-bottom: none; }
.logo-wrap { text-align: center; margin-bottom: 3mm; }
.logo-wrap img { max-width: 36mm; max-height: 20mm; object-fit: contain; }
.venue-name { text-align: center; font-size: 22px; font-weight: 900; letter-spacing: 1px; text-transform: uppercase; line-height: 1.1; margin-bottom: 1mm; }
.venue-location { text-align: center; font-size: 12px; letter-spacing: 1.5px; text-transform: uppercase; color: #444; margin-bottom: 2mm; }
.tag-type { text-align: center; font-size: 14px; font-weight: bold; text-transform: uppercase; letter-spacing: 1px; margin-bottom: 1.5mm; }
.tourn-name { text-align: center; font-size: 17px; font-weight: bold; margin-bottom: 1mm; }
.day-line { text-align: center; font-size: 15px; font-weight: bold; text-transform: uppercase; margin-bottom: 3mm; }
.divider { border-top: 1px solid #000; margin: 4mm 0; }
.name-label { font-size: 12px; font-weight: bold; text-transform: uppercase; letter-spacing: 1px; }
.name-val { font-size: 26px; font-weight: 900; text-transform: uppercase; line-height: 1.15; word-break: break-word; margin-top: 1mm; }
.chip-label { text-align: center; font-size: 13px; font-weight: bold; text-transform: uppercase; letter-spacing: 1px; }
.chip-val { text-align: center; border: 3px solid #000; font-size: 34px; font-weight: 900; padding: 3mm 2mm; margin-top: 1.5mm; line-height: 1.1; }
.info-row { display: flex; justify-content: space-between; font-size: 14px; margin: 2.5mm 0; }
.sign-label { font-size: 12px; font-weight: bold; text-transform: uppercase; letter-spacing: 1px; margin-top: 5mm; }
.sign-line { border-bottom: 1px solid #000; height: 9mm; }
.footer-line { font-size: 12px; margin: 1.5mm 0; }
.copy-label { text-align: center; font-size: 13px; font-weight: bold; letter-spacing: 1px; margin-top: 4mm; }
`.trim();

function bagTagFragment(r, copyLabel) {
  const receipt = r || {};
  const logo = receipt.venueLogoUrl || receipt.venue_logo_url;
  const location = [receipt.venue_city, receipt.venue_state].filter(Boolean).join(', ');
  const chips = fmtNumber(receipt.chips);
  const day = Number(receipt.day);
  const totalDays = Number(receipt.total_days);
  const dayLine = Number.isFinite(day) && day > 0
    ? (Number.isFinite(totalDays) && totalDays > 0
      ? `End Of Day ${day} Of ${totalDays}`
      : `End Of Day ${day}`)
    : 'End Of Day';
  const hasSeat = receipt.table_number !== null && receipt.table_number !== undefined && receipt.table_number !== '';
  let bagQrBlock = '';
  if (receipt.qr_payload) {
    try {
      const sym = qrSymbol(String(receipt.qr_payload), { quietZone: 1 });
      bagQrBlock = `<div style="text-align:center;margin:3mm 0;">
        <svg width="112" height="112" viewBox="${-sym.quietZone} ${-sym.quietZone} ${sym.width} ${sym.width}" shape-rendering="crispEdges">
          <rect x="${-sym.quietZone}" y="${-sym.quietZone}" width="${sym.width}" height="${sym.width}" fill="#ffffff" />
          <path d="${sym.path}" fill="#000000" />
        </svg>
        <div style="font-size:10px;font-family:monospace;color:#333;">${escapeHtml(String(receipt.qr_payload).slice(0, 40))}</div>
      </div>`;
    } catch { /* non-fatal: print bag tag without QR */ }
  }

  return `<div class="tag">
  ${receiptLogoHtml(logo, receipt.venue_name || receipt.venueName)}
  <div class="venue-name">${escapeHtml(receipt.venue_name || 'Club')}</div>
  ${location ? `<div class="venue-location">${escapeHtml(location)}</div>` : ''}
  <div class="tag-type">Chip Bag Tag</div>
  <div class="tourn-name">${escapeHtml(receipt.tournament_name || 'Tournament')}</div>
  <div class="day-line">${escapeHtml(dayLine)}${receipt.flight_label ? ` &nbsp; ${escapeHtml(receipt.flight_label)}` : ''}</div>
  <div class="divider"></div>
  <div class="name-label">Player</div>
  <div class="name-val">${escapeHtml(receipt.player_name || 'Player')}</div>
  <div class="divider"></div>
  <div class="chip-label">Chip Count</div>
  <div class="chip-val">${escapeHtml(chips || '0')}</div>
  <div class="divider"></div>
  <div class="info-row"><span>Counted At:</span><span><b>${hasSeat ? `Table ${escapeHtml(receipt.table_number)}, Seat ${escapeHtml(receipt.seat_number)}` : 'No Seat Recorded'}</b></span></div>
  ${receipt.resume_time ? `<div class="info-row"><span>Returns:</span><span><b>${escapeHtml(fmtDate(receipt.resume_time))} ${escapeHtml(fmtTime(receipt.resume_time))}</b></span></div>` : ''}
  ${bagQrBlock}
  <div class="sign-label">Player Signature</div>
  <div class="sign-line"></div>
  <div class="sign-label">Floor Signature</div>
  <div class="sign-line"></div>
  <div class="divider"></div>
  <div class="footer-line">${escapeHtml(fmtDate(receipt.timestamp))}&nbsp;&nbsp;${escapeHtml(fmtTime(receipt.timestamp))}</div>
  <div class="copy-label">${escapeHtml(copyLabel)}</div>
</div>`;
}

/**
 * Build the print document for a set of bag tags. TWO cards per player by
 * default: one goes inside the sealed bag, one is the player's stub, which is
 * how the room proves at the start of the next day that the stack in the bag
 * is the stack the player bagged.
 *
 * @param {Array} receipts
 * @param {object} [options]
 * @param {string[]} [options.copies]
 * @param {string} [options.title]
 * @returns {string} HTML document
 */
export function buildBagTagsHtml(receipts, options = {}) {
  const list = Array.isArray(receipts) ? receipts : [receipts].filter(Boolean);
  const copies = Array.isArray(options.copies) && options.copies.length > 0
    ? options.copies
    : ['Bag Copy', "Player's Copy"];

  const body = list
    .map(r => copies.map(label => bagTagFragment(r, label)).join('\n'))
    .join('\n');

  return htmlDoc(options.title || 'Chip Bag Tags', BAG_TAG_CSS, body);
}

/** A custom job is a stack of bag tags only when its receipts say so. */
function isBagTagReceipt(receipt) {
  return !!receipt && receipt.receipt_kind === 'bag_tag';
}

/** A custom job is a kiosk comp redemption voucher when its receipts say so. */
function isCompVoucherReceipt(receipt) {
  return !!receipt && receipt.receipt_kind === 'comp_voucher';
}

/** A custom job is a cashier/membership payment receipt when its receipts say so. */
function isCashierReceipt(receipt) {
  return !!receipt && receipt.receipt_kind === 'cashier_receipt';
}

const CASHIER_RECEIPT_CSS = `
@page { margin: 0; size: 80mm auto; }
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: 'Courier New', monospace; background: #fff; color: #000; -webkit-print-color-adjust: exact; }
.r { width: 72mm; padding: 4mm; margin: 0 auto; page-break-after: always; border-bottom: 1px dashed #000; }
.r:last-child { page-break-after: avoid; border-bottom: none; }
.c { text-align: center; }
.b { font-weight: bold; }
.venue { text-align: center; font-size: 16px; font-weight: bold; text-transform: uppercase; line-height: 1.2; }
.sub { text-align: center; font-size: 11px; margin-top: 1mm; }
.title { text-align: center; font-size: 14px; font-weight: bold; text-transform: uppercase; margin: 2mm 0; }
.d { border-top: 1px dashed #000; margin: 2.5mm 0; }
.rw { display: flex; justify-content: space-between; gap: 6px; font-size: 11px; line-height: 1.5; margin-bottom: 1mm; }
.rw-val { font-weight: bold; text-align: right; word-break: break-word; }
.line { font-size: 11px; line-height: 1.5; margin-bottom: 1mm; word-break: break-word; }
.total { text-align: center; font-size: 22px; font-weight: bold; margin: 2mm 0; }
.foot { text-align: center; font-size: 10px; color: #333; margin-top: 1.5mm; line-height: 1.4; }
`.trim();

function cashierReceiptFragment(receipt) {
  const r = receipt || {};
  const venueName = r.venueName ?? r.venue_name ?? 'Club Commander';
  const subtitle = r.subtitle ? String(r.subtitle).trim() : '';
  const title = r.title ? String(r.title).trim() : 'PAYMENT RECEIPT';
  const lines = Array.isArray(r.lines) ? r.lines.filter((x) => x !== null && x !== undefined) : [];
  const total = r.total !== null && r.total !== undefined ? String(r.total).trim() : '';
  const footerList = Array.isArray(r.footer)
    ? r.footer.filter(Boolean).map((s) => String(s).trim())
    : (r.footer ? String(r.footer).split('\n').map((s) => s.trim()).filter(Boolean) : ['Smarter.Poker Club Commander']);

  const lineHtml = lines.map((item) => {
    if (item && typeof item === 'object') {
      const line = capitalizeReceiptLine(item);
      const label = String(line.label ?? line.key ?? '').trim();
      const value = String(line.value ?? '').trim();
      return `<div class="rw"><span>${escapeHtml(label ? `${label}:` : '')}</span><span class="rw-val${isLiteralReceiptValue(label, value) ? ' literal-receipt-value' : ''}">${escapeHtml(value)}</span></div>`;
    }
    return `<div class="line">${escapeHtml(String(item))}</div>`;
  }).join('\n  ');

  const footerHtml = footerList
    .map((line) => `<div class="foot">${escapeHtml(line)}</div>`)
    .join('\n  ');

  return `<div class="r">
  ${receiptLogoHtml(r.venueLogoUrl || r.venue_logo_url, r.venueName || r.venue_name)}
  <div class="venue">${escapeHtml(venueName)}</div>
  ${r.isReprint || r.is_reprint ? '<div class="sub">*** REPRINT ***</div>' : ''}
  ${subtitle ? `<div class="sub">${escapeHtml(subtitle)}</div>` : ''}
  <div class="d"></div>
  <div class="title">${escapeHtml(title)}</div>
  <div class="d"></div>
  ${lineHtml}
  ${payoutQrHtml(r)}
  ${total ? `<div class="d"></div><div class="total">${escapeHtml(total)}</div>` : ''}
  <div class="d"></div>
  ${footerHtml}
  ${r.copyLabel || r.copy_label ? `<div class="foot"><strong>${escapeHtml(r.copyLabel || r.copy_label)}</strong></div>` : ''}
</div>`;
}

/**
 * Render cashier / membership payment receipts (`receipt_kind: 'cashier_receipt'`)
 * into an 80mm plain black-on-white thermal HTML document for Print Station.
 */
export function buildCashierReceiptHtml(receipts, options = {}) {
  const list = Array.isArray(receipts) ? receipts : [receipts].filter(Boolean);
  const title = options.title || list[0]?.title || 'Payment Receipt';
  return htmlDoc(title, CASHIER_RECEIPT_CSS, list.map(cashierReceiptFragment).join('\n'));
}

/** Open the existing printer pairing prompt only for an explicit tablet print. */
export async function printTabletSeatSlip(receipt) {
  const printer = await import('./escposPrinter');
  if (!printer.isThermalPrinterConnected()) await printer.tryReconnectThermalPrinter();
  if (!printer.isThermalPrinterConnected()) await printer.connectThermalPrinter();
  return autoPrintReceipt({
    html: buildCashierReceiptHtml(receipt),
    thermalReceipts: [receipt],
    title: receipt.title,
    forceDirect: true,
  });
}

export function buildCompVoucherHtml(receipts, options = {}) {
  const list = Array.isArray(receipts) ? receipts : [receipts].filter(Boolean);
  const body = list.map((r) => `
<div class="ticket" style="width:72mm;margin:0 auto 10mm;padding:3mm 0;border-bottom:1px dashed #000;font-family:'Courier New',monospace;color:#000;font-size:12px;">
  <div style="text-align:center;">
    ${receiptLogoHtml(r.venueLogoUrl || r.venue_logo_url, r.venueName || r.venue_name)}
    <div style="font-size:16px;font-weight:bold;">${escapeHtml(r.venueName || r.venue_name || 'Club Commander')}</div>
    <div style="font-size:14px;font-weight:bold;">COMP REDEMPTION VOUCHER</div>
    <div style="display:inline-block;border:2px solid #000;padding:4px 10px;margin:6px 0;font-size:15px;font-weight:bold;letter-spacing:2px;">${escapeHtml(r.voucher_code || 'VOUCHER')}</div>
  </div>
  <div style="border-top:1px dashed #000;margin:6px 0;"></div>
  <div style="display:flex;justify-content:space-between;margin:3px 0;"><span>Member:</span><strong>${escapeHtml(r.member_name || 'Member')}</strong></div>
  ${r.member_number ? `<div style="display:flex;justify-content:space-between;margin:3px 0;"><span>Member #:</span><span>${escapeHtml(r.member_number)}</span></div>` : ''}
  <div style="display:flex;justify-content:space-between;margin:3px 0;"><span>Redeem For:</span><strong>${escapeHtml(r.redemption_label || r.redemption_type || 'Comp Voucher')}</strong></div>
  ${Number(r.time_minutes_added) > 0 ? `<div style="display:flex;justify-content:space-between;margin:3px 0;"><span>Table Time:</span><strong>+${escapeHtml(String(r.time_minutes_added))} Min</strong></div>` : ''}
  <div style="border-top:1px dashed #000;margin:6px 0;"></div>
  <div style="text-align:center;font-size:24px;font-weight:bold;margin:6px 0;">$${Number(r.amount || 0).toFixed(2)}</div>
  <div style="border-top:1px dashed #000;margin:6px 0;"></div>
  <div style="display:flex;justify-content:space-between;margin:3px 0;"><span>Remaining Comps:</span><strong>$${Number(r.new_balance || 0).toFixed(2)}</strong></div>
  ${r.comp_log_id ? `<div>Reference: ${escapeHtml(r.comp_log_id)}</div>` : ''}
  ${r.reason ? `<div>Reason: ${escapeHtml(r.reason)}</div>` : ''}
  ${r.authorized_by ? `<div>Processed By: ${escapeHtml(r.authorized_by)}</div>` : ''}
  ${receiptVerificationHtmlBlock(r)}
  <div style="text-align:center;font-size:10px;margin-top:8px;">Present This Voucher At Point Of Service.</div>
</div>`).join('\n');
  return htmlDoc(options.title || 'Comp Redemption Voucher', '@page { size: 80mm auto; margin: 0; } body { margin: 0; padding: 2mm; }', body);
}

/* ── Job Dispatcher ───────────────────────────────────────────── */

const JOB_TYPE_LABELS = {
  seat_change: 'Seat Change Cards',
  table_break: 'Seat Change Cards',
  buyin: 'Buy-In Receipts',
  rebuy: 'Rebuy Receipts',
  addon: 'Add-On Receipts',
  payout: 'Payout Receipts',
  chip_race: 'Chip Race Receipts',
  custom: 'Receipts'
};

const RESULTS_JOB_TITLE = 'Tournament Results';
const BAG_TAG_JOB_TITLE = 'Chip Bag Tags';
const RECONCILIATION_JOB_TITLE = 'Cash Drawer Reconciliation';

/**
 * Render a queued `commander_print_jobs` row into a single print document.
 * Returns '' when the job carries no receipts.
 *
 * @param {object} job  a commander_print_jobs row
 * @returns {string} HTML document (or empty string)
 */
export function buildJobHtml(job) {
  const receipts = Array.isArray(job?.payload?.receipts) ? job.payload.receipts : [];
  if (receipts.length === 0) return '';
  const title = job?.title || JOB_TYPE_LABELS[job?.job_type] || 'Receipts';

  if (receipts[0]?.receipt_kind === PREPARED_PRINT_COPY) {
    return buildThermalPayloadFallbackHtml(receipts, { title });
  }

  if (receipts.length > 0 && receipts[0]?.receipt_kind === 'seat_transfer') {
    return buildActionReceiptsHtml(receipts, { title });
  }

  switch (job?.job_type) {
    case 'seat_change':
    case 'table_break':
      return buildSeatChangeCardsHtml(receipts, { title });
    case 'buyin':
    case 'rebuy':
      if (job.job_type === 'rebuy' && receipts[0]?.receipt_kind !== REBUY_RECEIPT) {
        return buildActionReceiptsHtml(receipts.map(r => ({ actionType: 'rebuy', ...r })), { title });
      }
      return buildBuyinReceiptsHtml(receipts, { title, disableDualCopy: true });
    case 'payout':
      if (receipts.every(isCashierReceipt)) return buildCashierReceiptHtml(receipts, { title });
      // A payout job is one of three things: the end-of-event cash drawer
      // reconciliation sheet, the end-of-event results sheet, or a stack of
      // per-player payout cards. Each shape is identified by its own marker
      // (receipt_kind 'reconciliation', a `results` array) so the older
      // per-player cards keep printing exactly as before.
      if (receipts.some(isReconciliationReceipt)) {
        return buildReconciliationHtml(
          receipts.filter(isReconciliationReceipt),
          { title: job?.title || RECONCILIATION_JOB_TITLE }
        );
      }
      if (receipts.some(isResultsReceipt)) {
        return buildResultsHtml(
          receipts.filter(isResultsReceipt),
          { title: job?.title || RESULTS_JOB_TITLE }
        );
      }
      return buildActionReceiptsHtml(
        receipts.map(r => ({ actionType: 'payout', ...r })),
        { title }
      );
    case 'custom':
    case 'chip_race':
      // Cashier/membership receipts, bag-and-tag, and kiosk comp vouchers file
      // under 'custom' because commander_print_jobs_job_type_check accepts only
      // the installed enum. Each dispatches on receipt_kind cleanly.
      if (receipts.some(isCashierReceipt)) {
        return buildCashierReceiptHtml(
          receipts.filter(isCashierReceipt),
          { title: job?.title || 'Payment Receipt' }
        );
      }
      if (receipts.some(isCompVoucherReceipt)) {
        return buildCompVoucherHtml(
          receipts.filter(isCompVoucherReceipt),
          { title: job?.title || 'Comp Redemption Voucher' }
        );
      }
      if (receipts.some(isBagTagReceipt)) {
        return buildBagTagsHtml(
          receipts.filter(isBagTagReceipt),
          { title: job?.title || BAG_TAG_JOB_TITLE }
        );
      }
      return buildActionReceiptsHtml(
        receipts.map(r => ({ actionType: job?.job_type || 'custom', ...r })),
        { title }
      );
    default:
      return buildActionReceiptsHtml(
        receipts.map(r => ({ actionType: job?.job_type || 'custom', ...r })),
        { title }
      );
  }
}

/* ── Structured Thermal Payloads (Star TSP100III / ESC-POS) ──── */

export function buildBuyinThermalPayload(receipt, copyLabel, options = {}) {
  const f = normalizeBuyinFields(receipt, copyLabel, options);
  const L = f.labels;
  const verifyUrl = f.dealerPaper && !f.seatTicket && resolveReceiptVerificationUrl(f.r);

  const lines = [];
  if (f.scheduledStart) {
    lines.push({ label: L.tournamentDate, value: `${f.tournDate} ${f.tournTime}`.trim() });
  }
  lines.push({ label: L.name, value: f.playerName.toUpperCase() || 'PLAYER' });
  if (f.playerId) lines.push({ label: L.memberId, value: f.playerId });
  if (f.templateId === 'championship-mspt' && (f.entryNumber || f.receiptNum)) {
    lines.push({ label: L.entryNumber, value: f.entryNumber || f.receiptNum });
  }
  if (f.startingChips > 0) {
    lines.push({ label: L.startingStack, value: fmtNumber(f.startingChips) });
  }

  if (f.buyinAmount > 0) lines.push({ label: L.buyIn, value: fmtMoney(f.buyinAmount) });
  if (f.templateId === 'championship-mspt') {
    if (f.dealerAddon > 0) lines.push({ label: L.dealerAddOn, value: fmtMoney(f.dealerAddon) });
    if (f.buyinFee > 0) lines.push({ label: L.houseFee, value: fmtMoney(f.buyinFee) });
  } else {
    if (f.buyinFee > 0) lines.push({ label: L.entryFee, value: fmtMoney(f.buyinFee) });
    if (f.dealerAddon > 0) lines.push({ label: L.dealerAddOn, value: fmtMoney(f.dealerAddon) });
  }
  if (f.buyinMethod) lines.push({ label: L.buyInMethod, value: f.buyinMethod });

  const receivedLines = [
    ...(f.staffName ? [`${L.receivedBy}: ${f.staffName}`] : []),
    `${f.receivedDate}  ${f.receivedTime}`.trim(),
  ];

  const highlightBoxes = f.isAlternate
    ? []
    : [
        { label: L.table, value: f.tableNumber || '--' },
        { label: L.seat, value: f.seatNumber || '--' },
      ];
  const alternateCallout = f.isAlternate
    ? { label: L.alternate, value: f.alternateNumber || '--' }
    : null;

  return {
    venueName: f.venueName,
    venueLogoUrl: f.venueLogoUrl,
    subtitle: f.venueSubtitle,
    title: L.receiptTitle,
    eventName: f.tournamentName,
    eventSubtitle: f.flightName,
    templateId: f.templateId,
    paperWidth: f.paperWidth,
    density: f.density,
    highlightBoxes,
    ...(alternateCallout ? { alternateCallout } : {}),
    lines,
    totalLabel: f.templateId === 'championship-mspt' ? L.buyInAmount : L.totalBuyInAmount,
    total: f.total > 0 ? fmtMoney(f.total) : '',
    ticketNumber: f.templateId !== 'championship-mspt' ? (f.receiptNum || f.entryNumber) : '',
    receivedLines,
    ...(f.templateId === 'championship-mspt' ? { mediaRelease: f.mediaRelease, signatureLine: true, signatureCaption: L.initialsLine } : {}),
    disclaimer: f.disclaimer,
    copyLabel: f.displayCopy,
    isReprint: f.isReprint,
    reprintNumber: f.reprintNumber,
    reprintBanner: f.reprintBanner,
    cutMode: f.cutMode,
    marginTrim: f.marginTrim,
    ...(f.barcodeCode ? { barcode1d: f.barcodeCode, barcodeCaption: f.barcodeCode } : {}),
    // Thermal paper carries one QR. The code that seats the player wins it.
    ...(verifyUrl ? { qrCode: verifyUrl, qrCaption: L.verifyCaption, verification_url: verifyUrl } : {}),
    ...(f.seatTicket ? { qrCode: f.seatTicket, qrCaption: L.seatTicketCaption } : {}),
    footer: [],
  };
}

function buildSeatChangeThermalPayload(r, copyLabel) {
  const receipt = r || {};
  const verifyUrl = dealerCopy(copyLabel) && !receipt.seat_ticket && resolveSeatSlipVerificationUrl(receipt.seat_slip_reference);
  const location = [receipt.venue_city, receipt.venue_state].filter(Boolean).join(', ');
  const buyin = Number(receipt.buyin_amount);
  const hasFrom = receipt.from_table !== null && receipt.from_table !== undefined && receipt.from_table !== '';
  const chips = fmtNumber(receipt.chips);
  const lines = [
    { label: 'Event', value: `${receipt.tournament_name || 'Tournament'}${Number.isFinite(buyin) && buyin > 0 ? ` - $${buyin.toLocaleString()}` : ''}` },
    { label: 'Player', value: String(receipt.player_name || 'Player').toUpperCase() },
  ];
  if (hasFrom) lines.push({ label: 'Moved From', value: `T${receipt.from_table} S${receipt.from_seat ?? ''}`.trim() });
  if (chips) lines.push({ label: 'Chip Count', value: chips });
  lines.push({ label: 'Issued', value: `${fmtDate(receipt.timestamp)} ${fmtTime(receipt.timestamp)}`.trim() });

  return {
    venueName: receipt.venueName || receipt.venue_name || 'Club Commander',
    venueLogoUrl: receipt.venueLogoUrl || receipt.venue_logo_url,
    subtitle: location,
    title: 'TOURNAMENT SEAT CHANGE CARD',
    highlightBoxes: [
      { label: 'Table', value: receipt.to_table ?? '--' },
      { label: 'Seat', value: receipt.to_seat ?? '--' },
    ],
    lines,
    ...(verifyUrl ? { qrCode: verifyUrl, qrCaption: SEAT_SLIP_VERIFY_CAPTION } : {}),
    ...(receipt.seat_ticket && dealerCopy(copyLabel) ? { qrCode: receipt.seat_ticket, qrCaption: SEAT_TICKET_CAPTION } : {}),
    footer: [copyLabel, 'Smarter.Poker'],
  };
}

function buildActionThermalPayload(r, defaultAction = 'Receipt') {
  const receipt = r || {};
  const meta = resolveCasinoActionMeta({ ...receipt, actionType: receipt.actionType ?? receipt.action_type ?? defaultAction });
  const costNum = Number(receipt.cost ?? receipt.amount);
  const feeNum = Number(receipt.fee ?? receipt.buyin_fee);
  const chipsNum = Number(receipt.chips ?? receipt.chips_added);
  const memberNum = String(receipt.memberNumber ?? receipt.member_number ?? '').trim();
  const tableNum = receipt.tableNumber ?? receipt.table_number ?? '';
  const seatNum = receipt.seatNumber ?? receipt.seat_number ?? '';
  const staffName = String(receipt.employee_name ?? receipt.staffName ?? receipt.staff_name ?? '').trim();
  const authorizerName = String(receipt.authorized_by ?? receipt.authorizerName ?? '').trim();
  const transactionNumber = String(receipt.transaction_number ?? receipt.transactionNumber ?? '').trim();
  const lines = [
    { label: 'Event', value: receipt.tournamentName ?? receipt.tournament_name ?? 'Tournament' },
    { label: 'Player', value: String(receipt.playerName ?? receipt.player_name ?? 'Player').toUpperCase(), bold: true },
  ];
  if (memberNum) lines.push({ label: 'Member #', value: memberNum });
  if (tableNum || seatNum) lines.push({ label: 'Table / Seat', value: `T${tableNum || '--'} S${seatNum || '--'}` });
  if (Number.isFinite(chipsNum) && chipsNum > 0) {
    lines.push({ label: 'Chips Added', value: `+${chipsNum.toLocaleString()}` });
  }
  if (Number.isFinite(feeNum) && feeNum > 0) {
    lines.push({ label: 'House Fee', value: fmtMoney(feeNum) });
  }
  const extraLines = Array.isArray(receipt.lines) ? receipt.lines : [];
  for (const line of extraLines) {
    if (line && typeof line === 'object') {
      lines.push({ label: String(line.label ?? ''), value: String(line.value ?? '') });
    } else if (line !== null && line !== undefined) {
      lines.push(String(line));
    }
  }
  lines.push({ label: 'Time', value: `${fmtDate(receipt.timestamp)} ${fmtTime(receipt.timestamp)}`.trim() });
  const verifyUrl = resolveReceiptVerificationUrl(receipt);

  return {
    venueName: receipt.venueName ?? receipt.venue_name ?? 'Club Commander',
    venueLogoUrl: receipt.venueLogoUrl || receipt.venue_logo_url,
    title: receipt.receipt_label || meta.badge,
    templateId: 'modern-high-contrast',
    lines,
    totalLabel: meta.amountLabel.toUpperCase(),
    total: Number.isFinite(costNum) && costNum > 0 ? fmtMoney(costNum) : '',
    ...(meta.sigLabels.length >= 2 ? { dualSignatures: meta.sigLabels } : meta.sigLabels.length === 1 ? { signatureLine: true, signatureCaption: meta.sigLabels[0] } : {}),
    ...(verifyUrl ? { qrCode: verifyUrl, qrCaption: 'Scan To Verify Receipt', verification_url: verifyUrl } : {}),
    ...payoutQr(receipt),
    footer: [
      transactionNumber ? `Transaction #: ${transactionNumber}` : '',
      staffName ? `Employee: ${staffName}` : '',
      authorizerName ? `Authorized By: ${authorizerName}` : '',
      'Smarter.Poker Club Commander',
    ].filter(Boolean),
  };
}

/**
 * Convert ANY queued `commander_print_jobs` row (or single receipt bundle) into
 * an array of structured thermal receipt payloads ready for direct Star TSP100III
 * (Star Graphic Mode) or ESC/POS printing. Each element produces one physical
 * cut receipt.
 *
 * @param {object} job
 * @param {object} [options]
 * @returns {Array<object>}
 */
export function buildThermalReceiptsForJob(job, options = {}) {
  const receipts = (Array.isArray(job?.payload?.receipts) ? job.payload.receipts : []).map(r => {
    const url = r?.venueLogoUrl || r?.venue_logo_url;
    const logo = receiptArtwork(url, r?.venueName || r?.venue_name || options.venueName, job.venue_id);
    return url === logo ? r : { ...r, venueLogoUrl: logo, venue_logo_url: logo };
  });
  if (receipts.length === 0) return [];
  const fallbackVenue = options.venueName || 'Club Commander Poker Room';
  const firstKind = receipts[0]?.receipt_kind;

  if (firstKind === PREPARED_PRINT_COPY) {
    return receipts.filter((receipt) => receipt?.receipt_kind === PREPARED_PRINT_COPY);
  }

  if (firstKind === 'cashier_receipt' || receipts.some(isCashierReceipt)) {
    return receipts.filter(isCashierReceipt).map((r) => {
      const footer = Array.isArray(r.footer)
        ? r.footer.filter(Boolean).map((s) => String(s))
        : (r.footer ? [String(r.footer)] : ['Smarter.Poker Club Commander']);
      return {
        venueName: r.venueName || r.venue_name || fallbackVenue,
        venueLogoUrl: r.venueLogoUrl || r.venue_logo_url,
        ...(r.subtitle ? { subtitle: String(r.subtitle) } : {}),
        title: String(r.title || 'PAYMENT RECEIPT'),
        ...payoutQr(r),
        lines: Array.isArray(r.lines) ? r.lines : [],
        total: r.total !== null && r.total !== undefined ? String(r.total) : '',
        copyLabel: r.copyLabel || r.copy_label,
        footer,
      };
    });
  }

  if (firstKind === 'cash_seat') {
    const d = receipts[0] || {};
    const copies = Array.isArray(d.copies) && d.copies.length > 0 ? d.copies : ["Dealer's Copy", "Player's Copy"];
    const buyin = Number(d.buyin_amount || 0);
    return copies.map((copyLabel) => ({
      venueName: d.venue_name || d.venueName || fallbackVenue,
      venueLogoUrl: d.venueLogoUrl || d.venue_logo_url,
      title: 'CASH GAME SEAT RECEIPT',
      highlightBoxes: [
        { label: 'Table', value: d.table_number ?? d.to_table ?? '--' },
        { label: 'Seat', value: d.seat_number ?? d.to_seat ?? '--' },
      ],
      lines: [
        { label: 'Player', value: d.player_name || d.playerName || 'Player' },
        { label: 'Game', value: `${String(d.game_type || 'NLH').toUpperCase()} ${d.stakes || ''}`.trim() },
        ...(d.from_table ? [{ label: 'Moved From', value: `Table ${d.from_table}${d.from_seat ? ` Seat ${d.from_seat}` : ''}` }] : []),
        { label: 'Issued', value: `${fmtDate(d.timestamp)} ${fmtTime(d.timestamp)}`.trim() },
      ],
      total: buyin > 0 ? `$${buyin.toLocaleString()}` : '',
      footer: [copyLabel, 'Smarter.Poker'],
    }));
  }

  if (firstKind === 'w2g') {
    const d = receipts[0] || {};
    const gross = Number(d.gross_proceeds ?? d.gross_amount ?? 0) || 0;
    const buyIn = Number(d.wager ?? d.buy_in ?? 0) || 0;
    const net = Number(d.box1_reportable_winnings ?? d.net_amount ?? (gross - buyIn)) || 0;
    const withheld = Number(d.box4_federal_withheld ?? d.withholding_amount ?? 0) || 0;
    return ['CLUB / CASINO COPY', 'PLAYER COPY'].map((copyLabel) => ({
      venueName: d.payer_name || d.venue_name || fallbackVenue,
      venueLogoUrl: d.venueLogoUrl || d.venue_logo_url,
      title: 'W-2G PAYMENT SUMMARY',
      copyLabel,
      lines: [
        { label: 'Winner', value: d.winner_name || d.player_name || 'Player' },
        ...(d.event_name ? [{ label: 'Event', value: d.event_name }] : []),
        ...(d.id ? [{ label: 'Tax Event Reference', value: d.id }] : []),
        { label: 'Date Won', value: d.box2_date_won || d.event_date || '--' },
        { label: 'Wager Type', value: d.box3_wager_type || d.event_type || 'Poker Tournament' },
        { label: 'Gross Proceeds', value: `$${gross.toFixed(2)}` },
        { label: 'Less Buy-In', value: `$${buyIn.toFixed(2)}` },
        { label: 'Fed Withheld', value: `$${withheld.toFixed(2)}` },
        'Winner Signature: ____________________',
        'Manager Signature: ___________________',
      ],
      total: `$${net.toFixed(2)}`,
      footer: [
        ...(d.employee_name ? [`Employee: ${d.employee_name}`] : []),
        'Payment Summary Only - Use Tax Compliance For Official Filing',
      ],
    }));
  }

  if (firstKind === 'member_card') {
    const requiresHtmlPrint = receipts.some((d) => {
      const rec = d || {};
      const fmt = String(rec.card_format || rec.format || '').trim().toLowerCase();
      const theme = String(rec.card_theme || rec.cardTheme || '').trim().toLowerCase();
      return fmt === 'cr80' || theme === 'dark';
    });
    if (requiresHtmlPrint) {
      return [];
    }
    return receipts
      .map((d) => {
        const rec = d || {};
        const qr = String(rec.qr_code || rec.member_number || '').trim();
        if (!qr) return null;
        const venue = rec.venue_name || rec.venueName || rec.venue?.name || fallbackVenue;
        const name =
          rec.member_name ||
          rec.player_name ||
          rec.name ||
          `${rec.first_name || ''} ${rec.last_name || ''}`.trim() ||
          'Member';
        const tierRaw = String(rec.membership_tier || '').trim();
        const tierLabel = tierRaw ? tierRaw.replace(/_/g, ' ').toUpperCase() : 'MEMBER';
        return {
          venueName: venue,
          venueLogoUrl: rec.venueLogoUrl || rec.venue_logo_url,
          subtitle: tierLabel,
          title: '',
          centeredName: name,
          qrCode: qr,
          qrCaption: rec.member_number || qr,
          lines: [],
          footer: [],
        };
      })
      .filter(Boolean);
  }

  if (firstKind === 'test_slip') {
    const d = receipts[0] || {};
    return [buildCalibrationThermalPayload({
      venueName: d.venueName || fallbackVenue,
      venueLogoUrl: d.venueLogoUrl || d.venue_logo_url,
      stationName: d.stationName || 'Primary Print Station',
      printerHost: d.printerHost || '',
      printerMac: d.printerMac || '',
      desktopVersion: d.desktopVersion || '',
      timestamp: d.timestamp,
    })];
  }

  if (receipts.some(isCompVoucherReceipt)) {
    return receipts.filter(isCompVoucherReceipt).map((r) => {
      const verifyUrl = resolveReceiptVerificationUrl(r);
      return {
        venueName: r.venue_name || fallbackVenue,
        venueLogoUrl: r.venueLogoUrl || r.venue_logo_url,
        title: 'COMP REDEMPTION VOUCHER',
        lines: [
          { label: 'Voucher Code', value: r.voucher_code || 'VOUCHER' },
          { label: 'Member', value: r.member_name || 'Member' },
          ...(r.member_number ? [{ label: 'Member #', value: r.member_number }] : []),
          { label: 'Redeem For', value: r.redemption_label || r.redemption_type || 'Comp Voucher' },
          ...(Number(r.time_minutes_added) > 0 ? [{ label: 'Table Time', value: `+${r.time_minutes_added} Min` }] : []),
          ...(r.comp_log_id ? [{ label: 'Reference', value: r.comp_log_id }] : []),
          ...(r.reason ? [{ label: 'Reason', value: r.reason }] : []),
          ...(r.authorized_by ? [{ label: 'Processed By', value: r.authorized_by }] : []),
          { label: 'Remaining', value: `$${Number(r.new_balance || 0).toFixed(2)}` },
        ],
        total: `$${Number(r.amount || 0).toFixed(2)}`,
        ...(verifyUrl ? { qrCode: verifyUrl, qrCaption: 'Scan To Verify Voucher', verification_url: verifyUrl } : {}),
        footer: ['Present Voucher At Point Of Service', 'Smarter.Poker Club Commander'],
      };
    });
  }

  if (receipts.some(isBagTagReceipt)) {
    const copies = Array.isArray(options.copies) && options.copies.length > 0 ? options.copies : ['Bag Copy', "Player's Copy"];
    const out = [];
    for (const r of receipts.filter(isBagTagReceipt)) {
      const chips = fmtNumber(r.chips) || '0';
      const hasSeat = r.table_number !== null && r.table_number !== undefined && r.table_number !== '';
      for (const copyLabel of copies) {
        out.push({
          venueName: r.venue_name || fallbackVenue,
          venueLogoUrl: r.venueLogoUrl || r.venue_logo_url,
          title: 'CHIP BAG TAG',
          highlightBoxes: [{ label: 'Chips', value: chips }],
          lines: [
            { label: 'Event', value: r.tournament_name || 'Tournament' },
            { label: 'Player', value: String(r.player_name || 'Player').toUpperCase() },
            { label: 'Counted At', value: hasSeat ? `T${r.table_number} S${r.seat_number}` : 'No Seat' },
            ...(r.flight_label ? [{ label: 'Flight', value: r.flight_label }] : []),
            ...(r.resume_time ? [{ label: 'Resumes', value: r.resume_time }] : []),
            'Player Sign: _________________________',
            'Floor Sign: __________________________',
          ],
          ...(r.qr_payload ? { qrCode: String(r.qr_payload), qrCaption: String(r.qr_payload).slice(0, 40) } : {}),
          footer: [copyLabel, `${fmtDate(r.timestamp)} ${fmtTime(r.timestamp)}`.trim()],
        });
      }
    }
    return out;
  }

  if (receipts.length > 0 && receipts[0]?.receipt_kind === 'seat_transfer') {
    const out = [];
    for (const r of receipts) {
      out.push({
        venueName: r.venue_name || fallbackVenue,
        venueLogoUrl: r.venueLogoUrl || r.venue_logo_url,
        title: 'SEAT TRANSFER TICKET',
        highlightBoxes: [
          { label: 'Destination', value: `T${r.to_table || '?'}${r.to_seat ? ` S${r.to_seat}` : ''}` },
        ],
        lines: [
          { label: 'Player', value: String(r.player_name || 'Player').toUpperCase() },
          ...(r.from_table ? [{ label: 'From Table', value: `Table ${r.from_table}` }] : []),
          ...(r.game_label ? [{ label: 'Game', value: r.game_label }] : []),
          'Present At Destination Table Tablet To Complete Move',
        ],
        ...(r.qr_payload ? { qrCode: String(r.qr_payload), qrCaption: String(r.qr_payload).slice(0, 42) } : {}),
        footer: [`${fmtDate(r.timestamp)} ${fmtTime(r.timestamp)}`.trim()],
      });
    }
    return out;
  }

  switch (job?.job_type) {
    case 'seat_change':
    case 'table_break': {
      return receipts.map(r => buildSeatChangeThermalPayload({ venue_name: fallbackVenue, ...r }, "Dealer's Copy"));
    }
    case 'buyin':
    case 'rebuy':
      if (job.job_type === 'rebuy' && receipts[0]?.receipt_kind !== REBUY_RECEIPT) {
        return receipts.map((r) => buildActionThermalPayload({ venue_name: fallbackVenue, ...r }, 'rebuy'));
      }
      return receipts.flatMap((receipt) => tournamentCopiesForReceipt(receipt, options).map((label) =>
        buildBuyinThermalPayload({ venue_name: fallbackVenue, ...receipt }, label, {
          ...options,
          isReprint: Boolean(options.isReprint || receipt?.isReprint || receipt?.is_reprint),
        })
      ));
    case 'payout': {
      if (receipts.some(isReconciliationReceipt)) {
        return receipts.filter(isReconciliationReceipt).map((r) => ({
          venueName: r.venue_name || fallbackVenue,
          venueLogoUrl: r.venueLogoUrl || r.venue_logo_url,
          title: 'CASH DRAWER RECONCILIATION',
          lines: [
            { label: 'Event', value: r.tournament_name || 'Tournament' },
            { label: 'Entries', value: fmtNumber(r.counts?.entries) || '0' },
            { label: 'Cash In Act', value: fmtCents(r.actual_in?.total) },
            { label: 'Cash Out Act', value: fmtCents(r.actual_out?.total) },
            { label: 'Net Expected', value: fmtCents(r.variance?.net?.expected) },
            { label: 'Net Actual', value: fmtCents(r.variance?.net?.actual) },
            { label: 'Status', value: r.balanced ? 'BALANCED' : fmtSigned(r.variance?.over_short) },
          ],
          footer: ['Cashier / Manager Sign-Off Required', 'Smarter.Poker'],
        }));
      }
      if (receipts.some(isResultsReceipt)) {
        return receipts.filter(isResultsReceipt).map((r) => {
          const results = Array.isArray(r.results) ? r.results : [];
          return {
            venueName: r.venue_name || fallbackVenue,
            venueLogoUrl: r.venueLogoUrl || r.venue_logo_url,
            title: 'OFFICIAL FINAL RESULTS',
            lines: [
              { label: 'Event', value: r.tournament_name || 'Tournament' },
              ...results.slice(0, 20).map((row) => ({
                label: `${ordinal(row?.position)} ${row?.player_name || 'Player'}`,
                value: Number(row?.amount) > 0 ? fmtDollars(row.amount) : '--',
              })),
            ],
            total: Number(r.total_paid) > 0 ? fmtDollars(r.total_paid) : '',
            footer: [`Printed ${fmtDate(r.timestamp)} ${fmtTime(r.timestamp)}`.trim(), 'Smarter.Poker'],
          };
        });
      }
      return receipts.map((r) => buildActionThermalPayload({ venue_name: fallbackVenue, ...r }, 'payout'));
    }
    default:
      return receipts.map((r) => buildActionThermalPayload({ venue_name: fallbackVenue, ...r }, job?.job_type || 'custom'));
  }
}

/* ── The browser-side auto-print helpers ──────────────────────── */

export async function prepareBrowserPrintImage(img, logos) {
  const isLogo = img.hasAttribute?.('data-receipt-logo');
  try {
    await img.decode();
  } catch {
    if (!isLogo || img.getAttribute('src') === JAQK_INK || img.getAttribute('src') === DEFAULT_RECEIPT_LOGO_URL) return;
    img.src = DEFAULT_RECEIPT_LOGO_URL;
    await img.decode();
  }
  if (!isLogo || !img.naturalWidth || !img.naturalHeight) return;
  try {
    const source = img.src;
    if (!logos.has(source)) {
      const canvas = img.ownerDocument.createElement('canvas');
      const scale = Math.min(1, 576 / img.naturalWidth, 576 / img.naturalHeight);
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const raster = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const ink = solidReceiptLogo(raster.data, canvas.width, canvas.height);
      if (!ink.some(Boolean)) return;
      raster.data.set(ink);
      ctx.putImageData(raster, 0, 0);
      logos.set(source, canvas.toDataURL('image/png'));
    }
    img.src = logos.get(source);
    await img.decode();
  } catch {
    // Preserve the original branding if the image is unavailable to canvas.
  }
}

function printHtmlViaIframe(html, opts = {}) {
  if (typeof document === 'undefined' || !document.body || typeof document.createElement !== 'function') {
    return false;
  }

  let iframe = null;
  try {
    iframe = document.createElement('iframe');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.setAttribute('data-commander-print-frame', '1');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    iframe.style.visibility = 'hidden';
    iframe.style.pointerEvents = 'none';
    document.body.appendChild(iframe);

    const frameWin = iframe.contentWindow;
    const frameDoc = iframe.contentDocument || frameWin?.document;
    if (!frameWin || !frameDoc || typeof frameWin.print !== 'function') {
      iframe.remove();
      return false;
    }

    frameDoc.open();
    frameDoc.write(html);
    frameDoc.close();
    if (opts.title) {
      try { frameDoc.title = opts.title; } catch { /* ignore */ }
    }

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      try { iframe.remove(); } catch { /* ignore */ }
    };

    try {
      frameWin.addEventListener('afterprint', cleanup, { once: true });
    } catch { /* ignore */ }

    const hasImages = /<img\b/i.test(html);
    const delay = Number.isFinite(Number(opts.delayMs))
      ? Number(opts.delayMs)
      : (hasImages ? 350 : 120);

    const triggerPrint = () => {
      if (cleaned || iframe.isConnected === false) return;
      try {
        frameWin.focus();
        frameWin.print();
      } catch (e) {
        console.warn('[receiptTemplates] iframe print failed:', e?.message || e);
      }
      setTimeout(cleanup, 60000);
    };

    if (hasImages && typeof frameDoc.querySelectorAll === 'function') {
      const imgs = Array.from(frameDoc.querySelectorAll('img')).filter((img) => typeof img?.decode === 'function');
      if (imgs.length > 0) {
        let fired = false;
        const once = () => {
          if (fired) return;
          fired = true;
          triggerPrint();
        };
        const hasPendingImg = imgs.some((img) => img.complete === false);
        const safetyTimer = setTimeout(once, Math.max(delay, hasPendingImg ? 2500 : 900));
        const logos = new Map();
        Promise.allSettled(imgs.map(img => prepareBrowserPrintImage(img, logos))).then(() => {
          clearTimeout(safetyTimer);
          once();
        });
        return true;
      }
    }

    setTimeout(triggerPrint, delay);

    return true;
  } catch (err) {
    console.warn('[receiptTemplates] iframe print setup failed:', err?.message || err);
    try { iframe?.remove(); } catch { /* ignore */ }
    return false;
  }
}

/**
 * Print an HTML receipt document automatically without opening a popup window
 * that browsers block after async requests.
 *
 * Uses a hidden iframe (`contentWindow.print()`) first so popup blockers never
 * eat receipts after async fetches, and falls back to `window.open()` only if
 * iframe printing is unavailable in the host environment.
 *
 * @param {string} html
 * @param {object} [opts]
 * @param {string} [opts.title]
 * @param {number} [opts.delayMs]  ms to wait before print() so images load
 * @returns {boolean} true if print was dispatched
 */
export function printHtml(html, opts = {}) {
  if (typeof window === 'undefined') return false;
  if (window.__cashierPractice) return Boolean(window.__cashierPractice.printOff());
  if (!html) return false;

  if (printHtmlViaIframe(html, opts)) {
    return true;
  }

  let pw = null;
  try {
    pw = window.open('', '_blank', 'width=420,height=700');
  } catch (err) {
    console.warn('[receiptTemplates] window.open threw:', err?.message || err);
    return false;
  }
  if (!pw || pw.closed || typeof pw.document === 'undefined') return false;

  try {
    pw.document.open();
    pw.document.write(html);
    pw.document.close();
    if (opts.title) {
      try { pw.document.title = opts.title; } catch (e) { console.warn('[App] Handled exception:', e?.message || e); }
    }
    const delay = Number.isFinite(Number(opts.delayMs)) ? Number(opts.delayMs) : 350;
    setTimeout(() => {
      try { pw.print(); pw.close(); } catch (e) { console.warn('[App] Handled exception:', e?.message || e); }
    }, delay);
    return true;
  } catch (err) {
    console.warn('[receiptTemplates] print window write failed:', err?.message || err);
    try { pw.close(); } catch (e) { console.warn('[App] Handled exception:', e?.message || e); }
    return false;
  }
}

/**
 * Universal standard auto-print dispatcher for every Club Commander receipt.
 *
 * 1. Tries direct silent hardware print FIRST (Star TSP100III via WebUSB Star
 *    Graphic Mode, or ESC/POS via WebUSB/WebSerial, auto-reconnecting any
 *    previously paired printer with zero dialog and zero clicks).
 * 2. Falls back seamlessly to zero-popup hidden-iframe browser auto-print when
 *    no direct USB/Serial printer is paired.
 *
 * @param {object} params
 * @param {string} [params.html]             80mm black-on-white HTML receipt document
 * @param {object|Array<object>} [params.thermalReceipts]  structured receipt payload(s)
 * @param {string} [params.title]
 * @param {number} [params.delayMs]
 * @param {boolean} [params.forceDirect]     attempt direct print even if silent toggle was turned off
 * @returns {Promise<{ printed: boolean, method: 'direct'|'browser'|'none', printer?: object, protocol?: string, transport?: string, bytesWritten?: number }>}
 */
/**
 * Hydrate any un-rendered `data-receipt-qr-slot="..."` blocks in HTML receipt
 * markup with crisp inline SVG QR matrices using a dynamic import of `qrcode`
 * so First Load JS budgets on staff screens remain unaffected.
 */
export async function hydrateHtmlReceiptQrSlots(html) {
  if (!html || typeof html !== 'string' || !html.includes('data-receipt-qr-slot="')) {
    return html;
  }
  try {
    const mod = await import('qrcode');
    const QRCode = mod?.default || mod;
    if (!QRCode || typeof QRCode.create !== 'function') return html;
    return html.replace(
      /<div data-receipt-qr-slot="([^"]+)"[^>]*><\/div>/g,
      (match, encodedUrl) => {
        try {
          const decodedUrl = String(encodedUrl)
            .replace(/&amp;/g, '&')
            .replace(/&quot;/g, '"')
            .replace(/&#39;/g, "'")
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>');
          const { modules } = QRCode.create(decodedUrl, { errorCorrectionLevel: 'M' });
          return `<div style="margin:2mm 0;">${renderQrSvgFromModules(modules)}</div>`;
        } catch {
          return match;
        }
      }
    );
  } catch {
    return html;
  }
}

/**
 * Render any structured thermal receipt payload (e.g., from the Print Audit Log
 * or Failed-Print Queue) into a clean black-on-white HTML receipt document so
 * reprints and retries also succeed on Desktop Silent and Browser-only stations.
 */
export function buildThermalPayloadFallbackHtml(payload, options = {}) {
  const list = Array.isArray(payload) ? payload.filter(Boolean) : (payload ? [payload] : []);
  if (list.length === 0) return '';
  const pos = readStoredPosSettings();
  const paperWidth = options.paperWidth || list[0]?.paperWidth || pos.paperWidth || '80mm';
  const isNarrow = paperWidth === '58mm';
  const pageMm = isNarrow ? '58mm' : '80mm';
  const bodyMm = isNarrow ? '52mm' : '72mm';

  const css = `
@page { margin: 0; size: ${pageMm} auto; }
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: Arial, Helvetica, sans-serif; background: #fff; color: #000; -webkit-print-color-adjust: exact; }
.slip { width: ${bodyMm}; margin: 0 auto; padding: ${isNarrow ? '3mm 2mm' : '4.5mm 3.5mm'}; page-break-after: always; }
.slip:last-child { page-break-after: avoid; }
.c { text-align: center; }
.reprint-banner { text-align: center; font-size: ${isNarrow ? '12px' : '13px'}; font-weight: 900; letter-spacing: 2px; border: 2px double #000; background: #F3F4F6; color: #000; padding: 1.5mm 2mm; margin-bottom: 2.5mm; text-transform: uppercase; }
.venue { font-size: ${isNarrow ? '17px' : '21px'}; font-weight: 900; text-transform: uppercase; letter-spacing: 1px; line-height: 1.15; }
.sub { font-size: ${isNarrow ? '11px' : '12px'}; color: #333; letter-spacing: 1.2px; text-transform: uppercase; margin-top: 0.8mm; }
.title { font-size: ${isNarrow ? '13px' : '15px'}; font-weight: 900; text-transform: uppercase; border-top: 2px solid #000; border-bottom: 2px solid #000; background: #F3F4F6; padding: 1.5mm 1mm; margin: 2.5mm 0 1.5mm; }
.event { font-size: ${isNarrow ? '13px' : '15px'}; font-weight: bold; margin: 1mm 0; }
.event-sub { font-size: ${isNarrow ? '11px' : '13px'}; color: #333; margin-bottom: 1.5mm; }
.name { font-size: ${isNarrow ? '16px' : '19px'}; font-weight: 900; text-transform: uppercase; margin: 2mm 0; }
.boxes { display: flex; justify-content: center; gap: ${isNarrow ? '3mm' : '6mm'}; margin: 3mm 0; }
.box { border: 2px solid #000; min-width: ${isNarrow ? '19mm' : '24mm'}; text-align: center; }
.box-head { background: #E5E7EB; border-bottom: 1.5px solid #000; font-size: 11px; font-weight: 900; letter-spacing: 1px; text-transform: uppercase; padding: 1mm; }
.box-val { font-size: ${isNarrow ? '26px' : '34px'}; font-weight: 900; padding: 1.5mm 2mm; line-height: 1.05; }
.alt { border: 2px solid #000; background: #F3F4F6; font-size: ${isNarrow ? '16px' : '20px'}; font-weight: 900; text-align: center; padding: 2mm; margin: 2.5mm 0; text-transform: uppercase; }
.div { border-top: 1px solid #000; margin: 2mm 0; }
.dash { border-top: 1px dashed #000; margin: 2mm 0; }
.rw { display: flex; justify-content: space-between; align-items: baseline; gap: 6px; font-size: ${isNarrow ? '11px' : '13px'}; line-height: 1.55; }
.rw-v { font-weight: bold; text-align: right; word-break: break-word; }
.line { font-size: ${isNarrow ? '11px' : '13px'}; line-height: 1.45; margin: 0.8mm 0; word-break: break-word; }
.tot { display: flex; justify-content: space-between; align-items: baseline; font-size: ${isNarrow ? '15px' : '18px'}; font-weight: 900; border-top: 2px solid #000; border-bottom: 2px solid #000; background: #F3F4F6; padding: 1.5mm 2mm; margin: 2mm 0; }
.tot-c { text-align: center; font-size: ${isNarrow ? '18px' : '22px'}; font-weight: 900; margin: 2mm 0; }
.ticket { text-align: center; font-size: ${isNarrow ? '16px' : '20px'}; font-weight: 900; margin: 2mm 0; }
.note { text-align: center; font-size: 10px; color: #222; line-height: 1.35; margin: 1.5mm 0; }
.sig-line { border-bottom: 1.5px solid #000; height: 7mm; margin-top: 3mm; }
.sig-cap { text-align: center; font-size: 10px; text-transform: uppercase; letter-spacing: 1px; margin-top: 1mm; color: #333; }
.qr { text-align: center; margin: 2.5mm 0; }
.qr-cap { font-size: 10px; margin-top: 1mm; color: #333; word-break: break-word; }
.copy { text-align: center; font-size: 12px; font-weight: 900; letter-spacing: 1.5px; text-transform: uppercase; margin-top: 2mm; }
.foot { text-align: center; font-size: 10px; color: #333; margin-top: 1mm; }
`.trim();

  const body = list.map((raw) => {
    const p = raw || {};
    const isReprint = Boolean(options.isReprint || p.isReprint);
    const reprintText = String(p.reprintBanner || '*** REPRINT ***').trim();
    const boxes = Array.isArray(p.highlightBoxes) ? p.highlightBoxes.filter((b) => b && (b.label || b.value !== undefined)) : [];
    const lines = Array.isArray(p.lines) ? p.lines : [];
    const received = Array.isArray(p.receivedLines) ? p.receivedLines.filter(Boolean) : [];
    const copyNorm = String(p.copyLabel || '').trim().toUpperCase();
    const rawFooter = Array.isArray(p.footer) ? p.footer : (p.footer ? [p.footer] : []);
    const footer = rawFooter
      .map((s) => String(s || '').trim())
      .filter((s) => s && (!copyNorm || s.toUpperCase() !== copyNorm));
    const qrSvg = p.qrCode ? buildQrSvgMarkup(p.qrCode, isNarrow ? 24 : 28) : '';

    return `<div class="slip" data-fallback-receipt="1">
  ${receiptLogoHtml(p.venueLogoUrl || p.venue_logo_url, p.venueName || p.venue_name)}
  ${isReprint ? `<div class="reprint-banner">${escapeHtml(reprintText)}</div>` : ''}
  <div class="c venue">${escapeHtml(p.venueName || 'SMARTER.POKER')}</div>
  ${p.subtitle ? `<div class="c sub">${escapeHtml(p.subtitle)}</div>` : ''}
  ${p.title ? `<div class="c title">${escapeHtml(p.title)}</div>` : ''}
  ${p.eventName ? `<div class="c event">${escapeHtml(p.eventName)}</div>` : ''}
  ${p.eventSubtitle ? `<div class="c event-sub">${escapeHtml(p.eventSubtitle)}</div>` : ''}
  ${p.centeredName ? `<div class="c name">${escapeHtml(p.centeredName)}</div>` : ''}
  ${boxes.length > 0 ? `<div class="boxes">${boxes.map((b) => `<div class="box"><div class="box-head">${escapeHtml(b.label || '')}</div><div class="box-val">${escapeHtml(b.value ?? '--')}</div></div>`).join('')}</div>` : ''}
  ${p.alternateCallout ? `<div class="alt">${escapeHtml(p.alternateCallout.label || 'ALTERNATE')}: ${escapeHtml(p.alternateCallout.value ?? '--')}</div>` : ''}
  ${lines.length > 0 ? `<div class="div"></div>${lines.map((item) => {
    if (item && typeof item === 'object') {
      const line = capitalizeReceiptLine(item);
      const label = String(line.label ?? line.key ?? '').trim();
      const value = String(line.value ?? '').trim();
      return `<div class="rw"><span>${escapeHtml(label ? `${label}:` : '')}</span><span class="rw-v${isLiteralReceiptValue(label, value) ? ' literal-receipt-value' : ''}">${escapeHtml(value)}</span></div>`;
    }
    return `<div class="line">${escapeHtml(capitalizeReceiptText(item))}</div>`;
  }).join('')}` : ''}
  ${p.total ? (p.totalLabel
    ? `<div class="tot"><span>${escapeHtml(p.totalLabel)}</span><span>${escapeHtml(p.total)}</span></div>`
    : `<div class="dash"></div><div class="tot-c">${escapeHtml(p.total)}</div>`) : ''}
  ${received.length > 0 ? `<div class="dash"></div>${received.map((l) => `<div class="line">${escapeHtml(String(l))}</div>`).join('')}` : ''}
  ${p.ticketNumber ? `<div class="ticket">${escapeHtml(p.ticketNumber)}</div>` : ''}
  ${qrSvg ? `<div class="qr">${qrSvg}${p.qrCaption ? `<div class="qr-cap">${escapeHtml(p.qrCaption)}</div>` : ''}</div>` : ''}
  ${p.mediaRelease ? `<div class="note">${escapeHtml(p.mediaRelease)}</div>` : ''}
  ${p.disclaimer ? `<div class="note">${escapeHtml(p.disclaimer)}</div>` : ''}
  ${p.signatureLine ? `<div class="sig-line"></div><div class="sig-cap">${escapeHtml(p.signatureCaption || 'Floor / Player Initials')}</div>` : ''}
  ${p.copyLabel ? `<div class="copy">${escapeHtml(p.copyLabel)}</div>` : ''}
  ${footer.map((l) => `<div class="foot">${escapeHtml(l)}</div>`).join('')}
  ${isReprint ? `<div class="reprint-banner" style="margin-top:2.5mm;margin-bottom:0;">${escapeHtml(reprintText)}</div>` : ''}
</div>`;
  }).join('\n');

  return htmlDoc(options.title || list[0]?.title || 'Receipt', css, body);
}

function expandSingleReceiptHtmlForDualCopy(html, firstCopyLabel, secondCopyLabel) {
  if (!html || typeof html !== 'string') return html;
  const receiptMatches = html.match(/class="receipt\b/g) || [];
  if (receiptMatches.length !== 1) return html;
  const bodyMatch = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  if (!bodyMatch) return html;
  const firstFragment = bodyMatch[1];
  const escapedFirst = escapeHtml(firstCopyLabel);
  const escapedSecond = escapeHtml(secondCopyLabel);
  let secondFragment = firstFragment;
  if (escapedFirst && secondFragment.includes(escapedFirst)) {
    const idx = secondFragment.lastIndexOf(escapedFirst);
    secondFragment = `${secondFragment.slice(0, idx)}${escapedSecond}${secondFragment.slice(idx + escapedFirst.length)}`;
  } else {
    secondFragment = secondFragment.replace(/<\/div>\s*$/, `<div class="center copy-label">${escapedSecond}</div></div>`);
  }
  return html.replace(bodyMatch[1], `${firstFragment}\n${secondFragment}`);
}

function ensureReprintBannerInHtml(html, bannerText = '*** REPRINT ***') {
  if (!html || typeof html !== 'string') return html;
  if (html.includes('reprint-banner') || /REPRINT|REIMPRESI/i.test(html)) return html;
  const banner = `<div class="reprint-banner" style="text-align:center;font-family:Arial,Helvetica,sans-serif;font-size:13px;font-weight:900;letter-spacing:2px;border:2px double #000;background:#F3F4F6;color:#000;padding:1.5mm 2mm;margin:2mm auto;max-width:72mm;text-transform:uppercase;">${escapeHtml(bannerText)}</div>`;
  const logoBlock = /<div class="logo-wrap"[^>]*>\s*<img[^>]*>\s*<\/div>/i;
  if (logoBlock.test(html)) return html.replace(logoBlock, (logo) => `${logo}\n${banner}`);
  if (/<body[^>]*>/i.test(html)) {
    return html.replace(/<body[^>]*>/i, (m) => `${m}\n${banner}`);
  }
  return `${banner}\n${html}`;
}

export async function autoPrintReceipt({
  html = '',
  thermalReceipts = null,
  title = 'Receipt',
  delayMs,
  forceDirect = false,
  preferLabelPrinter = false,
  avoidThermalReceipt = false,
  pageSizeMicrons = null,
  copies = 1,
  role = '',
  receiptKind = '',
  dedupeKey = '',
  isReprint = false,
  reprintNumber: explicitReprintNumber = 0,
  openDrawer = null,
  disableDualCopy = false,
  deferCopyReview = false,
  playerName = '',
  amount = '',
  buzzer = false,
  isRemoteQueue = false,
  auditServer = true,
  auditActionType = '',
  memberId = '',
} = {}) {
  // Practice: the sale goes on as if it printed, and the practice bar says it did not.
  if (typeof window !== 'undefined' && window.__cashierPractice) return { ...window.__cashierPractice.printOff(), error: '', printed: true, method: 'practice' };
  if (typeof window !== 'undefined' && isClubJaqkDemoBrowserSession()) {
    let previewHtml = html || buildThermalPayloadFallbackHtml(thermalReceipts, { title, isReprint });
    if (previewHtml) {
      if (isReprint) {
        previewHtml = ensureReprintBannerInHtml(previewHtml, '*** REPRINT ***');
      }
      previewHtml = await hydrateHtmlReceiptQrSlots(previewHtml);
      dispatchJaqkVirtualPrintPreview({
        kind: receiptKind === 'member_card' ? 'member_card' : 'receipt',
        title: title || '80mm Thermal Slip',
        html: previewHtml,
        format: '80mm',
      });
    }
    return { error: '', printed: true, method: 'virtual-preview' };
  }
  const rawList = Array.isArray(thermalReceipts)
    ? thermalReceipts.filter(Boolean)
    : (thermalReceipts ? [thermalReceipts] : []);

  let escposMod = null;
  const loadEscpos = async () => {
    if (!escposMod) {
      escposMod = await import('./escposPrinter');
    }
    return escposMod;
  };

  let hydratedHtmlCache = null;
  const getHydratedHtml = async () => {
    if (hydratedHtmlCache === null) {
      let srcHtml = effectiveHtml;
      if (isReprint && srcHtml) {
        srcHtml = ensureReprintBannerInHtml(srcHtml, firstThermal?.reprintBanner || '*** REPRINT ***');
      }
      hydratedHtmlCache = srcHtml ? await hydrateHtmlReceiptQrSlots(srcHtml) : '';
    }
    return hydratedHtmlCache;
  };

  const safeOptionalCall = (mod, fnName, ...args) => {
    try {
      if (mod && Object.prototype.hasOwnProperty.call(mod, fnName) && typeof mod[fnName] === 'function') {
        return mod[fnName](...args);
      }
    } catch { /* ignore when partial test mocks omit optional helpers */ }
    return undefined;
  };

  // 5-second accidental double-print guard (bypassed when staff explicitly clicks Reprint)
  if (dedupeKey && typeof window !== 'undefined') {
    try {
      const mod = await loadEscpos();
      const inReview = safeOptionalCall(mod, 'getFailedPrintQueue')?.some(
        (item) => item.id?.startsWith(`review:${dedupeKey}:`)
      );
      if (!isReprint && inReview) {
        return { printed: false, method: 'review', error: 'Check The Printer Before Retrying Any Missing Copy.' };
      }
      if (safeOptionalCall(mod, 'shouldSuppressDuplicatePrint', dedupeKey, { isReprint })) {
        return { printed: true, method: 'deduplicated', deduplicated: true };
      }
    } catch { /* ignore */ }
  }

  // Dual-copy expansion for Cashier and Tournament Buy-In receipts (when enabled in Print Station POS settings)
  const posSettings = readStoredPosSettings();
  let thermalList = rawList;
  let effectiveHtml = html;

  if (
    thermalList.length === 1 &&
    !isReprint &&
    !disableDualCopy &&
    (receiptKind === 'cashier' || role === 'cage') &&
    posSettings.dualCopyCashier &&
    !thermalList[0]?.copyLabel
  ) {
    thermalList = [
      { ...thermalList[0], copyLabel: 'PLAYER COPY' },
      { ...thermalList[0], copyLabel: 'HOUSE COPY' },
    ];
  } else if (
    thermalList.length === 1 &&
    !isReprint &&
    !disableDualCopy &&
    receiptKind === 'buyin' &&
    posSettings.dualCopyTournament
  ) {
    const firstCopy = String(thermalList[0]?.copyLabel || 'PLAYER COPY');
    const isSpanishCopy = /CLIENTE|CASA|CRUPIER|CAJA|REINGRESO/i.test(firstCopy);
    const secondCopy = isSpanishCopy ? 'COPIA DE LA CASA' : 'HOUSE COPY';
    thermalList = [
      thermalList[0],
      { ...thermalList[0], copyLabel: secondCopy },
    ];
    if (effectiveHtml) {
      effectiveHtml = expandSingleReceiptHtmlForDualCopy(effectiveHtml, firstCopy, secondCopy);
    }
  }

  if (isReprint && thermalList.length > 0) {
    thermalList = thermalList.map((item) => ({ ...item, isReprint: true }));
  }

  // Never automatically kick the cash drawer on reprints unless explicitly forced.
  const effectiveOpenDrawer = openDrawer === true || (
    openDrawer !== false &&
    !isReprint &&
    posSettings.cashDrawerKickCashier === true &&
    (role === 'cage' || receiptKind === 'cashier')
  );

  const firstThermal = thermalList[0] || null;
  const auditMeta = {
    kind: receiptKind || role || 'receipt',
    title,
    playerName: playerName || firstThermal?.centeredName || '',
    amount: amount || firstThermal?.total || '',
    templateId: firstThermal?.templateId || '',
    isReprint: Boolean(isReprint),
    receiptPayload: firstThermal,
  };

  // For 62x48mm stickers with an installed Brother QL / label printer via Club Commander Desktop,
  // route directly to the label printer BEFORE Star TSP100III thermal receipt fallback.
  if (preferLabelPrinter && effectiveHtml && typeof window !== 'undefined') {
    try {
      const mod = await loadEscpos();
      if (forceDirect || mod.isSilentAutoPrintEnabled()) {
        if (!mod.isDesktopSilentPrintAvailable()) {
          await safeOptionalCall(mod, 'probeLocalPrintBridge');
        }
        if (mod.isDesktopSilentPrintAvailable()) {
          const labelHtml = await getHydratedHtml();
          if (labelHtml) {
            const labelRes = await mod.printHtmlSilentlyViaDesktop(labelHtml, {
              preferLabelPrinter: true,
              requireLabelPrinter: true,
              ...(pageSizeMicrons ? { pageSizeMicrons } : {}),
              ...(Number(copies) > 1 ? { copies } : {}),
            });
            if (labelRes?.printed) {
              safeOptionalCall(mod, 'recordPrintAudit', {
                ...auditMeta,
                printerName: labelRes.deviceName || 'Label Sticker Printer',
                transport: 'desktop-silent',
                ok: true,
              });
              return {
                printed: true,
                method: 'desktop-silent',
                deviceName: labelRes.deviceName || '',
              };
            }
          }
        }
      }
    } catch (err) {
      console.warn('[receiptTemplates] desktop label printer check fallback:', err?.message || err);
    }
  }

  // Never let a Star TSP100III / ESC-POS receipt printer hijack a Brother QL /
  // label-sticker print job unless `forceDirect` (unattended kiosk fallback when no label printer exists).
  if ((!preferLabelPrinter || forceDirect) && thermalList.length > 0 && typeof navigator !== 'undefined') {
    try {
      const mod = await loadEscpos();
      if (forceDirect || mod.isSilentAutoPrintEnabled()) {
        // Assign monotonic reprint sequence (#1, #2, ...) for fraud-resistant duplicate tracking
        let reprintNumber = Number(explicitReprintNumber) || 0;
        if (isReprint && !reprintNumber) {
          const rKey = dedupeKey || `${receiptKind || role || 'receipt'}:${playerName || title}`;
          const nextNum = safeOptionalCall(mod, 'incrementLocalReprintCounter', rKey);
          if (Number.isInteger(nextNum) && nextNum > 0) reprintNumber = nextNum;
        }
        const effectiveList = reprintNumber > 0
          ? thermalList.map((item) => {
              const lang = resolveReceiptLang(item?.lang);
              const banner = lang === 'es' ? `*** REIMPRESIÓN #${reprintNumber} ***` : `*** REPRINT #${reprintNumber} ***`;
              return { ...item, isReprint: true, reprintNumber, reprintBanner: banner };
            })
          : thermalList;

        const direct = await mod.printReceiptsDirect(effectiveList, {
          role,
          title,
          isReprint,
          buzzer: Boolean(buzzer),
          isRemoteQueue: Boolean(isRemoteQueue),
          openDrawer: effectiveOpenDrawer,
        });
        if (!direct?.printed && (direct?.deliveryUnknown || direct?.count > 0)) {
          const sent = direct.count || 0;
          const error = direct?.spooled
            ? 'Printer Offline. Receipt Saved To Desktop Print Spool For One-Click Retry.'
            : 'Check The Printer Before Retrying Any Missing Copy.';
          if (!deferCopyReview) effectiveList.slice(sent).forEach((item, index) => {
            const deliveryUnknown = Boolean(direct.deliveryUnknown && index === 0);
            safeOptionalCall(mod, 'enqueueFailedPrint', {
              id: dedupeKey ? `review:${dedupeKey}:${sent + index}` : undefined,
              title: item.copyLabel ? `${title} (${item.copyLabel})` : title,
              playerName,
              role,
              receiptPayload: item,
              deliveryUnknown,
              error: deliveryUnknown ? 'Delivery Unknown. Check For This Copy Before Reprinting.' : 'This Copy Was Not Sent.',
            });
          });
          return {
            printed: false,
            method: 'review',
            sent,
            error,
            uncertain: Boolean(direct.deliveryUnknown),
            copies: effectiveList,
            spooled: Boolean(direct?.spooled),
            spoolId: direct?.spoolId || '',
          };
        }
        if (direct?.printed) {
          effectiveList.forEach((item) => safeOptionalCall(mod, 'recordPrintAudit', {
            ...auditMeta,
            title: item.copyLabel ? `${title} (${item.copyLabel})` : title,
            receiptPayload: item,
            printerName: direct.printer?.name || 'Star TSP100III',
            host: direct.printer?.host || '',
            transport: direct.transport || 'lan',
            failoverUsed: Boolean(direct.failoverUsed),
            reprintNumber,
            ok: true,
          }));
          // Non-blocking server-side audit trail + offline-first continuity queue
          if (auditServer !== false) {
            Promise.resolve(safeOptionalCall(mod, 'recordServerPrintAudit', {
              actionType: auditActionType || (isReprint ? 'reprint' : 'print'),
              receiptKey: dedupeKey || `${receiptKind || role || 'receipt'}:${playerName || title}`,
              title,
              playerName: auditMeta.playerName,
              memberId: memberId || '',
              amount: auditMeta.amount,
              printerName: direct.printer?.name || 'Star TSP100III',
              transport: direct.transport || 'lan',
              failoverUsed: Boolean(direct.failoverUsed),
            })).catch(() => {});
          }
          return {
            printed: true,
            method: 'direct',
            printer: direct.printer,
            protocol: direct.protocol,
            transport: direct.transport,
            bytesWritten: direct.bytesWritten,
            batch: Boolean(direct.batch),
            dhcpAutoHealed: Boolean(direct.dhcpAutoHealed),
            failoverUsed: Boolean(direct.failoverUsed),
            failoverHost: direct.failoverHost || '',
            reprintNumber,
          };
        }
      }
    } catch (err) {
      console.warn('[receiptTemplates] direct thermal print fallback:', err?.message || err);
    }
  }

  const hydratedHtml = await getHydratedHtml();

  if (hydratedHtml && typeof window !== 'undefined') {
    try {
      const mod = await loadEscpos();
      if (forceDirect || mod.isSilentAutoPrintEnabled()) {
        // When direct thermal Step 1 was skipped (browser mode `thermalReceipts: null`
        // or `preferLabelPrinter: true`), probe the localhost companion print bridge
        // before testing `isDesktopSilentPrintAvailable()` so browser sessions reach
        // Brother QL / Desktop silent OS printing without needing a prior thermal print.
        if (!mod.isDesktopSilentPrintAvailable()) {
          await safeOptionalCall(mod, 'probeLocalPrintBridge');
        }
        if (mod.isDesktopSilentPrintAvailable()) {
          const desktopRes = await mod.printHtmlSilentlyViaDesktop(hydratedHtml, {
            preferLabelPrinter,
            avoidThermalReceipt,
            ...(pageSizeMicrons ? { pageSizeMicrons } : {}),
            ...(Number(copies) > 1 ? { copies } : {}),
          });
          if (desktopRes?.printed) {
            safeOptionalCall(mod, 'recordPrintAudit', {
              ...auditMeta,
              printerName: desktopRes.deviceName || 'Desktop Silent Printer',
              transport: 'desktop-silent',
              ok: true,
            });
            return {
              printed: true,
              method: 'desktop-silent',
              deviceName: desktopRes.deviceName || '',
            };
          }
        }
      }
    } catch (err) {
      console.warn('[receiptTemplates] desktop silent print fallback:', err?.message || err);
    }
  }

  if (hydratedHtml) {
    const ok = printHtml(hydratedHtml, { title, delayMs });
    try {
      const mod = await loadEscpos();
      if (ok) {
        safeOptionalCall(mod, 'recordPrintAudit', {
          ...auditMeta,
          printerName: 'Browser Auto-Print',
          transport: 'browser',
          ok: true,
        });
      } else {
        if (dedupeKey) {
          safeOptionalCall(mod, 'clearPrintDedupeKey', dedupeKey);
        }
        safeOptionalCall(mod, 'recordPrintAudit', {
          ...auditMeta,
          printerName: 'Print Failed',
          transport: 'none',
          ok: false,
          error: 'Printer Offline Or Browser Print Blocked.',
        });
        safeOptionalCall(mod, 'enqueueFailedPrint', {
          title,
          playerName: auditMeta.playerName,
          role,
          receiptPayload: firstThermal,
          html: hydratedHtml,
          error: 'Printer Offline Or Browser Print Blocked.',
        });
      }
    } catch { /* ignore */ }
    return { printed: ok, method: ok ? 'browser' : 'none' };
  }

  try {
    if (typeof window !== 'undefined') {
      const mod = await loadEscpos();
      if (dedupeKey) {
        safeOptionalCall(mod, 'clearPrintDedupeKey', dedupeKey);
      }
      if (firstThermal) {
        safeOptionalCall(mod, 'recordPrintAudit', {
          ...auditMeta,
          printerName: 'Printer Offline',
          transport: 'none',
          ok: false,
          error: 'No Connected Thermal Printer.',
        });
        safeOptionalCall(mod, 'enqueueFailedPrint', {
          title,
          playerName: auditMeta.playerName,
          role,
          receiptPayload: firstThermal,
          error: 'No Connected Thermal Printer.',
        });
      }
    }
  } catch { /* ignore */ }

  return { printed: false, method: 'none' };
}

/**
 * Async seat-change card auto-printer: sends directly to Star TSP100III / ESC-POS
 * when paired, otherwise auto-prints immediately via hidden iframe.
 */
export async function autoPrintSeatChangeCards(receipts, options = {}) {
  const list = Array.isArray(receipts) ? receipts : [];
  if (list.length === 0) return { printed: false, method: 'none' };
  const html = buildSeatChangeCardsHtml(list, options);
  const thermalReceipts = buildThermalReceiptsForJob(
    { job_type: 'seat_change', payload: { receipts: list } },
    options
  );
  return autoPrintReceipt({
    html,
    thermalReceipts,
    title: options.title || 'Seat Change Cards',
  });
}

/**
 * Convenience used by the TD screens: print the seat-change cards for an
 * auto-break result. Uses hidden-iframe auto-print when called synchronously,
 * or routes to direct Star TSP100III thermal printer when already connected.
 */
export async function printSeatChangeCards(receipts, options = {}) {
  const list = Array.isArray(receipts) ? receipts : [];
  if (list.length === 0) return false;
  try {
    const res = await autoPrintSeatChangeCards(list, options);
    return Boolean(res?.printed);
  } catch (err) {
    console.warn('[receiptTemplates] printSeatChangeCards failed:', err?.message || err);
    return false;
  }
}

/* ── 80mm Star TSP100III Seat Assignment & Table Move Slips ──── */

const SEAT_SLIP_CSS = `
@page { margin: 0; size: 80mm auto; }
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: Arial, Helvetica, sans-serif; background: #fff; color: #000; font-size: 14px; -webkit-print-color-adjust: exact; }
.slip { width: 72mm; margin: 0 auto; padding: 6mm 4mm 8mm; }
.venue { text-align: center; font-size: 20px; font-weight: 900; text-transform: uppercase; letter-spacing: 0.8px; line-height: 1.15; }
.slip-title { text-align: center; font-size: 13px; font-weight: 800; text-transform: uppercase; letter-spacing: 1px; margin-top: 2mm; }
.tourn { text-align: center; font-size: 16px; font-weight: 800; margin-top: 2mm; line-height: 1.25; }
.divider { border-top: 1.5px solid #000; margin: 3.5mm 0; }
.dashed { border-top: 1px dashed #000; margin: 3mm 0; }
.player { text-align: center; font-size: 20px; font-weight: 900; text-transform: uppercase; line-height: 1.15; word-break: break-word; }
.boxes { display: flex; justify-content: center; gap: 7mm; margin: 4.5mm 0; }
.box-wrap { text-align: center; width: 28mm; }
.box-title { font-size: 12px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.8px; margin-bottom: 1.5mm; }
.box-num { border: 2.5px solid #000; font-size: 32px; font-weight: 900; padding: 2.5mm 0; display: block; text-align: center; line-height: 1.05; }
.route-box { border: 2px solid #000; padding: 2.5mm 3mm; text-align: center; font-size: 14px; font-weight: 900; margin: 3.5mm 0; letter-spacing: 0.3px; }
.info-row { display: flex; justify-content: space-between; align-items: baseline; font-size: 13px; margin: 1.8mm 0; gap: 2mm; }
.info-val { font-weight: 800; text-align: right; }
.qr-wrap { text-align: center; margin: 3.5mm 0 2mm; }
.qr-code-text { font-family: 'Courier New', monospace; font-size: 11px; font-weight: 700; word-break: break-all; margin-top: 1.5mm; }
.verify-note { border: 1.5px solid #000; padding: 2.5mm 3mm; text-align: center; font-size: 12px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.4px; margin-top: 3mm; }
.foot { text-align: center; font-size: 11px; margin-top: 2.5mm; }
`.trim();

function buildQrSvgMarkup(payload, sizeMm = 32) {
  const text = String(payload || '').trim();
  if (!text) return '';
  try {
    const { modules } = QRCode.create(text, { errorCorrectionLevel: 'M' });
    if (!modules || !modules.size || !modules.data) return '';
    const cells = [];
    for (let i = 0; i < modules.data.length; i += 1) {
      if (modules.data[i]) {
        cells.push(`M${i % modules.size} ${Math.floor(i / modules.size)}h1v1h-1z`);
      }
    }
    const viewSize = modules.size + 8;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-4 -4 ${viewSize} ${viewSize}" width="${sizeMm}mm" height="${sizeMm}mm" shape-rendering="crispEdges" role="img" aria-label="Player QR Code"><rect x="-4" y="-4" width="${viewSize}" height="${viewSize}" fill="#FFFFFF" /><path d="${cells.join('')}" fill="#000000" /></svg>`;
  } catch {
    return '';
  }
}

/**
 * Format an 80mm Star TSP100III / ESC-POS tournament seat assignment ticket.
 * Returns `{ title, html, thermal, thermalReceipts }` ready for `autoPrintReceipt(...)`
 * or direct Star Graphic / ESC-POS encoding via `escposPrinter.js`.
 */
export function formatSeatAssignmentSlip({
  venueName,
  venue_name,
  venueLogoUrl,
  venue_logo_url,
  tournamentName,
  tournament_name,
  playerName,
  player_name,
  tableNumber,
  table_number,
  seatNumber,
  seat_number,
  startingChips,
  starting_chips,
  buyinAmount,
  buyin_amount,
  qrCode,
  qr_code,
  seatTicket,
  seat_ticket,
  registeredAt,
  registered_at,
} = {}) {
  const venue = String(venueName ?? venue_name ?? 'Poker Room').trim() || 'Poker Room';
  const tournament = String(tournamentName ?? tournament_name ?? 'Tournament').trim() || 'Tournament';
  const player = String(playerName ?? player_name ?? 'Player').trim() || 'Player';
  const rawTable = tableNumber ?? table_number;
  const rawSeat = seatNumber ?? seat_number;
  const tableVal = rawTable !== null && rawTable !== undefined && rawTable !== '' ? String(rawTable) : '--';
  const seatVal = rawSeat !== null && rawSeat !== undefined && rawSeat !== '' ? String(rawSeat) : '--';
  const chipsNum = Number(startingChips ?? starting_chips);
  const chipsFormatted = Number.isFinite(chipsNum) && chipsNum > 0 ? chipsNum.toLocaleString() : '';
  const buyinNum = Number(buyinAmount ?? buyin_amount);
  const hasBuyin = Number.isFinite(buyinNum) && buyinNum > 0;
  const ticket = String(seatTicket ?? seat_ticket ?? '').trim();
  const qr = ticket || String(qrCode ?? qr_code ?? '').trim();
  const qrText = ticket ? SEAT_TICKET_CAPTION : qr;
  const stampTs = registeredAt ?? registered_at ?? new Date().toISOString();
  const stampText = `${fmtDate(stampTs)} ${fmtTime(stampTs)}`.trim();
  const qrSvg = qr ? buildQrSvgMarkup(qr, 34) : '';

  const htmlBody = `<div class="slip" data-slip-kind="seat_assignment">
  ${receiptLogoHtml(venueLogoUrl || venue_logo_url, venue)}
  <div class="venue">${escapeHtml(venue)}</div>
  <div class="slip-title">Tournament Seat Ticket</div>
  <div class="tourn">${escapeHtml(tournament)}</div>
  <div class="divider"></div>
  <div class="player">${escapeHtml(player)}</div>
  <div class="boxes">
    <div class="box-wrap"><div class="box-title">Table</div><span class="box-num">${escapeHtml(tableVal)}</span></div>
    <div class="box-wrap"><div class="box-title">Seat</div><span class="box-num">${escapeHtml(seatVal)}</span></div>
  </div>
  <div class="dashed"></div>
  ${chipsFormatted ? `<div class="info-row"><span>Starting Stack:</span><span class="info-val">${escapeHtml(chipsFormatted)} Chips</span></div>` : ''}
  ${hasBuyin ? `<div class="info-row"><span>Buy-In:</span><span class="info-val">${escapeHtml(fmtMoney(buyinNum))}</span></div>` : ''}
  ${stampText ? `<div class="info-row"><span>Registered:</span><span class="info-val">${escapeHtml(stampText)}</span></div>` : ''}
  ${qr ? `<div class="dashed"></div><div class="qr-wrap">${qrSvg}<div class="qr-code-text">${escapeHtml(qrText)}</div></div>` : ''}
  <div class="verify-note">Present To Table Dealer For Verification</div>
  <div class="foot">Smarter.Poker Club Commander</div>
</div>`;

  const lines = [
    { label: 'Tournament', value: tournament },
    { label: 'Player', value: player.toUpperCase() },
    { label: 'Table', value: tableVal },
    { label: 'Seat', value: seatVal },
  ];
  if (chipsFormatted) lines.push({ label: 'Starting Stack', value: `${chipsFormatted} Chips` });
  if (hasBuyin) lines.push({ label: 'Buy-In', value: fmtMoney(buyinNum) });
  if (stampText) lines.push({ label: 'Registered', value: stampText });

  const thermal = {
    venueName: venue,
    venueLogoUrl: venueLogoUrl || venue_logo_url,
    subtitle: tournament,
    title: 'TOURNAMENT SEAT TICKET',
    highlightBoxes: [
      { label: 'Table', value: tableVal },
      { label: 'Seat', value: seatVal },
    ],
    centeredName: player,
    ...(qr ? { qrCode: qr, qrCaption: qrText } : {}),
    lines,
    ...(hasBuyin ? { total: fmtMoney(buyinNum) } : {}),
    footer: ['Present To Table Dealer For Verification', 'Smarter.Poker Club Commander'],
  };

  const title = `Seat Ticket - ${player} (Table ${tableVal} Seat ${seatVal})`;
  return {
    title,
    html: htmlDoc(title, SEAT_SLIP_CSS, htmlBody),
    thermal,
    thermalReceipts: [thermal],
  };
}

/**
 * Format an 80mm Star TSP100III / ESC-POS tournament table move slip.
 * Returns `{ title, html, thermal, thermalReceipts }` ready for `autoPrintReceipt(...)`
 * or direct Star Graphic / ESC-POS encoding via `escposPrinter.js`.
 */
export function formatTableMoveSlip({
  venueName,
  venue_name,
  venueLogoUrl,
  venue_logo_url,
  tournamentName,
  tournament_name,
  playerName,
  player_name,
  fromTable,
  from_table,
  fromSeat,
  from_seat,
  toTable,
  to_table,
  toSeat,
  to_seat,
  movedAt,
  moved_at,
  seat_slip_reference,
  seatTicket,
  seat_ticket,
} = {}) {
  const venue = String(venueName ?? venue_name ?? 'Poker Room').trim() || 'Poker Room';
  const tournament = String(tournamentName ?? tournament_name ?? 'Tournament').trim() || 'Tournament';
  const player = String(playerName ?? player_name ?? 'Player').trim() || 'Player';
  const rawFromT = fromTable ?? from_table;
  const rawFromS = fromSeat ?? from_seat;
  const rawToT = toTable ?? to_table;
  const rawToS = toSeat ?? to_seat;
  const fromT = rawFromT !== null && rawFromT !== undefined && rawFromT !== '' ? String(rawFromT) : '--';
  const fromS = rawFromS !== null && rawFromS !== undefined && rawFromS !== '' ? String(rawFromS) : '--';
  const toT = rawToT !== null && rawToT !== undefined && rawToT !== '' ? String(rawToT) : '--';
  const toS = rawToS !== null && rawToS !== undefined && rawToS !== '' ? String(rawToS) : '--';
  const routeLine = `Table ${fromT} Seat ${fromS} -> Table ${toT} Seat ${toS}`;
  const stampTs = movedAt ?? moved_at ?? new Date().toISOString();
  const verifyUrl = resolveSeatSlipVerificationUrl(seat_slip_reference);
  const ticket = String(seatTicket ?? seat_ticket ?? '').trim();
  const stampText = `${fmtDate(stampTs)} ${fmtTime(stampTs)}`.trim();

  const htmlBody = `<div class="slip" data-slip-kind="table_move">
  ${receiptLogoHtml(venueLogoUrl || venue_logo_url, venue)}
  <div class="venue">${escapeHtml(venue)}</div>
  <div class="slip-title">Tournament Table Move Slip</div>
  <div class="tourn">${escapeHtml(tournament)}</div>
  <div class="divider"></div>
  <div class="player">${escapeHtml(player)}</div>
  <div class="route-box">${escapeHtml(routeLine)}</div>
  <div class="boxes">
    <div class="box-wrap"><div class="box-title">New Table</div><span class="box-num">${escapeHtml(toT)}</span></div>
    <div class="box-wrap"><div class="box-title">New Seat</div><span class="box-num">${escapeHtml(toS)}</span></div>
  </div>
  <div class="dashed"></div>
  <div class="info-row"><span>Moved From:</span><span class="info-val">Table ${escapeHtml(fromT)} Seat ${escapeHtml(fromS)}</span></div>
  <div class="info-row"><span>Moved To:</span><span class="info-val">Table ${escapeHtml(toT)} Seat ${escapeHtml(toS)}</span></div>
  ${stampText ? `<div class="info-row"><span>Issued:</span><span class="info-val">${escapeHtml(stampText)}</span></div>` : ''}
  ${verifyUrl ? `<div class="qr-wrap">${buildQrSvgMarkup(verifyUrl, 32)}<div>${SEAT_SLIP_VERIFY_CAPTION}</div></div>` : ''}
  ${seatTicketHtmlBlock(ticket)}
  <div class="verify-note">Present To Destination Dealer For Verification</div>
  <div class="foot">Smarter.Poker Club Commander</div>
</div>`;

  const lines = [
    { label: 'Tournament', value: tournament },
    { label: 'Player', value: player.toUpperCase() },
    routeLine,
    { label: 'From', value: `Table ${fromT} Seat ${fromS}` },
    { label: 'To', value: `Table ${toT} Seat ${toS}` },
  ];
  if (stampText) lines.push({ label: 'Issued', value: stampText });

  const thermal = {
    venueName: venue,
    venueLogoUrl: venueLogoUrl || venue_logo_url,
    subtitle: tournament,
    title: 'TOURNAMENT TABLE MOVE SLIP',
    highlightBoxes: [
      { label: 'Table', value: toT },
      { label: 'Seat', value: toS },
    ],
    centeredName: player,
    // Thermal paper carries one QR. The code that seats the player wins it.
    ...(verifyUrl ? { qrCode: verifyUrl, qrCaption: SEAT_SLIP_VERIFY_CAPTION } : {}),
    ...(ticket ? { qrCode: ticket, qrCaption: SEAT_TICKET_CAPTION } : {}),
    lines,
    footer: ['Present To Destination Dealer For Verification', 'Smarter.Poker Club Commander'],
  };

  const title = `Table Move Slip - ${player} (${routeLine})`;
  return {
    title,
    html: htmlDoc(title, SEAT_SLIP_CSS, htmlBody),
    thermal,
    thermalReceipts: [thermal],
  };
}

/**
 * Phase 6: Bilingual (EN / ES) thermal perk voucher & member check-in slip.
 * Pure black-on-white HTML safe for 80mm thermal printers.
 */
export function buildBilingualRewardVoucherHtml(voucher = {}, options = {}) {
  const lang = String(options.lang || voucher.lang || 'en').toLowerCase() === 'es' ? 'es' : 'en';
  const copy = lang === 'es'
    ? {
        heading: 'VALE DE RECOMPENSA',
        member: 'Miembro',
        reward: 'Recompensa',
        points: 'Puntos Usados',
        tier: 'Nivel',
        voucherId: 'Codigo De Vale',
        footer: 'Presentar En Caja O Recepcion. Un Solo Uso.',
      }
    : {
        heading: 'REWARD PERK VOUCHER',
        member: 'Member',
        reward: 'Reward',
        points: 'Points Redeemed',
        tier: 'Tier',
        voucherId: 'Voucher Code',
        footer: 'Present At Cashier Or Front Desk. Single Use Only.',
      };
  const venue = escapeHtml(voucher.venueName || voucher.venue_name || 'Poker Club');
  const memberName = escapeHtml(voucher.memberName || voucher.member_name || 'Member');
  const itemName = escapeHtml(voucher.itemName || voucher.item_name || 'Reward');
  const pts = escapeHtml(String(voucher.costPoints ?? voucher.cost_points ?? 0));
  const tierLabel = escapeHtml(voucher.tierLabel || voucher.tier_label || 'Member');
  const code = escapeHtml(voucher.voucherCode || voucher.id || '');
  const body = `
    <div style="font-family:monospace;color:#000;background:#fff;max-width:72mm;margin:0 auto;padding:4mm;border:1px solid #000">
      <div style="text-align:center;font-weight:700;font-size:14px;border-bottom:1px dashed #000;padding-bottom:2mm;margin-bottom:2mm">${venue}</div>
      <div style="text-align:center;font-weight:700;font-size:13px;margin-bottom:3mm">${copy.heading}</div>
      <div style="font-size:12px;line-height:1.5">
        <div><strong>${copy.member}:</strong> ${memberName}</div>
        <div><strong>${copy.tier}:</strong> ${tierLabel}</div>
        <div><strong>${copy.reward}:</strong> ${itemName}</div>
        <div><strong>${copy.points}:</strong> ${pts}</div>
        ${code ? `<div><strong>${copy.voucherId}:</strong> ${code}</div>` : ''}
      </div>
      <div style="text-align:center;font-size:11px;border-top:1px dashed #000;margin-top:3mm;padding-top:2mm">${copy.footer}</div>
    </div>`;
  return `<!DOCTYPE html><html lang="${lang}"><head><meta charset="utf-8"><title>${copy.heading}</title></head><body style="margin:0;background:#fff;color:#000">${body}</body></html>`;
}

/**
 * Phase 6: 1-Click Printable Lobby & Table-Tent QR Sign for Earned Venue Rewards.
 * Strictly plain black-on-white print CSS (zero colored ink fills).
 */
export function buildLobbyRewardsQrPosterHtml({ venueName = 'Poker Club', programName = 'Earned Venue Rewards', rewardsUrl = '', tiers = [] } = {}) {
  const safeVenue = escapeHtml(venueName);
  const safeProgram = escapeHtml(programName);
  const safeUrl = escapeHtml(rewardsUrl);
  const qrMarkup = rewardsUrl ? renderQrSvgFromModules(QRCode.create(rewardsUrl, { errorCorrectionLevel: 'M' }).modules) : '';
  const tierRows = (Array.isArray(tiers) ? tiers : [])
    .slice(0, 5)
    .map((t) => `<tr><td style="padding:6px 10px;border:1px solid #000;font-weight:700">${escapeHtml(t.label || t.tier || '')}</td><td style="padding:6px 10px;border:1px solid #000;text-align:right">${escapeHtml(String(t.points ?? 0))} pts</td><td style="padding:6px 10px;border:1px solid #000">${escapeHtml(t.perk || '')}</td></tr>`)
    .join('');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${safeProgram} - ${safeVenue}</title><style>@page{margin:12mm}body{font-family:Arial,Helvetica,sans-serif;color:#000;background:#fff;margin:0;padding:16px}table{width:100%;border-collapse:collapse;margin-top:14px}</style></head><body><div style="max-width:680px;margin:0 auto;border:2px solid #000;padding:24px;text-align:center"><div style="font-size:14px;letter-spacing:1px;text-transform:uppercase">${safeVenue}</div><h1 style="margin:6px 0 12px;font-size:28px">${safeProgram}</h1><p style="margin:0 0 16px;font-size:15px">Scan With Your Phone Camera To Check Your Points, Tier Progress, And Self-Serve Renewal</p><div style="display:inline-block;padding:10px;border:1px solid #000">${qrMarkup}</div><div style="margin-top:8px;font-size:12px;word-break:break-all">${safeUrl}</div>${tierRows ? `<table><thead><tr><th style="padding:6px 10px;border:1px solid #000;text-align:left">Tier</th><th style="padding:6px 10px;border:1px solid #000;text-align:right">Threshold</th><th style="padding:6px 10px;border:1px solid #000;text-align:left">Perks</th></tr></thead><tbody>${tierRows}</tbody></table>` : ''}</div></body></html>`;
}
