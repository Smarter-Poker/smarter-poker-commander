/**
 * Member Card Print & "Set Once" Auto-Print Engine
 *
 * Single authoritative builder for printing Club Commander member cards across:
 *   - Member Profile (/commander/members/[id])
 *   - Members Directory / MemberDetailPanel (/commander/members)
 *   - Cashier Cage (PrintMemberCardModal / cashierUtils)
 *   - Print Station (/commander/print-station)
 *
 * Design:
 *   - Large, crisp, centered QR code right in the middle of the printout
 *     (52mm x 52mm on 80mm thermal paper; 29mm x 29mm on CR80 card stock;
 *     ~340-384 dots centered in Star Graphic Mode 576-dot raster).
 *   - Pure black-on-white thermal print CSS (high optical scanner contrast and
 *     compliant with printPlain.law.test.js).
 *   - "Set Once" preferences saved in localStorage:
 *       format: '80mm' (default Star TSP100III / 80mm thermal) | 'cr80' (86mm x 54mm card stock)
 *       mode:   'auto' (direct Star TSP100III / ESC-POS -> hidden-iframe fallback)
 *             | 'print_station' (silent queue to Print Station, zero dialog)
 *             | 'browser' (hidden-iframe browser auto-print)
 *   - Zero tiny popups (never calls window.open(..., 'width=420,height=300')).
 */
import { getMemberCardQrPayload } from './memberCardQr';
import { qrSymbol, qrImageUrl } from './qrSymbol';
import { escapeHtml, autoPrintReceipt } from './receiptTemplates';
import {
  resolveEffectiveMemberPhoto,
  isDefaultHubAvatar,
  validateMemberPhotoUrl,
} from './clubAccountLink';

export const CARD_PRINT_PREFS_KEY = 'commander_card_print_prefs';
export const CARD_CR80_PHOTO_KEY = 'commander_card_cr80_photo';

const DEFAULT_PREFS = {
  format: '80mm',
  mode: 'auto',
};

export function getMemberCardPrintPrefs() {
  if (typeof window === 'undefined' || !window.localStorage) {
    return { ...DEFAULT_PREFS };
  }
  try {
    const raw = window.localStorage.getItem(CARD_PRINT_PREFS_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw);
    const format = parsed?.format === 'cr80' ? 'cr80' : '80mm';
    const mode = parsed?.mode === 'print_station' || parsed?.mode === 'browser' ? parsed.mode : 'auto';
    return { format, mode };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function setMemberCardPrintPrefs(patch = {}) {
  const current = getMemberCardPrintPrefs();
  const next = {
    format: patch.format === 'cr80' ? 'cr80' : (patch.format === '80mm' ? '80mm' : current.format),
    mode:
      patch.mode === 'print_station' || patch.mode === 'browser' || patch.mode === 'auto'
        ? patch.mode
        : current.mode,
  };
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(CARD_PRINT_PREFS_KEY, JSON.stringify(next));
    } catch { /* ignore storage quota/privacy errors */ }
  }
  return next;
}

