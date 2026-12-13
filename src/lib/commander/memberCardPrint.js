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
import { qrImageUrl } from './qrSymbol';
import { escapeHtml, autoPrintReceipt, printHtml } from './receiptTemplates';

export const CARD_PRINT_PREFS_KEY = 'commander_card_print_prefs';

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
  const image = qrImageUrl(qrPayload);

  if (format === 'cr80') {
    return `<!DOCTYPE html><html><head><meta charset="utf-8" /><title>Member Card - ${safeName}</title>
<style>
  @page { margin: 0; size: 86mm 54mm; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 86mm; height: 54mm; margin: 0; padding: 0; background: #fff; color: #000; font-family: Arial, Helvetica, sans-serif; }
  .card { width: 86mm; height: 54mm; padding: 2.5mm 4mm; display: flex; flex-direction: column; align-items: center; justify-content: space-between; text-align: center; border: 1.5px solid #000; }
  .header { width: 100%; display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid #000; padding-bottom: 1mm; }
  .venue { font-size: 9pt; font-weight: 900; text-transform: uppercase; letter-spacing: 0.4px; }
  .tier { font-size: 6.5pt; font-weight: 800; text-transform: uppercase; letter-spacing: 0.8px; padding: 1px 5px; border: 1px solid #000; border-radius: 2px; }
  .middle { display: flex; flex-direction: column; align-items: center; justify-content: center; flex: 1; }
  .name { font-size: 10pt; font-weight: 900; text-transform: uppercase; line-height: 1.1; margin-bottom: 1mm; }
  .qr { width: 29mm; height: 29mm; background: #fff; padding: 1mm; display: flex; align-items: center; justify-content: center; }
  .qr img { width: 100%; height: 100%; display: block; image-rendering: pixelated; }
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
    <div class="qr"><img src="${image}" alt="Member QR Code" /></div>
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
  .qr img { width: 100%; height: 100%; display: block; image-rendering: pixelated; }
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
  <div class="qr"><img src="${image}" alt="Member QR Code" /></div>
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
 *    falling back seamlessly to zero-popup hidden-iframe browser auto-print.
 *  - 'print_station': enqueues a `member_card` job directly to Print Station
 *    (zero local print dialog) if `queueFn` is supplied, else falls back to 'auto'.
 *  - 'browser': hidden-iframe browser auto-print with saved format ('80mm' | 'cr80').
 */
export async function autoPrintMemberCard(member, options = {}) {
  const qrPayload = getMemberCardQrPayload(member);
  if (!qrPayload) {
    return { printed: false, method: 'none', error: 'Member Has No Scannable QR Code Or Member Number.' };
  }

  const saved = getMemberCardPrintPrefs();
  const format = options.format || saved.format || '80mm';
  const mode = options.mode || saved.mode || 'auto';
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

  const html = buildMemberCardPrintHtml(member, { venueName, format });
  if (!html) {
    return { printed: false, method: 'none', error: 'Could Not Build Member Card Printout.' };
  }

  if (mode === 'browser' || format === 'cr80') {
    const ok = printHtml(html, { title: 'Member Club Card' });
    return { printed: ok, method: ok ? 'browser' : 'none', format };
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
 * Build a plain black-on-white 2-page thermal HTML document containing:
 *   Page 1: Membership Payment Receipt (with cut/page break)
 *   Page 2: Member QR Code Sticker
 */
export function buildEnrollmentCombinedPrintHtml(receiptHtml, qrCardHtml, memberName = 'Member') {
  const safeTitle = escapeHtml(`Receipt & QR Sticker - ${memberName}`);
  const receiptStyles = extractStyleInner(receiptHtml);
  const cardStyles = extractStyleInner(qrCardHtml);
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
  <div class="enroll-print-page">${receiptBody}</div>
  <div class="enroll-print-page">${cardBody}</div>
</body></html>`;
}

/**
 * Print BOTH the Membership Payment Receipt (first) AND the Member QR Code
 * Sticker (second) immediately upon paid enrollment:
 *   - Direct Star TSP100III / ESC-POS printer: sends [receiptPayload, qrPayload]
 *     back-to-back with automatic cut between slips (zero dialog).
 *   - Print Station mode: enqueues Receipt + QR Sticker jobs back-to-back.
 *   - Browser fallback: prints Page 1 (Payment Receipt) + Page 2 (QR Code Sticker)
 *     in one seamless hidden-iframe print flow so Chrome never blocks the second slip.
 */
export async function autoPrintEnrollmentDocs({
  receiptHtml,
  receiptThermal,
  member,
  venueName,
  queueFn,
}) {
  const saved = getMemberCardPrintPrefs();
  const format = saved.format || '80mm';
  const mode = saved.mode || 'auto';
  const resolvedVenue = venueName || member?.venue_name || member?.venue?.name || 'Club Commander';
  const qrPayload = getMemberCardQrPayload(member);

  const qrCardHtml = qrPayload
    ? buildMemberCardPrintHtml(member, { venueName: resolvedVenue, format })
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

  const thermalReceipts = [];
  if (receiptThermal) thermalReceipts.push(receiptThermal);
  if (qrCardThermal) thermalReceipts.push(qrCardThermal);

  if (mode === 'browser' || format === 'cr80') {
    const ok = combinedHtml ? printHtml(combinedHtml, { title: `Receipt & QR Sticker - ${memberName}` }) : false;
    return {
      receiptPrinted: Boolean(ok && receiptHtml),
      qrStickerPrinted: Boolean(ok && qrCardHtml),
      method: ok ? 'browser' : 'none',
      format,
    };
  }

  const res = await autoPrintReceipt({
    html: combinedHtml,
    thermalReceipts: thermalReceipts.length > 0 ? thermalReceipts : null,
    title: `Receipt & QR Sticker - ${memberName}`,
  });

  return {
    receiptPrinted: Boolean(res?.printed && (receiptHtml || receiptThermal)),
    qrStickerPrinted: Boolean(res?.printed && (qrCardHtml || qrCardThermal)),
    method: res?.method || 'none',
    format,
  };
}
