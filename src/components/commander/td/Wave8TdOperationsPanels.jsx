/**
 * Wave 8 Enterprise Operations Suite (TD Console):
 *  - `clock` mode:
 *      1. Pre-Flight Readiness Gate (the room readiness check)
 *      2. Full Redraw (POST /seat-draw, the same draw the Tables page runs)
 *      3. Guarantee Overlay Velocity & Early-Warning Forecast
 *      4. Interactive 2D Room Floorplan (active tables, next-to-break, imbalance delta, floor calls)
 *      5. TDA Floor Ruling & Penalty Log (1-orbit / 2-orbit / warning dispatch)
 *      6. Live Alternates Queue & Auto-Callout + Early-Bird & Bubble Protection + Offline Notice
 *      7. Live Media & Blog Reporting Console, Mystery Bounty Podium Reveal
 *  - `reports` / `results` mode:
 *      1. 1-Click Hendon Mob / GPI CSV Export
 *      2. IRS Form 5754 Staking / Action-Swap Tax-Split Calculator
 *      3. Staff & Dealer Toke Pool Distribution & Payroll CSV
 *      4. Satellite Seat-to-Target Auto-Enrollment Bridge & Multi-Currency / FX Cage Settlement
 *
 * Loaded lazily via next/dynamic({ ssr: false }) inside Wave6TdOperationsPanels.jsx.
 * Shot clocks run exclusively on table tablets — never on wall TVs.
 */
import { useState, useMemo, useEffect } from 'react';
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Coins,
  Download,
  FileSpreadsheet,
  Gavel,
  Globe,
  Layers,
  LayoutGrid,
  Megaphone,
  RefreshCw,
  Send,
  ShieldCheck,
  Shuffle,
  Sparkles,
  TrendingDown,
  Users,
} from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { useConfirmAction } from '../shared/ConfirmModal';
import { buildFloorplan, buildPreflight } from '../../../lib/commander/tdClockPanels';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiFailed, asArray, asObject, readJson } from '../../../lib/commander/apiShape';
import {
  WAVE8_FX_CURRENCIES,
  buildHendonMobResultsExport,
  buildLiveMediaUpdateEntry,
  computeForm5754StakingSplit,
  computeGuaranteeOverlayVelocity,
  computeTournamentStaffTokePool,
  evaluateAlternatesQueue,
  evaluateEarlyBirdAndBubbleProtection,
  evaluateSatelliteSeatBridge,
  evaluateTdaPenaltyAndRuling,
  formatTournamentCurrencyAndFx,
} from '../../../lib/commander/tournamentOperationsWave8';

function extractErr(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (typeof json.error?.message === 'string' && json.error.message.trim()) return json.error.message.trim();
  return fallback;
}

