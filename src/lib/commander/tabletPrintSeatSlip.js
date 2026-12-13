/**
 * Lazy-loaded thermal + print-preview seat slip helper for Table Tablets.
 * Imported only when staff tap Print so it adds 0.00 kB to tablet First-Load JS.
 */

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export async function printTabletSeatSlip({
  seatObj = null,
  tableNum,
  gameType,
  stakes,
  seatTimers = {},
  occupiedCount,
  maxSeats,
  dealer,
  seatArr = [],
  houseRules = {},
  houseRuleChips = [],
  venueName,
  escposMod = null,
  escapeHtmlFn = escapeHtml,
}) {
  const activeRulesList = houseRuleChips
    .filter((r) => houseRules[r.key])
    .map((r) => r.label);
  const targetPlayer = seatObj?.player || null;
  const lines = [
    { label: 'Table', value: `Table ${tableNum}` },
    { label: 'Game', value: `${gameType}${stakes ? ` ${stakes}` : ''}` },
  ];
  if (seatObj) {
    lines.push({ label: 'Seat', value: `Seat ${seatObj.number}` });
    lines.push({ label: 'Player', value: targetPlayer?.player_name || 'Open Seat' });
    const timerEntry = seatTimers[String(seatObj.number)];
    if (timerEntry) {
      lines.push({ label: 'Timer', value: timerEntry.label });
    }
  } else {
    lines.push({ label: 'Occupied', value: `${occupiedCount} / ${maxSeats}` });
    lines.push({ label: 'Dealer', value: dealer?.name || 'Unassigned' });
    seatArr.filter((s) => s.player).forEach((s) => {
      lines.push({ label: `Seat ${s.number}`, value: s.player.player_name });
    });
  }
  if (activeRulesList.length > 0) {
    lines.push({ label: 'House Rules', value: activeRulesList.join(', ') });
  }
  lines.push({ label: 'Printed', value: new Date().toLocaleString() });

  const receiptConfig = {
    venueName: venueName || 'Club Commander',
    title: seatObj ? 'TABLE SEAT SLIP' : 'TABLE ROSTER SLIP',
    lines,
    footer: ['Club Commander Table Display'],
  };

  const {
    buildEscPosReceipt,
    printEscPosReceipt,
    tryReconnectThermalPrinter,
    connectThermalPrinter,
    isThermalPrinterConnected,
  } = escposMod || (await import('./escposPrinter'));

  const bytes = buildEscPosReceipt(receiptConfig);
  if (!isThermalPrinterConnected()) {
    await tryReconnectThermalPrinter();
  }
  if (!isThermalPrinterConnected()) {
    await connectThermalPrinter();
  }
  const printRes = await printEscPosReceipt(bytes);
  if (printRes.printed) {
    return {
      printed: true,
      message: seatObj ? `Seat ${seatObj.number} Slip Printed` : `Table ${tableNum} Seat Slip Printed`,
    };
  }

  const { openPrintReport } = await import('./reportExport');
  const safeVenue = escapeHtmlFn(receiptConfig.venueName);
  const safeTitle = escapeHtmlFn(receiptConfig.title);
  const rowsHtml = lines
    .map((l) => `<tr><td style="padding:4px 8px;color:#555;">${escapeHtmlFn(l.label)}</td><td style="padding:4px 8px;font-weight:700;text-align:right;">${escapeHtmlFn(l.value)}</td></tr>`)
    .join('');
  openPrintReport({
    title: `${receiptConfig.venueName} - ${receiptConfig.title}`,
    venueName: receiptConfig.venueName,
    sections: [
      {
        title: receiptConfig.title,
        headers: ['Field', 'Detail'],
        rows: lines.map((l) => [l.label, l.value]),
      },
    ],
    html: `<div style="max-width:340px;margin:0 auto;font-family:monospace;"><h2 style="text-align:center;margin:0 0 8px;">${safeVenue}</h2><p style="text-align:center;font-weight:700;margin:0 0 12px;">${safeTitle}</p><table style="width:100%;border-collapse:collapse;font-size:13px;">${rowsHtml}</table></div>`,
  });
  return { printed: false, message: 'Seat Slip Print Preview Opened' };
}
