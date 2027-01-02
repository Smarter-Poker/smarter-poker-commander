/**
 * Live Seat-to-Waitlist Bridge Modal + Cash Table Balance Strip + Lazy Tables Ops Deck
 *
 * Exports:
 *  - default `SeatWaitlistBridgeModal`: opens from an open seat on Floor Map or
 *    "Fill Open Seat" on Tables; lists matching waitlist players with 44px+ one-tap
 *    "Call Player" and "Seat Here" actions using live waitlist endpoints.
 *  - `computeCashImbalanceRecommendations`: pure helper using `tableBalanceAdvisor.js`
 *    to flag same-stakes non-must-move cash table imbalance (`maxPlayers - minPlayers >= 2`).
 *  - `CashTableBalanceStrip`: concise one-tap "Balance Table X -> Table Y" strip.
 *  - `TablesWave3OpsDeck`: single lazy-loaded operational strip for /commander/tables
 *    hosting Pit Zone filter pills, Cash Table Balance strip, Open-From-Waitlist links,
 *    Pit Boss Wallboard / Audit Log / Pit Sheet / Quick Jump triggers, and background
 *    offline Pit Sheet snapshot persistence (keeping /commander/tables first-load JS lean!).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import {
  PhoneCall,
  UserPlus,
  Loader2,
  X,
  RefreshCw,
  Scale,
  ArrowRight,
  AlertTriangle,
  Users,
  Monitor,
  Printer,
  ShieldCheck,
  Search,
  Play,
  Layers,
} from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { apiData, apiError, apiFailed, asArray, readJson } from '../../../lib/commander/apiShape';
import { computeCashBalancePlan } from '../../../lib/commander/tableBalanceAdvisor';
import { openTableSuggestions } from '../../../lib/commander/waitlistSuggestions';
import {
  buildPitSheetSnapshot,
  savePitSheetSnapshot,
  loadPitSheetSnapshot,
  openPrintablePitSheet,
} from '../../../lib/commander/pitSheetSnapshot';
import {
  useFloorWriteRecovery,
  FloorWriteRecoveryBanner,
  isNetworkInterruptionError,
} from '../../../lib/commander/floorReconnectRecovery';
import { SatinButton, SatinChip, SatinDialog, SatinPanel } from '../shared/Satin';

const LazyFloorAuditPanel = dynamic(() => import('../floor/FloorAuditPanel'), { ssr: false });
const LazyFloorQuickJumpBar = dynamic(() => import('../floor/FloorQuickJumpBar'), { ssr: false });
const LazyFloorTvRemoteDrawer = dynamic(() => import('../floor/FloorTvRemoteDrawer'), { ssr: false });
const LazyFloorQrSpotlightBar = dynamic(() => import('./FloorQrSpotlightBar'), { ssr: false });

function normGame(val) {
  return String(val || '').trim().toUpperCase();
}

function normStakes(val) {
  return String(val || '').replace(/\$/g, '').replace(/\s+/g, '').toLowerCase();
}

/**
 * Pure helper computing same-stakes non-must-move cash table imbalance
 * (`maxPlayers - minPlayers >= 2`) using `computeCashBalancePlan` from
 * `src/lib/commander/tableBalanceAdvisor.js`.
 */
