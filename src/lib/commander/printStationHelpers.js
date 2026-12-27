/**
 * Pure 80mm thermal HTML receipt builders, table-routing range parsers, and
 * print-job queue formatting helpers extracted from `pages/commander/print-station.js` (P2-04).
 */
import {
  buildMemberCardPrintHtml,
  buildBatchMemberCardsHtml,
  getMemberCardPrintPrefs,
} from './memberCardPrint';
import {
  buildJobHtml,
  receiptLogoHtml,
  buildCashierReceiptHtml,
  escapeHtml,
} from './receiptTemplates';
import { asArray } from './apiShape';
import {
  buildPrintableSatelliteVoucherHtml,
  buildPrintableVaultBagManifestHtml,
  buildPrintableTaxForms5754Html,
  buildPrintableWristbandSlipHtml,
  buildPrintableExpressPayoutPassHtml,
  buildPrintableFinalTableDealReceiptHtml,
  buildPrintableFastTrackPreRegTicketHtml,
  buildPrintableAnnualWinLossHtml,
  buildPrintableWinnerPressResultsHtml,
} from './printStructureSheet';
import { isReportable } from './w2gRules';

export const DEFAULT_STATION = Object.freeze({
  name: '',
  tables: [],
  jobTypes: [],
  includeUnrouted: true,
});

export const THERMAL_80MM_CSS = `
@page { margin: 0; size: 80mm auto; }
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: Arial, Helvetica, sans-serif; background: #fff; color: #000; font-size: 13px; -webkit-print-color-adjust: exact; }
.slip { width: 72mm; margin: 0 auto; padding: 5mm 4mm 8mm; border-bottom: 2px dashed #000; page-break-after: always; }
.slip:last-child { page-break-after: avoid; border-bottom: none; }
.c { text-align: center; }
.b { font-weight: bold; }
.venue { text-align: center; font-size: 20px; font-weight: 900; text-transform: uppercase; letter-spacing: 1px; margin-bottom: 1mm; }
.title { text-align: center; font-size: 14px; font-weight: 900; text-transform: uppercase; letter-spacing: 1px; margin: 2mm 0; padding: 1.5mm 0; border-top: 2px solid #000; border-bottom: 2px solid #000; }
.divider { border-top: 1px dashed #000; margin: 3mm 0; }
.solid { border-top: 2px solid #000; margin: 3mm 0; }
.row { display: flex; justify-content: space-between; align-items: baseline; margin: 2mm 0; font-size: 13px; gap: 2mm; }
.big-name { text-align: center; font-size: 22px; font-weight: 900; text-transform: uppercase; margin: 2mm 0; word-break: break-word; }
.boxes { display: flex; justify-content: center; gap: 6mm; margin: 4mm 0; }
.box { text-align: center; width: 28mm; }
.box-lbl { font-size: 12px; font-weight: bold; text-transform: uppercase; margin-bottom: 1mm; }
.box-val { border: 2.5px solid #000; font-size: 28px; font-weight: 900; padding: 2mm 0; text-align: center; }
.qr-wrap { text-align: center; margin: 3mm 0; }
.qr-wrap img { width: 38mm; height: 38mm; display: inline-block; }
.sig-lbl { font-size: 11px; font-weight: bold; text-transform: uppercase; margin-top: 5mm; }
.sig-line { border-bottom: 1px solid #000; height: 8mm; }
.foot { text-align: center; font-size: 11px; margin-top: 3mm; color: #333; }
`.trim();

function wrapThermalDoc(title, body) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8" /><title>${escapeHtml(title)}</title><style>${THERMAL_80MM_CSS}</style></head><body>${body}</body></html>`;
}

export function safeFormatDate(val, opts = undefined, fallback = '') {
  if (val === null || val === undefined || val === '') return fallback;
  const d = val instanceof Date ? val : new Date(val);
  if (!Number.isFinite(d.getTime())) return fallback;
  return opts ? d.toLocaleDateString('en-US', opts) : d.toLocaleDateString('en-US');
}

export function safeFormatTime(val, opts = { hour: 'numeric', minute: '2-digit' }, fallback = '') {
  if (val === null || val === undefined || val === '') return fallback;
  const d = val instanceof Date ? val : new Date(val);
  if (!Number.isFinite(d.getTime())) return fallback;
  return opts ? d.toLocaleTimeString('en-US', opts) : d.toLocaleTimeString('en-US');
}

