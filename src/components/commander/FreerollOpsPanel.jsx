import { useState, useMemo, useCallback, useEffect } from 'react';
import Link from 'next/link';
import {
  CheckCircle2,
  AlertTriangle,
  Users,
  Send,
  Bell,
  UserMinus,
  Lock,
  History,
  Repeat,
  BookmarkPlus,
  Printer,
  Image as ImageIcon,
  Monitor,
  TrendingUp,
  Loader2,
  ChevronDown,
  ChevronUp,
  Trophy,
  FileText,
  GitMerge,
  Link2,
  Code2,
  HardDrive,
  RefreshCw,
  ExternalLink,
  BarChart3,
  DollarSign,
} from 'lucide-react';
import {
  computePreFlightReadiness,
  computeFreerollRoi,
  computeProgressivePool,
} from '../../lib/commander/freerollOperations';
import { normalizeFreerollSettings } from '../../lib/commander/freerollTemplates';
import {
  loadOfflineFreerollRoster,
  getOfflineCheckInQueue,
  replayOfflineCheckInQueue,
} from '../../lib/commander/freerollOfflineCache';
import { commanderFetch } from '../../lib/commander/commanderFetch';
import { apiData, apiFailed, asArray, readJson } from '../../lib/commander/apiShape';
import { broadcastChange } from '../../lib/commander/useCommanderSync';
import { SatinButton } from './shared/Satin';

function extractError(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  return fallback;
}

function formatSnapshotTime(iso) {
  if (!iso) return 'Recorded';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Recorded';
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

async function copyTextToClipboard(text) {
  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    await navigator.clipboard.writeText(text);
    return true;
  }
  if (typeof document !== 'undefined') {
    const el = document.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', '');
    el.style.position = 'fixed';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(el);
    return Boolean(ok);
  }
  return false;
}