export function computeCashImbalanceRecommendations({ tables = [], games = [], sessions = {} } = {}) {
  const tableList = Array.isArray(tables) ? tables : [];
  const tableById = new Map(tableList.filter((t) => t?.id != null).map((t) => [String(t.id), t]));
  const gameList = Array.isArray(games) ? games : [];

  // Filter strictly to non-must-move active cash games
  const nonMustMoveCashGames = gameList.filter((g) => {
    if (!g || typeof g !== 'object') return false;
    if (g.is_must_move) return false;
    const status = String(g.status || 'running').toLowerCase();
    if (!['running', 'active', 'waiting'].includes(status)) return false;
    const tbl = g.table_id != null ? tableById.get(String(g.table_id)) : null;
    const mode = String(tbl?.mode || tbl?.table_purpose || 'cash').toLowerCase();
    if (mode === 'tournament') return false;
    return true;
  });

  if (nonMustMoveCashGames.length < 2) return [];

  // Flatten sessions map + table.seats into the seats array shape expected by tableBalanceAdvisor
  const seats = [];
  const seenSeatKey = new Set();
  if (sessions && typeof sessions === 'object') {
    for (const [rawNum, list] of Object.entries(sessions)) {
      const tNum = Number(rawNum);
      if (!Number.isInteger(tNum) || tNum <= 0 || !Array.isArray(list)) continue;
      for (const s of list) {
        const seatNum = Number(s?.seat_number);
        if (!Number.isInteger(seatNum) || seatNum <= 0) continue;
        const k = `${tNum}:${seatNum}`;
        if (seenSeatKey.has(k)) continue;
        seenSeatKey.add(k);
        seats.push({
          table_number: tNum,
          seat_number: seatNum,
          player_name: s?.player_name || 'Player',
          status: 'occupied',
          seated_at: s?.started_at || s?.seated_at || null,
        });
      }
    }
  }
  for (const t of tableList) {
    const tNum = Number(t?.table_number ?? t?.number);
    if (!Number.isInteger(tNum) || tNum <= 0 || !Array.isArray(t?.seats)) continue;
    for (const s of t.seats) {
      if (String(s?.status || '').toLowerCase() !== 'occupied') continue;
      const seatNum = Number(s?.seat_number);
      if (!Number.isInteger(seatNum) || seatNum <= 0) continue;
      const k = `${tNum}:${seatNum}`;
      if (seenSeatKey.has(k)) continue;
      seenSeatKey.add(k);
      seats.push({
        table_number: tNum,
        seat_number: seatNum,
        player_name: s?.player_name || 'Player',
        status: 'occupied',
        seated_at: s?.seated_at || null,
      });
    }
  }

  const plan = computeCashBalancePlan({
    tables: tableList,
    games: nonMustMoveCashGames,
    seats,
  });

  const summaryByTable = new Map(asArray(plan?.table_summaries).map((s) => [Number(s.table_number), s]));

  return asArray(plan?.recommendations)
    .filter((rec) => rec?.type === 'cash_balance')
    .map((rec) => {
      const donor = summaryByTable.get(Number(rec.from_table));
      const receiver = summaryByTable.get(Number(rec.to_table));
      const donorCount = donor?.player_count ?? null;
      const receiverCount = receiver?.player_count ?? null;
      const spread = donorCount !== null && receiverCount !== null ? donorCount - receiverCount : plan.spread || 2;
      return {
        ...rec,
        donor_count: donorCount,
        receiver_count: receiverCount,
        spread,
      };
    });
}

export function CashTableBalanceStrip({
  tables = [],
  games = [],
  sessions = {},
  onBalanceNavigate,
  className = '',
}) {
  const router = useRouter();
  const recommendations = useMemo(
    () => computeCashImbalanceRecommendations({ tables, games, sessions }),
    [tables, games, sessions],
  );

  if (recommendations.length === 0) return null;

  const handleBalanceClick = (rec) => {
    const href = `/commander/must-move?tab=changes&from_table=${encodeURIComponent(rec.from_table)}&to_table=${encodeURIComponent(rec.to_table)}`;
    if (typeof onBalanceNavigate === 'function') {
      onBalanceNavigate(rec, href);
      return;
    }
    router.push(href).catch(() => {});
  };

  return (
    <SatinPanel
      as="section"
      depth="inset"
      aria-label="Cash Table Balance Advisor"
      data-cash-balance-strip=""
      className={`mb-4 rounded-xl border border-[#1054AE]/60 p-3.5 space-y-2.5 ${className}`.trim()}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Scale size={16} color="#F2F7FF" aria-hidden="true" />
          <h3 className="text-sm font-bold text-white m-0">
            Cash Table Imbalance Detected ({recommendations.length})
          </h3>
        </div>
        <span className="text-xs font-semibold text-[#F2F7FF]">Same-Stakes Non-Must-Move Tables</span>
      </div>
      <div className="space-y-2">
        {recommendations.map((rec) => (
          <div
            key={`${rec.from_table}-${rec.to_table}-${rec.game_label}`}
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#2A4560] bg-[#040D18] px-3 py-2"
          >
            <div className="min-w-0">
              <p className="text-xs font-bold text-white">
                {rec.game_label}: Table {rec.from_table} ({rec.donor_count ?? '?'}) -&gt; Table {rec.to_table} ({rec.receiver_count ?? '?'})
              </p>
              <p className="text-[11px] text-[#BDD0E2]">
                Suggested Seat: Table {rec.to_table} Seat {rec.to_seat} · Spread {rec.spread} Players
              </p>
            </div>
            <SatinButton
              variant="primary"
              onClick={() => handleBalanceClick(rec)}
              style={{ minHeight: 44, padding: '0 14px', gap: 6, fontSize: 12, fontWeight: 700 }}
            >
              <span>Balance Table {rec.from_table} -&gt; Table {rec.to_table}</span>
              <ArrowRight size={14} aria-hidden="true" />
            </SatinButton>
          </div>
        ))}
      </div>
    </SatinPanel>
  );
}

