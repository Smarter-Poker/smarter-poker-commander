/**
 * Wave 4 TD Console Operations Panels & Modals:
 *  - Clock: Live Pace-Drift & Overflow Table Forecaster, VIP Late-Reg Nudge Pill,
 *    ISP-Blackout Disaster Continuity Queue & 1-Click Emergency Floor Packet (CSV/HTML)
 *  - Dealers: Automated Tournament Dealer String Rotation & Down-Weighted Toke Settlement
 *  - Payouts: ITM Bust-to-Cage Express Payout Queue, Split-Tender Payouts &
 *    IRS Form W-2G / Foreign 1042-S / Form 5754 Multi-Recipient Tax Split Modal
 *  - Reports: Multi-Day Prize Pool Escrow Sub-Ledger & Physical Bounty Token Reconciliation
 *  - Results: Post-Event Structure Auto-Tuner Debrief & 1-Click Apply To Template
 *  - Register: Freeroll Cash-Hours Qualification Readout, Split-Tender Buy-In & Cross-Venue Voucher
 *  - Players: 1-Tap Busted -> Cash Game Waitlist & Express Re-Entry QR Modal
 * Loaded lazily via next/dynamic({ ssr: false }) across TD pages.
 */
import { useState, useMemo, useEffect } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRightLeft,
  Bell,
  CheckCircle2,
  Coins,
  CreditCard,
  DollarSign,
  Download,
  FileText,
  Layers,
  Loader2,
  Plus,
  Printer,
  QrCode,
  RotateCcw,
  Scale,
  ShieldCheck,
  SlidersHorizontal,
  Ticket,
  Trash2,
  Users,
  WifiOff,
  X,
  Zap,
} from 'lucide-react';
import { SatinButton, SatinChip, SatinDialog } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiFailed, asArray, asObject, readJson } from '../../../lib/commander/apiShape';
import { openPrintReport } from '../../../lib/commander/reportExport';
import { qrSymbol } from '../../../lib/commander/qrSymbol';
import {
  buildBustToCashConversionOffer,
  verifyCrossVenueSatelliteVoucher,
  computeDealerStringRotationAndTokes,
  reconcileSplitTenderSettlement,
  computeMultiDayEscrowLedger,
  buildTaxComplianceFormsSummary,
  evaluateFreerollQualification,
  reconcilePhysicalBountyTokens,
  computePostEventStructureAutoTune,
  computeLivePaceDriftAndOverflow,
  evaluateBubbleProtectionAndVipAlerts,
} from '../../../lib/commander/tournamentAnalytics';
import { cashGamesForBustOffer, liveCashGamesUrl } from '../../../lib/commander/bustCashGames';
import { BUY_IN_PAYMENT_METHOD_OPTIONS, CASH_TX_PAYMENT_METHOD_OPTIONS } from '../../../lib/commander/paymentMethods';

const TENDER_OPTIONS = CASH_TX_PAYMENT_METHOD_OPTIONS;

function extractErr(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (typeof json.error?.message === 'string' && json.error.message.trim()) return json.error.message.trim();
  return fallback;
}

function escapeCsv(val) {
  if (val === null || val === undefined) return '""';
  let s = String(val);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function downloadBlob(content, mime, filename) {
  if (typeof window === 'undefined') return;
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => {
    try { URL.revokeObjectURL(url); } catch { /* ignore */ }
  }, 1000);
}

