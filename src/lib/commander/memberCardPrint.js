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

function formatTierLabel(tier) {
  const raw = String(tier || '').trim();
  if (!raw) return 'MEMBER';
  return raw.replace(/_/g, ' ').toUpperCase();
}

function splitClubLines(venueName) {
  const words = String(venueName || 'Club Commander').trim().split(/\s+/).filter(Boolean);
  if (words.length <= 1) return words.length ? words : ['CLUB'];
  if (words.length <= 3) return words;
  return [words[0], words.slice(1, -1).join(' '), words[words.length - 1]];
}

function pickNameFontVw(name) {
  const len = String(name || '').trim().length;
  if (len <= 14) return '10.5vw';
  if (len <= 20) return '7.8vw';
  return '6.2vw';
}

function pickClubFontVw(lines) {
  const maxLen = Math.max(...lines.map((w) => w.length), 1);
  if (maxLen <= 5) return '7.2vw';
  if (maxLen <= 8) return '5.2vw';
  return '4.1vw';
}

function pickTierFontVw(tier) {
  const len = String(tier || '').trim().length;
  if (len <= 6) return '5.0vw';
  if (len <= 9) return '4.0vw';
  return '3.3vw';
}

function pickIdFontVw(id) {
  const len = String(id || '').trim().length;
  if (len <= 14) return '8.2vw';
  if (len <= 18) return '7.0vw';
  return '5.5vw';
}

/**
 * Build the redesigned full-bleed landscape centered-QR printable sticker HTML.
 * Strictly encodes `getMemberCardQrPayload(member)` (`qr_code` or `member_number`)
 * and returns null if neither exists (NEVER encodes `member.id` UUID).
 *
 * Layout (Option 3 — Enlarged Centered-QR Hero):
 *   - 100vw x 100vh landscape page so adhesive sticker printers fill 100% of
 *     the label edge-to-edge with zero empty right-side margin.
 *   - Giant full-width member name across the top.
 *   - Middle row: bold stacked club name (left) | large centered QR with tight
 *     quietZone: 1 (center) | heavy bordered tier badge (right).
 *   - Giant full-width monospace member ID across the bottom.
 *   - Zero filler lines (no "Valid At...", "Scan At...", "Member Since...",
 *     or "CLUB COMMANDER") and pure black-on-white thermal CSS.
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
  const pageSize = format === 'cr80' ? '86mm 54mm' : '76mm 51mm';
  const venueName = options.venueName || member.venue_name || member.venue?.name || 'Club Commander';
  const rawName =
    member.member_name ||
    member.player_name ||
    member.name ||
    `${member.first_name || ''} ${member.last_name || ''}`.trim() ||
    'Member';
  const displayId = String(member.member_number || qrPayload).trim();
  const tierLabel = formatTierLabel(member.membership_tier);
  const clubLines = splitClubLines(venueName);

  const safeName = escapeHtml(rawName);
  const safeTier = escapeHtml(tierLabel);
  const safeDisplayId = escapeHtml(displayId);
  const clubMarkup = clubLines.map((word) => `<div class="club-word">${escapeHtml(word)}</div>`).join('');
  const image = qrImageUrl(qrPayload, { quietZone: 1 });

  const nameSize = pickNameFontVw(rawName);
  const clubSize = pickClubFontVw(clubLines);
  const tierSize = pickTierFontVw(tierLabel);
  const idSize = pickIdFontVw(displayId);

  return `<!DOCTYPE html><html><head><meta charset="utf-8" /><title>Member Card - ${safeName}</title>
<style>
  @page { margin: 0; size: ${pageSize}; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 100%; height: 100%; margin: 0; padding: 0; background: #fff; color: #000; font-family: Arial, Helvetica, sans-serif; overflow: hidden; }
  .card { width: 100vw; height: 100vh; padding: 1.5mm 2.2mm; display: flex; flex-direction: column; justify-content: space-between; text-align: center; background: #fff; color: #000; overflow: hidden; }
  .top-name { font-size: ${nameSize}; font-weight: 900; text-transform: uppercase; line-height: 0.96; letter-spacing: 0.2px; border-bottom: 2.5px solid #000; padding-bottom: 1.2mm; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .mid-row { flex: 1; min-height: 0; width: 100%; display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; justify-items: center; gap: 1.5mm; padding: 1mm 0; }
  .flank-left { width: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; }
  .club-word { font-size: ${clubSize}; font-weight: 900; text-transform: uppercase; line-height: 0.98; letter-spacing: -0.2px; }
  .qr { width: 57vh; height: 57vh; max-width: 48vw; max-height: 100%; background: #fff; display: flex; align-items: center; justify-content: center; }
  .qr img { width: 100%; height: 100%; display: block; image-rendering: pixelated; }
  .flank-right { width: 100%; display: flex; align-items: center; justify-content: center; }
  .tier { display: inline-block; width: 100%; font-size: ${tierSize}; font-weight: 900; text-transform: uppercase; letter-spacing: 0.3px; line-height: 1; padding: 1.8mm 1mm; border: 2.5px solid #000; border-radius: 3px; background: #fff; color: #000; text-align: center; }
  .member-number { font-family: 'Courier New', Courier, monospace; font-size: ${idSize}; font-weight: 900; line-height: 1; letter-spacing: 0.5px; border-top: 2.5px solid #000; padding-top: 1.2mm; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
</style></head><body>
<div class="card">
  <div class="top-name">${safeName}</div>
  <div class="mid-row">
    <div class="flank-left">${clubMarkup}</div>
    <div class="qr"><img src="${image}" alt="Member QR Code" /></div>
    <div class="flank-right"><div class="tier">${safeTier}</div></div>
  </div>
  <div class="member-number">${safeDisplayId}</div>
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

  return {
    venueName,
    subtitle: tierLabel,
    title: '',
    centeredName: rawName,
    qrCode: qrPayload,
    qrCaption: displayId,
    lines: [],
    footer: [],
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