export function getCardCr80PhotoPref() {
  if (typeof window === 'undefined' || !window.localStorage) {
    return true;
  }
  try {
    return window.localStorage.getItem(CARD_CR80_PHOTO_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function setCardCr80PhotoPref(enabled) {
  const next = enabled !== false;
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(CARD_CR80_PHOTO_KEY, next ? 'true' : 'false');
    } catch { /* ignore storage quota/privacy errors */ }
  }
  return next;
}

/**
 * Resolve a safe, non-default member portrait URL for CR80 card printing.
 * Follows `resolveEffectiveMemberPhoto` precedence (`effective_photo_url`,
 * non-default `linked_profile.avatar_url`, `photo_url` — skipping default
 * Shadow Ninja / monogram placeholders) and rejects any URL failing
 * `validateMemberPhotoUrl` (`javascript:`, `http:`, `data:image/svg+xml`, etc.).
 */
export function resolvePrintableCardPhotoUrl(member) {
  if (!member || typeof member !== 'object') return null;

  if (typeof member.effective_photo_url === 'string' && member.effective_photo_url.trim()) {
    const check = validateMemberPhotoUrl(member.effective_photo_url);
    if (check.ok && check.value && !isDefaultHubAvatar(check.value)) {
      return check.value;
    }
  }

  const linkedAvatar = member.linked_profile?.avatar_url || null;
  const resolved = resolveEffectiveMemberPhoto(linkedAvatar, member.photo_url);
  if (typeof resolved !== 'string' || !resolved.trim()) return null;
  if (isDefaultHubAvatar(resolved)) return null;
  const check = validateMemberPhotoUrl(resolved);
  return check.ok && check.value ? check.value : null;
}

function formatMemberSince(createdAt) {
  if (!createdAt) return '--';
  const d = new Date(createdAt);
  if (Number.isNaN(d.getTime())) return '--';
  return d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
}

function formatTierLabel(tier) {
  const raw = String(tier || '').trim();
  if (!raw) return 'MEMBER';
  return raw.replace(/_/g, ' ').toUpperCase();
}

/**
 * Build inline `<svg>` QR markup directly (synchronous paint with zero Safari/WebKit
 * async `<img>` decode race) while preserving the safe `data:image/svg+xml` URI.
 */
function buildInlineQrBlock(qrPayload) {
  const dataUri = qrImageUrl(qrPayload);
  try {
    if (typeof qrSymbol === 'function') {
      const sym = qrSymbol(qrPayload);
      if (sym && Number.isFinite(sym.width) && typeof sym.path === 'string' && sym.path) {
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-4 -4 ${sym.width} ${sym.width}" shape-rendering="crispEdges" role="img" aria-label="Member QR Code"><rect x="-4" y="-4" width="${sym.width}" height="${sym.width}" fill="#ffffff"/><path d="${sym.path}" fill="#000000"/></svg>`;
        return `<div class="qr" data-qr-uri="${escapeHtml(dataUri)}">${svg}</div>`;
      }
    }
  } catch { /* fall back to safe data URI img */ }
  return `<div class="qr"><img src="${escapeHtml(dataUri)}" alt="Member QR Code" /></div>`;
}

/**
 * Build the redesigned centered-QR printable HTML document for a member card.
 * Strictly encodes `getMemberCardQrPayload(member)` (`qr_code` or `member_number`)
 * and returns null if neither exists (NEVER encodes `member.id` UUID).
 *
 * @param {object} member
 * @param {object|string} [optionsOrVenue]
 * @returns {string|null}
 */
export function buildMemberCardPrintHtml(member, optionsOrVenue = {}) {
  if (!member || typeof member !== 'object') return null;
  const options = typeof optionsOrVenue === 'string'
    ? { venueName: optionsOrVenue }
    : (optionsOrVenue || {});

  const qrPayload = getMemberCardQrPayload(member);
  if (!qrPayload) return null;

  const format = options.format === 'cr80' ? 'cr80' : '80mm';
  const venueName = options.venueName || member.venue_name || member.venue?.name || 'Club Commander';
  const rawName =
    member.member_name ||
    member.player_name ||
    member.name ||
    `${member.first_name || ''} ${member.last_name || ''}`.trim() ||
    'Member';
  const displayId = member.member_number || qrPayload;
  const tierLabel = formatTierLabel(member.membership_tier);
  const memberSince = formatMemberSince(member.created_at);

  const safeVenue = escapeHtml(venueName);
  const safeName = escapeHtml(rawName);
  const safeTier = escapeHtml(tierLabel);
  const safeDisplayId = escapeHtml(displayId);
  const safeSince = escapeHtml(memberSince);
  const qrBlock = buildInlineQrBlock(qrPayload);

  if (format === 'cr80') {
    const includePhoto = options.includePhoto !== undefined
      ? options.includePhoto !== false
      : getCardCr80PhotoPref();
    const portraitUrl = includePhoto ? resolvePrintableCardPhotoUrl(member) : null;
    const middleVisual = portraitUrl
      ? `<div class="middle-with-photo">
      <img class="member-portrait" src="${escapeHtml(portraitUrl)}" alt="" />
      ${qrBlock}
    </div>`
      : qrBlock;

    const portraitCss = portraitUrl
      ? `  .middle-with-photo { width: 100%; display: flex; flex-direction: row; align-items: center; justify-content: center; gap: 3.5mm; }\n  .member-portrait { width: 22mm; height: 27mm; object-fit: cover; border: 1px solid #000; border-radius: 1.5mm; background: #fff; flex-shrink: 0; display: block; }\n`
      : '';

    return `<!DOCTYPE html><html><head><meta charset="utf-8" /><title>Member Card - ${safeName}</title>
<style>
  @page { margin: 0; size: 86mm 54mm; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 86mm; height: 54mm; margin: 0; padding: 0; background: #fff; color: #000; font-family: Arial, Helvetica, sans-serif; }
  .card { width: 86mm; height: 54mm; padding: ${portraitUrl ? '2mm 4mm' : '2.5mm 4mm'}; display: flex; flex-direction: column; align-items: center; justify-content: space-between; text-align: center; border: 1.5px solid #000; }
  .header { width: 100%; display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid #000; padding-bottom: 1mm; }
  .venue { font-size: 9pt; font-weight: 900; text-transform: uppercase; letter-spacing: 0.4px; }
  .tier { font-size: 6.5pt; font-weight: 800; text-transform: uppercase; letter-spacing: 0.8px; padding: 1px 5px; border: 1px solid #000; border-radius: 2px; }
  .middle { width: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; flex: 1; }
  .name { font-size: 10pt; font-weight: 900; text-transform: uppercase; line-height: 1.1; margin-bottom: 1mm; }
${portraitCss}  .qr { width: 29mm; height: 29mm; background: #fff; padding: 1mm; display: flex; align-items: center; justify-content: center; }
  .qr svg, .qr img { width: 100%; height: 100%; display: block; image-rendering: pixelated; }
  .member-number { font-size: 7.5pt; font-weight: 800; font-family: monospace; letter-spacing: 0.5px; margin-top: 0.5mm; }
  .footer { width: 100%; display: flex; justify-content: space-between; font-size: 6pt; font-weight: 700; border-top: 1px solid #000; padding-top: 1mm; }
</style></head><body>
<div class="card">
  <div class="header">
    <div class="venue">${safeVenue}</div>
    <div class="tier">${safeTier}</div>
  </div>
  <div class="middle">
    <div class="name">${safeName}</div>
    ${middleVisual}
    <div class="member-number">${safeDisplayId}</div>
  </div>
  <div class="footer">
    <span>Member Since ${safeSince}</span>
    <span>CLUB COMMANDER</span>
  </div>
</div>
</body></html>`;
  }

  return `<!DOCTYPE html><html><head><meta charset="utf-8" /><title>Member Card - ${safeName}</title>
<style>
  @page { margin: 0; size: 80mm auto; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { margin: 0; padding: 0; background: #fff; color: #000; font-family: Arial, Helvetica, sans-serif; }
  .card { width: 72mm; margin: 0 auto; padding: 5mm 3mm 6mm; text-align: center; }
  .venue { font-size: 20px; font-weight: 900; text-transform: uppercase; letter-spacing: 0.8px; line-height: 1.15; }
  .tier-wrap { margin: 2mm 0 2.5mm; }
  .tier { display: inline-block; font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: 1.2px; padding: 2px 8px; border: 1.5px solid #000; border-radius: 3px; }
  .divider { border-top: 1.5px solid #000; margin: 2.5mm 0; }
  .name { font-size: 19px; font-weight: 900; text-transform: uppercase; line-height: 1.15; margin: 2mm 0 1mm; word-break: break-word; }
  .qr { width: 52mm; height: 52mm; margin: 3mm auto; padding: 2mm; background: #fff; border: 1.5px solid #000; display: flex; align-items: center; justify-content: center; }
  .qr svg, .qr img { width: 100%; height: 100%; display: block; image-rendering: pixelated; }
  .member-number { font-size: 14px; font-weight: 800; font-family: monospace; letter-spacing: 0.6px; margin: 2mm 0 1mm; }
  .meta { font-size: 11px; font-weight: 700; margin-top: 1mm; }
  .scan-note { font-size: 10px; font-weight: 700; margin-top: 2mm; line-height: 1.3; }
  .footer { display: flex; justify-content: space-between; font-size: 10px; font-weight: 700; margin-top: 2.5mm; padding-top: 2mm; border-top: 1px dashed #000; }
</style></head><body>
<div class="card">
  <div class="venue">${safeVenue}</div>
  <div class="tier-wrap"><span class="tier">${safeTier}</span></div>
  <div class="divider"></div>
  <div class="name">${safeName}</div>
  ${qrBlock}
  <div class="member-number">${safeDisplayId}</div>
  <div class="meta">Valid At ${safeVenue} Only</div>
  <div class="scan-note">Scan At Desk, Cashier, Tables &amp; Tournaments</div>
  <div class="footer">
    <span>Member Since ${safeSince}</span>
    <span>CLUB COMMANDER</span>
  </div>
</div>
</body></html>`;
}

/**
 * Build the structured thermal receipt payload for direct Star TSP100III
 * (Star Graphic Mode 576-dot raster QR) and ESC/POS (native GS ( k QR).
 */
export function buildMemberCardThermalPayload(member, options = {}) {
  if (!member || typeof member !== 'object') return null;
  const qrPayload = getMemberCardQrPayload(member);
  if (!qrPayload) return null;

  const venueName = options.venueName || member.venue_name || member.venue?.name || 'Club Commander';
  const rawName =
    member.member_name ||
    member.player_name ||
    member.name ||
    `${member.first_name || ''} ${member.last_name || ''}`.trim() ||
    'Member';
  const displayId = member.member_number || qrPayload;
  const tierLabel = formatTierLabel(member.membership_tier);
  const memberSince = formatMemberSince(member.created_at);

  return {
    venueName,
    subtitle: `${tierLabel} MEMBER`,
    title: 'MEMBER CLUB CARD',
    centeredName: rawName,
    qrCode: qrPayload,
    qrCaption: displayId,
    lines: [],
    footer: [
      `Valid At ${venueName} Only`,
      'Scan At Desk - Cashier - Tables - Tournaments',
      `Member Since ${memberSince} | CLUB COMMANDER`,
    ],
  };
}

/**
 * Universal "Set Once" auto-print dispatcher for Member Cards.
 *
 * Uses the operator's saved preference (`commander_card_print_prefs`):
 *  - 'auto' (default): prints directly to a once-paired Star TSP100III / ESC-POS
 *    thermal printer (with native large centered QR, zero dialog, zero popup),
 *    falling back seamlessly to Club Commander Desktop Silent OS Print and then
 *    zero-popup hidden-iframe browser auto-print.
 *  - 'print_station': enqueues a `member_card` job directly to Print Station
 *    (zero local print dialog) if `queueFn` is supplied, else falls back to 'auto'.
 *  - 'browser': Desktop Silent OS Print -> hidden-iframe browser auto-print with
 *    saved format ('80mm' | 'cr80').
 */
export async function autoPrintMemberCard(member, options = {}) {
  const qrPayload = getMemberCardQrPayload(member);
  if (!qrPayload) {
    return { printed: false, method: 'none', error: 'Member Has No Scannable QR Code Or Member Number.' };
  }

  const saved = getMemberCardPrintPrefs();
  const format = options.format || saved.format || '80mm';
  const mode = options.mode || saved.mode || 'auto';
  const includePhoto = options.includePhoto !== undefined
    ? options.includePhoto !== false
    : getCardCr80PhotoPref();
  const venueName = options.venueName || member.venue_name || member.venue?.name || 'Club Commander';

  if (mode === 'print_station' && typeof options.queueFn === 'function') {
    const queued = await options.queueFn({
      receipt_kind: 'member_card',
      venue_name: venueName,
      member_name:
        member.member_name ||
        member.player_name ||
        member.name ||
        `${member.first_name || ''} ${member.last_name || ''}`.trim() ||
        'Member',
      first_name: member.first_name || '',
      last_name: member.last_name || '',
      member_number: member.member_number || '',
      membership_tier: member.membership_tier || 'standard',
      qr_code: member.qr_code || qrPayload,
      created_at: member.created_at || null,
      timestamp: new Date().toISOString(),
    });
    if (queued) {
      return { printed: true, method: 'print_station', format };
    }
  }

  const html = buildMemberCardPrintHtml(member, { venueName, format, includePhoto });
  if (!html) {
    return { printed: false, method: 'none', error: 'Could Not Build Member Card Printout.' };
  }

  if (mode === 'browser' || format === 'cr80') {
    const res = await autoPrintReceipt({
      html,
      thermalReceipts: null,
      title: 'Member Club Card',
    });
    return { ...res, format };
  }

  const thermalPayload = buildMemberCardThermalPayload(member, { venueName });
  const res = await autoPrintReceipt({
    html,
    thermalReceipts: thermalPayload ? [thermalPayload] : null,
    title: 'Member Club Card',
    forceDirect: options.forceDirect === true,
  });
  return { ...res, format };
}

/**
 * Extract the inner body + style content of an HTML document so two thermal
 * slips (Payment Receipt + Member QR Code Sticker) can print back-to-back in a
 * single browser print dialog without Chrome blocking a second window.print().
 */
function extractBodyInner(html) {
  const m = String(html || '').match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  return m ? m[1] : String(html || '');
}

function extractStyleInner(html) {
  const matches = [];
  for (const m of String(html || '').matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)) {
    matches.push(m[1]);
  }
  return matches.join('\n');
}