/* ─── 1. TD CLOCK WAVE 4 PANEL ──────────────────────────────────────────── */
export function TdClockWave4Panel({
  tournamentId,
  tournament = {},
  floor = {},
  clockMeta = {},
  isOnline = true,
  elapsedMinutes = 0,
  lateRegRemainingMinutes = 0,
  onSendVipNudge,
  onToast,
}) {
  const [queuedMutationsCount, setQueuedMutationsCount] = useState(0);

  useEffect(() => {
    if (typeof window === 'undefined' || !tournamentId) return;
    try {
      const raw = localStorage.getItem(`commander_td_offline_queue_${tournamentId}`);
      const parsed = raw ? JSON.parse(raw) : [];
      setQueuedMutationsCount(Array.isArray(parsed) ? parsed.length : 0);
    } catch {
      setQueuedMutationsCount(0);
    }
  }, [tournamentId, isOnline]);

  const stats = asObject(floor?.stats);
  const blindStructure = asArray(tournament?.blind_structure);
  const plannedTotalMinutes = useMemo(() => {
    const sum = blindStructure.reduce((acc, row) => acc + (Number(row?.duration ?? row?.duration_minutes ?? 0) || 0), 0);
    return Math.max(120, sum || 360);
  }, [blindStructure]);

  const allocatedTables = Math.max(
    1,
    asArray(floor?.tables).length || Number(stats.tables_active) || Math.ceil((Number(stats.players_remaining) || 9) / (Number(tournament?.settings?.table_max) || 9))
  );

  const serverTelemetry = asObject(floor?.wave4_telemetry || clockMeta?.wave4_telemetry);

  const paceTelemetry = useMemo(() => {
    if (serverTelemetry.pace_drift_overflow && typeof serverTelemetry.pace_drift_overflow === 'object') {
      return serverTelemetry.pace_drift_overflow;
    }
    const totalEntries = Number(stats.total_entries ?? tournament?.current_entries ?? 0);
    const activePlayers = Number(stats.players_remaining ?? totalEntries);
    const bustedSoFar = Math.max(0, totalEntries - activePlayers);
    const halfHours = Math.max(1, elapsedMinutes / 30);
    return computeLivePaceDriftAndOverflow({
      totalEntries,
      activePlayers,
      elapsedMinutes,
      plannedTotalMinutes,
      allocatedTables,
      tableMax: Number(tournament?.settings?.table_max) || 9,
      lateRegOpen: Boolean(stats.late_reg_open),
      entriesPer30Min: stats.late_reg_open ? Math.round(totalEntries / halfHours) : 0,
      bustsPer30Min: Math.round(bustedSoFar / halfHours),
    });
  }, [serverTelemetry.pace_drift_overflow, stats, tournament, elapsedMinutes, plannedTotalMinutes, allocatedTables]);

  const vipNudges = useMemo(() => {
    if (Array.isArray(serverTelemetry.vip_late_reg_nudges)) {
      return serverTelemetry.vip_late_reg_nudges;
    }
    const evalRes = evaluateBubbleProtectionAndVipAlerts({
      bubbleProtectionEnabled: Boolean(tournament?.settings?.bubble_protection_enabled),
      regularPlayersInCashGames: asArray(floor?.cash_regulars || floor?.vip_cash_players),
      registeredPlayerIds: asArray(floor?.entries).map((e) => e?.player_id || e?.user_id).filter(Boolean),
      minutesToLateRegClose: stats.late_reg_open ? Math.max(1, lateRegRemainingMinutes || 30) : 0,
    });
    return evalRes.vipLateRegNudges;
  }, [serverTelemetry.vip_late_reg_nudges, tournament?.settings?.bubble_protection_enabled, floor, stats.late_reg_open, lateRegRemainingMinutes]);

  const buildEmergencyRows = () => {
    const tables = asArray(floor?.tables);
    const entries = asArray(floor?.entries);
    const seatRows = [];
    if (tables.length > 0) {
      tables.forEach((tbl) => {
        asArray(tbl?.players).forEach((p) => {
          seatRows.push({
            table_number: tbl.table_number ?? p.table_number ?? '',
            seat_number: p.seat_number ?? '',
            player_name: p.player_name || 'Player',
            current_chips: Number(p.current_chips) || 0,
            status: p.status || 'active',
          });
        });
      });
    }
    if (seatRows.length === 0 && entries.length > 0) {
      entries
        .filter((e) => e && e.status !== 'cancelled')
        .forEach((e) => {
          seatRows.push({
            table_number: e.table_number ?? '',
            seat_number: e.seat_number ?? '',
            player_name: e.player_name || 'Player',
            current_chips: Number(e.current_chips) || 0,
            status: e.status || 'active',
          });
        });
    }
    return seatRows;
  };

  const handleDownloadEmergencyPacket = (format = 'both') => {
    const safeId = String(tournamentId || 'event').replace(/[^a-zA-Z0-9_-]/g, '');
    const seatRows = buildEmergencyRows();
    const payouts = asArray(tournament?.payout_structure);
    const curIdx = Number(floor?.clock?.current_level) || 0;

    if (format === 'csv' || format === 'both') {
      const lines = [
        ['EMERGENCY FLOOR CONTINUITY PACKET', tournament?.name || 'Tournament', new Date().toISOString()].map(escapeCsv).join(','),
        ['Status', tournament?.status || 'running', 'Current Level Index', curIdx + 1, 'Players Remaining', stats.players_remaining ?? seatRows.length].map(escapeCsv).join(','),
        '',
        ['TABLE & SEAT SNAPSHOT'].map(escapeCsv).join(','),
        ['Table', 'Seat', 'Player Name', 'Chips', 'Status'].map(escapeCsv).join(','),
        ...seatRows.map((r) => [r.table_number, r.seat_number, r.player_name, r.current_chips, r.status].map(escapeCsv).join(',')),
        '',
        ['BLIND STRUCTURE'].map(escapeCsv).join(','),
        ['Row', 'Type', 'Small Blind', 'Big Blind', 'Ante', 'Duration (Min)'].map(escapeCsv).join(','),
        ...blindStructure.map((b, i) => [
          i + 1,
          b?.is_break ? (b.label || 'Break') : `Level ${b?.level || i + 1}`,
          b?.small_blind ?? 0,
          b?.big_blind ?? 0,
          b?.ante ?? 0,
          b?.duration ?? b?.duration_minutes ?? 0,
        ].map(escapeCsv).join(',')),
        '',
        ['PAYOUT LADDER'].map(escapeCsv).join(','),
        ['Place', 'Percentage / Amount'].map(escapeCsv).join(','),
        ...payouts.map((p, i) => [p?.place || p?.position || i + 1, p?.amount != null ? `$${p.amount}` : `${p?.pct ?? p?.percentage ?? 0}%`].map(escapeCsv).join(',')),
      ];
      downloadBlob(`\uFEFF${lines.join('\n')}\n`, 'text/csv;charset=utf-8;', `emergency_floor_packet_${safeId}.csv`);
    }

    if (format === 'html' || format === 'both') {
      const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Emergency Floor Packet - ${escapeHtml(tournament?.name || 'Tournament')}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, Inter, Arial, sans-serif; color: #0A1829; margin: 20px; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  h2 { font-size: 14px; text-transform: uppercase; margin: 18px 0 6px; border-bottom: 2px solid #0A1829; padding-bottom: 3px; }
  .meta { font-size: 12px; color: #445E77; margin-bottom: 12px; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; margin-bottom: 12px; }
  th, td { border: 1px solid #445E77; padding: 5px 8px; text-align: left; }
  th { background: #F2F7FF; font-weight: 700; }
</style></head><body>
  <h1>ISP-Blackout Emergency Floor Continuity Packet</h1>
  <div class="meta"><strong>${escapeHtml(tournament?.name || 'Tournament')}</strong> &middot; Snapshot ${escapeHtml(new Date().toLocaleString())} &middot; Active Level Row #${curIdx + 1}</div>
  <h2>Active Tables, Seats &amp; Chip Stacks (${seatRows.length})</h2>
  <table><thead><tr><th>Table</th><th>Seat</th><th>Player</th><th>Stack</th><th>Status</th></tr></thead>
  <tbody>${seatRows.map((r) => `<tr><td>${escapeHtml(r.table_number)}</td><td>${escapeHtml(r.seat_number)}</td><td>${escapeHtml(r.player_name)}</td><td>${Number(r.current_chips || 0).toLocaleString()}</td><td>${escapeHtml(r.status)}</td></tr>`).join('') || '<tr><td colspan="5">No Active Seat Rows</td></tr>'}</tbody></table>
  <h2>Blind Structure (${blindStructure.length} Rows)</h2>
  <table><thead><tr><th>#</th><th>Level / Break</th><th>Blinds</th><th>Ante</th><th>Min</th></tr></thead>
  <tbody>${blindStructure.map((b, i) => `<tr><td>${i + 1}${i === curIdx ? ' (LIVE)' : ''}</td><td>${escapeHtml(b?.is_break ? (b.label || 'Break') : `Level ${b?.level || i + 1}`)}</td><td>${b?.is_break ? '-' : `${Number(b?.small_blind || 0).toLocaleString()} / ${Number(b?.big_blind || 0).toLocaleString()}`}</td><td>${b?.is_break ? '-' : Number(b?.ante || 0).toLocaleString()}</td><td>${escapeHtml(b?.duration ?? b?.duration_minutes ?? 0)}</td></tr>`).join('')}</tbody></table>
  <h2>Payout Ladder</h2>
  <table><thead><tr><th>Place</th><th>Share / Prize</th></tr></thead>
  <tbody>${payouts.map((p, i) => `<tr><td>#${escapeHtml(p?.place || p?.position || i + 1)}</td><td>${p?.amount != null ? `$${Number(p.amount).toLocaleString()}` : `${escapeHtml(p?.pct ?? p?.percentage ?? 0)}%`}</td></tr>`).join('') || '<tr><td colspan="2">Standard Venue Ladder</td></tr>'}</tbody></table>
</body></html>`;
      setTimeout(() => {
        downloadBlob(html, 'text/html;charset=utf-8;', `emergency_floor_packet_${safeId}.html`);
      }, format === 'both' ? 220 : 0);
    }

    onToast?.({
      type: 'success',
      text: 'Downloaded Emergency Floor Continuity Packet (CSV + Standalone HTML) From Live Browser State.',
    });
  };

  const paceLabel = paceTelemetry.paceStatus === 'slower_than_projected'
    ? 'Busting Slower Than Curve'
    : paceTelemetry.paceStatus === 'faster_than_projected'
      ? 'Busting Faster Than Curve'
      : 'On Target Pace Curve';

  return (
    <div className="w-full max-w-lg mb-4 space-y-2.5">
      {/* Live Pace-Drift & Overflow Table Forecaster Strip */}
      <div
        className="rounded-xl p-3 space-y-2"
        style={{
          background: '#0D192E',
          border: `1px solid ${paceTelemetry.overflowAlert ? '#EF4444' : '#1E3A5F'}`,
        }}
      >
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-[#F2F7FF]" />
            <span className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
              Live Pace-Drift &amp; +30m Table Forecaster
            </span>
          </div>
          <span
            className="px-2 py-0.5 rounded text-[11px] font-bold"
            style={{
              background: paceTelemetry.overflowAlert ? '#DC2626' : '#0D192E',
              color: '#FFFFFF',
              border: '1px solid #1E3A5F',
            }}
          >
            {paceLabel} ({paceTelemetry.paceDeltaPct > 0 ? '+' : ''}{paceTelemetry.paceDeltaPct}%)
          </span>
        </div>

        <div className="grid grid-cols-3 gap-2 text-xs">
          <div className="rounded-lg p-2 bg-[#0A1829] border border-[#1E3A5F]">
            <div className="text-[10px] uppercase text-[#A9BDD1]">Runtime Drift</div>
            <div className="font-bold text-[#F2F7FF]">
              {paceTelemetry.projectedShiftMinutes > 0 ? `+${paceTelemetry.projectedShiftMinutes}m` : `${paceTelemetry.projectedShiftMinutes}m`}
            </div>
          </div>
          <div className="rounded-lg p-2 bg-[#0A1829] border border-[#1E3A5F]">
            <div className="text-[10px] uppercase text-[#A9BDD1]">Tables Now</div>
            <div className="font-bold text-[#F2F7FF]">
              {paceTelemetry.currentTablesUsed} / {paceTelemetry.allocatedTables}
            </div>
          </div>
          <div className="rounded-lg p-2 bg-[#0A1829] border border-[#1E3A5F]">
            <div className="text-[10px] uppercase text-[#A9BDD1]">+30m Demand</div>
            <div className="font-bold" style={{ color: paceTelemetry.overflowAlert ? '#EF4444' : '#F2F7FF' }}>
              {paceTelemetry.projectedTablesIn30m} Table{paceTelemetry.projectedTablesIn30m === 1 ? '' : 's'}
            </div>
          </div>
        </div>

        {paceTelemetry.overflowAlert && (
          <div className="flex items-center gap-2 text-xs font-semibold text-[#EF4444]">
            <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0" />
            <span>
              Overflow Alert: Open {paceTelemetry.overflowTablesNeeded} Additional Overflow Table{paceTelemetry.overflowTablesNeeded === 1 ? '' : 's'} Within 30 Minutes ({paceTelemetry.projectedActiveIn30m} Projected Active Players).
            </span>
          </div>
        )}
      </div>

      {/* VIP Regular Late-Reg No-Show Nudge Pill */}
      {(Boolean(stats.late_reg_open) || vipNudges.length > 0) && (
        <div className="rounded-xl px-3 py-2.5 bg-[#0A1829] border border-[#1E3A5F] flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 min-w-0">
            <Bell className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
            <div className="text-xs min-w-0">
              <strong className="text-[#F2F7FF]">VIP Regular Late-Reg Nudge:</strong>{' '}
              <span className="text-[#A9BDD1]">
                {vipNudges.length > 0
                  ? `${vipNudges.length} Cash-Game Regular${vipNudges.length === 1 ? '' : 's'} Not Registered (${vipNudges.slice(0, 3).map((v) => `${v.player_name}${v.cash_table_number ? ` T${v.cash_table_number}` : ''}`).join(', ')})`
                  : 'Monitoring Seated Cash VIPs Before Late-Reg Cutoff'}
              </span>
            </div>
          </div>
          {vipNudges.length > 0 && onSendVipNudge && (
            <SatinButton size="sm" variant="primary" onClick={() => onSendVipNudge(vipNudges)} className="px-2.5 py-1 text-xs font-bold">
              Nudge Floor ({vipNudges.length})
            </SatinButton>
          )}
        </div>
      )}

      {/* ISP-Blackout Disaster Continuity Strip */}
      <div
        className="rounded-xl p-3 bg-[#0A1829] flex items-center justify-between gap-2.5 flex-wrap"
        style={{ border: `1px solid ${!isOnline || queuedMutationsCount > 0 ? '#EF4444' : '#1E3A5F'}` }}
      >
        <div className="flex items-center gap-2 min-w-0">
          {!isOnline ? (
            <WifiOff className="w-4 h-4 text-[#EF4444] flex-shrink-0" />
          ) : (
            <ShieldCheck className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
          )}
          <div className="min-w-0">
            <div className="text-xs font-bold text-[#F2F7FF]">
              ISP-Blackout Disaster Continuity
            </div>
            <div className="text-[11px] text-[#A9BDD1]">
              {!isOnline
                ? `Offline Mode Active · ${queuedMutationsCount} Queued Mutation${queuedMutationsCount === 1 ? '' : 's'}`
                : `Connection Healthy · Offline Mutation Queue (${queuedMutationsCount} Pending)`}
            </div>
          </div>
        </div>
        <SatinButton
          size="sm"
          variant="secondary"
          onClick={() => handleDownloadEmergencyPacket('both')}
          data-testid="download-emergency-floor-packet-btn"
          className="px-3 py-1.5 text-xs font-bold flex items-center gap-1.5"
        >
          <Download className="w-3.5 h-3.5" /> Download Emergency Floor Packet (CSV/HTML)
        </SatinButton>
      </div>
    </div>
  );
}

/* ─── 2. TD DEALERS STRING ROTATION & TOKE SETTLEMENT PANEL ─────────────── */
export function TdDealersStringAndTokesPanel({
  tournamentId,
  tables = [],
  availableDealers = [],
  onBreakDealers = [],
  defaultTokePool = 0,
  rotationMinutes = 30,
  onRefresh,
  onToast,
}) {
  const [customTokePool, setCustomTokePool] = useState('');
  const [advancing, setAdvancing] = useState(false);
  const [settling, setSettling] = useState(false);

  const effectiveTokePool = customTokePool !== ''
    ? Math.max(0, Number(customTokePool) || 0)
    : Math.max(0, Number(defaultTokePool) || 0);

  const combinedRoster = useMemo(() => {
    const map = new Map();
    asArray(tables).forEach((t) => {
      const d = t?.current_dealer;
      if (d && (d.id || d.dealer_id || d.dealer_name)) {
        const key = String(d.dealer_id || d.id || d.dealer_name);
        map.set(key, {
          dealer_id: d.dealer_id || d.id || key,
          dealer_name: d.dealer_name || d.name || 'Dealer',
          downs_dealt: Math.max(1, Number(d.downs_dealt ?? d.downs ?? Math.ceil((Number(d.minutes_down) || 30) / Math.max(15, rotationMinutes)))),
          current_table: t.table_number,
        });
      }
    });
    [...asArray(availableDealers), ...asArray(onBreakDealers)].forEach((d) => {
      if (!d) return;
      const key = String(d.dealer_id || d.id || d.name);
      if (!map.has(key)) {
        map.set(key, {
          dealer_id: d.dealer_id || d.id || key,
          dealer_name: d.dealer_name || d.name || 'Dealer',
          downs_dealt: Math.max(0, Number(d.downs_dealt ?? d.downs ?? 0)),
          current_table: null,
        });
      }
    });
    return [...map.values()];
  }, [tables, availableDealers, onBreakDealers, rotationMinutes]);

  const rotationPlan = useMemo(
    () => computeDealerStringRotationAndTokes({
      dealers: combinedRoster,
      activeTables: tables,
      tokePool: effectiveTokePool,
      rotationMinutes,
    }),
    [combinedRoster, tables, effectiveTokePool, rotationMinutes]
  );

  const handleAdvanceString = async () => {
    if (!tournamentId || advancing) return;
    setAdvancing(true);
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/dealers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'advance_dealer_string',
          rotation_minutes: rotationPlan.rotationMinutes,
          assignments: rotationPlan.stringAssignments,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        onToast?.({ type: 'error', text: extractErr(json, 'Could Not Advance Dealer String.') });
        return;
      }
      onToast?.({
        type: 'success',
        text: apiData(json).message || `Dealer String Advanced Across ${rotationPlan.liveTables.length} Active Tables.`,
      });
      await onRefresh?.();
    } catch {
      onToast?.({ type: 'error', text: 'Could Not Advance Dealer String.' });
    } finally {
      setAdvancing(false);
    }
  };

  const handleSettleTokes = async () => {
    if (!tournamentId || settling || rotationPlan.tokeSettlement.length === 0) return;
    setSettling(true);
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/dealers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'settle_dealer_tokes',
          toke_pool: rotationPlan.tokePool,
          total_downs: rotationPlan.totalDowns,
          settlement: rotationPlan.tokeSettlement,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        onToast?.({ type: 'error', text: extractErr(json, 'Could Not Settle Dealer Tokes.') });
        return;
      }
      onToast?.({
        type: 'success',
        text: apiData(json).message || `Settled $${rotationPlan.totalDistributed.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Across ${rotationPlan.tokeSettlement.length} Dealers.`,
      });
      await onRefresh?.();
    } catch {
      onToast?.({ type: 'error', text: 'Could Not Settle Dealer Tokes.' });
    } finally {
      setSettling(false);
    }
  };

  return (
    <div className="px-4 pt-3">
      <div className="rounded-xl p-3.5 bg-[#0D192E] border border-[#1E3A5F] space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <ArrowRightLeft className="w-4 h-4 text-[#F2F7FF]" />
            <div>
              <h3 className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                Automated Dealer String Rotation &amp; Down-Weighted Toke Settlement
              </h3>
              <p className="text-[11px] text-[#A9BDD1]">
                {rotationPlan.liveTables.length} Live Tables · {rotationPlan.reliefCount} Relief / Break · {rotationPlan.totalDowns} Total Downs Logged
              </p>
            </div>
          </div>
          {rotationPlan.shortageCount > 0 && (
            <span className="px-2 py-0.5 rounded bg-[#EF4444] text-[11px] font-bold text-[#F2F7FF]">
              Short {rotationPlan.shortageCount} Dealer{rotationPlan.shortageCount === 1 ? '' : 's'}
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <SatinButton
            variant="primary"
            disabled={advancing || combinedRoster.length === 0}
            onClick={handleAdvanceString}
            className="min-h-[44px] sm:min-h-[42px] px-3 py-2 text-xs font-bold flex items-center justify-center gap-1.5"
          >
            {advancing ? <Loader2 className="w-4 h-4 animate-spin" /> : <ArrowRightLeft className="w-4 h-4" />}
            {advancing ? 'Advancing String...' : 'Advance Dealer String'}
          </SatinButton>
          <SatinButton
            variant="secondary"
            disabled={settling || rotationPlan.tokeSettlement.length === 0 || rotationPlan.tokePool <= 0}
            onClick={handleSettleTokes}
            className="min-h-[44px] sm:min-h-[42px] px-3 py-2 text-xs font-bold flex items-center justify-center gap-1.5"
          >
            {settling ? <Loader2 className="w-4 h-4 animate-spin" /> : <DollarSign className="w-4 h-4" />}
            {settling ? 'Settling Tokes...' : `Settle Toke Pool ($${rotationPlan.totalDistributed.toFixed(2)})`}
          </SatinButton>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 items-end">
          <label className="block">
            <span className="block text-[10px] font-semibold uppercase text-[#A9BDD1] mb-1">
              Toke Pool For Down-Weighted Split ($)
            </span>
            <input
              type="number"
              min="0"
              step="1"
              value={customTokePool}
              onChange={(e) => setCustomTokePool(e.target.value)}
              placeholder={String(defaultTokePool || 0)}
              className="w-full px-3 py-1.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
            />
          </label>
          <div className="p-2 rounded-lg bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#A9BDD1] flex items-center justify-between">
            <span>Penny-Exact Reconciliation:</span>
            <strong className="text-[#F2F7FF] font-mono">
              ${rotationPlan.totalDistributed.toFixed(2)} / ${rotationPlan.tokePool.toFixed(2)}
            </strong>
          </div>
        </div>

        {rotationPlan.tokeSettlement.length > 0 && (
          <div className="space-y-1 max-h-44 overflow-y-auto pr-1">
            {rotationPlan.tokeSettlement.map((row, idx) => {
              const strRow = rotationPlan.stringAssignments[idx];
              return (
                <div key={row.dealer_id} className="px-2.5 py-1.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <span className="font-semibold text-[#F2F7FF]">{row.dealer_name}</span>
                    <span className="text-[#A9BDD1] ml-2">
                      {strRow?.assigned_table != null ? `Table ${strRow.assigned_table}` : 'Relief Break'}
                      {strRow?.next_push_relieves ? ` -> ${strRow.next_push_relieves}` : ''}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 flex-shrink-0 font-mono">
                    <span className="text-[#A9BDD1]">{row.downs_dealt}d ({row.share_pct}%)</span>
                    <strong className="text-[#F2F7FF]">${row.toke_payout.toFixed(2)}</strong>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

/* ─── 3. TD PAYOUTS: EXPRESS QUEUE, SPLIT-TENDER & FORM 5754 MODAL ──────── */
export function TdPayoutsWave4Section({
  tournamentId,
  tournament = {},
  cageRows = [],
  onFocusEntry,
  onRefresh,
  onToast,
}) {
  const [selectedEntryId, setSelectedEntryId] = useState('');
  const [tenders, setTenders] = useState([
    { type: 'cash', amount: '', reference: '' },
    { type: 'chips', amount: '', reference: '' },
  ]);
  const [savingSplit, setSavingSplit] = useState(false);

  // IRS W-2G / 1042-S / Form 5754 Modal State
  const [taxModalOpen, setTaxModalOpen] = useState(false);
  const [taxGross, setTaxGross] = useState('0');
  const [taxBuyin, setTaxBuyin] = useState(() => String(Number(tournament?.buyin_amount || 0) + Number(tournament?.buyin_fee || 0)));
  const [recipients, setRecipients] = useState([
    { recipient_name: 'Primary Winner', share_pct: '100', tin_provided: true, is_foreign: false, treaty_exempt: false },
  ]);

  // Sync buy-in basis when tournament loads asynchronously
  useEffect(() => {
    const computed = Number(tournament?.buyin_amount || 0) + Number(tournament?.buyin_fee || 0);
    if (computed > 0) {
      setTaxBuyin(String(computed));
    }
  }, [tournament?.buyin_amount, tournament?.buyin_fee]);

  const unpaidQueue = useMemo(
    () => asArray(cageRows).filter((r) => !r.paid && Number(r.amount) > 0),
    [cageRows]
  );

  const activeRow = useMemo(
    () => unpaidQueue.find((r) => String(r.entry_id) === String(selectedEntryId)) || unpaidQueue[0] || null,
    [unpaidQueue, selectedEntryId]
  );

  const expressQueue = useMemo(
    () => unpaidQueue.map((r) => ({
      row: r,
      offer: buildBustToCashConversionOffer({
        tournament,
        bustedEntry: { id: r.entry_id, player_id: r.player_id, player_name: r.player_name },
        payoutAmount: r.amount,
        finishPosition: r.position,
      }),
    })),
    [unpaidQueue, tournament]
  );

  const splitSettlement = useMemo(
    () => reconcileSplitTenderSettlement({
      totalDue: Number(activeRow?.amount) || 0,
      tenders: tenders.map((t) => ({ type: t.type, amount: Number(t.amount) || 0, reference: t.reference })),
    }),
    [activeRow, tenders]
  );

  const taxSummary = useMemo(
    () => buildTaxComplianceFormsSummary({
      playerName: recipients[0]?.recipient_name || 'Winner',
      grossPayout: Number(taxGross) || 0,
      buyinCost: Number(taxBuyin) || 0,
      splitRecipients: recipients.map((r) => ({
        recipient_name: r.recipient_name,
        share_pct: Number(r.share_pct) || 0,
        tin_provided: Boolean(r.tin_provided),
        is_foreign: Boolean(r.is_foreign),
        treaty_exempt: Boolean(r.treaty_exempt),
      })),
    }),
    [taxGross, taxBuyin, recipients]
  );

  const openTaxModalForRow = (row) => {
    if (row) {
      setTaxGross(String(Math.round(Number(row.amount) || 0)));
      setTaxBuyin(String(Math.round(Number(row.invested) || 0)));
      setRecipients([
        { recipient_name: row.player_name || 'Primary Winner', share_pct: '100', tin_provided: true, is_foreign: false, treaty_exempt: false },
      ]);
    } else {
      setTaxGross('0');
      setTaxBuyin(String(Number(tournament?.buyin_amount || 0) + Number(tournament?.buyin_fee || 0)));
      setRecipients([
        { recipient_name: 'Primary Winner', share_pct: '100', tin_provided: true, is_foreign: false, treaty_exempt: false },
      ]);
    }
    setTaxModalOpen(true);
  };

  const handleRecordSplitTenderPayout = async () => {
    if (!tournamentId || !activeRow || !splitSettlement.balanced || savingSplit) return;
    setSavingSplit(true);
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/payout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'record_split_tender_payout',
          entry_id: activeRow.entry_id,
          player_id: activeRow.player_id,
          total_due: splitSettlement.totalDue,
          tenders: splitSettlement.tenders,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        onToast?.({ type: 'error', text: extractErr(json, 'Could Not Record Split-Tender Payout.') });
        return;
      }
      onToast?.({
        type: 'success',
        text: `Split-Tender Payout Recorded For ${activeRow.player_name} ($${splitSettlement.totalTendered.toLocaleString()}).`,
      });
      await onRefresh?.();
    } catch {
      onToast?.({ type: 'error', text: 'Could Not Record Split-Tender Payout.' });
    } finally {
      setSavingSplit(false);
    }
  };

  const handlePrintTaxFormsSummary = () => {
    const ok = openPrintReport({
      title: `IRS W-2G / 1042-S / Form 5754 Attribution · ${tournament?.name || 'Tournament'}`,
      subtitle: `Gross $${taxSummary.grossPayout.toLocaleString()} · Buy-In $${taxSummary.buyinCost.toLocaleString()} · Net Taxable $${taxSummary.totalNetWinnings.toLocaleString()}`,
      venueName: tournament?.venue_name || 'Club Commander',
      summaryPairs: [
        { label: 'Form 5754 Required', value: taxSummary.requiresForm5754 ? 'YES (Multi-Recipient)' : 'No' },
        { label: 'Total Withholding', value: `$${taxSummary.totalWithholding.toLocaleString()}` },
        { label: 'Net Disbursed', value: `$${taxSummary.totalNetDisbursed.toLocaleString()}` },
        { label: 'Recipients', value: String(taxSummary.recipients.length) },
      ],
      sections: [
        {
          title: 'Recipient Tax Form & Withholding Schedule',
          headers: ['Recipient', 'Share %', 'Gross Share', 'Buy-In Basis', 'Net Taxable', 'Form', 'Withholding', 'Net Payout'],
          rows: taxSummary.recipients.map((r) => [
            r.recipient_name,
            `${r.share_pct}%`,
            `$${r.gross_share.toLocaleString()}`,
            `$${r.buyin_basis_share.toLocaleString()}`,
            `$${r.net_taxable_winnings.toLocaleString()}`,
            r.form_type,
            `$${r.withholding_amount.toLocaleString()} (${r.withholding_rate_pct}%)`,
            `$${r.net_disbursement_to_player.toLocaleString()}`,
          ]),
        },
      ],
      notice: 'Official Cage Tax Attribution Worksheet. Attach Signed Form 5754 And Valid Government Photo ID / TIN Before Releasing Funds.',
    });
    if (!ok) {
      onToast?.({ type: 'error', text: 'Allow Pop-Ups To Print Tax Attribution Worksheet.' });
    }
  };

  return (
    <div className="space-y-4">
      {/* ITM Bust-to-Cage Express Payout Queue */}
      <div className="rounded-xl p-4 bg-[#0D192E] border border-[#1E3A5F] space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <Zap className="w-4 h-4 text-[#F2F7FF]" />
            <div>
              <h3 className="text-sm font-bold text-[#F2F7FF]">ITM Bust-To-Cage Express Payout Queue</h3>
              <p className="text-xs text-[#A9BDD1]">
                {expressQueue.length} Finisher{expressQueue.length === 1 ? '' : 's'} Awaiting Cage Settlement
              </p>
            </div>
          </div>
          <SatinButton
            size="sm"
            variant="primary"
            onClick={() => openTaxModalForRow(activeRow)}
            data-testid="open-tax-5754-modal-btn"
            className="px-3 py-1.5 text-xs font-bold flex items-center gap-1.5"
          >
            <FileText className="w-3.5 h-3.5" /> W-2G / 1042-S / Form 5754 Split
          </SatinButton>
        </div>

        {expressQueue.length === 0 ? (
          <p className="text-xs text-[#A9BDD1]">No Unpaid ITM Busts Waiting In The Express Cage Queue.</p>
        ) : (
          <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
            {expressQueue.map(({ row, offer }) => {
              const pass = offer.express_payout_pass;
              return (
                <div key={row.entry_id} className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] flex items-center justify-between gap-2 flex-wrap">
                  <div className="min-w-0 text-xs">
                    <div className="font-bold text-[#F2F7FF]">
                      {row.position ? `#${row.position} · ` : ''}{row.player_name}
                      <span className="ml-2 font-mono text-[#A9BDD1]">{pass?.pass_code || ''}</span>
                    </div>
                    <div className="text-[#A9BDD1]">
                      Gross ${Number(row.amount || 0).toLocaleString()} · Net ${Number(pass?.net_winnings || 0).toLocaleString()}
                      {pass?.w2g_required ? ' · W-2G Required' : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <SatinButton
                      size="sm"
                      variant="secondary"
                      onClick={() => openTaxModalForRow(row)}
                      className="px-2.5 py-1 text-xs font-semibold"
                    >
                      5754 Tax
                    </SatinButton>
                    <SatinButton
                      size="sm"
                      variant="primary"
                      onClick={() => {
                        setSelectedEntryId(String(row.entry_id));
                        onFocusEntry?.(row.entry_id);
                      }}
                      className="px-2.5 py-1 text-xs font-bold"
                    >
                      Pay Express
                    </SatinButton>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Split-Tender Payouts Builder */}
      <div className="rounded-xl p-4 bg-[#0A1829] border border-[#445E77] space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <CreditCard className="w-4 h-4 text-[#F2F7FF]" />
            <div>
              <h3 className="text-sm font-bold text-[#F2F7FF]">Split-Tender Cage Payout Reconciliation</h3>
              <p className="text-xs text-[#A9BDD1]">
                Combine Cash, Chips, Check, Wire, Or Player Bank With Penny-Exact Balance Verification.
              </p>
            </div>
          </div>
          {unpaidQueue.length > 0 && (
            <select
              value={activeRow?.entry_id || ''}
              onChange={(e) => setSelectedEntryId(e.target.value)}
              aria-label="Select Finisher For Split-Tender Payout"
              className="px-2.5 py-1.5 rounded-lg bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
            >
              {unpaidQueue.map((r) => (
                <option key={r.entry_id} value={r.entry_id}>
                  {r.position ? `#${r.position} ` : ''}{r.player_name} (${Number(r.amount || 0).toLocaleString()})
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="space-y-2">
          {tenders.map((t, idx) => (
            <div key={idx} className="grid grid-cols-12 gap-2 items-center">
              <select
                value={t.type}
                onChange={(e) => setTenders((prev) => prev.map((row, i) => (i === idx ? { ...row, type: e.target.value } : row)))}
                aria-label={`Payout Tender Method ${idx + 1}`}
                className="col-span-6 sm:col-span-4 min-w-0 max-sm:min-h-11 px-2.5 py-2 rounded-lg bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
              >
                {TENDER_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
              <input
                type="number"
                min="0"
                step="0.01"
                value={t.amount}
                onChange={(e) => setTenders((prev) => prev.map((row, i) => (i === idx ? { ...row, amount: e.target.value } : row)))}
                placeholder="Amount ($)"
                aria-label={`Payout Tender Amount ${idx + 1}`}
                className="col-span-6 sm:col-span-4 min-w-0 max-sm:min-h-11 px-2.5 py-2 rounded-lg bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
              />
              <input
                type="text"
                value={t.reference}
                onChange={(e) => setTenders((prev) => prev.map((row, i) => (i === idx ? { ...row, reference: e.target.value } : row)))}
                placeholder="Check / Wire Ref"
                aria-label={`Payout Tender Reference ${idx + 1}`}
                className="col-span-9 sm:col-span-3 min-w-0 max-sm:min-h-11 px-2.5 py-2 rounded-lg bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
              />
              <SatinButton
                size="sm"
                variant="secondary"
                disabled={tenders.length <= 1}
                onClick={() => setTenders((prev) => prev.filter((_, i) => i !== idx))}
                aria-label="Remove Tender Line"
                className="col-span-3 sm:col-span-1 min-w-0 max-sm:min-h-11 px-0 py-2 flex items-center justify-center"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </SatinButton>
            </div>
          ))}
        </div>

        <div className="flex items-center justify-between gap-2 flex-wrap pt-1">
          <SatinButton
            size="sm"
            variant="secondary"
            onClick={() => setTenders((prev) => [...prev, { type: 'check', amount: '', reference: '' }])}
            className="px-2.5 py-1.5 text-xs font-semibold flex items-center gap-1"
          >
            <Plus className="w-3.5 h-3.5" /> Add Tender Leg
          </SatinButton>
          <div className="text-xs text-[#A9BDD1]">
            Due <strong className="text-[#F2F7FF]">${splitSettlement.totalDue.toLocaleString()}</strong> · Tendered{' '}
            <strong className="text-[#F2F7FF]">${splitSettlement.totalTendered.toLocaleString()}</strong>
            {splitSettlement.shortfall > 0 && (
              <span className="ml-2 text-[#EF4444] font-bold">Short ${splitSettlement.shortfall.toLocaleString()}</span>
            )}
            {splitSettlement.overpaymentChange > 0 && (
              <span className="ml-2 text-[#EF4444] font-bold">Over ${splitSettlement.overpaymentChange.toLocaleString()}</span>
            )}
          </div>
          <SatinButton
            size="sm"
            variant="primary"
            disabled={!activeRow || !splitSettlement.balanced || splitSettlement.totalDue <= 0 || savingSplit}
            onClick={handleRecordSplitTenderPayout}
            className="px-3 py-1.5 text-xs font-bold flex items-center gap-1.5"
          >
            {savingSplit ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
            Record Split-Tender Payout
          </SatinButton>
        </div>
      </div>

      {/* IRS Form W-2G / Foreign 1042-S / Form 5754 Multi-Recipient Tax Split Modal */}
      <SatinDialog
        id="td-tax-forms-5754"
        open={taxModalOpen}
        onDismiss={() => setTaxModalOpen(false)}
        labelledBy="td-tax-5754-title"
        sheetClassName="w-full max-w-3xl max-h-[90vh] overflow-y-auto p-5 space-y-4 border border-[#1E3A5F]"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FileText className="w-5 h-5 text-[#F2F7FF]" />
            <h2 id="td-tax-5754-title" className="text-base font-bold text-[#F2F7FF]">
              IRS Form W-2G · Foreign 1042-S · Form 5754 Multi-Recipient Tax Split
            </h2>
          </div>
          <SatinButton variant="secondary" size="sm" onClick={() => setTaxModalOpen(false)} aria-label="Close Tax Split Modal">
            <X className="w-4 h-4" />
          </SatinButton>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="block space-y-1">
            <span className="block text-[11px] font-semibold uppercase text-[#A9BDD1]">Gross Prize Payout ($)</span>
            <input
              type="number"
              min="0"
              value={taxGross}
              onChange={(e) => setTaxGross(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-[#0D192E] border border-[#1E3A5F] text-sm text-[#F2F7FF]"
            />
          </label>
          <label className="block space-y-1">
            <span className="block text-[11px] font-semibold uppercase text-[#A9BDD1]">Total Entry Buy-In Basis ($)</span>
            <input
              type="number"
              min="0"
              value={taxBuyin}
              onChange={(e) => setTaxBuyin(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-[#0D192E] border border-[#1E3A5F] text-sm text-[#F2F7FF]"
            />
          </label>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-[#A9BDD1]">
              Beneficial Recipients (IRS Form 5754 Attribution)
            </span>
            <SatinButton
              size="sm"
              variant="secondary"
              onClick={() => setRecipients((prev) => [
                ...prev,
                { recipient_name: `Backing Partner ${prev.length + 1}`, share_pct: '25', tin_provided: true, is_foreign: false, treaty_exempt: false },
              ])}
              className="px-2.5 py-1 text-xs font-semibold flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" /> Add Recipient
            </SatinButton>
          </div>

          {recipients.map((rec, idx) => (
            <div key={idx} className="p-3 rounded-lg bg-[#0D192E] border border-[#1E3A5F] space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-center">
                <input
                  type="text"
                  value={rec.recipient_name}
                  onChange={(e) => setRecipients((prev) => prev.map((r, i) => (i === idx ? { ...r, recipient_name: e.target.value } : r)))}
                  placeholder="Recipient Legal Name"
                  aria-label={`Form 5754 Recipient ${idx + 1} Name`}
                  className="sm:col-span-2 px-2.5 py-1.5 rounded bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                />
                <input
                  type="number"
                  min="0"
                  max="100"
                  value={rec.share_pct}
                  onChange={(e) => setRecipients((prev) => prev.map((r, i) => (i === idx ? { ...r, share_pct: e.target.value } : r)))}
                  placeholder="Share %"
                  aria-label={`Form 5754 Recipient ${idx + 1} Share Percentage`}
                  className="px-2.5 py-1.5 rounded bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                />
                <SatinButton
                  size="sm"
                  variant="secondary"
                  disabled={recipients.length <= 1}
                  onClick={() => setRecipients((prev) => prev.filter((_, i) => i !== idx))}
                  className="py-1.5 text-xs font-semibold"
                >
                  Remove
                </SatinButton>
              </div>
              <div className="flex flex-wrap gap-4 text-xs text-[#F2F7FF]">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={rec.tin_provided}
                    onChange={(e) => setRecipients((prev) => prev.map((r, i) => (i === idx ? { ...r, tin_provided: e.target.checked } : r)))}
                    className="accent-[#1054AE]"
                  />
                  SSN / ITIN Provided
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={rec.is_foreign}
                    onChange={(e) => setRecipients((prev) => prev.map((r, i) => (i === idx ? { ...r, is_foreign: e.target.checked } : r)))}
                    className="accent-[#1054AE]"
                  />
                  Foreign Person (1042-S)
                </label>
                {rec.is_foreign && (
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={rec.treaty_exempt}
                      onChange={(e) => setRecipients((prev) => prev.map((r, i) => (i === idx ? { ...r, treaty_exempt: e.target.checked } : r)))}
                      className="accent-[#1054AE]"
                    />
                    Tax Treaty Exempt (W-8BEN)
                  </label>
                )}
              </div>
            </div>
          ))}
        </div>

        <div className="rounded-xl p-3.5 bg-[#0D192E] border border-[#1E3A5F] space-y-2.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-xs font-bold uppercase text-[#F2F7FF]">
              Computed IRS Tax Forms &amp; Withholding Summary
            </span>
            <span
              className="px-2 py-0.5 rounded text-[11px] font-bold"
              style={{
                background: taxSummary.requiresForm5754 ? '#DC2626' : '#0D192E',
                color: '#FFFFFF',
              }}
            >
              {taxSummary.requiresForm5754 ? 'IRS Form 5754 Required' : 'Single-Recipient Filing'}
            </span>
          </div>

          <div className="space-y-1.5">
            {taxSummary.recipients.map((r, idx) => (
              <div key={idx} className="p-2 rounded-lg bg-[#0A1829] border border-[#1E3A5F] flex items-center justify-between gap-2 flex-wrap text-xs">
                <div>
                  <strong className="text-[#F2F7FF]">{r.recipient_name}</strong>
                  <span className="text-[#A9BDD1] ml-2">
                    ({r.share_pct}% · Net Taxable ${r.net_taxable_winnings.toLocaleString()})
                  </span>
                </div>
                <div className="flex items-center gap-2 font-mono">
                  <span className="px-2 py-0.5 rounded bg-[#0D192E] text-[#F2F7FF] font-bold">{r.form_type}</span>
                  {r.withholding_amount > 0 && (
                    <span className="text-[#EF4444] font-bold">Withhold ${r.withholding_amount.toLocaleString()}</span>
                  )}
                  <strong className="text-[#F2F7FF]">Pay ${r.net_disbursement_to_player.toLocaleString()}</strong>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2">
          <SatinButton variant="secondary" onClick={() => setTaxModalOpen(false)} className="px-4 py-2 text-xs font-semibold">
            Close
          </SatinButton>
          <SatinButton variant="primary" onClick={handlePrintTaxFormsSummary} className="px-4 py-2 text-xs font-bold flex items-center gap-1.5">
            <Printer className="w-3.5 h-3.5" /> Print W-2G / 1042-S / 5754 Worksheet
          </SatinButton>
        </div>
      </SatinDialog>
    </div>
  );
}

/* ─── 4. TD REPORTS: MULTI-DAY ESCROW & PHYSICAL BOUNTY TOKEN RECONCILIATION ─ */
export function TdReportsWave4Section({
  reportData = {},
  radarEntries = [],
}) {
  const tournament = asObject(reportData?.tournament);
  const entries = asArray(reportData?.entries).length > 0 ? asArray(reportData?.entries) : asArray(radarEntries);
  const summary = asObject(reportData?.summary);

  const defaultPaidBountyEntries = useMemo(() => {
    const nonCancelled = entries.filter((e) => e && e.status !== 'cancelled');
    const rebuys = nonCancelled.reduce((s, e) => s + (Number(e.rebuy_count) || 0), 0);
    return nonCancelled.length + rebuys;
  }, [entries]);

  const defaultSurviving = useMemo(
    () => entries.filter((e) => ['active', 'seated', 'bagged'].includes(e?.status)).length,
    [entries]
  );

  const defaultKnockedOut = useMemo(
    () => entries.reduce((s, e) => s + (Number(e?.bounties_collected ?? e?.knockouts ?? 0) || 0), 0),
    [entries]
  );

  const [redeemedInput, setRedeemedInput] = useState('');
  const [playerHeldInput, setPlayerHeldInput] = useState('0');
  const [day2PaidInput, setDay2PaidInput] = useState('');

  const bountyPerToken = Math.max(
    0,
    Number(tournament.bounty_amount ?? summary.bounty_per_entry ?? (defaultPaidBountyEntries > 0 && Number(summary.bounty_pool) > 0 ? Number(summary.bounty_pool) / defaultPaidBountyEntries : 0)) || 0
  );

  const bountyReconciliation = useMemo(
    () => reconcilePhysicalBountyTokens({
      totalPaidBountyEntries: defaultPaidBountyEntries,
      redeemedTokensAtCage: redeemedInput !== '' ? Number(redeemedInput) : defaultKnockedOut,
      activeSurvivingPlayers: defaultSurviving,
      unredeemedPlayerHeldTokens: Number(playerHeldInput) || 0,
      bountyPerToken,
    }),
    [defaultPaidBountyEntries, redeemedInput, defaultKnockedOut, defaultSurviving, playerHeldInput, bountyPerToken]
  );

  const escrowLedger = useMemo(() => {
    const rawFlights = asArray(reportData?.flights);
    const flights = rawFlights.length > 0
      ? rawFlights
      : [{
          id: tournament.id || 'flight-1',
          flight_label: tournament.flight_label || tournament.name || 'Flight 1A',
          entries: Number(summary.total_entries ?? reportData?.counts?.entries ?? entries.length) || 0,
          buyin_amount: Number(tournament.buyin_amount) || 0,
          buyin_fee: Number(tournament.buyin_fee) || 0,
          prize_pool_collected: Number(summary.prize_pool ?? reportData?.derivation?.prize_pool_collected ?? 0) || undefined,
          payouts_paid: Number(reportData?.actual_out?.total ?? 0) || 0,
        }];
    const defaultDay2Paid = Number(reportData?.expected_out?.payouts ?? 0) || 0;
    return computeMultiDayEscrowLedger({
      flights,
      day2PayoutsPaid: day2PaidInput !== '' ? Number(day2PaidInput) : defaultDay2Paid,
      seriesGuarantee: Number(tournament.guaranteed_pool ?? tournament.guarantee ?? 0) || 0,
    });
  }, [reportData, tournament, summary, entries.length, day2PaidInput]);

  return (
    <div className="space-y-3">
      {/* Multi-Day Prize Pool Escrow Sub-Ledger */}
      <div className="rounded-xl p-4 bg-[#0D192E] border border-[#1E3A5F] space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-[#F2F7FF]" />
            <div>
              <h3 className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                Multi-Day Prize Pool Escrow Sub-Ledger
              </h3>
              <p className="text-[11px] text-[#A9BDD1]">
                Tracks Flight Carryover Liability, Day 1 Min-Cashes, And Day 2 Escrow Release
              </p>
            </div>
          </div>
          <span
            className="px-2 py-0.5 rounded text-[11px] font-bold"
            style={{
              background: escrowLedger.settled ? '#0D192E' : '#1054AE',
              color: '#F2F7FF',
            }}
          >
            {escrowLedger.settled ? 'Escrow Settled ($0.00)' : `Escrow Liability $${escrowLedger.remainingEscrowLiability.toLocaleString()}`}
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
          <div className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F]">
            <div className="text-[10px] uppercase text-[#A9BDD1]">Collected Pool</div>
            <div className="font-bold text-[#F2F7FF]">${escrowLedger.totalCollectedPool.toLocaleString()}</div>
          </div>
          <div className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F]">
            <div className="text-[10px] uppercase text-[#A9BDD1]">Carried To Day 2</div>
            <div className="font-bold text-[#F2F7FF]">${escrowLedger.totalEscrowCarried.toLocaleString()}</div>
          </div>
          <div className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F]">
            <div className="text-[10px] uppercase text-[#A9BDD1]">Overlay Top-Up</div>
            <div className="font-bold" style={{ color: escrowLedger.overlayTopUp > 0 ? '#EF4444' : '#F2F7FF' }}>
              ${escrowLedger.overlayTopUp.toLocaleString()}
            </div>
          </div>
          <div className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F]">
            <div className="text-[10px] uppercase text-[#A9BDD1]">Day 2 Disbursed</div>
            <input
              type="number"
              min="0"
              value={day2PaidInput}
              onChange={(e) => setDay2PaidInput(e.target.value)}
              placeholder={String(escrowLedger.day2PayoutsPaid)}
              aria-label="Day 2 Payouts Disbursed"
              className="w-full mt-0.5 px-2 py-1 rounded bg-[#0D192E] border border-[#1E3A5F] text-xs font-bold text-[#F2F7FF]"
            />
          </div>
        </div>
      </div>

      {/* Physical Bounty Token / Lammer Custody Reconciliation */}
      <div
        className="rounded-xl p-4 bg-[#0D192E] space-y-3"
        style={{ border: `1px solid ${bountyReconciliation.balanced ? '#1E3A5F' : '#EF4444'}` }}
      >
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <Coins className="w-4 h-4 text-[#F2F7FF]" />
            <div>
              <h3 className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                Physical Bounty Token / Lammer Custody Reconciliation
              </h3>
              <p className="text-[11px] text-[#A9BDD1]">
                Issued {bountyReconciliation.issuedTokens} Tokens · Accounted {bountyReconciliation.accountedTokens} Tokens (${bountyPerToken.toLocaleString()}/Token)
              </p>
            </div>
          </div>
          <span
            className="px-2 py-0.5 rounded text-[11px] font-bold"
            style={{
              background: bountyReconciliation.balanced ? '#0D192E' : '#DC2626',
              color: '#FFFFFF',
            }}
          >
            {bountyReconciliation.balanced
              ? 'Tokens Balanced'
              : `${bountyReconciliation.varianceTokens > 0 ? '+' : ''}${bountyReconciliation.varianceTokens} Token Variance ($${bountyReconciliation.dollarVariance.toLocaleString()})`}
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
          <div className="p-2 rounded-lg bg-[#0A1829] border border-[#1E3A5F]">
            <div className="text-[10px] uppercase text-[#A9BDD1]">Active On Felt</div>
            <div className="font-bold text-[#F2F7FF] mt-1">{bountyReconciliation.activeOnFelt}</div>
          </div>
          <label className="p-2 rounded-lg bg-[#0A1829] border border-[#1E3A5F] block">
            <span className="block text-[10px] uppercase text-[#A9BDD1]">Redeemed At Cage</span>
            <input
              type="number"
              min="0"
              value={redeemedInput}
              onChange={(e) => setRedeemedInput(e.target.value)}
              placeholder={String(defaultKnockedOut)}
              className="w-full mt-0.5 px-2 py-1 rounded bg-[#0D192E] border border-[#1E3A5F] text-xs font-bold text-[#F2F7FF]"
            />
          </label>
          <label className="p-2 rounded-lg bg-[#0A1829] border border-[#1E3A5F] block">
            <span className="block text-[10px] uppercase text-[#A9BDD1]">Player-Held Out</span>
            <input
              type="number"
              min="0"
              value={playerHeldInput}
              onChange={(e) => setPlayerHeldInput(e.target.value)}
              className="w-full mt-0.5 px-2 py-1 rounded bg-[#0D192E] border border-[#1E3A5F] text-xs font-bold text-[#F2F7FF]"
            />
          </label>
          <div className="p-2 rounded-lg bg-[#0A1829] border border-[#1E3A5F]">
            <div className="text-[10px] uppercase text-[#A9BDD1]">Outstanding Liability</div>
            <div className="font-bold text-[#F2F7FF] mt-1">${bountyReconciliation.outstandingBountyLiability.toLocaleString()}</div>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ─── 5. TD RESULTS: POST-EVENT STRUCTURE AUTO-TUNER DEBRIEF ────────────── */
export function TdResultsStructureAutoTunerPanel({
  tournamentId,
  tournament = {},
  entries = [],
  onToast,
}) {
  const [applyingTune, setApplyingTune] = useState(false);
  const [appliedOnce, setAppliedOnce] = useState(false);

  const blindStructure = useMemo(() => {
    const raw = tournament?.blind_structure;
    if (Array.isArray(raw)) return raw;
    if (typeof raw === 'string') {
      try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    }
    return [];
  }, [tournament?.blind_structure]);

  const plannedMinutes = useMemo(() => {
    const sum = blindStructure.reduce((acc, r) => acc + (Number(r?.duration ?? r?.duration_minutes ?? 0) || 0), 0);
    return Math.max(90, sum || 360);
  }, [blindStructure]);

  const actualMinutes = useMemo(() => {
    const startTs = Date.parse(tournament?.actual_start || tournament?.scheduled_start || '');
    const endTs = Date.parse(tournament?.ended_at || tournament?.completed_at || '');
    if (Number.isFinite(startTs) && Number.isFinite(endTs) && endTs > startTs) {
      return Math.max(30, Math.round((endTs - startTs) / 60000));
    }
    return plannedMinutes;
  }, [tournament?.actual_start, tournament?.scheduled_start, tournament?.ended_at, tournament?.completed_at, plannedMinutes]);

  const targetFtAvgBb = Math.max(10, Number(tournament?.settings?.ft_min_avg_bb) || 25);

  const computedFtBb = useMemo(() => {
    const saved = Number(tournament?.settings?.final_table_avg_bb ?? tournament?.final_table_avg_bb);
    if (Number.isFinite(saved) && saved > 0) return Math.round(saved * 10) / 10;
    const playLevels = blindStructure.filter((l) => l && !l.is_break);
    const idx = Math.min(playLevels.length - 1, Math.max(0, Number(tournament?.current_level) || 0));
    const bb = Math.max(1, Number(playLevels[idx]?.big_blind) || 2000);
    const totalEntries = Math.max(1, asArray(entries).filter((e) => e?.status !== 'cancelled').length);
    const totalChips = totalEntries * Math.max(1000, Number(tournament?.starting_chips) || 20000);
    const ftSeats = Math.min(totalEntries, Number(tournament?.settings?.table_max) || 9);
    return Math.max(5, Math.round(((totalChips / Math.max(1, ftSeats)) / bb) * 10) / 10);
  }, [tournament, blindStructure, entries]);

  const [ftAvgBbInput, setFtAvgBbInput] = useState('');
  const effectiveFtBb = ftAvgBbInput !== '' ? Math.max(1, Number(ftAvgBbInput) || computedFtBb) : computedFtBb;

  const debrief = useMemo(
    () => computePostEventStructureAutoTune({
      plannedMinutes,
      actualMinutes,
      finalTableAvgBb: effectiveFtBb,
      targetFtAvgBb,
      blindStructure,
    }),
    [plannedMinutes, actualMinutes, effectiveFtBb, targetFtAvgBb, blindStructure]
  );

  const handleApplyAutoTune = async () => {
    if (applyingTune) return;
    setApplyingTune(true);
    try {
      const res = await commanderFetch('/api/commander/tournaments/templates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'auto_tune_template',
          venue_id: tournament?.venue_id || null,
          tournament_id: tournamentId || tournament?.id || null,
          template_id: tournament?.settings?.template_id || null,
          name: `${tournament?.name || 'Tournament'} (Auto-Tuned)`,
          planned_minutes: debrief.plannedMinutes,
          actual_minutes: debrief.actualMinutes,
          final_table_avg_bb: debrief.finalTableAvgBb,
          target_ft_avg_bb: debrief.targetFtAvgBb,
          tuned_structure: debrief.tunedStructure,
          blind_structure: debrief.tunedStructure,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        onToast?.({ type: 'error', text: extractErr(json, 'Could Not Apply Auto-Tune To Venue Template.') });
        return;
      }
      setAppliedOnce(true);
      const d = apiData(json);
      const persisted = Boolean(d?.persisted ?? d?.template);
      onToast?.({
        type: 'success',
        text: d.message || (persisted
          ? 'Auto-Tuned Blind Structure Saved To Venue Templates.'
          : 'Preview Computed (No Linked Venue Template).'),
      });
    } catch {
      onToast?.({ type: 'error', text: 'Could Not Apply Auto-Tune To Venue Template.' });
    } finally {
      setApplyingTune(false);
    }
  };

  return (
    <div className="rounded-xl p-4 bg-[#0D192E] border border-[#1E3A5F] space-y-3 no-print">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <SlidersHorizontal className="w-4 h-4 text-[#F2F7FF]" />
          <div>
            <h3 className="text-sm font-bold text-[#F2F7FF]">Post-Event Structure Auto-Tuner Debrief</h3>
            <p className="text-xs text-[#A9BDD1]">
              Compares Planned Vs Actual Runtime &amp; Final Table Stack Depth
            </p>
          </div>
        </div>
        <span
          className="px-2.5 py-0.5 rounded-full text-xs font-bold"
          style={{
            background: debrief.needsTuning ? '#1054AE' : '#0D192E',
            color: '#F2F7FF',
          }}
        >
          {debrief.needsTuning ? 'Auto-Tune Recommended' : 'Structure Calibrated'}
        </span>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
        <div className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F]">
          <div className="text-[10px] uppercase text-[#A9BDD1]">Planned Runtime</div>
          <div className="font-bold text-[#F2F7FF] mt-0.5">{Math.floor(debrief.plannedMinutes / 60)}h {debrief.plannedMinutes % 60}m</div>
        </div>
        <div className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F]">
          <div className="text-[10px] uppercase text-[#A9BDD1]">Actual Runtime</div>
          <div className="font-bold text-[#F2F7FF] mt-0.5">
            {Math.floor(debrief.actualMinutes / 60)}h {debrief.actualMinutes % 60}m ({debrief.driftMinutes > 0 ? `+${debrief.driftMinutes}m` : `${debrief.driftMinutes}m`})
          </div>
        </div>
        <label className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] block">
          <span className="block text-[10px] uppercase text-[#A9BDD1]">Actual FT Avg BB</span>
          <input
            type="number"
            min="1"
            max="200"
            value={ftAvgBbInput}
            onChange={(e) => setFtAvgBbInput(e.target.value)}
            placeholder={String(computedFtBb)}
            className="w-full mt-0.5 px-2 py-0.5 rounded bg-[#0D192E] border border-[#1E3A5F] text-xs font-bold text-[#F2F7FF]"
          />
        </label>
        <div className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F]">
          <div className="text-[10px] uppercase text-[#A9BDD1]">Target FT Depth</div>
          <div className="font-bold text-[#F2F7FF] mt-0.5">{debrief.targetFtAvgBb} BB</div>
        </div>
      </div>

      {debrief.recommendations.length > 0 ? (
        <ul className="space-y-1 text-xs text-[#F2F7FF]">
          {debrief.recommendations.map((rec, idx) => (
            <li key={idx} className="px-3 py-1.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F]">
              {rec}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-[#A9BDD1]">
          Runtime Drift Is Within +/-25 Minutes And Final Table Stack Depth Met Target Playability.
        </p>
      )}

      <SatinButton
        variant="primary"
        disabled={applyingTune || blindStructure.length === 0}
        onClick={handleApplyAutoTune}
        data-testid="apply-auto-tune-template-btn"
        className="w-full min-h-[44px] text-xs font-bold flex items-center justify-center gap-2"
      >
        {applyingTune ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
        {applyingTune ? 'Applying Auto-Tune...' : appliedOnce ? 'Re-Apply Auto-Tune To Template' : 'Apply Auto-Tune To Template'}
      </SatinButton>
    </div>
  );
}

/* ─── 6. TD REGISTER: FREEROLL QUALIFICATION, SPLIT-TENDER & VOUCHER ────── */
export function TdRegisterWave4Panel({
  tournament = {},
  selectedPlayer = null,
  venueId = null,
  dealerBonusCost = 0,
  onChangeWave4Checkout,
}) {
  const [cashHoursInput, setCashHoursInput] = useState('');
  const [leaguePtsInput, setLeaguePtsInput] = useState('');
  const [splitEnabled, setSplitEnabled] = useState(false);
  const [tenders, setTenders] = useState([
    { type: 'cash', amount: '' },
    { type: 'chips', amount: '' },
  ]);
  const [voucherCode, setVoucherCode] = useState('');

  const rules = asObject(tournament?.settings?.freeroll_qualification);
  const hasQualificationGate = Number(rules.min_cash_hours) > 0 || Number(rules.min_league_points) > 0;

  const baseBuyin = Math.max(0, Number(tournament?.buyin_amount) || 0);
  const baseFee = Math.max(0, Number(tournament?.buyin_fee) || 0);
  const effectiveDealerBonus = Math.max(0, Number(dealerBonusCost) || 0);

  const playerCashMinutes = cashHoursInput !== ''
    ? Math.max(0, (Number(cashHoursInput) || 0) * 60)
    : Math.max(0, Number(selectedPlayer?.cash_minutes_played ?? ((Number(selectedPlayer?.cash_hours) || 0) * 60)));

  const playerLeaguePoints = leaguePtsInput !== ''
    ? Math.max(0, Number(leaguePtsInput) || 0)
    : Math.max(0, Number(selectedPlayer?.league_points ?? 0));

  const qualification = useMemo(
    () => evaluateFreerollQualification({
      cashMinutesPlayed: playerCashMinutes,
      leaguePoints: playerLeaguePoints,
      baseBuyin,
      rules,
    }),
    [playerCashMinutes, playerLeaguePoints, baseBuyin, rules]
  );

  const totalDue = Math.max(0, qualification.effectiveBuyin + baseFee + effectiveDealerBonus);

  const splitResult = useMemo(
    () => reconcileSplitTenderSettlement({
      totalDue,
      tenders: tenders.map((t) => ({ type: t.type, amount: Number(t.amount) || 0 })),
    }),
    [totalDue, tenders]
  );

  const voucherParsed = useMemo(() => {
    const raw = voucherCode.trim();
    if (!raw) return null;
    if (raw.startsWith('{')) {
      try {
        const obj = JSON.parse(raw);
        const verified = verifyCrossVenueSatelliteVoucher(obj, venueId || tournament?.venue_id);
        return { ...verified, voucher: obj };
      } catch {
        return { valid: false, reason: 'Invalid Voucher JSON Payload.' };
      }
    }
    const parts = raw.split('-');
    if (parts[0] === 'XVSAT' && parts.length >= 4 && /^[A-Z0-9]{6,}$/i.test(parts[parts.length - 1])) {
      const targetV = parts[2];
      const curV = String(venueId || tournament?.venue_id || '');
      if (targetV && curV && targetV !== '0' && targetV !== curV) {
        return { valid: false, reason: `Designated For Venue ${targetV} (Current Venue ${curV}).` };
      }
      return { valid: true, voucher_code: raw, source_venue_id: parts[1], target_venue_id: targetV };
    }
    return { valid: false, reason: 'Enter A Valid XVSAT Voucher Code Or Signed Voucher JSON.' };
  }, [voucherCode, venueId, tournament?.venue_id]);

  useEffect(() => {
    onChangeWave4Checkout?.({
      qualification,
      splitEnabled,
      splitBalanced: !splitEnabled || splitResult.balanced,
      splitTenders: splitEnabled ? splitResult.tenders : null,
      voucherCode: voucherParsed?.valid ? (voucherParsed.voucher_code || voucherCode.trim()) : (voucherCode.trim() || null),
      crossVenueVoucher: voucherParsed?.valid && voucherParsed.voucher ? voucherParsed.voucher : null,
      voucherValid: !voucherCode.trim() || Boolean(voucherParsed?.valid),
    });
  }, [qualification, splitEnabled, splitResult, voucherCode, voucherParsed, onChangeWave4Checkout]);

  return (
    <div className="space-y-3 mb-3">
      {/* Freeroll Cash-Hours Auto-Qualification Live Readout */}
      {(hasQualificationGate || baseBuyin === 0) && (
        <div
          className="rounded-xl p-3.5 bg-[#0D192E] space-y-2.5"
          style={{ border: `1px solid ${qualification.qualified ? '#1E3A5F' : '#EF4444'}` }}
        >
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
              Freeroll Cash-Hours &amp; League Qualification Gate
            </span>
            <span
              className="px-2 py-0.5 rounded text-[11px] font-bold"
              style={{
                background: qualification.qualified ? '#1054AE' : '#DC2626',
                color: '#FFFFFF',
              }}
            >
              {qualification.tier === 'full_freeroll'
                ? 'Qualified ($0 Freeroll)'
                : qualification.tier === 'partial_discount'
                  ? `Discount Tier ($${qualification.effectiveBuyin} Buy-In)`
                  : qualification.tier === 'ineligible'
                    ? 'Ineligible (Strict Gate)'
                    : qualification.tier === 'open'
                      ? 'Open Freeroll'
                      : `Fallback ($${qualification.effectiveBuyin} Buy-In)`}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2 text-xs">
            <label className="block">
              <span className="block text-[10px] uppercase text-[#A9BDD1] mb-1">
                Cash Hours Logged (Min {Number(rules.min_cash_hours) || 0}h)
              </span>
              <input
                type="number"
                min="0"
                step="0.5"
                value={cashHoursInput}
                onChange={(e) => setCashHoursInput(e.target.value)}
                placeholder={String(qualification.hoursPlayed)}
                className="w-full px-2.5 py-1.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
              />
            </label>
            <label className="block">
              <span className="block text-[10px] uppercase text-[#A9BDD1] mb-1">
                League Points (Min {Number(rules.min_league_points) || 0})
              </span>
              <input
                type="number"
                min="0"
                value={leaguePtsInput}
                onChange={(e) => setLeaguePtsInput(e.target.value)}
                placeholder={String(qualification.leaguePoints)}
                className="w-full px-2.5 py-1.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
              />
            </label>
          </div>
          {qualification.hoursShortfall > 0 && (
            <p className="text-xs text-[#A9BDD1]">
              Shortfall: {qualification.hoursShortfall}h Needed For Full Freeroll Tier.
            </p>
          )}
        </div>
      )}

      {/* Split-Tender Buy-In Breakdown Toggle & Cross-Venue Voucher Input */}
      <div className="rounded-xl p-3.5 bg-[#0A1829] border border-[#1E3A5F] space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <span className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF] block">
              Split-Tender Buy-In &amp; Cross-Venue Voucher
            </span>
            <span className="text-[11px] text-[#A9BDD1]">
              Total Due: ${totalDue.toLocaleString()}
            </span>
          </div>
          <SatinButton
            size="sm"
            variant={splitEnabled ? 'primary' : 'secondary'}
            onClick={() => setSplitEnabled((v) => !v)}
            className="px-3 py-1 text-xs font-semibold"
          >
            {splitEnabled ? 'Split-Tender Active' : 'Split Tender'}
          </SatinButton>
        </div>

        {splitEnabled && (
          <div className="space-y-2 pt-1 border-t border-[#1E3A5F]">
            {tenders.map((t, idx) => (
              <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                <select
                  value={t.type}
                  onChange={(e) => setTenders((prev) => prev.map((r, i) => (i === idx ? { ...r, type: e.target.value } : r)))}
                  aria-label={`Buy-In Tender Method ${idx + 1}`}
                  className="col-span-6 px-2.5 py-1.5 rounded-lg bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                >
                  {BUY_IN_PAYMENT_METHOD_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={t.amount}
                  onChange={(e) => setTenders((prev) => prev.map((r, i) => (i === idx ? { ...r, amount: e.target.value } : r)))}
                  placeholder="Amount ($)"
                  aria-label={`Buy-In Tender Amount ${idx + 1}`}
                  className="col-span-5 px-2.5 py-1.5 rounded-lg bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                />
                <SatinButton
                  size="sm"
                  variant="secondary"
                  disabled={tenders.length <= 1}
                  onClick={() => setTenders((prev) => prev.filter((_, i) => i !== idx))}
                  aria-label="Remove Buy-In Tender"
                  className="col-span-1 px-0 py-1.5 flex items-center justify-center"
                >
                  <X className="w-3.5 h-3.5" />
                </SatinButton>
              </div>
            ))}
            <div className="flex items-center justify-between text-xs">
              <SatinButton
                size="sm"
                variant="secondary"
                onClick={() => setTenders((prev) => [...prev, { type: 'voucher', amount: '' }])}
                className="px-2 py-1 text-[11px] font-semibold"
              >
                + Add Tender
              </SatinButton>
              <span style={{ color: splitResult.balanced ? '#F2F7FF' : '#EF4444' }} className="font-semibold">
                {splitResult.balanced
                  ? `Balanced ($${splitResult.totalTendered.toLocaleString()})`
                  : splitResult.shortfall > 0
                    ? `Short $${splitResult.shortfall.toLocaleString()}`
                    : `Change Due $${splitResult.overpaymentChange.toLocaleString()}`}
              </span>
            </div>
          </div>
        )}

        <label className="block space-y-1 pt-1 border-t border-[#1E3A5F]">
          <span className="block text-[10px] font-semibold uppercase text-[#A9BDD1]">
            Redeem Cross-Venue Satellite Voucher Code (Optional)
          </span>
          <input
            type="text"
            value={voucherCode}
            onChange={(e) => setVoucherCode(e.target.value)}
            placeholder="XVSAT-1996-1996-ABCDEF12"
            className="w-full px-3 py-1.5 rounded-lg bg-[#0D192E] border border-[#1E3A5F] text-xs font-mono text-[#F2F7FF]"
          />
          {voucherParsed && (
            <span className="block text-[11px] font-semibold" style={{ color: voucherParsed.valid ? '#F2F7FF' : '#EF4444' }}>
              {voucherParsed.valid ? 'Voucher Format Accepted For Redemption' : voucherParsed.reason}
            </span>
          )}
        </label>
      </div>
    </div>
  );
}

/* ─── 7. TD PLAYERS: 1-TAP BUSTED -> CASH WAITLIST & EXPRESS RE-ENTRY MODAL ─ */
export function TdPlayersBustCashBridgeDialog({
  open = false,
  onClose,
  tournament = {},
  bustedPlayer = null,
  serverOffer = null,
  lateRegOpen = false,
  venueId = null,
  onQuickReentry,
  onToast,
}) {
  const [cashGames, setCashGames] = useState([]);
  const [cashGamesFailed, setCashGamesFailed] = useState(false);
  const [joiningGameKey, setJoiningGameKey] = useState(null);

  useEffect(() => {
    const vid = venueId || tournament?.venue_id;
    if (!open || !vid) return undefined;
    const ctrl = new AbortController();
    commanderFetch(liveCashGamesUrl(vid), { signal: ctrl.signal })
      .then(async (r) => {
        const j = await readJson(r);
        if (ctrl.signal.aborted) return;
        const failed = apiFailed(r, j);
        setCashGamesFailed(failed);
        if (!failed) setCashGames(cashGamesForBustOffer(asArray(apiData(j).games)));
      })
      .catch(() => { if (!ctrl.signal.aborted) setCashGamesFailed(true); });
    return () => ctrl.abort();
  }, [open, venueId, tournament?.venue_id]);

  const offer = useMemo(() => {
    if (serverOffer && typeof serverOffer === 'object' && serverOffer.player_name) {
      return serverOffer;
    }
    return buildBustToCashConversionOffer({
      tournament,
      bustedEntry: bustedPlayer || {},
      cashGames,
      canReenter: Boolean(tournament?.allows_rebuys || tournament?.tournament_type !== 'freezeout'),
      lateRegOpen,
      payoutAmount: Number(bustedPlayer?.payout_amount) || 0,
      finishPosition: bustedPlayer?.finish_position || null,
    });
  }, [serverOffer, tournament, bustedPlayer, cashGames, lateRegOpen]);

  const qrData = useMemo(() => {
    const code = offer.express_reentry_code || offer.express_payout_pass?.pass_code || '';
    if (!code) return null;
    try {
      return { code, ...qrSymbol(code, { quietZone: 2 }) };
    } catch {
      return null;
    }
  }, [offer.express_reentry_code, offer.express_payout_pass?.pass_code]);

  const handleJoinCashWaitlist = async (game) => {
    const vid = venueId || tournament?.venue_id;
    if (!vid || joiningGameKey) return;
    const key = `${game.game_type}-${game.stakes}`;
    setJoiningGameKey(key);
    try {
      const res = await commanderFetch('/api/commander/waitlist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: vid,
          player_id: offer.player_id || bustedPlayer?.user_id || null,
          player_name: offer.player_name || bustedPlayer?.player_name || 'Player',
          game_type: game.game_type || 'NLH',
          stakes: game.stakes || '$1/$3',
          source: 'tournament_bust_bridge',
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        onToast?.({ type: 'error', text: extractErr(json, 'Could Not Add Player To Cash Waitlist.') });
        return;
      }
      onToast?.({
        type: 'success',
        text: `${offer.player_name} Added To ${game.stakes} ${game.game_type} Cash Game Waitlist.`,
      });
      onClose?.();
    } catch {
      onToast?.({ type: 'error', text: 'Could Not Add Player To Cash Waitlist.' });
    } finally {
      setJoiningGameKey(null);
    }
  };

  return (
    <SatinDialog
      id="td-bust-cash-bridge"
      open={open}
      onDismiss={onClose}
      labelledBy="td-bust-cash-bridge-title"
      sheetClassName="w-full max-w-lg max-h-[90vh] overflow-y-auto p-5 space-y-4 border border-[#1E3A5F]"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <QrCode className="w-5 h-5 text-[#F2F7FF]" />
          <h2 id="td-bust-cash-bridge-title" className="text-base font-bold text-[#F2F7FF]">
            Bust-To-Cash Waitlist &amp; Express Re-Entry Bridge
          </h2>
        </div>
        <SatinButton variant="secondary" size="sm" onClick={onClose} aria-label="Close Bust Conversion Bridge">
          <X className="w-4 h-4" />
        </SatinButton>
      </div>

      <p className="text-xs text-[#A9BDD1]">
        Player: <strong className="text-[#F2F7FF]">{offer.player_name}</strong>
        {offer.express_payout_pass
          ? ` · ITM Finisher ($${offer.express_payout_pass.gross_payout.toLocaleString()})`
          : ' · Transition Directly Into Live Cash Action Or Express Re-Entry'}
      </p>

      {qrData && (
        <div className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] flex items-center gap-4">
          <div className="w-24 h-24 rounded-lg bg-white p-1.5 flex-shrink-0 flex items-center justify-center">
            <svg
              viewBox={`${-qrData.quietZone} ${-qrData.quietZone} ${qrData.width} ${qrData.width}`}
              shapeRendering="crispEdges"
              className="w-full h-full"
              role="img"
              aria-label={`Express Pass QR ${qrData.code}`}
            >
              <rect x={-qrData.quietZone} y={-qrData.quietZone} width={qrData.width} height={qrData.width} fill="#FFFFFF" />
              <path d={qrData.path} fill="#0A1829" />
            </svg>
          </div>
          <div className="space-y-1 min-w-0">
            <div className="text-[10px] uppercase font-bold text-[#A9BDD1]">
              {offer.express_reentry_code ? 'Express Cage Re-Entry QR' : 'Express ITM Cage Payout Pass'}
            </div>
            <div className="font-mono text-sm font-bold text-[#F2F7FF] break-all">{qrData.code}</div>
            {offer.reentry_eligible && (
              <div className="text-xs text-[#A9BDD1]">
                Re-Entry Total: ${offer.reentry_total_cost.toLocaleString()}
              </div>
            )}
          </div>
        </div>
      )}

      {offer.reentry_eligible && bustedPlayer && onQuickReentry && (
        <SatinButton
          variant="primary"
          onClick={() => {
            onClose?.();
            onQuickReentry(bustedPlayer);
          }}
          className="w-full min-h-[44px] text-xs font-bold flex items-center justify-center gap-2"
        >
          <RotateCcw className="w-4 h-4" /> 1-Tap Express Re-Enter Now (${offer.reentry_total_cost.toLocaleString()})
        </SatinButton>
      )}

      <div className="space-y-2">
        <div className="text-xs font-bold uppercase tracking-wider text-[#A9BDD1]">
          1-Tap Add To Live Cash Game Waitlist
        </div>
        {asArray(offer.recommended_cash_games).length === 0 ? (
          <p className="text-xs text-[#A9BDD1] p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F]">
            {cashGamesFailed ? 'Could Not Load Live Cash Games' : 'No Live Cash Games Currently Running'}
          </p>
        ) : asArray(offer.recommended_cash_games).map((g, idx) => {
          const key = `${g.game_type}-${g.stakes}`;
          return (
            <div key={`${key}-${idx}`} className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] flex items-center justify-between gap-2">
              <div className="text-xs">
                <strong className="text-[#F2F7FF]">{g.stakes} {g.game_type}</strong>
                <span className="text-[#A9BDD1] ml-2">
                  {g.instant_seat_available
                    ? `${g.open_seats} Open Seat${g.open_seats === 1 ? '' : 's'} Now`
                    : `${g.waitlist_count} Waiting (~${g.estimated_wait_minutes}m)`}
                </span>
              </div>
              <SatinButton
                size="sm"
                variant="primary"
                disabled={joiningGameKey === key}
                onClick={() => handleJoinCashWaitlist(g)}
                className="px-3 py-1.5 text-xs font-bold"
              >
                {joiningGameKey === key ? 'Adding...' : 'Join Waitlist'}
              </SatinButton>
            </div>
          );
        })}
      </div>
    </SatinDialog>
  );
}

export default function Wave4TdOperationsPanels(props) {
  switch (props.mode) {
    case 'clock':
      return <TdClockWave4Panel {...props} />;
    case 'dealers':
      return <TdDealersStringAndTokesPanel {...props} />;
    case 'payouts':
      return <TdPayoutsWave4Section {...props} />;
    case 'reports':
      return <TdReportsWave4Section {...props} />;
    case 'results':
      return <TdResultsStructureAutoTunerPanel {...props} />;
    case 'register':
      return <TdRegisterWave4Panel {...props} />;
    case 'players-bust-bridge':
      return <TdPlayersBustCashBridgeDialog {...props} />;
    default:
      return null;
  }
}
