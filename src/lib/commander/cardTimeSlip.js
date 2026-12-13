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
.receipt-id-box { border: 1.5px dashed #000; padding: 2mm; margin: 2.5mm 0; text-align: center; }
.receipt-id-label { font-size: 10px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.4px; }
.receipt-id-code { font-size: 11px; font-weight: 900; word-break: break-all; margin-top: 1mm; }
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
  <div class="row"><span class="label">Timestamp:</span><span class="val">${safeTimestamp}</span></div>
  <div class="receipt-id-box">
    <div class="receipt-id-label">Verify Receipt ID</div>
    <div class="receipt-id-code">${safeReceiptId}</div>
  </div>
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
      { label: 'Timestamp', value: f.timestamp },
      { label: 'Receipt ID', value: f.receiptId },
    ],
    footer: ['Verify At Cage: Verify Receipt', 'Smarter.Poker Club Commander'],
  };
}

function waitForIframeImages(frameDoc, timeoutMs = 1500) {
  try {
    const imgs = typeof frameDoc?.querySelectorAll === 'function'
      ? Array.from(frameDoc.querySelectorAll('img'))
      : [];
    const pending = imgs.filter((img) => img && (!img.complete || (typeof img.decode === 'function' && img.naturalWidth === 0)));
    if (pending.length === 0) return Promise.resolve();

    return new Promise((resolve) => {
      let settled = false;
      let timer = null;
      const done = () => {
        if (settled) return;
        settled = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        resolve();
      };
      timer = setTimeout(done, timeoutMs);
      if (timer && typeof timer.unref === 'function') timer.unref();

      const waitOne = (img) => new Promise((resImg) => {
        let finished = false;
        const finish = () => {
          if (finished) return;
          finished = true;
          resImg();
        };
        if (typeof img.addEventListener === 'function') {
          img.addEventListener('load', finish, { once: true });
          img.addEventListener('error', finish, { once: true });
        }
        if (typeof img.decode === 'function') {
          Promise.resolve(img.decode()).then(finish, finish);
        } else if (typeof img.addEventListener !== 'function') {
          finish();
        }
      });

      Promise.allSettled(pending.map(waitOne)).then(done);
    });
  } catch {
    return Promise.resolve();
  }
}

function printHtmlViaHiddenIframe(html, delayMs = 120) {
  if (typeof document === 'undefined' || !document.body || !html) {
    return Promise.resolve({ printed: false, method: 'none' });
  }
  let iframe = null;
  let cleaned = false;
  let delayTimer = null;
  let cleanupTimer = null;
  let frameWin = null;

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    if (delayTimer) {
      clearTimeout(delayTimer);
      delayTimer = null;
    }
    if (cleanupTimer) {
      clearTimeout(cleanupTimer);
      cleanupTimer = null;
    }
    try {
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('pagehide', cleanup);
      }
    } catch { /* ignore listener cleanup error */ }
    try {
      if (frameWin && typeof frameWin.removeEventListener === 'function') {
        frameWin.removeEventListener('afterprint', cleanup);
      }
    } catch { /* ignore listener cleanup error */ }
    try { iframe?.remove(); } catch { /* ignore cleanup error */ }
  };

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

    frameWin = iframe.contentWindow;
    const frameDoc = iframe.contentDocument || frameWin?.document;
    if (!frameWin || !frameDoc || typeof frameWin.print !== 'function') {
      cleanup();
      return Promise.resolve({ printed: false, method: 'iframe' });
    }

    frameDoc.open();
    frameDoc.write(html);
    frameDoc.close();

    try {
      if (typeof frameWin.addEventListener === 'function') {
        frameWin.addEventListener('afterprint', cleanup, { once: true });
      }
    } catch { /* ignore listener error */ }

    try {
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('pagehide', cleanup, { once: true });
      }
    } catch { /* ignore listener error */ }

    return new Promise((resolve) => {
      delayTimer = setTimeout(async () => {
        delayTimer = null;
        if (cleaned || iframe.isConnected === false) {
          cleanup();
          resolve({ printed: false, method: 'iframe' });
          return;
        }

        await waitForIframeImages(frameDoc, 1500);

        if (cleaned || iframe.isConnected === false || typeof frameWin.print !== 'function') {
          cleanup();
          resolve({ printed: false, method: 'iframe' });
          return;
        }

        try {
          if (typeof frameWin.focus === 'function') frameWin.focus();
          frameWin.print();
        } catch (err) {
          console.warn('[cardTimeSlip] hidden iframe print failed:', err?.message || err);
          cleanup();
          resolve({ printed: false, method: 'iframe' });
          return;
        }

        if (!cleaned) {
          cleanupTimer = setTimeout(cleanup, 60000);
          if (cleanupTimer && typeof cleanupTimer.unref === 'function') cleanupTimer.unref();
        }
        resolve({ printed: true, method: 'iframe' });
      }, delayMs);
    });
  } catch (err) {
    console.warn('[cardTimeSlip] hidden iframe setup failed:', err?.message || err);
    cleanup();
    return Promise.resolve({ printed: false, method: 'iframe' });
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
      const savedLan = typeof escpos.getSavedLanPrinter === 'function' ? escpos.getSavedLanPrinter() : null;
      let savedPrinterInfo = null;
      if (typeof window !== 'undefined' && escpos.PRINTER_INFO_KEY) {
        try {
          savedPrinterInfo = window.localStorage?.getItem(escpos.PRINTER_INFO_KEY) || null;
        } catch {
          savedPrinterInfo = null;
        }
      }
      const hasPairedPrinter = Boolean(info?.name || savedLan?.host || savedPrinterInfo);
      if ((info?.connected || silentEnabled || hasPairedPrinter) && typeof escpos.printReceiptsDirect === 'function') {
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

  return printHtmlViaHiddenIframe(html);
}
