import { useState, useMemo, useCallback } from 'react';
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
} from 'lucide-react';
import {
  computePreFlightReadiness,
  computeFreerollRoi,
} from '../../lib/commander/freerollOperations';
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
  const [busyAction, setBusyAction] = useState(null);
  const [showSnapshots, setShowSnapshots] = useState(false);
  const [snapshots, setSnapshots] = useState([]);
  const [snapshotsLoading, setSnapshotsLoading] = useState(false);
  const [snapshotsLoaded, setSnapshotsLoaded] = useState(false);

  const readiness = useMemo(() => computePreFlightReadiness(freeroll, rows), [freeroll, rows]);
  const roi = useMemo(() => computeFreerollRoi(freeroll, rows), [freeroll, rows]);

  const notify = useCallback(
    (type, msg) => {
      if (onToast) onToast(type, msg);
    },
    [onToast]
  );

  const fetchSnapshots = useCallback(async () => {
    if (!freeroll?.id) return;
    setSnapshotsLoading(true);
    try {
      const res = await commanderFetch(`/api/commander/freerolls/${freeroll.id}/operations`);
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        notify('error', extractError(json, 'Could Not Load Frozen Snapshots'));
        return;
      }
      const d = apiData(json);
      setSnapshots(asArray(d.snapshots));
      setSnapshotsLoaded(true);
    } catch {
      notify('error', 'Network Error Loading Frozen Snapshots');
    } finally {
      setSnapshotsLoading(false);
    }
  }, [freeroll?.id, notify]);

  const handleToggleSnapshots = async () => {
    const next = !showSnapshots;
    setShowSnapshots(next);
    if (next && !snapshotsLoaded) {
      await fetchSnapshots();
    }
  };

  const runOperation = async (action, successFallback, extraBody = {}) => {
    if (busyAction || !freeroll?.id) return;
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
        return;
      }
      const d = apiData(json);
      notify('success', json?.message || d?.message || successFallback);
      broadcastChange('freeroll-attendance');
      if (action === 'freeze_snapshot' && showSnapshots) {
        await fetchSnapshots();
      }
      if (onRefresh) await onRefresh();
    } catch {
      notify('error', 'Network Error Running Operation');
    } finally {
      setBusyAction(null);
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
            {readiness.flaggedCount > 0 && (
              <span className="text-[11px] font-semibold px-2 py-0.5 rounded border bg-[#EF4444]/10 border-[#EF4444]/40 text-[#EF4444] inline-flex items-center gap-1">
                <AlertTriangle className="w-3 h-3" />
                {readiness.flaggedCount} Audit {readiness.flaggedCount === 1 ? 'Flag' : 'Flags'}
              </span>
            )}
          </div>
        </div>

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
        </div>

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
                onClick={fetchSnapshots}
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
    </div>
  );
}
