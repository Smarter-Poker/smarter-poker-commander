/**
 * Tournament Director - Clock & Broadcast
 * /commander/td/[tournamentId]/clock
 * Large countdown display optimized for TV casting via HDMI/Airplay
 * Full clock controls, break management, H4H, final table mode
 * Can open in fullscreen for projector display
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/router';
import SEOHead from '../../../../src/components/seo/SEOHead';
import CommanderLayout from '../../../../src/components/commander/shared/CommanderLayout';
import useTournamentRealtime from '../../../../src/hooks/useTournamentRealtime';
import { broadcastChange } from '../../../../src/lib/commander/useCommanderSync';
import { Trophy, LayoutGrid, Users, Monitor, Play, Pause, SkipForward, SkipBack, Loader2, RefreshCw, Maximize, Minimize, Coffee, Hand, Star, Volume2, Plus, Minus, DollarSign, FileText, Square, Timer, UserPlus, Coins, Megaphone, Clock, RotateCcw, Keyboard } from 'lucide-react';
import { busEmit } from '../../../../src/engine/EventBus';
import { commanderFetch } from '../../../../src/lib/commander/commanderFetch';
import { printSeatChangeCards } from '../../../../src/lib/commander/receiptTemplates';
import PageBar from '../../../../src/components/commander/shared/PageBar';
import { apiData } from '../../../../src/lib/commander/apiShape';

const extractErrorMessage = (err, fallback = 'Action Failed. Please Try Again.') =>
  typeof err === 'string' ? err : err?.message || fallback;

function parseTimeInputToSeconds(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (s.includes(':')) {
    const parts = s.split(':');
    if (parts.length !== 2) return null;
    const mins = parseInt(parts[0], 10);
    const secs = parseInt(parts[1], 10);
    if (!Number.isFinite(mins) || !Number.isFinite(secs) || mins < 0 || secs < 0 || secs > 59) return null;
    return mins * 60 + secs;
  }
  const minsOnly = Number(s);
  if (!Number.isFinite(minsOnly) || minsOnly < 0) return null;
  return Math.round(minsOnly * 60);
}

const NAV_ITEMS = [
  { key: 'control', path: '' }, { key: 'tables', path: '/tables' },
  { key: 'players', path: '/players' }, { key: 'payouts', path: '/payouts' },
  { key: 'reports', path: '/reports' }, { key: 'clock', path: '/clock' },
];
const NAV_ICONS = { control: Trophy, tables: LayoutGrid, players: Users, payouts: DollarSign, reports: FileText, clock: Monitor };

function formatClock(seconds) {
  const s = Number(seconds);
  if (!Number.isFinite(s) || s < 0) return '--:--';
  const m = Math.floor(s / 60);
  const rem = Math.floor(s % 60);
  return `${m}:${String(rem).padStart(2, '0')}`;
}

// ── Floor announcements ────────────────────────────────────────────────────
// One tap = the banner on every clock display (message.js writes
// settings.clock_state.current_message) AND the matching push to every
// registered player (notify.js). The two used to be separate screens and the
// push side had no caller at all, so nobody outside the room ever heard a
// break call.
const FLOOR_ANNOUNCEMENTS = [
  {
    key: 'break', label: 'Break Time', icon: Coffee, color: '#22D3EE',
    message: 'Break Time', messageType: 'announcement', durationSeconds: 300,
    notifyType: 'break'
  },
  {
    key: 'break_ending', label: 'Break Ending, Two Minutes', icon: Timer, color: '#22D3EE',
    message: 'Break Ending, Two Minutes', messageType: 'alert', durationSeconds: 120,
    notifyType: 'break_ending'
  },
  {
    key: 'registration_closing', label: 'Registration Closing', icon: UserPlus, color: '#EF4444',
    message: 'Registration Closing', messageType: 'alert', durationSeconds: 300,
    notifyType: 'custom',
    notifyMessage: 'Registration Is Closing. This Is The Last Call To Enter Or Re-Enter.'
  },
  {
    key: 'final_table', label: 'Final Table', icon: Star, color: '#1981EC',
    message: 'Final Table', messageType: 'announcement', durationSeconds: 300,
    notifyType: 'final_table'
  },
  {
    key: 'color_up', label: 'Color Up', icon: Coins, color: '#31A24C',
    message: 'Color Up', messageType: 'announcement', durationSeconds: 300,
    notifyType: 'custom',
    notifyMessage: 'Color Up In Progress. Please Stack Your Chips For The Race.'
  }
];

// Approximate wall-clock time late registration closes: remaining seconds of
// the current level plus the full duration of every structure row (breaks
// included, since they delay it) up to and including the lateRegLevels-th play level.
function lateRegCloseDate(blindStructure, currentLevelIdx, remainingSeconds, lateRegLevels) {
  if (!Array.isArray(blindStructure) || blindStructure.length === 0) return null;
  const targetPlayLevels = Math.max(0, Number(lateRegLevels) || 0);
  if (targetPlayLevels <= 0) return null;
  let playCount = 0;
  let cutoff = blindStructure.length - 1;
  for (let i = 0; i < blindStructure.length; i++) {
    if (!blindStructure[i]?.is_break) {
      playCount += 1;
      if (playCount === targetPlayLevels) {
        cutoff = i;
        break;
      }
    }
  }
  const idx = Number(currentLevelIdx) || 0;
  if (idx > cutoff) return null;
  let secs = Math.max(0, Number(remainingSeconds) || 0);
  for (let i = idx + 1; i <= cutoff; i++) {
    const row = blindStructure[i];
    secs += ((row?.duration ?? row?.duration_minutes ?? 0) * 60);
  }
  return new Date(Date.now() + secs * 1000);
}

export default function TDClock() {

  useEffect(() => { busEmit.sessionStart('commander-td-tournamentId-clock'); }, []);
  const router = useRouter();
  const { tournamentId } = router.query;
  const [floor, setFloor] = useState(null);
  const [loading, setLoading] = useState(true);
  const [clockSeconds, setClockSeconds] = useState(null);
  const [actionLoading, setActionLoading] = useState(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [messageText, setMessageText] = useState('');
  const [showMessage, setShowMessage] = useState(false);
  const [showEndConfirm, setShowEndConfirm] = useState(false);
  // Key of the floor announcement currently being sent (banner + push).
  const [announcing, setAnnouncing] = useState(null);
  // Direct MM:SS set_time override input
  const [setTimeInput, setSetTimeInput] = useState('');
  // Optional 30s Shot Clock panel
  const [shotClockOpen, setShotClockOpen] = useState(false);
  const [shotClockPreset, setShotClockPreset] = useState(30);
  const [shotClockRemaining, setShotClockRemaining] = useState(30);
  const [shotClockRunning, setShotClockRunning] = useState(false);

  // ── Toast notification state ──
  const [toast, setToast] = useState(null);

  // ── Toast auto-dismiss ──
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);
  const timerRef = useRef(null);
  const shotTimerRef = useRef(null);
  const containerRef = useRef(null);
  const audioCtxRef = useRef(null);

  // Single reusable AudioContext closed cleanly on unmount (prevents hitting the browser 6-context cap)
  const getAudioContext = useCallback(() => {
    if (typeof window === 'undefined') return null;
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return null;
    if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
      audioCtxRef.current = new Ctor();
    }
    if (audioCtxRef.current.state === 'suspended') {
      audioCtxRef.current.resume().catch(() => {});
    }
    return audioCtxRef.current;
  }, []);

  useEffect(() => {
    return () => {
      if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
        audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
    };
  }, []);

  const playTone = useCallback((freq = 880, dur = 0.25, delay = 0, volume = 0.25) => {
    try {
      const ctx = getAudioContext();
      if (!ctx) return;
      const startAt = ctx.currentTime + delay;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.frequency.setValueAtTime(freq, startAt);
      gain.gain.setValueAtTime(volume, startAt);
      osc.start(startAt);
      osc.stop(startAt + dur);
    } catch (e) { console.warn('[App] Handled exception:', e?.message || e); }
  }, [getAudioContext]);

  const fetchFloor = useCallback(async (signal) => {
    if (!router.isReady) return null;
    if (!tournamentId) return;
    try {
      // Payload split: the TD clock draws the header, the clock, the counts
      // and the break/H4H flags. No entry list, no table map, no chip board.
      const res = await commanderFetch(
        `/api/commander/tournaments/${tournamentId}/floor-view?include=tournament,clock,stats,alerts`,
        { ...(signal ? { signal } : {}) }
      );
      if (!res.ok) throw new Error(`Request Failed (${res.status})`);
      const json = await res.json();
      if (json.success) {
        const d = apiData(json);
        setFloor(d);
        const cs = d.clock?.clock_state;
        if (cs?.remaining_seconds !== undefined) setClockSeconds(cs.remaining_seconds);
      }
    } catch (err) { if (err.name !== 'AbortError') console.warn(err); }
    finally { setLoading(false); }
  }, [router.isReady, tournamentId]);

  // Realtime first: 30s fallback while the channel is unproven, 5 minutes
  // once it has delivered. The countdown ticks locally in between either way.
  useTournamentRealtime(tournamentId, () => fetchFloor(), { poll: true });
  useEffect(() => { const controller = new AbortController(); fetchFloor(controller.signal); return () => { controller.abort(); }; }, [fetchFloor]);

  // Client-side countdown - only restart interval when clock status changes (not on every tick)
  useEffect(() => {
    if (timerRef.current) clearInterval(timerRef.current);
    const cs = floor?.clock?.clock_state;
    if (cs?.status === 'running') {
      timerRef.current = setInterval(() => {
        setClockSeconds(prev => {
          if (prev === 1) {
            // Play two-tone level-end alert using the shared AudioContext
            playTone(880, 0.5, 0, 0.3);
            playTone(1100, 0.5, 0.6, 0.3);
          }
          return prev > 0 ? prev - 1 : 0;
        });
      }, 1000);
    }
    return () => { if (timerRef.current) clearInterval(timerRef.current); };
  }, [floor?.clock?.clock_state?.status, playTone]);

  // ── Seat Change Cards ──
  // Shared template module: identical paper on every screen and at the floor
  // print station, dealer copy + player copy, from-seat and chip count included.
  const printAutoBreakReceipts = (autoBreakResult) => {
    const receipts = autoBreakResult?.receipts || [];
    if (receipts.length === 0) return false;
    const printed = printSeatChangeCards(receipts);
    if (!printed) {
      setToast({ type: 'error', text: 'Popup Blocked. Seat Change Cards Are Waiting At The Print Station.' });
    }
    return printed;
  };

  // Optional Shot Clock countdown
  useEffect(() => {
    if (shotTimerRef.current) clearInterval(shotTimerRef.current);
    if (!shotClockRunning) return;
    shotTimerRef.current = setInterval(() => {
      setShotClockRemaining(prev => {
        if (prev <= 1) {
          setShotClockRunning(false);
          playTone(660, 0.5);
          return 0;
        }
        if (prev === 6) playTone(980, 0.15);
        return prev - 1;
      });
    }, 1000);
    return () => { if (shotTimerRef.current) clearInterval(shotTimerRef.current); };
  }, [shotClockRunning, playTone]);

  const clockAction = useCallback(async (action, extra = {}) => {
    setActionLoading(action);
    try {
      const body = { action, ...extra };
      // Optimistic-concurrency guard: send the level index this screen believes
      // is current so two displays cannot double-advance (API 409s on conflict).
      if (action === 'next_level' && body.from_level === undefined) {
        body.from_level = floor?.clock?.current_level ?? 0;
      }
      if ((action === 'add_time' || action === 'subtract_time') && body.seconds === undefined) {
        body.seconds = 60;
      }
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      if (res.status === 409) {
        // Another display already advanced the level, just refresh state
        await fetchFloor();
        broadcastChange('tournaments');
        return true;
      }
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        const d = apiData(json);
        // Auto-print break receipts if the level advance triggered an auto-break
        if (d.auto_break?.executed) {
          printAutoBreakReceipts(d.auto_break);
        }
        await fetchFloor();
        broadcastChange('tournaments');
        return true;
      }
      setToast({
        type: 'error',
        text: extractErrorMessage(json?.error, 'Clock Action Failed. Please Try Again.')
      });
      return false;
    } catch (err) {
      console.warn(err);
      setToast({ type: 'error', text: 'Clock Action Failed. Check Console.' });
      return false;
    } finally {
      setActionLoading(null);
    }
  }, [floor?.clock?.current_level, tournamentId, fetchFloor]);

  const handleSetTimeSubmit = async (e) => {
    if (e && e.preventDefault) e.preventDefault();
    const secs = parseTimeInputToSeconds(setTimeInput);
    if (secs === null) {
      setToast({ type: 'error', text: 'Enter Time As MM:SS (For Example 12:30).' });
      return;
    }
    const ok = await clockAction('set_time', { seconds: secs });
    if (ok) {
      setSetTimeInput('');
      setToast({ type: 'success', text: `Clock Set To ${formatClock(secs)}.` });
    }
  };

  // Keyboard shortcuts for fast desk/tablet operation:
  // Space = Play/Pause, ArrowRight = +1 Min, ArrowLeft = -1 Min, N = Next Level, P = Prev Level
  useEffect(() => {
    const onKeyDown = (e) => {
      if (showMessage || showEndConfirm || actionLoading) return;
      const tag = (e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const cs = floor?.clock?.clock_state || {};
      const tStatus = floor?.tournament?.status;
      const runningNow = cs.status === 'running';
      const notStartedNow = cs.status === 'not_started' ||
        (['scheduled', 'registration', 'registering'].includes(tStatus) && !cs.levelStartedAt);

      if (e.code === 'Space') {
        e.preventDefault();
        clockAction(runningNow ? 'pause' : (notStartedNow ? 'start' : 'resume'));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        clockAction('add_time', { seconds: 60 });
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        clockAction('subtract_time', { seconds: 60 });
      } else if (e.key === 'n' || e.key === 'N') {
        e.preventDefault();
        clockAction('next_level');
      } else if (e.key === 'p' || e.key === 'P') {
        e.preventDefault();
        clockAction('prev_level');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [floor, showMessage, showEndConfirm, actionLoading, clockAction]);

  const toggleH4H = async () => {
    const isActive = floor?.alerts?.hand_for_hand;
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/hand-for-hand`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ active: !isActive })
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        await fetchFloor();
        broadcastChange('tournaments');
      } else {
        setToast({
          type: 'error',
          text: extractErrorMessage(json?.error, 'Failed To Toggle Hand-For-Hand. Please Try Again.')
        });
      }
    } catch (err) { console.warn(err); setToast({ type: 'error', text: 'Hand-For-Hand Toggle Failed.' }); }
  };

  const triggerFinalTable = async () => {
    setActionLoading('final');
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/final-table`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ final_table_number: 1 })
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        await fetchFloor();
        broadcastChange('tournaments');
      } else {
        setToast({
          type: 'error',
          text: extractErrorMessage(json?.error, 'Final Table Action Failed. Please Try Again.')
        });
      }
    } catch (err) { console.warn(err); setToast({ type: 'error', text: 'Final Table Action Failed. Check Console.' }); }
    finally { setActionLoading(null); }
  };

  const sendMessage = async () => {
    if (!messageText.trim()) return;
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/message`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: messageText, type: 'announcement', duration_seconds: 60 })
      });
      const json = await res.json().catch(() => null);
      // A failed broadcast used to leave the modal open with no explanation.
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: json?.error?.message || 'Broadcast Failed. Please Try Again.' });
        return;
      }
      setMessageText('');
      setShowMessage(false);
      setToast({ type: 'success', text: 'Message Is On The Clock Displays.' });
      await fetchFloor();
      broadcastChange('tournaments');
    } catch (err) {
      console.warn(err);
      setToast({ type: 'error', text: 'Broadcast Failed. Check Console.' });
    }
  };

  // One tap: banner on the displays (message.js) + push to players (notify.js).
  // The two calls are independent, so a push failure never swallows the banner
  // and the TD is told exactly which half landed.
  const sendFloorAnnouncement = async (item) => {
    if (announcing) return;
    setAnnouncing(item.key);
    try {
      const [msgRes, pushRes] = await Promise.all([
        commanderFetch(`/api/commander/tournaments/${tournamentId}/message`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: item.message,
            type: item.messageType,
            duration_seconds: item.durationSeconds
          })
        }).catch(() => null),
        commanderFetch(`/api/commander/tournaments/${tournamentId}/notify`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            type: item.notifyType,
            message: item.notifyMessage || item.message
          })
        }).catch(() => null)
      ]);

      const msgJson = msgRes ? await msgRes.json().catch(() => null) : null;
      const pushJson = pushRes ? await pushRes.json().catch(() => null) : null;
      const bannerOk = !!(msgRes && msgRes.ok && msgJson?.success);
      const pushOk = !!(pushRes && pushRes.ok && pushJson?.success);
      const notified = apiData(pushJson).in_app ?? apiData(pushJson).sent ?? 0;

      if (!bannerOk && !pushOk) {
        setToast({
          type: 'error',
          text: extractErrorMessage(msgJson?.error, extractErrorMessage(pushJson?.error, 'Announcement Failed. Please Try Again.'))
        });
      } else if (!bannerOk) {
        setToast({ type: 'error', text: 'Push Sent, But The Display Banner Failed.' });
      } else if (!pushOk) {
        setToast({ type: 'error', text: `"${item.message}" Is On The Displays, But The Push Failed.` });
      } else {
        setToast({
          type: 'success',
          text: `"${item.message}" On The Displays, ${notified} Player${notified === 1 ? '' : 's'} Notified.`
        });
      }

      await fetchFloor();
      broadcastChange('tournaments');
    } catch (err) {
      console.warn(err);
      setToast({ type: 'error', text: 'Announcement Failed. Check Console.' });
    } finally {
      setAnnouncing(null);
    }
  };

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      containerRef.current?.requestFullscreen?.();
      setIsFullscreen(true);
    } else {
      document.exitFullscreen?.();
      setIsFullscreen(false);
    }
  };

  useEffect(() => {
    const handler = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', handler);
    return () => document.removeEventListener('fullscreenchange', handler);
  }, []);

  const navigateTo = (path) => router.push(`/commander/td/${tournamentId}${path}`);

  if (loading) {
    return (
      <CommanderLayout title="Commander - Clock" backHref={`/commander/td/${tournamentId}`}>
        <div className="min-h-[50vh] bg-[#040D18] flex items-center justify-center">
          <Loader2 className="w-8 h-8 text-[#86DAFF] animate-spin" />
        </div>
      </CommanderLayout>
    );
  }

  const clock = floor?.clock || {};
  const stats = floor?.stats || {};
  const alerts = floor?.alerts || {};
  const tournament = floor?.tournament || {};
  const clockState = clock.clock_state || {};
  const isNotStarted = clockState.status === 'not_started' ||
    (['scheduled', 'registration', 'registering'].includes(tournament.status) && !clockState.levelStartedAt);
  const isRunning = !isNotStarted && clockState.status === 'running';
  const isPaused = !isNotStarted && clockState.status === 'paused';

  // Break state has two sources and the screen showed neither: the manual
  // toggle (settings.clock_state.on_break, surfaced as alerts.on_break) and a
  // scheduled break ROW in the structure (row.is_break with its own duration).
  const blindStructure = Array.isArray(tournament.blind_structure) ? tournament.blind_structure : [];
  const currentRow = blindStructure[clock.current_level ?? 0] || null;
  const rowIsBreak = !!currentRow?.is_break;
  const breakRowMinutes = currentRow ? (currentRow.duration ?? currentRow.duration_minutes ?? 0) : 0;
  const manualBreak = !!alerts.on_break;
  const onBreak = manualBreak || rowIsBreak;
  const breakSecondsLeft = clockSeconds ?? clockState.remaining_seconds ?? null;

  return (
    <CommanderLayout title="Commander - Clock" backHref={`/commander/td/${tournamentId}`}>
      <SEOHead
        title="Commander - Clock"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />
      <div ref={containerRef} className={`min-h-screen bg-[#040D18] text-[#F2F7FF] font-['Inter'] flex flex-col ${isFullscreen ? '' : 'pb-20'}`}>

        {/* Fullscreen header bar */}
        {!isFullscreen && (
          <PageBar
            title="Clock Control"
            summary="Run The Tournament Clock. The Mirror Shows Exactly What The TV Clock Shows. Pause, Resume, Move Levels And Add Or Remove Time Below. Fullscreen Puts The Mirror On The Whole Screen."
            status={tournament.name}
            className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
          >
            <div className="flex gap-2 ml-auto">
              <button onClick={toggleFullscreen} className="w-11 h-11 rounded-lg flex items-center justify-center active:bg-[#132A42]" aria-label="Fullscreen">
                <Maximize className="w-5 h-5 text-[#BDD0E2]" />
              </button>
              <button onClick={() => fetchFloor()} className="w-11 h-11 rounded-lg flex items-center justify-center active:bg-[#132A42]" aria-label="Refresh">
                <RefreshCw className="w-5 h-5 text-[#BDD0E2]" />
              </button>
            </div>
          </PageBar>
        )}

        {/* Main Clock Mirror */}
        <div className={`w-full bg-black relative ${isFullscreen ? 'flex-1' : 'aspect-[16/9] min-h-[250px] max-h-[50vh]'}`}>
          <iframe
            src={`/commander/tournaments/${tournamentId}/clock-display?preview=1&muted=1`}
            className="absolute inset-0 w-full h-full border-0 pointer-events-none"
            title="Clock Mirror"
            style={{ pointerEvents: 'none' }}
          />
          {isFullscreen && (
            <button onClick={toggleFullscreen} className="absolute top-4 right-4 z-50 p-3 bg-black/50 hover:bg-black/80 rounded-full backdrop-blur">
              <Minimize className="w-6 h-6 text-white" />
            </button>
          )}
        </div>

        {/* Controls Section */}
        {!isFullscreen && (
          <div className="flex-1 overflow-y-auto px-4 py-6 flex flex-col items-center">
            {/* Late Reg indicator + approximate wall-clock close time */}
            {stats.late_reg_open && (() => {
              const closeAt = lateRegCloseDate(
                tournament.blind_structure,
                clock.current_level || 0,
                clockSeconds ?? clockState.remaining_seconds,
                tournament.late_registration_levels
              );
              return (
                <div className="mb-4 px-4 py-2 rounded-xl bg-[#31A24C]/10 border border-[#31A24C]/30 text-center">
                  <p className="text-xs font-bold text-[#31A24C] uppercase tracking-wider">Late Reg Open</p>
                  {closeAt && (
                    <p className="text-[11px] text-[#BDD0E2] mt-0.5">
                      Late Reg Closes ~{closeAt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
                    </p>
                  )}
                </div>
              );
            })()}
            {/* ON BREAK state, with the scheduled-break countdown */}
            {onBreak && (
              <div className="w-full max-w-lg mb-5 p-4 rounded-2xl bg-[#22D3EE]/10 border-2 border-[#22D3EE]/40">
                <div className="flex items-center gap-3">
                  <div className="w-11 h-11 rounded-full bg-[#22D3EE]/20 flex items-center justify-center flex-shrink-0">
                    <Coffee className="w-6 h-6 text-[#22D3EE]" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <h2 className="text-base font-bold text-[#22D3EE] uppercase tracking-wider">On Break</h2>
                    <p className="text-xs text-[#BDD0E2] truncate">
                      {rowIsBreak
                        ? `${currentRow?.label || 'Scheduled Break'}${breakRowMinutes > 0 ? `, ${breakRowMinutes} Min` : ''}`
                        : 'Manual Break, Clock Paused'}
                    </p>
                  </div>
                  {rowIsBreak && (
                    <div className="text-right flex-shrink-0">
                      <p className="text-3xl font-bold text-white tabular-nums leading-none">
                        {formatClock(breakSecondsLeft)}
                      </p>
                      <p className="text-[10px] text-[#BDD0E2] uppercase tracking-wider mt-1">Break Remaining</p>
                    </div>
                  )}
                </div>

                <div className="mt-3 flex gap-2">
                  {manualBreak && (
                    <button
                      onClick={() => clockAction('end_break')}
                      disabled={!!actionLoading}
                      className="flex-1 h-12 rounded-xl bg-[#22D3EE] text-black text-sm font-bold flex items-center justify-center gap-2 active:bg-[#0EA5C6] disabled:opacity-50"
                    >
                      {actionLoading === 'end_break'
                        ? <><Loader2 className="w-4 h-4 animate-spin" /> Ending Break...</>
                        : <><Play className="w-4 h-4" /> End Break And Resume Play</>
                      }
                    </button>
                  )}
                  {rowIsBreak && !manualBreak && (
                    <button
                      onClick={() => clockAction('next_level')}
                      disabled={!!actionLoading}
                      className="flex-1 h-12 rounded-xl bg-[#22D3EE] text-black text-sm font-bold flex items-center justify-center gap-2 active:bg-[#0EA5C6] disabled:opacity-50"
                    >
                      {actionLoading === 'next_level'
                        ? <><Loader2 className="w-4 h-4 animate-spin" /> Starting Level...</>
                        : <><SkipForward className="w-4 h-4" /> End Break, Start Next Level</>
                      }
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Controls */}
            <div className="flex items-center gap-3 mb-4">
              <button onClick={() => clockAction('prev_level')} disabled={!!actionLoading || isNotStarted}
                aria-label="Previous Level"
                className="w-14 h-14 rounded-xl bg-[#132A42] flex items-center justify-center active:bg-[#1B3753] disabled:opacity-50">
                <SkipBack className="w-6 h-6 text-[#F2F7FF]" />
              </button>

              <button onClick={() => clockAction('subtract_time', { seconds: 60 })} disabled={!!actionLoading || isNotStarted}
                aria-label="Subtract One Minute"
                className="w-14 h-14 rounded-xl bg-[#132A42] flex items-center justify-center active:bg-[#1B3753] disabled:opacity-50">
                <Minus className="w-6 h-6 text-[#F2F7FF]" />
              </button>

              {isRunning ? (
                <button onClick={() => clockAction('pause')} disabled={!!actionLoading}
                  aria-label="Pause Clock"
                  className="w-24 h-24 rounded-3xl bg-[#22D3EE] flex items-center justify-center active:bg-[#0EA5C6] disabled:opacity-50 shadow-lg shadow-[#22D3EE]/20">
                  {actionLoading === 'pause' ? <Loader2 className="w-10 h-10 text-white animate-spin" /> : <Pause className="w-10 h-10 text-white" />}
                </button>
              ) : (
                <button onClick={() => clockAction(isNotStarted ? 'start' : isPaused ? 'resume' : 'start')} disabled={!!actionLoading}
                  aria-label={isNotStarted ? 'Start Tournament' : 'Resume Clock'}
                  className="w-24 h-24 rounded-3xl bg-[#31A24C] flex items-center justify-center active:bg-[#28883F] disabled:opacity-50 shadow-lg shadow-[#31A24C]/20">
                  {actionLoading === 'start' || actionLoading === 'resume'
                    ? <Loader2 className="w-10 h-10 text-white animate-spin" />
                    : <Play className="w-10 h-10 text-white ml-1" />}
                </button>
              )}

              <button onClick={() => clockAction('add_time', { seconds: 60 })} disabled={!!actionLoading || isNotStarted}
                aria-label="Add One Minute"
                className="w-14 h-14 rounded-xl bg-[#132A42] flex items-center justify-center active:bg-[#1B3753] disabled:opacity-50">
                <Plus className="w-6 h-6 text-[#F2F7FF]" />
              </button>

              <button onClick={() => clockAction('next_level')} disabled={!!actionLoading || isNotStarted}
                aria-label="Next Level"
                className="w-14 h-14 rounded-xl bg-[#132A42] flex items-center justify-center active:bg-[#1B3753] disabled:opacity-50">
                <SkipForward className="w-6 h-6 text-[#F2F7FF]" />
              </button>
            </div>

            {/* Keyboard shortcuts legend */}
            <div className="hidden sm:flex items-center gap-2 text-xs text-[#BDD0E2] mb-5">
              <Keyboard className="w-3.5 h-3.5 text-[#86DAFF]" />
              <span>Space Play Or Pause • Left Or Right ±1 Min • N Or P Next Or Previous Level</span>
            </div>

            {/* Direct Level Picker (set_level) & Direct Time Jump (set_time) */}
            <div className="w-full max-w-lg mb-5 grid grid-cols-1 sm:grid-cols-2 gap-3">
              {blindStructure.length > 0 && (
                <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-3">
                  <label className="block text-xs font-bold text-[#BDD0E2] uppercase tracking-wider mb-1.5">
                    Jump To Level
                  </label>
                  <select
                    value={clock.current_level ?? 0}
                    disabled={!!actionLoading || isNotStarted}
                    onChange={(e) => {
                      const lvl = parseInt(e.target.value, 10);
                      if (Number.isInteger(lvl)) clockAction('set_level', { level: lvl });
                    }}
                    className="w-full min-h-[44px] bg-[#132A42] border border-[#5A7590] rounded-lg px-3 py-2 text-sm text-[#F2F7FF] focus:outline-none focus:border-[#1981EC] disabled:opacity-50"
                  >
                    {blindStructure.map((row, idx) => {
                      let playNum = 0;
                      for (let i = 0; i <= idx; i++) {
                        if (!blindStructure[i]?.is_break) playNum += 1;
                      }
                      const dur = row.duration ?? row.duration_minutes ?? 0;
                      const label = row.is_break
                        ? `${row.label || 'Break'} (${dur}m)`
                        : `Level ${playNum}: ${row.small_blind || 0}/${row.big_blind || 0}${row.ante ? ` (${row.ante}a)` : ''} - ${dur}m`;
                      return (
                        <option key={idx} value={idx}>{label}</option>
                      );
                    })}
                  </select>
                </div>
              )}

              <form onSubmit={handleSetTimeSubmit} className="bg-[#0A1829] border border-[#445E77] rounded-xl p-3">
                <label className="block text-xs font-bold text-[#BDD0E2] uppercase tracking-wider mb-1.5">
                  Set Clock Time (MM:SS)
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={setTimeInput}
                    onChange={(e) => setSetTimeInput(e.target.value)}
                    placeholder={formatClock(clockSeconds ?? clockState.remaining_seconds)}
                    disabled={!!actionLoading || isNotStarted}
                    className="flex-1 min-w-0 min-h-[44px] bg-[#132A42] border border-[#5A7590] rounded-lg px-3 py-2 text-sm font-mono text-[#F2F7FF] placeholder-[#BDD0E2]/50 focus:outline-none focus:border-[#1981EC] disabled:opacity-50"
                  />
                  <button
                    type="submit"
                    disabled={!!actionLoading || isNotStarted || !setTimeInput.trim()}
                    className="min-h-[44px] px-4 rounded-lg bg-[#0C55C0] text-white text-xs font-bold active:bg-[#0A4AA8] disabled:opacity-40"
                  >
                    Set
                  </button>
                </div>
              </form>
            </div>

            {/* Action buttons */}
            <div className="flex flex-wrap gap-2 justify-center max-w-lg">
              <ActionChip icon={Coffee} label={manualBreak ? 'End Break' : 'Start Break'}
                onClick={() => clockAction(manualBreak ? 'end_break' : 'start_break')}
                active={manualBreak} activeColor="#22D3EE" disabled={!!actionLoading || isNotStarted} />
              <ActionChip icon={Hand} label={alerts.hand_for_hand ? 'End H4H' : 'H4H'}
                onClick={toggleH4H} active={alerts.hand_for_hand} activeColor="#EF4444" />
              <ActionChip icon={Star} label="Final" onClick={triggerFinalTable}
                active={floor?.tournament?.status === 'final_table'} activeColor="#1981EC"
                disabled={stats.players_remaining > 10} />
              <ActionChip icon={Clock} label="Shot Clock" onClick={() => setShotClockOpen(v => !v)}
                active={shotClockOpen} activeColor="#0C55C0" />
              <ActionChip icon={Volume2} label="Announce" onClick={() => setShowMessage(true)} />
              <ActionChip icon={Maximize} label="Fullscreen" onClick={toggleFullscreen} />
              <ActionChip icon={Square} label="End Event" onClick={() => setShowEndConfirm(true)}
                active={true} activeColor="#EF4444" disabled={!!actionLoading} />
            </div>

            {/* Optional Shot Clock Widget */}
            {shotClockOpen && (
              <div className="w-full max-w-lg mt-4 p-4 rounded-2xl bg-[#0A1829] border-2 border-[#00D4FF]/40">
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2">
                    <Clock className="w-5 h-5 text-[#00D4FF]" />
                    <h3 className="text-sm font-bold text-white uppercase tracking-wider">Shot Clock</h3>
                  </div>
                  <div className="flex gap-1.5">
                    {[15, 30, 60].map(sec => (
                      <button
                        key={sec}
                        onClick={() => { setShotClockPreset(sec); setShotClockRemaining(sec); setShotClockRunning(false); }}
                        className={`px-2.5 py-1 rounded-lg text-xs font-bold ${shotClockPreset === sec ? 'bg-[#0C55C0] text-white' : 'bg-[#132A42] text-[#BDD0E2]'}`}
                      >
                        {sec}s
                      </button>
                    ))}
                  </div>
                </div>
                <div className="flex items-center justify-between gap-4">
                  <div className={`text-4xl font-bold font-mono tabular-nums ${shotClockRemaining <= 5 ? 'text-[#EF4444]' : 'text-[#00D4FF]'}`}>
                    {shotClockRemaining}s
                  </div>
                  <div className="flex gap-2">
                    <button
                      onClick={() => setShotClockRunning(r => !r)}
                      className={`min-h-[44px] px-4 rounded-xl text-sm font-bold text-white flex items-center gap-1.5 ${shotClockRunning ? 'bg-[#22D3EE] text-[#040D18]' : 'bg-[#31A24C]'}`}
                    >
                      {shotClockRunning ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                      {shotClockRunning ? 'Pause' : 'Start'}
                    </button>
                    <button
                      onClick={() => setShotClockRemaining(r => r + 30)}
                      className="min-h-[44px] px-3 rounded-xl bg-[#0C55C0] text-white text-xs font-bold"
                    >
                      +30s Bank
                    </button>
                    <button
                      onClick={() => { setShotClockRunning(false); setShotClockRemaining(shotClockPreset); }}
                      aria-label="Reset Shot Clock"
                      className="min-h-[44px] px-3 rounded-xl bg-[#132A42] text-[#F2F7FF] flex items-center justify-center"
                    >
                      <RotateCcw className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* ===== FLOOR ANNOUNCEMENTS (single tap: banner + push) ===== */}
            <div className="w-full max-w-lg mt-6">
              <div className="flex items-center gap-2 mb-2">
                <Megaphone className="w-4 h-4 text-[#86DAFF]" />
                <h2 className="text-sm font-semibold text-[#BDD0E2] uppercase tracking-wider">
                  Floor Announcements
                </h2>
              </div>
              <p className="text-xs text-[#BDD0E2] mb-3">
                Each One Sets The Banner On Every Clock Display And Pushes To Every Registered Player.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {FLOOR_ANNOUNCEMENTS.map(item => {
                  const Icon = item.icon;
                  const busy = announcing === item.key;
                  return (
                    <button
                      key={item.key}
                      onClick={() => sendFloorAnnouncement(item)}
                      disabled={!!announcing}
                      className="h-14 px-4 rounded-xl bg-[#0A1829] border border-[#445E77] text-[#F2F7FF] text-sm font-semibold flex items-center gap-3 text-left active:bg-[#132A42] transition-colors disabled:opacity-50"
                    >
                      {busy
                        ? <Loader2 className="w-5 h-5 animate-spin flex-shrink-0" style={{ color: item.color }} />
                        : <Icon className="w-5 h-5 flex-shrink-0" style={{ color: item.color }} />
                      }
                      <span className="flex-1 min-w-0 truncate">{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}
        {/* Message Modal */}
        {showMessage && (
          <div className="fixed inset-0 z-50 bg-black/60 flex items-end justify-center p-4"
            onClick={() => setShowMessage(false)}>
            <div className="bg-[#0A1829] rounded-2xl w-full max-w-lg p-5 space-y-4" onClick={e => e.stopPropagation()}>
              <h3 className="text-lg font-bold text-white">Broadcast To Displays</h3>
              <textarea value={messageText} onChange={e => setMessageText(e.target.value)}
                placeholder="Message To Show On Clock Displays..."
                rows={2}
                className="w-full bg-[#132A42] border border-[#5A7590] rounded-xl px-4 py-3 text-[#F2F7FF] text-base placeholder-[#BDD0E2]/50 focus:outline-none focus:border-[#1981EC] resize-none"
                autoFocus />
              <div className="flex gap-2 flex-wrap">
                {['Color Up', 'Break Time', 'Last Hand', 'Seats Open', 'Registration Closed'].map(q => (
                  <button key={q} onClick={() => setMessageText(q)}
                    className="px-3 py-2 rounded-lg bg-[#132A42] text-[#BDD0E2] text-xs active:bg-[#1B3753]">{q}</button>
                ))}
              </div>
              <div className="flex gap-3">
                <button onClick={() => setShowMessage(false)}
                  className="flex-1 py-3 rounded-xl bg-[#132A42] text-[#F2F7FF] font-medium active:bg-[#1B3753]">Cancel</button>
                <button onClick={sendMessage} disabled={!messageText.trim()}
                  className="flex-1 py-3 rounded-xl bg-[#0C55C0] text-white font-medium active:bg-[#0A4AA8] disabled:opacity-50 flex items-center justify-center gap-2">
                  <Volume2 className="w-4 h-4" /> Broadcast
                </button>
              </div>
            </div>
          </div>
        )}

        {/* End Tournament Confirmation */}
        {showEndConfirm && (
          <div className="fixed inset-0 z-[60] bg-black/70 flex items-center justify-center p-4"
            onClick={() => setShowEndConfirm(false)}>
            <div className="bg-[#0A1829] rounded-2xl w-full max-w-sm p-6 border border-[#445E77]" onClick={e => e.stopPropagation()}>
              <div className="text-center mb-4">
                <div className="w-14 h-14 rounded-full mx-auto mb-3 flex items-center justify-center" style={{ backgroundColor: '#EF444420' }}>
                  <Square className="w-7 h-7 text-[#EF4444]" />
                </div>
                <h3 className="text-lg font-bold text-white">End Tournament?</h3>
                <p className="text-sm text-[#BDD0E2] mt-1">This Marks The Tournament Completed And Stops The Clock. This Cannot Be Undone.</p>
              </div>
              <div className="flex gap-3">
                <button onClick={() => setShowEndConfirm(false)}
                  className="flex-1 py-3 rounded-xl bg-[#132A42] text-[#F2F7FF] font-medium active:bg-[#1B3753]">Cancel</button>
                <button onClick={async () => { setShowEndConfirm(false); await clockAction('end'); }}
                  disabled={actionLoading === 'end'}
                  className="flex-1 py-3 rounded-xl bg-[#EF4444] text-white font-bold active:opacity-80 disabled:opacity-50">
                  {actionLoading === 'end' ? 'Ending...' : 'End Tournament'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Bottom Nav (hidden in fullscreen) */}
        {!isFullscreen && (
          <nav className="fixed bottom-0 left-0 right-0 bg-[#0A1829] border-t border-[#445E77] z-40">
            <div className="flex items-center justify-around h-16 max-w-2xl mx-auto">
              {NAV_ITEMS.map(item => {
                const Icon = NAV_ICONS[item.key];
                const isActive = item.key === 'clock';
                return (
                  <button key={item.key} onClick={() => navigateTo(item.path)}
                    className={`flex flex-col items-center justify-center gap-0.5 w-16 h-14 rounded-lg ${isActive ? 'text-[#86DAFF]' : 'text-[#BDD0E2] active:text-[#F2F7FF]'
                      }`}>
                    <Icon className="w-5 h-5" />
                    <span className="text-[10px] font-medium capitalize">{item.key}</span>
                  </button>
                );
              })}
            </div>
          </nav>
        )}
      </div>
    
      {/* TOAST */}
      {toast && (
        <div style={{
          position: 'fixed', bottom: 24, right: 24, zIndex: 9999,
          padding: '12px 20px', borderRadius: 12,
          background: toast.type === 'success' ? '#22C55E' : '#EF4444',
          color: '#fff', fontSize: 13, fontWeight: 600,
          boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
          display: 'flex', alignItems: 'center', gap: 8,
          animation: 'slideUp 0.3s ease',
          maxWidth: 360,
        }}>
          <span>{toast.text}</span>
          <button onClick={() => setToast(null)} style={{
            background: 'none', border: 'none', color: '#fff',
            cursor: 'pointer', fontSize: 16, lineHeight: 1, padding: 0, marginLeft: 8,
          }}>×</button>
        </div>
      )}
    </CommanderLayout>
  );
}

function ActionChip({ icon: Icon, label, onClick, active, activeColor, disabled }) {
  return (
    <button onClick={onClick} disabled={disabled}
      className={`px-4 py-2.5 rounded-xl text-sm font-medium flex items-center gap-2 active:scale-[0.97] transition-transform disabled:opacity-40 ${active
        ? `text-white`
        : 'bg-[#132A42] text-[#BDD0E2] active:bg-[#1B3753]'
        }`}
      style={active ? { backgroundColor: activeColor } : undefined}>
      <Icon className="w-4 h-4" />
      {label}
    </button>
  );
}