export function safeFormatDateTime(val) {
  const raw = val ? (val instanceof Date ? val : new Date(val)) : new Date();
  const resolved = Number.isFinite(raw.getTime()) ? raw : new Date();
  return `${safeFormatDate(resolved)} ${safeFormatTime(resolved, { hour: 'numeric', minute: '2-digit' })}`.trim();
}

export function buildTestReceiptHtml(options = {}) {
  const venueName = options.venueName || 'Club Commander Poker Room';
  const stationName = options.stationName || 'Primary Print Station';
  const rawStamp = options.timestamp ? new Date(options.timestamp) : new Date();
  const stamp = Number.isFinite(rawStamp.getTime()) ? rawStamp : new Date();
  const body = `<div class="slip">
    ${receiptLogoHtml(options.venueLogoUrl || options.venue_logo_url, options.venueName || options.venue_name)}
    <div class="venue">${escapeHtml(venueName)}</div>
    <div class="title">80mm Thermal Printer Test Slip</div>
    <div class="row"><span>Station:</span><span class="b">${escapeHtml(stationName)}</span></div>
    <div class="row"><span>Tables:</span><span class="b">${escapeHtml(options.tablesLabel || 'All Tables')}</span></div>
    <div class="row"><span>Paper Width:</span><span class="b">80mm (72mm Print Area)</span></div>
    <div class="row"><span>Date:</span><span class="b">${escapeHtml(safeFormatDate(stamp))}</span></div>
    <div class="row"><span>Time:</span><span class="b">${escapeHtml(safeFormatTime(stamp, undefined))}</span></div>
    <div class="solid"></div>
    <div class="c b" style="font-size:15px;margin:2mm 0;">ALIGNMENT &amp; POPUP OK</div>
    <div class="c" style="font-family:monospace;font-size:11px;">|&lt;--- 72mm Thermal Alignment ---&gt;|</div>
    <div class="divider"></div>
    <div class="foot">Club Commander Print Station</div>
    <div class="foot">Smarter.Poker</div>
  </div>`;
  return wrapThermalDoc('Printer Test Slip', body);
}

export function buildCashSeatReceiptHtml(data = {}) {
  const venueName = data.venue_name || data.venueName || 'Poker Room';
  const playerName = data.player_name || data.playerName || 'Player';
  const gameLabel = `${String(data.game_type || 'NLH').toUpperCase()} ${data.stakes || ''}`.trim();
  const tableNum = data.table_number ?? data.to_table ?? '--';
  const seatNum = data.seat_number ?? data.to_seat ?? '--';
  const fromTable = data.from_table ? `Table ${data.from_table}${data.from_seat ? `, Seat ${data.from_seat}` : ''}` : '';
  const buyin = Number(data.buyin_amount || 0);
  const stamp = data.timestamp ? new Date(data.timestamp) : new Date();
  const copies = Array.isArray(data.copies) && data.copies.length > 0 ? data.copies : ["Dealer's Copy", "Player's Copy"];

  const body = copies.map((copyLabel) => `<div class="slip">
    ${receiptLogoHtml(data.venueLogoUrl || data.venue_logo_url, data.venueName || data.venue_name)}
    <div class="venue">${escapeHtml(venueName)}</div>
    <div class="title">Cash Game Seat Receipt</div>
    <div class="c b" style="font-size:16px;margin-bottom:2mm;">${escapeHtml(gameLabel)}</div>
    <div class="big-name">${escapeHtml(playerName)}</div>
    <div class="boxes">
      <div class="box"><div class="box-lbl">Table</div><div class="box-val">${escapeHtml(tableNum)}</div></div>
      <div class="box"><div class="box-lbl">Seat</div><div class="box-val">${escapeHtml(seatNum)}</div></div>
    </div>
    ${fromTable ? `<div class="row"><span>Moved From:</span><span class="b">${escapeHtml(fromTable)}</span></div>` : ''}
    ${buyin > 0 ? `<div class="row"><span>Buy-In / Chips:</span><span class="b">$${escapeHtml(buyin.toLocaleString())}</span></div>` : ''}
    <div class="divider"></div>
    <div class="row"><span>Issued:</span><span>${escapeHtml(safeFormatDateTime(stamp))}</span></div>
    <div class="foot b">${escapeHtml(copyLabel)}</div>
  </div>`).join('\n');

  return wrapThermalDoc('Cash Seat Receipt', body);
}