function formatMoney(amount) {
  const n = Number(amount) || 0;
  const sign = n < 0 ? '-' : '';
  return `${sign}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

function downloadCsvFile(csvContent, filename) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const blob = new Blob([String(csvContent || '')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/* ═══════════════════════════════════════════════════════════════════════════
 * CLOCK MODE SUITE
 * ═══════════════════════════════════════════════════════════════════════════ */
function Wave8ClockEnterpriseSuite({
  tournamentId,
  tournament = {},
  floor = {},
  wave6Telemetry = null,
  wave7Telemetry = null,
  wave8Telemetry = null,
  mysteryVault = null,
  readiness = null,
  isOnline = true,
  onToast,
  onRefresh,
}) {
  const safeTournament = asObject(tournament);
  const safeFloor = asObject(floor);
  const safeW6 = asObject(wave6Telemetry);
  const safeW7 = asObject(wave7Telemetry);
  const safeW8 = asObject(wave8Telemetry);

  const [open, setOpen] = useState(false);
  const [busyAction, setBusyAction] = useState('');

  // Seats handed out by the last redraw run from here
  const [redrawSeats, setRedrawSeats] = useState([]);
  const { requestConfirm, ConfirmDialog } = useConfirmAction();

  // TDA Penalty dispatch state
  const [penaltyPlayer, setPenaltyPlayer] = useState('');
  const [penaltyTable, setPenaltyTable] = useState(1);
  const [penaltySeat, setPenaltySeat] = useState(1);
  const [penaltyReason, setPenaltyReason] = useState('Excessive Delay / Etiquette');

  // Media / Blog update state
  const [mediaCategory, setMediaCategory] = useState('chip_count');
  const [mediaHeadline, setMediaHeadline] = useState('');
  const [mediaBody, setMediaBody] = useState('');

  // Mystery Bounty Podium reveal state
  const [bountyWinner, setBountyWinner] = useState('');
  const [bountyAmount, setBountyAmount] = useState(500);

  // Set while the connection is down, and until the page has read the clock again
  const [clockIsStale, setClockIsStale] = useState(!isOnline);
  const [nowMs, setNowMs] = useState(0);

  useEffect(() => {
    if (!isOnline) setClockIsStale(true);
  }, [isOnline]);

  useEffect(() => {
    if (!open) return undefined;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 5000);
    return () => clearInterval(id);
  }, [open]);

  const liveEntries = useMemo(
    () => asArray(safeFloor.entries || safeW6.entries),
    [safeFloor.entries, safeW6.entries]
  );
  // 1. Pre-Flight Readiness Gate: the room readiness check, or nothing until it is read
  const preflight = useMemo(() => buildPreflight(readiness), [readiness]);

  // 3. Guarantee Overlay Velocity (prefer server-authoritative wave8Telemetry)
  const overlayVelocity = useMemo(() => {
    const serverOverlay = safeW8.overlay_velocity;
    if (serverOverlay && typeof serverOverlay === 'object' && serverOverlay.risk_level != null) {
      return {
        ...serverOverlay,
        recommended_levers: asArray(serverOverlay.recommended_levers),
      };
    }
    const guarantee = Number(safeTournament.guaranteed_pool || safeTournament.guarantee || 0) || 0;
    const buyinToPool = Math.max(1, Number(safeTournament.buyin_amount) || 100);
    const currentEntries = Number(safeTournament.total_entries ?? liveEntries.length) || 0;
    const elapsedMins = Math.max(1, Number(safeFloor.stats?.elapsed_minutes ?? safeTournament.elapsed_minutes ?? 30) || 30);
    const totalLateRegMins = Math.max(elapsedMins, Number(safeTournament.late_reg_minutes || 180) || 180);
    return computeGuaranteeOverlayVelocity({
      guaranteed_pool: guarantee,
      buyin_to_pool: buyinToPool,
      current_entries: currentEntries,
      late_reg_elapsed_minutes: elapsedMins,
      late_reg_total_minutes: totalLateRegMins,
    });
  }, [safeW8.overlay_velocity, safeTournament, liveEntries.length, safeFloor.stats]);

  // 4. 2D Room Floorplan, from the tables the floor view reports
  const floorplan = useMemo(() => buildFloorplan(safeFloor, safeW7.floor_walk_queue), [safeFloor, safeW7.floor_walk_queue]);

  // 5. TDA Floor Ruling & Penalty Log (prefer server-authoritative wave8Telemetry)
  const tdaLog = useMemo(() => {
    const serverTda = safeW8.tda_rulings;
    if (serverTda && typeof serverTda === 'object' && Array.isArray(serverTda.active_penalties)) {
      return serverTda;
    }
    return evaluateTdaPenaltyAndRuling(asArray(safeW7.active_penalties || safeFloor.penalties), {
      table_players: Number(safeTournament.max_players_per_table || 9) || 9,
    });
  }, [safeW8.tda_rulings, safeW7.active_penalties, safeFloor.penalties, safeTournament.max_players_per_table]);

  // 6a. Live Alternates Queue (prefer server-authoritative wave8Telemetry)
  const alternatesQueue = useMemo(() => {
    const serverAlts = safeW8.alternates_queue;
    if (serverAlts && typeof serverAlts === 'object' && serverAlts.waiting_count != null) {
      return {
        ...serverAlts,
        next_to_call: asArray(serverAlts.next_to_call),
      };
    }
    const rawAlts = asArray(safeFloor.alternates || safeW6.alternates);
    const totalOpenSeats = floorplan.tables.reduce((sum, tb) => sum + tb.open_seats, 0);
    return evaluateAlternatesQueue(rawAlts, {
      now_ms: nowMs,
      callout_window_seconds: 300,
      open_seats: totalOpenSeats,
    });
  }, [safeW8.alternates_queue, safeFloor.alternates, safeW6.alternates, floorplan.tables, nowMs]);

  // 6b. Early-Bird & Bubble Protection summary
  const earlyBirdSummary = useMemo(() => {
    const evaluated = liveEntries.map((entry) =>
      evaluateEarlyBirdAndBubbleProtection(entry, safeTournament, {
        paid_places: Number(safeTournament.paid_places || safeFloor.stats?.paid_places || 0) || 0,
      })
    );
    return {
      early_bird_count: evaluated.filter((x) => x.early_bird_eligible).length,
      bubble_protected_count: evaluated.filter((x) => x.bubble_protected).length,
      refund_vouchers_triggered: evaluated.filter((x) => x.refund_voucher_triggered).length,
    };
  }, [liveEntries, safeTournament, safeFloor.stats]);

  const postClockAction = async (key, payload, successText, onSuccess) => {
    if (!tournamentId || busyAction) return;
    setBusyAction(key);
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        onToast?.({ type: 'error', text: extractErr(json, 'Wave 8 Action Failed.') });
        return;
      }
      onSuccess?.(json);
      onToast?.({ type: 'success', text: successText });
      onRefresh?.();
    } catch {
      onToast?.({ type: 'error', text: 'Network Error Executing Wave 8 Action.' });
    } finally {
      setBusyAction('');
    }
  };

  const handleFullRedraw = async () => {
    if (!tournamentId || busyAction) return;
    const confirmed = await requestConfirm({
      title: 'Redraw Every Seat?',
      message: `All ${floorplan.total_seated} Seated Players Get A New Random Seat Across The Tables Assigned To This Event. Locked Seats Stay.`,
      confirmLabel: 'Redraw Seats',
      cancelLabel: 'Cancel',
      variant: 'warning',
    });
    if (!confirmed) return;
    setBusyAction('redraw');
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/seat-draw`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ redraw_all: true }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        onToast?.({ type: 'error', text: extractErr(json, 'The Redraw Failed.') });
      } else {
        setRedrawSeats(asArray(apiData(json).assignments));
        onToast?.({ type: 'success', text: apiData(json).message || 'Full Redraw Complete.' });
      }
    } catch {
      onToast?.({ type: 'error', text: 'Connection Lost. Check The Table Map Before Running The Redraw Again.' });
    } finally {
      setBusyAction('');
      onRefresh?.();
    }
  };

  // The server clock never stops for an outage, so there is nothing to repair:
  // the page only has to read it again.
  const handleRefreshClock = async () => {
    if (busyAction) return;
    setBusyAction('refresh_clock');
    try {
      await onRefresh?.();
      setClockIsStale(false);
    } finally {
      setBusyAction('');
    }
  };

  const handleDispatchPenalty = (penaltyType) => {
    const trimmed = penaltyPlayer.trim();
    if (!trimmed) {
      onToast?.({ type: 'error', text: 'Enter A Player Name Before Recording A TDA Penalty.' });
      return;
    }
    postClockAction(
      `pen-${penaltyType}`,
      {
        action: 'record_tda_penalty',
        player_name: trimmed,
        table_number: penaltyTable,
        seat_number: penaltySeat,
        penalty_type: penaltyType,
        reason: penaltyReason.trim() || 'Floor Ruling',
      },
      `Recorded ${penaltyType.replace('_', ' ').toUpperCase()} TDA Ruling For ${trimmed}.`,
      () => setPenaltyPlayer('')
    );
  };

  const handlePublishMedia = () => {
    const trimmedHeadline = mediaHeadline.trim();
    if (!trimmedHeadline) {
      onToast?.({ type: 'error', text: 'Enter A Headline Before Publishing A Media Update.' });
      return;
    }
    const normalized = buildLiveMediaUpdateEntry(
      {
        category: mediaCategory,
        headline: trimmedHeadline,
        body: mediaBody,
        level: Number(safeTournament.current_level) || 1,
        created_at: new Date().toISOString(),
      },
      { reporter_name: 'TD Media Desk' }
    );
    postClockAction(
      'media',
      { action: 'publish_media_update', update: normalized },
      `Published Live Media Update: ${normalized.headline}`,
      () => {
        setMediaHeadline('');
        setMediaBody('');
      }
    );
  };

  const handleMysteryBountyReveal = () => {
    const trimmedWinner = bountyWinner.trim() || 'Bounty Winner';
    const revealPayload = {
      player_name: trimmedWinner,
      amount: Math.max(0, Number(bountyAmount) || 0),
      revealed_at: new Date().toISOString(),
    };
    postClockAction(
      'bounty',
      { action: 'mystery_bounty_reveal', ...revealPayload },
      `Triggered Mystery Bounty Podium Reveal: ${trimmedWinner} (${formatMoney(revealPayload.amount)}).`,
      () => setBountyWinner('')
    );
  };

  return (
    <div
      className="rounded-xl p-3 space-y-3 mt-2.5"
      style={{ background: '#0D192E', border: '1px solid #445E77' }}
      data-testid="wave8-td-suite"
    >
      {/* Accordion Header */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap">
          <Sparkles className="w-4 h-4 text-[#F2F7FF]" />
          <strong className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
            Wave 8 Enterprise Operations Suite
          </strong>
          <span
            className="px-2 py-0.5 rounded text-[10px] font-bold uppercase"
            style={{
              background: preflight && !preflight.all_green ? '#EF4444' : '#1054AE',
              color: '#F2F7FF',
            }}
          >
            {preflight ? `Pre-Flight ${preflight.passed_count}/${preflight.total_checks}` : 'Pre-Flight Not Read'}
          </span>
          {overlayVelocity.projected_overlay > 0 && (
            <span
              className="px-2 py-0.5 rounded text-[10px] font-bold uppercase"
              style={{ background: '#EF4444', color: '#F2F7FF' }}
            >
              Overlay Risk {formatMoney(overlayVelocity.projected_overlay)}
            </span>
          )}
        </div>
        <SatinButton
          size="sm"
          variant="secondary"
          onClick={() => setOpen((prev) => !prev)}
          data-testid="wave8-suite-toggle-btn"
        >
          {open ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          {open ? 'Hide Wave 8' : 'Open Wave 8'}
        </SatinButton>
      </div>

      <ConfirmDialog />

      {/* Offline notice */}
      {(!isOnline || clockIsStale) && (
        <div
          className="rounded-lg p-2.5 flex items-center justify-between gap-2 flex-wrap"
          style={{ background: '#0A1829', border: '1px solid #EF4444' }}
          data-testid="wave8-offline-clock-notice"
        >
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-[#EF4444] shrink-0" />
            <div className="text-xs">
              <p className="font-bold text-[#F2F7FF]">{isOnline ? 'Connection Restored' : 'This Screen Is Offline'}</p>
              <p className="text-[11px] text-[#BDD0E2]">The Tournament Clock Keeps Running On The Server.</p>
            </div>
          </div>
          <SatinButton
            size="sm"
            variant="primary"
            disabled={!isOnline || busyAction === 'refresh_clock'}
            onClick={handleRefreshClock}
            data-testid="wave8-refresh-clock-btn"
          >
            <RefreshCw className={`w-3 h-3 ${busyAction === 'refresh_clock' ? 'animate-spin' : ''}`} />
            Refresh Clock
          </SatinButton>
        </div>
      )}

      {open && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
          {/* 1. Pre-Flight Readiness Gate */}
          <div
            className="rounded-lg p-3 space-y-2"
            style={{ background: '#0A1829', border: `1px solid ${preflight?.blocker_count > 0 ? '#EF4444' : '#445E77'}` }}
            data-testid="wave8-preflight-gate"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#F2F7FF] flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5" /> Pre-Flight Readiness Gate
              </span>
              {preflight && (
                <span
                  className="px-2 py-0.5 rounded text-[10px] font-bold uppercase"
                  style={{ background: preflight.ready_to_start ? '#1054AE' : '#EF4444', color: '#F2F7FF' }}
                >
                  {preflight.all_green ? 'All Green' : preflight.ready_to_start ? 'Ready (Warnings)' : `${preflight.blocker_count} Blocker${preflight.blocker_count === 1 ? '' : 's'}`}
                </span>
              )}
            </div>
            {!preflight && <p className="text-xs text-[#BDD0E2]">The Room Readiness Check Has Not Been Read Yet.</p>}
            <div className="space-y-1">
              {asArray(preflight?.checks).map((chk) => (
                <div key={chk.id} className="flex items-start justify-between gap-2 text-xs">
                  <span className="text-[#F2F7FF] flex items-center gap-1.5">
                    {chk.passed
                      ? <CheckCircle2 className="w-3.5 h-3.5 text-[#1054AE] shrink-0" />
                      : <AlertTriangle className="w-3.5 h-3.5 text-[#EF4444] shrink-0" />}
                    {chk.label}
                  </span>
                  <span className="text-[10px] text-[#BDD0E2] text-right">{chk.detail}</span>
                </div>
              ))}
            </div>
          </div>

          {/* 2. Full Redraw */}
          <div
            className="rounded-lg p-3 space-y-2"
            style={{ background: '#0A1829', border: '1px solid #445E77' }}
            data-testid="wave8-full-redraw"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#F2F7FF] flex items-center gap-1.5">
                <Shuffle className="w-3.5 h-3.5" /> Full Seat Redraw
              </span>
              <span className="text-[11px] text-[#BDD0E2]">{floorplan.total_seated} Seated</span>
            </div>
            {redrawSeats.length > 0 && (
              <ul className="max-h-36 overflow-y-auto space-y-0.5 text-[11px] text-[#F2F7FF]">
                {redrawSeats.map((a) => (
                  <li key={a.entry_id} className="flex justify-between gap-2">
                    <span className="truncate">{a.player_name}</span>
                    <span className="shrink-0">Table {a.table_number}, Seat {a.seat_number}</span>
                  </li>
                ))}
              </ul>
            )}
            <SatinButton
              size="sm"
              variant="primary"
              disabled={Boolean(busyAction) || !isOnline || floorplan.total_seated === 0}
              onClick={handleFullRedraw}
              className="w-full"
              data-testid="wave8-redraw-btn"
            >
              <Shuffle className="w-3.5 h-3.5" />
              {busyAction === 'redraw' ? 'Redrawing...' : 'Redraw All Seats'}
            </SatinButton>
          </div>

          {/* 3. Guarantee Overlay Velocity & Early-Warning Forecast */}
          <div
            className="rounded-lg p-3 space-y-2"
            style={{
              background: '#0A1829',
              border: `1px solid ${overlayVelocity.risk_level === 'high' ? '#EF4444' : '#445E77'}`,
            }}
            data-testid="wave8-overlay-velocity"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#F2F7FF] flex items-center gap-1.5">
                <TrendingDown className="w-3.5 h-3.5" /> Guarantee Overlay Velocity
              </span>
              <span
                className="px-2 py-0.5 rounded text-[10px] font-bold uppercase"
                style={{
                  background: overlayVelocity.risk_level === 'covered' ? '#1054AE' : '#EF4444',
                  color: '#F2F7FF',
                }}
              >
                {overlayVelocity.risk_level === 'covered'
                  ? `Covered (${overlayVelocity.projected_coverage_pct}%)`
                  : `Est. Overlay ${formatMoney(overlayVelocity.projected_overlay)}`}
              </span>
            </div>
            <p className="text-xs text-[#BDD0E2]">
              Pace {overlayVelocity.entries_per_hour}/hr · Projected {overlayVelocity.projected_final_entries} Entries ({formatMoney(overlayVelocity.projected_final_pool)}) · Need {overlayVelocity.entries_needed_to_cover} To Cover
            </p>
            {overlayVelocity.recommended_levers.length > 0 && (
              <ul className="text-[11px] text-[#F2F7FF] space-y-0.5 list-disc list-inside">
                {overlayVelocity.recommended_levers.map((lever) => (
                  <li key={lever}>{lever}</li>
                ))}
              </ul>
            )}
          </div>

          {/* 4. Interactive 2D Room Floorplan */}
          <div
            className="rounded-lg p-3 space-y-2"
            style={{
              background: '#0A1829',
              border: `1px solid ${floorplan.needs_balance ? '#EF4444' : '#445E77'}`,
            }}
            data-testid="wave8-room-floorplan"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#F2F7FF] flex items-center gap-1.5">
                <LayoutGrid className="w-3.5 h-3.5" /> 2D Room Floorplan
              </span>
              <span
                className="px-2 py-0.5 rounded text-[10px] font-bold uppercase"
                style={{ background: floorplan.needs_balance ? '#EF4444' : '#1054AE', color: '#F2F7FF' }}
              >
                {floorplan.table_count} Tables · Δ {floorplan.imbalance_delta}
              </span>
            </div>
            {floorplan.tables.length === 0 ? (
              <p className="text-xs text-[#BDD0E2]">No Active Tournament Tables Assigned.</p>
            ) : (
              <div className="grid grid-cols-3 sm:grid-cols-4 gap-1.5 max-h-36 overflow-y-auto">
                {floorplan.tables.map((tb) => (
                  <div
                    key={tb.table_number}
                    className="rounded-md p-1.5 text-center space-y-0.5"
                    style={{
                      background: '#0D192E',
                      border: `1px solid ${tb.has_floor_call ? '#EF4444' : '#445E77'}`,
                    }}
                  >
                    <p className="text-[11px] font-bold text-[#F2F7FF]">T{tb.table_number}</p>
                    <p className="text-[10px] text-[#BDD0E2]">{tb.seated_count}/{tb.max_seats}</p>
                    {tb.has_floor_call && (
                      <span className="block text-[9px] font-bold uppercase text-[#EF4444]">Floor Call</span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 5. TDA Floor Ruling & Penalty Log */}
          <div
            className="rounded-lg p-3 space-y-2"
            style={{ background: '#0A1829', border: '1px solid #445E77' }}
            data-testid="wave8-tda-penalty-log"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#F2F7FF] flex items-center gap-1.5">
                <Gavel className="w-3.5 h-3.5" /> TDA Floor Ruling &amp; Penalty Log
              </span>
              <span className="text-[11px] text-[#BDD0E2]">
                {tdaLog.active_penalties.length} Active · {tdaLog.total_rulings} Total
              </span>
            </div>
            <div className="grid grid-cols-4 gap-1.5">
              <input
                type="text"
                aria-label="Penalty Player Name"
                value={penaltyPlayer}
                onChange={(e) => setPenaltyPlayer(e.target.value)}
                placeholder="Player Name"
                className="col-span-2 px-2 py-1 rounded-lg text-xs font-bold text-[#F2F7FF]"
                style={{ background: '#0D192E', border: '1px solid #445E77' }}
              />
              <input
                type="number"
                min="1"
                aria-label="Penalty Table"
                value={penaltyTable}
                onChange={(e) => setPenaltyTable(Math.max(1, Number(e.target.value) || 1))}
                placeholder="Tbl"
                className="px-2 py-1 rounded-lg text-xs font-bold text-[#F2F7FF]"
                style={{ background: '#0D192E', border: '1px solid #445E77' }}
              />
              <input
                type="number"
                min="1"
                max="10"
                aria-label="Penalty Seat"
                value={penaltySeat}
                onChange={(e) => setPenaltySeat(Math.max(1, Math.min(10, Number(e.target.value) || 1)))}
                placeholder="Seat"
                className="px-2 py-1 rounded-lg text-xs font-bold text-[#F2F7FF]"
                style={{ background: '#0D192E', border: '1px solid #445E77' }}
              />
            </div>
            <input
              type="text"
              aria-label="TDA Ruling Reason"
              value={penaltyReason}
              onChange={(e) => setPenaltyReason(e.target.value)}
              placeholder="Ruling Reason (TDA-71)"
              className="w-full px-2 py-1 rounded-lg text-xs text-[#F2F7FF]"
              style={{ background: '#0D192E', border: '1px solid #445E77' }}
            />
            <div className="grid grid-cols-3 gap-1.5">
              <SatinButton size="sm" variant="secondary" disabled={Boolean(busyAction) || !isOnline} onClick={() => handleDispatchPenalty('warning')}>
                Warning
              </SatinButton>
              <SatinButton size="sm" variant="primary" disabled={Boolean(busyAction) || !isOnline} onClick={() => handleDispatchPenalty('1_orbit')}>
                1-Orbit
              </SatinButton>
              <SatinButton size="sm" variant="danger" disabled={Boolean(busyAction) || !isOnline} onClick={() => handleDispatchPenalty('2_orbit')}>
                2-Orbit
              </SatinButton>
            </div>
          </div>

          {/* 6. Alternates Queue & Early-Bird / Bubble Protection */}
          <div
            className="rounded-lg p-3 space-y-2"
            style={{ background: '#0A1829', border: '1px solid #445E77' }}
            data-testid="wave8-alternates-earlybird"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#F2F7FF] flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5" /> Alternates &amp; Bubble Protection
              </span>
              <span className="text-[11px] text-[#BDD0E2]">
                {alternatesQueue.waiting_count} Waiting · {alternatesQueue.called_active_count} Called
              </span>
            </div>
            <p className="text-xs text-[#BDD0E2]">
              Open Seats: {alternatesQueue.open_seats} · Next Auto-Callout: {alternatesQueue.next_to_call.length} · No-Shows: {alternatesQueue.expired_no_show_count}
            </p>
            <p className="text-xs text-[#F2F7FF]">
              Early-Bird Eligible: {earlyBirdSummary.early_bird_count} · Bubble Protected: {earlyBirdSummary.bubble_protected_count} · Refund Vouchers: {earlyBirdSummary.refund_vouchers_triggered}
            </p>
          </div>

          {/* 7a. Live Media & Blog Reporting Console */}
          <div
            className="rounded-lg p-3 space-y-2"
            style={{ background: '#0A1829', border: '1px solid #445E77' }}
            data-testid="wave8-media-console"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#F2F7FF] flex items-center gap-1.5">
                <Megaphone className="w-3.5 h-3.5" /> Live Media &amp; Blog Console
              </span>
              <select
                aria-label="Media Category"
                value={mediaCategory}
                onChange={(e) => setMediaCategory(e.target.value)}
                className="px-2 py-0.5 rounded text-[11px] font-bold text-[#F2F7FF]"
                style={{ background: '#0D192E', border: '1px solid #445E77' }}
              >
                <option value="chip_count">Chip Count</option>
                <option value="notable_hand">Notable Hand</option>
                <option value="bustout">Bustout</option>
                <option value="level_note">Level Note</option>
                <option value="winner">Winner</option>
              </select>
            </div>
            <input
              type="text"
              aria-label="Media Update Headline"
              value={mediaHeadline}
              onChange={(e) => setMediaHeadline(e.target.value)}
              placeholder="Headline (e.g. Chip Leader Surges Past 500K)"
              className="w-full px-2 py-1 rounded-lg text-xs text-[#F2F7FF]"
              style={{ background: '#0D192E', border: '1px solid #445E77' }}
            />
            <input
              type="text"
              aria-label="Media Update Body"
              value={mediaBody}
              onChange={(e) => setMediaBody(e.target.value)}
              placeholder="Hand / Chip Details (Optional)"
              className="w-full px-2 py-1 rounded-lg text-xs text-[#F2F7FF]"
              style={{ background: '#0D192E', border: '1px solid #445E77' }}
            />
            <SatinButton size="sm" variant="primary" disabled={busyAction === 'media' || !isOnline} onClick={handlePublishMedia} className="w-full">
              <Send className="w-3 h-3" /> {busyAction === 'media' ? 'Publishing...' : 'Publish Live Media Update'}
            </SatinButton>
          </div>

          {/* 7b. Mystery Bounty Podium Reveal */}
          <div
            className="rounded-lg p-3 space-y-2.5"
            style={{ background: '#0A1829', border: '1px solid #445E77' }}
            data-testid="wave8-bounty-reveal"
          >
            {/* Mystery Bounty Reveal */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[#F2F7FF] flex items-center gap-1.5">
                  <Award className="w-3.5 h-3.5" /> Mystery Bounty Podium
                </span>
                {mysteryVault && (
                  <span className="text-[11px] text-[#BDD0E2]">
                    {mysteryVault.totalRemainingEnvelopes} Left · Top {formatMoney(mysteryVault.topRemainingBounty)}
                  </span>
                )}
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                <input
                  type="text"
                  aria-label="Bounty Winner Name"
                  value={bountyWinner}
                  onChange={(e) => setBountyWinner(e.target.value)}
                  placeholder="Winner Name"
                  className="col-span-2 px-2 py-1 rounded-lg text-xs text-[#F2F7FF]"
                  style={{ background: '#0D192E', border: '1px solid #445E77' }}
                />
                <input
                  type="number"
                  min="0"
                  aria-label="Bounty Amount"
                  value={bountyAmount}
                  onChange={(e) => setBountyAmount(Math.max(0, Number(e.target.value) || 0))}
                  className="px-2 py-1 rounded-lg text-xs font-bold text-[#F2F7FF]"
                  style={{ background: '#0D192E', border: '1px solid #445E77' }}
                />
              </div>
              <SatinButton size="sm" variant="primary" disabled={busyAction === 'bounty' || !isOnline} onClick={handleMysteryBountyReveal} className="w-full">
                {busyAction === 'bounty' ? 'Revealing...' : 'Trigger Podium Bounty Reveal'}
              </SatinButton>
            </div>

          </div>
        </div>
      )}
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
 * REPORTS & RESULTS MODE SUITE
 * ═══════════════════════════════════════════════════════════════════════════ */
function Wave8ReportsAndResultsSuite({
  tournament = {},
  reportData = null,
  entries = [],
  radarEntries = [],
  venueName = 'Poker Room',
  onToast,
}) {
  const safeReport = asObject(reportData);
  const safeTournament = asObject(tournament?.id || tournament?.name ? tournament : safeReport.tournament);
  const resolvedEntries = useMemo(
    () => (asArray(entries).length > 0 ? asArray(entries) : asArray(radarEntries)),
    [entries, radarEntries]
  );

  const [open, setOpen] = useState(false);

  // IRS Form 5754 Staking Split state
  const [grossPayout5754, setGrossPayout5754] = useState(() => Number(safeTournament.first_place_payout || 12000) || 12000);
  const [buyin5754, setBuyin5754] = useState(() => Number(safeTournament.buyin_amount || 500) || 500);
  const [playerPct5754, setPlayerPct5754] = useState(60);
  const [backerName5754, setBackerName5754] = useState('Staking Backer #1');

  // Staff & Dealer Toke Pool state
  const [tokeTotalPool, setTokeTotalPool] = useState(() => Number(safeReport.summary?.staff_toke_pool || safeTournament.staff_toke_pool || 2500) || 2500);
  const [dealerPoolPct, setDealerPoolPct] = useState(75);

  // Satellite Seat Bridge state
  const [satSeatValue, setSatSeatValue] = useState(() => Number(safeTournament.target_seat_value || 1100) || 1100);
  const [satMultiPolicy, setSatMultiPolicy] = useState('tournament_credit');

  // Multi-Currency / FX Settlement state
  const [fxAmount, setFxAmount] = useState(1000);
  const [fxFrom, setFxFrom] = useState('USD');
  const [fxTo, setFxTo] = useState('EUR');

  // 1. Hendon Mob / GPI Export
  const hendonExport = useMemo(
    () => buildHendonMobResultsExport(safeTournament, resolvedEntries, { venue_name: venueName }),
    [safeTournament, resolvedEntries, venueName]
  );

  // 2. IRS Form 5754 Staking Split
  const form5754 = useMemo(() => {
    const pPct = Math.max(0, Math.min(100, Number(playerPct5754) || 0));
    const bPct = Math.max(0, Math.round((100 - pPct) * 100) / 100);
    const recipients = [
      { name: 'Primary Winner', pct: pPct, tin_provided: true, role: 'player' },
      ...(bPct > 0 ? [{ name: backerName5754.trim() || 'Backer', pct: bPct, tin_provided: true, role: 'backer' }] : []),
    ];
    return computeForm5754StakingSplit(grossPayout5754, buyin5754, recipients);
  }, [grossPayout5754, buyin5754, playerPct5754, backerName5754]);

  // 3. Staff & Dealer Toke Pool
  const tokePool = useMemo(() => {
    const logs = asArray(safeReport.staff_toke_logs || safeTournament.staff_toke_logs);
    const effectiveLogs = logs.length > 0
      ? logs
      : [
          { staff_id: 'dlr-1', name: 'Tournament Dealers Pool', role: 'dealer', downs: 10 },
          { staff_id: 'flr-1', name: 'Tournament Floor Pool', role: 'floor', points: 4 },
        ];
    return computeTournamentStaffTokePool(tokeTotalPool, effectiveLogs, {
      dealer_pool_pct: Math.max(0, Math.min(100, Number(dealerPoolPct) || 75)) / 100,
    });
  }, [tokeTotalPool, dealerPoolPct, safeReport.staff_toke_logs, safeTournament.staff_toke_logs]);

  // 4a. Satellite Seat-to-Target Bridge
  const satBridge = useMemo(() => {
    const winners = resolvedEntries.filter((e) => Number(e?.payout_amount || 0) > 0 || Number(e?.finish_position || 0) === 1).slice(0, 10);
    return evaluateSatelliteSeatBridge(winners, asArray(safeReport.target_event_entries), {
      target_tournament_id: safeTournament.target_tournament_id || '',
      seat_value: satSeatValue,
      multi_seat_policy: satMultiPolicy,
    });
  }, [resolvedEntries, safeReport.target_event_entries, safeTournament.target_tournament_id, satSeatValue, satMultiPolicy]);

  // 4b. Multi-Currency / FX Settlement
  const fxResult = useMemo(
    () => formatTournamentCurrencyAndFx(fxAmount, fxFrom, fxTo),
    [fxAmount, fxFrom, fxTo]
  );

  const handleDownloadHendon = () => {
    downloadCsvFile(hendonExport.csv, hendonExport.filename);
    onToast?.({
      type: 'success',
      text: `Downloaded Hendon Mob / GPI CSV (${hendonExport.paid_places} Paid Place${hendonExport.paid_places === 1 ? '' : 's'}).`,
    });
  };

  const handleDownloadTokeCsv = () => {
    downloadCsvFile(tokePool.csv, `staff_toke_payroll_${safeTournament.id || 'event'}.csv`);
    onToast?.({
      type: 'success',
      text: `Downloaded Staff & Dealer Toke Payroll CSV (${formatMoney(tokePool.total_distributed)}).`,
    });
  };

  return (
    <div
      className="rounded-xl p-3.5 space-y-3 mt-3 no-print"
      style={{ background: '#0D192E', border: '1px solid #445E77' }}
      data-testid="wave8-td-suite"
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap">
          <Sparkles className="w-4 h-4 text-[#F2F7FF]" />
          <strong className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
            Wave 8 Enterprise Operations Suite
          </strong>
          <span
            className="px-2 py-0.5 rounded text-[10px] font-bold uppercase"
            style={{ background: '#1054AE', color: '#F2F7FF' }}
          >
            Hendon Mob · Form 5754 · Tokes · FX
          </span>
        </div>
        <SatinButton
          size="sm"
          variant="secondary"
          onClick={() => setOpen((prev) => !prev)}
          data-testid="wave8-suite-toggle-btn"
        >
          {open ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          {open ? 'Hide Wave 8' : 'Open Wave 8'}
        </SatinButton>
      </div>

      {open && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
          {/* 1. 1-Click Hendon Mob / GPI CSV Export */}
          <div
            className="rounded-lg p-3 space-y-2"
            style={{ background: '#0A1829', border: '1px solid #445E77' }}
            data-testid="wave8-hendon-mob-export"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#F2F7FF] flex items-center gap-1.5">
                <FileSpreadsheet className="w-3.5 h-3.5" /> 1-Click Hendon Mob / GPI Export
              </span>
              <span className="text-[11px] text-[#BDD0E2]">
                {hendonExport.paid_places} Paid · {formatMoney(hendonExport.total_prize_pool)}
              </span>
            </div>
            <p className="text-xs text-[#BDD0E2]">
              {hendonExport.event_name} ({hendonExport.currency}) · {hendonExport.total_entries} Entries · Ready For GPI / PokerAtlas Submission
            </p>
            <SatinButton
              size="sm"
              variant="primary"
              onClick={handleDownloadHendon}
              className="w-full"
              data-testid="wave8-hendon-csv-btn"
            >
              <Download className="w-3.5 h-3.5" /> Download Hendon Mob CSV
            </SatinButton>
          </div>

          {/* 2. IRS Form 5754 Staking / Action-Swap Tax-Split Calculator */}
          <div
            className="rounded-lg p-3 space-y-2"
            style={{ background: '#0A1829', border: '1px solid #445E77' }}
            data-testid="wave8-form-5754"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#F2F7FF] flex items-center gap-1.5">
                <Coins className="w-3.5 h-3.5" /> IRS Form 5754 Staking Split
              </span>
              <span
                className="px-2 py-0.5 rounded text-[10px] font-bold uppercase"
                style={{ background: form5754.w2g_forms_required > 0 ? '#EF4444' : '#1054AE', color: '#F2F7FF' }}
              >
                {form5754.w2g_forms_required} W-2G Required
              </span>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              <input
                type="number"
                min="0"
                aria-label="Form 5754 Gross Payout"
                value={grossPayout5754}
                onChange={(e) => setGrossPayout5754(Math.max(0, Number(e.target.value) || 0))}
                placeholder="Gross $"
                className="px-2 py-1 rounded-lg text-xs font-bold text-[#F2F7FF]"
                style={{ background: '#0D192E', border: '1px solid #445E77' }}
              />
              <input
                type="number"
                min="0"
                aria-label="Form 5754 Buy-In Basis"
                value={buyin5754}
                onChange={(e) => setBuyin5754(Math.max(0, Number(e.target.value) || 0))}
                placeholder="Buy-In $"
                className="px-2 py-1 rounded-lg text-xs font-bold text-[#F2F7FF]"
                style={{ background: '#0D192E', border: '1px solid #445E77' }}
              />
              <input
                type="number"
                min="0"
                max="100"
                aria-label="Primary Winner Share Percent"
                value={playerPct5754}
                onChange={(e) => setPlayerPct5754(Math.max(0, Math.min(100, Number(e.target.value) || 0)))}
                placeholder="Player %"
                className="px-2 py-1 rounded-lg text-xs font-bold text-[#F2F7FF]"
                style={{ background: '#0D192E', border: '1px solid #445E77' }}
              />
            </div>
            <input
              type="text"
              aria-label="Staking Backer Name"
              value={backerName5754}
              onChange={(e) => setBackerName5754(e.target.value)}
              placeholder="Backer Name"
              className="w-full px-2 py-1 rounded-lg text-xs text-[#F2F7FF]"
              style={{ background: '#0D192E', border: '1px solid #445E77' }}
            />
            <div className="space-y-1 text-[11px] text-[#BDD0E2]">
              {form5754.splits.map((s) => (
                <div key={`${s.name}-${s.role}`} className="flex items-center justify-between gap-2">
                  <span className="text-[#F2F7FF] font-bold">{s.name} ({s.effective_pct}%)</span>
                  <span>
                    Net {formatMoney(s.net_winnings)} · {s.requires_w2g ? 'W-2G' : 'No W-2G'}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* 3. Staff & Dealer Toke Pool Distribution & Payroll CSV */}
          <div
            className="rounded-lg p-3 space-y-2"
            style={{ background: '#0A1829', border: '1px solid #445E77' }}
            data-testid="wave8-staff-toke-pool"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#F2F7FF] flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5" /> Staff &amp; Dealer Toke Pool
              </span>
              <span className="text-[11px] text-[#BDD0E2]">
                Dealers {formatMoney(tokePool.dealer_pool)} · Floor {formatMoney(tokePool.floor_pool)}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <input
                type="number"
                min="0"
                aria-label="Total Toke Pool Dollars"
                value={tokeTotalPool}
                onChange={(e) => setTokeTotalPool(Math.max(0, Number(e.target.value) || 0))}
                placeholder="Total Pool $"
                className="px-2 py-1 rounded-lg text-xs font-bold text-[#F2F7FF]"
                style={{ background: '#0D192E', border: '1px solid #445E77' }}
              />
              <input
                type="number"
                min="0"
                max="100"
                aria-label="Dealer Pool Percentage"
                value={dealerPoolPct}
                onChange={(e) => setDealerPoolPct(Math.max(0, Math.min(100, Number(e.target.value) || 0)))}
                placeholder="Dealer %"
                className="px-2 py-1 rounded-lg text-xs font-bold text-[#F2F7FF]"
                style={{ background: '#0D192E', border: '1px solid #445E77' }}
              />
            </div>
            <SatinButton size="sm" variant="primary" onClick={handleDownloadTokeCsv} className="w-full" data-testid="wave8-toke-csv-btn">
              <Download className="w-3.5 h-3.5" /> Download Toke Payroll CSV
            </SatinButton>
          </div>

          {/* 4. Satellite Seat Bridge & Multi-Currency / FX Cage Settlement */}
          <div
            className="rounded-lg p-3 space-y-2.5"
            style={{ background: '#0A1829', border: '1px solid #445E77' }}
            data-testid="wave8-satellite-fx"
          >
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[#F2F7FF] flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5" /> Satellite Seat Bridge
                </span>
                <span className="text-[11px] text-[#BDD0E2]">
                  {satBridge.auto_enrolled_count} Enrolled · {satBridge.converted_credit_count} Credits
                </span>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="number"
                  min="0"
                  aria-label="Satellite Seat Value"
                  value={satSeatValue}
                  onChange={(e) => setSatSeatValue(Math.max(0, Number(e.target.value) || 0))}
                  className="px-2 py-1 rounded text-xs font-bold text-[#F2F7FF]"
                  style={{ background: '#0D192E', border: '1px solid #445E77' }}
                />
                <select
                  aria-label="Multi-Seat Policy"
                  value={satMultiPolicy}
                  onChange={(e) => setSatMultiPolicy(e.target.value)}
                  className="px-2 py-1 rounded text-xs font-bold text-[#F2F7FF]"
                  style={{ background: '#0D192E', border: '1px solid #445E77' }}
                >
                  <option value="tournament_credit">Tournament Credit</option>
                  <option value="cash_equivalent">Cash Equivalent</option>
                  <option value="transferable_voucher">Transferable Voucher</option>
                </select>
              </div>
            </div>

            <div className="pt-2 border-t border-[#445E77] space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[#F2F7FF] flex items-center gap-1.5">
                  <Globe className="w-3.5 h-3.5" /> Multi-Currency / FX Cage Settlement
                </span>
                <span className="text-xs font-bold text-[#F2F7FF]">{fxResult.converted_formatted}</span>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                <input
                  type="number"
                  min="0"
                  aria-label="FX Amount"
                  value={fxAmount}
                  onChange={(e) => setFxAmount(Math.max(0, Number(e.target.value) || 0))}
                  className="px-2 py-1 rounded text-xs font-bold text-[#F2F7FF]"
                  style={{ background: '#0D192E', border: '1px solid #445E77' }}
                />
                <select
                  aria-label="FX Source Currency"
                  value={fxFrom}
                  onChange={(e) => setFxFrom(e.target.value)}
                  className="px-2 py-1 rounded text-xs font-bold text-[#F2F7FF]"
                  style={{ background: '#0D192E', border: '1px solid #445E77' }}
                >
                  {Object.keys(WAVE8_FX_CURRENCIES).map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
                <select
                  aria-label="FX Target Currency"
                  value={fxTo}
                  onChange={(e) => setFxTo(e.target.value)}
                  className="px-2 py-1 rounded text-xs font-bold text-[#F2F7FF]"
                  style={{ background: '#0D192E', border: '1px solid #445E77' }}
                >
                  {Object.keys(WAVE8_FX_CURRENCIES).map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
              </div>
              <p className="text-[11px] text-[#BDD0E2]">
                {fxResult.source_formatted} @ {fxResult.fx_rate} = {fxResult.converted_formatted}
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function Wave8TdOperationsPanels(props) {
  if (props.mode === 'clock') {
    return <Wave8ClockEnterpriseSuite {...props} />;
  }
  if (props.mode === 'reports' || props.mode === 'results') {
    return <Wave8ReportsAndResultsSuite {...props} />;
  }
  return null;
}
