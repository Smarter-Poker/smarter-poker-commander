/**
 * Floor Print Station — Table Captain 1:1+ Thermal Receipt & Ticket Suite
 * /commander/print-station
 *
 * Watches commander_print_jobs over Supabase Realtime + 15s poll.
 * Features:
 * - Multi-room station routing (inputMode="text" for iPad range typing like 1-12, 20)
 * - Auto Print with bounded attemptedRef pruning and blocked-popup recovery
 * - 80mm Thermal Print Test Receipt diagnostic & Web Audio new-job chime
 * - Quick Print Suite: Cash Game Seat Slip, Member Club Card w/ QR, IRS Form W-2G Receipt
 */
import { isOldPrintJob, stationPrintsJobType } from '../../src/lib/commander/roomPrinter';
import {
  buildMemberCardPrintHtml,
  buildBatchMemberCardsHtml,
  autoPrintMemberCard,
  getMemberCardPrintPrefs,
  hydrateMemberCardPrefsFromSettings,
  getCardPageSizeMicrons,
  getCardCr80PhotoPref,
  resolveEffectiveCardTheme,
} from '../../src/lib/commander/memberCardPrint';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
import Head from 'next/head';
import Link from 'next/link';
import {
  Printer, RefreshCw, Check, X, RotateCcw, AlertTriangle,
  Loader2, Bell, Layers, Zap, ZapOff, Volume2, VolumeX,
  FileText, CreditCard, Armchair, TestTube2, Usb, Monitor, Wifi
} from 'lucide-react';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import { receiptArtwork } from '../../src/lib/commander/receiptBrand';
import { readActiveReceiptVenueBrand } from '../../src/lib/commander/receiptVenueBrand';
import { getPrintJobRole, isManualCashSeatJob, isExpiredPrintClaim, PREPARED_PRINT_COPY } from '../../src/lib/commander/printDeliveryReview';
import { SatinButton, SatinDialog } from '../../src/components/commander/shared/Satin';
import SEOHead from '../../src/components/seo/SEOHead';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
const LoadError = dynamic(() => import('../../src/components/commander/shared/LoadError'), { ssr: false });
import { useCommanderSync } from '../../src/lib/commander/useCommanderSync';
import { playToneSequence } from '../../src/lib/commander/soundEngine';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { getVenueId, getStaffData } from '../../src/lib/commander/clientAuth';
import {
  buildJobHtml,
  receiptLogoHtml,
  buildCashierReceiptHtml,
  buildCalibrationCardHtml,
  buildCalibrationThermalPayload,
  buildThermalReceiptsForJob,
  autoPrintReceipt,
  escapeHtml,
} from '../../src/lib/commander/receiptTemplates';
import {
  buildEscPosReceipt,
  isDirectPrintSupported,
  isDesktopLanPrintingAvailable,
  isDesktopSilentPrintAvailable,
  isSilentAutoPrintEnabled,
  setSilentAutoPrintEnabled,
  connectThermalPrinter,
  discoverBluetoothPrinters,
  connectBluetoothPrinter,
  discoverLanPrinters,
  connectLanPrinter,
  getSavedLanPrinter,
  getSavedSystemPrinter,
  setSavedSystemPrinter,
  getSavedLabelPrinter,
  setSavedLabelPrinter,
  getSavedBrotherQlHost,
  setSavedBrotherQlHost,
  checkBrotherQlRollStatus,
  printBrotherQlViaDesktop,
  listDesktopSystemPrinters,
  probeLocalPrintBridge,
  getLocalPrintBridgeInfo,
  disconnectThermalPrinter,
  tryReconnectThermalPrinter,
  getConnectedPrinterInfo,
  subscribeThermalPrinter,
  printEscPosReceipt,
  recordPrintAudit,
} from '../../src/lib/commander/escposPrinter';
const PageHelp = dynamic(() => import('../../src/components/commander/shared/PageHelp'), { ssr: false });
import useClientNow from '../../src/hooks/useClientNow';
import { apiData, asArray } from '../../src/lib/commander/apiShape';
import useEscapeToClose from '../../src/hooks/useEscapeToClose';
import {
  buildPrintableSatelliteVoucherHtml,
  buildPrintableVaultBagManifestHtml,
  buildPrintableStructureSheetHtml,
  buildPrintableTaxForms5754Html,
  buildPrintableWristbandSlipHtml,
  buildPrintableExpressPayoutPassHtml,
  buildPrintableFinalTableDealReceiptHtml,
  buildPrintableFastTrackPreRegTicketHtml,
  buildPrintableAnnualWinLossHtml,
  buildPrintableWinnerPressResultsHtml,
} from '../../src/lib/commander/printStructureSheet';
import {
  buildTaxComplianceFormsSummary,
  translatePublicTournamentLabel,
} from '../../src/lib/commander/tournamentAnalytics';
import { generateQrSvg } from '../../src/lib/commander/qrSvg';
import { routeThermalPrintJobWithFailover } from '../../src/lib/commander/tournamentOperationsWave6';
import { evaluatePrinterFleetHealth } from '../../src/lib/commander/tournamentOperationsWave8';
import { isReportable } from '../../src/lib/commander/w2gRules';

const PrintStationPosControls = dynamic(
  () => import('../../src/components/commander/print/PrintStationPosControls'),
  { ssr: false }
);
const PrinterHealthBanner = dynamic(
  () => import('../../src/components/commander/print/PrinterHealthBanner'),
  { ssr: false }
);
const PrintStationQrBar = dynamic(
  () => import('../../src/components/commander/print/PrintStationQrBar'),
  { ssr: false }
);

const POLL_INTERVAL = 15000;

/** This browser's own station, so two stations in a room are two. */
function printStationKey() {
  const KEY = 'commander_print_station_key';
  try {
    const saved = localStorage.getItem(KEY);
    if (saved) return saved;
    const made = `station-${crypto.randomUUID()}`;
    localStorage.setItem(KEY, made);
    return made;
  } catch { return 'station'; }
}
const AUTO_PRINT_KEY = 'commander_print_station_autoprint';
const CHIME_KEY = 'commander_print_station_chime';
const STATION_KEY = 'commander_print_station_config';
const DEFAULT_STATION = { name: '', tables: [], jobTypes: [], includeUnrouted: true };

/* ─── 80mm Thermal Table Captain Templates (Pure HTML Builders) ── */

const THERMAL_80MM_CSS = `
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

function safeFormatDate(val, opts = undefined, fallback = '') {
  if (val === null || val === undefined || val === '') return fallback;
  const d = val instanceof Date ? val : new Date(val);
  if (!Number.isFinite(d.getTime())) return fallback;
  return opts ? d.toLocaleDateString('en-US', opts) : d.toLocaleDateString('en-US');
}

function safeFormatTime(val, opts = { hour: 'numeric', minute: '2-digit' }, fallback = '') {
  if (val === null || val === undefined || val === '') return fallback;
  const d = val instanceof Date ? val : new Date(val);
  if (!Number.isFinite(d.getTime())) return fallback;
  return opts ? d.toLocaleTimeString('en-US', opts) : d.toLocaleTimeString('en-US');
}

function safeFormatDateTime(val) {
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

  const body = copies.map(copyLabel => `<div class="slip">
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

  // Legacy fallback only when an explicit safe data/https qrCodeUrl was provided without qr_code/member_number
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

