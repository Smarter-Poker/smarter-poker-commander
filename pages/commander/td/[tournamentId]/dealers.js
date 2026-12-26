/**
 * Tournament Director - Dealer Rotation
 * /commander/td/[tournamentId]/dealers
 *
 * Who is down on each of this tournament's tables, how long they have been
 * there, and who pushes in next. Uses useCommanderSync on dealers/tournaments,
 * supports configurable push intervals, Send On Break, and Dead Spread.
 * UI: Dark theme, SmarterPoker colors, Inter font, 44px+ touch targets.
 */
import DealerStrings from '../../../../src/components/commander/dealers/DealerStrings';
import { dealerStrings } from '../../../../src/lib/commander/dealerStrings';
import { useState, useEffect, useCallback, useMemo } from 'react';
import dynamic from 'next/dynamic';
import { returnToPreviousPage } from '../../../../src/lib/commander/returnToPreviousPage';
import { useRouter } from 'next/router';
import SEOHead from '../../../../src/components/seo/SEOHead';
import CommanderLayout from '../../../../src/components/commander/shared/CommanderLayout';
import LoadError from '../../../../src/components/commander/shared/LoadError';
import { apiData, apiError, apiFailed, asArray, asObject, isPlainObject, readJson } from '../../../../src/lib/commander/apiShape';
import { busEmit } from '../../../../src/engine/EventBus';
import {
  Trophy, Users, DollarSign, LayoutGrid, Monitor, FileText,
  Loader2, RefreshCw, Coffee, ArrowRightLeft, UserPlus, Clock, X, PauseCircle
} from 'lucide-react';
import { commanderFetch } from '../../../../src/lib/commander/commanderFetch';
import { getVenueId } from '../../../../src/lib/commander/clientAuth';
import { useCommanderSync, broadcastChange } from '../../../../src/lib/commander/useCommanderSync';
import PageBar from '../../../../src/components/commander/shared/PageBar';
import { SatinButton, SatinChip, SatinDialog } from '../../../../src/components/commander/shared/Satin';
import {
  formatTournamentCurrency,
  computeDealerStringRotationAndTokes,
} from '../../../../src/lib/commander/tournamentAnalytics';
import { HARDWARE_SCAN_EVENT, isStaffBadgeScan } from '../../../../src/lib/commander/hardwareWedge';
import { playScanTone, recordScanTelemetry } from '../../../../src/lib/commander/scanFeedback';

const Wave4TdOperationsPanels = dynamic(
  () => import('../../../../src/components/commander/td/Wave4TdOperationsPanels'),
  { ssr: false }
);

function computeNextBreakSync(clockData) {
  if (!clockData) return null;
  const structure = asArray(clockData.blindStructure);
  const currentIdx = Math.max(0, Number(clockData.tournament?.current_level) || 0);
  const remSecs = Math.max(0, Number(clockData.clock?.timeRemaining) || 0);
  let secs = remSecs;
  for (let i = currentIdx; i < structure.length; i += 1) {
    const row = structure[i];
    if (!row) continue;
    if (row.isBreak || row.is_break) {
      const isColorUp = Boolean(row.colorUp || row.color_up || /color[\s-]*up/i.test(String(row.label || '')));
      return {
        label: row.label || (isColorUp ? 'Color-Up Break' : 'Scheduled Break'),
        isColorUp,
        colorUpDenom: row.colorUp || row.color_up || null,
        minutesUntil: i === currentIdx ? 0 : Math.max(1, Math.ceil(secs / 60)),
      };
    }
    if (i > currentIdx) {
      const mins = Number(row.duration ?? row.duration_minutes ?? 0);
      if (Number.isFinite(mins) && mins > 0) secs += mins * 60;
    }
  }
  return clockData.next_color_up
    ? {
        label: clockData.next_color_up.label || 'Color-Up Break',
        isColorUp: true,
        colorUpDenom: clockData.next_color_up.color_up || null,
        minutesUntil: Number(clockData.next_color_up.minutes_until) || 0,
      }
    : null;
}