function safeImageUrl(url) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  if (!/^(https?:\/\/|\/|data:image\/)/i.test(raw)) return '';
  return escapeHtml(raw);
}

export function buildMemberCardReceiptHtml(data = {}) {
  const venueName = data.venue_name || data.venueName || data.venue?.name || 'Poker Room';
  const format = String(data.card_format || data.format || '80mm').trim().toLowerCase() === 'cr80' ? 'cr80' : '80mm';
  const prefs = getMemberCardPrintPrefs();
  const theme = data.card_theme || data.cardTheme || prefs.theme || 'light';
  const density = data.card_density || data.density || prefs.density || 'crisp';
  const copies = Number(data.copies) >= 1 ? Number(data.copies) : 1;
  const includePhoto = data.include_photo !== undefined ? data.include_photo !== false : true;
  const html = buildMemberCardPrintHtml(data, { venueName, format, theme, density, copies, includePhoto });
  if (html) return html;

  const qrSrcEscaped = safeImageUrl(data.qrCodeUrl);
  if (!qrSrcEscaped) return null;
  const memberName = data.member_name || `${data.first_name || ''} ${data.last_name || ''}`.trim() || 'Member';
  const memberNumber = data.member_number || '';
  const tier = data.membership_tier || 'Member';
  const stamp = data.timestamp ? new Date(data.timestamp) : new Date();

  const body = `<div class="slip">
    <div class="venue">${escapeHtml(venueName)}</div>
    <div class="title">${escapeHtml(String(tier).toUpperCase())} MEMBER</div>
    <div class="big-name">${escapeHtml(memberName)}</div>
    <div class="qr-wrap" style="margin:3mm auto;"><img src="${qrSrcEscaped}" alt="Member QR Code" style="width:52mm;height:52mm;" /></div>
    <div class="c" style="font-family:monospace;font-size:13px;font-weight:800;">${escapeHtml(memberNumber || '--')}</div>
    <div class="divider"></div>
    <div class="foot">Valid At ${escapeHtml(venueName)} Only</div>
    <div class="foot">Scan At Desk, Cashier, Tables &amp; Tournaments</div>
    <div class="foot">Issued ${escapeHtml(safeFormatDate(stamp, undefined, safeFormatDate(new Date())))} · CLUB COMMANDER</div>
  </div>`;

  return wrapThermalDoc('Member Club Card', body);
}

export function buildMemberCardBatchHtml(receipts = []) {
  const list = Array.isArray(receipts) ? receipts.filter(Boolean) : [];
  if (list.length === 0) return null;
  if (list.length === 1) return buildMemberCardReceiptHtml(list[0]);

  const first = list[0];
  const prefs = getMemberCardPrintPrefs();
  const format = String(first.card_format || first.format || '80mm').trim().toLowerCase() === 'cr80' ? 'cr80' : '80mm';
  const theme = first.card_theme || first.cardTheme || prefs.theme || 'light';
  const density = first.card_density || first.density || prefs.density || 'crisp';
  const includePhoto = first.include_photo !== undefined ? first.include_photo !== false : true;
  const venueName = first.venue_name || first.venueName || first.venue?.name || 'Poker Room';
  const batchHtml = buildBatchMemberCardsHtml(list, { venueName, format, theme, density, includePhoto });
  if (batchHtml) return batchHtml;

  const docs = list.map((r) => buildMemberCardReceiptHtml(r)).filter(Boolean);
  if (docs.length === 0) return null;
  return docs[0];
}