export default function FreerollOpsPanel({
  freeroll,
  rows = [],
  venueName = 'Poker Room',
  onRefresh,
  onToast,
  onOpenTv,
  onSaveVenueTemplate,
  onRequestConfirm,
}) {
  const settings = useMemo(() => normalizeFreerollSettings(freeroll?.settings), [freeroll?.settings]);

  const [busyAction, setBusyAction] = useState(null);
  const [showSnapshots, setShowSnapshots] = useState(false);
  const [snapshots, setSnapshots] = useState([]);
  const [snapshotsLoading, setSnapshotsLoading] = useState(false);
  const [snapshotsLoaded, setSnapshotsLoaded] = useState(false);

  const [seriesTrend, setSeriesTrend] = useState(null);
  const [sameVenueFlights, setSameVenueFlights] = useState([]);
  const [syncedWinners, setSyncedWinners] = useState(() =>
    Array.isArray(freeroll?.completed_winners) ? freeroll.completed_winners : []
  );

  // Inline Expandable Drawers
  const [showTaxDrawer, setShowTaxDrawer] = useState(false);
  const [taxForm, setTaxForm] = useState({
    player_id: '',
    gross_amount: '',
    notes: '',
  });

  const [showMergeDrawer, setShowMergeDrawer] = useState(false);
  const [selectedFlightIds, setSelectedFlightIds] = useState([]);

  // Offline cache status & pending check-in queue
  const [offlineMeta, setOfflineMeta] = useState(null);
  const [pendingOfflineCount, setPendingOfflineCount] = useState(0);

  const readiness = useMemo(() => computePreFlightReadiness(freeroll, rows), [freeroll, rows]);
  const roi = useMemo(() => computeFreerollRoi(freeroll, rows), [freeroll, rows]);
  const progressivePool = useMemo(() => {
    const computed = computeProgressivePool(freeroll, roi.totalHoursLogged);
    const storedAccrued = Math.max(0, Number(freeroll?.progressive_pool_accrued) || 0);
    const accruedAmount = Math.max(computed.accruedAmount, storedAccrued);
    return {
      ...computed,
      accruedAmount,
      effectivePrizePool: Math.round((computed.basePool + accruedAmount) * 100) / 100,
    };
  }, [freeroll, roi.totalHoursLogged]);

  const notify = useCallback(
    (type, msg) => {
      if (onToast) onToast(type, msg);
    },
    [onToast]
  );

  const refreshOfflineStatus = useCallback(() => {
    if (!freeroll?.id) {
      setOfflineMeta(null);
      setPendingOfflineCount(0);
      return;
    }
    const cached = loadOfflineFreerollRoster(freeroll.id);
    setOfflineMeta(cached ? { savedAt: cached.savedAt, count: cached.rows.length } : null);
    setPendingOfflineCount(getOfflineCheckInQueue(freeroll.id).length);
  }, [freeroll?.id]);

  useEffect(() => {
    refreshOfflineStatus();
  }, [refreshOfflineStatus, rows.length]);

  useEffect(() => {
    if (Array.isArray(freeroll?.completed_winners) && freeroll.completed_winners.length > 0) {
      setSyncedWinners(freeroll.completed_winners);
    }
  }, [freeroll?.completed_winners]);

  const fetchOperations = useCallback(
    async (silent = false) => {
      if (!freeroll?.id) return;
      setSnapshotsLoading(true);
      try {
        const res = await commanderFetch(`/api/commander/freerolls/${freeroll.id}/operations`);
        const json = await readJson(res);
        if (apiFailed(res, json)) {
          if (!silent) notify('error', extractError(json, 'Could Not Load Operations Data'));
          return;
        }
        const d = apiData(json);
        setSnapshots(asArray(d.snapshots));
        if (d.series_trend && typeof d.series_trend === 'object') {
          setSeriesTrend(d.series_trend);
        }
        setSameVenueFlights(asArray(d.same_venue_flights));
        if (Array.isArray(d.completed_winners) && d.completed_winners.length > 0) {
          setSyncedWinners(d.completed_winners);
        }
        setSnapshotsLoaded(true);
      } catch {
        if (!silent) notify('error', 'Network Error Loading Operations Data');
      } finally {
        setSnapshotsLoading(false);
      }
    },
    [freeroll?.id, notify]
  );

  useEffect(() => {
    fetchOperations(true);
  }, [fetchOperations]);

  const handleToggleSnapshots = async () => {
    const next = !showSnapshots;
    setShowSnapshots(next);
    if (next && !snapshotsLoaded) {
      await fetchOperations(false);
    }
  };

  const runOperation = async (action, successFallback, extraBody = {}) => {
    if (busyAction || !freeroll?.id) return null;
    setBusyAction(action);
    try {
      const res = await commanderFetch(`/api/commander/freerolls/${freeroll.id}/operations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...extraBody }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        notify('error', extractError(json, 'Operation Failed'));
        return null;
      }
      const d = apiData(json);
      notify('success', json?.message || d?.message || successFallback);
      broadcastChange('freeroll-attendance');
      if (action === 'freeze_snapshot' && showSnapshots) {
        await fetchOperations(true);
      }
      if (onRefresh) await onRefresh();
      return d;
    } catch {
      notify('error', 'Network Error Running Operation');
      return null;
    } finally {
      setBusyAction(null);
    }
  };

  const handleSyncTournamentResults = async () => {
    const d = await runOperation(
      'sync_tournament_results',
      'Tournament Results Synced And Freeroll Marked Completed'
    );
    if (!d) return;
    const winners = asArray(d.winners || d.completed_winners || d.tax_flagged_winners);
    if (winners.length > 0) {
      setSyncedWinners(winners);
      const flaggedWinner = winners.find((w) => Number(w.payout_amount ?? w.amount ?? w.gross_amount ?? 0) >= 600);
      if (flaggedWinner) {
        const amt = Number(flaggedWinner.payout_amount ?? flaggedWinner.amount ?? flaggedWinner.gross_amount ?? 0);
        const formKind = amt >= 5000 ? 'W-2G' : '1099-MISC';
        setTaxForm({
          player_id: flaggedWinner.player_id || '',
          gross_amount: String(amt),
          notes: `${formKind} Freeroll Prize Payout - ${flaggedWinner.player_name || 'Winner'} (#${flaggedWinner.finish_position ?? flaggedWinner.place ?? 1} In ${freeroll.name})`,
        });
        setShowTaxDrawer(true);
      }
    }
    await fetchOperations(true);
  };

  const handleSubmitTaxEvent = async () => {
    const amt = Number(taxForm.gross_amount);
    if (!Number.isFinite(amt) || amt <= 0) {
      notify('error', 'Enter A Valid Gross Prize Amount Greater Than $0');
      return;
    }
    const payload = {
      gross_amount: amt,
      ...(taxForm.player_id.trim() ? { player_id: taxForm.player_id.trim() } : {}),
      ...(taxForm.notes.trim() ? { notes: taxForm.notes.trim() } : {}),
    };
    const d = await runOperation('record_tax_event', 'Promotional Tax Event Recorded', payload);
    if (d) {
      setTaxForm({ player_id: '', gross_amount: '', notes: '' });
    }
  };

  const handleToggleFlight = (flightId) => {
    setSelectedFlightIds((prev) =>
      prev.includes(flightId) ? prev.filter((id) => id !== flightId) : [...prev, flightId]
    );
  };

  const handleMergeFlights = async () => {
    if (selectedFlightIds.length === 0) {
      notify('error', 'Select At Least One Source Day 1 Flight To Merge');
      return;
    }
    const d = await runOperation('merge_flights', 'Day 1 Flights Merged Into Finale Roster', {
      source_flight_ids: selectedFlightIds,
    });
    if (d) {
      setSelectedFlightIds([]);
      setShowMergeDrawer(false);
      await fetchOperations(true);
    }
  };

  const handleSeedTournament = async () => {
    if (busyAction || !freeroll?.id) return;
    setBusyAction('seed_tournament');
    try {
      const res = await commanderFetch(`/api/commander/freerolls/${freeroll.id}/seed-tournament`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        notify('error', extractError(json, 'Failed To Seed Roster Into Tournament'));
        return;
      }
      const d = apiData(json);
      const count = d?.seeded_count ?? d?.inserted_count ?? 0;
      notify('success', json?.message || `Seeded ${count} Checked-In Players Into Linked Tournament`);
      broadcastChange('tournaments');
      broadcastChange('freeroll-attendance');
      if (onRefresh) await onRefresh();
    } catch {
      notify('error', 'Network Error Seeding Tournament Roster');
    } finally {
      setBusyAction(null);
    }
  };

  const handleReleaseUnclaimed = () => {
    const execute = () =>
      runOperation('release_unclaimed', 'Unclaimed Seats Released And Alternates Promoted');
    if (onRequestConfirm) {
      onRequestConfirm(
        'Release All Unclaimed Seats And Promote Standby Alternates? Checked-In Players Will Not Be Affected.',
        execute,
        { confirmLabel: 'Release Unclaimed Seats', variant: 'danger' }
      );
    } else {
      execute();
    }
  };

  const handleSaveTemplate = async () => {
    if (!onSaveVenueTemplate || busyAction) return;
    setBusyAction('save_template');
    try {
      await onSaveVenueTemplate(freeroll);
    } finally {
      setBusyAction(null);
    }
  };

  const handlePrintChipSheet = async () => {
    if (busyAction) return;
    setBusyAction('print_chips');
    try {
      const { openPrintableChipWorksheet } = await import('../../lib/commander/freerollExports');
      openPrintableChipWorksheet(freeroll, rows, venueName);
      notify('success', 'Printable Chip Worksheet Opened');
    } catch (err) {
      notify('error', err?.message || 'Could Not Open Chip Worksheet');
    } finally {
      setBusyAction(null);
    }
  };

  const handlePrintOfficialRules = async () => {
    if (busyAction) return;
    setBusyAction('print_rules');
    try {
      const { openOfficialHouseRulesSheet } = await import('../../lib/commander/freerollExports');
      openOfficialHouseRulesSheet(freeroll, venueName);
      notify('success', 'Official House Rules Sheet Opened');
    } catch (err) {
      notify('error', err?.message || 'Could Not Open Official House Rules Sheet');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDownloadFlyer = async () => {
    if (busyAction) return;
    setBusyAction('download_flyer');
    try {
      const { downloadBrandedFreerollFlyer } = await import('../../lib/commander/freerollExports');
      await downloadBrandedFreerollFlyer(freeroll, venueName);
      notify('success', 'Branded Freeroll Flyer Downloaded');
    } catch (err) {
      notify('error', err?.message || 'Could Not Generate Freeroll Flyer');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopyPublicLink = async () => {
    if (typeof window === 'undefined' || !freeroll?.id) return;
    const url = `${window.location.origin}/commander/freerolls/public/${freeroll.id}`;
    try {
      await copyTextToClipboard(url);
      notify('success', 'Public Freeroll Link Copied To Clipboard');
    } catch {
      notify('error', 'Could Not Copy Public Link');
    }
  };

  const handleCopyEmbedCode = async () => {
    if (typeof window === 'undefined' || !freeroll?.id) return;
    const iframe = `<iframe src="${window.location.origin}/commander/freerolls/public/${freeroll.id}?embed=1" width="100%" height="680" frameborder="0"></iframe>`;
    try {
      await copyTextToClipboard(iframe);
      notify('success', 'Public Embed Code Copied To Clipboard');
    } catch {
      notify('error', 'Could Not Copy Embed Code');
    }
  };

  const handleReplayOfflineQueue = async () => {
    if (!freeroll?.id || busyAction) return;
    setBusyAction('replay_offline');
    try {
      const res = await replayOfflineCheckInQueue(freeroll.id, commanderFetch);
      refreshOfflineStatus();
      if (res.replayed > 0) {
        broadcastChange('freeroll-attendance');
        if (onRefresh) await onRefresh();
      }
      if (res.failed > 0) {
        notify('error', `Replayed ${res.replayed} Offline Check-Ins; ${res.failed} Still Pending`);
      } else {
        notify('success', `Replayed ${res.replayed} Queued Offline Check-Ins`);
      }
    } catch {
      notify('error', 'Could Not Replay Offline Queue Yet');
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenRoomTv = () => {
    if (onOpenTv) {
      onOpenTv(freeroll);
      return;
    }
    if (typeof window !== 'undefined' && freeroll?.id) {
      window.open(
        `/commander/displays/freerolls?freeroll_id=${encodeURIComponent(freeroll.id)}`,
        '_blank',
        'noopener,noreferrer'
      );
    }
  };

  const taxBadge = readiness.taxFlags.hasW2g
    ? {
        label: `W-2G Flag (${readiness.taxFlags.placesW2gCount})`,
        tone: 'bg-[#EF4444]/10 border-[#EF4444]/40 text-[#EF4444]',
      }
    : readiness.taxFlags.has1099
      ? {
          label: `1099-MISC Flag (${readiness.taxFlags.places1099Count})`,
          tone: 'bg-[#1054AE]/20 border-[#1054AE]/50 text-[#F2F7FF]',
        }
      : {
          label: 'No Tax Forms Due',
          tone: 'bg-[#0D192E] border-[#1E3A5F] text-[#9FB3C8]',
        };

  const taxGrossNum = Number(taxForm.gross_amount) || 0;
  const taxFormBadgeText =
    taxGrossNum >= 5000 ? 'W-2G Required ($5,000+)' : taxGrossNum >= 600 ? '1099-MISC Required ($600+)' : 'Below $600 Threshold';

  return (
    <div className="space-y-3" data-testid="freeroll-ops-panel">
      {/* 1. Event-Day Pre-Flight Readiness Bar */}
      <div className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-[#F2F7FF]" />
            <h3 className="text-xs font-bold uppercase tracking-wider text-white">
              Event-Day Pre-Flight Readiness
            </h3>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={`text-[11px] font-bold uppercase px-2 py-0.5 rounded border ${
                readiness.readyToDeal
                  ? 'bg-[#2D53D3]/25 border-[#2D53D3]/60 text-[#FFFFFF]'
                  : 'bg-[#132240] border-[#1E3A5F] text-[#A9BDD1]'
              }`}
            >
              {readiness.readyToDeal ? 'Ready To Deal' : 'Pre-Flight Pending'}
            </span>
            <span className={`text-[11px] font-semibold px-2 py-0.5 rounded border ${taxBadge.tone}`}>
              {taxBadge.label}
            </span>
            <span
              data-testid="offline-cache-status-pill"
              className="text-[11px] font-semibold px-2 py-0.5 rounded border bg-[#132240] border-[#1E3A5F] text-[#BDD0E2] inline-flex items-center gap-1"
            >
              <HardDrive className="w-3 h-3" />
              {offlineMeta
                ? `Offline Roster Cache: ${formatSnapshotTime(offlineMeta.savedAt)}`
                : 'Offline Roster Cache: Ready'}
            </span>
            {pendingOfflineCount > 0 && (
              <SatinButton
                variant="danger"
                size="sm"
                disabled={Boolean(busyAction)}
                onClick={handleReplayOfflineQueue}
                className="px-2 py-0.5 rounded text-[11px] font-semibold flex items-center gap-1"
              >
                <RefreshCw className={`w-3 h-3 ${busyAction === 'replay_offline' ? 'animate-spin' : ''}`} />
                Replay Offline Queue ({pendingOfflineCount})
              </SatinButton>
            )}
            {readiness.flaggedCount > 0 && (
              <span className="text-[11px] font-semibold px-2 py-0.5 rounded border bg-[#EF4444]/10 border-[#EF4444]/40 text-[#EF4444] inline-flex items-center gap-1">
                <AlertTriangle className="w-3 h-3" />
                {readiness.flaggedCount} Audit {readiness.flaggedCount === 1 ? 'Flag' : 'Flags'}
              </span>
            )}
          </div>
        </div>

        {/* Progressive Live Prize Pool Indicator */}
        {progressivePool.enabled && (
          <div
            data-testid="progressive-live-pool-strip"
            className="p-2.5 rounded-lg bg-[#132240] border border-[#1054AE]/60 flex flex-wrap items-center justify-between gap-2 text-xs"
          >
            <div className="flex items-center gap-1.5 font-bold text-[#F2F7FF]">
              <DollarSign className="w-4 h-4 text-[#F2F7FF]" />
              <span>Progressive Live Pool</span>
              {settings.progressive_pool?.promo_fund_pool_key ? (
                <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-[#0D192E] border border-[#1E3A5F] text-[#A9BDD1]">
                  Fund: {settings.progressive_pool.promo_fund_pool_key}
                </span>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-[#BDD0E2]">
              <span>
                Base <strong className="text-white">${progressivePool.basePool.toLocaleString()} GTD</strong>
              </span>
              <span>+</span>
              <span>
                Accrued <strong className="text-[#F2F7FF]">${progressivePool.accruedAmount.toLocaleString()}</strong>
              </span>
              <span>=</span>
              <span className="px-2 py-0.5 rounded bg-[#2D53D3]/30 border border-[#2D53D3]/60 text-white font-bold">
                Live Pool ${progressivePool.effectivePrizePool.toLocaleString()}
              </span>
            </div>
          </div>
        )}

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <div className="p-2 rounded-lg bg-[#132240] border border-[#1E3A5F]">
            <p className="text-[10px] font-semibold uppercase text-[#9FB3C8]">Qualified / RSVP</p>
            <p className="text-xs font-bold text-white mt-0.5">
              {readiness.qualifiedCount} Qualified · {readiness.staffing.confirmedRsvpCount} Confirmed
            </p>
          </div>
          <div className="p-2 rounded-lg bg-[#132240] border border-[#1E3A5F]">
            <p className="text-[10px] font-semibold uppercase text-[#9FB3C8]">Expected Turnout</p>
            <p className="text-xs font-bold text-white mt-0.5">
              {readiness.staffing.expectedPlayers} Players ({readiness.checkedInCount} Checked In)
            </p>
          </div>
          <div className="p-2 rounded-lg bg-[#132240] border border-[#1E3A5F]">
            <p className="text-[10px] font-semibold uppercase text-[#9FB3C8]">Tables & Dealers</p>
            <p className="text-xs font-bold text-white mt-0.5">
              {readiness.staffing.tablesNeeded} {readiness.staffing.tablesNeeded === 1 ? 'Table' : 'Tables'} ·{' '}
              {readiness.staffing.dealersRecommended} Dealers
            </p>
          </div>
          <div className="p-2 rounded-lg bg-[#132240] border border-[#1E3A5F]">
            <p className="text-[10px] font-semibold uppercase text-[#9FB3C8]">Checklist Status</p>
            <div className="flex flex-wrap gap-1 mt-0.5 text-[10px] font-semibold">
              <span
                className={`px-1.5 py-0.5 rounded ${
                  readiness.tournamentLinked
                    ? 'bg-[#2D53D3]/25 text-[#F2F7FF]'
                    : 'bg-[#0D192E] text-[#9FB3C8]'
                }`}
              >
                {readiness.tournamentLinked ? 'Tournament Linked' : 'No Tournament'}
              </span>
              <span
                className={`px-1.5 py-0.5 rounded ${
                  readiness.payoutsVerified
                    ? 'bg-[#1054AE]/25 text-[#F2F7FF]'
                    : 'bg-[#EF4444]/15 text-[#EF4444]'
                }`}
              >
                {readiness.payoutsVerified ? 'Payouts Verified' : 'Check Payouts'}
              </span>
              <span
                className={`px-1.5 py-0.5 rounded ${
                  readiness.snapshotFrozen
                    ? 'bg-[#1054AE]/25 text-[#F2F7FF]'
                    : 'bg-[#0D192E] text-[#9FB3C8]'
                }`}
              >
                {readiness.snapshotFrozen ? 'Snapshot Frozen' : 'Unfrozen'}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* 2. Operations Control Deck */}
      <div className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-bold uppercase tracking-wider text-white">
            Operations Control Deck
          </h3>
          <SatinButton
            variant="ghost"
            size="sm"
            onClick={handleToggleSnapshots}
            className="px-2 py-1 rounded-lg text-[11px] font-semibold flex items-center gap-1"
          >
            <History className="w-3.5 h-3.5" />
            Snapshot History
            {showSnapshots ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          </SatinButton>
        </div>

        <div className="flex flex-wrap gap-1.5">
          <SatinButton
            variant="primary"
            size="sm"
            disabled={Boolean(busyAction)}
            onClick={handleSeedTournament}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            {busyAction === 'seed_tournament' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Users className="w-3.5 h-3.5" />
            )}
            Seed Roster Into Tournament
          </SatinButton>

          <SatinButton
            variant="primary"
            size="sm"
            disabled={Boolean(busyAction)}
            onClick={handleSyncTournamentResults}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            {busyAction === 'sync_tournament_results' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Trophy className="w-3.5 h-3.5" />
            )}
            Sync Tournament Results & Close
          </SatinButton>

          <SatinButton
            variant="secondary"
            size="sm"
            disabled={Boolean(busyAction)}
            onClick={() => setShowTaxDrawer((v) => !v)}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            <FileText className="w-3.5 h-3.5" />
            Record Tax Event
            {showTaxDrawer ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          </SatinButton>

          <SatinButton
            variant="secondary"
            size="sm"
            disabled={Boolean(busyAction)}
            onClick={() => setShowMergeDrawer((v) => !v)}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            <GitMerge className="w-3.5 h-3.5" />
            Merge Day 1 Flights
            {showMergeDrawer ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          </SatinButton>

          <SatinButton
            variant="secondary"
            size="sm"
            disabled={Boolean(busyAction)}
            onClick={() => runOperation('send_rsvp_blast', '24-Hr RSVP Blast Sent To Qualifiers')}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            {busyAction === 'send_rsvp_blast' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Send className="w-3.5 h-3.5" />
            )}
            Send 24-Hr RSVP Blast
          </SatinButton>

          <SatinButton
            variant="secondary"
            size="sm"
            disabled={Boolean(busyAction)}
            onClick={() => runOperation('send_bubble_nudges', 'Bubble Nudges Sent To Near-Qualifiers')}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            {busyAction === 'send_bubble_nudges' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Bell className="w-3.5 h-3.5" />
            )}
            Send Bubble Nudges
          </SatinButton>

          <SatinButton
            variant="danger"
            size="sm"
            disabled={Boolean(busyAction)}
            onClick={handleReleaseUnclaimed}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            {busyAction === 'release_unclaimed' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <UserMinus className="w-3.5 h-3.5" />
            )}
            Release Unclaimed Seats
          </SatinButton>

          <SatinButton
            variant="secondary"
            size="sm"
            disabled={Boolean(busyAction)}
            onClick={() => runOperation('freeze_snapshot', 'Qualification Roster Snapshot Frozen')}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            {busyAction === 'freeze_snapshot' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Lock className="w-3.5 h-3.5" />
            )}
            Freeze Snapshot
          </SatinButton>

          <SatinButton
            variant="secondary"
            size="sm"
            disabled={Boolean(busyAction)}
            onClick={() => runOperation('rollover_next', 'Next Recurring Freeroll Series Event Created')}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            {busyAction === 'rollover_next' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Repeat className="w-3.5 h-3.5" />
            )}
            Rollover Next Event
          </SatinButton>

          <SatinButton
            variant="secondary"
            size="sm"
            disabled={Boolean(busyAction)}
            onClick={handleSaveTemplate}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            {busyAction === 'save_template' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <BookmarkPlus className="w-3.5 h-3.5" />
            )}
            Save As Venue Template
          </SatinButton>

          <SatinButton
            variant="secondary"
            size="sm"
            disabled={Boolean(busyAction)}
            onClick={handlePrintChipSheet}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            <Printer className="w-3.5 h-3.5" />
            Print Chip Sheet
          </SatinButton>

          <SatinButton
            variant="secondary"
            size="sm"
            disabled={Boolean(busyAction)}
            onClick={handlePrintOfficialRules}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            <FileText className="w-3.5 h-3.5" />
            Print Official Rules
          </SatinButton>

          <SatinButton
            variant="secondary"
            size="sm"
            disabled={Boolean(busyAction)}
            onClick={handleDownloadFlyer}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            <ImageIcon className="w-3.5 h-3.5" />
            Download Flyer
          </SatinButton>

          <SatinButton
            variant="secondary"
            size="sm"
            onClick={handleOpenRoomTv}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            <Monitor className="w-3.5 h-3.5" />
            Room TV Display
          </SatinButton>

          <SatinButton
            variant="secondary"
            size="sm"
            onClick={handleCopyPublicLink}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            <Link2 className="w-3.5 h-3.5" />
            Copy Public Link
          </SatinButton>

          <SatinButton
            variant="secondary"
            size="sm"
            onClick={handleCopyEmbedCode}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            <Code2 className="w-3.5 h-3.5" />
            Copy Embed Code
          </SatinButton>
        </div>

        {/* Inline Expandable Drawer: Record Winner Tax Events (1099-MISC / W-2G) */}
        {showTaxDrawer && (
          <div
            data-testid="record-tax-event-drawer"
            className="pt-3 mt-1 border-t border-[#1E3A5F] space-y-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <p className="text-[11px] font-bold uppercase tracking-wider text-white">
                  Record Winner Tax Events (1099-MISC / W-2G)
                </p>
                <span
                  className={`text-[10px] font-bold px-2 py-0.5 rounded border ${
                    taxGrossNum >= 5000
                      ? 'bg-[#EF4444]/10 border-[#EF4444]/40 text-[#EF4444]'
                      : taxGrossNum >= 600
                        ? 'bg-[#1054AE]/20 border-[#1054AE]/50 text-[#F2F7FF]'
                        : 'bg-[#132240] border-[#1E3A5F] text-[#9FB3C8]'
                  }`}
                >
                  {taxFormBadgeText}
                </span>
              </div>
              <Link
                href="/commander/reports/tax-compliance"
                className="text-[11px] font-semibold text-[#F2F7FF] hover:underline inline-flex items-center gap-1"
              >
                Tax Compliance Reports
                <ExternalLink className="w-3 h-3" />
              </Link>
            </div>

            {syncedWinners.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-[11px] text-[#9FB3C8]">
                  Tap Any Synced Winner To Pre-Fill Tax Event Form:
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {syncedWinners.map((w, idx) => {
                    const amt = Number(w.payout_amount ?? w.amount ?? w.gross_amount ?? 0);
                    const place = w.finish_position ?? w.place ?? idx + 1;
                    const formKind = amt >= 5000 ? 'W-2G' : amt >= 600 ? '1099-MISC' : 'Exempt';
                    return (
                      <SatinButton
                        key={`${w.player_id || w.player_name || idx}-${place}`}
                        variant={amt >= 600 ? 'primary' : 'secondary'}
                        size="sm"
                        onClick={() =>
                          setTaxForm({
                            player_id: w.player_id || '',
                            gross_amount: String(amt),
                            notes: `${formKind} Freeroll Prize Payout - ${w.player_name || 'Winner'} (#${place} In ${freeroll.name})`,
                          })
                        }
                        className="px-2.5 py-1 rounded-lg text-[11px] font-semibold"
                      >
                        #{place} {w.player_name || 'Winner'} (${amt.toLocaleString()} - {formKind})
                      </SatinButton>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <div>
                <label className="block text-[11px] text-[#9FB3C8] mb-1">Player (Linked Roster Or UUID)</label>
                <select
                  aria-label="Select Player For Tax Event"
                  value={taxForm.player_id}
                  onChange={(e) => setTaxForm((prev) => ({ ...prev, player_id: e.target.value }))}
                  className="w-full px-2.5 py-1.5 bg-[#132240] border border-[#1E3A5F] rounded-lg text-white text-xs"
                >
                  <option value="">Manual / Unlinked Player</option>
                  {rows
                    .filter((r) => Boolean(r.player_id))
                    .map((r) => (
                      <option key={r.id} value={r.player_id}>
                        {r.player_name || 'Player'}
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-[#9FB3C8] mb-1">Gross Prize Amount ($)</label>
                <input
                  type="number"
                  min="0"
                  step="1"
                  aria-label="Gross Prize Amount"
                  value={taxForm.gross_amount}
                  onChange={(e) => setTaxForm((prev) => ({ ...prev, gross_amount: e.target.value }))}
                  placeholder="e.g. 1200"
                  className="w-full px-2.5 py-1.5 bg-[#132240] border border-[#1E3A5F] rounded-lg text-white text-xs placeholder-[#8FA6BE]"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#9FB3C8] mb-1">Notes (1099-MISC / W-2G)</label>
                <input
                  type="text"
                  aria-label="Tax Event Notes"
                  value={taxForm.notes}
                  onChange={(e) => setTaxForm((prev) => ({ ...prev, notes: e.target.value }))}
                  placeholder="e.g. 1st Place Promotional Payout"
                  className="w-full px-2.5 py-1.5 bg-[#132240] border border-[#1E3A5F] rounded-lg text-white text-xs placeholder-[#8FA6BE]"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <SatinButton
                variant="ghost"
                size="sm"
                onClick={() => setShowTaxDrawer(false)}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold"
              >
                Close
              </SatinButton>
              <SatinButton
                variant="primary"
                size="sm"
                disabled={Boolean(busyAction)}
                onClick={handleSubmitTaxEvent}
                className="px-3.5 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5"
              >
                {busyAction === 'record_tax_event' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <FileText className="w-3.5 h-3.5" />
                )}
                Submit Tax Event
              </SatinButton>
            </div>
          </div>
        )}

        {/* Inline Expandable Drawer: Merge Day 1 Flights */}
        {showMergeDrawer && (
          <div
            data-testid="merge-flights-drawer"
            className="pt-3 mt-1 border-t border-[#1E3A5F] space-y-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[11px] font-bold uppercase tracking-wider text-white">
                Merge Day 1 Flights Into Finale Roster
              </p>
              <span className="text-[11px] text-[#9FB3C8]">
                {selectedFlightIds.length} Selected
              </span>
            </div>

            {sameVenueFlights.length === 0 ? (
              <p className="text-xs text-[#9FB3C8]">
                No Other Venue Flights Available To Merge Yet.
              </p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-48 overflow-y-auto">
                {sameVenueFlights.map((fl) => {
                  const checked = selectedFlightIds.includes(fl.id);
                  return (
                    <label
                      key={fl.id}
                      className={`p-2.5 rounded-lg border flex items-center justify-between gap-2 cursor-pointer text-xs ${
                        checked
                          ? 'bg-[#1054AE]/20 border-[#2D53D3] text-white'
                          : 'bg-[#132240] border-[#1E3A5F] text-[#BDD0E2]'
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => handleToggleFlight(fl.id)}
                        />
                        <span className="truncate font-semibold">{fl.name || 'Day 1 Flight'}</span>
                      </span>
                      <span className="text-[10px] uppercase text-[#9FB3C8] flex-shrink-0">
                        {fl.status || 'qualifying'}
                      </span>
                    </label>
                  );
                })}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <SatinButton
                variant="ghost"
                size="sm"
                onClick={() => setShowMergeDrawer(false)}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold"
              >
                Close
              </SatinButton>
              <SatinButton
                variant="primary"
                size="sm"
                disabled={Boolean(busyAction) || selectedFlightIds.length === 0}
                onClick={handleMergeFlights}
                className="px-3.5 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5"
              >
                {busyAction === 'merge_flights' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <GitMerge className="w-3.5 h-3.5" />
                )}
                Merge Selected Flights
              </SatinButton>
            </div>
          </div>
        )}

        {/* Toggleable Frozen Snapshots History Viewer */}
        {showSnapshots && (
          <div className="pt-2.5 mt-1 border-t border-[#1E3A5F] space-y-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] font-bold uppercase tracking-wider text-[#A9BDD1]">
                Immutable Frozen Snapshots ({snapshots.length})
              </p>
              <SatinButton
                variant="ghost"
                size="sm"
                disabled={snapshotsLoading}
                onClick={() => fetchOperations(false)}
                className="px-2 py-0.5 rounded text-[11px] font-semibold"
              >
                {snapshotsLoading ? 'Refreshing...' : 'Refresh'}
              </SatinButton>
            </div>
            {snapshotsLoading ? (
              <div className="py-3 flex items-center justify-center">
                <Loader2 className="w-4 h-4 animate-spin text-[#F2F7FF]" />
              </div>
            ) : snapshots.length === 0 ? (
              <p className="text-xs text-[#9FB3C8]">
                No Frozen Snapshots Recorded Yet. Tap Freeze Snapshot To Lock An Audit Copy Of The Roster.
              </p>
            ) : (
              <div className="space-y-1.5 max-h-48 overflow-y-auto">
                {snapshots.map((snap) => (
                  <div
                    key={snap.id}
                    className="p-2 rounded-lg bg-[#132240] border border-[#1E3A5F] flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <div className="space-y-0.5">
                      <p className="font-semibold text-white">
                        {formatSnapshotTime(snap.created_at)}
                        {snap.frozen_by_name ? ` · By ${snap.frozen_by_name}` : ''}
                      </p>
                      {snap.reason && <p className="text-[11px] text-[#9FB3C8]">{snap.reason}</p>}
                    </div>
                    <div className="flex items-center gap-2 text-[11px] text-[#BDD0E2]">
                      <span>{snap.qualified_count ?? 0} Qualified</span>
                      <span>{snap.alternate_count ?? 0} Alternates</span>
                      <span>{snap.total_tracked ?? 0} Total</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* 3. Promo ROI & Lift Summary Strip */}
      <div className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-2">
        <div className="flex items-center gap-1.5">
          <TrendingUp className="w-4 h-4 text-[#F2F7FF]" />
          <h3 className="text-xs font-bold uppercase tracking-wider text-white">
            Promo ROI & Lift Summary
          </h3>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2 text-center">
          <div className="p-2 rounded-lg bg-[#132240] border border-[#1E3A5F]">
            <p className="text-[10px] uppercase font-semibold text-[#9FB3C8]">Net House Cost</p>
            <p className="text-xs font-bold text-white mt-0.5">${roi.netHouseCost.toLocaleString()}</p>
          </div>
          <div className="p-2 rounded-lg bg-[#132240] border border-[#1E3A5F]">
            <p className="text-[10px] uppercase font-semibold text-[#9FB3C8]">Sponsor Offset</p>
            <p className="text-xs font-bold text-[#F2F7FF] mt-0.5">${roi.sponsorContribution.toLocaleString()}</p>
          </div>
          <div className="p-2 rounded-lg bg-[#132240] border border-[#1E3A5F]">
            <p className="text-[10px] uppercase font-semibold text-[#9FB3C8]">Cash Hours</p>
            <p className="text-xs font-bold text-white mt-0.5">{roi.totalHoursLogged.toLocaleString()} Hrs</p>
          </div>
          <div className="p-2 rounded-lg bg-[#132240] border border-[#1E3A5F]">
            <p className="text-[10px] uppercase font-semibold text-[#9FB3C8]">Show-Up Rate</p>
            <p className="text-xs font-bold text-white mt-0.5">{roi.showUpRatePct}%</p>
          </div>
          <div className="p-2 rounded-lg bg-[#132240] border border-[#1E3A5F]">
            <p className="text-[10px] uppercase font-semibold text-[#9FB3C8]">Dealer Add-Ons</p>
            <p className="text-xs font-bold text-white mt-0.5">
              ${roi.dealerAddonRevenue.toLocaleString()} ({roi.dealerAddonCount})
            </p>
          </div>
          <div className="p-2 rounded-lg bg-[#132240] border border-[#1E3A5F]">
            <p className="text-[10px] uppercase font-semibold text-[#9FB3C8]">Est. Room Rev</p>
            <p className="text-xs font-bold text-[#F2F7FF] mt-0.5">${roi.estimatedRoomRevenue.toLocaleString()}</p>
          </div>
          <div className="p-2 rounded-lg bg-[#132240] border border-[#1E3A5F]">
            <p className="text-[10px] uppercase font-semibold text-[#9FB3C8]">ROI Ratio</p>
            <p className="text-xs font-bold text-white mt-0.5">
              {roi.roiRatio !== null ? `${roi.roiRatio}x` : 'N/A'}
            </p>
          </div>
        </div>
      </div>

      {/* 4. Series-Over-Series Lift & Benchmark Strip */}
      {seriesTrend && Number(seriesTrend.eventCount) > 1 && Array.isArray(seriesTrend.points) && (
        <div
          data-testid="series-trend-strip"
          className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <BarChart3 className="w-4 h-4 text-[#F2F7FF]" />
              <h3 className="text-xs font-bold uppercase tracking-wider text-white">
                Series-Over-Series Lift & Benchmarks ({seriesTrend.eventCount} Events)
              </h3>
            </div>
            {seriesTrend.hoursDeltaPct !== null && seriesTrend.hoursDeltaPct !== undefined && (
              <span
                className={`text-[11px] font-bold px-2 py-0.5 rounded border ${
                  Number(seriesTrend.hoursDeltaPct) < 0
                    ? 'bg-[#EF4444]/10 border-[#EF4444]/40 text-[#EF4444]'
                    : 'bg-[#2D53D3]/25 border-[#2D53D3]/60 text-[#FFFFFF]'
                }`}
              >
                Week-Over-Week Hours Lift: {Number(seriesTrend.hoursDeltaPct) > 0 ? '+' : ''}
                {seriesTrend.hoursDeltaPct}%
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
            {seriesTrend.points.slice(-4).map((pt) => (
              <div
                key={pt.id || pt.index}
                className={`p-2.5 rounded-lg border text-xs space-y-1 ${
                  pt.id === freeroll?.id
                    ? 'bg-[#1054AE]/20 border-[#2D53D3]'
                    : 'bg-[#132240] border-[#1E3A5F]'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="font-bold text-white truncate">
                    Event #{pt.index}
                  </span>
                  <span className="text-[10px] text-[#9FB3C8] truncate max-w-[120px]">
                    {pt.name}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-1 text-[11px] text-[#BDD0E2]">
                  <span>Hours: <strong className="text-white">{pt.total_hours_logged}</strong></span>
                  <span>Show-Up: <strong className="text-white">{pt.show_up_rate_pct}%</strong></span>
                  <span>Hrs / $1: <strong className="text-[#F2F7FF]">{pt.hours_per_dollar}</strong></span>
                  <span>Add-Ons: <strong className="text-white">${Number(pt.addon_collected || 0).toLocaleString()}</strong></span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