/**
 * Lazy-loaded single operational strip for /commander/tables so First-Load JS
 * stays comfortably under its CI budget.
 */
export function TablesWave3OpsDeck({
  venueId,
  venueName = '',
  tables = [],
  games = [],
  sessions = {},
  dealerMap = {},
  floorCallMap = {},
  activeZoneId = 'all',
  selectedTableId = null,
  seatDrawerOpen = false,
  onSelectTable,
  onZoneChange,
  onZonesLoaded,
  onRefreshTables,
  onRetryAction,
  recoveryRef,
  pitSheetRef,
  opsToolsRef,
  waitlistBridge,
  onCloseWaitlistBridge,
  onActionSuccess,
  onActionError,
  onToast,
}) {
  const router = useRouter();
  const [zones, setZones] = useState([]);
  const [waitlist, setWaitlist] = useState([]);
  const [showAuditPanel, setShowAuditPanel] = useState(false);
  const [showQuickJump, setShowQuickJump] = useState(false);
  const [showTvRemote, setShowTvRemote] = useState(false);

  const writeRecovery = useFloorWriteRecovery({
    onReconcile: async () => {
      if (typeof onRefreshTables === 'function') await onRefreshTables();
      return { confirmed: false, message: 'Tables Refreshed - Verify Table State Or Tap Retry Action' };
    },
  });

  useEffect(() => {
    if (!recoveryRef) return undefined;
    recoveryRef.current = {
      recordIfNetworkError: (err, input) => {
        if (!isNetworkInterruptionError(err)) return false;
        writeRecovery.recordInterrupted(input);
        return true;
      },
      recordInterrupted: writeRecovery.recordInterrupted,
    };
    return () => { recoveryRef.current = null; };
  }, [recoveryRef, writeRecovery]);

  const fetchOpsMetadata = useCallback(async (signal) => {
    if (!venueId) return;
    const opts = signal ? { signal } : {};
    const [presetsRes, wlRes] = await Promise.all([
      commanderFetch(`/api/commander/floor/presets?kind=map_annotations&venue_id=${venueId}`, opts)
        .then((r) => r.json().catch(() => null))
        .catch(() => null),
      commanderFetch(`/api/commander/waitlist?venue_id=${venueId}`, opts)
        .then((r) => r.json().catch(() => null))
        .catch(() => null),
    ]);
    if (signal?.aborted) return;
    if (presetsRes?.success) {
      const nextZones = asArray(apiData(presetsRes)?.floor_map_annotations?.zones);
      setZones(nextZones);
      onZonesLoaded?.(nextZones);
    }
    if (wlRes?.success) {
      const data = apiData(wlRes);
      setWaitlist(Array.isArray(data) ? data : asArray(data?.entries || data?.waitlist));
    }
  }, [venueId, onZonesLoaded]);

  useEffect(() => {
    if (!venueId) return undefined;
    const ctrl = new AbortController();
    fetchOpsMetadata(ctrl.signal);
    const iv = setInterval(() => fetchOpsMetadata(), 30000);
    return () => {
      ctrl.abort();
      clearInterval(iv);
    };
  }, [venueId, fetchOpsMetadata]);

  // Persist bounded offline Pit Sheet snapshot whenever fresh room state arrives
  useEffect(() => {
    if (!venueId || !Array.isArray(tables) || tables.length === 0) return;
    const snap = buildPitSheetSnapshot({
      venueId,
      venueName,
      tables,
      games,
      sessions,
      dealerMap,
      floorCalls: floorCallMap,
      waitlist,
    });
    savePitSheetSnapshot(venueId, snap);
  }, [venueId, venueName, tables, games, sessions, dealerMap, floorCallMap, waitlist]);

  const handlePrintPitSheet = useCallback(() => {
    const liveSnap = Array.isArray(tables) && tables.length > 0
      ? buildPitSheetSnapshot({
          venueId,
          venueName,
          tables,
          games,
          sessions,
          dealerMap,
          floorCalls: floorCallMap,
          waitlist,
        })
      : loadPitSheetSnapshot(venueId);
    if (!liveSnap) {
      onToast?.({ type: 'error', text: 'No Pit Sheet Snapshot Available Yet' });
      return;
    }
    openPrintablePitSheet(liveSnap, {
      venueName,
      offline: typeof navigator !== 'undefined' && navigator.onLine === false,
    });
  }, [venueId, venueName, tables, games, sessions, dealerMap, floorCallMap, waitlist, onToast]);

  const printPitSheetRef = useRef(handlePrintPitSheet);
  printPitSheetRef.current = handlePrintPitSheet;
  const handledAuditRef = useRef(false);
  const handledPitSheetRef = useRef(false);

  useEffect(() => {
    if (!pitSheetRef) return undefined;
    pitSheetRef.current = handlePrintPitSheet;
    return () => { pitSheetRef.current = null; };
  }, [pitSheetRef, handlePrintPitSheet]);

  useEffect(() => {
    if (!opsToolsRef) return undefined;
    opsToolsRef.current = {
      openQuickJump: () => setShowQuickJump(true),
      openAuditLog: () => setShowAuditPanel(true),
      printPitSheet: handlePrintPitSheet,
      openWallboard: () => router.push('/commander/displays/floor-wallboard?preview=1').catch(() => {}),
      openTvRemote: () => setShowTvRemote(true),
    };
    return () => { opsToolsRef.current = null; };
  }, [opsToolsRef, handlePrintPitSheet, router]);

  useEffect(() => {
    if (!router.isReady) return;
    if (router.query?.audit === '1') {
      if (!handledAuditRef.current) {
        handledAuditRef.current = true;
        setShowAuditPanel(true);
      }
    } else {
      handledAuditRef.current = false;
    }
    if (router.query?.pitSheet === '1' && venueId) {
      if (!handledPitSheetRef.current) {
        handledPitSheetRef.current = true;
        printPitSheetRef.current?.();
      }
    } else if (router.query?.pitSheet !== '1') {
      handledPitSheetRef.current = false;
    }
  }, [router.isReady, router.query?.audit, router.query?.pitSheet, venueId]);

  const demandSuggestions = useMemo(
    () => openTableSuggestions({ waitlist, games }),
    [waitlist, games],
  );

  return (
    <div className="space-y-3 mb-4">
      <FloorWriteRecoveryBanner
        state={writeRecovery.state}
        onRetry={(st) => {
          writeRecovery.clear();
          if (typeof onRetryAction === 'function') onRetryAction(st);
          else if (typeof onRefreshTables === 'function') onRefreshTables();
        }}
        onDismiss={writeRecovery.dismiss}
      />

      {/* Pit Zone Filter Pills (Pit Tools menu in header owns Quick Jump, Audit Log, Pit Sheet, Wallboard) */}
      {zones.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter Tables By Pit Zone">
          <Layers size={14} color="#F2F7FF" aria-hidden="true" />
          <SatinChip
            selected={activeZoneId === 'all'}
            onClick={() => onZoneChange?.('all')}
            style={{ minHeight: 44, padding: '0 12px', fontSize: 12, fontWeight: 700 }}
          >
            All Zones
          </SatinChip>
          {zones.map((z) => (
            <SatinChip
              key={z.id}
              selected={activeZoneId === z.id}
              onClick={() => onZoneChange?.(z.id)}
              style={{ minHeight: 44, padding: '0 12px', fontSize: 12, fontWeight: 700 }}
            >
              {z.name}
            </SatinChip>
          ))}
        </div>
      )}

      {/* One-Tap Open Game From Waitlist Suggestions */}
      {demandSuggestions.length > 0 && (
        <SatinPanel
          as="section"
          depth="inset"
          aria-label="Open Game From Waitlist"
          className="rounded-xl border border-[#1054AE]/50 p-3 space-y-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
              Open Game From Waitlist &amp; Auto-Notify
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            {demandSuggestions.map((row) => (
              <SatinButton
                key={row.key}
                variant="primary"
                onClick={() => {
                  const qs = new URLSearchParams({
                    game_type: String(row.game_type || ''),
                    stakes: String(row.stakes || ''),
                    from_waitlist: '1',
                  });
                  router.push(`/commander/open-game?${qs.toString()}`).catch(() => {});
                }}
                style={{ minHeight: 44, padding: '0 12px', gap: 6, fontSize: 12, fontWeight: 700 }}
              >
                <Play size={13} aria-hidden="true" />
                Open {String(row.game_type || '').toUpperCase()} {row.stakes} From Waitlist
              </SatinButton>
            ))}
          </div>
        </SatinPanel>
      )}

      {/* Cash Table Imbalance Strip */}
      <CashTableBalanceStrip tables={tables} games={games} sessions={sessions} />

      {/* Floor QR & Dealer Badge Spotlight (zero First-Load JS impact on /commander/tables) */}
      {Boolean(venueId) && (
        <LazyFloorQrSpotlightBar
          venueId={venueId}
          tables={tables}
          sessions={sessions}
          waitlist={waitlist}
          selectedTableId={selectedTableId}
          disabled={Boolean(seatDrawerOpen || waitlistBridge)}
          onSelectTable={(idOrObj) => {
            const nextId = typeof idOrObj === 'object' ? idOrObj?.id : idOrObj;
            if (nextId) onSelectTable?.(nextId);
          }}
          onRefreshTables={onRefreshTables}
          onToast={onToast}
        />
      )}

      {/* Live Seat-To-Waitlist Bridge Modal */}
      {Boolean(waitlistBridge && venueId) && (
        <SeatWaitlistBridgeModal
          open={true}
          venueId={venueId}
          table={waitlistBridge.table}
          game={waitlistBridge.game}
          seatNumber={waitlistBridge.seatNumber}
          openSeatNumbers={waitlistBridge.openSeatNumbers}
          onClose={onCloseWaitlistBridge}
          onSuccess={onActionSuccess}
          onError={onActionError}
        />
      )}

      {/* Lazy-Loaded Room-Wide Floor Audit Trail Modal */}
      {Boolean(showAuditPanel && venueId) && (
        <LazyFloorAuditPanel
          open={true}
          venueId={venueId}
          onClose={() => setShowAuditPanel(false)}
        />
      )}

      {/* Lazy-Loaded Quick Floor Jump Bar (Cmd+K / Ctrl+K) */}
      <LazyFloorQuickJumpBar
        open={showQuickJump}
        onOpenChange={setShowQuickJump}
        tables={tables}
        disableSlashShortcut={true}
        onPrintPitSheet={handlePrintPitSheet}
        onOpenAuditLog={() => setShowAuditPanel(true)}
      />

      {/* Lazy-Loaded Floor TV Remote Drawer */}
      {Boolean(showTvRemote && venueId) && (
        <LazyFloorTvRemoteDrawer tables={tables}
          open={true}
          venueId={venueId}
          onClose={() => setShowTvRemote(false)}
        />
      )}
    </div>
  );
}