export function buildW2GReceiptHtml(data = {}) {
  const payerName = data.payer_name || data.venue_name || 'Poker Room';
  const winnerName = data.winner_name || data.player_name || 'Player';
  const eventDate = data.box2_date_won || data.event_date || '';
  const wagerType = data.box3_wager_type || data.event_type || 'Poker Tournament';
  const gross = Number(data.gross_proceeds ?? data.gross_amount ?? 0) || 0;
  const buyIn = Number(data.wager ?? data.buy_in ?? 0) || 0;
  const net = Number(data.box1_reportable_winnings ?? data.net_amount ?? (gross - buyIn)) || 0;
  const withheld = Number(data.box4_federal_withheld ?? data.withholding_amount ?? 0) || 0;
  const taxYear = data.tax_year || (eventDate ? String(eventDate).slice(0, 4) : '');
  const stamp = data.timestamp ? new Date(data.timestamp) : new Date();

  const body = ['CLUB / CASINO COPY', 'PLAYER COPY'].map((copyLabel) => `<div class="slip">
    ${receiptLogoHtml(data.venueLogoUrl || data.venue_logo_url, data.venueName || data.venue_name)}
    <div class="venue">${escapeHtml(payerName)}</div>
    <div class="title">W-2G Payment Summary${taxYear ? ` (${escapeHtml(taxYear)})` : ''}</div>
    <div class="row"><span>Winner:</span><span class="b">${escapeHtml(winnerName)}</span></div>
    ${data.event_name ? `<div class="row"><span>Event:</span><span class="b">${escapeHtml(data.event_name)}</span></div>` : ''}
    ${data.id ? `<div class="row"><span>Tax Event Reference:</span><span class="b">${escapeHtml(data.id)}</span></div>` : ''}
    <div class="row"><span>Box 2 Date Won:</span><span class="b">${escapeHtml(eventDate || '--')}</span></div>
    <div class="row"><span>Box 3 Wager Type:</span><span class="b">${escapeHtml(wagerType)}</span></div>
    <div class="divider"></div>
    <div class="row"><span>Gross Proceeds:</span><span>$${escapeHtml(gross.toFixed(2))}</span></div>
    <div class="row"><span>Less Buy-In / Wager:</span><span>$${escapeHtml(buyIn.toFixed(2))}</span></div>
    <div class="solid"></div>
    <div class="row" style="font-size:15px;"><span class="b">Box 1 Reportable Net:</span><span class="b">$${escapeHtml(net.toFixed(2))}</span></div>
    <div class="row"><span class="b">Box 4 Federal Withheld:</span><span class="b">$${escapeHtml(withheld.toFixed(2))}</span></div>
    <div class="divider"></div>
    <div class="sig-lbl">Winner Signature</div>
    <div class="sig-line"></div>
    <div class="sig-lbl">Cage / Manager Signature</div>
    <div class="sig-line"></div>
    <div class="foot">Printed ${escapeHtml(safeFormatDateTime(stamp))}</div>
    ${data.employee_name ? `<div class="foot">Employee: ${escapeHtml(data.employee_name)}</div>` : ''}
    <div class="foot">Payment Summary Only - Use Tax Compliance For Official Filing</div>
    <div class="foot b">${copyLabel}</div>
  </div>`).join('');

  return wrapThermalDoc('IRS Form W-2G Receipt', body);
}

export function buildTournamentSeatAddOnReceiptHtml(data = {}) {
  const venueName = data.venue_name || data.venueName || 'Poker Room';
  const tournamentName = data.tournament_name || data.tournamentName || 'Tournament';
  const playerName = data.player_name || data.playerName || 'Player';
  const tableNum = data.table_number ?? '--';
  const seatNum = data.seat_number ?? '--';
  const startingChips = Number(data.starting_chips || 0);
  const buyinAmt = Number(data.buyin_amount || 0);
  const feeAmt = Number(data.buyin_fee || 0);
  const dealerAddOnCost = Number(data.dealer_addon_cost || 0);
  const dealerAddOnChips = Number(data.dealer_addon_chips || 0);
  const totalPaid = buyinAmt + feeAmt + dealerAddOnCost;
  const totalChips = startingChips + dealerAddOnChips;
  const flightLabel = data.flight_label || '';
  const stamp = data.timestamp ? new Date(data.timestamp) : new Date();
  const copies = Array.isArray(data.copies) && data.copies.length > 0 ? data.copies : ["Player's Copy", "Dealer's Copy"];

  const body = copies.map((copyLabel) => `<div class="slip">
    ${receiptLogoHtml(data.venueLogoUrl || data.venue_logo_url, data.venueName || data.venue_name)}
    <div class="venue">${escapeHtml(venueName)}</div>
    <div class="title">Tournament Seat &amp; Dealer Add-On</div>
    <div class="c b" style="font-size:14px;margin-bottom:1mm;">${escapeHtml(tournamentName)}</div>
    ${flightLabel ? `<div class="c" style="font-size:12px;margin-bottom:2mm;">${escapeHtml(flightLabel)}</div>` : ''}
    <div class="big-name">${escapeHtml(playerName)}</div>
    <div class="boxes">
      <div class="box"><div class="box-lbl">Table</div><div class="box-val">${escapeHtml(tableNum)}</div></div>
      <div class="box"><div class="box-lbl">Seat</div><div class="box-val">${escapeHtml(seatNum)}</div></div>
    </div>
    <div class="divider"></div>
    <div class="row"><span>Buy-In:</span><span class="b">$${escapeHtml(buyinAmt.toLocaleString())}</span></div>
    ${feeAmt > 0 ? `<div class="row"><span>Entry Fee:</span><span class="b">$${escapeHtml(feeAmt.toLocaleString())}</span></div>` : ''}
    ${dealerAddOnCost > 0 || dealerAddOnChips > 0
      ? `<div class="row"><span>Dealer Add-On:</span><span class="b">$${escapeHtml(dealerAddOnCost.toLocaleString())} (+${escapeHtml(dealerAddOnChips.toLocaleString())} Chips)</span></div>`
      : ''}
    <div class="solid"></div>
    <div class="row" style="font-size:14px;"><span class="b">Total Paid:</span><span class="b">$${escapeHtml(totalPaid.toLocaleString())}</span></div>
    ${totalChips > 0 ? `<div class="row"><span class="b">Total Starting Stack:</span><span class="b">${escapeHtml(totalChips.toLocaleString())} Chips</span></div>` : ''}
    <div class="divider"></div>
    <div class="row"><span>Issued:</span><span>${escapeHtml(safeFormatDateTime(stamp))}</span></div>
    <div class="foot b">${escapeHtml(copyLabel)}</div>
  </div>`).join('\n');

  return wrapThermalDoc('Tournament Seat & Dealer Add-On Receipt', body);
}