/** One shape for this screen's answer, whatever the server sent (2026-11-28). */
function normalise(d) {
  if (!isPlainObject(d)) return null;
  const alerts = asObject(d.alerts);
  return {
    ...d,
    tournament: asObject(d.tournament),
    tables: asArray(d.tables),
    available_dealers: asArray(d.available_dealers),
    on_break_dealers: asArray(d.on_break_dealers),
    alerts: { ...alerts, over_limit: asArray(alerts.over_limit), on_break: !!alerts.on_break },
  };
}

const NAV_ITEMS = [
  { key: 'control', icon: Trophy, label: 'Control', path: '' },
  { key: 'tables', icon: LayoutGrid, label: 'Tables', path: '/tables' },
  { key: 'players', icon: Users, label: 'Players', path: '/players' },
  { key: 'payouts', icon: DollarSign, label: 'Payouts', path: '/payouts' },
  { key: 'reports', icon: FileText, label: 'Reports', path: '/reports' },
  { key: 'clock', icon: Monitor, label: 'Clock', path: '/clock' },
];

const PUSH_INTERVALS = [15, 20, 30, 45, 60];

function extractError(json, fallback) {
  if (typeof json?.error === 'string' && json.error.trim()) return json.error.trim();
  if (typeof json?.error?.message === 'string' && json.error.message.trim()) return json.error.message.trim();
  if (typeof json?.message === 'string' && json.message.trim()) return json.message.trim();
  return fallback;
}

