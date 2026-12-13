/**
 * Card Time Adjustment Receipt Slip Builder & Zero-Popup Printer
 *
 * Pure 80mm black-on-white thermal HTML and ESC/POS receipt formatter for
 * member card time additions, deductions, and manager reversals.
 * Uses direct thermal printing via escposPrinter.js when paired, falling back
 * to hidden-iframe browser printing with zero popup windows.
 */

import { receiptLogoHtml } from './receiptTemplates';

export function escapeSlipHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatHoursMinutes(minutes) {
  const numeric = Number(minutes);
  if (!Number.isFinite(numeric)) return '0h 0m';
  const rounded = Math.round(numeric);
  const sign = rounded < 0 ? '-' : '';
  const abs = Math.abs(rounded);
  const hours = Math.floor(abs / 60);
  const mins = abs % 60;
  return `${sign}${hours}h ${mins}m`;
}

export function formatDeltaMinutes(beforeMinutes, afterMinutes) {
  const before = Number.isFinite(Number(beforeMinutes)) ? Math.round(Number(beforeMinutes)) : 0;
  const after = Number.isFinite(Number(afterMinutes)) ? Math.round(Number(afterMinutes)) : before;
  const diff = after - before;
  if (diff > 0) return `+${diff}m`;
  if (diff < 0) return `${diff}m`;
  return '0m';
}

function formatSlipTimestamp(raw) {
  const d = raw ? new Date(raw) : new Date();
  if (Number.isNaN(d.getTime())) return '--';
  const datePart = d.toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' });
  const timePart = d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
  return `${datePart} ${timePart}`;
}

function extractSlipFields(receipt, member, venueName) {
  const r = receipt && typeof receipt === 'object' ? receipt : {};
  const m = member && typeof member === 'object' ? member : {};
  const venue = String(venueName || m.venue_name || 'Club Commander').trim() || 'Club Commander';
  const memberName = (
    m.member_name
    || `${m.first_name || ''} ${m.last_name || ''}`.trim()
    || r.member_name
    || 'Member'
  ).trim();
  const cardNumber = String(r.member_number || m.member_number || m.qr_code || '--').trim() || '--';
  const beforeMinutes = Number.isFinite(Number(r.before_minutes)) ? Math.round(Number(r.before_minutes)) : 0;
  const afterMinutes = Number.isFinite(Number(r.after_minutes))
    ? Math.round(Number(r.after_minutes))
    : beforeMinutes + (Number.isFinite(Number(r.delta)) ? Math.round(Number(r.delta)) : 0);
  const oldBalance = formatHoursMinutes(beforeMinutes);
  const newBalance = formatHoursMinutes(afterMinutes);
  const changeLabel = formatDeltaMinutes(beforeMinutes, afterMinutes);
  const reason = String(r.reason || 'Card Time Adjustment').trim() || 'Card Time Adjustment';
  const actorName = String(r.actor_name || 'Staff').trim() || 'Staff';
  const receiptId = String(r.id || '--').trim() || '--';
  const timestamp = formatSlipTimestamp(r.created_at);

  return {
    venue,
    memberName,
    cardNumber,
    beforeMinutes,
    afterMinutes,
    oldBalance,
    newBalance,
    changeLabel,
    reason,
    actorName,
    receiptId,
    timestamp,
  };
}