export function buildBagAndTagLabelHtml(data = {}) {
  const venueName = data.venue_name || data.venueName || 'Poker Room';
  const tournamentName = data.tournament_name || data.tournamentName || 'Multi-Day Tournament';
  const playerName = data.player_name || data.playerName || 'Player';
  const flightLabel = data.flight_label || 'Day 1A';
  const exactChips = Number(data.exact_chips ?? data.current_chips ?? 0);
  const day2Table = data.day2_table ?? data.table_number ?? 'TBD';
  const day2Seat = data.day2_seat ?? data.seat_number ?? 'TBD';
  const resumeInfo = data.resume_time || '';
  const bagNumber = data.bag_number || '';
  const stamp = data.timestamp ? new Date(data.timestamp) : new Date();

  const body = `<div class="slip">
    ${receiptLogoHtml(data.venueLogoUrl || data.venue_logo_url, data.venueName || data.venue_name)}
    <div class="venue">${escapeHtml(venueName)}</div>
    <div class="title">Bag &amp; Tag Chip-Bag Label</div>
    <div class="c b" style="font-size:13px;margin-bottom:1mm;">${escapeHtml(tournamentName)}</div>
    <div class="c b" style="font-size:12px;margin-bottom:2mm;">Flight: ${escapeHtml(flightLabel)}${bagNumber ? ` · Bag #${escapeHtml(bagNumber)}` : ''}</div>
    <div class="big-name">${escapeHtml(playerName)}</div>
    <div class="solid"></div>
    <div class="c" style="font-size:11px;font-weight:bold;text-transform:uppercase;">Exact Bagged Chip Count</div>
    <div class="c b" style="font-size:26px;margin:1mm 0 2mm;font-family:monospace;">${escapeHtml(exactChips.toLocaleString())}</div>
    <div class="boxes">
      <div class="box"><div class="box-lbl">Day 2 Table</div><div class="box-val">${escapeHtml(day2Table)}</div></div>
      <div class="box"><div class="box-lbl">Day 2 Seat</div><div class="box-val">${escapeHtml(day2Seat)}</div></div>
    </div>
    ${resumeInfo ? `<div class="row"><span>Resume:</span><span class="b">${escapeHtml(resumeInfo)}</span></div>` : ''}
    <div class="divider"></div>
    <div class="sig-lbl">Player Verification Signature</div>
    <div class="sig-line"></div>
    <div class="sig-lbl">Dealer / Floor Verification Signature</div>
    <div class="sig-line"></div>
    <div class="foot">Bagged ${escapeHtml(safeFormatDateTime(stamp))}</div>
    <div class="foot">Seal Inside Chip Bag · Valid Photo ID Required For Day 2</div>
  </div>`;

  return wrapThermalDoc('Bag & Tag Chip-Bag Label', body);
}

export function buildBountyReentryVoucherHtml(data = {}) {
  const venueName = data.venue_name || data.venueName || 'Poker Room';
  const tournamentName = data.tournament_name || data.tournamentName || 'Tournament';
  const playerName = data.player_name || data.playerName || 'Player';
  const voucherKind = String(data.voucher_type || 'bounty').toLowerCase();
  const titleLabel = voucherKind === 'reentry'
    ? 'Tournament Re-Entry Voucher'
    : (voucherKind === 'mystery_bounty' ? 'Mystery Bounty Pull Ticket' : 'Bounty Knockout Voucher');
  const amount = Number(data.amount || 0);
  const count = Math.max(1, Number(data.quantity || 1));
  const tableNum = data.table_number ?? '--';
  const seatNum = data.seat_number ?? '--';
  const stamp = data.timestamp ? new Date(data.timestamp) : new Date();

  const body = `<div class="slip">
    ${receiptLogoHtml(data.venueLogoUrl || data.venue_logo_url, data.venueName || data.venue_name)}
    <div class="venue">${escapeHtml(venueName)}</div>
    <div class="title">${escapeHtml(titleLabel)}</div>
    <div class="c b" style="font-size:13px;margin-bottom:2mm;">${escapeHtml(tournamentName)}</div>
    <div class="big-name">${escapeHtml(playerName)}</div>
    <div class="divider"></div>
    <div class="row"><span>Table / Seat:</span><span class="b">Table ${escapeHtml(tableNum)} · Seat ${escapeHtml(seatNum)}</span></div>
    <div class="row"><span>Quantity:</span><span class="b">${escapeHtml(count)} × Voucher</span></div>
    ${amount > 0 ? `<div class="row" style="font-size:15px;"><span class="b">Voucher Value:</span><span class="b">$${escapeHtml(amount.toLocaleString())}</span></div>` : ''}
    <div class="solid"></div>
    <div class="sig-lbl">Floor / Cashier Authorization</div>
    <div class="sig-line"></div>
    <div class="foot">Issued ${escapeHtml(safeFormatDateTime(stamp))}</div>
    <div class="foot">Redeem At Tournament Cage Or Draw Stage</div>
  </div>`;

  return wrapThermalDoc(titleLabel, body);
}

export function buildPayoutComplianceSlipHtml(data = {}) {
  const venueName = data.venue_name || data.venueName || 'Poker Room';
  const tournamentName = data.tournament_name || data.tournamentName || 'Tournament';
  const playerName = data.player_name || data.playerName || 'Player';
  const finishPosition = data.finish_position ? `#${data.finish_position}` : '--';
  const grossPayout = Number(data.gross_payout ?? data.payout_amount ?? 0);
  const totalBuyin = Number(data.buyin_amount ?? data.wager ?? 0);
  const netProfit = Math.max(0, grossPayout - totalBuyin);
  const w2gRequired = isReportable('tournament_win', netProfit);
  const withheld = Number(data.federal_withheld || 0);
  const netDisbursement = Math.max(0, grossPayout - withheld);
  const stamp = data.timestamp ? new Date(data.timestamp) : new Date();

  const body = `<div class="slip">
    ${receiptLogoHtml(data.venueLogoUrl || data.venue_logo_url, data.venueName || data.venue_name)}
    <div class="venue">${escapeHtml(venueName)}</div>
    <div class="title">Tournament Payout &amp; Tax Slip</div>
    <div class="c b" style="font-size:13px;margin-bottom:1mm;">${escapeHtml(tournamentName)}</div>
    <div class="big-name">${escapeHtml(playerName)}</div>
    <div class="row"><span>Finish Position:</span><span class="b">${escapeHtml(finishPosition)}</span></div>
    <div class="divider"></div>
    <div class="row"><span>Gross Payout:</span><span class="b">$${escapeHtml(grossPayout.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }))}</span></div>
    <div class="row"><span>Less Buy-In(s):</span><span>$${escapeHtml(totalBuyin.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }))}</span></div>
    <div class="row"><span class="b">Net Profit:</span><span class="b">$${escapeHtml(netProfit.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }))}</span></div>
    ${withheld > 0 ? `<div class="row"><span>Federal Withheld:</span><span class="b">$${escapeHtml(withheld.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }))}</span></div>` : ''}
    <div class="solid"></div>
    <div class="row" style="font-size:15px;"><span class="b">Cage Disbursement:</span><span class="b">$${escapeHtml(netDisbursement.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }))}</span></div>
    ${w2gRequired ? `<div style="border:2px solid #000;padding:2mm;margin:3mm 0;text-align:center;font-weight:900;font-size:12px;">IRS FORM W-2G REQUIRED<br/>NET PROFIT EXCEEDS $5,000<br/>VERIFY PHOTO ID &amp; SSN/TIN</div>` : `<div class="c" style="font-size:11px;margin:2mm 0;">Below $5,000 W-2G Threshold</div>`}
    <div class="sig-lbl">Winner Signature</div>
    <div class="sig-line"></div>
    <div class="sig-lbl">Cage / Tournament Director Signature</div>
    <div class="sig-line"></div>
    <div class="foot">Issued ${escapeHtml(safeFormatDateTime(stamp))}</div>
  </div>`;

  return wrapThermalDoc('Tournament Payout & W-2G Compliance Slip', body);
}

