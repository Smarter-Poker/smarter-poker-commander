/**
 * Wave 8 Enterprise Operations Suite (TD Console):
 *  - `clock` mode:
 *      1. 5-Minute Pre-Flight Go-Live Readiness Gate
 *      2. Cryptographic Multi-Table / Final-Table Redraw (seed + audit hash)
 *      3. Guarantee Overlay Velocity & Early-Warning Forecast
 *      4. Interactive 2D Room Floorplan (active tables, next-to-break, imbalance delta, floor calls)
 *      5. TDA Floor Ruling & Penalty Log (1-orbit / 2-orbit / warning dispatch)
 *      6. Live Alternates Queue & Auto-Callout + Early-Bird & Bubble Protection + ISP-Outage Clock Continuity
 *      7. Live Media & Blog Reporting Console, Mystery Bounty Podium Reveal, Last-Longer Tracker & Signed Webhooks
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
  Radio,
  RefreshCw,
  Send,
  ShieldCheck,
  Shuffle,
  Sparkles,
  TrendingDown,
  Trophy,
  Users,
  Webhook,
} from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiFailed, asArray, asObject, readJson } from '../../../lib/commander/apiShape';
import {
  TOURNAMENT_WEBHOOK_EVENTS,
  WAVE8_FX_CURRENCIES,
  buildHendonMobResultsExport,
  buildLiveMediaUpdateEntry,
  buildRoomFloorplanTableState,
  buildTournamentWebhookEvent,
  computeForm5754StakingSplit,
  computeGuaranteeOverlayVelocity,
  computeMysteryBountyPodiumState,
  computeOfflineClockContinuity,
  computeTournamentStaffTokePool,
  evaluateAlternatesQueue,
  evaluateEarlyBirdAndBubbleProtection,
  evaluateLastLongerSidePromo,
  evaluateSatelliteSeatBridge,
  evaluateTdaPenaltyAndRuling,
  evaluateTournamentPreflightReadiness,
  generateCryptographicTableRedraw,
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

  // Cryptographic Redraw state
  const [redrawSeed, setRedrawSeed] = useState('');
  const [redrawReceipt, setRedrawReceipt] = useState(null);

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
  const [lastReveal, setLastReveal] = useState(null);

  // Last-Longer state
  const [lastLongerName, setLastLongerName] = useState('Club Last Longer');
  const [lastLongerPrize, setLastLongerPrize] = useState(500);

  // Signed Webhook state
  const [webhookEvent, setWebhookEvent] = useState(TOURNAMENT_WEBHOOK_EVENTS[0] || 'level_changed');

  // Offline continuity clock anchor (latched on outage until user clicks Reconcile Clock)
  const [outageStartedAtMs, setOutageStartedAtMs] = useState(0);
  const [nowMs, setNowMs] = useState(0);

  useEffect(() => {
    if (!isOnline) {
      setOutageStartedAtMs((prev) => (prev > 0 ? prev : Date.now()));
    }
  }, [isOnline]);

  useEffect(() => {
    if (!open && isOnline && outageStartedAtMs === 0) return undefined;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 5000);
    return () => clearInterval(id);
  }, [open, isOnline, outageStartedAtMs]);

  const liveTables = useMemo(() => asArray(safeFloor.tables), [safeFloor.tables]);
  const liveEntries = useMemo(
    () => asArray(safeFloor.entries || safeW6.entries),
    [safeFloor.entries, safeW6.entries]
  );
  const activePlayers = useMemo(() => liveEntries.filter((e) => {
    const st = String(e?.status || 'active').toLowerCase();
    return st !== 'eliminated' && st !== 'busted';
  }), [liveEntries]);

  // 1. 5-Minute Pre-Flight Readiness Gate (prefer server-authoritative wave8Telemetry)
  const preflight = useMemo(() => {
    const serverPreflight = safeW8.preflight_readiness;
    if (serverPreflight && typeof serverPreflight === 'object' && Array.isArray(serverPreflight.checks)) {
      return serverPreflight;
    }
    const blindStructure = asArray(safeTournament.blind_structure);
    const tablesAssigned = liveTables.length;
    const tabletsOnline = liveTables.filter((t) => t?.tablet_online !== false).length;
    const printersHealthy = Number(safeW6.printers_healthy ?? safeFloor.stats?.printers_healthy ?? 1) || 0;
    const wallTvPaired = Boolean(safeW6.wall_tv_paired ?? safeTournament.clock_display_paired ?? true);
    return evaluateTournamentPreflightReadiness({
      blind_structure: blindStructure,
      tables_assigned: tablesAssigned,
      tablets_online: tabletsOnline,
      printers_healthy: printersHealthy,
      wall_tv_paired: wallTvPaired,
      buyin_amount: Number(safeTournament.buyin_amount) || 0,
      starting_chips: Number(safeTournament.starting_chips) || 0,
    });
  }, [safeW8.preflight_readiness, safeTournament, liveTables, safeW6, safeFloor.stats]);

  // 2. Cryptographic Redraw Preview
  const redrawPreview = useMemo(() => generateCryptographicTableRedraw(activePlayers, liveTables, {
    table_max: Number(safeTournament.max_players_per_table || safeTournament.table_max || 9) || 9,
    seed: redrawSeed.trim() || undefined,
  }), [activePlayers, liveTables, safeTournament.max_players_per_table, safeTournament.table_max, redrawSeed]);

  const effectiveRedrawReceipt = redrawReceipt || (safeW8.last_redraw && typeof safeW8.last_redraw === 'object' ? safeW8.last_redraw : null);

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

  // 4. 2D Room Floorplan (prefer server-authoritative wave8Telemetry)
  const floorplan = useMemo(() => {
    const serverFloorplan = safeW8.floorplan;
    if (serverFloorplan && typeof serverFloorplan === 'object' && Array.isArray(serverFloorplan.tables)) {
      return serverFloorplan;
    }
    const normalizedTables = liveTables.map((tb, idx) => ({
      table_number: Number(tb.table_number ?? tb.number ?? idx + 1) || idx + 1,
      zone: tb.zone || 'Main',
      seated_count: Number(tb.player_count ?? tb.occupied_seats ?? asArray(tb.players).length) || 0,
      dealer_name: tb.dealer_name || '',
      has_floor_call: Boolean(tb.has_floor_call),
      chip_race_pending: Boolean(tb.chip_race_pending),
    }));
    return buildRoomFloorplanTableState(normalizedTables, {
      next_to_break_table: Number(safeFloor.stats?.next_to_break_table ?? safeTournament.next_to_break_table ?? 0) || 0,
      table_max: Number(safeTournament.max_players_per_table || 9) || 9,
    });
  }, [safeW8.floorplan, liveTables, safeFloor.stats, safeTournament.next_to_break_table, safeTournament.max_players_per_table]);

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

  // 6c. ISP-Outage Deterministic Clock Continuity
  const offlineSnapshot = useMemo(() => {
    const fallbackCaptured = Number(safeTournament.clock_updated_at_ms || Date.parse(safeTournament.updated_at || '') || 0) || 0;
    const capturedAtMs = outageStartedAtMs > 0
      ? outageStartedAtMs
      : (isOnline ? 0 : fallbackCaptured);
    return {
      captured_at_ms: capturedAtMs,
      status: safeTournament.status || 'paused',
      current_level: Number(safeTournament.current_level) || 1,
      time_remaining_seconds: Number(safeTournament.time_remaining_seconds ?? safeTournament.seconds_remaining ?? 0) || 0,
      blind_structure: asArray(safeTournament.blind_structure),
    };
  }, [outageStartedAtMs, isOnline, safeTournament]);

  const offlineContinuity = useMemo(
    () => computeOfflineClockContinuity(offlineSnapshot, nowMs),
    [offlineSnapshot, nowMs]
  );

  // 7b. Mystery Bounty Podium State (prefer server-authoritative wave8Telemetry)
  const bountyPodium = useMemo(() => {
    const serverPodium = safeW8.mystery_bounty_podium;
    if (serverPodium && typeof serverPodium === 'object' && serverPodium.remaining_envelopes != null) {
      return serverPodium;
    }
    return computeMysteryBountyPodiumState(
      asArray(safeTournament.mystery_bounty_envelopes || safeFloor.mystery_bounty_envelopes),
      lastReveal || safeTournament.last_mystery_bounty_reveal || null
    );
  }, [safeW8.mystery_bounty_podium, safeTournament.mystery_bounty_envelopes, safeFloor.mystery_bounty_envelopes, safeTournament.last_mystery_bounty_reveal, lastReveal]);

  // 7c. Official Last-Longer Tracker (prefer server-authoritative wave8Telemetry)
  const lastLonger = useMemo(() => {
    const serverLastLonger = safeW8.last_longer;
    if (serverLastLonger && typeof serverLastLonger === 'object' && serverLastLonger.enrolled_count != null) {
      return serverLastLonger;
    }
    return evaluateLastLongerSidePromo(
      { name: lastLongerName, prize_amount: lastLongerPrize },
      liveEntries
    );
  }, [safeW8.last_longer, lastLongerName, lastLongerPrize, liveEntries]);

  // 7d. Signed Webhook Preview
  const webhookPreview = useMemo(
    () => buildTournamentWebhookEvent(
      webhookEvent,
      { id: tournamentId, name: safeTournament.name || 'Tournament', venue_id: safeTournament.venue_id || '' },
      { current_level: Number(safeTournament.current_level) || 1, players_remaining: floorplan.total_seated },
      { timestamp: new Date(nowMs).toISOString() }
    ),
    [webhookEvent, tournamentId, safeTournament.name, safeTournament.venue_id, safeTournament.current_level, floorplan.total_seated, nowMs]
  );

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

  const handleCryptographicRedraw = () => {
    const tableMax = Number(safeTournament.max_players_per_table || safeTournament.table_max || 9) || 9;
    postClockAction(
      'redraw',
      {
        action: 'redraw_tables',
        players: activePlayers,
        tables: liveTables,
        table_max: tableMax,
        seed: redrawPreview.seed,
      },
      `Published ${redrawPreview.stage_label} (${redrawPreview.player_count} Players · Audit ${redrawPreview.audit_hash.slice(0, 10)}).`,
      (json) => setRedrawReceipt(apiData(json)?.last_redraw || redrawPreview)
    );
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
      () => {
        setLastReveal(revealPayload);
        setBountyWinner('');
      }
    );
  };

  const handleUpdateLastLonger = () => {
    postClockAction(
      'last_longer',
      {
        action: 'update_last_longer',
        promo: {
          name: lastLongerName.trim() || 'Club Last Longer',
          prize_amount: Math.max(0, Number(lastLongerPrize) || 0),
        },
        entries: liveEntries,
      },
      `Updated Last-Longer Tracker (${lastLonger.remaining_count} Surviving).`
    );
  };

  const handleReconcileOutageClock = () => {
    postClockAction(
      'reconcile_clock',
      {
        action: 'reconcile_outage_clock',
        snapshot: offlineSnapshot,
      },
      `Reconciled Outage Clock To Level ${offlineContinuity.current_level} (${offlineContinuity.time_remaining_seconds}s Remaining).`,
      () => {
        setOutageStartedAtMs(0);
      }
    );
  };

  const handleEmitWebhook = () => {
    postClockAction(
      'webhook',
      {
        action: 'emit_webhook',
        event: webhookPreview.event,
        signature: webhookPreview.signature,
        payload: webhookPreview.body,
      },
      `Dispatched Signed Webhook (${webhookPreview.event}).`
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
              background: preflight.all_green ? '#1054AE' : '#EF4444',
              color: '#F2F7FF',
            }}
          >
            Pre-Flight {preflight.passed_count}/{preflight.total_checks}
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

      {/* ISP-Outage Deterministic Clock Continuity Reconcile Banner (Latched until user reconciles) */}
      {(!isOnline || outageStartedAtMs > 0 || offlineContinuity.needs_reconcile) && (
        <div
          className="rounded-lg p-2.5 flex items-center justify-between gap-2 flex-wrap"
          style={{ background: '#0A1829', border: '1px solid #EF4444' }}
          data-testid="wave8-offline-clock-continuity"
        >
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-[#EF4444] shrink-0" />
            <div className="text-xs">
              <p className="font-bold text-[#F2F7FF]">
                ISP-Outage Deterministic Clock Continuity · Level {offlineContinuity.current_level}
              </p>
              <p className="text-[11px] text-[#BDD0E2]">
                Elapsed Offline {offlineContinuity.elapsed_offline_seconds}s · Levels Advanced {offlineContinuity.levels_advanced_offline} · Remaining {offlineContinuity.time_remaining_seconds}s
              </p>
            </div>
          </div>
          <SatinButton
            size="sm"
            variant="primary"
            disabled={!isOnline || busyAction === 'reconcile_clock'}
            onClick={handleReconcileOutageClock}
            data-testid="wave8-reconcile-clock-btn"
          >
            <RefreshCw className={`w-3 h-3 ${busyAction === 'reconcile_clock' ? 'animate-spin' : ''}`} />
            {busyAction === 'reconcile_clock' ? 'Reconciling...' : 'Reconcile Clock'}
          </SatinButton>
        </div>
      )}

      {open && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
          {/* 1. 5-Minute Pre-Flight Go-Live Readiness Gate */}
          <div
            className="rounded-lg p-3 space-y-2"
            style={{ background: '#0A1829', border: `1px solid ${preflight.blocker_count > 0 ? '#EF4444' : '#445E77'}` }}
            data-testid="wave8-preflight-gate"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#F2F7FF] flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5" /> 5-Minute Pre-Flight Readiness Gate
              </span>
              <span
                className="px-2 py-0.5 rounded text-[10px] font-bold uppercase"
                style={{ background: preflight.ready_to_start ? '#1054AE' : '#EF4444', color: '#F2F7FF' }}
              >
                {preflight.all_green ? 'All Green' : preflight.ready_to_start ? 'Ready (Warnings)' : `${preflight.blocker_count} Blocker`}
              </span>
            </div>
            <div className="space-y-1">
              {preflight.checks.map((chk) => (
                <div key={chk.id} className="flex items-start justify-between gap-2 text-xs">
                  <span className="text-[#F2F7FF] flex items-center gap-1.5">
                    {chk.passed
                      ? <CheckCircle2 className="w-3.5 h-3.5 text-[#1054AE] shrink-0" />
                      : <AlertTriangle className="w-3.5 h-3.5 text-[#EF4444] shrink-0" />}
                    {chk.label}
                  </span>
                  <span className="text-[10px] font-bold uppercase text-[#BDD0E2] shrink-0">
                    {chk.passed ? 'Pass' : 'Check'}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* 2. Cryptographic Multi-Table / Final-Table Redraw */}
          <div
            className="rounded-lg p-3 space-y-2"
            style={{ background: '#0A1829', border: '1px solid #445E77' }}
            data-testid="wave8-crypto-redraw"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#F2F7FF] flex items-center gap-1.5">
                <Shuffle className="w-3.5 h-3.5" /> Cryptographic Table Redraw
              </span>
              <span className="text-[11px] text-[#BDD0E2]">
                {redrawPreview.stage_label} · {redrawPreview.player_count} Players
              </span>
            </div>
            <input
              type="text"
              aria-label="Redraw Cryptographic Seed"
              value={redrawSeed}
              onChange={(e) => setRedrawSeed(e.target.value)}
              placeholder={`Seed (Default: ${redrawPreview.seed})`}
              className="w-full px-2.5 py-1.5 rounded-lg text-xs font-mono text-[#F2F7FF]"
              style={{ background: '#0D192E', border: '1px solid #445E77' }}
            />
            <p className="text-[11px] font-mono text-[#BDD0E2] truncate" title={effectiveRedrawReceipt?.audit_hash || redrawPreview.audit_hash}>
              Audit Hash: {effectiveRedrawReceipt?.audit_hash || redrawPreview.audit_hash}
            </p>
            <SatinButton
              size="sm"
              variant="primary"
              disabled={busyAction === 'redraw' || !isOnline || redrawPreview.player_count === 0}
              onClick={handleCryptographicRedraw}
              className="w-full"
              data-testid="wave8-redraw-btn"
            >
              <Shuffle className="w-3.5 h-3.5" />
              {busyAction === 'redraw' ? 'Publishing Redraw...' : `Execute ${redrawPreview.stage_label}`}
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
                      border: `1px solid ${tb.has_floor_call || tb.is_next_to_break ? '#EF4444' : '#445E77'}`,
                    }}
                  >
                    <p className="text-[11px] font-bold text-[#F2F7FF]">T{tb.table_number}</p>
                    <p className="text-[10px] text-[#BDD0E2]">{tb.seated_count}/{floorplan.table_max}</p>
                    {tb.is_next_to_break && (
                      <span className="block text-[9px] font-bold uppercase text-[#EF4444]">Next Break</span>
                    )}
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

          {/* 7b. Mystery Bounty Podium Reveal, Last-Longer & Signed Webhooks */}
          <div
            className="rounded-lg p-3 space-y-2.5"
            style={{ background: '#0A1829', border: '1px solid #445E77' }}
            data-testid="wave8-bounty-lastlonger-webhooks"
          >
            {/* Mystery Bounty Reveal */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[#F2F7FF] flex items-center gap-1.5">
                  <Award className="w-3.5 h-3.5" /> Mystery Bounty Podium
                </span>
                <span className="text-[11px] text-[#BDD0E2]">
                  {bountyPodium.remaining_envelopes} Left · Top {formatMoney(bountyPodium.top_remaining_bounty)}
                </span>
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

            {/* Official Last-Longer + Signed Webhooks */}
            <div className="pt-2 border-t border-[#445E77] grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div className="space-y-1">
                <p className="text-[11px] font-bold uppercase text-[#F2F7FF] flex items-center gap-1">
                  <Trophy className="w-3 h-3" /> Last-Longer ({lastLonger.remaining_count}/{lastLonger.enrolled_count})
                </p>
                <div className="flex gap-1">
                  <input
                    type="text"
                    aria-label="Last Longer Promo Name"
                    value={lastLongerName}
                    onChange={(e) => setLastLongerName(e.target.value)}
                    className="w-full px-2 py-1 rounded text-[11px] text-[#F2F7FF]"
                    style={{ background: '#0D192E', border: '1px solid #445E77' }}
                  />
                  <input
                    type="number"
                    min="0"
                    aria-label="Last Longer Prize"
                    value={lastLongerPrize}
                    onChange={(e) => setLastLongerPrize(Math.max(0, Number(e.target.value) || 0))}
                    className="w-16 px-1.5 py-1 rounded text-[11px] text-[#F2F7FF]"
                    style={{ background: '#0D192E', border: '1px solid #445E77' }}
                  />
                </div>
                <SatinButton size="sm" variant="secondary" disabled={busyAction === 'last_longer' || !isOnline} onClick={handleUpdateLastLonger} className="w-full">
                  Sync Last-Longer
                </SatinButton>
              </div>
              <div className="space-y-1">
                <p className="text-[11px] font-bold uppercase text-[#F2F7FF] flex items-center gap-1">
                  <Webhook className="w-3 h-3" /> Signed Webhooks
                </p>
                <select
                  aria-label="Webhook Event Type"
                  value={webhookEvent}
                  onChange={(e) => setWebhookEvent(e.target.value)}
                  className="w-full px-2 py-1 rounded text-[11px] font-bold text-[#F2F7FF]"
                  style={{ background: '#0D192E', border: '1px solid #445E77' }}
                >
                  {TOURNAMENT_WEBHOOK_EVENTS.map((ev) => (
                    <option key={ev} value={ev}>{ev}</option>
                  ))}
                </select>
                <SatinButton size="sm" variant="secondary" disabled={busyAction === 'webhook' || !isOnline} onClick={handleEmitWebhook} className="w-full">
                  <Radio className="w-3 h-3" /> Emit Webhook
                </SatinButton>
              </div>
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
