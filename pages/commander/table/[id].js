/**
 * Table Seating View
 * /commander/table/[id]
 *
 * Visual overhead view of a single table using the Club Arena felt skin:
 * - Unwraps { table } API response cleanly and merges live sessions + table seats
 * - Live countdown timers (hydration-safe tick) with Meal Break / Paused / Missed Blinds / Hold indicators
 * - Interactive lazy-loaded SeatActionDrawer on every occupied or empty seat
 * - Direct Waitlist -> Seat assignment and confirmed unseating via session_id
 * - Active dealer puck and name from dealer rotations
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { returnToPreviousPage } from '../../../src/lib/commander/returnToPreviousPage';
import { useRouter } from 'next/router';
import dynamic from 'next/dynamic';
import SEOHead from '../../../src/components/seo/SEOHead';
import CommanderLayout from '../../../src/components/commander/shared/CommanderLayout';
import { useCommanderSync, broadcastChange } from '../../../src/lib/commander/useCommanderSync';
import { RefreshCw, ArrowLeft, ExternalLink, Lock, Users } from 'lucide-react';
import { busEmit } from '../../../src/engine/EventBus';
import { getStaffSession } from '../../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../../src/lib/commander/commanderFetch';
import { apiData, asArray } from '../../../src/lib/commander/apiShape';
import { useConfirmAction } from '../../../src/components/commander/shared/ConfirmModal';
import PageHelp from '../../../src/components/commander/shared/PageHelp';
import InlineStyle from '../../../src/components/commander/shared/InlineStyle';
import useClientNow from '../../../src/hooks/useClientNow';
import useVisibilityPolling from '../../../src/hooks/useVisibilityPolling';
import ClubArenaTableFelt, {
  clubArenaRoomStyle,
  clubArenaDealerPuckStyle,
  seatScale,
  seatClass,
  SEAT_BOX_CLASS,
  SEAT_BOX_STYLE,
} from '../../../src/components/commander/shared/ClubArenaTable';
import { SatinButton } from '../../../src/components/commander/shared/Satin';
import {
  HARDWARE_SCAN_EVENT,
  isMemberCardScan,
  isStaffBadgeScan,
} from '../../../src/lib/commander/hardwareWedge';
import { playScanTone, recordScanTelemetry } from '../../../src/lib/commander/scanFeedback';

const SkeletonDark = dynamic(() => import('../../../src/components/ui/SkeletonDark'), { ssr: false });
const SeatActionDrawer = dynamic(() => import('../../../src/components/commander/tables/SeatActionDrawer'), { ssr: false });

const sp = seatScale(1050);

function computeSeatPositions(maxSeats) {
  const rx = 47;
  const ry = 22;
  const cxE = 50;
  const cyE = 50;
  const STEPS = 360;
  const startAngle = Math.PI / 2;
  const cumArc = [0];
  for (let i = 1; i <= STEPS; i++) {
    const t0 = startAngle + ((i - 1) / STEPS) * 2 * Math.PI;
    const t1 = startAngle + (i / STEPS) * 2 * Math.PI;
    const dx = rx * (Math.cos(t1) - Math.cos(t0));
    const dy = ry * (Math.sin(t1) - Math.sin(t0));
    cumArc.push(cumArc[i - 1] + Math.sqrt(dx * dx + dy * dy));
  }
  const totalArc = cumArc[STEPS];
  const totalSlots = maxSeats + 1;
  const allPos = [];
  for (let p = 0; p < totalSlots; p++) {
    const target = (p / totalSlots) * totalArc;
    let idx = 1;
    while (idx <= STEPS && cumArc[idx] < target) idx++;
    const angle = startAngle + (idx / STEPS) * 2 * Math.PI;
    allPos.push({
      top: `${cyE + ry * Math.sin(angle)}%`,
      left: `${cxE + rx * Math.cos(angle)}%`,
    });
  }
  const dealerPos = allPos[0];
  const seatPositions = allPos.slice(1);
  seatPositions.forEach((p) => {
    const t = parseFloat(p.top);
    if (t < 30) p.top = '30%';
  });
  return { dealerPos, seatPositions };
}

function formatSeconds(sec) {
  if (sec == null || Number.isNaN(sec)) return null;
  const clamped = Math.max(0, Math.floor(sec));
  if (clamped <= 0) return 'EXPIRED';
  const hrs = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = clamped % 60;
  if (hrs > 0) return `${hrs}:${String(mins).padStart(2, '0')}`;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export default function TableSeating() {
  useEffect(() => { busEmit.sessionStart('commander-table-id'); }, []);
  const router = useRouter();
  const { id } = router.query;
  const { requestConfirm, ConfirmDialog } = useConfirmAction();

  const [staff, setStaff] = useState(null);
  const [venueId, setVenueId] = useState(null);
  const [table, setTable] = useState(null);
  const [sessions, setSessions] = useState([]);
  const [waitlist, setWaitlist] = useState([]);
  const [dealerName, setDealerName] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [activeSeatNum, setActiveSeatNum] = useState(null);
  const [toast, setToast] = useState(null);

  const fetchedAtRef = useRef(0);
  const [nowMs] = useClientNow({ asNumber: true, intervalMs: 1000 });

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  // Auth session guard (never return a Promise from useEffect)
  useEffect(() => {
    const storedStaff = getStaffSession();
    if (!storedStaff) {
      router.push('/commander/login').catch((e) => console.warn('[table/[id]] Redirect error:', e?.message || e));
      return;
    }
    try {
      const parsed = JSON.parse(storedStaff);
      if (!parsed.venue_id) {
        router.push('/commander/login').catch((e) => console.warn('[table/[id]] Redirect error:', e?.message || e));
        return;
      }
      setStaff(parsed);
      setVenueId(parsed.venue_id);
    } catch {
      router.push('/commander/login').catch((e) => console.warn('[table/[id]] Redirect error:', e?.message || e));
    }
  }, [router]);

  const fetchData = useCallback(async (signal) => {
    if (!id || !venueId) return;
    const sigOpt = signal instanceof AbortSignal ? { signal } : {};
    try {
      const [tableRes, waitlistRes, rotRes] = await Promise.all([
        commanderFetch(`/api/commander/tables/${id}`, sigOpt)
          .then((r) => r.json().catch(() => ({ success: false })))
          .catch(() => ({ success: false })),
        commanderFetch(`/api/commander/waitlist?venue_id=${venueId}`, sigOpt)
          .then((r) => r.json().catch(() => ({ data: [] })))
          .catch(() => ({ data: [] })),
        commanderFetch(`/api/commander/dealers/rotations?venue_id=${venueId}`, sigOpt)
          .then((r) => r.json().catch(() => ({ data: [] })))
          .catch(() => ({ data: [] })),
      ]);

      // Unwrap { success: true, data: { table } } cleanly
      const tableData = tableRes?.data?.table || (tableRes?.data?.id ? tableRes.data : null);
      if (tableData) {
        setTable(tableData);
        setLoadError(null);
      } else if (tableRes?.success === false) {
        const errMsg = typeof tableRes.error === 'string'
          ? tableRes.error
          : tableRes.error?.message || 'Failed To Load Table';
        setLoadError(errMsg);
      }

      const resolvedTableNum = tableData?.table_number ?? tableData?.number;

      // Active dealer for this table
      const rotData = asArray(apiData(rotRes).rotations);
      const rots = rotData.length > 0 ? rotData : asArray(rotRes?.data);
      const activeRot = rots.find(
        (r) => !r.ended_at && (
          (resolvedTableNum != null && Number(r.table_number) === Number(resolvedTableNum))
          || (tableData?.id && r.table_id === tableData.id)
        )
      );
      setDealerName(activeRot?.dealer_name || activeRot?.commander_dealers?.name || '');

      // Fetch live dealer sessions using resolved table_number
      let sessionsArr = [];
      if (resolvedTableNum != null && venueId) {
        const sessionsRes = await commanderFetch(
          `/api/commander/dealer/sessions?table=${resolvedTableNum}&venue_id=${venueId}`,
          sigOpt
        )
          .then((r) => r.json().catch(() => ({ data: [] })))
          .catch(() => ({ data: [] }));
        sessionsArr = Array.isArray(sessionsRes?.data) ? sessionsRes.data : [];
      }
      fetchedAtRef.current = Date.now();
      setSessions(
        sessionsArr.filter((s) => ['active', 'paused', 'meal_break'].includes(s.session_status || s.status || 'active'))
      );

      const waitlistArr = Array.isArray(waitlistRes?.data)
        ? waitlistRes.data
        : asArray(apiData(waitlistRes).waitlist);
      setWaitlist(waitlistArr.filter((w) => ['waiting', 'called'].includes(w.status)));
    } catch (err) {
      if (err?.name !== 'AbortError') {
        console.warn('[table/[id]] Fetch error:', err);
        setLoadError('Failed To Load Table. Tap To Retry.');
      }
    } finally {
      setLoading(false);
    }
  }, [id, venueId]);

  useEffect(() => {
    if (!router.isReady || !id || !venueId) return;
    const controller = new AbortController();
    fetchData(controller.signal);
    return () => {
      controller.abort();
    };
  }, [router.isReady, id, venueId, fetchData]);

  useVisibilityPolling(() => fetchData(), 30000, { enabled: Boolean(router.isReady && id && venueId) });

  // Real-time sync (wrapped so entity string is never passed as AbortSignal)
  useCommanderSync(venueId, () => fetchData(), { entities: ['tables', 'games', 'waitlist', 'dealers'] });

  const activeGame = useMemo(() => {
    if (!table) return null;
    if (Array.isArray(table.commander_games)) {
      return table.commander_games.find((g) => g.status !== 'closed') || null;
    }
    return null;
  }, [table]);

  const maxSeats = table?.max_seats || activeGame?.max_players || 9;
  const tableNum = table?.table_number ?? table?.number ?? null;
  const heldSeatsMap = (table?.features && typeof table.features.held_seats === 'object' && table.features.held_seats) || {};

  // Merge seat occupancy: Priority 1 dealer sessions, Priority 2 commander_table_seats, Priority 3 activeGame.commander_seats
  const seatMap = useMemo(() => {
    const map = {};
    if (Array.isArray(activeGame?.commander_seats)) {
      activeGame.commander_seats.forEach((cs) => {
        if (cs.status === 'occupied' && cs.seat_number) {
          map[cs.seat_number] = {
            seat_number: cs.seat_number,
            player_name: cs.player_name || 'Player',
            started_at: cs.seated_at,
            session_status: 'active',
          };
        }
      });
    }
    if (Array.isArray(table?.seats)) {
      table.seats.forEach((ts) => {
        if (ts.status === 'occupied' && ts.seat_number) {
          map[ts.seat_number] = {
            seat_number: ts.seat_number,
            player_name: ts.player_name || 'Player',
            member_id: ts.member_id || null,
            started_at: ts.seated_at,
            session_status: 'active',
          };
        }
      });
    }
    sessions.forEach((s) => {
      if (s.seat_number) map[s.seat_number] = s;
    });
    return map;
  }, [sessions, table, activeGame]);

  const occupiedSeatNumbers = useMemo(() => Object.keys(seatMap).map(Number), [seatMap]);
  const occupiedCount = occupiedSeatNumbers.length;
  const { dealerPos, seatPositions } = useMemo(() => computeSeatPositions(maxSeats), [maxSeats]);

  // Direct Hardware QR / Dealer Badge Scan-To-Seat on /commander/table/[id] (suppressed when SeatActionDrawer is open)
  useEffect(() => {
    const tNum = Number(table?.table_number ?? table?.number ?? 0);
    if (!venueId || !tNum || activeSeatNum !== null) return undefined;
    const onHardwareScan = async (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      if (!parsed) return;
      const code = parsed.code || parsed.raw;
      if (!code) return;

      if (isStaffBadgeScan(parsed)) {
        event.preventDefault();
        try {
          const res = await commanderFetch('/api/commander/tables/dealer-scan', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ qr_code: code, table_number: tNum, venue_id: venueId }),
          });
          const json = await res.json().catch(() => null);
          if (!res.ok || !json?.success) {
            playScanTone('error');
            setToast({ type: 'error', text: json?.error?.message || json?.error || 'Could Not Scan Dealer Into Table' });
            return;
          }
          const d = apiData(json);
          const dName = d.dealer_name || d.dealer?.name || 'Dealer';
          playScanTone('success');
          recordScanTelemetry({
            venueId,
            eventType: 'dealer_rotation_qr_scan',
            message: `Dealer ${dName} Scanned Into Table ${tNum}`,
            tableNumber: tNum,
          });
          broadcastChange('dealers');
          broadcastChange('tables');
          setToast({ type: 'success', text: `Dealer ${dName} Scanned Into Table ${tNum}` });
          fetchData();
        } catch {
          playScanTone('error');
          setToast({ type: 'error', text: 'Network Error Scanning Dealer Badge' });
        }
        return;
      }

      if (!isMemberCardScan(parsed)) return;
      event.preventDefault();
      try {
        const res = await commanderFetch('/api/commander/dealer/player-scan-in', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ qr_code: code, table_number: tNum, venue_id: venueId }),
        });
        const json = await res.json().catch(() => null);
        if (res.status === 400 && json?.error_code === 'ALREADY_SEATED') {
          if (json.same_table && json.current_seat_number) {
            playScanTone('alert');
            setActiveSeatNum(Number(json.current_seat_number));
            return;
          }
          const ok = await requestConfirm({
            title: 'Move Player To This Table',
            message: `${json.member_name || 'Player'} Is Currently Seated At Table ${json.current_table_number || '?'}. Move Them To Table ${tNum}?`,
            confirmLabel: 'Move Player',
          });
          if (!ok) return;
          const moveRes = await commanderFetch('/api/commander/dealer/player-scan-in', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ qr_code: code, table_number: tNum, venue_id: venueId, move_existing: true }),
          });
          const moveJson = await moveRes.json().catch(() => null);
          if (!moveRes.ok || !moveJson?.success) {
            playScanTone('error');
            setToast({ type: 'error', text: moveJson?.error?.message || moveJson?.error || 'Could Not Move Player' });
            return;
          }
          const md = apiData(moveJson);
          playScanTone('success');
          broadcastChange('tables');
          setToast({ type: 'success', text: `Moved ${md.player_name || 'Player'} To Table ${tNum} Seat ${md.seat_number || ''}`.trim() });
          fetchData();
          return;
        }
        if (!res.ok || !json?.success) {
          playScanTone('error');
          setToast({ type: 'error', text: json?.error?.message || json?.error || 'Could Not Seat Player' });
          return;
        }
        const d = apiData(json);
        playScanTone('success');
        broadcastChange('tables');
        broadcastChange('waitlist');
        setToast({ type: 'success', text: `Seated ${d.player_name || 'Player'} At Table ${tNum} Seat ${d.seat_number || ''}`.trim() });
        fetchData();
      } catch {
        playScanTone('error');
        setToast({ type: 'error', text: 'Network Error Seating Player' });
      }
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [venueId, table?.table_number, activeSeatNum, requestConfirm, fetchData]);

  const getSeatTimer = (session) => {
    if (!session) return { text: null, color: '#BDD0E2' };
    const status = session.session_status || session.status || 'active';
    const isTourney = (table?.mode || table?.table_purpose) === 'tournament' || Boolean(session.is_tournament);
    const deltaSec = nowMs && fetchedAtRef.current ? Math.max(0, Math.floor((nowMs - fetchedAtRef.current) / 1000)) : 0;

    if (session.time_remaining != null && !isTourney) {
      const liveRem = status === 'active'
        ? Math.max(0, session.time_remaining - deltaSec)
        : Math.max(0, session.time_remaining);
      const color = status !== 'active'
        ? '#1054AE'
        : liveRem <= 0 ? '#EF4444'
          : liveRem <= 300 ? '#EF4444'
            : liveRem <= 900 ? '#1054AE'
              : '#1054AE';
      return { text: formatSeconds(liveRem), color };
    }

    if (session.started_at && nowMs) {
      const elapsedSec = Math.max(0, Math.floor((nowMs - new Date(session.started_at).getTime()) / 1000));
      const hrs = Math.floor(elapsedSec / 3600);
      const mins = Math.floor((elapsedSec % 3600) / 60);
      return { text: `${hrs}:${String(mins).padStart(2, '0')}`, color: '#F2F7FF' };
    }
    return { text: null, color: '#BDD0E2' };
  };

  if (!staff || loading) {
    return (
      <CommanderLayout title="Table Seating" backHref="/commander/tables">
        <div className="min-h-screen bg-[#040D18]" style={{ padding: 16 }}>
          <div style={{ maxWidth: 900, margin: '0 auto' }}>
            <div style={{ background: '#132A42', height: 22, width: 160, borderRadius: 6, marginBottom: 12 }} />
            <SkeletonDark variant="stat-cards" count={3} />
            <div style={{ marginTop: 12 }}>
              <SkeletonDark variant="table-rows" rows={6} />
            </div>
          </div>
        </div>
      </CommanderLayout>
    );
  }

  if (!table) {
    return (
      <CommanderLayout title="Table Not Found" backHref="/commander/tables">
        <div className="min-h-screen bg-[#040D18] flex flex-col items-center justify-center gap-4 text-[#F2F7FF] p-6">
          <p className="text-base font-bold">{loadError || 'Table Not Found'}</p>
          <div className="flex gap-3">
            <SatinButton variant="secondary"
              type="button"
              onClick={() => returnToPreviousPage(router, '/commander/tables')}
              className="min-h-[44px] px-4 rounded-lg border border-[#2A4560] text-[#BDD0E2] text-sm font-semibold"
            >
              Back
            </SatinButton>
            <SatinButton variant="primary"
              type="button"
              onClick={() => { setLoading(true); fetchData(); }}
              className="min-h-[44px] px-4 rounded-lg text-white text-sm font-semibold"
            >
              Retry
            </SatinButton>
          </div>
        </div>
      </CommanderLayout>
    );
  }

  const displayGameType = (activeGame?.game_type || table.game_type || 'Cash').toUpperCase();
  const displayStakes = activeGame?.stakes || table.stakes || '';
  const statusBadge = table.status === 'in_use'
    ? { cls: 'bg-[#1054AE]/20 text-[#F2F7FF]', label: 'In Use' }
    : table.status === 'available'
      ? { cls: 'bg-[#0C55C0]/20 text-[#F2F7FF]', label: 'Available' }
      : table.status === 'maintenance'
        ? { cls: 'bg-[#EF4444]/20 text-[#EF4444]', label: 'Maintenance' }
        : { cls: 'bg-[#132A42] text-[#F2F7FF]', label: table.status === 'reserved' ? 'Reserved' : (table.status || 'Unknown') };

  const activeSeatSession = activeSeatNum ? seatMap[activeSeatNum] || null : null;
  const activeSeatHeld = activeSeatNum ? heldSeatsMap[String(activeSeatNum)] || null : null;

  return (
    <CommanderLayout title={`Table ${tableNum ?? ''} | Commander`} backHref="/commander/tables">
      <SEOHead
        title={`Commander - Table ${tableNum ?? ''}`}
        description="Club Commander Poker Room Table Seating."
        noindex={true}
      />
      <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
        {/* Top Page Bar */}
        <div
          className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5 flex items-center justify-between gap-2 flex-wrap"
          data-page-bar=""
        >
          <h1 className="sr-only">Table {tableNum ?? ''}</h1>
          <div className="flex items-center gap-3 min-w-0">
            <SatinButton variant="secondary"
              type="button"
              onClick={() => returnToPreviousPage(router, '/commander/tables')}
              aria-label="Back"
              className="w-11 h-11 rounded-lg flex-shrink-0 flex items-center justify-center"
              style={{ border: '1px solid #2A4560' }}
            >
              <ArrowLeft className="w-5 h-5 text-white" />
            </SatinButton>
            <p className="text-xs font-semibold text-[#BDD0E2] min-w-0" role="status">
              T{tableNum ?? '--'} · {displayGameType} {displayStakes} · {occupiedCount}/{maxSeats} Seats
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className={`text-xs font-bold px-2.5 py-1 rounded ${statusBadge.cls}`}>
              {statusBadge.label}
            </span>
            {tableNum != null && (
              <SatinButton variant="primary"
                type="button"
                onClick={() => router.push(`/commander/dealer/${tableNum}`)}
                className="min-h-[44px] px-3 rounded-lg text-white text-xs font-bold flex items-center gap-1.5"
              >
                <ExternalLink className="w-4 h-4" /> Dealer View
              </SatinButton>
            )}
            <SatinButton variant="secondary"
              type="button"
              onClick={() => fetchData()}
              className="w-11 h-11 rounded-lg flex items-center justify-center border border-[#2A4560]"
              aria-label="Refresh Table"
            >
              <RefreshCw className="w-5 h-5 text-[#BDD0E2]" />
            </SatinButton>
            <PageHelp
              title={`Table ${tableNum ?? ''}`}
              summary="A Live View Of This Table: Its Game, Stakes, Dealer And Every Seat. Each Seated Player Shows Their Time Remaining, Turning Cyan Then Red As It Runs Out. Tap Any Seat To Seat From Waitlist, Move, Pause, Add Time, Hold Or Unseat."
            />
          </div>
        </div>

        {/* Club Arena Felt Oval View */}
        <main style={{ maxWidth: 1100, margin: '0 auto', padding: '20px 16px' }}>
          <div style={{ background: '#0A1829', border: '1px solid #2A4560', borderRadius: 16, overflow: 'hidden' }}>
            <div style={clubArenaRoomStyle({ position: 'relative', width: '100%', paddingBottom: '64%', overflow: 'hidden' })}>
              <div
                className={SEAT_BOX_CLASS}
                style={{ ...SEAT_BOX_STYLE, position: 'absolute', top: 0, left: 0, right: 0, aspectRatio: '1 / 1', marginTop: '-18%' }}
              >
                <ClubArenaTableFelt />

                {/* Center info */}
                <div
                  className="ca-seat-center"
                  style={{
                    position: 'absolute', top: '48%', left: '50%',
                    transform: 'translate(-50%, -50%)', zIndex: 5, textAlign: 'center',
                  }}
                >
                  <div style={{ fontSize: sp(13, 9), fontWeight: 700, color: 'rgba(255,255,255,0.55)', textTransform: 'uppercase', letterSpacing: 1.5, marginBottom: 4 }}>
                    Table #{tableNum ?? '--'}
                  </div>
                  <div style={{ fontSize: sp(22, 12), fontWeight: 800, color: 'rgba(255,255,255,0.9)', textTransform: 'uppercase', letterSpacing: 1 }}>
                    {displayGameType}
                  </div>
                  {displayStakes && (
                    <div style={{ fontSize: sp(16, 10), color: 'rgba(255,255,255,0.65)', marginTop: 2, fontWeight: 700 }}>
                      {displayStakes}
                    </div>
                  )}
                </div>

                {/* Dealer puck */}
                <div
                  className={seatClass(50, 'ca-seat--dealer')}
                  style={{
                    position: 'absolute', top: dealerPos.top, left: dealerPos.left,
                    transform: 'translate(-50%, -50%)', textAlign: 'center', width: sp(80, 40), zIndex: 3,
                    display: 'flex', flexDirection: 'column', alignItems: 'center',
                  }}
                >
                  <div className="ca-seat__avatar" style={clubArenaDealerPuckStyle(sp(56, 22), { margin: '0 auto 4px' })}>
                    D
                  </div>
                  <div
                    className="ca-seat__name"
                    style={{
                      fontSize: sp(11, 8), fontWeight: 700, color: '#F2F7FF',
                      maxWidth: sp(100, 40), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                    }}
                  >
                    {dealerName || 'No Dealer'}
                  </div>
                </div>

                {/* Seats */}
                {seatPositions.map((pos, idx) => {
                  const seatNum = idx + 1;
                  const session = seatMap[seatNum] || null;
                  const held = !session ? heldSeatsMap[String(seatNum)] || null : null;
                  const isOccupied = Boolean(session);
                  const sessStatus = session?.session_status || session?.status || 'active';
                  const isPausedOrBreak = isOccupied && (sessStatus === 'paused' || sessStatus === 'meal_break');
                  const missedCount = session?.missed_blinds || 0;
                  const timer = getSeatTimer(session);

                  const leftPct = parseFloat(pos.left);
                  const isLeftSide = leftPct < 25;
                  const isRightSide = leftPct > 75;
                  const badgeTransform = isLeftSide
                    ? `translate(calc(-1 * ${sp(17)}), -50%)`
                    : isRightSide
                      ? `translate(calc(-100% + ${sp(17)}), -50%)`
                      : 'translate(-50%, -50%)';
                  const badgeDirection = isRightSide ? 'row-reverse' : 'row';

                  const borderColor = isOccupied
                    ? (isPausedOrBreak ? '#1054AE' : timer.color === '#EF4444' ? '#EF4444' : 'rgba(16, 84, 174, 0.7)')
                    : held
                      ? '#1054AE'
                      : 'rgba(68, 94, 119, 0.65)';

                  const fullName = session?.player_name || '';
                  const firstInitial = (fullName.trim().charAt(0) || String(seatNum)).toUpperCase();

                  return (
                    <SatinButton variant="secondary"
                      key={seatNum}
                      type="button"
                      onClick={() => setActiveSeatNum(seatNum)}
                      aria-label={isOccupied ? `Manage Seat ${seatNum} ${fullName}` : `Seat ${seatNum} Open`}
                      className={seatClass(leftPct)}
                      style={{ position: 'absolute', top: pos.top, left: pos.left, transform: badgeTransform, zIndex: 4, display: 'flex', flexDirection: badgeDirection, alignItems: 'center', gap: sp(8, 3), borderRadius: sp(12, 6), padding: `${sp(5, 2)} ${sp(10, 4)} ${sp(5, 2)} ${sp(5, 2)}`, border: `2px solid ${borderColor}`, backdropFilter: 'blur(6px)', minWidth: sp(74, 32), cursor: 'pointer', color: '#F2F7FF' }}
                    >
                      <div
                        className="ca-seat__avatar"
                        style={{
                          width: sp(52, 20), height: sp(52, 20), borderRadius: '50%', flexShrink: 0,
                          display: 'flex', alignItems: 'center', justifyContent: 'center',
                          background: isOccupied
                            ? (isPausedOrBreak ? '#0E7490' : 'var(--sd-cobalt, #1054AE)')
                            : held
                              ? 'rgba(16, 84, 174, 0.18)'
                              : 'rgba(19, 42, 66, 0.85)',
                          border: `2px solid ${isOccupied ? (isPausedOrBreak ? '#1054AE' : '#1054AE') : held ? '#1054AE' : '#445E77'}`,
                          overflow: 'hidden',
                        }}
                      >
                        {isOccupied ? (
                          <span style={{ fontSize: sp(20, 9), fontWeight: 800, color: '#fff' }}>{firstInitial}</span>
                        ) : held ? (
                          <Lock size={14} color="#F2F7FF" />
                        ) : (
                          <span style={{ fontSize: sp(16, 8), fontWeight: 700, color: '#BDD0E2' }}>{seatNum}</span>
                        )}
                      </div>
                      <div className="ca-seat__text" style={{ overflow: 'hidden', textAlign: isRightSide ? 'right' : 'left' }}>
                        <div
                          className="ca-seat__name"
                          style={{
                            fontSize: sp(13, 9), fontWeight: 700, lineHeight: 1.2,
                            color: isOccupied ? '#F2F7FF' : held ? '#F2F7FF' : '#BDD0E2',
                            overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                            maxWidth: sp(110, 42),
                          }}
                        >
                          {isOccupied ? fullName : held ? `Held: ${held.player_name || 'Player'}` : `Seat ${seatNum} Open`}
                        </div>
                        {(timer.text || isPausedOrBreak || missedCount > 0) && (
                          <div
                            className="ca-seat__meta"
                            style={{
                              fontSize: sp(11, 8), fontWeight: 700, color: timer.color,
                              fontFamily: 'monospace', lineHeight: 1.2,
                            }}
                          >
                            {sessStatus === 'meal_break'
                              ? 'MEAL'
                              : sessStatus === 'paused'
                                ? 'PAUSED'
                                : timer.text || ''}
                            {missedCount > 0 ? ` · MB${missedCount}` : ''}
                          </div>
                        )}
                      </div>
                    </SatinButton>
                  );
                })}
              </div>
            </div>

            {/* Bottom Summary & Legend Strip */}
            <div className="px-4 py-3 border-t border-[#2A4560] flex flex-wrap items-center justify-between gap-3 bg-[#0A1829]">
              <div className="flex items-center gap-2 text-xs text-[#BDD0E2] font-semibold">
                <Users className="w-4 h-4 text-[#F2F7FF]" />
                <span>{occupiedCount} / {maxSeats} Seated · {waitlist.length} On Room Waitlist</span>
              </div>
              <div className="flex flex-wrap items-center gap-4 text-[11px] text-[#BDD0E2]">
                <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-[#0C55C0]" /> Active</span>
                <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-[#1054AE]" /> Break / Low / Held</span>
                <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-[#EF4444]" /> Critical / Expired</span>
                <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full border border-[#445E77]" /> Open Seat</span>
              </div>
            </div>
          </div>
        </main>
      </div>

      {/* Lazy-loaded Interactive Seat Action Drawer */}
      <SeatActionDrawer
        open={activeSeatNum !== null}
        onClose={() => setActiveSeatNum(null)}
        table={table}
        game={activeGame}
        seatNumber={activeSeatNum}
        session={activeSeatSession}
        heldInfo={activeSeatHeld}
        occupiedSeatNumbers={occupiedSeatNumbers}
        waitlist={waitlist}
        venueId={venueId}
        requestConfirm={requestConfirm}
        onActionComplete={(msg) => {
          setToast({ type: 'success', text: msg });
          fetchData();
        }}
        onError={(msg) => setToast({ type: 'error', text: msg })}
      />

      <ConfirmDialog />
      <InlineStyle css="" />

      {toast && (
        <div style={{
          position: 'fixed', bottom: 24, right: 24, zIndex: 9999,
          padding: '12px 20px', borderRadius: 12,
          background: toast.type === 'success' ? '#1054AE' : '#DC2626',
          color: '#fff', fontSize: 13, fontWeight: 600,
          boxShadow: '0 8px 32px rgba(0,0,0,0.45)',
          display: 'flex', alignItems: 'center', gap: 8,
          maxWidth: 360,
        }}>
          <span>{toast.text}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss Notification"
            style={{ background: 'none', border: 'none', color: '#fff', cursor: 'pointer', fontSize: 16, lineHeight: 1, padding: 0, marginLeft: 8 }}
          >
            x
          </button>
        </div>
      )}
    </CommanderLayout>
  );
}