export function extractError(json, fallback) {
  if (typeof json?.error === 'string' && json.error.trim()) return json.error;
  if (typeof json?.error?.message === 'string' && json.error.message.trim()) return json.error.message;
  return fallback;
}

export function parseTableInput(raw) {
  const out = new Set();
  String(raw || '').split(',').forEach((part) => {
    const chunk = part.trim();
    if (!chunk) return;
    const range = chunk.match(/^(\d+)\s*-\s*(\d+)$/);
    if (range) {
      const from = Number(range[1]);
      const to = Number(range[2]);
      if (from > 0 && to >= from && to - from < 200) {
        for (let n = from; n <= to; n++) out.add(n);
      }
      return;
    }
    const n = Number(chunk);
    if (Number.isFinite(n) && n > 0) out.add(Math.floor(n));
  });
  return [...out].sort((a, b) => a - b);
}

export function formatTableList(tables) {
  if (!Array.isArray(tables) || tables.length === 0) return '';
  const parts = [];
  let start = tables[0];
  let prev = tables[0];
  for (let i = 1; i <= tables.length; i++) {
    const n = tables[i];
    if (n === prev + 1) { prev = n; continue; }
    parts.push(start === prev ? `${start}` : `${start}-${prev}`);
    start = n;
    prev = n;
  }
  return parts.join(', ');
}