function buildMemberCardBatchHtml(receipts = []) {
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

  const body = ['CLUB / CASINO COPY', 'PLAYER COPY'].map(copyLabel => `<div class="slip">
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

function playNewJobChime() {
  playToneSequence([
    { freq: 659.25, delay: 0, duration: 0.12, type: 'triangle', gain: 0.12 },
    { freq: 987.77, delay: 0.12, duration: 0.26, type: 'triangle', gain: 0.12 },
  ], { force: true });
}

function extractError(json, fallback) {
  if (typeof json?.error === 'string' && json.error.trim()) return json.error;
  if (typeof json?.error?.message === 'string' && json.error.message.trim()) return json.error.message;
  return fallback;
}

function parseTableInput(raw) {
  const out = new Set();
  String(raw || '').split(',').forEach(part => {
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

function formatTableList(tables) {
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

const JOB_TYPE_LABELS = {
  seat_change: 'Seat Change',
  table_break: 'Table Break',
  buyin: 'Buy-In',
  rebuy: 'Rebuy',
  addon: 'Add-On',
  payout: 'Payout',
  chip_race: 'Chip Race',
  custom: 'Custom',
};

const JOB_TYPE_COLORS = {
  seat_change: '#1054AE',
  table_break: '#1054AE',
  buyin: '#1054AE',
  rebuy: '#1054AE',
  addon: '#1054AE',
  payout: '#1054AE',
  chip_race: '#1054AE',
  custom: '#BDD0E2',
};

const STATUS_COLORS = {
  queued: '#1054AE',
  printing: '#1054AE',
  printed: '#1054AE',
  voided: '#EF4444',
};

function formatAge(iso, nowMs) {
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

function titleFor(job) {
  if (job?.title) return job.title;
  const type = JOB_TYPE_LABELS[job?.job_type] || 'Receipts';
  const count = Number(job?.receipt_count) || 0;
  return `${type}, ${count.toLocaleString()} Receipt${count === 1 ? '' : 's'}`;
}

function buildHtmlForAnyJob(job) {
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

export default function PrintStation() {
  useEffect(() => {
    import('../../src/engine/EventBus')
      .then(({ busEmit }) => busEmit.sessionStart('commander-print-station'))
      .catch(() => {});
  }, []);

  const { requestConfirm, ConfirmDialog } = useConfirmAction();
  const [openReviews, setOpenReviews] = useState([]);
  const [reviewJob, setReviewJob] = useState(null);
  const [venueId, setVenueId] = useState(null);
  const [venueName, setVenueName] = useState('');
  const [receiptBrand, setReceiptBrand] = useState(null);
  const [queued, setQueued] = useState([]);
  const [allQueued, setAllQueued] = useState([]);
  const [recent, setRecent] = useState([]);
  const [station, setStation] = useState(DEFAULT_STATION);
  const [stationOpen, setStationOpen] = useState(false);
  const [stationDraft, setStationDraft] = useState({ name: '', tables: '', jobTypes: [], includeUnrouted: true });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [offlineError, setOfflineError] = useState('');
  const loadError = offlineError || '';
  const [tab, setTab] = useState('queue');
  const [toast, setToast] = useState(null);
  const [autoPrint, setAutoPrint] = useState(true);
  const [followMeHold, setFollowMeHold] = useState(false);
  const followMeHoldRef = useRef(false);
  followMeHoldRef.current = followMeHold;
  const [chimeOn, setChimeOn] = useState(true);
  const [popupBlocked, setPopupBlocked] = useState(false);
  const [flash, setFlash] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [nowTick, setNowTick] = useClientNow({ asNumber: true });
  const [directPrintSupported, setDirectPrintSupported] = useState(false);
  const [desktopLanSupported, setDesktopLanSupported] = useState(false);
  const [desktopSilentSupported, setDesktopSilentSupported] = useState(false);
  const [systemPrinters, setSystemPrinters] = useState([]);
  const [selectedSystemPrinter, setSelectedSystemPrinter] = useState('');
  const [selectedLabelPrinter, setSelectedLabelPrinter] = useState('');
  const [brotherQlHost, setBrotherQlHost] = useState('');
  const [brotherRollStatus, setBrotherRollStatus] = useState(null);
  const [checkingBrotherRoll, setCheckingBrotherRoll] = useState(false);
  const [printingTestSticker, setPrintingTestSticker] = useState(false);
  const [thermalConnected, setThermalConnected] = useState(false);
  const [printerInfo, setPrinterInfo] = useState(null);
  const [silentAutoPrint, setSilentAutoPrint] = useState(true);
  const [thermalBusy, setThermalBusy] = useState(false);
  const [lanHost, setLanHost] = useState('');
  const [lanPort, setLanPort] = useState('9100');
  const [lanScanning, setLanScanning] = useState(false);
  const [discoveredLanPrinters, setDiscoveredLanPrinters] = useState([]);
  const [lanScanNote, setLanScanNote] = useState('');

  const wave6RoleRoutes = useMemo(() => {
    const inferRole = (name) => {
      const s = String(name || '').toLowerCase();
      if (s.includes('cage') || s.includes('cashier') || s.includes('payout')) return 'cage';
      if (s.includes('floor') || s.includes('td') || s.includes('bag') || s.includes('label') || s.includes('ql-')) return 'floor';
      return 'registration';
    };
    const livePrinters = [];
    if (thermalConnected && printerInfo) {
      livePrinters.push({
        id: printerInfo.host
          ? `lan-${printerInfo.host}`
          : (printerInfo.queueName ? `bt-${printerInfo.queueName}` : (printerInfo.name || 'thermal-primary')),
        name: printerInfo.name || (printerInfo.host ? `LAN ${printerInfo.host}` : (printerInfo.queueName || 'Thermal Printer')),
        role: inferRole(printerInfo.name || station?.name),
        online: true,
        paper_out: false,
        paper_low: false,
        protocol: printerInfo.protocol || 'escpos',
      });
    }
    for (const p of asArray(discoveredLanPrinters)) {
      const host = p?.host || p?.ip || '';
      const id = host ? `lan-${host}` : String(p?.id || p?.name || '');
      if (!id || livePrinters.some((x) => x.id === id)) continue;
      livePrinters.push({
        id,
        name: p?.name || (host ? `LAN ${host}` : 'LAN Thermal'),
        role: inferRole(p?.role || p?.name),
        online: p?.online !== false,
        paper_out: Boolean(p?.paper_out),
        paper_low: Boolean(p?.paper_low),
        protocol: p?.protocol || 'escpos',
      });
    }
    for (const p of asArray(systemPrinters)) {
      const pname = typeof p === 'string' ? p : (p?.name || p?.displayName || '');
      if (!pname || livePrinters.some((x) => x.name === pname)) continue;
      const isLabel = Boolean(selectedLabelPrinter && pname === selectedLabelPrinter);
      livePrinters.push({
        id: `sys-${pname}`,
        name: pname,
        role: isLabel ? 'floor' : inferRole(p?.role || pname),
        online: typeof p === 'object' ? p?.online !== false : true,
        paper_out: typeof p === 'object' ? Boolean(p?.paper_out) : false,
        paper_low: typeof p === 'object' ? Boolean(p?.paper_low) : false,
        protocol: 'system_spooler',
      });
    }
    if (selectedSystemPrinter && !livePrinters.some((x) => x.name === selectedSystemPrinter)) {
      livePrinters.push({
        id: `sys-${selectedSystemPrinter}`,
        name: selectedSystemPrinter,
        role: inferRole(selectedSystemPrinter),
        online: true,
        paper_out: false,
        paper_low: false,
        protocol: 'system_spooler',
      });
    }
    return [
      { key: 'registration', label: 'Registration', route: routeThermalPrintJobWithFailover({ jobType: 'seat_card', printers: livePrinters }) },
      { key: 'cage', label: 'Cage', route: routeThermalPrintJobWithFailover({ jobType: 'payout_slip', printers: livePrinters }) },
      { key: 'floor', label: 'Floor', route: routeThermalPrintJobWithFailover({ jobType: 'bag_and_tag', printers: livePrinters }) },
    ];
  }, [thermalConnected, printerInfo, discoveredLanPrinters, systemPrinters, selectedSystemPrinter, selectedLabelPrinter, station?.name]);

  const wave8PrinterFleet = useMemo(() => {
    const rolePrinters = wave6RoleRoutes.map(({ key, label, route }) => {
      const resolvedName = route?.printer_name || `${label} Printer`;
      const isBrowserFallback = /browser|unassigned|none/i.test(resolvedName) && !thermalConnected && !selectedSystemPrinter;
      const isPaperOut = key === 'floor' && Boolean(
        brotherRollStatus?.paper_out
        || (brotherRollStatus && brotherRollStatus.ok === false)
        || brotherRollStatus?.is62mm === false
      );
      const isCoverOpen = key === 'floor' && Boolean(brotherRollStatus?.cover_open);
      return {
        id: `role-${key}`,
        name: resolvedName,
        role: key,
        status: isBrowserFallback ? 'offline' : 'online',
        paper_out: isPaperOut,
        cover_open: isCoverOpen,
      };
    });
    const queuedForFleet = asArray(queued).map((job, idx) => ({
      job_id: job?.id || `q-${idx + 1}`,
      role: job?.job_type === 'payout' ? 'cage' : (job?.job_type === 'table_break' || job?.job_type === 'chip_race' ? 'floor' : 'registration'),
    }));
    return evaluatePrinterFleetHealth(rolePrinters, queuedForFleet);
  }, [wave6RoleRoutes, thermalConnected, selectedSystemPrinter, brotherRollStatus, queued]);

  const [replayingFleetQueue, setReplayingFleetQueue] = useState(false);

  // Quick-Print Table Captain Suite modals
  const [quickModal, setQuickModal] = useState(null); // 'cash_seat' | 'member_card' | 'w2g' | 'tournament_seat_addon' | 'bag_and_tag' | 'bounty_reentry_voucher' | 'payout_w2g_slip' | 'satellite_voucher' | 'vault_bag_manifest'
  // Escape closes the open quick-print dialog (QA wave 2 A18).
  useEscapeToClose([[quickModal, () => setQuickModal(null)]]);
  const [cashForm, setCashForm] = useState({ player_name: '', game_type: 'NLH', stakes: '$1/$2', table_number: '1', seat_number: '1', from_table: '', buyin_amount: '' });
  const [seatAddonForm, setSeatAddonForm] = useState({ tournament_name: 'Main Event', flight_label: 'Day 1A', player_name: '', table_number: '1', seat_number: '1', buyin_amount: '300', buyin_fee: '40', dealer_addon_cost: '20', dealer_addon_chips: '5000', starting_chips: '25000' });
  const [bagTagForm, setBagTagForm] = useState({ tournament_name: 'Championship Main Event', flight_label: 'Day 1A', player_name: '', exact_chips: '145000', day2_table: '4', day2_seat: '7', bag_number: '', resume_time: 'Sunday 12:00 PM' });
  const [voucherForm, setVoucherForm] = useState({ tournament_name: 'Bounty Hunter', voucher_type: 'bounty', player_name: '', table_number: '2', seat_number: '5', amount: '100', quantity: '1' });
  const [payoutSlipForm, setPayoutSlipForm] = useState({ tournament_name: 'Main Event', player_name: '', finish_position: '1', gross_payout: '6500', buyin_amount: '500', federal_withheld: '0' });
  const [satVoucherForm, setSatVoucherForm] = useState({ tournament_name: 'Mega Satellite', target_event_name: 'Championship Main Event', player_name: '', finish_position: '1', seat_value: '1100', odd_chip_cash: '0', voucher_code: '', expiration_label: 'End Of Series' });
  const [vaultManifestForm, setVaultManifestForm] = useState({ tournament_name: 'Championship Main Event', flight_label: 'Day 1A', director_name: '', expected_chips: '', bags_text: '' });
  const [wristbandForm, setWristbandForm] = useState({ tournament_name: 'Festival Main Event', flight_label: 'Day 1A', player_name: '', table_number: '1', seat_number: '4', starting_chips: '30000', wristband_code: '' });
  const [expressPassForm, setExpressPassForm] = useState({ tournament_name: 'Main Event', player_name: '', finish_position: '9', gross_payout: '1850', buyin_amount: '400', pass_code: '' });
  const [tax5754Form, setTax5754Form] = useState({ tournament_name: 'Championship Main Event', director_name: '', gross_payout: '18000', buyin_cost: '1000', recipients_text: '' });
  const [structurePrintLang, setStructurePrintLang] = useState('en');
  const [structurePrintForm, setStructurePrintForm] = useState({ tournament_name: 'Evening Deepstack Championship', buyin_amount: '300', buyin_fee: '50', starting_chips: '25000', late_registration_levels: '8', expected_entries: '60' });
  const [ftDealForm, setFtDealForm] = useState({ tournament_name: 'Championship Main Event', director_name: '', deal_method: 'icm', left_to_play_pct: '10', remaining_payouts: '25000, 15000, 10000', players_text: '' });
  const [preRegTicketForm, setPreRegTicketForm] = useState({ tournament_name: 'Championship Main Event', flight_label: 'Day 1A', player_name: '', buyin_amount: '500', waiver_accepted: true, waiver_version: 'TDA-2026-V1' });
  const [winLossForm, setWinLossForm] = useState({ player_name: '', tax_year: String(new Date().getFullYear()), entries_text: '' });
  const [winnerPressForm, setWinnerPressForm] = useState({ tournament_name: 'Championship Main Event', total_entries: '148', prize_pool: '74000', duration_minutes: '485', payouts_text: '' });
  const [membersList, setMembersList] = useState([]);
  const [memberSearch, setMemberSearch] = useState('');
  const [taxEvents, setTaxEvents] = useState([]);
  const [stationTournaments, setStationTournaments] = useState([]);
  const [selectedStationTournamentId, setSelectedStationTournamentId] = useState('');
  const [quickLoading, setQuickLoading] = useState(false);

  const attemptedRef = useRef(new Set());
  const autoBusyRef = useRef(false);
  const seenRef = useRef(new Set());
  const seededRef = useRef(false);
  const autoPrintRef = useRef(true);
  const chimeOnRef = useRef(true);
  const popupBlockedRef = useRef(false);
  const mountedRef = useRef(true);
  const stationRef = useRef(DEFAULT_STATION);
  const silentAutoPrintRef = useRef(true);
  const thermalConnectedRef = useRef(false);

  useEffect(() => { stationRef.current = station; }, [station]);
  useEffect(() => { autoPrintRef.current = autoPrint; }, [autoPrint]);
  useEffect(() => { chimeOnRef.current = chimeOn; }, [chimeOn]);
  useEffect(() => { popupBlockedRef.current = popupBlocked; }, [popupBlocked]);
  useEffect(() => { silentAutoPrintRef.current = silentAutoPrint; }, [silentAutoPrint]);
  useEffect(() => { thermalConnectedRef.current = thermalConnected; }, [thermalConnected]);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // Load live/scheduled venue tournaments for Bilingual Structure & Fast-Track Pre-Reg modals
  useEffect(() => {
    if (!venueId) return undefined;
    if (quickModal !== 'bilingual_structure' && quickModal !== 'fast_track_prereg') return undefined;
    const ctrl = new AbortController();
    commanderFetch(`/api/commander/tournaments?venue_id=${encodeURIComponent(venueId)}`, { signal: ctrl.signal })
      .then((r) => r.json().catch(() => null))
      .then((json) => {
        if (ctrl.signal.aborted || !json) return;
        const payload = apiData(json);
        const list = asArray(payload.tournaments?.length ? payload.tournaments : payload);
        setStationTournaments(list);
        if (list.length > 0) {
          const preferred = list.find((t) => ['running', 'registering', 'registration', 'break', 'paused', 'final_table'].includes(String(t?.status || '').toLowerCase()))
            || list.find((t) => Array.isArray(t?.blind_structure) && t.blind_structure.length > 0)
            || list[0];
          if (preferred?.id && !selectedStationTournamentId) {
            setSelectedStationTournamentId(String(preferred.id));
            setStructurePrintForm((prev) => ({
              ...prev,
              tournament_name: preferred.name || prev.tournament_name,
              buyin_amount: preferred.buyin_amount != null ? String(preferred.buyin_amount) : prev.buyin_amount,
              buyin_fee: preferred.buyin_fee != null ? String(preferred.buyin_fee) : prev.buyin_fee,
              starting_chips: preferred.starting_chips != null ? String(preferred.starting_chips) : prev.starting_chips,
              late_registration_levels: preferred.late_registration_levels != null ? String(preferred.late_registration_levels) : prev.late_registration_levels,
            }));
            setPreRegTicketForm((prev) => ({
              ...prev,
              tournament_name: preferred.name || prev.tournament_name,
              flight_label: preferred.flight_label || preferred.settings?.flight_label || prev.flight_label,
              buyin_amount: preferred.buyin_amount != null ? String(preferred.buyin_amount) : prev.buyin_amount,
            }));
          }
        }
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [venueId, quickModal]);

  // Mount: venue + preferences + station config + silent printer auto-reconnect
  useEffect(() => {
    setDirectPrintSupported(isDirectPrintSupported());
    setDesktopLanSupported(isDesktopLanPrintingAvailable());
    const hasSilentDesktop = isDesktopSilentPrintAvailable();
    setDesktopSilentSupported(hasSilentDesktop);
    setSelectedSystemPrinter(getSavedSystemPrinter());
    setSelectedLabelPrinter(getSavedLabelPrinter());
    setBrotherQlHost(getSavedBrotherQlHost());
    if (hasSilentDesktop) {
      listDesktopSystemPrinters().then((res) => {
        if (mountedRef.current && Array.isArray(res?.printers)) {
          setSystemPrinters(res.printers);
        }
      }).catch(() => {});
    } else {
      // In a regular web browser, detect Club Commander Desktop's localhost companion bridge (127.0.0.1:18100).
      probeLocalPrintBridge().then((probeRes) => {
        if (!mountedRef.current || !probeRes?.available) return;
        setDirectPrintSupported(true);
        setDesktopLanSupported(true);
        const silentNow = isDesktopSilentPrintAvailable();
        setDesktopSilentSupported(silentNow);
        if (silentNow) {
          listDesktopSystemPrinters().then((res) => {
            if (mountedRef.current && Array.isArray(res?.printers)) {
              setSystemPrinters(res.printers);
            }
          }).catch(() => {});
        }
      }).catch(() => {});
    }
    const savedLan = getSavedLanPrinter();
    if (savedLan?.host) {
      setLanHost(savedLan.host);
      setLanPort(String(savedLan.port || 9100));
    }
    const silentPref = isSilentAutoPrintEnabled();
    silentAutoPrintRef.current = silentPref;
    setSilentAutoPrint(silentPref);
    const initialInfo = getConnectedPrinterInfo();
    setPrinterInfo(initialInfo);
    setThermalConnected(Boolean(initialInfo?.connected));
    thermalConnectedRef.current = Boolean(initialInfo?.connected);

    const unsubscribe = subscribeThermalPrinter((info) => {
      if (!mountedRef.current) return;
      setPrinterInfo(info);
      setThermalConnected(Boolean(info?.connected));
      thermalConnectedRef.current = Boolean(info?.connected);
      if (info?.transport === 'lan' && info?.host) {
        setLanHost(info.host);
        setLanPort(String(info.port || 9100));
      }
    });

    tryReconnectThermalPrinter().then((res) => {
      if (!mountedRef.current) return;
      if (res?.connected) {
        setThermalConnected(true);
        thermalConnectedRef.current = true;
        setPrinterInfo(res.printer || getConnectedPrinterInfo());
      }
    }).catch(() => {});

    try {
      const s = getStaffData();
      setVenueId(s?.venue_id || getVenueId());
      if (s?.venue_name) setVenueName(s.venue_name);
    } catch { /* ignore */ }
    try {
      const savedAuto = localStorage.getItem(AUTO_PRINT_KEY);
      const nextAuto = savedAuto !== 'off';
      autoPrintRef.current = nextAuto;
      setAutoPrint(nextAuto);
      const savedFollowMe = localStorage.getItem('commander_print_station_follow_me_v1') === '1';
      followMeHoldRef.current = savedFollowMe;
      setFollowMeHold(savedFollowMe);
      const savedChime = localStorage.getItem(CHIME_KEY);
      if (savedChime === 'off') setChimeOn(false);
    } catch { /* ignore */ }
    try {
      const raw = localStorage.getItem(STATION_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        const loaded = {
          name: typeof parsed?.name === 'string' ? parsed.name.slice(0, 60) : '',
          tables: Array.isArray(parsed?.tables)
            ? parsed.tables.map(Number).filter(n => Number.isFinite(n) && n > 0)
            : [],
          jobTypes: Array.isArray(parsed?.jobTypes)
            ? parsed.jobTypes.filter(t => Object.keys(JOB_TYPE_LABELS).includes(t))
            : [],
          includeUnrouted: parsed?.includeUnrouted !== false,
        };
        stationRef.current = loaded;
        setStation(loaded);
        setStationDraft({
          name: loaded.name,
          tables: formatTableList(loaded.tables),
          jobTypes: loaded.jobTypes,
          includeUnrouted: loaded.includeUnrouted,
        });
      }
    } catch { /* ignore */ }

    return () => { unsubscribe(); };
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 8000);
    return () => clearTimeout(t);
  }, [flash]);

  useEffect(() => {
    const t = setInterval(() => setNowTick(Date.now()), 30000);
    return () => clearInterval(t);
  }, [setNowTick]);

  // Wake lock
  useEffect(() => {
    let wakeLock = null;
    const request = async () => {
      try {
        if (typeof navigator !== 'undefined' && 'wakeLock' in navigator) {
          wakeLock = await navigator.wakeLock.request('screen');
        }
      } catch { /* ignore */ }
    };
    request();
    const onVisible = () => { if (document.visibilityState === 'visible') request(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      if (wakeLock) wakeLock.release().catch(() => {});
    };
  }, []);

  /* ─── Load Queue ───────────────────────────────────────────── */
  const fetchJobs = useCallback(async (signal) => {
    const isAbortSignal = signal && typeof signal === 'object' && 'aborted' in signal;
    const opts = isAbortSignal ? { signal } : {};
    const s = stationRef.current;
    const filterActive = s.tables.length > 0 || s.jobTypes.length > 0;

    // The key and Auto-Print tell the room whether its printer is on (roomPrinterStatus.js).
    const stationParams = new URLSearchParams({ status: 'queued', limit: '100', station_key: printStationKey(), auto_print: autoPrintRef.current && !popupBlockedRef.current ? '1' : '0' });
    if (s.name) stationParams.set('station', s.name);
    if (s.tables.length > 0) {
      stationParams.set('table_numbers', s.tables.join(','));
      stationParams.set('include_unrouted', s.includeUnrouted ? '1' : '0');
    }
    if (s.jobTypes.length > 0) stationParams.set('job_types', s.jobTypes.join(','));

    try {
      const [queuedRes, allRes, everythingRes] = await Promise.all([
        commanderFetch(`/api/commander/print-jobs?${stationParams.toString()}`, opts),
        commanderFetch('/api/commander/print-jobs?limit=40&fields=summary', opts),
        filterActive
          ? commanderFetch('/api/commander/print-jobs?status=queued&limit=100&fields=summary', opts)
          : Promise.resolve(null),
      ]);

      const queuedJson = await queuedRes.json().catch(() => null);
      const allJson = await allRes.json().catch(() => null);
      const everythingJson = everythingRes ? await everythingRes.json().catch(() => null) : null;

      if (!queuedRes.ok || !queuedJson) {
        const msg = extractError(queuedJson, `Print Queue Offline (HTTP ${queuedRes.status})`);
        setOfflineError(msg);
      } else if (!queuedJson.success) {
        const msg = extractError(queuedJson, 'Could Not Read The Print Queue.');
        setOfflineError(msg);
        setToast({ type: 'error', text: msg });
      } else {
        setOfflineError('');
        const jobs = asArray(apiData(queuedJson).jobs);
        setQueued(jobs);
        if (!filterActive) setAllQueued(jobs);

        // Prune attemptedRef so multi-day sessions never grow unboundedly
        if (attemptedRef.current.size > 200) {
          const liveIds = new Set(jobs.map(j => j.id));
          attemptedRef.current = new Set([...attemptedRef.current].filter(id => liveIds.has(id)));
        }

        if (!seededRef.current) {
          jobs.forEach(j => seenRef.current.add(j.id));
          seededRef.current = true;
        } else {
          const fresh = jobs.filter(j => !seenRef.current.has(j.id));
          fresh.forEach(j => seenRef.current.add(j.id));
          if (fresh.length > 0) {
            setFlash({
              count: fresh.reduce((sum, j) => sum + (Number(j.receipt_count) || 0), 0),
              label: titleFor(fresh[0]),
            });
            if (chimeOnRef.current) playNewJobChime();
            import('../../src/engine/EventBus').then((m) => m.busEmit.screenShake('light')).catch(() => {});
          }
        }
      }

      if (everythingJson?.success) {
        setAllQueued(asArray(apiData(everythingJson).jobs));
      }

      if (allJson?.success) {
        const jobs = asArray(apiData(allJson).jobs);
        setRecent(jobs.filter(j => j.status !== 'queued'));
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        console.warn('[print-station] fetch failed:', err?.message || err);
        setOfflineError('Network Error Reading Print Queue - Retrying Automatically');
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetchJobs(controller.signal);
    const poll = setInterval(() => fetchJobs(controller.signal), POLL_INTERVAL);
    return () => { controller.abort(); clearInterval(poll); };
  }, [fetchJobs]);

  useCommanderSync(venueId, () => fetchJobs(), { entities: ['print_jobs', 'tables'] });

  // Supabase Realtime (lazy-loaded via shared publishable-key client)
  useEffect(() => {
    if (!venueId) return undefined;
    let disposed = false;
    let reconnects = 0;
    const MAX_RECONNECT = 3;
    let currentChannel = null;
    let reconnectTimer = null;
    let sbClient = null;

    function connectChannel(sb) {
      if (disposed || !sb || typeof sb.channel !== 'function') return;
      if (currentChannel) {
        try { sb.removeChannel(currentChannel); } catch { /* ignore */ }
      }
      const channel = sb
        .channel(`print-station-${venueId}-${Date.now()}`)
        .on('postgres_changes', {
          event: '*',
          schema: 'public',
          table: 'commander_print_jobs',
          filter: `venue_id=eq.${venueId}`,
        }, () => fetchJobs())
        .subscribe((status) => {
          if (disposed) return;
          if (status === 'SUBSCRIBED') {
            reconnects = 0;
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            if (reconnects < MAX_RECONNECT) {
              reconnects++;
              reconnectTimer = setTimeout(() => connectChannel(sb), 3000 * reconnects);
            }
          }
        });
      currentChannel = channel;
    }

    import('../../src/lib/supabase')
      .then((mod) => {
        if (disposed) return;
        const sb = mod?.supabase || mod?.default || null;
        if (!sb) return;
        sbClient = sb;
        connectChannel(sb);
      })
      .catch(() => { /* poll fallback remains active */ });

    return () => {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (currentChannel && sbClient && typeof sbClient.removeChannel === 'function') {
        try { sbClient.removeChannel(currentChannel); } catch { /* ignore */ }
      }
    };
  }, [venueId, fetchJobs]);

  /* ─── Job State Transitions ────────────────────────────────── */
  const act = useCallback(async (jobId, action, extra = {}) => {
    try {
      const res = await commanderFetch(`/api/commander/print-jobs/${jobId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...extra }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        return { ok: false, message: extractError(json, 'Print Queue Action Failed.') };
      }
      return { ok: true, job: apiData(json).job || null };
    } catch {
      return { ok: false, message: 'Print Queue Action Failed. Check The Network.' };
    }
  }, []);

  const withReceipts = useCallback(async (job) => {
    const needsTickets = job?.source === 'auto_break' && job.job_type === 'table_break';
    if (!needsTickets && Array.isArray(job?.payload?.receipts) && job.payload.receipts.length > 0) return job;
    try {
      const res = await commanderFetch(`/api/commander/print-jobs/${job.id}`, {});
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success && apiData(json).job) return apiData(json).job;
    } catch { /* ignore */ }
    return job;
  }, []);

  useEffect(() => {
    if (!venueId) return undefined;
    let current = true;
    readActiveReceiptVenueBrand(venueId).then((brand) => {
      if (current && (brand.venueLogoUrl || brand.venueName)) {
        setReceiptBrand({ venueId, logoUrl: brand.venueLogoUrl || '' });
        if (brand.venueName) setVenueName(brand.venueName);
      }
    });
    return () => { current = false; };
  }, [venueId]);

  const printJob = useCallback(async (jobArg, { silent = false, isReprint = false } = {}) => {
    const loaded = await withReceipts(jobArg);
    if (silent && isManualCashSeatJob(loaded)) return 'manual';
    const loadedReceipts = loaded?.payload?.receipts;
    const isStationVenue = String(loaded?.venue_id) === String(venueId);
    let stationLogo = isStationVenue && receiptBrand?.venueId === venueId ? receiptBrand?.logoUrl : '';
    let stationVenueName = venueName;
    if (isStationVenue && receiptBrand?.venueId !== venueId && Array.isArray(loadedReceipts) &&
        loadedReceipts.some((receipt) => !receipt.venueLogoUrl && !receipt.venue_logo_url)) {
      const brand = await readActiveReceiptVenueBrand(loaded.venue_id);
      stationLogo = brand.venueLogoUrl || '';
      stationVenueName = brand.venueName || venueName;
    }
    const job = Array.isArray(loadedReceipts) ? {
      ...loaded,
      payload: {
        ...loaded.payload,
        receipts: loadedReceipts.map((receipt) => ({
          ...receipt,
          venue_name: receipt.venue_name || receipt.venueName || stationVenueName,
          venue_logo_url: receiptArtwork(stationLogo || receipt.venue_logo_url || receipt.venueLogoUrl, stationVenueName, loaded.venue_id),
          venueLogoUrl: receiptArtwork(stationLogo || receipt.venueLogoUrl || receipt.venue_logo_url, stationVenueName, loaded.venue_id),
        })),
      },
    } : loaded;
    const html = buildHtmlForAnyJob(job);
    if (!html) {
      if (!silent) setToast({ type: 'error', text: 'This Job Has No Receipts To Print.' });
      return false;
    }

    let status = job.status;
    let claimedAt = null;
    if (status === 'printing') {
      setToast({ type: 'error', text: job.error || 'This Job Is Already Claimed.' });
      return false;
    }
    if (status === 'queued') {
      const claim = await act(job.id, 'claim');
      if (!claim.ok) {
        if (!silent) setToast({ type: 'error', text: claim.message });
        await fetchJobs();
        return false;
      }
      status = 'printing';
      claimedAt = claim.job?.claimed_at ?? null;
    }

    const receipts = asArray(job?.payload?.receipts);
    const firstReceipt = receipts[0] || {};
    const firstKind = firstReceipt?.receipt_kind || job?.job_type || 'receipt';
    const prepared = firstKind === PREPARED_PRINT_COPY;
    const effectiveReprint = isReprint || job?.source === 'reprint';
    const payoutDue = Boolean(job.payload?.tournament_bust_payout);
    const role = getPrintJobRole(job);
    const receiptKind = firstKind === 'cashier_receipt'
      ? 'cashier'
      : (job?.job_type === 'buyin' ? 'buyin' : firstKind);
    const thermalReceipts = silentAutoPrintRef.current
      ? buildThermalReceiptsForJob(job, {
          venueName: venueName || 'Club Commander Poker Room',
          isReprint: effectiveReprint,
          disableDualCopy: true,
        })
      : [];

    const isMemberCardJob = firstKind === 'member_card';
    const cardFormat = isMemberCardJob
      ? (String(firstReceipt?.card_format || firstReceipt?.format || '80mm').trim().toLowerCase() === 'cr80' ? 'cr80' : '80mm')
      : null;

    let printRes = null;
    if (isMemberCardJob && cardFormat !== 'cr80' && silentAutoPrintRef.current) {
      const brotherHost = getSavedBrotherQlHost();
      if (brotherHost) {
        const cardReceipts = (Array.isArray(job?.receipts) ? job.receipts : [firstReceipt]).filter(Boolean);
        let allPrinted = cardReceipts.length > 0;
        let lastRes = null;
        for (const r of cardReceipts) {
          const qrVal = String(r.qr_code || r.member_number || '').trim();
          if (!qrVal) continue;
          const rTheme = resolveEffectiveCardTheme(r, r.card_theme || r.cardTheme || getMemberCardPrintPrefs().theme || 'light');
          const bRes = await printBrotherQlViaDesktop({
            host: brotherHost,
            port: 9100,
            memberName: r.member_name || `${r.first_name || ''} ${r.last_name || ''}`.trim() || 'Member',
            clubName: r.venue_name || r.venueName || venueName || 'Club Commander',
            tier: String(r.membership_tier || 'Member').replace(/_/g, ' ').toUpperCase(),
            memberNumber: String(r.member_number || qrVal).trim(),
            qrCode: qrVal,
            theme: rTheme,
            density: r.card_density || r.density || getMemberCardPrintPrefs().density || 'crisp',
            copies: Number(r.copies) >= 1 ? Number(r.copies) : 1,
          });
          lastRes = bRes;
          if (!bRes?.printed) {
            allPrinted = false;
            break;
          }
        }
        if (allPrinted && lastRes?.printed) {
          printRes = lastRes;
        }
      }
    }

    if (!printRes) {
      printRes = await autoPrintReceipt({
        html,
        thermalReceipts,
        title: titleFor(job),
        role,
        receiptKind,
        playerName: firstReceipt.player_name || firstReceipt.playerName || firstReceipt.member_name || '',
        isReprint: effectiveReprint,
        isRemoteQueue: true,
        deferCopyReview: true,
        openDrawer: payoutDue || firstKind === 'w2g' || prepared ? false : undefined,
        disableDualCopy: true,
        dedupeKey: !isReprint && job?.id ? `job:${job.id}` : '',
        ...(isMemberCardJob
          ? {
              preferLabelPrinter: cardFormat !== 'cr80',
              avoidThermalReceipt: cardFormat === 'cr80',
              pageSizeMicrons: getCardPageSizeMicrons(cardFormat),
              copies: 1,
            }
          : {}),
      });
    }

    const printed = Boolean(printRes?.printed);
    if (printed && printRes.method === 'direct') {
      setThermalConnected(true);
      if (printRes.printer) setPrinterInfo({ ...printRes.printer, connected: true });
    }
    if (!printed) {
      if (printRes?.method === 'review') {
        const result = await act(job.id, 'review', {
          copy_count: printRes.copies?.length,
          claimed_at: claimedAt,
          sent: printRes.sent,
          uncertain: printRes.uncertain,
        });
        if (result.ok && result.job?.payload?.print_delivery_review) setReviewJob(result.job);
        setToast({ type: 'error', text: result.ok ? printRes.error : `${printRes.error} ${result.message || ''}`.trim() });
        await fetchJobs();
        return false;
      }
      setPopupBlocked(true);
      await act(job.id, 'requeue', { error: 'Popup Blocked On The Print Station', no_copies_sent: true, claimed_at: claimedAt });
      setToast({ type: 'error', text: 'Popup Blocked. The Job Was Put Back In The Queue.' });
      await fetchJobs();
      return false;
    }

    if (status === 'printing') {
      const done = await act(job.id, 'printed', { claimed_at: claimedAt });
      if (!done.ok && !silent) setToast({ type: 'error', text: done.message });
    }

    await fetchJobs();
    return true;
  }, [act, fetchJobs, withReceipts, venueName, receiptBrand, venueId]);

  // Auto Print
  useEffect(() => {
    if (!autoPrint || popupBlocked) return;
    if (queued.length === 0) return;
    if (autoBusyRef.current) return;

    autoBusyRef.current = true;
    (async () => {
      const ordered = [...queued].sort(
        (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
      );
      for (const job of ordered) {
        if (!mountedRef.current || popupBlockedRef.current || !autoPrintRef.current) break;
        const jobTypeLower = String(job?.job_type || '').toLowerCase();
        const receipts = Array.isArray(job?.payload?.receipts) ? job.payload.receipts : [];
        const isSensitive = ['payout', 'w2g', 'tax', 'jackpot'].includes(jobTypeLower)
          || receipts.some((r) => ['w2g', 'payout_w2g_slip', 'tax_forms_5754', 'express_payout_pass', 'payout'].includes(String(r?.receipt_kind || '').toLowerCase()));
        if (followMeHoldRef.current && isSensitive) {
          continue;
        }
        if (isOldPrintJob(job)) continue;
        if (attemptedRef.current.has(job.id)) continue;
        attemptedRef.current.add(job.id);
        // One job that fails must not stop the ones behind it. A throw here
        // used to leave autoBusyRef set, so nothing printed by itself again
        // until the page was reloaded, with nothing on the screen (2026-12-24).
        let ok;
        try {
          ok = await printJob(job, { silent: true });
        } catch (err) {
          console.error('[print-station] automatic print failed', job.id, err?.message || err);
          if (mountedRef.current) {
            setToast({ type: 'error', text: `Automatic Print Failed For ${job.title || 'A Print Job'}. Print It From The Queue` });
          }
          continue;
        }
        if (ok === 'manual') continue;
        if (!ok) break;
        await new Promise(resolve => setTimeout(resolve, 900));
      }
    })().finally(() => { autoBusyRef.current = false; });
  }, [autoPrint, followMeHold, popupBlocked, queued, printJob]);

  const toggleAutoPrint = () => {
    const next = !autoPrint;
    setAutoPrint(next);
    try { localStorage.setItem(AUTO_PRINT_KEY, next ? 'on' : 'off'); } catch { /* ignore */ }
    if (next) {
      attemptedRef.current = new Set();
      setPopupBlocked(false);
    }
  };

  const toggleChime = () => {
    const next = !chimeOn;
    setChimeOn(next);
    try { localStorage.setItem(CHIME_KEY, next ? 'on' : 'off'); } catch { /* ignore */ }
    if (next) playNewJobChime();
  };

  const resumeAfterPopupFix = () => {
    setPopupBlocked(false);
    attemptedRef.current = new Set();
    setToast({ type: 'success', text: 'Auto Print Resumed.' });
  };

  const fetchOpenReviews = useCallback(async (signal) => {
    try {
      const res = await commanderFetch('/api/commander/print-jobs?needs_review=1&limit=200&fields=summary', { signal });
      const json = await res.json();
      if (res.ok && json?.success) setOpenReviews(asArray(apiData(json).jobs));
      else setToast({ type: 'error', text: 'Could Not Load Open Print Reviews.' });
    } catch (error) {
      if (error?.name !== 'AbortError') setToast({ type: 'error', text: 'Could Not Load Open Print Reviews.' });
    }
  }, []);

  useEffect(() => {
    if (tab !== 'review') return undefined;
    const controller = new AbortController();
    fetchOpenReviews(controller.signal);
    return () => controller.abort();
  }, [tab, fetchOpenReviews]);

  const viewCopyReview = async (job) => {
    let loaded = await withReceipts(job);
    if (!loaded?.payload?.print_delivery_review && isExpiredPrintClaim(loaded)) {
      if (!await requestConfirm({
        title: 'Review Unconfirmed Print Job',
        message: 'Check That The Original Station Has Stopped Sending This Job. Then Check Which Copies Came Out.',
        confirmLabel: 'Review Copies',
      })) return;
      const result = await act(job.id, 'review', { claim_expired: true, claimed_at: loaded.claimed_at ?? null });
      if (result.ok) loaded = result.job;
    }
    if (!loaded?.payload?.print_delivery_review) {
      setToast({ type: 'error', text: 'No Saved Copy Review For This Job.' });
      return;
    }
    setReviewJob(loaded);
  };

  const recoverCopy = async (index, delivery, found = false) => {
    if (!reviewJob || busyId) return;
    const jobId = reviewJob.id;
    setBusyId(`${jobId}-recover-copy`);
    try {
      if (delivery === 'unknown' && !await requestConfirm({
        title: found ? 'Confirm Copy Found' : 'Confirm Missing Copy',
        message: found ? 'Only Confirm If You Have This Copy On Paper.' : 'Check The Printer. Continue Only If This Copy Did Not Print.',
        confirmLabel: found ? 'Confirm Copy Found' : 'Queue Missing Copy',
      })) return;
      const result = await act(jobId, 'recover_copy', { copy_index: index, confirmed_missing: delivery === 'unknown' && !found, copy_found: found });
      if (result.ok && result.job?.status === 'queued' && !autoPrintRef.current) {
        await printJob(result.job);
      }
      setToast({
        type: result.ok ? 'success' : 'error',
        text: result.ok ? (found ? 'Copy Confirmed On Paper.' : 'Recovery Copy Recorded In Print Queue.') : result.message,
      });
      await Promise.all([fetchJobs(), viewCopyReview({ id: jobId })]);
    } finally {
      setBusyId(null);
    }
  };

  const runAction = async (job, action) => {
    setBusyId(`${job.id}-${action}`);
    try {
      if (action === 'print') {
        await printJob(job);
        return;
      }
      const result = await act(job.id, action, { claimed_at: job.claimed_at ?? null });
      if (result.ok) {
        if (['printed', 'void', 'void_stale_payout'].includes(action)) {
          setReviewJob((previous) => previous?.id === job.id ? null : previous);
          setOpenReviews((previous) => previous.filter((item) => item.id !== job.id));
        }
        // When autoPrint is OFF and staff clicks Reprint, print immediately so paper comes out on tap!
        if (action === 'reprint' && !autoPrintRef.current && result.job) {
          const ok = await printJob(result.job, { isReprint: true });
          if (ok) {
            setToast({ type: 'success', text: 'Reprint Sent To Printer.' });
          } else {
            setTab('queue');
          }
          return;
        }
        const msg = {
          printed: 'Marked As Printed.',
          void: 'Job Voided.',
          void_stale_payout: 'Outdated Payout Slip Closed.',
          reprint: 'Reprint Queued.',
          requeue: 'Job Put Back In The Queue.',
        }[action] || 'Done.';
        setToast({ type: 'success', text: msg });
      } else {
        setToast({ type: 'error', text: result.message });
      }
      await fetchJobs();
    } finally {
      setBusyId(null);
    }
  };

  const oldSlips = queued.filter((job) => isOldPrintJob(job, nowTick));
  const closeOldSlips = async () => {
    setBusyId('old-slips');
    let failed = 0;
    try {
      for (const job of oldSlips) if (!(await act(job.id, 'void', { claimed_at: job.claimed_at ?? null })).ok) failed += 1;
      setToast(failed ? { type: 'error', text: 'Some Old Slips Could Not Be Closed. Try Again' } : { type: 'success', text: 'Old Slips Closed' });
      await fetchJobs();
    } finally { setBusyId(null); }
  };

  /* ─── Quick Print Suite Actions ────────────────────────────── */

  const handleConnectThermalPrinter = async () => {
    setThermalBusy(true);
    try {
      const result = await connectThermalPrinter();
      if (result.connected) {
        const info = result.printer || getConnectedPrinterInfo();
        setThermalConnected(true);
        setPrinterInfo({ ...info, connected: true });
        const modeLabel = result.protocol === 'star-graphic'
          ? 'Star Graphic Mode'
          : (result.transport === 'usb' ? 'USB ESC/POS' : `${result.baudRate || 9600} Baud`);
        setToast({ type: 'success', text: `${info?.name || 'Thermal Printer'} Connected (${modeLabel}).` });
      } else {
        setThermalConnected(false);
        setToast({ type: 'error', text: result.error || 'Could Not Connect To Thermal Printer.' });
      }
    } finally {
      setThermalBusy(false);
    }
  };

  const handleScanLanPrinters = async () => {
    setLanScanning(true);
    setLanScanNote('');
    try {
      const btRes = await discoverBluetoothPrinters().catch(() => ({ ok: false, printers: [] }));
      const btMatch = Array.isArray(btRes?.printers)
        ? (btRes.printers.find((p) => p.online && p.isStarTsp100 && p.isThermalReceiptPrinter !== false)
          || btRes.printers.find((p) => p.online && p.isThermalReceiptPrinter !== false))
        : null;
      if (btMatch) {
        const btConn = await connectBluetoothPrinter({
          queueName: btMatch.queueName,
          protocol: btMatch.protocol,
          name: btMatch.name,
        });
        if (btConn.connected) {
          setToast({
            type: 'success',
            text: `${btConn.printer?.name || 'Star TSP100III'} Connected Over Bluetooth${btMatch.address ? ` (${btMatch.address})` : ''}.`,
          });
          setLanScanNote(`Bluetooth Star TSP100III Ready (${btMatch.queueName}).`);
          return;
        }
      }
      const extraSubnets = lanHost.trim() ? [lanHost.trim()] : [];
      const res = await discoverLanPrinters(extraSubnets.length > 0 ? { extraSubnets } : undefined);
      const found = Array.isArray(res?.printers) ? res.printers : [];
      setDiscoveredLanPrinters(found);
      if (!res?.ok) {
        setToast({ type: 'error', text: res?.error || 'Could Not Scan Router For LAN Printers.' });
        return;
      }
      if (found.length === 0) {
        setLanScanNote('No Port-9100 Printers Found On The Local Router Subnet. Enter The Printer IP From Its Self-Test Slip Below.');
        return;
      }
      const starMatch = found.find((p) => p.isStarTsp100 && p.isThermalReceiptPrinter !== false);
      if (starMatch) {
        const conn = await connectLanPrinter({
          host: starMatch.host,
          port: starMatch.port,
          protocol: starMatch.protocol,
          name: starMatch.name,
        });
        if (conn.connected) {
          setLanHost(starMatch.host);
          setLanPort(String(starMatch.port || 9100));
          setToast({
            type: 'success',
            text: `${conn.printer?.name || 'Star TSP100III'} Connected Over Router LAN (${starMatch.host}:${starMatch.port || 9100}).`,
          });
        }
      } else {
        const thermalOnly = found.filter((p) => p.isThermalReceiptPrinter !== false);
        if (thermalOnly.length === 0) {
          setLanScanNote('Only Office Or Label Printers Answered On This Subnet. Hold FEED While Powering Star TSP100III On To Print Its IP Slip, Then Enter That IP Below.');
        } else {
          setLanScanNote(`Found ${thermalOnly.length} Network Printer${thermalOnly.length === 1 ? '' : 's'}. Select One Below To Connect.`);
        }
      }
    } finally {
      setLanScanning(false);
    }
  };

  const handleSelectSystemPrinter = (value) => {
    const next = setSavedSystemPrinter(value);
    setSelectedSystemPrinter(next);
    setToast({
      type: 'success',
      text: next ? `80mm Receipt Printer Set To ${next}.` : '80mm Receipt Printer Set To Auto (Star TSP100III Only).',
    });
  };

  const handleSelectLabelPrinter = (value) => {
    const next = setSavedLabelPrinter(value);
    setSelectedLabelPrinter(next);
    setToast({
      type: 'success',
      text: next ? `Member Sticker Printer Set To ${next}.` : 'Member Sticker Printer Set To Auto (Brother QL First).',
    });
  };

  const handleCheckBrotherRoll = async (overrideHost) => {
    const targetHost = typeof overrideHost === 'string' ? overrideHost.trim() : brotherQlHost.trim();
    if (targetHost) setSavedBrotherQlHost(targetHost);
    setCheckingBrotherRoll(true);
    try {
      const status = await checkBrotherQlRollStatus({ host: targetHost });
      if (!mountedRef.current) return;
      setBrotherRollStatus(status);
      if (status?.warning) {
        setToast({ type: 'error', text: status.warning });
      } else if (status?.ok && status?.is62mm) {
        setToast({ type: 'success', text: `Brother QL Verified: ${status.loadedWidthMm || 62}mm Continuous Roll Ready.` });
      } else if (status?.error) {
        setToast({ type: 'error', text: status.error });
      }
    } finally {
      if (mountedRef.current) setCheckingBrotherRoll(false);
    }
  };

  const handlePrintTestSticker = async () => {
    if (printingTestSticker) return;
    setPrintingTestSticker(true);
    try {
      const { autoPrintTestSticker } = await import('../../src/lib/commander/memberCardPrint');
      const res = await autoPrintTestSticker({ venueName: venueName || 'Club Commander' });
      if (res?.printed) {
        setToast({ type: 'success', text: 'Test Sticker Sent To Member Sticker Printer.' });
      } else {
        setToast({ type: 'error', text: res?.error || 'Could Not Print Test Sticker.' });
      }
    } catch {
      setToast({ type: 'error', text: 'Could Not Print Test Sticker.' });
    } finally {
      if (mountedRef.current) setPrintingTestSticker(false);
    }
  };

  const handleRetryLocalBridge = async () => {
    setLanScanning(true);
    try {
      const probeRes = await probeLocalPrintBridge({ force: true, timeoutMs: 1200 });
      if (!mountedRef.current) return;
      if (probeRes?.available) {
        setDirectPrintSupported(true);
        setDesktopLanSupported(true);
        const silentNow = isDesktopSilentPrintAvailable();
        setDesktopSilentSupported(silentNow);
        if (silentNow) {
          const listed = await listDesktopSystemPrinters();
          if (mountedRef.current && Array.isArray(listed?.printers)) {
            setSystemPrinters(listed.printers);
          }
        }
        setToast({ type: 'success', text: 'Local Print Bridge Connected. Ready To Scan Router For Star TSP100III.' });
      } else {
        setToast({ type: 'error', text: 'Club Commander Desktop Print Bridge Not Detected. Open Club Commander Desktop App v1.1.5+ And Retry.' });
      }
    } finally {
      if (mountedRef.current) setLanScanning(false);
    }
  };

  const handleConnectLanPrinter = async (target) => {
    setThermalBusy(true);
    try {
      const host = String(target?.host ?? lanHost).trim();
      const port = Number(target?.port ?? lanPort) || 9100;
      const result = await connectLanPrinter({
        host,
        port,
        protocol: target?.protocol,
        name: target?.name,
      });
      if (result.connected) {
        const info = result.printer || getConnectedPrinterInfo();
        setThermalConnected(true);
        setPrinterInfo({ ...info, connected: true });
        setLanHost(info.host || host);
        setLanPort(String(info.port || port));
        setLanScanNote('');
        const modeLabel = result.protocol === 'star-graphic' ? 'Star Graphic Mode' : 'LAN ESC/POS';
        setToast({
          type: 'success',
          text: `${info?.name || 'LAN Thermal Printer'} Connected (${info.host || host}:${info.port || port}, ${modeLabel}).`,
        });
      } else {
        setToast({ type: 'error', text: result.error || 'Could Not Connect To LAN Thermal Printer.' });
      }
    } finally {
      setThermalBusy(false);
    }
  };

  const handleConnectLanIpSubmit = async (e) => {
    e.preventDefault();
    await handleConnectLanPrinter({ host: lanHost, port: lanPort });
  };

  const handleDisconnectLanPrinter = async () => {
    setThermalBusy(true);
    try {
      await disconnectThermalPrinter({ forgetLan: true });
      setThermalConnected(false);
      setToast({ type: 'success', text: 'LAN Thermal Printer Disconnected.' });
    } finally {
      setThermalBusy(false);
    }
  };

  const handleToggleSilentAutoPrint = () => {
    const next = !silentAutoPrint;
    setSilentAutoPrint(next);
    setSilentAutoPrintEnabled(next);
    setToast({
      type: 'success',
      text: next ? 'Silent Auto-Print Enabled.' : 'Silent Auto-Print Disabled.',
    });
  };

  const handleTestEscPosPrint = async () => {
    setThermalBusy(true);
    try {
      const stamp = new Date();
      const receiptConfig = {
        venueName: venueName || 'Club Commander Poker Room',
        title: 'Thermal Printer Test Receipt',
        lines: [
          { label: 'Station', value: station.name || 'Primary Print Station' },
          { label: 'Printer', value: printerInfo?.name || 'Star TSP100III / Thermal' },
          { label: 'Tables', value: station.tables.length > 0 ? `Tables ${formatTableList(station.tables)}` : 'All Tables' },
          { label: 'Date', value: safeFormatDate(stamp) },
          { label: 'Time', value: safeFormatTime(stamp, undefined) },
          'Direct Thermal Print Check OK',
        ],
        total: '$0.00',
        footer: 'Smarter.Poker Print Station',
      };
      const escBytes = buildEscPosReceipt(receiptConfig);
      const result = await printEscPosReceipt(escBytes);
      if (result.printed) {
        setThermalConnected(true);
        if (result.printer) setPrinterInfo({ ...result.printer, connected: true });
        const pName = result.printer?.name || printerInfo?.name || 'Thermal Printer';
        const modeLabel = result.protocol === 'star-graphic' ? 'Star Graphic' : 'ESC/POS';
        recordPrintAudit({
          kind: 'test_slip',
          title: 'Thermal Printer Test Receipt',
          printerName: pName,
          host: result.printer?.host || '',
          transport: result.transport || 'lan',
          ok: true,
          receiptPayload: receiptConfig,
        });
        setToast({ type: 'success', text: `${pName} Test Printed (${modeLabel}, ${result.bytesWritten || escBytes.length} Bytes).` });
      } else {
        setThermalConnected(false);
        await handlePrintTestSlip();
        setToast({ type: 'success', text: 'No Direct USB Printer Connected. Auto-Printed Via Browser Fallback.' });
      }
    } finally {
      setThermalBusy(false);
    }
  };

  const handlePrintTestSlip = async () => {
    const bridgeInfo = getLocalPrintBridgeInfo();
    const opts = {
      venueName: venueName || 'Club Commander Poker Room',
      venueLogoUrl: receiptBrand?.venueId === venueId ? receiptBrand.logoUrl : '',
      stationName: station.name || 'Primary Print Station',
      tablesLabel: station.tables.length > 0 ? `Tables ${formatTableList(station.tables)}` : 'All Tables',
      printerHost: printerInfo?.host || lanHost || '',
      printerMac: printerInfo?.mac || '',
      desktopVersion: bridgeInfo?.version || '',
    };
    const html = buildCalibrationCardHtml(opts);
    const thermalReceipts = [buildCalibrationThermalPayload(opts)];
    const res = await autoPrintReceipt({
      html,
      thermalReceipts,
      title: 'POS Calibration & Test Receipt',
      receiptKind: 'test_slip',
      auditActionType: 'test_slip',
      openDrawer: false,
    });
    if (!res.printed) {
      setPopupBlocked(true);
      setToast({ type: 'error', text: 'Print Blocked! Check Browser Permissions To Print.' });
    } else {
      setPopupBlocked(false);
      setToast({
        type: 'success',
        text: res.method === 'direct'
          ? `Calibration & Test Receipt Printed On ${res.printer?.name || 'Thermal Printer'}.`
          : 'Calibration & Test Receipt Sent To 80mm Thermal Printer.',
      });
    }
  };

  const handlePrintCashSeat = async (e) => {
    e.preventDefault();
    if (!cashForm.player_name.trim()) {
      setToast({ type: 'error', text: 'Player Name Is Required.' });
      return;
    }
    const data = {
      venue_name: venueName || 'Poker Room',
      venue_logo_url: receiptBrand?.venueId === venueId ? receiptBrand.logoUrl : '',
      ...cashForm,
    };
    const html = buildCashSeatReceiptHtml(data);
    const thermalReceipts = buildThermalReceiptsForJob(
      { job_type: 'custom', payload: { receipts: [{ receipt_kind: 'cash_seat', ...data }] } },
      { venueName: data.venue_name }
    );
    const res = await autoPrintReceipt({
      html,
      thermalReceipts,
      title: 'Cash Seat Receipt',
      role: 'floor',
      receiptKind: 'cash_seat',
      playerName: cashForm.player_name.trim(),
    });
    if (!res.printed) {
      setPopupBlocked(true);
      setToast({ type: 'error', text: 'Print Blocked. Check Browser Permissions And Try Again.' });
    } else {
      setQuickModal(null);
      setToast({ type: 'success', text: `Cash Seat Receipt Printed For ${cashForm.player_name.trim()}.` });
    }
  };

  const openMemberCardModal = async () => {
    setQuickModal('member_card');
    if (!venueId) return;
    setQuickLoading(true);
    try {
      const res = await commanderFetch(`/api/commander/members?venue_id=${venueId}&limit=50`);
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        const d = apiData(json);
        setMembersList(asArray(d.members).length > 0 ? asArray(d.members) : asArray(json.members));
      }
    } catch { /* non-fatal */ }
    setQuickLoading(false);
  };

  const handlePrintMemberCard = async (memberId) => {
    setQuickLoading(true);
    try {
      const res = await commanderFetch(`/api/commander/members/card?memberId=${encodeURIComponent(memberId)}`);
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractError(json, 'Could Not Load Member Card.') });
      } else {
        const d = apiData(json);
        const m = d.member || {};
        const resolvedVenueName = m.venue?.name || venueName || 'Poker Room';
        let prefs = hydrateMemberCardPrefsFromSettings(d);
        if (!d.member_card_theme) {
          try {
            const sRes = await commanderFetch('/api/commander/settings');
            if (sRes.ok) {
              const sJson = await sRes.json().catch(() => null);
              if (sJson?.data) prefs = hydrateMemberCardPrefsFromSettings(sJson.data);
            }
          } catch { /* fall back to local prefs */ }
        }
        const includePhoto = getCardCr80PhotoPref();
        const resPrint = await autoPrintMemberCard(
          { ...m, venue_name: resolvedVenueName },
          {
            venueName: resolvedVenueName,
            format: prefs.format,
            mode: 'auto',
            theme: prefs.theme,
            density: prefs.density,
            copies: prefs.copies,
            includePhoto,
          }
        );
        if (!resPrint?.printed) {
          setPopupBlocked(true);
          setToast({ type: 'error', text: resPrint?.error || 'Could Not Print Member Club Card.' });
        } else {
          if (m?.id) {
            commanderFetch(`/api/commander/members/${encodeURIComponent(m.id)}/card-actions`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                action: 'record_print',
                copies: resPrint.copies || prefs.copies || 1,
                theme: resPrint.theme || prefs.theme,
                format: resPrint.format || prefs.format || '80mm',
                method: resPrint.method || 'print_station_quick',
              }),
            }).catch(() => {});
          }
          setQuickModal(null);
          setToast({
            type: 'success',
            text: resPrint.method === 'direct' || resPrint.method === 'brother-ql-raster'
              ? `Member Club Card Auto-Printed On ${resPrint.printer?.name || 'Sticker Printer'}.`
              : 'Member Club Card Sent To Printer.',
          });
        }
      }
    } catch {
      setToast({ type: 'error', text: 'Network Error Loading Member Card.' });
    }
    setQuickLoading(false);
  };

  const openW2GModal = async () => {
    setQuickModal('w2g');
    if (!venueId) return;
    setQuickLoading(true);
    try {
      const res = await commanderFetch(`/api/commander/tax/w2g?venue_id=${venueId}&limit=30`);
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        setTaxEvents(asArray(apiData(json).events));
      }
    } catch { /* non-fatal */ }
    setQuickLoading(false);
  };

  const handlePrintW2G = async (ev) => {
    const data = {
      id: ev.id,
      event_name: ev.event_name,
      event_date: ev.event_date || ev.box2_date_won,
      wager: ev.wager ?? ev.buy_in,
      gross_proceeds: ev.gross_proceeds ?? ev.gross_amount,
      net_amount: ev.net_amount ?? ev.box1_reportable_winnings,
      withholding_amount: ev.withholding_amount ?? ev.box4_federal_withheld,
      event_type: ev.event_type || ev.box3_wager_type,
      tax_year: ev.tax_year,
      payer_name: venueName || 'Poker Room',
      venue_logo_url: receiptBrand?.venueId === venueId ? receiptBrand.logoUrl : '',
      winner_name: ev.player_name || 'Player',
    };
    const html = buildW2GReceiptHtml(data);
    const thermalReceipts = buildThermalReceiptsForJob(
      { job_type: 'custom', payload: { receipts: [{ receipt_kind: 'w2g', ...data }] } },
      { venueName: data.payer_name }
    );
    const res = await autoPrintReceipt({
      html,
      thermalReceipts,
      title: 'W-2G Payment Summary',
      role: 'cage',
      receiptKind: 'w2g',
      openDrawer: false,
      playerName: ev.player_name || 'Player',
    });
    if (!res.printed) {
      setPopupBlocked(true);
      setToast({ type: 'error', text: 'Print Blocked. Check Browser Permissions And Try Again.' });
    } else {
      setQuickModal(null);
      setToast({ type: 'success', text: `IRS Form W-2G Receipt Printed For ${ev.player_name || 'Player'}.` });
    }
  };

  const handlePrintTournamentThermalSlip = async (slipKind, e) => {
    e?.preventDefault?.();
    const shared = {
      venue_name: venueName || 'Poker Room',
      venue_logo_url: receiptBrand?.venueId === venueId ? receiptBrand.logoUrl : '',
    };
    let html = '';
    let title = 'Tournament Thermal Slip';
    let playerName = '';
    let role = 'tournament';
    let openDrawer = false;

    if (slipKind === 'tournament_seat_addon') {
      if (!seatAddonForm.player_name.trim()) {
        setToast({ type: 'error', text: 'Player Name Is Required.' });
        return;
      }
      playerName = seatAddonForm.player_name.trim();
      title = 'Tournament Seat & Dealer Add-On Receipt';
      html = buildTournamentSeatAddOnReceiptHtml({ ...shared, ...seatAddonForm });
    } else if (slipKind === 'bag_and_tag') {
      if (!bagTagForm.player_name.trim()) {
        setToast({ type: 'error', text: 'Player Name Is Required.' });
        return;
      }
      playerName = bagTagForm.player_name.trim();
      title = 'Bag & Tag Chip-Bag Label';
      html = buildBagAndTagLabelHtml({ ...shared, ...bagTagForm });
    } else if (slipKind === 'bounty_reentry_voucher') {
      if (!voucherForm.player_name.trim()) {
        setToast({ type: 'error', text: 'Player Name Is Required.' });
        return;
      }
      playerName = voucherForm.player_name.trim();
      title = 'Bounty / Re-Entry Voucher';
      html = buildBountyReentryVoucherHtml({ ...shared, ...voucherForm });
    } else if (slipKind === 'payout_w2g_slip') {
      if (!payoutSlipForm.player_name.trim()) {
        setToast({ type: 'error', text: 'Player Name Is Required.' });
        return;
      }
      playerName = payoutSlipForm.player_name.trim();
      title = 'Tournament Payout & W-2G Compliance Slip';
      role = 'cage';
      html = buildPayoutComplianceSlipHtml({ ...shared, ...payoutSlipForm });
    } else if (slipKind === 'satellite_voucher') {
      if (!satVoucherForm.player_name.trim()) {
        setToast({ type: 'error', text: 'Winner Name Is Required.' });
        return;
      }
      playerName = satVoucherForm.player_name.trim();
      title = 'Satellite Seat Award Voucher (80mm + QR)';
      role = 'cage';
      const resolvedCode = satVoucherForm.voucher_code.trim() || `SAT-${String(Date.now()).slice(-6)}`;
      html = buildPrintableSatelliteVoucherHtml(
        { name: satVoucherForm.tournament_name || 'Satellite Qualifier' },
        {
          ...satVoucherForm,
          player_name: playerName,
          voucher_code: resolvedCode,
          seat_value: Number(satVoucherForm.seat_value || 0),
          odd_chip_cash: Number(satVoucherForm.odd_chip_cash || 0),
        },
        { venueName: shared.venue_name }
      );
    } else if (slipKind === 'vault_bag_manifest') {
      const parsedBags = String(vaultManifestForm.bags_text || '')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line, idx) => {
          const parts = line.split(',').map((s) => s.trim());
          return {
            bag_number: parts[0] || String(idx + 1).padStart(3, '0'),
            player_name: parts[1] || `Bag #${idx + 1}`,
            exact_chips: Number(String(parts[2] || '0').replace(/[^0-9]/g, '')) || 0,
            day2_table: parts[3] || 'TBD',
            day2_seat: parts[4] || 'TBD',
            flight_label: vaultManifestForm.flight_label || 'Day 1A',
          };
        });
      if (parsedBags.length === 0) {
        setToast({ type: 'error', text: 'Add At Least One Bagged Entry Line Before Printing.' });
        return;
      }
      playerName = `${parsedBags.length} Sealed Bags`;
      title = 'End-Of-Day Master Vault Bag Manifest';
      role = 'cage';
      const totalBagged = parsedBags.reduce((sum, b) => sum + b.exact_chips, 0);
      const expected = Number(vaultManifestForm.expected_chips || 0) || totalBagged;
      html = buildPrintableVaultBagManifestHtml(
        { name: vaultManifestForm.tournament_name || 'Tournament', flight_label: vaultManifestForm.flight_label },
        parsedBags,
        { expectedTotalChips: expected, variance: totalBagged - expected },
        { venueName: shared.venue_name, directorName: vaultManifestForm.director_name || '', flightLabel: vaultManifestForm.flight_label }
      );
    } else if (slipKind === 'wristband_slip') {
      if (!wristbandForm.player_name.trim()) {
        setToast({ type: 'error', text: 'Player Name Is Required.' });
        return;
      }
      playerName = wristbandForm.player_name.trim();
      title = 'Festival Entry Wristband (Thermal + QR)';
      const resolvedCode = wristbandForm.wristband_code.trim() || `WB-${String(Date.now()).slice(-6)}`;
      html = buildPrintableWristbandSlipHtml(
        { name: wristbandForm.tournament_name || 'Festival Event', flight_label: wristbandForm.flight_label },
        {
          ...wristbandForm,
          player_name: playerName,
          wristband_code: resolvedCode,
          starting_chips: Number(wristbandForm.starting_chips || 0),
        },
        { venueName: shared.venue_name }
      );
    } else if (slipKind === 'express_payout_pass') {
      if (!expressPassForm.player_name.trim()) {
        setToast({ type: 'error', text: 'Player Name Is Required.' });
        return;
      }
      playerName = expressPassForm.player_name.trim();
      title = 'ITM Express Payout Pass (80mm + QR)';
      role = 'cage';
      const resolvedCode = expressPassForm.pass_code.trim() || `PAY-${String(Date.now()).slice(-6)}`;
      html = buildPrintableExpressPayoutPassHtml(
        { name: expressPassForm.tournament_name || 'Tournament', buyin_amount: Number(expressPassForm.buyin_amount || 0) },
        {
          ...expressPassForm,
          player_name: playerName,
          pass_code: resolvedCode,
          gross_payout: Number(expressPassForm.gross_payout || 0),
          buyin_amount: Number(expressPassForm.buyin_amount || 0),
        },
        { venueName: shared.venue_name }
      );
    } else if (slipKind === 'tax_forms_5754') {
      const parsedRecipients = String(tax5754Form.recipients_text || '')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .map((line, idx) => {
          const parts = line.split(',').map((s) => s.trim());
          return {
            recipient_name: parts[0] || `Recipient ${idx + 1}`,
            share_pct: Number(parts[1] || 0) || 0,
            tin_provided: !/^(no|false|0|missing)$/i.test(String(parts[2] || 'yes')),
            is_foreign: /^(yes|true|1|foreign)$/i.test(String(parts[3] || 'no')),
          };
        });
      if (parsedRecipients.length === 0) {
        setToast({ type: 'error', text: 'Add At Least One Recipient Line.' });
        return;
      }
      const taxSummary = buildTaxComplianceFormsSummary({
        grossPayout: Number(tax5754Form.gross_payout || 0),
        buyinCost: Number(tax5754Form.buyin_cost || 0),
        splitRecipients: parsedRecipients,
      });
      playerName = `${parsedRecipients.length} Recipient(s)`;
      title = 'IRS W-2G / 1042-S / Form 5754 Tax Sheet';
      role = 'cage';
      html = buildPrintableTaxForms5754Html(
        { name: tax5754Form.tournament_name || 'Tournament' },
        taxSummary,
        { venueName: shared.venue_name, directorName: tax5754Form.director_name || '' }
      );
    } else if (slipKind === 'bilingual_structure') {
      const selectedTournament = stationTournaments.find((t) => String(t?.id) === String(selectedStationTournamentId))
        || stationTournaments.find((t) => Array.isArray(t?.blind_structure) && t.blind_structure.length > 0)
        || null;
      const liveBlindStructure = Array.isArray(selectedTournament?.blind_structure) && selectedTournament.blind_structure.length > 0
        ? selectedTournament.blind_structure
        : [
            { level: 1, small_blind: 100, big_blind: 200, ante: 200, duration: 20 },
            { level: 2, small_blind: 200, big_blind: 400, ante: 400, duration: 20 },
            { level: 3, small_blind: 300, big_blind: 600, ante: 600, duration: 20 },
            { level: 4, small_blind: 400, big_blind: 800, ante: 800, duration: 20 },
            { is_break: true, duration: 15, label: translatePublicTournamentLabel('Break', structurePrintLang) },
            { level: 5, small_blind: 500, big_blind: 1000, ante: 1000, duration: 20 },
            { level: 6, small_blind: 600, big_blind: 1200, ante: 1200, duration: 20 },
            { level: 7, small_blind: 800, big_blind: 1600, ante: 1600, duration: 20 },
            { level: 8, small_blind: 1000, big_blind: 2000, ante: 2000, duration: 20 },
          ];
      playerName = structurePrintLang === 'es' ? 'Espanol (ES)' : 'English (EN)';
      title = `${translatePublicTournamentLabel('Official Structure Sheet', structurePrintLang)} (${structurePrintLang.toUpperCase()})`;
      html = buildPrintableStructureSheetHtml(
        {
          ...(selectedTournament || {}),
          id: selectedTournament?.id || undefined,
          name: structurePrintForm.tournament_name || selectedTournament?.name || 'Tournament Structure',
          buyin_amount: Number(structurePrintForm.buyin_amount || selectedTournament?.buyin_amount || 0),
          buyin_fee: Number(structurePrintForm.buyin_fee || selectedTournament?.buyin_fee || 0),
          starting_chips: Number(structurePrintForm.starting_chips || selectedTournament?.starting_chips || 25000),
          late_registration_levels: Number(structurePrintForm.late_registration_levels || selectedTournament?.late_registration_levels || 8),
          blind_structure: liveBlindStructure,
        },
        {
          venueName: shared.venue_name,
          expectedEntries: Number(structurePrintForm.expected_entries || selectedTournament?.current_entries || 60),
          lang: structurePrintLang,
        }
      );
    } else if (slipKind === 'final_table_deal_receipt') {
      const players = String(ftDealForm.players_text || '')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .map((line, idx) => {
          const parts = line.split(',').map((s) => s.trim());
          return {
            player_id: `ft-${idx + 1}`,
            player_name: parts[0] || `Player ${idx + 1}`,
            chips: Number(parts[1] || 0) || 0,
          };
        })
        .filter((p) => p.chips > 0);
      const remainingPayouts = String(ftDealForm.remaining_payouts || '')
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n > 0);
      if (players.length < 2 || remainingPayouts.length === 0) {
        setToast({ type: 'error', text: 'Enter At Least Two Players With Chips And Remaining Payouts.' });
        return;
      }
      playerName = `${players.length} Finalists`;
      title = 'Final-Table Deal Agreement Receipt';
      role = 'cage';
      html = buildPrintableFinalTableDealReceiptHtml(
        { name: ftDealForm.tournament_name || 'Tournament' },
        {
          players,
          remainingPayouts,
          leftToPlayPct: Number(ftDealForm.left_to_play_pct || 10),
        },
        {
          venueName: shared.venue_name,
          directorName: ftDealForm.director_name || '',
          dealMethod: ftDealForm.deal_method || 'icm',
        }
      );
    } else if (slipKind === 'fast_track_prereg') {
      if (!preRegTicketForm.player_name.trim()) {
        setToast({ type: 'error', text: 'Player Name Is Required.' });
        return;
      }
      const selectedTournament = stationTournaments.find((t) => String(t?.id) === String(selectedStationTournamentId))
        || stationTournaments[0]
        || null;
      const resolvedTournamentId = selectedTournament?.id ? String(selectedTournament.id) : 'prereg-station';
      playerName = preRegTicketForm.player_name.trim();
      title = 'Fast-Track Pre-Reg Check-In Ticket (80mm + QR)';
      html = buildPrintableFastTrackPreRegTicketHtml(
        {
          id: selectedTournament?.id || undefined,
          name: preRegTicketForm.tournament_name || selectedTournament?.name || 'Tournament',
          flight_label: preRegTicketForm.flight_label,
        },
        {
          venue_id: venueId || 'venue',
          tournament_id: resolvedTournamentId,
          player_name: playerName,
          flight_label: preRegTicketForm.flight_label || 'Flight A',
          buyin_amount: Number(preRegTicketForm.buyin_amount || 0),
          waiver_accepted: Boolean(preRegTicketForm.waiver_accepted),
          waiver_version: preRegTicketForm.waiver_version || 'TDA-2026-V1',
        },
        { venueName: shared.venue_name }
      );
    } else if (slipKind === 'annual_win_loss') {
      if (!winLossForm.player_name.trim()) {
        setToast({ type: 'error', text: 'Player Name Is Required.' });
        return;
      }
      const parsedEntries = String(winLossForm.entries_text || '')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .map((line) => {
          const parts = line.split(',').map((s) => s.trim());
          return {
            tournament_name: parts[0] || 'Tournament',
            buyin_amount: Number(parts[1] || 0) || 0,
            rebuy_amount: Number(parts[2] || 0) || 0,
            addon_amount: Number(parts[3] || 0) || 0,
            payout_amount: Number(parts[4] || 0) || 0,
            bounty_payout: Number(parts[5] || 0) || 0,
          };
        });
      playerName = winLossForm.player_name.trim();
      title = `Annual Player Win/Loss Statement (${winLossForm.tax_year || new Date().getFullYear()})`;
      role = 'cage';
      html = buildPrintableAnnualWinLossHtml(
        { playerName, taxYear: Number(winLossForm.tax_year) || new Date().getFullYear() },
        parsedEntries,
        { venueName: shared.venue_name }
      );
    } else if (slipKind === 'winner_press_results') {
      const parsedPayouts = String(winnerPressForm.payouts_text || '')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .map((line, idx) => {
          const parts = line.split(',').map((s) => s.trim());
          return {
            finish_position: Number(parts[0] || (idx + 1)) || (idx + 1),
            player_name: parts[1] || `Player ${idx + 1}`,
            payout_amount: Number(parts[2] || 0) || 0,
          };
        });
      if (parsedPayouts.length === 0) {
        setToast({ type: 'error', text: 'Enter At Least One Official Finisher Line.' });
        return;
      }
      playerName = parsedPayouts[0]?.player_name || 'Champion';
      title = 'Official Winner Press & Results Sheet';
      html = buildPrintableWinnerPressResultsHtml(
        {
          name: winnerPressForm.tournament_name || 'Main Event',
          total_entries: Number(winnerPressForm.total_entries || parsedPayouts.length),
          prize_pool: Number(winnerPressForm.prize_pool || 0),
        },
        parsedPayouts,
        {
          venueName: shared.venue_name,
          durationMinutes: Number(winnerPressForm.duration_minutes || 0),
        }
      );
    } else {
      return;
    }

    const res = await autoPrintReceipt({
      html,
      title,
      role,
      receiptKind: slipKind,
      playerName,
      openDrawer,
      disableDualCopy: true,
    });
    if (!res.printed) {
      setPopupBlocked(true);
      setToast({ type: 'error', text: 'Print Blocked. Check Browser Permissions And Try Again.' });
    } else {
      setQuickModal(null);
      setToast({ type: 'success', text: `${title} Sent To 80mm Thermal Printer For ${playerName}.` });
    }
  };

  const manualRefresh = () => { setRefreshing(true); fetchJobs(); };

  /* ─── Station Config ───────────────────────────────────────── */
  const stationFilterActive = station.tables.length > 0 || station.jobTypes.length > 0;

  const saveStation = () => {
    const next = {
      name: String(stationDraft.name || '').slice(0, 60).trim(),
      tables: parseTableInput(stationDraft.tables),
      jobTypes: Array.isArray(stationDraft.jobTypes) ? stationDraft.jobTypes : [],
      includeUnrouted: stationDraft.includeUnrouted !== false,
    };
    stationRef.current = next;
    setStation(next);
    try { localStorage.setItem(STATION_KEY, JSON.stringify(next)); } catch { /* ignore */ }
    setStationDraft({
      name: next.name,
      tables: formatTableList(next.tables),
      jobTypes: next.jobTypes,
      includeUnrouted: next.includeUnrouted,
    });
    setStationOpen(false);
    attemptedRef.current = new Set();
    setToast({
      type: 'success',
      text: next.tables.length > 0 || next.jobTypes.length > 0
        ? `Station Saved. This Printer Pulls ${next.tables.length > 0 ? `Tables ${formatTableList(next.tables)}` : 'Selected Job Types'}.`
        : 'Station Saved. This Printer Pulls Every Job In The Venue.',
    });
    setRefreshing(true);
    fetchJobs();
  };

  const clearStationFilter = () => {
    const next = { ...DEFAULT_STATION, name: station.name };
    stationRef.current = next;
    setStation(next);
    try { localStorage.setItem(STATION_KEY, JSON.stringify(next)); } catch { /* ignore */ }
    setStationDraft({ name: next.name, tables: '', jobTypes: [], includeUnrouted: true });
    attemptedRef.current = new Set();
    setRefreshing(true);
    fetchJobs();
  };

  const toggleDraftType = (type) => {
    setStationDraft(d => {
      const current = Array.isArray(d.jobTypes) ? d.jobTypes : [];
      return {
        ...d,
        jobTypes: current.includes(type) ? current.filter(t => t !== type) : [...current, type],
      };
    });
  };

  const isMine = (job) => {
    if (!stationFilterActive) return true;
    if (!stationPrintsJobType(station.jobTypes, job.job_type)) return false;
    if (station.tables.length === 0) return true;
    if (job.table_number === null || job.table_number === undefined) return station.includeUnrouted;
    return station.tables.includes(Number(job.table_number));
  };

  const totalCards = queued.reduce((sum, j) => sum + (Number(j.receipt_count) || 0), 0);
  const notMineCount = allQueued.filter(j => !isMine(j)).length;
  const reviewCopies = Array.isArray(reviewJob?.payload?.print_delivery_review?.copies)
    ? reviewJob.payload.print_delivery_review.copies
    : [];
  const reviewComplete = reviewCopies.length > 0 && reviewCopies.every(({ state }, index) =>
    state === 'sent' || reviewJob.recovery_jobs?.some((job) => job.index === index && job.status === 'printed')
  );
  const list = tab === 'queue' ? queued : tab === 'all' ? allQueued : tab === 'review' ? openReviews : recent;

  const filteredMembers = membersList.filter(m => {
    if (!memberSearch.trim()) return true;
    const q = memberSearch.trim().toLowerCase();
    const full = `${m.first_name || ''} ${m.last_name || ''} ${m.member_number || ''}`.toLowerCase();
    return full.includes(q);
  });

  const renderJob = (job) => {
    const typeColor = JOB_TYPE_COLORS[job.job_type] || '#BDD0E2';
    const statusColor = STATUS_COLORS[job.status] || '#BDD0E2';
    const count = Number(job.receipt_count) || 0;
    const isQueued = job.status === 'queued';

    return (
      <div
        key={job.id}
        className={`bg-[#0A1829] border rounded-xl p-4 ${isQueued ? 'border-[#1054AE]/50' : 'border-[#445E77]'}`}
      >
        <div className="flex items-start gap-3">
          <div
            className="w-11 h-11 rounded-xl flex items-center justify-center shrink-0"
            style={{ background: `${typeColor}22`, border: `1px solid ${typeColor}55` }}
          >
            <Printer className="w-5 h-5" style={{ color: typeColor }} />
          </div>

          <div className="flex-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2 mb-1">
              <span
                className="text-xs font-bold uppercase tracking-wide px-2 py-0.5 rounded-lg"
                style={{ background: `${typeColor}22`, color: typeColor }}
              >
                {JOB_TYPE_LABELS[job.job_type] || 'Receipts'}
              </span>
              <span
                className="text-xs font-bold uppercase tracking-wide px-2 py-0.5 rounded-lg"
                style={{ background: `${statusColor}22`, color: statusColor }}
              >
                {String(job.status || '').replace(/^./, c => c.toUpperCase())}
              </span>
              {job.table_number !== null && job.table_number !== undefined && (
                <span className="text-xs font-bold uppercase tracking-wide px-2 py-0.5 rounded-lg bg-[#132A42] text-[#F2F7FF]">
                  Table {job.table_number}
                </span>
              )}
              {(job.table_number === null || job.table_number === undefined) && job.status === 'queued' && (
                <span className="text-xs font-bold uppercase tracking-wide px-2 py-0.5 rounded-lg bg-[#BDD0E2]/20 text-[#BDD0E2]">
                  Unrouted
                </span>
              )}
              {job.status === 'queued' && !isMine(job) && (
                <span className="text-xs font-bold uppercase tracking-wide px-2 py-0.5 rounded-lg bg-[#1054AE]/15 text-[#F2F7FF]">
                  Another Station
                </span>
              )}
            </div>

            <p className="text-[15px] font-bold text-white leading-snug break-words">{titleFor(job)}</p>

            <p className="text-xs text-[#BDD0E2] mt-1">
              {count.toLocaleString()} Card{count === 1 ? '' : 's'}
              {' '}&middot;{' '}{formatAge(job.created_at, nowTick)}
              {job.source ? ` · ${String(job.source).replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())}` : ''}
            </p>

            {job.error && (
              <p className="text-xs text-[#EF4444] mt-1 font-semibold">{job.error}</p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap gap-2 mt-3">
          <SatinButton variant="primary"
            onClick={() => runAction(job, 'print')}
            disabled={busyId === `${job.id}-print` || job.status !== 'queued'}
            className="flex-1 min-w-[110px] min-h-[44px] rounded-xl text-white text-sm font-bold flex items-center justify-center gap-2 active:scale-[0.98] disabled:opacity-50"
          >
            {busyId === `${job.id}-print`
              ? <Loader2 className="w-4 h-4 animate-spin" />
              : <Printer className="w-4 h-4" />}
            Print
          </SatinButton>

          {job.status === 'queued' && (
            <>
              <SatinButton variant="primary"
                onClick={() => runAction(job, 'printed')}
                disabled={busyId === `${job.id}-printed`}
                className="flex-1 min-w-[110px] min-h-[44px] rounded-xl border border-[#1054AE]/40 text-[#F2F7FF] text-sm font-bold flex items-center justify-center gap-2 active:scale-[0.98] disabled:opacity-50"
              >
                <Check className="w-4 h-4" /> Mark Printed
              </SatinButton>
              {job.source !== 'print_recovery' && (
                <SatinButton variant="danger"
                  onClick={() => runAction(job, 'void')}
                  disabled={busyId === `${job.id}-void`}
                  className="flex-1 min-w-[90px] min-h-[44px] rounded-xl border border-[#EF4444]/40 text-[#EF4444] text-sm font-bold flex items-center justify-center gap-2 active:scale-[0.98] disabled:opacity-50"
                >
                  <X className="w-4 h-4" /> Void
                </SatinButton>
              )}
            </>
          )}

          {job.status === 'printing' && (job.error || isExpiredPrintClaim(job)) && (
            <SatinButton variant="secondary" onClick={() => viewCopyReview(job)}>
              Review Copies
            </SatinButton>
          )}
          <SatinButton variant="secondary"
            onClick={() => runAction(job, 'reprint')}
            disabled={busyId === `${job.id}-reprint` || !['printed', 'voided'].includes(job.status)}
            className="flex-1 min-w-[100px] min-h-[44px] rounded-xl text-[#F2F7FF] text-sm font-bold flex items-center justify-center gap-2 active:scale-[0.98] disabled:opacity-50"
          >
            <RotateCcw className="w-4 h-4" /> Reprint
          </SatinButton>
        </div>
      </div>
    );
  };

  return (
    <CommanderLayout title="Print Station" backHref="/commander/dashboard">
      <>
        <SEOHead
          title="Commander - Print Station"
          description="Club Commander Poker Room Management Tool."
          noindex={true}
        />
        <Head>
          <meta name="viewport" content="width=device-width, initial-scale=1" />
        </Head>

        <ConfirmDialog />
        {reviewJob && (
          <section aria-label="Receipt Copy Review" className="m-4 rounded-xl border border-[#445E77] p-4">
            <div className="flex items-center justify-between gap-3">
              <h2 className="font-bold">Receipt Copy Review</h2>
              {reviewComplete && (
                <SatinButton type="button" variant="primary" onClick={() => runAction(reviewJob, 'printed')}>
                  Mark Printed
                </SatinButton>
              )}
              {reviewJob.payload?.tournament_bust_payout && (
                <SatinButton type="button" variant="secondary" onClick={() => runAction(reviewJob, 'void_stale_payout')}>
                  Close If Payout Changed
                </SatinButton>
              )}
              <SatinButton variant="ghost" onClick={() => setReviewJob(null)}>Close</SatinButton>
            </div>
            <ul className="mt-3 space-y-2">
              {reviewCopies.map(({ receipt, state }, index) => {
                const recovered = reviewJob.recovery_jobs?.find((job) => job.index === index);
                const status = recovered?.found ? 'Copy Confirmed On Paper'
                  : recovered?.needsReview ? 'Recovery Needs Review'
                  : recovered?.status === 'printed' ? 'Recovery Copy Sent'
                    : recovered ? 'Recovery Job Exists'
                      : state === 'sent' ? 'Sent To Printer' : state === 'unknown' ? 'Delivery Unknown' : 'Not Sent';
                return (
                <li key={index} className="flex flex-wrap items-center justify-between gap-2">
                  <span>{index + 1}. {receipt.copyLabel || receipt.footer?.[0] || receipt.title}</span>
                  <span>{status}</span>
                  {state === 'unknown' && !recovered && (
                    <SatinButton type="button" variant="secondary" disabled={Boolean(busyId)} onClick={() => recoverCopy(index, state, true)}>
                      Confirm Copy Found
                    </SatinButton>
                  )}
                  {state !== 'sent' && !recovered && (
                    <SatinButton type="button" variant="secondary" disabled={Boolean(busyId)} onClick={() => recoverCopy(index, state)}>
                      {state === 'unknown' ? 'Review And Reprint' : 'Queue Missing Copy'}
                    </SatinButton>
                  )}
                </li>
                );
              })}
            </ul>
          </section>
        )}
        <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
          {/* Header */}
          <div className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5 flex items-start gap-2" data-page-bar="">
            <h2 className="sr-only">{station.name ? station.name : 'Print Station'}</h2>
            <div className="flex-1 min-w-0 min-h-[44px] flex flex-col justify-center" role="status">
              {station.name && (
                <p className="text-sm font-semibold text-white flex items-center gap-2" aria-hidden="true">
                  <Printer className="w-4 h-4 text-[#F2F7FF]" />
                  {station.name}
                </p>
              )}
              <p className="text-xs text-[#BDD0E2]">
                {queued.length.toLocaleString()} Job{queued.length === 1 ? '' : 's'} Waiting
                {' '}&middot;{' '}{totalCards.toLocaleString()} Card{totalCards === 1 ? '' : 's'}
                {stationFilterActive && (
                  <>
                    {' '}&middot;{' '}
                    {station.tables.length > 0
                      ? `Tables ${formatTableList(station.tables)}`
                      : 'Filtered'}
                  </>
                )}
              </p>
            </div>
            <button
              onClick={toggleChime}
              className="w-11 h-11 rounded-xl flex items-center justify-center active:bg-[#132A42]"
              aria-label={chimeOn ? 'Mute Job Chime' : 'Enable Job Chime'}
              title={chimeOn ? 'New Job Chime On' : 'New Job Chime Off'}
            >
              {chimeOn ? <Volume2 className="w-5 h-5 text-[#F2F7FF]" /> : <VolumeX className="w-5 h-5 text-[#7F97B0]" />}
            </button>
            <button
              onClick={manualRefresh}
              className="w-11 h-11 rounded-xl flex items-center justify-center active:bg-[#132A42]"
              aria-label="Refresh"
            >
              <RefreshCw className={`w-5 h-5 text-[#BDD0E2] ${refreshing ? 'animate-spin' : ''}`} />
            </button>
            <PageHelp
              title="Print Station"
              summary="Prints Player Cards, Cash Seat Slips, Member Cards, And IRS Form W-2G Receipts On 80mm Thermal Printers. Keep This Page Open On The Station Next To The Printer."
            />
          </div>

          <div className="p-4 space-y-3">
            {/* Offline / API Error Banner */}
            {loadError && <LoadError message={loadError} onRetry={fetchJobs} />}

            {/* Live Thermal Printer Hardware & Spool Alert Strip */}
            <PrinterHealthBanner />

            {/* Follow-Me Secure Badge Release & 1-Tap QR Reprint Bar */}
            <PrintStationQrBar
              venueId={venueId}
              venueName={getStaffData()?.venue_name || 'Club Commander'}
              queued={queued}
              recent={recent}
              onPrintJob={(job) => printJob(job, { silent: false, isReprint: job?.status !== 'queued' })}
              onFollowMeChange={setFollowMeHold}
            />

            {/* Popup Blocked Banner */}
            {popupBlocked && (
              <div className="bg-[#EF4444]/15 border border-[#EF4444] rounded-xl p-4">
                <div className="flex items-start gap-3">
                  <AlertTriangle className="w-6 h-6 text-[#EF4444] shrink-0" />
                  <div className="flex-1">
                    <p className="text-sm font-bold text-[#EF4444]">Popups Are Blocked. Cards Cannot Print.</p>
                    <p className="text-xs text-[#F2F7FF] mt-1">
                      Allow Popups For This Site In The Browser Address Bar, Then Resume. Nothing Was Lost, Every Job Is Still In The Queue.
                    </p>
                    <SatinButton variant="danger"
                      onClick={resumeAfterPopupFix}
                      className="mt-3 min-h-[44px] px-4 rounded-xl text-white text-sm font-bold active:scale-[0.98]"
                    >
                      I Allowed Popups, Resume
                    </SatinButton>
                  </div>
                </div>
              </div>
            )}

            {/* New Cards Flash */}
            {flash && (
              <div className="bg-[#1054AE]/15 border border-[#1054AE] rounded-xl p-4 flex items-center gap-3 animate-pulse">
                <Bell className="w-6 h-6 text-[#F2F7FF] shrink-0" />
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-bold text-[#F2F7FF]">
                    New Cards, {Number(flash.count || 0).toLocaleString()} To Collect
                  </p>
                  <p className="text-xs text-[#BDD0E2] truncate">{flash.label}</p>
                </div>
              </div>
            )}

            {/* Quick-Print 80mm Thermal Suite Toolbar */}
            <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4">
              <div className="flex items-center justify-between gap-2 mb-3">
                <div>
                  <p className="text-sm font-bold text-white">80mm Thermal Quick Print</p>
                  <p className="text-xs text-[#BDD0E2]">Instant Diagnostic Test Slip, Cash Seat Slips, Member Cards, And IRS Form W-2G</p>
                </div>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <SatinButton variant="secondary"
                  onClick={handlePrintTestSlip}
                  className="min-h-[44px] px-3 py-2 rounded-xl border border-[#445E77] text-xs font-bold text-[#F2F7FF] flex items-center justify-center gap-2 active:scale-[0.98]"
                >
                  <TestTube2 className="w-4 h-4 shrink-0" /> Print Test Receipt
                </SatinButton>
                <SatinButton variant="secondary"
                  onClick={() => setQuickModal('cash_seat')}
                  className="min-h-[44px] px-3 py-2 rounded-xl border border-[#445E77] text-xs font-bold text-[#F2F7FF] flex items-center justify-center gap-2 active:scale-[0.98]"
                >
                  <Armchair className="w-4 h-4 shrink-0" /> Cash Seat Slip
                </SatinButton>
                <SatinButton variant="secondary"
                  onClick={openMemberCardModal}
                  className="min-h-[44px] px-3 py-2 rounded-xl border border-[#445E77] text-xs font-bold text-[#F2F7FF] flex items-center justify-center gap-2 active:scale-[0.98]"
                >
                  <CreditCard className="w-4 h-4 shrink-0" /> Member Club Card
                </SatinButton>
                <SatinButton variant="secondary"
                  onClick={openW2GModal}
                  className="min-h-[44px] px-3 py-2 rounded-xl border border-[#445E77] text-xs font-bold text-[#F2F7FF] flex items-center justify-center gap-2 active:scale-[0.98]"
                >
                  <FileText className="w-4 h-4 shrink-0" /> IRS Form W-2G
                </SatinButton>
              </div>
              <div className="mt-3 pt-3 border-t border-[#445E77]/60">
                <p className="text-xs font-bold text-[#A9BDD1] uppercase tracking-wider mb-2">
                  Tournament 80mm Thermal Slip Templates (Preview &amp; Print)
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
                  <SatinButton variant="secondary"
                    data-testid="quick-print-seat-addon-btn"
                    onClick={() => setQuickModal('tournament_seat_addon')}
                    className="min-h-[44px] px-3 py-2 rounded-xl border border-[#445E77] text-xs font-bold text-[#F2F7FF] flex items-center justify-center gap-1.5 active:scale-[0.98]"
                  >
                    <Printer className="w-4 h-4 shrink-0" /> Seat + Dealer Add-On
                  </SatinButton>
                  <SatinButton variant="secondary"
                    data-testid="quick-print-bag-tag-btn"
                    onClick={() => setQuickModal('bag_and_tag')}
                    className="min-h-[44px] px-3 py-2 rounded-xl border border-[#445E77] text-xs font-bold text-[#F2F7FF] flex items-center justify-center gap-1.5 active:scale-[0.98]"
                  >
                    <Layers className="w-4 h-4 shrink-0" /> Bag &amp; Tag Label
                  </SatinButton>
                  <SatinButton variant="secondary"
                    data-testid="quick-print-bounty-voucher-btn"
                    onClick={() => setQuickModal('bounty_reentry_voucher')}
                    className="min-h-[44px] px-3 py-2 rounded-xl border border-[#445E77] text-xs font-bold text-[#F2F7FF] flex items-center justify-center gap-1.5 active:scale-[0.98]"
                  >
                    <CreditCard className="w-4 h-4 shrink-0" /> Bounty / Re-Entry
                  </SatinButton>
                  <SatinButton variant="secondary"
                    data-testid="quick-print-payout-w2g-btn"
                    onClick={() => setQuickModal('payout_w2g_slip')}
                    className="min-h-[44px] px-3 py-2 rounded-xl border border-[#445E77] text-xs font-bold text-[#F2F7FF] flex items-center justify-center gap-1.5 active:scale-[0.98]"
                  >
                    <FileText className="w-4 h-4 shrink-0" /> Payout &amp; W-2G Slip
                  </SatinButton>
                  <SatinButton variant="secondary"
                    data-testid="quick-print-satellite-voucher-btn"
                    onClick={() => setQuickModal('satellite_voucher')}
                    className="min-h-[44px] px-3 py-2 rounded-xl border border-[#445E77] text-xs font-bold text-[#F2F7FF] flex items-center justify-center gap-1.5 active:scale-[0.98]"
                  >
                    <CreditCard className="w-4 h-4 shrink-0" /> Satellite Seat Voucher
                  </SatinButton>
                  <SatinButton variant="secondary"
                    data-testid="quick-print-vault-manifest-btn"
                    onClick={() => setQuickModal('vault_bag_manifest')}
                    className="min-h-[44px] px-3 py-2 rounded-xl border border-[#445E77] text-xs font-bold text-[#F2F7FF] flex items-center justify-center gap-1.5 active:scale-[0.98]"
                  >
                    <FileText className="w-4 h-4 shrink-0" /> Vault Bag Manifest
                  </SatinButton>
                  <SatinButton variant="secondary"
                    data-testid="quick-print-wristband-btn"
                    onClick={() => setQuickModal('wristband_slip')}
                    className="min-h-[44px] px-3 py-2 rounded-xl border border-[#445E77] text-xs font-bold text-[#F2F7FF] flex items-center justify-center gap-1.5 active:scale-[0.98]"
                  >
                    <CreditCard className="w-4 h-4 shrink-0" /> Festival Entry Wristband
                  </SatinButton>
                  <SatinButton variant="secondary"
                    data-testid="quick-print-express-payout-btn"
                    onClick={() => setQuickModal('express_payout_pass')}
                    className="min-h-[44px] px-3 py-2 rounded-xl border border-[#445E77] text-xs font-bold text-[#F2F7FF] flex items-center justify-center gap-1.5 active:scale-[0.98]"
                  >
                    <Printer className="w-4 h-4 shrink-0" /> ITM Express Payout Pass
                  </SatinButton>
                  <SatinButton variant="secondary"
                    data-testid="quick-print-tax-5754-btn"
                    onClick={() => setQuickModal('tax_forms_5754')}
                    className="min-h-[44px] px-3 py-2 rounded-xl border border-[#445E77] text-xs font-bold text-[#F2F7FF] flex items-center justify-center gap-1.5 active:scale-[0.98]"
                  >
                    <FileText className="w-4 h-4 shrink-0" /> W-2G / 1042-S / 5754
                  </SatinButton>
                  <SatinButton variant="secondary"
                    data-testid="quick-print-bilingual-structure-btn"
                    onClick={() => setQuickModal('bilingual_structure')}
                    className="min-h-[44px] px-3 py-2 rounded-xl border border-[#445E77] text-xs font-bold text-[#F2F7FF] flex items-center justify-center gap-1.5 active:scale-[0.98]"
                  >
                    <FileText className="w-4 h-4 shrink-0" /> Structure Sheet (EN / ES)
                  </SatinButton>
                  <SatinButton variant="secondary"
                    data-testid="quick-print-ft-deal-receipt-btn"
                    onClick={() => setQuickModal('final_table_deal_receipt')}
                    className="min-h-[44px] px-3 py-2 rounded-xl border border-[#445E77] text-xs font-bold text-[#F2F7FF] flex items-center justify-center gap-1.5 active:scale-[0.98]"
                  >
                    <FileText className="w-4 h-4 shrink-0" /> Final-Table Deal Receipt
                  </SatinButton>
                  <SatinButton variant="secondary"
                    data-testid="quick-print-fast-track-prereg-btn"
                    onClick={() => setQuickModal('fast_track_prereg')}
                    className="min-h-[44px] px-3 py-2 rounded-xl border border-[#445E77] text-xs font-bold text-[#F2F7FF] flex items-center justify-center gap-1.5 active:scale-[0.98]"
                  >
                    <CreditCard className="w-4 h-4 shrink-0" /> Fast-Track Pre-Reg Ticket
                  </SatinButton>
                  <SatinButton variant="secondary"
                    data-testid="quick-print-annual-win-loss-btn"
                    onClick={() => setQuickModal('annual_win_loss')}
                    className="min-h-[44px] px-3 py-2 rounded-xl border border-[#445E77] text-xs font-bold text-[#F2F7FF] flex items-center justify-center gap-1.5 active:scale-[0.98]"
                  >
                    <FileText className="w-4 h-4 shrink-0" /> Annual Win/Loss Statement
                  </SatinButton>
                  <SatinButton variant="secondary"
                    data-testid="quick-print-winner-press-results-btn"
                    onClick={() => setQuickModal('winner_press_results')}
                    className="min-h-[44px] px-3 py-2 rounded-xl border border-[#445E77] text-xs font-bold text-[#F2F7FF] flex items-center justify-center gap-1.5 active:scale-[0.98]"
                  >
                    <FileText className="w-4 h-4 shrink-0" /> Winner Press &amp; Results
                  </SatinButton>
                </div>
              </div>
            </div>

            {/* Direct Thermal Printer (Star TSP100III / ESC-POS) Bar */}
            <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <div>
                  <p className="text-sm font-bold text-white">Direct Thermal Printer (Star TSP100III / ESC-POS)</p>
                  <p className="text-xs text-[#BDD0E2]">
                    Recognizes Star TSP100III Over Router LAN (TCP 9100) In Desktop App Or Over WebUSB (Star Graphic Mode)
                  </p>
                </div>
                <span
                  data-testid="thermal-printer-status"
                  className={`text-xs font-bold px-2.5 py-1 rounded-lg border ${
                    thermalConnected
                      ? 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'
                      : 'bg-[#132A42] border-[#445E77] text-[#BDD0E2]'
                  }`}
                >
                  {thermalConnected
                    ? (printerInfo?.transport === 'lan' && printerInfo?.host
                      ? `${printerInfo?.name || 'Thermal Printer'} Connected (LAN ${printerInfo.host}:${printerInfo.port || 9100}, ${printerInfo?.protocol === 'star-graphic' ? 'Star Graphic' : 'ESC/POS'})`
                      : `${printerInfo?.name || 'Thermal Printer'} Connected (${printerInfo?.protocol === 'star-graphic' ? 'Star Graphic' : 'ESC/POS'})`)
                    : (directPrintSupported ? 'Not Connected' : 'Browser Auto-Print')}
                </span>
              </div>
              {/* Wave 6: Role-Based Thermal Printer Routing & Failover Badges */}
              <div
                className="mb-3 flex flex-wrap items-center gap-2"
                data-testid="wave6-printer-role-routing"
              >
                {wave6RoleRoutes.map(({ key, label, route }) => (
                  <span
                    key={key}
                    title={route.failover_reason || `${label}: ${route.printer_name}`}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold"
                    style={{
                      background: '#0D192E',
                      border: `1px solid ${route.failover_used ? '#EF4444' : '#445E77'}`,
                      color: '#F2F7FF',
                    }}
                  >
                    <span className="text-[#BDD0E2]">{label}:</span>
                    <span>{route.printer_name}</span>
                    {route.failover_used && (
                      <span
                        className="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase"
                        style={{ background: '#DC2626', color: '#FFFFFF' }}
                      >
                        Auto-Failover
                      </span>
                    )}
                  </span>
                ))}
              </div>
              {/* Wave 8: Printer Fleet Hardware Telemetry & Replay Queue Strip */}
              <div
                className="mb-3 rounded-xl p-3 space-y-2"
                style={{
                  background: '#0D192E',
                  border: `1px solid ${wave8PrinterFleet.faulted_printers > 0 ? '#EF4444' : '#445E77'}`,
                }}
                data-testid="wave8-printer-fleet-telemetry"
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                      Printer Fleet Hardware Telemetry &amp; Replay Queue
                    </span>
                    <span
                      className="px-2 py-0.5 rounded text-[10px] font-bold uppercase"
                      style={{
                        background: wave8PrinterFleet.fleet_status === 'healthy' ? '#1054AE' : '#0A1829',
                        border: wave8PrinterFleet.fleet_status === 'healthy' ? '1px solid #1054AE' : '1px solid #EF4444',
                        color: '#F2F7FF',
                      }}
                    >
                      {wave8PrinterFleet.fleet_status} · {wave8PrinterFleet.healthy_printers}/{wave8PrinterFleet.total_printers} Online
                    </span>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <SatinButton className="text-xs"
                      size="sm"
                      variant="secondary"
                      onClick={handlePrintTestSlip}
                      data-testid="wave8-fleet-test-ticket-btn"
                    >
                      <TestTube2 className="w-3.5 h-3.5" /> Test Ticket
                    </SatinButton>
                    <SatinButton className="text-xs"
                      size="sm"
                      variant="primary"
                      disabled={replayingFleetQueue || wave8PrinterFleet.replayable_jobs_now === 0}
                      onClick={async () => {
                        if (replayingFleetQueue) return;
                        const targets = asArray(queued).slice(0, 10);
                        if (targets.length === 0) {
                          setToast({ type: 'info', text: 'No Queued Print Jobs To Replay.' });
                          return;
                        }
                        setReplayingFleetQueue(true);
                        try {
                          let succeededCount = 0;
                          for (const job of targets) {
                            const ok = await printJob(job, { silent: false, isReprint: job?.source === 'reprint' });
                            if (ok) succeededCount += 1;
                          }
                          if (succeededCount < targets.length) {
                            const replayProgress = `${succeededCount}/${targets.length}`;
                            setToast({
                              type: 'error',
                              text: `Replayed ${replayProgress} Queued Print Job${targets.length === 1 ? '' : 's'}.`,
                            });
                          } else {
                            setToast({
                              type: 'success',
                              text: `Replayed ${succeededCount} Queued Print Job${succeededCount === 1 ? '' : 's'}.`,
                            });
                          }
                        } finally {
                          setReplayingFleetQueue(false);
                        }
                      }}
                      data-testid="wave8-fleet-replay-queue-btn"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${replayingFleetQueue ? 'animate-spin' : ''}`} />
                      {replayingFleetQueue
                        ? 'Replaying...'
                        : `Replay Queue (${wave8PrinterFleet.replayable_jobs_now}/${wave8PrinterFleet.queued_jobs_total})`}
                    </SatinButton>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {wave8PrinterFleet.printers.map((p) => {
                    const roleLabel = p.role === 'cage' ? 'Cage' : p.role === 'floor' ? 'Floor' : 'Registration';
                    const statusLabel = p.status === 'paper_out'
                      ? 'Paper Out'
                      : p.status === 'cover_open'
                        ? 'Cover Open'
                        : p.status === 'online'
                          ? 'Online'
                          : 'Offline';
                    return (
                      <span
                        key={p.id}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold"
                        style={{
                          background: '#0A1829',
                          border: `1px solid ${p.healthy ? '#445E77' : '#EF4444'}`,
                          color: '#F2F7FF',
                        }}
                      >
                        <span className="text-[#BDD0E2]">{roleLabel}:</span>
                        <span>{p.name}</span>
                        <span
                          className="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase"
                          style={{
                            background: p.healthy ? '#1054AE' : '#0A1829',
                            border: p.healthy ? '1px solid #1054AE' : '1px solid #EF4444',
                            color: '#F2F7FF',
                          }}
                        >
                          {statusLabel}
                        </span>
                      </span>
                    );
                  })}
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                <SatinButton variant="primary"
                  type="button"
                  onClick={handleConnectThermalPrinter}
                  disabled={thermalBusy}
                  className="min-h-[44px] px-3 py-2 rounded-xl text-white text-xs font-bold flex items-center justify-center gap-2 active:scale-[0.98] disabled:opacity-50"
                >
                  <Usb className="w-4 h-4 shrink-0" /> Connect Star TSP100III / USB
                </SatinButton>
                <SatinButton variant={silentAutoPrint ? 'primary' : 'secondary'}
                  type="button"
                  onClick={handleToggleSilentAutoPrint}
                  className={`min-h-[44px] px-3 py-2 rounded-xl border text-xs font-bold flex items-center justify-center gap-2 active:scale-[0.98] ${
                    silentAutoPrint
                      ? 'border-[#1054AE]/50 text-[#F2F7FF]'
                      : 'border-[#445E77] text-[#BDD0E2]'
                  }`}
                >
                  {silentAutoPrint ? <Zap className="w-4 h-4 shrink-0" /> : <ZapOff className="w-4 h-4 shrink-0" />}
                  {silentAutoPrint ? 'Silent Auto-Print: On' : 'Silent Auto-Print: Off'}
                </SatinButton>
                <SatinButton variant="primary"
                  type="button"
                  onClick={handleTestEscPosPrint}
                  disabled={thermalBusy}
                  className="min-h-[44px] px-3 py-2 rounded-xl border border-[#1054AE]/40 text-[#F2F7FF] text-xs font-bold flex items-center justify-center gap-2 active:scale-[0.98] disabled:opacity-50"
                >
                  <Printer className="w-4 h-4 shrink-0" /> Test ESC/POS Print
                </SatinButton>
                <Link
                  href="/commander/displays/cashier-customer"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-h-[44px] px-3 py-2 rounded-xl bg-[#132A42] border border-[#445E77] text-[#F2F7FF] text-xs font-bold flex items-center justify-center gap-2 active:scale-[0.98]"
                >
                  <Monitor className="w-4 h-4 shrink-0" /> Open Customer Display
                </Link>
              </div>

              {/* Router / LAN Star TSP100III (Port 9100) Panel */}
              <div className="mt-3 rounded-xl bg-[#040D18] border border-[#445E77] p-3">
                {desktopLanSupported ? (
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Wifi className="w-4 h-4 text-[#F2F7FF] shrink-0" />
                        <p className="text-xs font-bold text-white">Router / LAN Star TSP100III (TCP 9100)</p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <SatinButton
                          variant="primary"
                          size="sm"
                          data-testid="scan-lan-printers-btn"
                          onClick={handleScanLanPrinters}
                          disabled={lanScanning || thermalBusy}
                          className="min-h-[44px] sm:min-h-[40px] px-3 text-xs font-bold flex items-center justify-center gap-1.5"
                        >
                          {lanScanning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wifi className="w-3.5 h-3.5" />}
                          {lanScanning ? 'Scanning Router...' : 'Scan Router For Star TSP100III'}
                        </SatinButton>
                        {thermalConnected && printerInfo?.transport === 'lan' && (
                          <SatinButton
                            variant="ghost"
                            size="sm"
                            data-testid="disconnect-lan-printer-btn"
                            onClick={handleDisconnectLanPrinter}
                            disabled={thermalBusy}
                            className="min-h-[44px] sm:min-h-[40px] px-3 text-xs font-bold"
                          >
                            Disconnect LAN
                          </SatinButton>
                        )}
                      </div>
                    </div>

                    <form onSubmit={handleConnectLanIpSubmit} className="flex flex-wrap items-center gap-2">
                      <input
                        data-testid="lan-printer-ip-input"
                        aria-label="Printer LAN IP Address"
                        type="text"
                        inputMode="decimal"
                        value={lanHost}
                        onChange={(e) => setLanHost(e.target.value)}
                        placeholder="192.168.1.50"
                        className="flex-1 min-w-[160px] min-h-[40px] rounded-xl bg-[#0A1829] border border-[#445E77] px-3 text-xs text-white"
                      />
                      <input
                        data-testid="lan-printer-port-input"
                        aria-label="Printer LAN Port"
                        type="text"
                        inputMode="text"
                        value={lanPort}
                        onChange={(e) => setLanPort(e.target.value)}
                        placeholder="9100"
                        className="w-20 min-h-[40px] rounded-xl bg-[#0A1829] border border-[#445E77] px-2.5 text-xs text-white"
                      />
                      <SatinButton
                        variant="secondary"
                        size="sm"
                        type="submit"
                        data-testid="connect-lan-printer-btn"
                        disabled={thermalBusy || lanScanning}
                        className="min-h-[44px] sm:min-h-[40px] px-3 text-xs font-bold"
                      >
                        Connect LAN IP
                      </SatinButton>
                    </form>

                    {lanScanNote && (
                      <p className="text-xs text-[#BDD0E2]">{lanScanNote}</p>
                    )}

                    {discoveredLanPrinters.length > 0 && (
                      <div className="space-y-1.5 pt-1" data-testid="discovered-lan-printers">
                        {discoveredLanPrinters.map((p) => (
                          <div
                            key={`${p.host}:${p.port}`}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#0A1829] border border-[#445E77] px-3 py-2"
                          >
                            <div className="min-w-0">
                              <p className="text-xs font-bold text-white truncate">{p.name}</p>
                              <p className="text-[11px] text-[#BDD0E2]">
                                {p.host}:{p.port} &middot; {p.isThermalReceiptPrinter === false ? 'Office / Label' : (p.protocol === 'star-graphic' ? 'Star Graphic' : 'ESC/POS')}
                              </p>
                            </div>
                            <SatinButton
                              variant={p.isThermalReceiptPrinter === false ? 'secondary' : 'primary'}
                              size="sm"
                              data-testid={`connect-discovered-lan-${p.host}`}
                              onClick={() => handleConnectLanPrinter(p)}
                              disabled={thermalBusy}
                              className="min-h-[44px] sm:min-h-[36px] px-3 text-xs font-bold shrink-0"
                            >
                              Connect
                            </SatinButton>
                          </div>
                        ))}
                      </div>
                    )}

                    {(desktopSilentSupported || desktopLanSupported) && (
                      <div className="pt-2 border-t border-[#445E77]/60 space-y-2.5">
                        {desktopSilentSupported && systemPrinters.length > 0 && (
                          <>
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <label htmlFor="desktop-silent-printer-select" className="text-xs font-bold text-[#BDD0E2]">
                                80mm Receipt Printer (Star TSP100III)
                              </label>
                              <select
                                id="desktop-silent-printer-select"
                                data-testid="desktop-silent-printer-select"
                                value={selectedSystemPrinter}
                                onChange={(e) => handleSelectSystemPrinter(e.target.value)}
                                className="min-h-[40px] rounded-xl bg-[#0A1829] border border-[#445E77] px-3 text-xs text-white max-w-full"
                              >
                                <option value="">Auto (Star TSP100III Only)</option>
                                {systemPrinters.map((sp) => (
                                  <option key={sp.name} value={sp.name}>
                                    {sp.displayName || sp.name}{sp.isDefault ? ' (Default)' : ''}
                                  </option>
                                ))}
                              </select>
                            </div>

                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <label htmlFor="desktop-label-printer-select" className="text-xs font-bold text-[#BDD0E2]">
                                Member Sticker Printer (Brother QL)
                              </label>
                              <select
                                id="desktop-label-printer-select"
                                data-testid="desktop-label-printer-select"
                                value={selectedLabelPrinter}
                                onChange={(e) => handleSelectLabelPrinter(e.target.value)}
                                className="min-h-[40px] rounded-xl bg-[#0A1829] border border-[#445E77] px-3 text-xs text-white max-w-full"
                              >
                                <option value="">Auto (Brother QL First)</option>
                                {systemPrinters.map((sp) => (
                                  <option key={`lbl-${sp.name}`} value={sp.name}>
                                    {sp.displayName || sp.name}{sp.isDefault ? ' (Default)' : ''}
                                  </option>
                                ))}
                              </select>
                            </div>
                          </>
                        )}

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <input
                              type="text"
                              value={brotherQlHost}
                              onChange={(e) => {
                                setBrotherQlHost(e.target.value);
                                setSavedBrotherQlHost(e.target.value);
                              }}
                              placeholder="Brother QL LAN IP (Optional)"
                              aria-label="Brother QL LAN IP Address"
                              className="min-h-[36px] rounded-xl bg-[#0A1829] border border-[#445E77] px-3 text-xs text-white w-52"
                            />
                            <SatinButton
                              variant="secondary"
                              size="sm"
                              type="button"
                              disabled={checkingBrotherRoll || !brotherQlHost.trim()}
                              onClick={() => handleCheckBrotherRoll()}
                            >
                              {checkingBrotherRoll ? 'Checking Roll...' : 'Check Roll Width'}
                            </SatinButton>
                          </div>
                          <SatinButton
                            variant="secondary"
                            size="sm"
                            type="button"
                            disabled={printingTestSticker}
                            onClick={handlePrintTestSticker}
                          >
                            {printingTestSticker ? 'Printing Test...' : 'Print Test Sticker'}
                          </SatinButton>
                        </div>

                        {brotherRollStatus?.warning && (
                          <div
                            role="alert"
                            className="rounded-xl border border-[#EF4444]/60 bg-[#EF4444]/10 px-3 py-2 text-xs font-semibold text-[#FCA5A5]"
                          >
                            {brotherRollStatus.warning}
                          </div>
                        )}
                        {brotherRollStatus?.ok && brotherRollStatus?.is62mm && !brotherRollStatus?.warning && (
                          <div className="rounded-xl border border-[#1054AE]/60 bg-[#0C55C0]/15 px-3 py-2 text-xs font-semibold text-[#F2F7FF]">
                            Brother QL Ready: {brotherRollStatus.loadedWidthMm || 62}mm Continuous Roll ({brotherRollStatus.printerModel || brotherRollStatus.host})
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      <Wifi className="w-4 h-4 text-[#F2F7FF] shrink-0" />
                      <p className="text-xs text-[#BDD0E2]">
                        Router-Connected Star TSP100III (Port 9100): Keep Club Commander Desktop Running To Scan Your Router And Print Directly From This Browser.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 min-w-0 sm:shrink-0">
                      <SatinButton
                        variant="primary"
                        size="sm"
                        type="button"
                        data-testid="retry-local-bridge-btn"
                        onClick={handleRetryLocalBridge}
                        disabled={lanScanning || thermalBusy}
                        className="min-h-[44px] sm:min-h-[40px] px-3 text-xs font-bold flex items-center justify-center gap-1.5"
                      >
                        {lanScanning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wifi className="w-3.5 h-3.5" />}
                        {lanScanning ? 'Checking Bridge...' : 'Connect Local Bridge'}
                      </SatinButton>
                      <Link
                        href="/commander/downloads"
                        className="min-h-[40px] px-3 rounded-xl bg-[#132A42] border border-[#445E77] text-xs font-bold text-[#F2F7FF] inline-flex items-center justify-center shrink-0"
                      >
                        Get Desktop App
                      </Link>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Casino Tournament Templates, Live Star Health, POS Calibration & Setup Guide */}
            <PrintStationPosControls
              venueName={venueName}
              venueLogoUrl={receiptBrand?.venueId === venueId ? receiptBrand.logoUrl : undefined}
              printerInfo={printerInfo}
              desktopLanSupported={desktopLanSupported}
              onToast={setToast}
            />

            {/* Station Routing */}
            <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4">
              <div className="flex items-center gap-3">
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-bold text-white">Station Routing</p>
                  <p className="text-xs text-[#BDD0E2] mt-0.5">
                    {stationFilterActive
                      ? `${station.name || 'This Printer'} Pulls ${
                        station.tables.length > 0 ? `Tables ${formatTableList(station.tables)}` : 'Selected Job Types'
                      }${station.tables.length > 0 && station.includeUnrouted ? ', Plus Jobs With No Table' : ''}.`
                      : 'This Printer Pulls Every Job In The Venue.'}
                  </p>
                </div>
                <SatinButton variant="secondary"
                  onClick={() => setStationOpen(o => !o)}
                  className="min-h-[44px] px-4 rounded-xl text-sm font-bold text-[#F2F7FF] active:scale-[0.98]"
                >
                  {stationOpen ? 'Close' : 'Set Up'}
                </SatinButton>
              </div>

              {stationOpen && (
                <div className="mt-4 space-y-3 border-t border-[#445E77] pt-4">
                  <div>
                    <label className="text-xs font-bold text-[#BDD0E2] block mb-1" htmlFor="station-name">
                      Station Name
                    </label>
                    <input
                      id="station-name"
                      type="text"
                      value={stationDraft.name}
                      onChange={e => setStationDraft(d => ({ ...d, name: e.target.value }))}
                      placeholder="Main Room Printer"
                      className="w-full min-h-[44px] rounded-xl bg-[#040D18] border border-[#445E77] px-3 text-sm text-white"
                    />
                  </div>

                  <div>
                    <label className="text-xs font-bold text-[#BDD0E2] block mb-1" htmlFor="station-tables">
                      Tables (Blank Means Every Table)
                    </label>
                    <input
                      id="station-tables"
                      type="text"
                      inputMode="text"
                      value={stationDraft.tables}
                      onChange={e => setStationDraft(d => ({ ...d, tables: e.target.value }))}
                      placeholder="1-12, 20"
                      className="w-full min-h-[44px] rounded-xl bg-[#040D18] border border-[#445E77] px-3 text-sm text-white"
                    />
                    <p className="text-xs text-[#BDD0E2] mt-1">
                      Ranges And Lists Both Work. Example: 1-12, 20, 21
                    </p>
                  </div>

                  <div>
                    <p className="text-xs font-bold text-[#BDD0E2] mb-2">Job Types (None Selected Means All)</p>
                    <div className="flex flex-wrap gap-2">
                      {Object.keys(JOB_TYPE_LABELS).map(type => {
                        const on = (stationDraft.jobTypes || []).includes(type);
                        return (
                          <SatinButton variant={on ? 'primary' : 'secondary'}
                            key={type}
                            onClick={() => toggleDraftType(type)}
                            className={`min-h-[44px] sm:min-h-[40px] px-3 rounded-xl text-xs font-bold active:scale-[0.98] ${
                              on ? 'text-white' : 'border border-[#445E77] text-[#BDD0E2]'
                            }`}
                          >
                            {JOB_TYPE_LABELS[type]}
                          </SatinButton>
                        );
                      })}
                    </div>
                  </div>

                  <label className="flex items-center gap-3 text-sm text-[#F2F7FF]">
                    <input
                      type="checkbox"
                      checked={stationDraft.includeUnrouted !== false}
                      onChange={e => setStationDraft(d => ({ ...d, includeUnrouted: e.target.checked }))}
                      className="w-5 h-5"
                    />
                    Also Print Jobs That Have No Table
                  </label>
                  <p className="text-xs text-[#BDD0E2]">
                    Payouts And Chip Race Cards Carry No Table Number. Leave This On At One Station At Least, Or Nothing Will Print Them.
                  </p>

                  <div className="flex flex-wrap gap-2 pt-1">
                    <SatinButton variant="primary"
                      onClick={saveStation}
                      className="flex-1 min-w-[120px] min-h-[44px] rounded-xl text-white text-sm font-bold active:scale-[0.98]"
                    >
                      Save Station
                    </SatinButton>
                    <SatinButton variant="secondary"
                      onClick={clearStationFilter}
                      className="flex-1 min-w-[120px] min-h-[44px] rounded-xl text-[#F2F7FF] text-sm font-bold active:scale-[0.98]"
                    >
                      Pull Every Job
                    </SatinButton>
                  </div>
                </div>
              )}
            </div>

            {/* Auto Print Toggle */}
            <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 flex items-center gap-3">
              <div className="flex-1 min-w-0">
                <p className="text-sm font-bold text-white">Auto Print</p>
                <p className="text-xs text-[#BDD0E2] mt-0.5">
                  {autoPrint
                    ? 'New Jobs Print The Moment They Arrive.'
                    : 'Jobs Wait Here Until You Tap Print.'}
                </p>
              </div>
              <SatinButton variant={autoPrint ? 'primary' : 'secondary'}
                onClick={toggleAutoPrint}
                className={`min-h-[44px] px-4 rounded-xl text-sm font-bold flex items-center gap-2 active:scale-[0.98] ${
                  autoPrint
                    ? 'text-white'
                    : 'text-[#BDD0E2]'
                }`}
              >
                {autoPrint ? <Zap className="w-4 h-4" /> : <ZapOff className="w-4 h-4" />}
                {autoPrint ? 'On' : 'Off'}
              </SatinButton>
            </div>

            {/* Toast */}
            {toast && (
              <div
                className={`rounded-xl px-4 py-3 text-sm font-semibold flex items-center gap-2 ${
                  toast.type === 'success'
                    ? 'bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/40'
                    : 'bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/40'
                }`}
              >
                {toast.type === 'success' ? <Check className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
                {toast.text}
              </div>
            )}

            {/* Tabs */}
            <div className="flex flex-wrap gap-2">
              {[
                { key: 'queue', label: `Queue (${queued.length.toLocaleString()})` },
                {
                  key: 'all',
                  label: `All Jobs (${allQueued.length.toLocaleString()})${notMineCount > 0 ? ` +${notMineCount}` : ''}`,
                },
                { key: 'review', label: 'Needs Review' },
                { key: 'recent', label: 'Recent' },
              ].map(t => (
                <SatinButton variant={tab === t.key ? 'primary' : 'secondary'}
                  key={t.key}
                  onClick={() => setTab(t.key)}
                  className={`flex-1 px-1.5 min-h-[44px] rounded-xl text-sm font-bold active:scale-[0.98] ${
                    tab === t.key
                      ? 'text-white'
                      : 'border border-[#445E77] text-[#BDD0E2]'
                  }`}
                >
                  {t.label}
                </SatinButton>
              ))}
            </div>

            {tab === 'queue' && oldSlips.length > 0 && (
              <div role="status" data-testid="print-station-old-slips" className="rounded-xl px-4 py-3 text-sm text-[#F2F7FF] bg-[#1054AE]/15 border border-[#1054AE]/40 flex flex-wrap items-center justify-between gap-3">
                <span>{`Old Slips Held: ${oldSlips.length}`}. Slips More Than 6 Hours Old Never Print By Themselves. Print Any You Still Need, Then Close The Rest</span>
                <SatinButton variant="secondary" size="sm" disabled={Boolean(busyId)} onClick={closeOldSlips} className="min-h-[44px]">Close Old Slips</SatinButton>
              </div>
            )}

            {/* List */}
            {loading ? (
              <div className="flex items-center justify-center py-16">
                <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" />
              </div>
            ) : list.length === 0 ? (
              <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-8 text-center">
                <Layers className="w-10 h-10 text-[#7F97B0] mx-auto mb-3" />
                <p className="text-base font-bold text-white">
                  {tab === 'queue' ? 'No Cards Waiting.'
                    : tab === 'all' ? 'Nothing Queued Anywhere In The Venue.'
                      : tab === 'review' ? 'No Open Print Reviews.' : 'Nothing Printed Yet.'}
                </p>
                <p className="text-sm text-[#BDD0E2] mt-2 leading-relaxed">
                  {tab === 'queue'
                    ? (stationFilterActive
                      ? 'Nothing Waiting For This Station. Check All Jobs For Work Routed Elsewhere.'
                      : 'Seat Change Cards Will Appear Here Automatically When A Table Breaks.')
                    : tab === 'all'
                      ? 'Every Queued Job In This Venue Appears Here, Whichever Station It Belongs To.'
                      : tab === 'review' ? 'Jobs With Uncertain Printer Delivery Appear Here.' : 'Printed And Voided Jobs From This Venue Show Up Here.'}
                </p>
              </div>
            ) : (
              <div className="space-y-3" data-tick={nowTick}>
                {list.map(renderJob)}
              </div>
            )}
          </div>
        </div>

        {/* ─── Quick-Print Modals ─────────────────────────────────── */}
        {quickModal === 'cash_seat' && (
          <div role="dialog" aria-modal="true" className="fixed inset-0 bg-black/80 z-50 flex items-center justify-center p-4" onClick={() => setQuickModal(null)}>
            <form onSubmit={handlePrintCashSeat} onClick={e => e.stopPropagation()} className="bg-[#0A1829] border border-[#445E77] rounded-2xl w-full max-w-md p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-bold text-white">Print Cash Game Seat Slip</h2>
                <button type="button" onClick={() => setQuickModal(null)} aria-label="Close" className="text-[#BDD0E2]"><X className="w-5 h-5" /></button>
              </div>
              <div>
                <label className="block text-xs font-bold text-[#BDD0E2] mb-1">Player Name</label>
                <input
                  type="text"
                  value={cashForm.player_name}
                  onChange={e => setCashForm(f => ({ ...f, player_name: e.target.value }))}
                  placeholder="Player Name"
                  className="w-full min-h-[42px] rounded-xl bg-[#040D18] border border-[#445E77] px-3 text-sm text-white"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-bold text-[#BDD0E2] mb-1">Game Type</label>
                  <input
                    type="text"
                    value={cashForm.game_type}
                    onChange={e => setCashForm(f => ({ ...f, game_type: e.target.value }))}
                    placeholder="NLH"
                    className="w-full min-h-[42px] rounded-xl bg-[#040D18] border border-[#445E77] px-3 text-sm text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-[#BDD0E2] mb-1">Stakes</label>
                  <input
                    type="text"
                    value={cashForm.stakes}
                    onChange={e => setCashForm(f => ({ ...f, stakes: e.target.value }))}
                    placeholder="$1/$2"
                    className="w-full min-h-[42px] rounded-xl bg-[#040D18] border border-[#445E77] px-3 text-sm text-white"
                  />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-xs font-bold text-[#BDD0E2] mb-1">Table</label>
                  <input
                    type="text"
                    value={cashForm.table_number}
                    onChange={e => setCashForm(f => ({ ...f, table_number: e.target.value }))}
                    className="w-full min-h-[42px] rounded-xl bg-[#040D18] border border-[#445E77] px-3 text-sm text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-[#BDD0E2] mb-1">Seat</label>
                  <input
                    type="text"
                    value={cashForm.seat_number}
                    onChange={e => setCashForm(f => ({ ...f, seat_number: e.target.value }))}
                    className="w-full min-h-[42px] rounded-xl bg-[#040D18] border border-[#445E77] px-3 text-sm text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-[#BDD0E2] mb-1">Buy-In ($)</label>
                  <input
                    type="text"
                    value={cashForm.buyin_amount}
                    onChange={e => setCashForm(f => ({ ...f, buyin_amount: e.target.value }))}
                    placeholder="300"
                    className="w-full min-h-[42px] rounded-xl bg-[#040D18] border border-[#445E77] px-3 text-sm text-white"
                  />
                </div>
              </div>
              <SatinButton variant="primary" type="submit" className="w-full min-h-[44px] rounded-xl text-white text-sm font-bold">
                Print 80mm Cash Seat Receipt
              </SatinButton>
            </form>
          </div>
        )}

        {quickModal === 'member_card' && (
          <div role="dialog" aria-modal="true" className="fixed inset-0 bg-black/80 z-50 flex items-center justify-center p-4" onClick={() => setQuickModal(null)}>
            <div onClick={e => e.stopPropagation()} className="bg-[#0A1829] border border-[#445E77] rounded-2xl w-full max-w-md p-5 space-y-3 max-h-[85vh] flex flex-col">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-bold text-white">Print Member Club Card With QR</h2>
                <button type="button" onClick={() => setQuickModal(null)} aria-label="Close" className="text-[#BDD0E2]"><X className="w-5 h-5" /></button>
              </div>
              <input
                type="text"
                value={memberSearch}
                onChange={e => setMemberSearch(e.target.value)}
                placeholder="Search Member Name Or Number..."
                className="w-full min-h-[42px] rounded-xl bg-[#040D18] border border-[#445E77] px-3 text-sm text-white"
              />
              <div className="flex-1 overflow-y-auto space-y-2">
                {quickLoading ? (
                  <div className="py-8 text-center"><Loader2 className="w-6 h-6 text-[#F2F7FF] animate-spin mx-auto" /></div>
                ) : filteredMembers.length === 0 ? (
                  <p className="text-sm text-[#BDD0E2] text-center py-6">No Members Found</p>
                ) : (
                  filteredMembers.slice(0, 25).map(m => (
                    <div key={m.id} className="bg-[#040D18] border border-[#445E77] rounded-xl p-3 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-white truncate">{`${m.first_name || ''} ${m.last_name || ''}`.trim() || 'Member'}</p>
                        <p className="text-xs text-[#BDD0E2]">#{m.member_number || m.id} · {m.membership_tier || 'Member'}</p>
                      </div>
                      <SatinButton variant="primary"
                        onClick={() => handlePrintMemberCard(m.id)}
                        className="px-3 py-2 rounded-lg text-white text-xs font-bold shrink-0"
                      >
                        Print Card
                      </SatinButton>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}

        <SatinDialog
          id="print-station-tournament-slip"
          open={['tournament_seat_addon', 'bag_and_tag', 'bounty_reentry_voucher', 'payout_w2g_slip', 'satellite_voucher', 'vault_bag_manifest', 'wristband_slip', 'express_payout_pass', 'tax_forms_5754', 'bilingual_structure', 'final_table_deal_receipt', 'fast_track_prereg', 'annual_win_loss', 'winner_press_results'].includes(quickModal)}
          onDismiss={() => setQuickModal(null)}
          onClose={() => setQuickModal(null)}
          className="bg-[#0A1829] border border-[#445E77] rounded-2xl w-full max-w-2xl p-5 space-y-4 max-h-[90vh] overflow-y-auto"
        >
        <div
          data-testid="print-station-bilingual-toggle-bar"
          className="flex items-center justify-between gap-2 flex-wrap rounded-xl bg-[#0D192E] border border-[#1E3A5F] px-3 py-2"
        >
          <span className="text-xs font-bold text-[#A9BDD1]">
            Bilingual Print Language ({translatePublicTournamentLabel('Official Structure Sheet', structurePrintLang)})
          </span>
          <div className="flex items-center gap-1.5">
            <SatinButton
              variant={structurePrintLang === 'en' ? 'primary' : 'secondary'}
              size="sm"
              type="button"
              pressed={structurePrintLang === 'en'}
              data-testid="print-station-lang-en-btn"
              onClick={() => setStructurePrintLang('en')}
              className="min-h-[44px] sm:min-h-[36px] px-3 text-xs font-extrabold"
            >
              EN
            </SatinButton>
            <SatinButton
              variant={structurePrintLang === 'es' ? 'primary' : 'secondary'}
              size="sm"
              type="button"
              pressed={structurePrintLang === 'es'}
              data-testid="print-station-lang-es-btn"
              onClick={() => setStructurePrintLang('es')}
              className="min-h-[44px] sm:min-h-[36px] px-3 text-xs font-extrabold"
            >
              ES
            </SatinButton>
          </div>
        </div>
        {quickModal === 'tournament_seat_addon' && (
            <form onSubmit={(e) => handlePrintTournamentThermalSlip('tournament_seat_addon', e)} className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-bold text-white">Tournament Seat + Dealer Add-On Receipt (80mm)</h2>
                <button type="button" onClick={() => setQuickModal(null)} aria-label="Close" className="text-[#A9BDD1]"><X className="w-5 h-5" /></button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2.5">
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Player Name</label>
                    <input type="text" value={seatAddonForm.player_name} onChange={(e) => setSeatAddonForm((f) => ({ ...f, player_name: e.target.value }))} placeholder="Player Name" className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Tournament</label>
                      <input type="text" value={seatAddonForm.tournament_name} onChange={(e) => setSeatAddonForm((f) => ({ ...f, tournament_name: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Flight</label>
                      <input type="text" value={seatAddonForm.flight_label} onChange={(e) => setSeatAddonForm((f) => ({ ...f, flight_label: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Table #</label>
                      <input type="text" value={seatAddonForm.table_number} onChange={(e) => setSeatAddonForm((f) => ({ ...f, table_number: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Seat #</label>
                      <input type="text" value={seatAddonForm.seat_number} onChange={(e) => setSeatAddonForm((f) => ({ ...f, seat_number: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Buy-In ($)</label>
                      <input type="number" value={seatAddonForm.buyin_amount} onChange={(e) => setSeatAddonForm((f) => ({ ...f, buyin_amount: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Entry Fee ($)</label>
                      <input type="number" value={seatAddonForm.buyin_fee} onChange={(e) => setSeatAddonForm((f) => ({ ...f, buyin_fee: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Start Chips</label>
                      <input type="number" value={seatAddonForm.starting_chips} onChange={(e) => setSeatAddonForm((f) => ({ ...f, starting_chips: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Add-On ($)</label>
                      <input type="number" value={seatAddonForm.dealer_addon_cost} onChange={(e) => setSeatAddonForm((f) => ({ ...f, dealer_addon_cost: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Add-On Chips</label>
                      <input type="number" value={seatAddonForm.dealer_addon_chips} onChange={(e) => setSeatAddonForm((f) => ({ ...f, dealer_addon_chips: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                  </div>
                </div>
                <div className="bg-white text-black rounded-xl p-4 font-sans text-xs space-y-2 border-2 border-[#445E77]">
                  <p className="text-center font-black uppercase text-sm">{venueName || 'Poker Room'}</p>
                  <p className="text-center font-extrabold uppercase border-y-2 border-black py-1">Tournament Seat &amp; Dealer Add-On</p>
                  <p className="text-center font-bold">{seatAddonForm.tournament_name}{seatAddonForm.flight_label ? ` · ${seatAddonForm.flight_label}` : ''}</p>
                  <p className="text-center font-black text-base uppercase">{seatAddonForm.player_name || 'PLAYER NAME'}</p>
                  <div className="grid grid-cols-2 gap-3 px-4">
                    <div className="border-2 border-black text-center py-1"><div className="text-[10px] font-bold uppercase">Table</div><div className="text-xl font-black">{seatAddonForm.table_number || '--'}</div></div>
                    <div className="border-2 border-black text-center py-1"><div className="text-[10px] font-bold uppercase">Seat</div><div className="text-xl font-black">{seatAddonForm.seat_number || '--'}</div></div>
                  </div>
                  <div className="border-t border-dashed border-black pt-1.5 space-y-1">
                    <div className="flex justify-between"><span>Buy-In + Fee:</span><span className="font-bold">${(Number(seatAddonForm.buyin_amount || 0) + Number(seatAddonForm.buyin_fee || 0)).toLocaleString()}</span></div>
                    <div className="flex justify-between"><span>Dealer Add-On:</span><span className="font-bold">${Number(seatAddonForm.dealer_addon_cost || 0).toLocaleString()} (+{Number(seatAddonForm.dealer_addon_chips || 0).toLocaleString()})</span></div>
                    <div className="flex justify-between font-black border-t border-black pt-1"><span>Total Paid:</span><span>${(Number(seatAddonForm.buyin_amount || 0) + Number(seatAddonForm.buyin_fee || 0) + Number(seatAddonForm.dealer_addon_cost || 0)).toLocaleString()}</span></div>
                    <div className="flex justify-between font-bold"><span>Total Stack:</span><span>{(Number(seatAddonForm.starting_chips || 0) + Number(seatAddonForm.dealer_addon_chips || 0)).toLocaleString()} Chips</span></div>
                  </div>
                </div>
              </div>
              <SatinButton variant="primary" type="submit" className="w-full px-2 min-h-[44px] rounded-xl text-white text-sm font-bold">
                Print 80mm Tournament Seat + Dealer Add-On Receipt
              </SatinButton>
            </form>
        )}

        {quickModal === 'bag_and_tag' && (
            <form onSubmit={(e) => handlePrintTournamentThermalSlip('bag_and_tag', e)} className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-bold text-white">Bag &amp; Tag Chip-Bag Label (80mm)</h2>
                <button type="button" onClick={() => setQuickModal(null)} aria-label="Close" className="text-[#A9BDD1]"><X className="w-5 h-5" /></button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2.5">
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Player Name</label>
                    <input type="text" value={bagTagForm.player_name} onChange={(e) => setBagTagForm((f) => ({ ...f, player_name: e.target.value }))} placeholder="Player Name" className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Tournament</label>
                      <input type="text" value={bagTagForm.tournament_name} onChange={(e) => setBagTagForm((f) => ({ ...f, tournament_name: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Flight</label>
                      <input type="text" value={bagTagForm.flight_label} onChange={(e) => setBagTagForm((f) => ({ ...f, flight_label: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Exact Chips</label>
                      <input type="number" value={bagTagForm.exact_chips} onChange={(e) => setBagTagForm((f) => ({ ...f, exact_chips: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Bag # (Optional)</label>
                      <input type="text" value={bagTagForm.bag_number} onChange={(e) => setBagTagForm((f) => ({ ...f, bag_number: e.target.value }))} placeholder="104" className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Day 2 Table</label>
                      <input type="text" value={bagTagForm.day2_table} onChange={(e) => setBagTagForm((f) => ({ ...f, day2_table: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Day 2 Seat</label>
                      <input type="text" value={bagTagForm.day2_seat} onChange={(e) => setBagTagForm((f) => ({ ...f, day2_seat: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Day 2 Resume Time</label>
                    <input type="text" value={bagTagForm.resume_time} onChange={(e) => setBagTagForm((f) => ({ ...f, resume_time: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                </div>
                <div className="bg-white text-black rounded-xl p-4 font-sans text-xs space-y-2 border-2 border-[#445E77]">
                  <p className="text-center font-black uppercase text-sm">{venueName || 'Poker Room'}</p>
                  <p className="text-center font-extrabold uppercase border-y-2 border-black py-1">Bag &amp; Tag Chip-Bag Label</p>
                  <p className="text-center font-bold">{bagTagForm.tournament_name} · {bagTagForm.flight_label}</p>
                  <p className="text-center font-black text-base uppercase">{bagTagForm.player_name || 'PLAYER NAME'}</p>
                  <div className="border-y border-black py-1.5 text-center">
                    <div className="text-[10px] font-bold uppercase">Exact Bagged Chips</div>
                    <div className="text-2xl font-mono font-black">{Number(bagTagForm.exact_chips || 0).toLocaleString()}</div>
                  </div>
                  <div className="grid grid-cols-2 gap-3 px-4">
                    <div className="border-2 border-black text-center py-1"><div className="text-[10px] font-bold uppercase">Day 2 Table</div><div className="text-lg font-black">{bagTagForm.day2_table || 'TBD'}</div></div>
                    <div className="border-2 border-black text-center py-1"><div className="text-[10px] font-bold uppercase">Day 2 Seat</div><div className="text-lg font-black">{bagTagForm.day2_seat || 'TBD'}</div></div>
                  </div>
                  <div className="pt-2 space-y-3">
                    <div className="border-b border-black pt-3 text-[10px] font-bold uppercase">Player Verification Signature</div>
                    <div className="border-b border-black pt-3 text-[10px] font-bold uppercase">Dealer / Floor Verification Signature</div>
                  </div>
                </div>
              </div>
              <SatinButton variant="primary" type="submit" className="w-full min-h-[44px] rounded-xl text-white text-sm font-bold">
                Print 80mm Bag &amp; Tag Chip-Bag Label
              </SatinButton>
            </form>
        )}

        {quickModal === 'bounty_reentry_voucher' && (
            <form onSubmit={(e) => handlePrintTournamentThermalSlip('bounty_reentry_voucher', e)} className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-bold text-white">Bounty / Re-Entry Voucher (80mm)</h2>
                <button type="button" onClick={() => setQuickModal(null)} aria-label="Close" className="text-[#A9BDD1]"><X className="w-5 h-5" /></button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2.5">
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Voucher Type</label>
                    <select value={voucherForm.voucher_type} onChange={(e) => setVoucherForm((f) => ({ ...f, voucher_type: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white">
                      <option value="bounty">Bounty Knockout Voucher</option>
                      <option value="mystery_bounty">Mystery Bounty Pull Ticket</option>
                      <option value="reentry">Tournament Re-Entry Voucher</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Player Name</label>
                    <input type="text" value={voucherForm.player_name} onChange={(e) => setVoucherForm((f) => ({ ...f, player_name: e.target.value }))} placeholder="Player Name" className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Tournament</label>
                    <input type="text" value={voucherForm.tournament_name} onChange={(e) => setVoucherForm((f) => ({ ...f, tournament_name: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Table #</label>
                      <input type="text" value={voucherForm.table_number} onChange={(e) => setVoucherForm((f) => ({ ...f, table_number: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Seat #</label>
                      <input type="text" value={voucherForm.seat_number} onChange={(e) => setVoucherForm((f) => ({ ...f, seat_number: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Value ($)</label>
                      <input type="number" value={voucherForm.amount} onChange={(e) => setVoucherForm((f) => ({ ...f, amount: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Quantity</label>
                      <input type="number" min="1" value={voucherForm.quantity} onChange={(e) => setVoucherForm((f) => ({ ...f, quantity: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                  </div>
                </div>
                <div className="bg-white text-black rounded-xl p-4 font-sans text-xs space-y-2 border-2 border-[#445E77]">
                  <p className="text-center font-black uppercase text-sm">{venueName || 'Poker Room'}</p>
                  <p className="text-center font-extrabold uppercase border-y-2 border-black py-1">
                    {voucherForm.voucher_type === 'reentry' ? 'Tournament Re-Entry Voucher' : voucherForm.voucher_type === 'mystery_bounty' ? 'Mystery Bounty Pull Ticket' : 'Bounty Knockout Voucher'}
                  </p>
                  <p className="text-center font-bold">{voucherForm.tournament_name}</p>
                  <p className="text-center font-black text-base uppercase">{voucherForm.player_name || 'PLAYER NAME'}</p>
                  <div className="border-t border-dashed border-black pt-2 space-y-1">
                    <div className="flex justify-between"><span>Table / Seat:</span><span className="font-bold">Table {voucherForm.table_number || '--'} · Seat {voucherForm.seat_number || '--'}</span></div>
                    <div className="flex justify-between"><span>Quantity:</span><span className="font-bold">{Number(voucherForm.quantity || 1)} × Voucher</span></div>
                    {Number(voucherForm.amount || 0) > 0 && (
                      <div className="flex justify-between font-black text-sm"><span>Voucher Value:</span><span>${Number(voucherForm.amount || 0).toLocaleString()}</span></div>
                    )}
                  </div>
                  <div className="border-b border-black pt-5 text-[10px] font-bold uppercase">Floor / Cashier Authorization</div>
                </div>
              </div>
              <SatinButton variant="primary" type="submit" className="w-full min-h-[44px] rounded-xl text-white text-sm font-bold">
                Print 80mm Bounty / Re-Entry Voucher
              </SatinButton>
            </form>
        )}

        {quickModal === 'payout_w2g_slip' && (() => {
          const grossVal = Number(payoutSlipForm.gross_payout || 0);
          const buyinVal = Number(payoutSlipForm.buyin_amount || 0);
          const withheldVal = Number(payoutSlipForm.federal_withheld || 0);
          const netVal = Math.max(0, grossVal - buyinVal);
          const w2gFlag = isReportable('tournament_win', netVal);
          return (
              <form onSubmit={(e) => handlePrintTournamentThermalSlip('payout_w2g_slip', e)} className="space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-base font-bold text-white">Payout &amp; IRS W-2G Compliance Slip (80mm)</h2>
                  <button type="button" onClick={() => setQuickModal(null)} aria-label="Close" className="text-[#A9BDD1]"><X className="w-5 h-5" /></button>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-2.5">
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Winner Name</label>
                      <input type="text" value={payoutSlipForm.player_name} onChange={(e) => setPayoutSlipForm((f) => ({ ...f, player_name: e.target.value }))} placeholder="Winner Name" className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      <div className="col-span-2">
                        <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Tournament</label>
                        <input type="text" value={payoutSlipForm.tournament_name} onChange={(e) => setPayoutSlipForm((f) => ({ ...f, tournament_name: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                      </div>
                      <div>
                        <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Place</label>
                        <input type="number" min="1" value={payoutSlipForm.finish_position} onChange={(e) => setPayoutSlipForm((f) => ({ ...f, finish_position: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                      </div>
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Gross ($)</label>
                        <input type="number" value={payoutSlipForm.gross_payout} onChange={(e) => setPayoutSlipForm((f) => ({ ...f, gross_payout: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                      </div>
                      <div>
                        <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Buy-In ($)</label>
                        <input type="number" value={payoutSlipForm.buyin_amount} onChange={(e) => setPayoutSlipForm((f) => ({ ...f, buyin_amount: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                      </div>
                      <div>
                        <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Withheld ($)</label>
                        <input type="number" value={payoutSlipForm.federal_withheld} onChange={(e) => setPayoutSlipForm((f) => ({ ...f, federal_withheld: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                      </div>
                    </div>
                    {w2gFlag && (
                      <div className="rounded-xl bg-[#EF4444]/15 border border-[#EF4444] p-3 text-xs font-bold text-[#F2F7FF]">
                        Auto-Flagged: Net Profit (${netVal.toLocaleString()}) Exceeds $5,000 IRS Form W-2G Threshold.
                      </div>
                    )}
                  </div>
                  <div className="bg-white text-black rounded-xl p-4 font-sans text-xs space-y-2 border-2 border-[#445E77]">
                    <p className="text-center font-black uppercase text-sm">{venueName || 'Poker Room'}</p>
                    <p className="text-center font-extrabold uppercase border-y-2 border-black py-1">Tournament Payout &amp; Tax Slip</p>
                    <p className="text-center font-bold">{payoutSlipForm.tournament_name} · #{payoutSlipForm.finish_position || '--'}</p>
                    <p className="text-center font-black text-base uppercase">{payoutSlipForm.player_name || 'WINNER NAME'}</p>
                    <div className="border-t border-dashed border-black pt-1.5 space-y-1">
                      <div className="flex justify-between"><span>Gross Payout:</span><span className="font-bold">${grossVal.toLocaleString('en-US', { minimumFractionDigits: 2 })}</span></div>
                      <div className="flex justify-between"><span>Less Buy-In:</span><span>${buyinVal.toLocaleString('en-US', { minimumFractionDigits: 2 })}</span></div>
                      <div className="flex justify-between font-bold"><span>Net Profit:</span><span>${netVal.toLocaleString('en-US', { minimumFractionDigits: 2 })}</span></div>
                      <div className="flex justify-between font-black border-t border-black pt-1 text-sm"><span>Disbursement:</span><span>${Math.max(0, grossVal - withheldVal).toLocaleString('en-US', { minimumFractionDigits: 2 })}</span></div>
                    </div>
                    {w2gFlag ? (
                      <div className="border-2 border-black p-1.5 text-center font-black text-[11px] uppercase">
                        IRS Form W-2G Required · Net &gt; $5,000
                      </div>
                    ) : (
                      <p className="text-center text-[10px]">Below $5,000 W-2G Reporting Threshold</p>
                    )}
                    <div className="border-b border-black pt-3 text-[10px] font-bold uppercase">Winner Signature</div>
                    <div className="border-b border-black pt-3 text-[10px] font-bold uppercase">Cage / Director Signature</div>
                  </div>
                </div>
                <SatinButton variant="primary" type="submit" className="w-full min-h-[44px] rounded-xl text-white text-sm font-bold">
                  Print 80mm Payout &amp; W-2G Compliance Slip
                </SatinButton>
              </form>
          );
        })()}

        {quickModal === 'satellite_voucher' && (() => {
          const previewCode = satVoucherForm.voucher_code.trim() || 'SAT-PREVIEW';
          let previewQrUrl = '';
          try {
            const svg = generateQrSvg(`CMD-SAT:${previewCode}:${satVoucherForm.target_event_name || 'TARGET'}`, {
              size: 112,
              quietZone: 3,
              fg: '#0A1829',
              bg: '#FFFFFF',
              title: 'Satellite Seat Award Voucher QR',
            });
            previewQrUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
          } catch {
            previewQrUrl = '';
          }
          return (
            <form onSubmit={(e) => handlePrintTournamentThermalSlip('satellite_voucher', e)} className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-bold text-white">Satellite Seat Award Voucher (80mm + QR)</h2>
                <SatinButton variant="ghost" size="sm" type="button" onClick={() => setQuickModal(null)} aria-label="Close" className="p-1.5 text-[#A9BDD1]">
                  <X className="w-5 h-5" />
                </SatinButton>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2.5">
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Seat Winner Name</label>
                    <input type="text" value={satVoucherForm.player_name} onChange={(e) => setSatVoucherForm((f) => ({ ...f, player_name: e.target.value }))} placeholder="Winner Name" className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Satellite Event</label>
                    <input type="text" value={satVoucherForm.tournament_name} onChange={(e) => setSatVoucherForm((f) => ({ ...f, tournament_name: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Awarded Target Event</label>
                    <input type="text" value={satVoucherForm.target_event_name} onChange={(e) => setSatVoucherForm((f) => ({ ...f, target_event_name: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Seat Value ($)</label>
                      <input type="number" value={satVoucherForm.seat_value} onChange={(e) => setSatVoucherForm((f) => ({ ...f, seat_value: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Odd-Chip Cash ($)</label>
                      <input type="number" value={satVoucherForm.odd_chip_cash} onChange={(e) => setSatVoucherForm((f) => ({ ...f, odd_chip_cash: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Voucher Code (Opt.)</label>
                      <input type="text" value={satVoucherForm.voucher_code} onChange={(e) => setSatVoucherForm((f) => ({ ...f, voucher_code: e.target.value }))} placeholder="Auto-Generated" className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Valid Through</label>
                      <input type="text" value={satVoucherForm.expiration_label} onChange={(e) => setSatVoucherForm((f) => ({ ...f, expiration_label: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                  </div>
                </div>
                <div className="bg-white text-black rounded-xl p-4 font-sans text-xs space-y-2 border-2 border-[#445E77]">
                  <p className="text-center font-black uppercase text-sm">{venueName || 'Poker Room'}</p>
                  <p className="text-center font-extrabold uppercase border-y-2 border-black py-1">Satellite Seat Award Voucher</p>
                  <p className="text-center font-bold">{satVoucherForm.tournament_name}</p>
                  <p className="text-center font-black text-base uppercase">{satVoucherForm.player_name || 'WINNER NAME'}</p>
                  <div className="border-2 border-black p-2 text-center">
                    <div className="text-[10px] font-bold uppercase">Awarded Target Seat</div>
                    <div className="font-black text-sm">{satVoucherForm.target_event_name}</div>
                    <div className="font-black text-xs mt-0.5">${Number(satVoucherForm.seat_value || 0).toLocaleString()} Seat Value</div>
                  </div>
                  {previewQrUrl && (
                    <img src={previewQrUrl} alt="Satellite Voucher QR Preview" width={104} height={104} className="mx-auto block" />
                  )}
                  <p className="text-center font-mono font-bold text-[11px]">{previewCode}</p>
                </div>
              </div>
              <SatinButton variant="primary" type="submit" className="w-full min-h-[44px] rounded-xl text-white text-sm font-bold">
                Print 80mm Satellite Seat Award Voucher (+ QR)
              </SatinButton>
            </form>
          );
        })()}

        {quickModal === 'vault_bag_manifest' && (() => {
          const previewBags = String(vaultManifestForm.bags_text || '')
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean)
            .map((line, idx) => {
              const parts = line.split(',').map((s) => s.trim());
              return {
                bag_number: parts[0] || String(idx + 1).padStart(3, '0'),
                player_name: parts[1] || `Bag #${idx + 1}`,
                exact_chips: Number(String(parts[2] || '0').replace(/[^0-9]/g, '')) || 0,
                day2_table: parts[3] || 'TBD',
                day2_seat: parts[4] || 'TBD',
              };
            });
          const totalPreviewChips = previewBags.reduce((s, b) => s + b.exact_chips, 0);
          const expectedPreview = Number(vaultManifestForm.expected_chips || 0) || totalPreviewChips;
          const previewVariance = totalPreviewChips - expectedPreview;
          return (
            <form onSubmit={(e) => handlePrintTournamentThermalSlip('vault_bag_manifest', e)} className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-bold text-white">End-Of-Day Master Vault Bag Manifest</h2>
                <SatinButton variant="ghost" size="sm" type="button" onClick={() => setQuickModal(null)} aria-label="Close" className="p-1.5 text-[#A9BDD1]">
                  <X className="w-5 h-5" />
                </SatinButton>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2.5">
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Tournament</label>
                      <input type="text" value={vaultManifestForm.tournament_name} onChange={(e) => setVaultManifestForm((f) => ({ ...f, tournament_name: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Flight / Day</label>
                      <input type="text" value={vaultManifestForm.flight_label} onChange={(e) => setVaultManifestForm((f) => ({ ...f, flight_label: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Director Name</label>
                      <input type="text" value={vaultManifestForm.director_name} onChange={(e) => setVaultManifestForm((f) => ({ ...f, director_name: e.target.value }))} placeholder="Tournament Director" className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Expected Chips In Play</label>
                      <input type="number" value={vaultManifestForm.expected_chips} onChange={(e) => setVaultManifestForm((f) => ({ ...f, expected_chips: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">
                      Bagged Entries (1 Per Line: Bag #, Player Name, Chips, Day 2 Table, Seat)
                    </label>
                    <textarea
                      rows={5}
                      value={vaultManifestForm.bags_text}
                      placeholder={"001, Alex Rivera, 245000, 4, 2\n002, Jordan Patel, 205000, 4, 7"}
                      onChange={(e) => setVaultManifestForm((f) => ({ ...f, bags_text: e.target.value }))}
                      className="w-full rounded-xl bg-[#0D192E] border border-[#445E77] p-2.5 text-xs font-mono text-white"
                    />
                  </div>
                </div>
                <div className="bg-white text-black rounded-xl p-4 font-sans text-xs space-y-2 border-2 border-[#445E77]">
                  <p className="text-center font-black uppercase text-sm">{venueName || 'Poker Room'}</p>
                  <p className="text-center font-extrabold uppercase border-y-2 border-black py-1">Master Vault Bag Manifest</p>
                  <p className="text-center font-bold">{vaultManifestForm.tournament_name} · {vaultManifestForm.flight_label}</p>
                  <div className="grid grid-cols-2 gap-2 text-center border-b border-black pb-2">
                    <div><span className="block text-[10px] uppercase font-bold">Total Bags</span><span className="text-base font-black">{previewBags.length}</span></div>
                    <div><span className="block text-[10px] uppercase font-bold">Bagged Chips</span><span className="text-base font-black">{totalPreviewChips.toLocaleString()}</span></div>
                  </div>
                  <div className="space-y-1 max-h-36 overflow-y-auto">
                    {previewBags.map((b, i) => (
                      <div key={i} className="flex justify-between gap-2 border-b border-dashed border-black/30 pb-0.5">
                        <span className="font-bold truncate">#{b.bag_number} {b.player_name}</span>
                        <span className="font-mono font-bold">{b.exact_chips.toLocaleString()}</span>
                      </div>
                    ))}
                  </div>
                  <div className={`text-center font-bold text-[11px] pt-1 ${previewVariance !== 0 ? 'text-[#EF4444]' : 'text-[#0A1829]'}`}>
                    Audit Variance: {previewVariance === 0 ? '0 (Balanced)' : `${previewVariance > 0 ? '+' : ''}${previewVariance.toLocaleString()}`}
                  </div>
                </div>
              </div>
              <SatinButton variant="primary" type="submit" className="w-full min-h-[44px] rounded-xl text-white text-sm font-bold">
                Print End-Of-Day Master Vault Bag Manifest
              </SatinButton>
            </form>
          );
        })()}

        {quickModal === 'wristband_slip' && (() => {
          const previewCode = wristbandForm.wristband_code.trim() || 'WB-PREVIEW';
          let previewQrUrl = '';
          try {
            const svg = generateQrSvg(`CMD-WB:${previewCode}:${wristbandForm.table_number || '1'}-${wristbandForm.seat_number || '1'}`, {
              size: 108,
              quietZone: 3,
              fg: '#0A1829',
              bg: '#FFFFFF',
              title: 'Festival Wristband QR',
            });
            previewQrUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
          } catch {
            previewQrUrl = '';
          }
          return (
            <form onSubmit={(e) => handlePrintTournamentThermalSlip('wristband_slip', e)} className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-bold text-white">Festival Entry Wristband (Thermal + QR)</h2>
                <SatinButton variant="ghost" size="sm" type="button" onClick={() => setQuickModal(null)} aria-label="Close" className="p-1.5 text-[#A9BDD1]">
                  <X className="w-5 h-5" />
                </SatinButton>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2.5">
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Player Name</label>
                    <input type="text" value={wristbandForm.player_name} onChange={(e) => setWristbandForm((f) => ({ ...f, player_name: e.target.value }))} placeholder="Player Name" className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Festival Event</label>
                      <input type="text" value={wristbandForm.tournament_name} onChange={(e) => setWristbandForm((f) => ({ ...f, tournament_name: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Flight</label>
                      <input type="text" value={wristbandForm.flight_label} onChange={(e) => setWristbandForm((f) => ({ ...f, flight_label: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Table #</label>
                      <input type="text" value={wristbandForm.table_number} onChange={(e) => setWristbandForm((f) => ({ ...f, table_number: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Seat #</label>
                      <input type="text" value={wristbandForm.seat_number} onChange={(e) => setWristbandForm((f) => ({ ...f, seat_number: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Starting Chips</label>
                      <input type="number" value={wristbandForm.starting_chips} onChange={(e) => setWristbandForm((f) => ({ ...f, starting_chips: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Wristband Code (Opt.)</label>
                      <input type="text" value={wristbandForm.wristband_code} onChange={(e) => setWristbandForm((f) => ({ ...f, wristband_code: e.target.value }))} placeholder="Auto-Generated" className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                  </div>
                </div>
                <div className="bg-white text-black rounded-xl p-4 font-sans text-xs space-y-2 border-2 border-[#445E77]">
                  <p className="text-center font-black uppercase text-sm">{venueName || 'Poker Room'}</p>
                  <p className="text-center font-extrabold uppercase border-y-2 border-black py-1">Festival Entry Wristband</p>
                  <p className="text-center font-bold">{wristbandForm.tournament_name}{wristbandForm.flight_label ? ` · ${wristbandForm.flight_label}` : ''}</p>
                  <p className="text-center font-black text-base uppercase">{wristbandForm.player_name || 'PLAYER NAME'}</p>
                  <div className="grid grid-cols-2 gap-3 px-4">
                    <div className="border-2 border-black text-center py-1"><div className="text-[10px] font-bold uppercase">Table</div><div className="text-xl font-black">{wristbandForm.table_number || '--'}</div></div>
                    <div className="border-2 border-black text-center py-1"><div className="text-[10px] font-bold uppercase">Seat</div><div className="text-xl font-black">{wristbandForm.seat_number || '--'}</div></div>
                  </div>
                  {previewQrUrl && (
                    <img src={previewQrUrl} alt="Wristband QR Preview" width={100} height={100} className="mx-auto block" />
                  )}
                  <p className="text-center font-mono font-bold text-[11px]">{previewCode}</p>
                </div>
              </div>
              <SatinButton variant="primary" type="submit" className="w-full min-h-[44px] rounded-xl text-white text-sm font-bold">
                Print Festival Entry Wristband (Thermal + QR)
              </SatinButton>
            </form>
          );
        })()}

        {quickModal === 'express_payout_pass' && (() => {
          const grossVal = Number(expressPassForm.gross_payout || 0);
          const buyinVal = Number(expressPassForm.buyin_amount || 0);
          const netVal = Math.max(0, grossVal - buyinVal);
          const w2gFlag = isReportable('tournament_win', netVal);
          const previewCode = expressPassForm.pass_code.trim() || 'PAY-PREVIEW';
          let previewQrUrl = '';
          try {
            const svg = generateQrSvg(`CMD-PAY:${previewCode}:${grossVal}`, {
              size: 108,
              quietZone: 3,
              fg: '#0A1829',
              bg: '#FFFFFF',
              title: 'ITM Express Payout Pass QR',
            });
            previewQrUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
          } catch {
            previewQrUrl = '';
          }
          return (
            <form onSubmit={(e) => handlePrintTournamentThermalSlip('express_payout_pass', e)} className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-bold text-white">ITM Express Payout Pass (80mm + QR)</h2>
                <SatinButton variant="ghost" size="sm" type="button" onClick={() => setQuickModal(null)} aria-label="Close" className="p-1.5 text-[#A9BDD1]">
                  <X className="w-5 h-5" />
                </SatinButton>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2.5">
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Player Name</label>
                    <input type="text" value={expressPassForm.player_name} onChange={(e) => setExpressPassForm((f) => ({ ...f, player_name: e.target.value }))} placeholder="Finisher Name" className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <div className="col-span-2">
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Tournament</label>
                      <input type="text" value={expressPassForm.tournament_name} onChange={(e) => setExpressPassForm((f) => ({ ...f, tournament_name: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Finish #</label>
                      <input type="number" min="1" value={expressPassForm.finish_position} onChange={(e) => setExpressPassForm((f) => ({ ...f, finish_position: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Gross Payout ($)</label>
                      <input type="number" value={expressPassForm.gross_payout} onChange={(e) => setExpressPassForm((f) => ({ ...f, gross_payout: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Buy-In Basis ($)</label>
                      <input type="number" value={expressPassForm.buyin_amount} onChange={(e) => setExpressPassForm((f) => ({ ...f, buyin_amount: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Express Pass Code (Opt.)</label>
                    <input type="text" value={expressPassForm.pass_code} onChange={(e) => setExpressPassForm((f) => ({ ...f, pass_code: e.target.value }))} placeholder="Auto-Generated" className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                </div>
                <div className="bg-white text-black rounded-xl p-4 font-sans text-xs space-y-2 border-2 border-[#445E77]">
                  <p className="text-center font-black uppercase text-sm">{venueName || 'Poker Room'}</p>
                  <p className="text-center font-extrabold uppercase border-y-2 border-black py-1">ITM Express Cage Payout Pass</p>
                  <p className="text-center font-bold">{expressPassForm.tournament_name} · #{expressPassForm.finish_position || 'ITM'}</p>
                  <p className="text-center font-black text-base uppercase">{expressPassForm.player_name || 'FINISHER NAME'}</p>
                  <div className="border-2 border-black p-2 text-center">
                    <div className="text-[10px] font-bold uppercase">Verified Gross Payout</div>
                    <div className="text-xl font-black">${grossVal.toLocaleString()}</div>
                  </div>
                  <p className="text-center font-bold text-[10px] uppercase">
                    {w2gFlag ? 'IRS Form W-2G Required · Bring Photo ID & TIN' : 'Express Cage Lane Eligible · Bring Photo ID'}
                  </p>
                  {previewQrUrl && (
                    <img src={previewQrUrl} alt="Express Payout Pass QR Preview" width={100} height={100} className="mx-auto block" />
                  )}
                  <p className="text-center font-mono font-bold text-[11px]">{previewCode}</p>
                </div>
              </div>
              <SatinButton variant="primary" type="submit" className="w-full min-h-[44px] rounded-xl text-white text-sm font-bold">
                Print 80mm ITM Express Payout Pass (+ QR)
              </SatinButton>
            </form>
          );
        })()}

        {quickModal === 'tax_forms_5754' && (() => {
          const parsedRecipients = String(tax5754Form.recipients_text || '')
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean)
            .map((line, idx) => {
              const parts = line.split(',').map((s) => s.trim());
              return {
                recipient_name: parts[0] || `Recipient ${idx + 1}`,
                share_pct: Number(parts[1] || 0) || 0,
                tin_provided: !/^(no|false|0|missing)$/i.test(String(parts[2] || 'yes')),
                is_foreign: /^(yes|true|1|foreign)$/i.test(String(parts[3] || 'no')),
              };
            });
          const previewTax = buildTaxComplianceFormsSummary({
            grossPayout: Number(tax5754Form.gross_payout || 0),
            buyinCost: Number(tax5754Form.buyin_cost || 0),
            splitRecipients: parsedRecipients,
          });
          return (
            <form onSubmit={(e) => handlePrintTournamentThermalSlip('tax_forms_5754', e)} className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-bold text-white">IRS W-2G / 1042-S / Form 5754 Tax Sheet</h2>
                <SatinButton variant="ghost" size="sm" type="button" onClick={() => setQuickModal(null)} aria-label="Close" className="p-1.5 text-[#A9BDD1]">
                  <X className="w-5 h-5" />
                </SatinButton>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2.5">
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Tournament</label>
                      <input type="text" value={tax5754Form.tournament_name} onChange={(e) => setTax5754Form((f) => ({ ...f, tournament_name: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Director Name</label>
                      <input type="text" value={tax5754Form.director_name} onChange={(e) => setTax5754Form((f) => ({ ...f, director_name: e.target.value }))} placeholder="Director" className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Gross Payout ($)</label>
                      <input type="number" value={tax5754Form.gross_payout} onChange={(e) => setTax5754Form((f) => ({ ...f, gross_payout: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Buy-In Basis ($)</label>
                      <input type="number" value={tax5754Form.buyin_cost} onChange={(e) => setTax5754Form((f) => ({ ...f, buyin_cost: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">
                      Split Recipients (Name, Share %, TIN Yes/No, Foreign Yes/No)
                    </label>
                    <textarea
                      rows={4}
                      placeholder="Player One, 60, Yes, No"
                      value={tax5754Form.recipients_text}
                      onChange={(e) => setTax5754Form((f) => ({ ...f, recipients_text: e.target.value }))}
                      className="w-full rounded-xl bg-[#0D192E] border border-[#445E77] p-2.5 text-xs font-mono text-white"
                    />
                  </div>
                </div>
                <div className="bg-white text-black rounded-xl p-4 font-sans text-xs space-y-2 border-2 border-[#445E77]">
                  <p className="text-center font-black uppercase text-sm">{venueName || 'Poker Room'}</p>
                  <p className="text-center font-extrabold uppercase border-y-2 border-black py-1">
                    IRS W-2G / 1042-S / Form 5754
                  </p>
                  <div className="flex justify-between font-bold">
                    <span>Net Taxable: ${previewTax.totalNetWinnings.toLocaleString()}</span>
                    <span>{previewTax.requiresForm5754 ? 'Form 5754 Required' : 'Single Recipient'}</span>
                  </div>
                  <div className="space-y-1 max-h-32 overflow-y-auto border-t border-black pt-1.5">
                    {previewTax.recipients.map((r, i) => (
                      <div key={i} className="flex justify-between gap-2 border-b border-dashed border-black/30 pb-0.5">
                        <span className="font-bold truncate">{r.recipient_name} ({r.share_pct}%)</span>
                        <span className="font-mono font-bold">{r.form_type} · ${r.net_disbursement_to_player.toLocaleString()}</span>
                      </div>
                    ))}
                  </div>
                  <div className="flex justify-between font-black border-t border-black pt-1">
                    <span>Withheld: ${previewTax.totalWithholding.toLocaleString()}</span>
                    <span>Disbursed: ${previewTax.totalNetDisbursed.toLocaleString()}</span>
                  </div>
                </div>
              </div>
              <SatinButton variant="primary" type="submit" className="w-full min-h-[44px] rounded-xl text-white text-sm font-bold">
                Print IRS W-2G / 1042-S / Form 5754 Tax Sheet
              </SatinButton>
            </form>
          );
        })()}

        {quickModal === 'bilingual_structure' && (
            <form onSubmit={(e) => handlePrintTournamentThermalSlip('bilingual_structure', e)} className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-bold text-white">
                  {translatePublicTournamentLabel('Official Structure Sheet', structurePrintLang)} ({structurePrintLang.toUpperCase()})
                </h2>
                <SatinButton variant="ghost" size="sm" type="button" onClick={() => setQuickModal(null)} aria-label="Close" className="p-1.5 text-[#A9BDD1]">
                  <X className="w-5 h-5" />
                </SatinButton>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2.5">
                  {stationTournaments.length > 0 && (
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Live / Scheduled Tournament</label>
                      <select
                        value={selectedStationTournamentId}
                        onChange={(e) => {
                          const nextId = e.target.value;
                          setSelectedStationTournamentId(nextId);
                          const match = stationTournaments.find((t) => String(t?.id) === nextId);
                          if (match) {
                            setStructurePrintForm((f) => ({
                              ...f,
                              tournament_name: match.name || f.tournament_name,
                              buyin_amount: match.buyin_amount != null ? String(match.buyin_amount) : f.buyin_amount,
                              buyin_fee: match.buyin_fee != null ? String(match.buyin_fee) : f.buyin_fee,
                              starting_chips: match.starting_chips != null ? String(match.starting_chips) : f.starting_chips,
                              late_registration_levels: match.late_registration_levels != null ? String(match.late_registration_levels) : f.late_registration_levels,
                            }));
                          }
                        }}
                        className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white"
                      >
                        <option value="">Custom Structure</option>
                        {stationTournaments.map((t) => (
                          <option key={t.id} value={String(t.id)}>
                            {t.name || 'Tournament'}{Array.isArray(t.blind_structure) && t.blind_structure.length > 0 ? ` (${t.blind_structure.length} Levels)` : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Tournament Name</label>
                    <input type="text" value={structurePrintForm.tournament_name} onChange={(e) => setStructurePrintForm((f) => ({ ...f, tournament_name: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Buy-In ($)</label>
                      <input type="number" value={structurePrintForm.buyin_amount} onChange={(e) => setStructurePrintForm((f) => ({ ...f, buyin_amount: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Fee ($)</label>
                      <input type="number" value={structurePrintForm.buyin_fee} onChange={(e) => setStructurePrintForm((f) => ({ ...f, buyin_fee: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">{translatePublicTournamentLabel('Starting Stack', structurePrintLang)}</label>
                      <input type="number" value={structurePrintForm.starting_chips} onChange={(e) => setStructurePrintForm((f) => ({ ...f, starting_chips: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-[#A9BDD1] mb-1">{translatePublicTournamentLabel('Late Registration', structurePrintLang)} (Lvl)</label>
                      <input type="number" value={structurePrintForm.late_registration_levels} onChange={(e) => setStructurePrintForm((f) => ({ ...f, late_registration_levels: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                    </div>
                  </div>
                </div>
                <div className="bg-white text-black rounded-xl p-4 font-sans text-xs space-y-2 border-2 border-[#445E77]">
                  <p className="text-center font-black uppercase text-sm">{venueName || 'Poker Room'}</p>
                  <p className="text-center font-extrabold uppercase border-y-2 border-black py-1">
                    {translatePublicTournamentLabel('Official Structure Sheet', structurePrintLang)}
                  </p>
                  <p className="text-center font-bold">{structurePrintForm.tournament_name}</p>
                  <div className="space-y-1 border-t border-black pt-1.5">
                    <div className="flex justify-between"><span>{translatePublicTournamentLabel('Starting Stack', structurePrintLang)}:</span><span className="font-bold">{Number(structurePrintForm.starting_chips || 0).toLocaleString()}</span></div>
                    <div className="flex justify-between"><span>{translatePublicTournamentLabel('Late Registration', structurePrintLang)}:</span><span className="font-bold">L{structurePrintForm.late_registration_levels || 0}</span></div>
                    <div className="flex justify-between"><span>{translatePublicTournamentLabel('Blind Structure', structurePrintLang)}:</span><span className="font-bold">{structurePrintLang.toUpperCase()}</span></div>
                  </div>
                </div>
              </div>
              <SatinButton variant="primary" type="submit" className="w-full min-h-[44px] rounded-xl text-white text-sm font-bold">
                Print {translatePublicTournamentLabel('Official Structure Sheet', structurePrintLang)} ({structurePrintLang.toUpperCase()})
              </SatinButton>
            </form>
        )}

        {quickModal === 'final_table_deal_receipt' && (
          <form onSubmit={(e) => handlePrintTournamentThermalSlip('final_table_deal_receipt', e)} className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-white">Final-Table Deal Agreement Receipt</h2>
              <SatinButton variant="ghost" size="sm" type="button" onClick={() => setQuickModal(null)} aria-label="Close" className="p-1.5 text-[#A9BDD1]">
                <X className="w-5 h-5" />
              </SatinButton>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Tournament Name</label>
                <input type="text" value={ftDealForm.tournament_name} onChange={(e) => setFtDealForm((f) => ({ ...f, tournament_name: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
              </div>
              <div>
                <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Director Name</label>
                <input type="text" value={ftDealForm.director_name} onChange={(e) => setFtDealForm((f) => ({ ...f, director_name: e.target.value }))} placeholder="Tournament Director" className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
              </div>
              <div>
                <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Deal Method</label>
                <select value={ftDealForm.deal_method} onChange={(e) => setFtDealForm((f) => ({ ...f, deal_method: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white">
                  <option value="icm">ICM (Malmuth-Harville)</option>
                  <option value="chip_chop">Chip Chop</option>
                  <option value="hybrid">Hybrid (ICM + Chip Chop)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Left To Play (%)</label>
                <input type="number" min="0" max="50" value={ftDealForm.left_to_play_pct} onChange={(e) => setFtDealForm((f) => ({ ...f, left_to_play_pct: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
              </div>
            </div>
            <div>
              <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Remaining Payouts (Comma-Separated Dollars)</label>
              <input type="text" value={ftDealForm.remaining_payouts} onChange={(e) => setFtDealForm((f) => ({ ...f, remaining_payouts: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
            </div>
            <div>
              <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Finalists (One Per Line: Player Name, Chips)</label>
              <textarea rows={4} value={ftDealForm.players_text} onChange={(e) => setFtDealForm((f) => ({ ...f, players_text: e.target.value }))} className="w-full rounded-xl bg-[#0D192E] border border-[#445E77] p-3 text-sm text-white font-mono" />
            </div>
            <SatinButton variant="primary" type="submit" className="w-full min-h-[44px] rounded-xl text-white text-sm font-bold">
              Print Final-Table Deal Agreement Receipt
            </SatinButton>
          </form>
        )}

        {quickModal === 'fast_track_prereg' && (
          <form onSubmit={(e) => handlePrintTournamentThermalSlip('fast_track_prereg', e)} className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-white">Fast-Track Pre-Reg Check-In Ticket (80mm + QR)</h2>
              <SatinButton variant="ghost" size="sm" type="button" onClick={() => setQuickModal(null)} aria-label="Close" className="p-1.5 text-[#A9BDD1]">
                <X className="w-5 h-5" />
              </SatinButton>
            </div>
            {stationTournaments.length > 0 && (
              <div>
                <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Live / Scheduled Tournament</label>
                <select
                  value={selectedStationTournamentId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setSelectedStationTournamentId(nextId);
                    const match = stationTournaments.find((t) => String(t?.id) === nextId);
                    if (match) {
                      setPreRegTicketForm((f) => ({
                        ...f,
                        tournament_name: match.name || f.tournament_name,
                        flight_label: match.flight_label || match.settings?.flight_label || f.flight_label,
                        buyin_amount: match.buyin_amount != null ? String(match.buyin_amount) : f.buyin_amount,
                      }));
                    }
                  }}
                  className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white"
                >
                  {stationTournaments.map((t) => (
                    <option key={t.id} value={String(t.id)}>
                      {t.name || 'Tournament'}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Player Name</label>
                <input type="text" required value={preRegTicketForm.player_name} onChange={(e) => setPreRegTicketForm((f) => ({ ...f, player_name: e.target.value }))} placeholder="Player Full Name" className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
              </div>
              <div>
                <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Tournament Name</label>
                <input type="text" value={preRegTicketForm.tournament_name} onChange={(e) => setPreRegTicketForm((f) => ({ ...f, tournament_name: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
              </div>
              <div>
                <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Flight Label</label>
                <input type="text" value={preRegTicketForm.flight_label} onChange={(e) => setPreRegTicketForm((f) => ({ ...f, flight_label: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
              </div>
              <div>
                <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Buy-In ($)</label>
                <input type="number" min="0" value={preRegTicketForm.buyin_amount} onChange={(e) => setPreRegTicketForm((f) => ({ ...f, buyin_amount: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
              </div>
            </div>
            <label className="flex items-center gap-2 text-xs font-bold text-[#F2F7FF]">
              <input type="checkbox" checked={Boolean(preRegTicketForm.waiver_accepted)} onChange={(e) => setPreRegTicketForm((f) => ({ ...f, waiver_accepted: e.target.checked }))} />
              Digital Media Waiver Signed ({preRegTicketForm.waiver_version})
            </label>
            <SatinButton variant="primary" type="submit" className="w-full min-h-[44px] rounded-xl text-white text-sm font-bold">
              Print Fast-Track Pre-Reg Check-In Ticket
            </SatinButton>
          </form>
        )}

        {quickModal === 'annual_win_loss' && (
          <form onSubmit={(e) => handlePrintTournamentThermalSlip('annual_win_loss', e)} className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-white">Annual Player Win/Loss Statement</h2>
              <SatinButton variant="ghost" size="sm" type="button" onClick={() => setQuickModal(null)} aria-label="Close" className="p-1.5 text-[#A9BDD1]">
                <X className="w-5 h-5" />
              </SatinButton>
            </div>
            {stationTournaments.length > 0 && (
              <div>
                <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Live / Scheduled Tournament</label>
                <select
                  value={selectedStationTournamentId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setSelectedStationTournamentId(nextId);
                    const match = stationTournaments.find((t) => String(t?.id) === nextId);
                    if (match) {
                      setPreRegTicketForm((f) => ({
                        ...f,
                        tournament_name: match.name || f.tournament_name,
                        flight_label: match.flight_label || match.settings?.flight_label || f.flight_label,
                        buyin_amount: match.buyin_amount != null ? String(match.buyin_amount) : f.buyin_amount,
                      }));
                    }
                  }}
                  className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white"
                >
                  {stationTournaments.map((t) => (
                    <option key={t.id} value={String(t.id)}>
                      {t.name || 'Tournament'}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Player Name</label>
                <input type="text" required value={winLossForm.player_name} onChange={(e) => setWinLossForm((f) => ({ ...f, player_name: e.target.value }))} placeholder="Player Full Name" className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
              </div>
              <div>
                <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Tax Year</label>
                <input type="number" min="2020" max="2035" value={winLossForm.tax_year} onChange={(e) => setWinLossForm((f) => ({ ...f, tax_year: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
              </div>
            </div>
            <div>
              <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Event Rows (Event Name, Buy-In, Rebuy, Add-On, Payout, Bounties)</label>
              <textarea rows={4} value={winLossForm.entries_text} onChange={(e) => setWinLossForm((f) => ({ ...f, entries_text: e.target.value }))} className="w-full rounded-xl bg-[#0D192E] border border-[#445E77] p-3 text-sm text-white font-mono" />
            </div>
            <SatinButton variant="primary" type="submit" className="w-full min-h-[44px] rounded-xl text-white text-sm font-bold">
              Print Annual Player Win/Loss Statement
            </SatinButton>
          </form>
        )}

        {quickModal === 'winner_press_results' && (
          <form onSubmit={(e) => handlePrintTournamentThermalSlip('winner_press_results', e)} className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-white">Official Winner Press &amp; Results Sheet</h2>
              <SatinButton variant="ghost" size="sm" type="button" onClick={() => setQuickModal(null)} aria-label="Close" className="p-1.5 text-[#A9BDD1]">
                <X className="w-5 h-5" />
              </SatinButton>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Tournament Name</label>
                <input type="text" value={winnerPressForm.tournament_name} onChange={(e) => setWinnerPressForm((f) => ({ ...f, tournament_name: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
              </div>
              <div>
                <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Total Entries</label>
                <input type="number" min="1" value={winnerPressForm.total_entries} onChange={(e) => setWinnerPressForm((f) => ({ ...f, total_entries: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
              </div>
              <div>
                <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Prize Pool ($)</label>
                <input type="number" min="0" value={winnerPressForm.prize_pool} onChange={(e) => setWinnerPressForm((f) => ({ ...f, prize_pool: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
              </div>
              <div>
                <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Duration (Minutes)</label>
                <input type="number" min="0" value={winnerPressForm.duration_minutes} onChange={(e) => setWinnerPressForm((f) => ({ ...f, duration_minutes: e.target.value }))} className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
              </div>
            </div>
            <div>
              <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Official Results (One Per Line: Place, Player Name, Payout)</label>
              <textarea rows={4} value={winnerPressForm.payouts_text} onChange={(e) => setWinnerPressForm((f) => ({ ...f, payouts_text: e.target.value }))} className="w-full rounded-xl bg-[#0D192E] border border-[#445E77] p-3 text-sm text-white font-mono" />
            </div>
            <SatinButton variant="primary" type="submit" className="w-full min-h-[44px] rounded-xl text-white text-sm font-bold">
              Print Official Winner Press &amp; Results Sheet
            </SatinButton>
          </form>
        )}
        </SatinDialog>

        {quickModal === 'w2g' && (
          <div role="dialog" aria-modal="true" className="fixed inset-0 bg-black/80 z-50 flex items-center justify-center p-4" onClick={() => setQuickModal(null)}>
            <div onClick={e => e.stopPropagation()} className="bg-[#0A1829] border border-[#445E77] rounded-2xl w-full max-w-md p-5 space-y-3 max-h-[85vh] flex flex-col">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-bold text-white">Print IRS Form W-2G Tax Receipt</h2>
                <button type="button" onClick={() => setQuickModal(null)} aria-label="Close" className="text-[#BDD0E2]"><X className="w-5 h-5" /></button>
              </div>
              <div className="flex-1 overflow-y-auto space-y-2">
                {quickLoading ? (
                  <div className="py-8 text-center"><Loader2 className="w-6 h-6 text-[#F2F7FF] animate-spin mx-auto" /></div>
                ) : taxEvents.length === 0 ? (
                  <p className="text-sm text-[#BDD0E2] text-center py-6">No Reportable W-2G Tax Events Found</p>
                ) : (
                  taxEvents.map(ev => (
                    <div key={ev.id} className="bg-[#040D18] border border-[#445E77] rounded-xl p-3 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-white truncate">{ev.player_name || 'Player'}</p>
                        <p className="text-xs text-[#BDD0E2]">
                          {ev.event_date || ''} · Net ${Number(ev.net_amount || 0).toLocaleString()}
                        </p>
                      </div>
                      <SatinButton variant="primary"
                        onClick={() => handlePrintW2G(ev)}
                        className="px-3 py-2 rounded-lg text-white text-xs font-bold shrink-0"
                      >
                        Print W-2G
                      </SatinButton>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}
      </>
    </CommanderLayout>
  );
}