const SLIP_CSS = `
@page { margin: 0; size: 80mm auto; }
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: 'Courier New', Courier, monospace; background: #fff; color: #000; font-size: 13px; line-height: 1.4; }
.slip { width: 72mm; margin: 0 auto; padding: 5mm 3mm 7mm; background: #fff; color: #000; }
.venue { text-align: center; font-size: 18px; font-weight: 900; text-transform: uppercase; letter-spacing: 0.6px; margin-bottom: 1.5mm; }
.title { text-align: center; font-size: 13px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.4px; margin-bottom: 2.5mm; }
.divider { border-top: 1.5px solid #000; margin: 2.5mm 0; }
.dashed { border-top: 1px dashed #000; margin: 2.5mm 0; }
.change-box { border: 2px solid #000; text-align: center; padding: 2.5mm 2mm; margin: 2.5mm 0; }
.change-val { font-size: 22px; font-weight: 900; letter-spacing: 0.5px; }
.balance-line { font-size: 13px; font-weight: 700; margin-top: 1mm; }
.row { display: flex; justify-content: space-between; align-items: baseline; gap: 2mm; margin: 1.5mm 0; font-size: 12px; }
.label { font-weight: 700; flex-shrink: 0; }
.val { text-align: right; word-break: break-word; }
.footer { text-align: center; font-size: 11px; margin-top: 3mm; }
`.trim();

/**
 * Pure black-on-white 80mm HTML receipt builder for a card time adjustment.
 * Every dynamic value is HTML-escaped to prevent injection.
 */
export function buildCardTimeReceiptHtml(receipt, member, venueName, venueLogoUrl) {
  const f = extractSlipFields(receipt, member, venueName);
  const safeVenue = escapeSlipHtml(f.venue);
  const safeMemberName = escapeSlipHtml(f.memberName);
  const safeCardNumber = escapeSlipHtml(f.cardNumber);
  const safeOldBalance = escapeSlipHtml(f.oldBalance);
  const safeNewBalance = escapeSlipHtml(f.newBalance);
  const safeChange = escapeSlipHtml(f.changeLabel);
  const safeReason = escapeSlipHtml(f.reason);
  const safeActor = escapeSlipHtml(f.actorName);
  const safeReceiptId = escapeSlipHtml(f.receiptId);
  const safeTimestamp = escapeSlipHtml(f.timestamp);

  return `<!DOCTYPE html><html><head><meta charset="utf-8" /><title>Card Time Adjustment Receipt - ${safeMemberName}</title>
<style>
${SLIP_CSS}
</style></head><body>
<div class="slip" data-slip-kind="card_time_adjustment">
  ${receiptLogoHtml(venueLogoUrl)}
  <div class="venue">${safeVenue}</div>
  <div class="title">Card Time Adjustment Receipt</div>
  <div class="divider"></div>
  <div class="row"><span class="label">Member:</span><span class="val">${safeMemberName}</span></div>
  <div class="row"><span class="label">Card #:</span><span class="val">${safeCardNumber}</span></div>
  <div class="change-box">
    <div class="change-val">${safeChange}</div>
    <div class="balance-line">${safeOldBalance} -&gt; ${safeNewBalance}</div>
  </div>
  <div class="row"><span class="label">Old Balance:</span><span class="val">${safeOldBalance}</span></div>
  <div class="row"><span class="label">New Balance:</span><span class="val">${safeNewBalance}</span></div>
  <div class="row"><span class="label">Change:</span><span class="val">${safeChange}</span></div>
  <div class="dashed"></div>
  <div class="row"><span class="label">Reason:</span><span class="val">${safeReason}</span></div>
  <div class="row"><span class="label">Authorized By:</span><span class="val">${safeActor}</span></div>
  <div class="row"><span class="label">Receipt ID:</span><span class="val">${safeReceiptId}</span></div>
  <div class="row"><span class="label">Timestamp:</span><span class="val">${safeTimestamp}</span></div>
  <div class="divider"></div>
  <div class="footer">Smarter.Poker Club Commander</div>
</div>
</body></html>`;
}

/**
 * Pure structured thermal payload compatible with escposPrinter.js.
 */