export const JOB_TYPE_LABELS = Object.freeze({
  seat_change: 'Seat Change',
  table_break: 'Table Break',
  buyin: 'Buy-In',
  rebuy: 'Rebuy',
  addon: 'Add-On',
  payout: 'Payout',
  chip_race: 'Chip Race',
  custom: 'Custom',
});

export const JOB_TYPE_COLORS = Object.freeze({
  seat_change: '#1054AE',
  table_break: '#1054AE',
  buyin: '#1054AE',
  rebuy: '#1054AE',
  addon: '#1054AE',
  payout: '#1054AE',
  chip_race: '#1054AE',
  custom: '#BDD0E2',
});

export const STATUS_COLORS = Object.freeze({
  queued: '#1054AE',
  printing: '#1054AE',
  printed: '#1054AE',
  voided: '#EF4444',
});

export function formatAge(iso, nowMs) {
  if (!iso || !nowMs) return '';
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '';
  const secs = Math.max(0, Math.floor((nowMs - then) / 1000));
  if (secs < 45) return 'Just Now';
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins} Minute${mins === 1 ? '' : 's'} Ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} Hour${hours === 1 ? '' : 's'} Ago`;
  const days = Math.round(hours / 24);
  return `${days} Day${days === 1 ? '' : 's'} Ago`;
}

export function titleFor(job) {
  if (job?.title) return job.title;
  const type = JOB_TYPE_LABELS[job?.job_type] || 'Receipts';
  const count = Number(job?.receipt_count) || 0;
  return `${type}, ${count.toLocaleString()} Receipt${count === 1 ? '' : 's'}`;
}

export function buildHtmlForAnyJob(job) {
  const receipts = asArray(job?.payload?.receipts);
  const firstKind = receipts[0]?.receipt_kind;
  if (firstKind === 'cash_seat') return buildCashSeatReceiptHtml(receipts[0]);
  if (firstKind === 'member_card') return buildMemberCardBatchHtml(receipts);
  if (firstKind === 'w2g') return buildW2GReceiptHtml(receipts[0]);
  if (firstKind === 'tournament_seat_addon') return buildTournamentSeatAddOnReceiptHtml(receipts[0]);
  if (firstKind === 'bag_and_tag') return buildBagAndTagLabelHtml(receipts[0]);
  if (firstKind === 'bounty_reentry_voucher') return buildBountyReentryVoucherHtml(receipts[0]);
  if (firstKind === 'payout_w2g_slip') return buildPayoutComplianceSlipHtml(receipts[0]);
  if (firstKind === 'satellite_voucher') {
    const r = receipts[0] || {};
    return buildPrintableSatelliteVoucherHtml(
      { id: r.tournament_id, name: r.tournament_name || 'Satellite Qualifier' },
      r,
      { venueName: r.venue_name || 'Club Commander' }
    );
  }
  if (firstKind === 'vault_bag_manifest') {
    const r = receipts[0] || {};
    return buildPrintableVaultBagManifestHtml(
      { id: r.tournament_id, name: r.tournament_name || 'Tournament', flight_label: r.flight_label },
      asArray(r.bagged_entries),
      r.audit || {},
      { venueName: r.venue_name || 'Club Commander', directorName: r.director_name || '' }
    );
  }
  if (firstKind === 'wristband_slip') {
    const r = receipts[0] || {};
    return buildPrintableWristbandSlipHtml(
      { id: r.tournament_id, name: r.tournament_name || 'Championship Event', flight_label: r.flight_label },
      r,
      { venueName: r.venue_name || 'Club Commander' }
    );
  }
  if (firstKind === 'express_payout_pass') {
    const r = receipts[0] || {};
    return buildPrintableExpressPayoutPassHtml(
      { id: r.tournament_id, name: r.tournament_name || 'Tournament' },
      r,
      { venueName: r.venue_name || 'Club Commander' }
    );
  }
  if (firstKind === 'tax_forms_5754') {
    const r = receipts[0] || {};
    return buildPrintableTaxForms5754Html(
      { id: r.tournament_id, name: r.tournament_name || 'Tournament' },
      r.tax_summary || r,
      { venueName: r.venue_name || 'Club Commander', directorName: r.director_name || '' }
    );
  }
  if (firstKind === 'final_table_deal_receipt') {
    const r = receipts[0] || {};
    return buildPrintableFinalTableDealReceiptHtml(
      { id: r.tournament_id, name: r.tournament_name || 'Tournament' },
      r.deal_comparison || r,
      { venueName: r.venue_name || 'Club Commander', directorName: r.director_name || '', dealMethod: r.deal_method || 'icm' }
    );
  }
  if (firstKind === 'fast_track_prereg') {
    const r = receipts[0] || {};
    return buildPrintableFastTrackPreRegTicketHtml(
      { id: r.tournament_id, name: r.tournament_name || 'Tournament', flight_label: r.flight_label },
      r,
      { venueName: r.venue_name || 'Club Commander' }
    );
  }
  if (firstKind === 'annual_win_loss') {
    const r = receipts[0] || {};
    return buildPrintableAnnualWinLossHtml(
      r.statement || r,
      asArray(r.entries),
      { venueName: r.venue_name || 'Club Commander' }
    );
  }
  if (firstKind === 'winner_press_results') {
    const r = receipts[0] || {};
    return buildPrintableWinnerPressResultsHtml(
      {
        id: r.tournament_id,
        name: r.tournament_name || 'Main Event',
        total_entries: r.total_entries,
        prize_pool: r.prize_pool,
      },
      asArray(r.payouts),
      {
        venueName: r.venue_name || 'Club Commander',
        durationMinutes: Number(r.duration_minutes || 0),
        featureMoments: asArray(r.feature_moments),
      }
    );
  }
  if (firstKind === 'test_slip') return buildTestReceiptHtml(receipts[0]);
  if (firstKind === 'cashier_receipt') {
    const copies = job.source === 'reprint' ? receipts.map((receipt) => ({ ...receipt, isReprint: true })) : receipts;
    return buildCashierReceiptHtml(copies, { title: titleFor(job) });
  }
  return buildJobHtml(job);
}