export default function TDDealers() {
  useEffect(() => { busEmit.sessionStart('commander-td-tournamentId-dealers'); }, []);
  const router = useRouter();
  const { tournamentId } = router.query;

  const [venueId, setVenueId] = useState(null);
  const [data, setData] = useState(null);
  const [clockInfo, setClockInfo] = useState(null);
  const [tournamentDetail, setTournamentDetail] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);
  const [toast, setToast] = useState(null);
  const [breakConfirm, setBreakConfirm] = useState(null);
  const [assignTable, setAssignTable] = useState(null);

  // Direct STAFF- Dealer Badge QR Scan on Tournament Dealer Rotation
  useEffect(() => {
    if (!tournamentId) return undefined;
    const onHardwareScan = async (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      if (!isStaffBadgeScan(parsed)) return;
      const code = String(parsed.code || parsed.raw || '').trim();
      if (!code) return;
      event.preventDefault();
      if (assignTable) {
        try {
          const res = await commanderFetch('/api/commander/tables/dealer-scan', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              qr_code: code,
              table_number: Number(assignTable),
              ...(venueId ? { venue_id: venueId } : {}),
            }),
          });
          const json = await readJson(res);
          if (!res.ok || !json?.success) {
            playScanTone('error');
            setToast({ type: 'error', text: extractError(json, 'Could Not Scan Dealer Into Tournament Table') });
            return;
          }
          const d = apiData(json);
          const dName = d.dealer_name || d.dealer?.name || 'Dealer';
          playScanTone('success');
          recordScanTelemetry({
            venueId: venueId || getVenueId(),
            eventType: 'dealer_rotation_qr_scan',
            message: `TD Dealer Scan: ${dName} -> Table ${assignTable}`,
            tableNumber: Number(assignTable),
          });
          setAssignTable(null);
          broadcastChange('dealers');
          broadcastChange('tables');
          setToast({ type: 'success', text: `Dealer ${dName} Scanned Into Table ${assignTable}` });
          fetchDealers();
        } catch {
          playScanTone('error');
          setToast({ type: 'error', text: 'Network Error Scanning Dealer Badge' });
        }
        return;
      }
      playScanTone('alert');
      setToast({ type: 'success', text: `Dealer Badge ${code} Scanned - Tap Assign On A Table First To Scan Directly Into Box` });
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [tournamentId, assignTable, venueId]);

  useEffect(() => {
    try {
      const id = getVenueId();
      if (id) setVenueId(id);
    } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(t);
  }, [toast]);

  const fetchDealers = useCallback(async (signal) => {
    if (!tournamentId) return;
    const safeOpts = signal instanceof AbortSignal ? { signal } : {};
    try {
      const [res, clockRes, tRes] = await Promise.all([
        commanderFetch(`/api/commander/tournaments/${tournamentId}/dealers`, safeOpts),
        commanderFetch(`/api/commander/tournaments/${tournamentId}/clock`, safeOpts).catch(() => null),
        commanderFetch(`/api/commander/tournaments/${tournamentId}`, safeOpts).catch(() => null),
      ]);
      const [json, clockJson, tJson] = await Promise.all([
        readJson(res),
        clockRes && clockRes.ok ? readJson(clockRes) : Promise.resolve(null),
        tRes && tRes.ok ? readJson(tRes) : Promise.resolve(null),
      ]);
      const payload = apiData(json);
      const next = apiFailed(res, json) || Object.keys(payload).length === 0 ? null : normalise(payload);
      if (next) {
        setData(next);
        if (next.tournament?.venue_id) setVenueId(prev => prev || next.tournament.venue_id);
        setError(null);
      } else {
        setError(apiFailed(res, json) ? apiError(res, json, 'Dealer Rotation') : 'Tournament Not Found');
      }
      if (clockJson?.success) setClockInfo(apiData(clockJson));
      if (tJson?.success) {
        const td = apiData(tJson);
        setTournamentDetail(td.tournament || td || null);
      }
    } catch (err) {
      if (err?.name !== 'AbortError') setError('Could Not Load Dealer Rotation');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [tournamentId]);

  // P1-21: Realtime sync on dealers & tournaments (replaces blind setInterval)
  useCommanderSync(venueId, () => fetchDealers(), {
    entities: ['dealers', 'tournaments'],
    poll: { fastMs: 30000 }
  });

  useEffect(() => {
    if (!router.isReady || !tournamentId) return;
    const controller = new AbortController();
    fetchDealers(controller.signal);
    return () => { controller.abort(); };
  }, [router.isReady, tournamentId, fetchDealers]);

  const push = async ({ action, tableNumber, dealerId, force = false, downTimeLimitMinutes }) => {
    setBusy(
      action === 'push_all'
        ? 'push_all'
        : action === 'set_interval'
          ? 'interval'
          : `table-${tableNumber}`
    );
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/dealers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          ...(tableNumber != null ? { table_number: tableNumber } : {}),
          ...(dealerId ? { dealer_id: dealerId } : {}),
          ...(downTimeLimitMinutes != null ? { down_time_limit_minutes: downTimeLimitMinutes } : {}),
          ...(force ? { force: true } : {})
        })
      });
      const json = await readJson(res);

      if (res.status === 409 && json?.error?.code === 'ON_BREAK') {
        setBreakConfirm({
          action,
          tableNumber,
          dealerId,
          message: extractError(json, 'The Clock Is On Break. Push Again With Force To Rotate During The Break.')
        });
        return;
      }
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractError(json, 'Dealer Action Failed.') });
        return;
      }

      const payload = apiData(json);
      setToast({ type: 'success', text: payload.message || 'Rotation Updated.' });
      setAssignTable(null);
      setBreakConfirm(null);
      await fetchDealers();
      broadcastChange('dealers');
    } catch (err) {
      console.warn('[td/dealers] push failed:', err?.message || err);
      setToast({ type: 'error', text: 'Dealer Action Failed. Check Your Connection.' });
    } finally {
      setBusy(null);
    }
  };

  // Mark or unmark a tournament table as a break table: the dealer pushed out
  // of it goes on a timed break (src/lib/commander/dealerBreakTable.js).
  const toggleBreakTable = async (table) => {
    if (!table?.table_id || busy) return;
    setBusy(`break-table-${table.table_number}`);
    try {
      const res = await commanderFetch('/api/commander/tables/dealer-break-table', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ table_id: table.table_id, break_table: !table.is_break_table })
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractError(json, 'Could Not Update Dealer Break Table.') });
        return;
      }
      setToast({ type: 'success', text: apiData(json).message || 'Dealer Break Table Updated.' });
      await fetchDealers();
      broadcastChange('tables');
    } catch (err) {
      console.warn('[td/dealers] break table failed:', err?.message || err);
      setToast({ type: 'error', text: 'Could Not Update Dealer Break Table. Check Your Connection.' });
    } finally {
      setBusy(null);
    }
  };

  const nextBreakSync = useMemo(() => computeNextBreakSync(clockInfo), [clockInfo]);

  const tokePoolSummary = useMemo(() => {
    const t = tournamentDetail || data?.tournament || {};
    const settings = asObject(t.settings);
    const currency = settings.currency || 'USD';
    const entriesCount = Math.max(0, Number(t.current_entries ?? clockInfo?.tournament?.current_entries ?? 0) || 0);
    const buyin = Math.max(0, Number(t.buyin_amount) || 0);
    const bounty = Math.max(0, Number(t.bounty_amount) || 0);
    const staffPct = Math.max(0, Number(settings.fee_breakdown?.staff_pool_pct) || 0);
    const staffPoolAmount = Math.round(entriesCount * Math.max(0, buyin - bounty) * (staffPct / 100));
    const dealerBonus = asObject(settings.dealer_bonus);
    const bonusCost = dealerBonus.enabled ? Math.max(0, Number(dealerBonus.cost) || 0) : 0;
    const serverBonusPoolRaw = data?.dealer_bonus_toke_pool ?? t.dealer_bonus_toke_pool;
    const hasServerBonusPool = serverBonusPoolRaw !== undefined && serverBonusPoolRaw !== null;
    const recordedBonusCount = Math.max(0, Number(data?.dealer_bonus_count ?? t.dealer_bonus_count ?? 0) || 0);
    const dealerBonusAmount = hasServerBonusPool
      ? Math.max(0, Math.round(Number(serverBonusPoolRaw) || 0))
      : (recordedBonusCount > 0 ? Math.round(recordedBonusCount * bonusCost) : 0);
    const totalTokePool = staffPoolAmount + dealerBonusAmount;
    return {
      currency,
      entriesCount,
      staffPct,
      staffPoolAmount,
      dealerBonusEnabled: Boolean(dealerBonus.enabled),
      bonusCost,
      dealerBonusAmount,
      totalTokePool,
    };
  }, [tournamentDetail, data, clockInfo]);

  const navigateTo = (path) => {
    const base = `/commander/td/${tournamentId}`;
    router.push(path ? `${base}${path}` : base);
  };

  // Loading and error states render inside the layout, so the global header
  // and the page image header stay (2026-11-28).
  if (loading) {
    return (
      <CommanderLayout title="Commander - Dealer Rotation" backHref={`/commander/td/${tournamentId}`}>
        <div className="min-h-[50vh] bg-[#040D18] flex items-center justify-center">
          <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" />
        </div>
      </CommanderLayout>
    );
  }

  if (error || !data) {
    return (
      <CommanderLayout title="Commander - Dealer Rotation" backHref={`/commander/td/${tournamentId}`}>
        <div className="bg-[#040D18] p-4">
          <LoadError message={error || 'Tournament Not Found'} onRetry={() => { setLoading(true); fetchDealers(); }}>
            <SatinButton variant="secondary" onClick={() => returnToPreviousPage(router, `/commander/td/${tournamentId}`)}
              className="min-h-[44px] px-6 py-3 text-[#F2F7FF] rounded-lg text-base font-medium">
              Back
            </SatinButton>
          </LoadError>
        </div>
      </CommanderLayout>
    );
  }

  const tables = data.tables || [];
  const limit = data.down_time_limit_minutes || 30;
  const manned = tables.filter(t => t.current_dealer).length;
  const breakTableMinutes = Number(data?.break_table_minutes) || 30;
  const overLimit = data.alerts?.over_limit || [];

  return (
    <CommanderLayout title="Commander - Dealer Rotation" backHref={`/commander/td/${tournamentId}`}>
      <SEOHead
        title="Commander - Dealer Rotation"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />

      <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] pb-24 font-sans">

        {/* ===== HEADER ===== */}
        <PageBar
          title="Dealer Rotation"
          summary="Which Dealer Is On Which Table And For How Long. Configure Your Push Interval, Send Dealers On Break, Mark Dead Spread Tables, Or Push Every Dealer Up One Table In One Tap."
          status={`${manned.toLocaleString()} Of ${tables.length.toLocaleString()} Table${tables.length === 1 ? '' : 's'} Manned, Push Every ${limit.toLocaleString()} Minutes`}
          className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
        >
          <button onClick={() => fetchDealers()} className="w-11 h-11 rounded-lg flex items-center justify-center active:bg-[#132A42] ml-auto" title="Refresh" aria-label="Refresh">
            <RefreshCw className="w-5 h-5 text-[#BDD0E2]" />
          </button>
        </PageBar>

        {/* ===== BREAK-SYNCED DEALER PUSH BANNER & TOKE POOL READOUT ===== */}
        {(nextBreakSync || tokePoolSummary.totalTokePool > 0 || tokePoolSummary.dealerBonusEnabled) && (
          <div className="px-4 pt-3 space-y-2.5">
            {nextBreakSync && (
              <div className={`rounded-xl border px-3.5 py-2.5 flex items-center justify-between gap-2 flex-wrap ${
                nextBreakSync.minutesUntil <= 10 || nextBreakSync.isColorUp
                  ? 'bg-[#EF4444]/10 border-[#EF4444]/40'
                  : 'bg-[#0D192E] border-[#1E3A5F]'
              }`}>
                <div className="flex items-center gap-2 min-w-0">
                  <Coffee className={`w-4 h-4 flex-shrink-0 ${nextBreakSync.minutesUntil <= 10 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`} />
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-white uppercase tracking-wider">
                      Break-Synced Dealer Push · {nextBreakSync.label}
                    </p>
                    <p className="text-xs text-[#A9BDD1]">
                      {nextBreakSync.isColorUp
                        ? `Hold Dealer Pushes During Chip Race (${nextBreakSync.colorUpDenom ? `Coloring Up ${nextBreakSync.colorUpDenom}s` : 'Color-Up Break'}).`
                        : 'Sync Next Rotation Push With Scheduled Break Window.'}
                    </p>
                  </div>
                </div>
                <span className={`px-2.5 py-1 rounded text-xs font-bold font-mono flex-shrink-0 ${
                  nextBreakSync.minutesUntil <= 10 ? 'bg-[#EF4444]/20 text-[#EF4444]' : 'bg-[#0D192E] text-[#F2F7FF]'
                }`}>
                  {nextBreakSync.minutesUntil === 0 ? 'Break Now' : `In ${nextBreakSync.minutesUntil} Min`}
                </span>
              </div>
            )}

            <div className="bg-[#0A1829] rounded-xl border border-[#1E3A5F] px-3.5 py-2.5 flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-2">
                <DollarSign className="w-4 h-4 text-[#F2F7FF]" />
                <div>
                  <p className="text-xs font-bold text-white uppercase tracking-wider">Tournament Dealer Bonus &amp; Toke Pool</p>
                  <p className="text-xs text-[#9FB3C8]">
                    Staff Pool ({tokePoolSummary.staffPct}%): {formatTournamentCurrency(tokePoolSummary.staffPoolAmount, tokePoolSummary.currency)}
                    {tokePoolSummary.dealerBonusEnabled
                      ? ` · Dealer Bonus (${formatTournamentCurrency(tokePoolSummary.bonusCost, tokePoolSummary.currency)}): ${formatTournamentCurrency(tokePoolSummary.dealerBonusAmount, tokePoolSummary.currency)}`
                      : ''}
                  </p>
                </div>
              </div>
              <span className="px-2.5 py-1 rounded bg-[#1054AE]/20 border border-[#1054AE]/40 text-sm font-bold text-[#F2F7FF] font-mono">
                {formatTournamentCurrency(tokePoolSummary.totalTokePool, tokePoolSummary.currency)}
              </span>
            </div>
          </div>
        )}

        {/* ===== BREAK BANNER ===== */}
        {data.alerts?.on_break && (
          <div className="mx-4 mt-3 rounded-xl border border-[#1054AE]/40 bg-[#1054AE]/10 px-3 py-2 flex items-center gap-2">
            <Coffee className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
            <p className="text-xs text-[#F2F7FF] font-medium">
              The Clock Is On Break. Pushing Is Held Back Until You Confirm.
            </p>
          </div>
        )}

        {/* ===== OVER LIMIT ALERT ===== */}
        {overLimit.length > 0 && (
          <div className="mx-4 mt-3 rounded-xl border border-[#EF4444]/40 bg-[#EF4444]/10 p-3">
            <div className="flex items-center gap-2 mb-1">
              <Clock className="w-4 h-4 text-[#EF4444]" />
              <p className="text-sm font-semibold text-[#EF4444]">
                {overLimit.length.toLocaleString()} Dealer{overLimit.length === 1 ? '' : 's'} Over {limit.toLocaleString()} Minutes
              </p>
            </div>
            {overLimit.map(o => (
              <p key={`over-${o.table_number}`} className="text-xs text-[#F2F7FF]">
                Table {o.table_number}: {o.dealer_name}, {Number(o.minutes_down || 0).toLocaleString()} Minutes Down
              </p>
            ))}
          </div>
        )}

        {/* ===== CONFIGURABLE PUSH INTERVAL (P1-21) ===== */}
        <div className="px-4 pt-3">
          <div className="bg-[#0A1829] rounded-xl border border-[#445E77] px-3 py-2.5 flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4 text-[#F2F7FF]" />
              <span className="text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider">Push Interval</span>
            </div>
            <div className="flex items-center gap-1.5">
              {PUSH_INTERVALS.map(mins => (
                <SatinButton variant={limit === mins ? 'primary' : 'secondary'}
                  key={mins}
                  onClick={() => push({ action: 'set_interval', downTimeLimitMinutes: mins })}
                  disabled={busy === 'interval'}
                  className={`min-h-[44px] sm:min-h-[36px] px-2.5 rounded-lg text-xs font-bold transition-colors ${limit === mins
                    ? 'text-white'
                    : 'text-[#BDD0E2] active:bg-[#1B3753]'}`}
                >
                  {mins}m
                </SatinButton>
              ))}
            </div>
          </div>
        </div>

        {/* ===== PUSH ALL ===== */}
        <div className="px-4 pt-3">
          <SatinButton variant="primary"
            onClick={() => push({ action: 'push_all' })}
            disabled={busy === 'push_all' || manned === 0}
            className="w-full min-h-[52px] rounded-xl text-white text-base font-semibold flex items-center justify-center gap-2 active:bg-[#0A4AA8] disabled:opacity-50">
            {busy === 'push_all'
              ? <Loader2 className="w-5 h-5 animate-spin" />
              : <ArrowRightLeft className="w-5 h-5" />}
            {busy === 'push_all' ? 'Pushing...' : 'Push Every Dealer Up One Table'}
          </SatinButton>
          {manned === 0 && (
            <p className="text-xs text-[#BDD0E2] mt-2">
              No Dealers Are Down On This Tournament Yet. Bring One In From A Table Below.
            </p>
          )}
        </div>

        {/* ===== WAVE 4: AUTOMATED STRING ROTATION & DOWN-WEIGHTED TOKE SETTLEMENT ===== */}
        <div className="px-4 pt-3">
          <Wave4TdOperationsPanels
            mode="dealers"
            tournamentId={tournamentId}
            tables={tables}
            availableDealers={data.available_dealers}
            onBreakDealers={data.on_break_dealers}
            defaultTokePool={tokePoolSummary.totalTokePool}
            rotationMinutes={limit}
            onRefresh={async () => { await fetchDealers(); broadcastChange('dealers'); }}
            onToast={setToast}
          />
        </div>

        {/* ===== TABLES ===== */}
        <div className="px-4 pt-3 space-y-2">
          <DealerStrings groups={dealerStrings(tables)} />
          {tables.length === 0 && (
            <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4">
              <p className="text-sm text-[#BDD0E2]">
                No Tables Are Assigned To This Tournament. Assign Tables From The Control Center First.
              </p>
            </div>
          )}

          {tables.map(t => {
            const d = t.current_dealer;
            const over = !!d?.over_limit;
            const isBusy = busy === `table-${t.table_number}`;
            return (
              <div key={t.table_id}
                className={`bg-[#0A1829] rounded-xl border p-3 ${over ? 'border-[#EF4444]/50' : 'border-[#445E77]'}`}>
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-white">
                      Table {t.table_number}
                    </p>
                    <SatinChip
                      selected={Boolean(t.is_break_table)}
                      data-testid={`td-break-table-toggle-${t.table_number}`}
                      disabled={Boolean(busy)}
                      onClick={() => toggleBreakTable(t)}
                      title={t.is_break_table
                        ? `The Dealer Pushed Out Of This Table Goes On Break For ${breakTableMinutes} Minutes. Tap To Turn Off.`
                        : `Make This A Dealer Break Table: The Dealer Pushed Out Goes On Break For ${breakTableMinutes} Minutes.`}
                      className="my-1 min-h-11 px-3 text-xs font-bold inline-flex items-center gap-1.5"
                    >
                      <Coffee className="w-3.5 h-3.5 shrink-0" />
                      {t.is_break_table ? `Dealer Break Table · ${breakTableMinutes}m` : 'Make Dealer Break Table'}
                    </SatinChip>
                    {d ? (
                      <>
                        <p className="text-sm text-[#F2F7FF] truncate">{d.dealer_name}</p>
                        <p className={`text-xs font-medium ${over ? 'text-[#EF4444]' : 'text-[#BDD0E2]'}`}>
                          {Number(d.minutes_down || 0).toLocaleString()} Minute{d.minutes_down === 1 ? '' : 's'} Down
                          {over ? ', Push Overdue' : ''}
                        </p>
                      </>
                    ) : (
                      <p className="text-xs text-[#F2F7FF] font-medium">No Dealer Down (Dead Spread)</p>
                    )}
                  </div>

                  <div className="flex flex-col items-end gap-1 flex-shrink-0">
                    {t.next_dealer ? (
                      <span className="text-xs text-[#BDD0E2] text-right">
                        Next: {t.next_dealer.dealer_name}
                        <br />
                        From Table {t.next_dealer.from_table_number}
                      </span>
                    ) : (
                      <span className="text-xs text-[#BDD0E2]">{t.from_relief ? 'Next: Relief' : 'Next: Nobody'}</span>
                    )}
                  </div>
                </div>

                <div className="flex gap-2 mt-3">
                  <SatinButton variant="secondary"
                    onClick={() => push({ action: 'push_table', tableNumber: t.table_number })}
                    disabled={isBusy || !t.next_dealer}
                    className="flex-1 min-h-[44px] rounded-lg text-[#F2F7FF] text-sm font-medium flex items-center justify-center gap-2 active:bg-[#1B3753] disabled:opacity-40">
                    {isBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <ArrowRightLeft className="w-4 h-4" />}
                    Push This Table
                  </SatinButton>
                  <SatinButton variant="primary"
                    onClick={() => setAssignTable(assignTable === t.table_number ? null : t.table_number)}
                    className="flex-1 min-h-[44px] rounded-lg border border-[#1054AE]/30 text-[#F2F7FF] text-sm font-medium flex items-center justify-center gap-2 active:bg-[#0C55C0]/20">
                    <UserPlus className="w-4 h-4" />
                    Bring A Dealer In
                  </SatinButton>
                </div>

                {/* P1-21: Relief Break & Dead Spread Actions */}
                {d && (
                  <div className="flex gap-2 mt-2">
                    <SatinButton variant="primary"
                      onClick={() => push({ action: 'send_on_break', tableNumber: t.table_number })}
                      disabled={isBusy}
                      className="flex-1 min-h-[44px] sm:min-h-[40px] rounded-lg border border-[#1054AE]/30 text-[#F2F7FF] text-xs font-semibold flex items-center justify-center gap-1.5 active:bg-[#1054AE]/20 disabled:opacity-40"
                    >
                      <Coffee className="w-3.5 h-3.5" /> Send On Break
                    </SatinButton>
                    <SatinButton variant="secondary"
                      onClick={() => push({ action: 'clear_table', tableNumber: t.table_number })}
                      disabled={isBusy}
                      className="flex-1 min-h-[44px] sm:min-h-[40px] rounded-lg border border-[#445E77] text-[#BDD0E2] text-xs font-semibold flex items-center justify-center gap-1.5 active:bg-[#1B3753] disabled:opacity-40"
                    >
                      <PauseCircle className="w-3.5 h-3.5" /> Dead Spread
                    </SatinButton>
                  </div>
                )}

                {assignTable === t.table_number && (
                  <div className="mt-2 border-t border-[#445E77] pt-2 space-y-1 max-h-56 overflow-y-auto">
                    {[...(data.available_dealers || []), ...(data.on_break_dealers || [])].length === 0 ? (
                      <p className="text-xs text-[#BDD0E2]">Every Active Dealer Is Already Down On A Table.</p>
                    ) : (
                      <>
                        {(data.available_dealers || []).map(dealer => (
                          <SatinButton variant="secondary" key={dealer.id}
                            onClick={() => push({ action: 'push_table', tableNumber: t.table_number, dealerId: dealer.id })}
                            className="w-full min-h-[44px] px-3 rounded-lg text-left text-sm text-[#F2F7FF] flex items-center justify-between active:bg-[#1B3753]">
                            <span className="truncate">{dealer.name}</span>
                            <span className="text-xs text-[#F2F7FF] flex-shrink-0">Available</span>
                          </SatinButton>
                        ))}
                        {(data.on_break_dealers || []).map(dealer => (
                          <SatinButton variant="secondary" key={dealer.id}
                            onClick={() => push({ action: 'push_table', tableNumber: t.table_number, dealerId: dealer.id })}
                            className="w-full min-h-[44px] px-3 rounded-lg text-left text-sm text-[#F2F7FF] flex items-center justify-between active:bg-[#1B3753]">
                            <span className="truncate">{dealer.name}</span>
                            <span className="text-xs text-[#F2F7FF] flex-shrink-0">
                              On Break {dealer.minutes_on_break != null ? `${Number(dealer.minutes_on_break).toLocaleString()}m` : ''}
                              {dealer.break_ends_at ? ` Of ${breakTableMinutes}m` : ''}
                            </span>
                          </SatinButton>
                        ))}
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* ===== BREAK CONFIRM ===== */}
        {breakConfirm && (
          <SatinDialog
            id="td-dealer-break-confirm"
            open
            onDismiss={() => setBreakConfirm(null)}
            labelledBy="dealer-break-title"
            tone="warning"
            sheetClassName="w-full max-w-md p-4"
          >
            <div className="flex items-center gap-2 mb-2">
              <Coffee className="w-5 h-5 text-[#F2F7FF]" />
              <p id="dealer-break-title" className="text-base font-bold text-white">The Clock Is On Break</p>
            </div>
            <p id="dealer-break-description" className="text-sm text-[#BDD0E2] mb-4">{breakConfirm.message}</p>
            <div className="flex gap-2">
              <SatinButton
                variant="secondary"
                onClick={() => setBreakConfirm(null)}
                className="flex-1 min-h-[44px] rounded-lg text-sm font-semibold"
              >
                Wait
              </SatinButton>
              <SatinButton
                variant="primary"
                onClick={() => push({ ...breakConfirm, force: true })}
                className="flex-1 min-h-[44px] rounded-lg text-sm font-semibold"
              >
                Push Anyway
              </SatinButton>
            </div>
          </SatinDialog>
        )}

        {/* ===== TOAST ===== */}
        {toast && (
          <div className="fixed left-4 right-4 bottom-20 z-50">
            <div className={`rounded-xl px-4 py-3 text-sm font-medium flex items-center gap-2 max-w-lg mx-auto ${toast.type === 'success'
              ? 'bg-[#0C55C0] text-white'
              : 'bg-[#EF4444] text-white'}`}>
              <span className="flex-1">{toast.text}</span>
              <button onClick={() => setToast(null)} aria-label="Dismiss" className="p-1">
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {/* ===== BOTTOM NAV BAR ===== */}
        <nav className="fixed bottom-0 left-0 right-0 bg-[#0A1829] border-t border-[#445E77] z-40">
          <div className="flex items-center justify-around h-16 max-w-2xl mx-auto">
            {NAV_ITEMS.map(item => {
              const Icon = item.icon;
              return (
                <button key={item.key} onClick={() => navigateTo(item.path)}
                  className="flex flex-col items-center justify-center gap-0.5 w-16 h-14 rounded-lg text-[#BDD0E2] active:text-[#F2F7FF]">
                  <Icon className="w-5 h-5" />
                  <span className="text-xs font-medium">{item.label}</span>
                </button>
              );
            })}
          </div>
        </nav>
      </div>
    </CommanderLayout>
  );
}