export function buildCardTimeThermalPayload(receipt, member, venueName, venueLogoUrl) {
  const f = extractSlipFields(receipt, member, venueName);
  return {
    venueName: f.venue,
    venueLogoUrl,
    title: 'CARD TIME ADJUSTMENT RECEIPT',
    lines: [
      { label: 'Member', value: f.memberName },
      { label: 'Card #', value: f.cardNumber },
      { label: 'Old Balance', value: f.oldBalance },
      { label: 'New Balance', value: f.newBalance },
      { label: 'Balance', value: `${f.oldBalance} -> ${f.newBalance}` },
      { label: 'Change', value: f.changeLabel },
      { label: 'Reason', value: f.reason },
      { label: 'Authorized By', value: f.actorName },
      { label: 'Receipt ID', value: f.receiptId },
      { label: 'Timestamp', value: f.timestamp },
    ],
    footer: ['Smarter.Poker Club Commander'],
  };
}

function printHtmlViaHiddenIframe(html, delayMs = 120) {
  if (typeof document === 'undefined' || !document.body || !html) return false;
  let iframe = null;
  try {
    iframe = document.createElement('iframe');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.setAttribute('tabindex', '-1');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '1px';
    iframe.style.height = '1px';
    iframe.style.border = '0';
    iframe.style.opacity = '0';
    iframe.style.pointerEvents = 'none';
    document.body.appendChild(iframe);

    const frameWin = iframe.contentWindow;
    const frameDoc = iframe.contentDocument || frameWin?.document;
    if (!frameWin || !frameDoc) {
      iframe.remove();
      return false;
    }

    frameDoc.open();
    frameDoc.write(html);
    frameDoc.close();

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      try { iframe?.remove(); } catch { /* ignore cleanup error */ }
    };

    try {
      frameWin.addEventListener('afterprint', cleanup, { once: true });
    } catch { /* ignore listener error */ }

    setTimeout(() => {
      if (cleaned || iframe.isConnected === false) return;
      try {
        frameWin.focus();
        frameWin.print();
      } catch (err) {
        console.warn('[cardTimeSlip] hidden iframe print failed:', err?.message || err);
      }
      setTimeout(cleanup, 60000);
    }, delayMs);

    return true;
  } catch (err) {
    console.warn('[cardTimeSlip] hidden iframe setup failed:', err?.message || err);
    try { iframe?.remove(); } catch { /* ignore cleanup error */ }
    return false;
  }
}

/**
 * Print a card time adjustment slip to a connected thermal printer (via
 * escposPrinter.js) or fall back to hidden-iframe browser printing.
 */
export async function printCardTimeSlip(receipt, member, venueName, venueLogoUrl) {
  const html = buildCardTimeReceiptHtml(receipt, member, venueName, venueLogoUrl);
  const thermal = buildCardTimeThermalPayload(receipt, member, venueName, venueLogoUrl);

  if (typeof navigator !== 'undefined' || typeof window !== 'undefined') {
    try {
      const escpos = await import('./escposPrinter');
      const info = typeof escpos.getConnectedPrinterInfo === 'function' ? escpos.getConnectedPrinterInfo() : null;
      const silentEnabled = typeof escpos.isSilentAutoPrintEnabled === 'function' ? escpos.isSilentAutoPrintEnabled() : false;
      if ((info?.connected || silentEnabled) && typeof escpos.printReceiptsDirect === 'function') {
        const direct = await escpos.printReceiptsDirect([thermal]);
        if (direct?.printed) {
          return { printed: true, method: 'direct', printer: direct.printer || info || null };
        }
      }
      if (
        silentEnabled
        && typeof escpos.isDesktopSilentPrintAvailable === 'function'
        && escpos.isDesktopSilentPrintAvailable()
        && typeof escpos.printHtmlSilentlyViaDesktop === 'function'
      ) {
        const desktop = await escpos.printHtmlSilentlyViaDesktop(html);
        if (desktop?.printed) {
          return { printed: true, method: 'desktop-silent', deviceName: desktop.deviceName || '' };
        }
      }
    } catch (err) {
      console.warn('[cardTimeSlip] thermal print fallback:', err?.message || err);
    }
  }

  const ok = printHtmlViaHiddenIframe(html);
  return { printed: ok, method: ok ? 'iframe' : 'none' };
}
