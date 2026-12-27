/**
 * Cashier device actions: NFC card tap and thermal receipt printer.
 * Loaded on first use from pages/commander/cashier.js so the hardware code
 * (which most cages never touch) stays out of the page's first load.
 */

export { looksLikeTicket, ticketSummary } from '../../../lib/commander/ticketScan';
import { cashierReceiptReference } from '../../../lib/commander/cashierReceiptDetails';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, readJson } from '../../../lib/commander/apiShape';
import { playScanTone } from '../../../lib/commander/scanFeedback';
import { tabletHapticsEnabled } from '../../../lib/commander/tabletFeedback';
import { browserVibrator, signalScanOutcome } from '../../../lib/commander/scanFeedbackTone';

/**
 * Tone and vibration for a scan read on the cashier page (hardware wedge). The tone follows the global mute and the scan sound
 * preference (inside playScanTone); vibration follows the device haptics
 * preference and is skipped where navigator.vibrate does not exist.
 */
export function signalCashierScan(outcome) {
  return signalScanOutcome(outcome, {
    playTone: playScanTone,
    vibrate: browserVibrator(),
    hapticsEnabled: tabletHapticsEnabled,
  });
}

export function extractQrCodeValue(raw) {
  const trimmed = String(raw || '').trim();
  const match = trimmed.match(/\/check-in\/([^/?#]+)/i);
  if (match && match[1]) {
    try {
      return decodeURIComponent(match[1]).trim();
    } catch {
      return match[1].trim();
    }
  }
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      const qCode = u.searchParams.get('code') || u.searchParams.get('qr_code') || u.searchParams.get('member_number');
      if (qCode && qCode.trim()) return qCode.trim();
    } catch { /* fall through */ }
  }
  return trimmed;
}

export async function toggleNfcTap({ nfcListening, stopNfcRef, setNfcListening, setMessage, setShowPlayerSearch, handleScanResult }) {
  if (nfcListening) {
    if (stopNfcRef.current) {
      stopNfcRef.current();
      stopNfcRef.current = null;
    }
    setNfcListening(false);
    return;
  }
  try {
    const { isWebNfcSupported, startNfcScan, parseCardPayload } = await import('../../../lib/commander/nfcReader');
    if (!isWebNfcSupported()) {
      setMessage({ type: 'warning', text: 'Web NFC Unsupported - Use USB RFID Reader Or QR Search' });
      setShowPlayerSearch(true);
      return;
    }
    setNfcListening(true);
    setMessage({ type: 'success', text: 'NFC Reader Ready - Tap Member Card' });
    stopNfcRef.current = startNfcScan(
      (code) => {
        if (stopNfcRef.current) {
          stopNfcRef.current();
          stopNfcRef.current = null;
        }
        setNfcListening(false);
        const parsed = parseCardPayload(code);
        if (parsed) handleScanResult(parsed);
      },
      (err) => {
        setNfcListening(false);
        setMessage({ type: 'error', text: err?.message || 'NFC Scan Failed' });
      }
    );
  } catch {
    setNfcListening(false);
    setMessage({ type: 'error', text: 'Unable To Start NFC Reader' });
  }
}

export function buildToolbarReceiptLines(latestTx, selectedPlayer, printedAt = new Date()) {
  return latestTx
    ? [
        ...(cashierReceiptReference(latestTx) ? [{ label: 'Receipt', value: cashierReceiptReference(latestTx) }] : []),
        { label: 'Player', value: latestTx.player_name || selectedPlayer?.player_name || 'Walk-Up' },
        { label: 'Type', value: String(latestTx.type || 'Transaction').replace(/_/g, ' ').toUpperCase() },
        { label: 'Method', value: String(latestTx.payment_method || 'Cash').toUpperCase() },
        { label: 'Time', value: new Date(latestTx.created_at || printedAt).toLocaleString() },
      ]
    : [
        { label: 'Station', value: 'Cashier Cage' },
        { label: 'Player', value: selectedPlayer?.player_name || 'Walk-Up Mode' },
        { label: 'Time', value: printedAt.toLocaleString() },
      ];
}

export async function runThermalToolbarPrint({ transactions, selectedPlayer, venueName, venueLogoUrl, setThermalConnected, setMessage }) {
  try {
    const {
      isThermalPrinterConnected,
      connectThermalPrinter,
      printReceiptsDirect,
    } = await import('../../../lib/commander/escposPrinter');

    if (!isThermalPrinterConnected()) {
      const conn = await connectThermalPrinter();
      if (!conn.connected) {
        setThermalConnected(false);
        setMessage({ type: 'warning', text: conn.error || 'Thermal Printer Not Connected' });
        return;
      }
      setThermalConnected(true);
      const pName = conn.printer?.name || 'Thermal Printer';
      const modeLabel = conn.protocol === 'star-graphic' ? 'Star Graphic' : 'ESC/POS';
      setMessage({ type: 'success', text: `${pName} Connected (${modeLabel})` });
      return;
    }

    setThermalConnected(true);
    const latestTx = (transactions || [])[0] || null;
    let receipts;
    if (latestTx) {
      const response = await commanderFetch(
        `/api/commander/cashier/receipt?transaction_id=${encodeURIComponent(latestTx.id)}`,
        {}
      );
      const json = await readJson(response);
      const receiptData = apiData(json);
      if (!response.ok || !json?.success || receiptData?.transaction?.id !== latestTx.id) {
        setMessage({ type: 'warning', text: 'Could Not Verify The Original Receipt For Reprint' });
        return;
      }
      const { buildCashierThermalPayload, resolveCashierReceiptCopies } = await import('./cashierUtils');
      receipts = resolveCashierReceiptCopies({ isReprint: true }).map(copyLabel => buildCashierThermalPayload(
        receiptData.transaction, { venueName: receiptData.venue_name, venueLogoUrl, copyLabel, isReprint: true },
      ));
    } else {
      receipts = [{
        venueName: venueName || 'Club Commander',
        venueLogoUrl,
        title: 'THERMAL PRINTER TEST SLIP',
        lines: buildToolbarReceiptLines(null, selectedPlayer),
        footer: ['Club Commander Cage Terminal'],
      }];
    }
    const res = await printReceiptsDirect(receipts, { isReprint: Boolean(latestTx), openDrawer: false });

    if (res.printed) {
      const pName = res.printer?.name || 'Thermal Printer';
      setMessage({ type: 'success', text: `Receipt Sent To ${pName}` });
    } else {
      setThermalConnected(false);
      setMessage({ type: 'warning', text: res.error || 'Thermal Print Failed - Reconnect Printer' });
    }
  } catch {
    setMessage({ type: 'error', text: 'Thermal Printer Error' });
  }
}

/** Reprint the receipt that did not print by itself, marked as a reprint. The page reports a throw. */
export async function reprintFailedReceipt(transaction, { receiptOptions, setFailedPrintTx, setMessage }) {
  const { autoPrintThermalReceipt } = await import('./cashierUtils');
  const ok = await autoPrintThermalReceipt(transaction, { ...receiptOptions, isReprint: true, dedupeKey: '' });
  if (ok) { setFailedPrintTx(null); setMessage({ type: 'success', text: 'Receipt Reprinted Successfully' }); }
  else setMessage({ type: 'warning', text: 'Printer Still Unavailable - Check Print Station Connection' });
}