/**
 * Scope an extracted stylesheet under a specific page wrapper selector so two
 * combined print pages never collide (e.g. Receipt Courier New + dashed divider
 * vs Card Arial + solid divider) and CR80 page constraints (`@page 86mm 54mm`,
 * `height: 54mm`) never truncate Page 1 (Payment Receipt).
 */
function scopeCssToContainer(css, scopeSelector) {
  const stripped = String(css || '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/@page\s*\{[^}]*\}/gi, '');
  const out = [];
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  let match;
  while ((match = ruleRe.exec(stripped)) !== null) {
    const rawSelectors = match[1].trim();
    let body = match[2].trim();
    if (!rawSelectors || !body) continue;
    if (rawSelectors.startsWith('@')) continue;

    let targetsRoot = false;
    const scopedSelectors = [];
    for (const rawSel of rawSelectors.split(',')) {
      const sel = rawSel.trim();
      if (!sel) continue;
      if (/^(?:html|body)$/i.test(sel)) {
        targetsRoot = true;
        if (!scopedSelectors.includes(scopeSelector)) {
          scopedSelectors.push(scopeSelector);
        }
      } else if (sel === '*') {
        scopedSelectors.push(`${scopeSelector} *`);
      } else {
        scopedSelectors.push(`${scopeSelector} ${sel}`);
      }
    }
    if (scopedSelectors.length === 0) continue;

    if (targetsRoot) {
      body = body
        .replace(/(?:^|;)\s*(?:width|height)\s*:\s*[^;]+/gi, '')
        .replace(/^;\s*/, '')
        .trim();
    }
    body = body.replace(/\bheight\s*:\s*54mm\b/gi, 'min-height: 54mm');
    if (!body) continue;
    out.push(`${scopedSelectors.join(', ')} { ${body} }`);
  }
  return out.join('\n  ');
}

/**
 * Build a plain black-on-white 2-page thermal HTML document containing:
 *   Page 1: Membership Payment Receipt (with cut/page break)
 *   Page 2: Member QR Code Sticker
 */
export function buildEnrollmentCombinedPrintHtml(receiptHtml, qrCardHtml, memberName = 'Member') {
  const safeTitle = escapeHtml(`Receipt & QR Sticker - ${memberName}`);
  const receiptStyles = scopeCssToContainer(extractStyleInner(receiptHtml), '.enroll-receipt-page');
  const cardStyles = scopeCssToContainer(extractStyleInner(qrCardHtml), '.enroll-card-page');
  const receiptBody = extractBodyInner(receiptHtml);
  const cardBody = extractBodyInner(qrCardHtml);

  return `<!DOCTYPE html><html><head><meta charset="utf-8" /><title>${safeTitle}</title>
<style>
  @page { margin: 0; size: 80mm auto; }
  html, body { margin: 0; padding: 0; background: #fff; color: #000; }
  .enroll-print-page { page-break-after: always; break-after: page; }
  .enroll-print-page:last-child { page-break-after: auto; break-after: auto; }
  ${receiptStyles}
  ${cardStyles}
</style></head><body>
  <div class="enroll-print-page enroll-receipt-page">${receiptBody}</div>
  <div class="enroll-print-page enroll-card-page">${cardBody}</div>
</body></html>`;
}

/**
 * Print BOTH the Membership Payment Receipt (first) AND the Member QR Code
 * Sticker (second) immediately upon paid enrollment:
 *   - Print Station mode: enqueues Receipt + QR Sticker jobs back-to-back (when
 *     caller has queue permissions).
 *   - Direct Star TSP100III / ESC-POS printer: prints Receipt (#1) then QR
 *     Sticker (#2) sequentially. If Receipt #1 already printed thermally and QR
 *     Sticker #2 fails, fallback prints ONLY QR Sticker #2 (never a duplicate
 *     Payment Receipt).
 *   - Desktop Silent OS Print / Browser fallback: prints Page 1 (Payment Receipt)
 *     + Page 2 (QR Code Sticker) via `autoPrintReceipt` so Club Commander Desktop
 *     prints silently with zero dialogs and browsers use a hidden iframe.
 */
export async function autoPrintEnrollmentDocs({
  receiptHtml,
  receiptThermal,
  member,
  venueName,
  queueFn,
  includePhoto,
}) {
  const saved = getMemberCardPrintPrefs();
  const format = saved.format || '80mm';
  const mode = saved.mode || 'auto';
  const resolvedIncludePhoto = includePhoto !== undefined ? includePhoto !== false : getCardCr80PhotoPref();
  const resolvedVenue = venueName || member?.venue_name || member?.venue?.name || 'Club Commander';
  const qrPayload = getMemberCardQrPayload(member);

  const qrCardHtml = qrPayload
    ? buildMemberCardPrintHtml(member, { venueName: resolvedVenue, format, includePhoto: resolvedIncludePhoto })
    : null;
  const qrCardThermal = qrPayload
    ? buildMemberCardThermalPayload(member, { venueName: resolvedVenue })
    : null;

  if (mode === 'print_station' && typeof queueFn === 'function') {
    let queuedReceipt = false;
    let queuedCard = false;
    if (receiptThermal) {
      queuedReceipt = await queueFn({
        receipt_kind: 'cashier_receipt',
        ...receiptThermal,
        venue_name: resolvedVenue,
        timestamp: new Date().toISOString(),
      });
    }
    if (qrPayload) {
      queuedCard = await queueFn({
        receipt_kind: 'member_card',
        venue_name: resolvedVenue,
        member_name:
          member?.member_name ||
          `${member?.first_name || ''} ${member?.last_name || ''}`.trim() ||
          'Member',
        first_name: member?.first_name || '',
        last_name: member?.last_name || '',
        member_number: member?.member_number || '',
        membership_tier: member?.membership_tier || 'monthly',
        qr_code: member?.qr_code || qrPayload,
        created_at: member?.created_at || null,
        timestamp: new Date().toISOString(),
      });
    }
    if (queuedReceipt || queuedCard) {
      return {
        receiptPrinted: queuedReceipt,
        qrStickerPrinted: queuedCard,
        method: 'print_station',
        format,
      };
    }
  }

  const memberName = `${member?.first_name || ''} ${member?.last_name || ''}`.trim() || 'Member';
  const combinedHtml = receiptHtml && qrCardHtml
    ? buildEnrollmentCombinedPrintHtml(receiptHtml, qrCardHtml, memberName)
    : (receiptHtml || qrCardHtml || '');

  if (mode === 'browser' || format === 'cr80') {
    const res = combinedHtml
      ? await autoPrintReceipt({
          html: combinedHtml,
          thermalReceipts: null,
          title: `Receipt & QR Sticker - ${memberName}`,
        })
      : { printed: false, method: 'none' };
    return {
      receiptPrinted: Boolean(res?.printed && receiptHtml),
      qrStickerPrinted: Boolean(res?.printed && qrCardHtml),
      method: res?.method || 'none',
      format,
    };
  }

  // Direct thermal path: send Slip #1 (Payment Receipt) and Slip #2 (QR Sticker)
  // individually so a mid-job error on Slip #2 never causes fallback to reprint
  // a duplicate Payment Receipt.
  let directReceiptPrinted = false;
  let directQrPrinted = false;
  let directMeta = null;

  if (typeof navigator !== 'undefined' && (receiptThermal || qrCardThermal)) {
    try {
      const { isSilentAutoPrintEnabled, printReceiptsDirect } = await import('./escposPrinter');
      if (isSilentAutoPrintEnabled()) {
        if (receiptThermal) {
          const r1 = await printReceiptsDirect([receiptThermal]);
          if (r1?.printed) {
            directReceiptPrinted = true;
            directMeta = r1;
          }
        }
        if (qrCardThermal && (!receiptThermal || directReceiptPrinted)) {
          const r2 = await printReceiptsDirect([qrCardThermal]);
          if (r2?.printed) {
            directQrPrinted = true;
            directMeta = r2;
          }
        }
      }
    } catch (err) {
      console.warn('[memberCardPrint] direct thermal print fallback:', err?.message || err);
    }
  }

  const needsReceiptFallback = Boolean(receiptHtml && !directReceiptPrinted);
  const needsQrFallback = Boolean(qrCardHtml && !directQrPrinted);

  if (!needsReceiptFallback && !needsQrFallback && (directReceiptPrinted || directQrPrinted)) {
    return {
      receiptPrinted: directReceiptPrinted,
      qrStickerPrinted: directQrPrinted,
      method: 'direct',
      printer: directMeta?.printer,
      protocol: directMeta?.protocol,
      transport: directMeta?.transport,
      format,
    };
  }

  // Partial thermal success (Receipt #1 printed, QR Sticker #2 failed): fall back
  // with ONLY QR Sticker #2 so we NEVER print a duplicate Payment Receipt.
  if (directReceiptPrinted && needsQrFallback) {
    const fallbackRes = await autoPrintReceipt({
      html: qrCardHtml,
      thermalReceipts: null,
      title: `Member QR Sticker - ${memberName}`,
    });
    return {
      receiptPrinted: true,
      qrStickerPrinted: Boolean(fallbackRes?.printed),
      method: fallbackRes?.printed ? fallbackRes.method : 'direct',
      format,
    };
  }

  const fallbackHtml = needsReceiptFallback && needsQrFallback
    ? combinedHtml
    : (needsReceiptFallback ? receiptHtml : (needsQrFallback ? qrCardHtml : ''));

  const res = fallbackHtml
    ? await autoPrintReceipt({
        html: fallbackHtml,
        thermalReceipts: null,
        title: `Receipt & QR Sticker - ${memberName}`,
      })
    : { printed: false, method: 'none' };

  return {
    receiptPrinted: directReceiptPrinted || Boolean(res?.printed && needsReceiptFallback),
    qrStickerPrinted: directQrPrinted || Boolean(res?.printed && needsQrFallback),
    method: res?.method || (directReceiptPrinted || directQrPrinted ? 'direct' : 'none'),
    format,
  };
}