export default function SeatWaitlistBridgeModal({
  open = true,
  venueId = null,
  table = null,
  game = null,
  seatNumber = null,
  openSeatNumbers = [],
  onClose,
  onSuccess,
  onError,
}) {
  const [waitlist, setWaitlist] = useState([]);
  const [loading, setLoading] = useState(false);
  const [loadErr, setLoadErr] = useState('');
  const [busyId, setBusyId] = useState(null);
  const [showAllStakes, setShowAllStakes] = useState(false);
  const [chosenSeat, setChosenSeat] = useState(seatNumber || openSeatNumbers[0] || 1);

  const tableNum = table?.table_number ?? table?.number ?? null;
  const gameType = normGame(game?.game_type || table?.game_type || 'NLH');
  const stakes = String(game?.stakes || table?.stakes || '').trim();

  useEffect(() => {
    const nextSeat = seatNumber || openSeatNumbers[0] || 1;
    setChosenSeat(nextSeat);
  }, [seatNumber, openSeatNumbers]);

  const fetchWaitlist = useCallback(async (signal) => {
    if (!open || !venueId) return;
    setLoading(true);
    setLoadErr('');
    try {
      const res = await commanderFetch(`/api/commander/waitlist?venue_id=${venueId}`, signal ? { signal } : {});
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setLoadErr(apiError(res, json, 'Waitlist'));
        setWaitlist([]);
        return;
      }
      const d = apiData(json);
      const list = Array.isArray(d) ? d : asArray(d?.entries || d?.waitlist);
      setWaitlist(list.filter((w) => ['waiting', 'called'].includes(String(w?.status || '').toLowerCase())));
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setLoadErr('Could Not Load Waitlist Players');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [open, venueId]);

  useEffect(() => {
    if (!open || !venueId) return undefined;
    const ctrl = new AbortController();
    fetchWaitlist(ctrl.signal);
    return () => ctrl.abort();
  }, [open, venueId, fetchWaitlist]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const writeRecovery = useFloorWriteRecovery({
    onReconcile: async () => {
      await fetchWaitlist();
      return { confirmed: false, message: 'Waitlist Refreshed - Confirm Player Status Before Retrying' };
    },
  });

  const matchingPlayers = useMemo(() => {
    const targetCode = normGame(gameType);
    const targetStakes = normStakes(stakes);
    return waitlist
      .filter((w) => {
        if (normGame(w.game_type) !== targetCode) return false;
        if (!showAllStakes && targetStakes) {
          return normStakes(w.stakes) === targetStakes;
        }
        return true;
      })
      .sort((a, b) => {
        const calledDiff = (a.status === 'called' ? 0 : 1) - (b.status === 'called' ? 0 : 1);
        if (calledDiff !== 0) return calledDiff;
        const posA = Number(a.position) || 9999;
        const posB = Number(b.position) || 9999;
        if (posA !== posB) return posA - posB;
        return Date.parse(a.created_at || 0) - Date.parse(b.created_at || 0);
      });
  }, [waitlist, gameType, stakes, showAllStakes]);

  const handleCallPlayer = async (entry) => {
    if (!entry?.id || busyId) return;
    setBusyId(`call:${entry.id}`);
    try {
      const res = await commanderFetch(`/api/commander/waitlist/${encodeURIComponent(entry.id)}/call`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          table_number: tableNum,
          ...(entry.status === 'waiting' ? { expected_status: 'waiting' } : {}),
        }),
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        if (isNetworkInterruptionError({ status: res.status })) {
          writeRecovery.recordInterrupted({
            actionLabel: `Call ${entry.player_name || 'Player'}`,
            operationKey: `call:${entry.id}:${tableNum}`,
            meta: { kind: 'call', entry },
          });
          return;
        }
        onError?.(apiError(res, json, 'Call Player'));
        return;
      }
      broadcastChange('waitlist');
      onSuccess?.(`Called ${entry.player_name || 'Player'} For Table ${tableNum} Seat ${chosenSeat}`);
      await fetchWaitlist();
    } catch (err) {
      if (isNetworkInterruptionError(err)) {
        writeRecovery.recordInterrupted({
          actionLabel: `Call ${entry.player_name || 'Player'}`,
          operationKey: `call:${entry.id}:${tableNum}`,
          meta: { kind: 'call', entry },
        });
      } else {
        onError?.('Could Not Call Player From Waitlist');
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleSeatHere = async (entry) => {
    if (!entry?.id || !table?.id || busyId) return;
    setBusyId(`seat:${entry.id}`);
    try {
      const res = await commanderFetch('/api/commander/waitlist/seat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          waitlist_id: entry.id,
          table_number: tableNum,
          table_id: table.id,
          seat_number: Number(chosenSeat),
          clear_other_lists: true,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        if (isNetworkInterruptionError({ status: res.status })) {
          writeRecovery.recordInterrupted({
            actionLabel: `Seat ${entry.player_name || 'Player'}`,
            operationKey: `seat:${entry.id}:${table.id}:${chosenSeat}`,
            meta: { kind: 'seat', entry },
          });
          return;
        }
        onError?.(apiError(res, json, 'Seat Player'));
        return;
      }
      broadcastChange('waitlist');
      broadcastChange('tables');
      broadcastChange('games');
      onSuccess?.(`Seated ${entry.player_name || 'Player'} At Table ${tableNum} Seat ${chosenSeat}`);
      onClose?.();
    } catch (err) {
      if (isNetworkInterruptionError(err)) {
        writeRecovery.recordInterrupted({
          actionLabel: `Seat ${entry.player_name || 'Player'}`,
          operationKey: `seat:${entry.id}:${table.id}:${chosenSeat}`,
          meta: { kind: 'seat', entry },
        });
      } else {
        onError?.('Could Not Seat Player From Waitlist');
      }
    } finally {
      setBusyId(null);
    }
  };

  if (!open || !table) return null;

  const seatChoices = openSeatNumbers.length > 0 ? openSeatNumbers : [chosenSeat];

  return (
    <SatinDialog
      id="seat-waitlist-bridge"
      open
      onDismiss={onClose}
      labelledBy="seat-waitlist-bridge-title"
      className="fixed inset-0 z-50 bg-black/75 flex items-end sm:items-center justify-center p-0 sm:p-4"
      sheetClassName="w-full sm:max-w-xl max-h-[85vh] rounded-t-2xl sm:rounded-2xl border border-[#445E77] flex flex-col overflow-hidden"
      style={{ background: '#0A1829' }}
    >
        {/* Header */}
        <div className="px-4 py-3.5 border-b border-[#2A4560] bg-[#0D192E] flex items-center justify-between gap-2 shrink-0">
          <div className="min-w-0">
            <h2 id="seat-waitlist-bridge-title" className="text-base font-bold text-white truncate">
              Fill Table {tableNum} Seat {chosenSeat}
            </h2>
            <p className="text-xs text-[#F2F7FF]">
              {gameType} {stakes} · {matchingPlayers.length} Matching {matchingPlayers.length === 1 ? 'Player' : 'Players'} On Waitlist
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <SatinButton
              variant="ghost"
              disabled={loading}
              onClick={() => fetchWaitlist()}
              aria-label="Refresh Waitlist"
              style={{ minWidth: 44, minHeight: 44, padding: 0 }}
            >
              <RefreshCw size={16} className={loading ? 'animate-spin' : ''} color="#F2F7FF" aria-hidden="true" />
            </SatinButton>
            <SatinButton
              variant="ghost"
              onClick={onClose}
              aria-label="Close Waitlist Bridge"
              style={{ minWidth: 44, minHeight: 44, padding: 0 }}
            >
              <X size={18} color="#BDD0E2" aria-hidden="true" />
            </SatinButton>
          </div>
        </div>

        {/* Open Seat Selector & Stakes Filter */}
        <div className="px-4 py-2.5 border-b border-[#2A4560] bg-[#040D18] flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Choose Open Seat">
            <span className="text-xs font-semibold text-[#9FB3C8]">Open Seat:</span>
            {seatChoices.map((sNum) => (
              <SatinChip
                key={sNum}
                selected={Number(chosenSeat) === Number(sNum)}
                onClick={() => setChosenSeat(Number(sNum))}
                style={{ minHeight: 44, minWidth: 44, padding: '0 10px', fontSize: 12, fontWeight: 700 }}
              >
                Seat {sNum}
              </SatinChip>
            ))}
          </div>
          <SatinChip
            selected={showAllStakes}
            onClick={() => setShowAllStakes((v) => !v)}
            style={{ minHeight: 44, padding: '0 12px', fontSize: 12, fontWeight: 700 }}
          >
            {showAllStakes ? 'All Stakes' : 'Exact Stakes'}
          </SatinChip>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
          <FloorWriteRecoveryBanner
            state={writeRecovery.state}
            onRetry={(st) => {
              writeRecovery.clear();
              if (st?.meta?.kind === 'call') handleCallPlayer(st.meta.entry);
              else if (st?.meta?.kind === 'seat') handleSeatHere(st.meta.entry);
            }}
            onDismiss={writeRecovery.dismiss}
          />

          {loadErr && (
            <div role="alert" className="rounded-xl border border-[#EF4444]/60 bg-[#2A0A0A] px-3 py-2.5 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#FCA5A5]">
                <AlertTriangle size={15} aria-hidden="true" />
                <span>{loadErr}</span>
              </div>
              <SatinButton variant="danger" onClick={() => fetchWaitlist()} style={{ minHeight: 44, padding: '0 12px', fontSize: 12, fontWeight: 700 }}>
                Retry
              </SatinButton>
            </div>
          )}

          {loading ? (
            <div className="py-10 flex flex-col items-center gap-2 text-[#BDD0E2]">
              <Loader2 size={24} className="animate-spin text-[#F2F7FF]" aria-hidden="true" />
              <span className="text-xs font-semibold">Loading Matching Waitlist...</span>
            </div>
          ) : matchingPlayers.length === 0 ? (
            <div className="py-10 text-center space-y-1">
              <Users size={24} color="#7F97B0" className="mx-auto" aria-hidden="true" />
              <p className="text-sm font-semibold text-[#BDD0E2]">
                No Players Waiting For {gameType} {showAllStakes ? '(Any Stakes)' : stakes}
              </p>
              <p className="text-xs text-[#9FB3C8]">
                Toggle All Stakes Or Add A Player At The Waitlist Desk.
              </p>
            </div>
          ) : (
            matchingPlayers.slice(0, 15).map((entry, idx) => {
              const isCalled = entry.status === 'called';
              const calling = busyId === `call:${entry.id}`;
              const seating = busyId === `seat:${entry.id}`;
              return (
                <SatinPanel
                  key={entry.id || idx}
                  depth="row"
                  className="rounded-xl border border-[#2A4560] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold text-[#F2F7FF]">#{idx + 1}</span>
                      <p className="text-sm font-bold text-white truncate">{entry.player_name || entry.name || 'Player'}</p>
                      {isCalled && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#1054AE]/15 border border-[#1054AE]/60 text-[#F2F7FF]">
                          Called
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-[#9FB3C8]">
                      {normGame(entry.game_type)} {entry.stakes || stakes}
                      {entry.checked_in_at ? ' · Checked In' : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <SatinButton
                      variant="secondary"
                      disabled={Boolean(busyId)}
                      onClick={() => handleCallPlayer(entry)}
                      style={{ minHeight: 44, padding: '0 12px', gap: 6, fontSize: 12, fontWeight: 700, color: '#F2F7FF' }}
                    >
                      {calling ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <PhoneCall size={14} aria-hidden="true" />}
                      {isCalled ? 'Recall Player' : 'Call Player'}
                    </SatinButton>
                    <SatinButton
                      variant="primary"
                      disabled={Boolean(busyId)}
                      onClick={() => handleSeatHere(entry)}
                      style={{ minHeight: 44, padding: '0 12px', gap: 6, fontSize: 12, fontWeight: 700 }}
                    >
                      {seating ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <UserPlus size={14} aria-hidden="true" />}
                      Seat Here
                    </SatinButton>
                  </div>
                </SatinPanel>
              );
            })
          )}
        </div>
    </SatinDialog>
  );
}
