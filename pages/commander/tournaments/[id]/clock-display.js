/**
 * Tournament Clock Display - Full Tournament Director & Table Captain TV Board
 * /commander/tournaments/[id]/clock-display
 *
 * Features:
 * - LEFT: Round, Entries, Players In, Rebuys, Chip Count, Avg Stack, Total Pot
 * - CENTER: Big countdown timer, blinds, ante, late reg indicator, next round, top 3 leaders
 * - RIGHT: Next Break, Remaining Payouts ticker, optional Corner QR to Live Public Page
 * - TOP: Full-width high-contrast Custom Announcement Ticker (from staff message.js)
 * - MULTI-SCREEN AUTO-ROTATION: Clock <-> Payouts <-> Chip Leaders <-> Seating <-> Schedule (+ ICM)
 * - Single reusable AudioContext (zero leaks) honoring sound_pack & edge-detected break/final-table alerts
 * - Supports ?muted=1&preview=1 (for embedded TD Clock preview) and ?preset=<id>
 */
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useRouter } from 'next/router';
import SEOHead from '../../../../src/components/seo/SEOHead';
import { calculateICM, calculateChipChop } from '../../../../src/lib/commander/icm-utils';
import { useCommanderSync, broadcastChange } from '../../../../src/lib/commander/useCommanderSync';
import useWakeLock from '../../../../src/hooks/useWakeLock';
import useClientNow from '../../../../src/hooks/useClientNow';
import { busEmit } from '../../../../src/engine/EventBus';
import { commanderFetch, commanderFetchJSON } from '../../../../src/lib/commander/commanderFetch';
import { normalizeClockPreset, normalizeSdColor } from '../../../../src/lib/commander/sdPalette';
import InlineStyle from '../../../../src/components/commander/shared/InlineStyle';
import { apiData, asArray, asObject } from '../../../../src/lib/commander/apiShape';

const parseBlinds = (raw) => {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string' && raw.length > 0) {
    try {
      const p = JSON.parse(raw);
      if (Array.isArray(p)) return p;
    } catch (e) {
      console.warn('[App] Handled exception:', e);
    }
  }
  return [];
};

export function resolvePayoutPct(payout) {
  if (!payout || typeof payout !== 'object') return 0;
  const raw = payout.pct ?? payout.percentage ?? 0;
  const num = Number(raw);
  return Number.isFinite(num) && num > 0 ? num : 0;
}

export function resolvePayoutAmount(payout, prizePool) {
  if (!payout || typeof payout !== 'object') return 0;
  const explicit = Number(payout.amount);
  if (Number.isFinite(explicit) && explicit > 0) return explicit;
  const pct = resolvePayoutPct(payout);
  const pool = Number(prizePool) || 0;
  return pct > 0 && pool > 0 ? (pool * pct) / 100 : 0;
}

export function resolveClockPlayAction(tournamentStatus, clockStatus) {
  if (clockStatus === 'running') return 'pause';
  if (['scheduled', 'registration', 'registering'].includes(tournamentStatus)) return 'start';
  return 'resume';
}

export function buildBreakAlertKey(currentLevel, onBreak) {
  return onBreak ? `break:${currentLevel ?? 0}` : null;
}

export const CLOCK_COLOR_BACKGROUNDS = Object.freeze({
  navy: '#0D192E',
  red: '#2A0A0A',
  green: '#0A3D0A',
  royal: '#10264A',
  purple: '#10264A',
  ice: '#1E3A52',
  gold: '#1E3A52',
  teal: '#0D2C3A',
});

function formatClock(seconds) {
  if (!seconds && seconds !== 0) return '--:--';
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function formatMoney(n) {
  if (!n && n !== 0) return '$0.00';
  return '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatChipCount(n) {
  if (!n) return '0';
  return Number(n).toLocaleString();
}

function formatOrdinal(n) {
  const num = Number(n);
  if (!Number.isFinite(num) || num <= 0) return '-';
  const s = ['th', 'st', 'nd', 'rd'];
  const v = num % 100;
  return num + (s[(v - 20) % 10] || s[v] || s[0]);
}

function lateRegCloseDate(blindStructure, currentLevelIdx, remainingSeconds, lateRegLevels, nowMs) {
  if (!nowMs || !Array.isArray(blindStructure) || blindStructure.length === 0) return null;
  const cutoff = Math.min(Number(lateRegLevels) || 0, blindStructure.length - 1);
  const idx = Number(currentLevelIdx) || 0;
  if (idx > cutoff) return null;
  let secs = Math.max(0, Number(remainingSeconds) || 0);
  for (let i = idx + 1; i <= cutoff; i++) {
    const row = blindStructure[i];
    secs += (row?.duration ?? row?.duration_minutes ?? 0) * 60;
  }
  return new Date(nowMs + secs * 1000);
}

const DEFAULT_THEME = {
  background: '#0D192E',
  text: '#FFFFFF',
  accent: '#1981EC',
  blinds: '#FFFFFF',
  headerBg: 'rgba(0,0,0,0.35)',
};

const SCREENS = {
  CLOCK: 'clock',
  PAYOUTS: 'payouts',
  LEADERS: 'leaders',
  SEATING: 'seating',
  SCHEDULE: 'schedule',
  ICM: 'icm',
};

const ROTATABLE_SCREENS = [
  { key: SCREENS.CLOCK, label: 'Clock' },
  { key: SCREENS.PAYOUTS, label: 'Payouts' },
  { key: SCREENS.LEADERS, label: 'Chip Leaders' },
  { key: SCREENS.SEATING, label: 'Seating' },
  { key: SCREENS.SCHEDULE, label: 'Schedule' },
];

export default function ClockDisplay() {
  useEffect(() => { busEmit.sessionStart('commander-tournaments-id-clock-display'); }, []);
  const router = useRouter();
  const { id } = router.query;
  const previewParam = router.query.preview === '1' || router.query.preview === 'true';
  const mutedParam = router.query.muted === '1' || router.query.muted === 'true';
  const presetQueryParam = typeof router.query.preset === 'string' ? router.query.preset : null;

  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [seconds, setSeconds] = useState(null);
  const [showControls, setShowControls] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);
  const [preset, setPreset] = useState(null);
  const [activeScreen, setActiveScreen] = useState(SCREENS.CLOCK);
  const [handTimerActive, setHandTimerActive] = useState(false);
  const [handTimerSeconds, setHandTimerSeconds] = useState(60);
  const [burnInOffset, setBurnInOffset] = useState({ x: 0, y: 0 });
  const [venueId, setVenueId] = useState(null);
  const [isMuted, setIsMuted] = useState(false);
  const [showQr, setShowQr] = useState(true);
  const [publicOrigin, setPublicOrigin] = useState('');
  const [isPublicMode, setIsPublicMode] = useState(false);
  const [actionError, setActionError] = useState(null);

  // Configurable TV multi-screen auto-rotation (defaults initialized from preset or manual toggle)
  const [rotationEnabled, setRotationEnabled] = useState(false);
  const [rotationIntervalSec, setRotationIntervalSec] = useState(15);
  const [rotationScreens, setRotationScreens] = useState([
    SCREENS.CLOCK,
    SCREENS.PAYOUTS,
    SCREENS.LEADERS,
    SCREENS.SEATING,
  ]);
  const rotationUserTouchedRef = useRef(false);

  // Editable ICM/Chop state
  const [editableStacks, setEditableStacks] = useState([]);
  const [chopMode, setChopMode] = useState('icm');
  const [needsPayoutScroll, setNeedsPayoutScroll] = useState(false);
  const [nowMs] = useClientNow({ asNumber: true, intervalMs: 1000 });

  const payoutViewportRef = useRef(null);
  const payoutContentRef = useRef(null);
  const timerRef = useRef(null);
  const handTimerRef = useRef(null);
  useWakeLock();
  const isRunningRef = useRef(false);
  const controlsTimeoutRef = useRef(null);
  const cycleRef = useRef(null);
  const prevLevelRef = useRef(null);
  const lastBreakAlertKeyRef = useRef(null);
  const prevFinalTableRef = useRef(false);
  const audioCtxRef = useRef(null);
  const mutedRef = useRef(false);
  const presetRef = useRef(null);
  const autoAdvanceRetryRef = useRef(null);

  useEffect(() => {
    presetRef.current = preset;
  }, [preset]);

  useEffect(() => {
    if (!actionError) return;
    const t = setTimeout(() => setActionError(null), 5000);
    return () => clearTimeout(t);
  }, [actionError]);

  // Sync mute state with query params
  useEffect(() => {
    mutedRef.current = isMuted || mutedParam || previewParam;
  }, [isMuted, mutedParam, previewParam]);

  // Capture browser origin once mounted (hydration-safe for QR code URL)
  useEffect(() => {
    if (typeof window !== 'undefined') {
      setPublicOrigin(window.location.origin);
    }
  }, []);

  // Close reusable AudioContext on unmount (zero AudioContext leaks)
  useEffect(() => {
    return () => {
      if (audioCtxRef.current) {
        try {
          if (audioCtxRef.current.state !== 'closed') {
            audioCtxRef.current.close().catch(() => {});
          }
        } catch (_err) { /* ignore */ }
        audioCtxRef.current = null;
      }
      if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current);
      if (autoAdvanceRetryRef.current) clearTimeout(autoAdvanceRetryRef.current);
    };
  }, []);

  // Single reusable AudioContext sound engine honoring displayOpts.sound_pack
  const playAlert = useCallback((type, soundPack = 'classic') => {
    if (mutedRef.current || typeof window === 'undefined') return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
        audioCtxRef.current = new AudioCtx();
      }
      const ctx = audioCtxRef.current;
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }

      const now = ctx.currentTime;
      const playTone = (freq, startOffset, duration, waveType = 'sine', peakGain = 0.28) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = waveType;
        osc.frequency.setValueAtTime(freq, now + startOffset);
        osc.connect(gain);
        gain.connect(ctx.destination);
        gain.gain.setValueAtTime(0.001, now + startOffset);
        gain.gain.linearRampToValueAtTime(peakGain, now + startOffset + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + startOffset + duration);
        osc.start(now + startOffset);
        osc.stop(now + startOffset + duration + 0.02);
      };

      const baseFreq = type === 'break' ? 660 : type === 'final' ? 880 : 523.25;
      const pack = soundPack || 'classic';

      if (pack === 'chime' || pack === 'voice') {
        playTone(baseFreq, 0, 0.35, 'sine', 0.25);
        playTone(baseFreq * 1.25, 0.16, 0.4, 'sine', 0.25);
        playTone(baseFreq * 1.5, 0.32, 0.55, 'sine', 0.28);
      } else if (pack === 'bell') {
        playTone(baseFreq, 0, 1.1, 'triangle', 0.3);
        playTone(baseFreq * 2, 0, 0.85, 'sine', 0.14);
      } else if (pack === 'arcade') {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'square';
        osc.frequency.setValueAtTime(baseFreq * 0.8, now);
        osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.6, now + 0.45);
        osc.connect(gain);
        gain.connect(ctx.destination);
        gain.gain.setValueAtTime(0.18, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.5);
        osc.start(now);
        osc.stop(now + 0.52);
      } else {
        playTone(baseFreq, 0, 0.8, 'sine', 0.28);
      }
    } catch (e) {
      console.warn('[App] Handled exception:', e?.message || e);
    }
  }, []);

  // Auto-scroll logic for payouts ticker
  useEffect(() => {
    if (!router.isReady) return;
    if (!payoutViewportRef.current || !payoutContentRef.current) return;
    const checkScroll = () => {
      if (payoutViewportRef.current && payoutContentRef.current) {
        const scrollH = payoutContentRef.current.scrollHeight;
        const clientH = payoutViewportRef.current.clientHeight;
        const singleListHeight = payoutContentRef.current.classList.contains('payout-ticker') ? (scrollH / 2) : scrollH;
        const needsScroll = singleListHeight > clientH + 5;
        setNeedsPayoutScroll(prev => (prev !== needsScroll ? needsScroll : prev));
      }
    };
    checkScroll();
    const timeoutMsg = setTimeout(checkScroll, 100);
    let observer;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(checkScroll);
      if (payoutViewportRef.current) observer.observe(payoutViewportRef.current);
    }
    return () => {
      clearTimeout(timeoutMsg);
      if (observer) observer.disconnect();
    };
  }, [router.isReady, activeScreen, data?.stats?.players_remaining, data?.tournament?.payout_structure, data?.stats?.payouts]);

  // Burn-in prevention
  useEffect(() => {
    const displayOpts = preset?.display_options || {};
    if (!displayOpts.burn_in_prevention) return;
    const interval = setInterval(() => {
      setBurnInOffset({ x: Math.random() * 4 - 2, y: Math.random() * 4 - 2 });
    }, 30000);
    return () => clearInterval(interval);
  }, [preset]);

  // Hydrate default rotation settings from clock preset unless staff customized them live
  useEffect(() => {
    if (!preset || rotationUserTouchedRef.current) return;
    const opts = preset.display_options || {};
    if (opts.screen_cycle_enabled) {
      const list = [SCREENS.CLOCK];
      if (opts.show_payouts !== false) list.push(SCREENS.PAYOUTS);
      list.push(SCREENS.LEADERS);
      if (opts.show_seating) list.push(SCREENS.SEATING);
      if (opts.show_schedule_preview) list.push(SCREENS.SCHEDULE);
      setRotationScreens(list);
      setRotationIntervalSec(Number(opts.screen_cycle_interval) || 15);
      setRotationEnabled(true);
    }
  }, [preset]);

  // Configurable multi-screen auto-rotation
  useEffect(() => {
    if (cycleRef.current) clearInterval(cycleRef.current);
    if (!rotationEnabled || rotationScreens.length <= 1) return;
    const intervalMs = Math.max(5, Number(rotationIntervalSec) || 15) * 1000;
    cycleRef.current = setInterval(() => {
      setActiveScreen((current) => {
        const curIdx = rotationScreens.indexOf(current);
        const nextIdx = curIdx >= 0 ? (curIdx + 1) % rotationScreens.length : 0;
        return rotationScreens[nextIdx];
      });
    }, intervalMs);
    return () => {
      if (cycleRef.current) clearInterval(cycleRef.current);
    };
  }, [rotationEnabled, rotationScreens, rotationIntervalSec]);

  // Fetch clock preset
  const fetchPreset = useCallback(async (presetId) => {
    try {
      const json = await commanderFetchJSON('/api/commander/clock-presets', {});
      if (json?.success) {
        const list = asArray(json.data);
        const found = list.find(p => p.id === presetId);
        // Saved colours are read through normalizeSdColor (#SMARTERDESIGN).
        if (found) setPreset(normalizeClockPreset(found));
      }
    } catch (err) {
      console.warn(err);
    }
  }, []);

  // Load explicit ?preset=<id> query parameter if provided
  useEffect(() => {
    if (router.isReady && presetQueryParam) {
      fetchPreset(presetQueryParam);
    }
  }, [router.isReady, presetQueryParam, fetchPreset]);

  // Fetch floor-view data with unauthenticated public TV fallback on 401/403
  const fetchData = useCallback(async (signal) => {
    if (!id) return;
    const fetchOpts = signal ? { signal } : {};
    try {
      const res = await commanderFetch(
        `/api/commander/tournaments/${id}/floor-view?include=tournament,clock,stats,stacks,alerts,tables`,
        fetchOpts
      );
      const json = await res.json().catch(() => null);
      let payload = null;
      let publicFallbackUsed = false;

      if (res.ok && json?.success) {
        payload = apiData(json);
        setIsPublicMode(false);
      } else if (res.status === 401 || res.status === 403) {
        // Unauthenticated wall/lobby TV fallback using public endpoints
        const [tRes, cRes] = await Promise.all([
          fetch(`/api/commander/tournaments/${id}`, fetchOpts).then(r => r.json()).catch(() => null),
          fetch(`/api/commander/tournaments/${id}/clock?include=chips,payouts`, fetchOpts).then(r => r.json()).catch(() => null),
        ]);
        const tData = apiData(tRes);
        const cData = apiData(cRes);
        const tObj = asObject(tData.tournament);
        const cTourney = asObject(cData.tournament);
        const mergedTourney = { ...cTourney, ...tObj };
        if ((tRes?.success || cRes?.success) && (mergedTourney.id || mergedTourney.name)) {
          publicFallbackUsed = true;
          setIsPublicMode(true);
          const clockInfo = asObject(cData.clock);
          const curBlind = cData.currentBlind || null;
          const nxtBlind = cData.nextBlind || null;
          const pubPayouts = asObject(cData.payouts);
          const pubChips = asObject(cData.chips);
          const clockStatus = clockInfo.isRunning
            ? 'running'
            : (clockInfo.isPaused ? 'paused' : 'not_started');

          payload = {
            tournament: mergedTourney,
            clock: {
              current_level: mergedTourney.current_level ?? 0,
              display_level: curBlind?.level,
              current_blinds: curBlind ? {
                small_blind: curBlind.smallBlind,
                big_blind: curBlind.bigBlind,
                ante: curBlind.ante || 0,
                duration: curBlind.duration || 0,
                is_break: Boolean(curBlind.isBreak),
                label: curBlind.label || null,
              } : {},
              next_blinds: nxtBlind ? {
                small_blind: nxtBlind.smallBlind,
                big_blind: nxtBlind.bigBlind,
                ante: nxtBlind.ante || 0,
                duration: nxtBlind.duration || 0,
                is_break: Boolean(nxtBlind.isBreak),
                label: nxtBlind.label || null,
              } : {},
              clock_state: {
                status: clockStatus,
                remaining_seconds: clockInfo.timeRemaining ?? 0,
                levelStartedAt: clockInfo.levelStartedAt || null,
              },
            },
            stats: {
              total_entries: mergedTourney.current_entries ?? 0,
              players_remaining: mergedTourney.players_remaining ?? 0,
              total_chips: mergedTourney.total_chips_in_play ?? 0,
              prize_pool: pubPayouts.prize_pool ?? mergedTourney.actual_prizepool ?? 0,
              overlay_amount: pubPayouts.overlay_amount ?? 0,
              payouts: asArray(pubPayouts.places),
              player_stacks: asArray(pubChips.players).map(p => ({
                name: p.player_name || 'Player',
                chips: p.chips || 0,
              })),
            },
            alerts: {
              on_break: Boolean(curBlind?.isBreak),
              hand_for_hand: false,
              final_table: mergedTourney.status === 'final_table',
            },
            currentMessage: cData.currentMessage || null,
            tables: [],
          };
        }
      }

      if (!payload) {
        const errMsg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || `Unable To Load Tournament Clock (${res.status})`);
        setLoadError(errMsg);
        return;
      }

      setData(payload);
      setLoadError(null);

      const tourney = asObject(payload.tournament);
      const clockObj = asObject(payload.clock);
      const alertsObj = asObject(payload.alerts);
      if (tourney.venue_id) setVenueId(tourney.venue_id);

      const cs = asObject(clockObj.clock_state);
      if (cs.remaining_seconds !== undefined && cs.remaining_seconds > 0) {
        setSeconds(prev => {
          if (cs.status !== 'running') return cs.remaining_seconds;
          if (prev == null || Math.abs(prev - cs.remaining_seconds) > 3) return cs.remaining_seconds;
          return prev;
        });
      } else if (cs.remaining_seconds === 0 || cs.remaining_seconds === undefined) {
        if (cs.status !== 'running') {
          const blindStructure = parseBlinds(tourney.blind_structure);
          const currentLvl = clockObj.current_level || 0;
          const levelData = blindStructure[currentLvl];
          const levelMinutes = levelData ? (levelData.duration ?? levelData.duration_minutes ?? 0) : 0;
          if (levelMinutes > 0) {
            setSeconds(levelMinutes * 60);
          }
        }
      }
      isRunningRef.current = cs.status === 'running';

      // Sound alerts - strictly edge-detected so break chime fires ONCE per break transition
      const currentLevel = clockObj.current_level;
      const displayOpts = presetRef.current?.display_options || {};
      const soundPack = displayOpts.sound_pack || 'classic';
      const onBreakNow = Boolean(alertsObj.on_break) || tourney.status === 'break';
      const breakKey = buildBreakAlertKey(currentLevel, onBreakNow);
      const isFinalTableNow = Boolean(alertsObj.final_table) || tourney.status === 'final_table';

      if (prevLevelRef.current !== null && currentLevel !== prevLevelRef.current) {
        if (displayOpts.sound_level_change !== false) {
          playAlert('level', soundPack);
        }
      }
      if (breakKey && breakKey !== lastBreakAlertKeyRef.current) {
        // Fire only when entering a break (after initial load or level transition)
        if (prevLevelRef.current !== null && displayOpts.sound_break !== false) {
          playAlert('break', soundPack);
        }
        lastBreakAlertKeyRef.current = breakKey;
      } else if (!breakKey) {
        lastBreakAlertKeyRef.current = null;
      }
      if (isFinalTableNow && !prevFinalTableRef.current && prevLevelRef.current !== null) {
        if (displayOpts.sound_final_table !== false) {
          playAlert('final', soundPack);
        }
      }
      prevFinalTableRef.current = isFinalTableNow;
      prevLevelRef.current = currentLevel;

      // Load preset if tournament has clock_preset_id and no ?preset query override (staff mode only)
      const presetId = presetQueryParam || tourney.clock_preset_id || tourney.settings?.clock_preset_id;
      if (!publicFallbackUsed && !presetRef.current && presetId) {
        fetchPreset(presetId);
      }
    } catch (err) {
      if (err.name !== 'AbortError') {
        console.warn(err);
        setLoadError('Connection Error Loading Tournament Clock.');
      }
    }
  }, [id, presetQueryParam, fetchPreset, playAlert]);

  // Initial fetch
  useEffect(() => {
    if (!router.isReady || !id) return;
    const controller = new AbortController();
    fetchData(controller.signal);
    return () => { controller.abort(); };
  }, [router.isReady, id, fetchData]);

  // Instant Real-Time Synchronization + adaptive fallback poll
  useCommanderSync(venueId, () => fetchData(), {
    entities: ['tournaments'],
    poll: { fastMs: 3000, slowMs: 15000 }
  });

  // Countdown tick
  useEffect(() => {
    if (timerRef.current) clearInterval(timerRef.current);
    const status = data?.clock?.clock_state?.status;
    isRunningRef.current = status === 'running';
    if (status === 'running') {
      timerRef.current = setInterval(() => {
        if (isRunningRef.current) {
          setSeconds(prev => (prev > 0 ? prev - 1 : 0));
        }
      }, 1000);
    }
    return () => { if (timerRef.current) clearInterval(timerRef.current); };
  }, [data?.clock?.clock_state?.status]);

  // Auto-advance level when timer hits 0 (suppressed in ?preview=1 iframe mode or public read-only TV mode)
  useEffect(() => {
    if (previewParam || isPublicMode) return;
    if (seconds === 0 && isRunningRef.current && !actionLoading && data?.clock?.clock_state?.status === 'running') {
      const blindStructure = parseBlinds(data?.tournament?.blind_structure);
      const currentLevelIdx = data?.clock?.current_level ?? 0;
      const isLastLevel = currentLevelIdx >= blindStructure.length - 1;

      isRunningRef.current = false;

      if (isLastLevel) {
        const lastRow = blindStructure[currentLevelIdx];
        const lastLevelDuration = lastRow?.duration ?? lastRow?.duration_minutes ?? 20;
        setSeconds(lastLevelDuration * 60);
      }

      clockAction('next_level', isLastLevel, { from_level: currentLevelIdx }).then((ok) => {
        if (!ok) {
          // Do not permanently freeze the display at 0:00 if auto-advance fails transiently
          if (autoAdvanceRetryRef.current) clearTimeout(autoAdvanceRetryRef.current);
          autoAdvanceRetryRef.current = setTimeout(() => {
            isRunningRef.current = true;
            fetchData();
          }, 3000);
        }
      });
    }
  }, [previewParam, isPublicMode, seconds, actionLoading, data?.clock?.clock_state?.status]);

  // Hand timer tick
  useEffect(() => {
    if (handTimerRef.current) clearInterval(handTimerRef.current);
    if (handTimerActive && handTimerSeconds > 0) {
      handTimerRef.current = setInterval(() => {
        setHandTimerSeconds(prev => {
          if (prev <= 1) {
            setHandTimerActive(false);
            playAlert('break', preset?.display_options?.sound_pack || 'classic');
            return 0;
          }
          return prev - 1;
        });
      }, 1000);
    }
    return () => { if (handTimerRef.current) clearInterval(handTimerRef.current); };
  }, [handTimerActive, handTimerSeconds, playAlert, preset]);

  // Clock action handler - returns true on success/409, false on failure
  const clockAction = async (action, skipSecondsOverride = false, extraBody = {}) => {
    if (!id || actionLoading) return false;
    setActionLoading(true);
    setActionError(null);
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${id}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...extraBody })
      });
      if (res.status === 409) {
        fetchData();
        setActionLoading(false);
        return true;
      }
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        const errMsg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || `Clock Action Failed (${res.status})`);
        setActionError(errMsg);
        setActionLoading(false);
        return false;
      }
      const res2 = await commanderFetch(
        `/api/commander/tournaments/${id}/floor-view?include=tournament,clock,stats,stacks,alerts,tables`,
        {}
      );
      if (res2.ok) {
        const json2 = await res2.json().catch(() => null);
        if (json2?.success) {
          const payload2 = apiData(json2);
          setData(payload2);
          const cs = asObject(asObject(payload2.clock).clock_state);
          if (!skipSecondsOverride && cs.remaining_seconds !== undefined && cs.remaining_seconds > 0) {
            setSeconds(cs.remaining_seconds);
          }
          isRunningRef.current = cs.status === 'running';
        }
      }
      broadcastChange('tournaments');
      setActionLoading(false);
      return true;
    } catch (err) {
      console.warn('Clock action error:', err);
      setActionError('Clock Action Failed. Retrying Sync...');
      setActionLoading(false);
      return false;
    }
  };

  const toggleControls = (e) => {
    e.stopPropagation();
    setShowControls(prev => !prev);
    if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current);
    controlsTimeoutRef.current = setTimeout(() => setShowControls(false), 12000);
  };

  const toggleRotationScreen = (screenKey) => {
    rotationUserTouchedRef.current = true;
    setRotationScreens((prev) => {
      if (prev.includes(screenKey)) {
        if (prev.length <= 1) return prev; // Keep at least one screen
        return prev.filter((k) => k !== screenKey);
      }
      return [...prev, screenKey];
    });
  };

  const goFullscreen = () => {
    if (!previewParam) document.documentElement.requestFullscreen?.();
  };

  if (!data && loadError) {
    return (
      <>
        <SEOHead title="Commander - Clock Display" description="Club Commander Poker Room Management Tool." noindex={true} />
        <div style={S.loading}>
          <div style={{ textAlign: 'center', maxWidth: 480, padding: 32, background: '#0A1829', border: '2px solid #445E77', borderRadius: 16 }}>
            <p style={{ color: '#EF4444', fontSize: 22, fontWeight: 700, marginBottom: 12 }}>Clock Display Unavailable</p>
            <p style={{ color: '#BDD0E2', fontSize: 16, marginBottom: 24 }}>{loadError}</p>
            <button
              type="button"
              onClick={() => { setLoadError(null); fetchData(); }}
              style={{
                padding: '12px 28px',
                borderRadius: 10,
                border: '2px solid #1981EC',
                background: '#0C55C0',
                color: '#FFFFFF',
                fontSize: 16,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Try Again
            </button>
          </div>
        </div>
      </>
    );
  }

  if (!data) {
    return (
      <>
        <SEOHead title="Commander - Clock Display" description="Club Commander Poker Room Management Tool." noindex={true} />
        <div style={S.loading}>
          <p style={{ color: '#FFFFFF', fontSize: 24, fontFamily: 'Inter, sans-serif' }}>Loading Tournament Clock...</p>
        </div>
      </>
    );
  }

  const t = asObject(data.tournament);
  const clock = asObject(data.clock);
  const stats = asObject(data.stats);
  const alerts = asObject(data.alerts);
  const tablesList = asArray(data.tables);

  // Honor settings.clock_color when no preset overrides theme.background
  const clockColorKey = t.clock_color || t.settings?.clock_color || 'navy';
  const colorBg = CLOCK_COLOR_BACKGROUNDS[clockColorKey] || DEFAULT_THEME.background;
  const rawTheme = {
    ...DEFAULT_THEME,
    background: colorBg,
    ...(preset?.theme || {}),
  };
  const theme = {
    background: normalizeSdColor(rawTheme.background, DEFAULT_THEME.background),
    text: normalizeSdColor(rawTheme.text, DEFAULT_THEME.text),
    accent: normalizeSdColor(rawTheme.accent, DEFAULT_THEME.accent),
    blinds: normalizeSdColor(rawTheme.blinds, DEFAULT_THEME.blinds),
    headerBg: rawTheme.headerBg || DEFAULT_THEME.headerBg,
  };

  const displayOpts = {
    show_prize_pool: true,
    show_payouts: true,
    show_icm: false,
    show_chip_chop: false,
    show_chip_colors: false,
    show_next_round: true,
    show_schedule_preview: false,
    show_seating: false,
    ...(preset?.display_options || {}),
  };

  // Chip leaders - copy before sort so state is never mutated in place
  const uniqueLeaders = [];
  const seenNames = new Set();
  for (const p of [...asArray(stats.player_stacks)].sort((a, b) => (b.chips || 0) - (a.chips || 0))) {
    if (p.chips > 0 && !seenNames.has(p.name)) {
      seenNames.add(p.name);
      uniqueLeaders.push(p);
    }
  }
  const chipLeaders = uniqueLeaders.slice(0, 20);

  const blinds = asObject(clock.current_blinds);
  const nextBlinds = asObject(clock.next_blinds);
  const afterBreakBlinds = clock.after_break_blinds || null;
  const clockState = asObject(clock.clock_state);

  // Active staff floor announcement banner (from message.js)
  const currentMessage = data.currentMessage || clockState.current_message || null;
  const messageActive = Boolean(
    currentMessage &&
    currentMessage.text &&
    (!currentMessage.expires_at || !nowMs || new Date(currentMessage.expires_at).getTime() > nowMs)
  );
  const messageStyleMap = {
    alert: { bg: 'rgba(239, 68, 68, 0.28)', border: '#EF4444', badge: 'Alert' },
    hand_for_hand: { bg: 'rgba(239, 68, 68, 0.28)', border: '#EF4444', badge: 'Hand-For-Hand' },
    break_table: { bg: 'rgba(34, 211, 238, 0.22)', border: '#22D3EE', badge: 'Table Break' },
    info: { bg: 'rgba(56, 189, 248, 0.22)', border: '#38BDF8', badge: 'Notice' },
    announcement: { bg: 'rgba(25, 129, 236, 0.28)', border: '#1981EC', badge: 'Announcement' },
  };
  const msgStyle = messageStyleMap[currentMessage?.type] || messageStyleMap.announcement;

  const displaySeconds = seconds ?? clockState.remaining_seconds ?? 0;
  const isBreak = Boolean(alerts.on_break) || t.status === 'break';
  const isH4H = Boolean(alerts.hand_for_hand) || t.status === 'hand_for_hand';
  const blindStructure = parseBlinds(t.blind_structure);
  const currentLevelIdx = clock.current_level || 0;
  const currentRow = blindStructure[currentLevelIdx] || null;
  const rowIsBreak = Boolean(currentRow?.is_break);
  const currentLevel = clock.display_level ?? (blindStructure.length
    ? blindStructure.slice(0, currentLevelIdx + 1).filter(l => !l.is_break).length
    : currentLevelIdx + 1);

  const totalEntries = stats.total_entries || 0;
  const playersIn = stats.players_remaining ?? 0;
  const totalRebuys = stats.total_rebuys || 0;
  const totalChips = stats.total_chips || totalEntries * (t.starting_chips || 1500);
  const avgStack = playersIn > 0 ? Math.round(totalChips / playersIn) : 0;
  const prizePool = stats.prize_pool || 0;
  const payouts = asArray(t.payout_structure).length > 0
    ? asArray(t.payout_structure)
    : (asArray(t.custom_payouts).length > 0 ? asArray(t.custom_payouts) : asArray(stats.payouts));

  const remainingPayouts = playersIn > 0 ? payouts.filter((_, i) => i < playersIn) : payouts;

  // Next break calculation
  let nextBreakSec = clockState.next_break_seconds;
  if (!nextBreakSec && blindStructure.length > 0) {
    const hasFutureBreak = blindStructure.some((l, i) => i > currentLevelIdx && l.is_break);
    if (hasFutureBreak) {
      let secsUntilBreak = displaySeconds;
      for (let i = currentLevelIdx + 1; i < blindStructure.length; i++) {
        if (blindStructure[i].is_break) break;
        secsUntilBreak += (blindStructure[i].duration ?? blindStructure[i].duration_minutes ?? 0) * 60;
      }
      nextBreakSec = secsUntilBreak > 0 ? secsUntilBreak : null;
    } else {
      nextBreakSec = null;
    }
  }

  const prizeAmounts = payouts.map(p => resolvePayoutAmount(p, prizePool));
  const playAction = resolveClockPlayAction(t.status, clockState.status);
  const playLabel = playAction === 'pause' ? 'Pause' : playAction === 'start' ? 'Start Clock' : 'Resume';

  const bgStyle = displayOpts.background_image_url
    ? { backgroundImage: `url(${displayOpts.background_image_url})`, backgroundSize: 'cover', backgroundPosition: 'center' }
    : { background: `linear-gradient(180deg, ${theme.background} 0%, ${adjustColor(theme.background, -20)} 100%)` };

  const top3Leaders = chipLeaders.slice(0, 3);
  const top20Leaders = chipLeaders.slice(0, 20);
  const chipDenoms = asArray(displayOpts.chip_denominations);

  const publicPageUrl = publicOrigin && id
    ? `${publicOrigin}/commander/tournaments/${id}/public`
    : '';
  const qrImageUrl = publicPageUrl
    ? `https://api.qrserver.com/v1/create-qr-code/?size=140x140&data=${encodeURIComponent(publicPageUrl)}&bgcolor=ffffff&color=040D18`
    : '';

  const effectiveMuted = isMuted || mutedParam || previewParam;

  return (
    <>
      <SEOHead title="Commander - Clock Display" description="Club Commander Poker Room Management Tool." noindex={true} />

      <InlineStyle css={`
        html, body { overflow: hidden !important; overscroll-behavior: none !important; }
        @keyframes payoutTickerScroll {
          0% { transform: translateY(-50%); }
          100% { transform: translateY(0); }
        }
        .payout-ticker {
          animation: payoutTickerScroll 15s linear infinite;
        }
        @keyframes sportsTickerScroll {
          0% { transform: translateX(0); }
          100% { transform: translateX(-50%); }
        }
        .sports-ticker {
          animation: sportsTickerScroll 75s linear infinite;
        }
        @keyframes announceTickerScroll {
          0% { transform: translateX(0); }
          100% { transform: translateX(-50%); }
        }
        .announce-ticker {
          animation: announceTickerScroll 24s linear infinite;
        }
      `} />

      <div
        style={{
          ...S.container,
          ...bgStyle,
          color: theme.text,
          transform: `translate(${burnInOffset.x}px, ${burnInOffset.y}px)`
        }}
        onClick={goFullscreen}
      >
        {/* ===== CLOCK ACTION ERROR NOTICE ===== */}
        {actionError && (
          <div
            role="alert"
            style={{
              position: 'fixed',
              bottom: 24,
              right: 24,
              zIndex: 9999,
              background: 'rgba(239, 68, 68, 0.92)',
              color: '#FFFFFF',
              padding: '10px 16px',
              borderRadius: 10,
              fontSize: 14,
              fontWeight: 700,
              border: '1px solid #FCA5A5',
            }}
          >
            {actionError}
          </div>
        )}

        {/* ===== HAND TIMER OVERLAY ===== */}
        {handTimerActive && (
          <div style={S.handTimerOverlay} onClick={(e) => { e.stopPropagation(); setHandTimerActive(false); }}>
            <div style={S.handTimerBox}>
              <div style={{ fontSize: 16, fontWeight: 700, letterSpacing: 2, opacity: 0.75, marginBottom: 4 }}>PLAYER ON THE CLOCK</div>
              <div style={{ fontSize: 96, fontWeight: 800, fontFamily: "var(--font-inter), 'Segoe UI', sans-serif", fontFeatureSettings: "'zero' 0", color: handTimerSeconds <= 10 ? '#EF4444' : '#FFFFFF' }}>
                {handTimerSeconds}
              </div>
              <div style={{ fontSize: 14, opacity: 0.6, marginTop: 4 }}>Click To Dismiss</div>
            </div>
          </div>
        )}

        {/* ===== MANAGEMENT & TV KIOSK CONTROLS ===== */}
        {showControls && (
          <div style={S.controlBar} onClick={e => e.stopPropagation()}>
            <button
              type="button"
              style={{ ...S.controlBtn, background: 'rgba(239,68,68,0.3)', borderColor: '#EF4444' }}
              onClick={() => clockAction('prev_level')}
              disabled={actionLoading}
            >
              Prev Level
            </button>
            <button
              type="button"
              style={{
                ...S.controlBtn,
                ...S.controlBtnPrimary,
                background: playAction === 'pause' ? 'rgba(34, 211, 238, 0.3)' : 'rgba(49, 162, 76, 0.35)',
                borderColor: playAction === 'pause' ? '#22D3EE' : '#31A24C',
              }}
              onClick={() => clockAction(playAction)}
              disabled={actionLoading}
            >
              {playLabel}
            </button>
            <button
              type="button"
              style={{ ...S.controlBtn, background: 'rgba(25, 129, 236, 0.3)', borderColor: '#1981EC' }}
              onClick={() => clockAction('next_level', false, { from_level: currentLevelIdx })}
              disabled={actionLoading}
            >
              Next Level
            </button>
            <button
              type="button"
              style={{ ...S.controlBtn, background: 'rgba(90, 169, 255, 0.3)', borderColor: '#5AA9FF' }}
              onClick={() => { setHandTimerSeconds(60); setHandTimerActive(true); }}
            >
              Hand Timer
            </button>

            {/* Screen Switcher */}
            <div style={{ display: 'flex', gap: 4, marginLeft: 8, flexWrap: 'wrap' }}>
              {[
                { key: SCREENS.CLOCK, label: 'Clock' },
                { key: SCREENS.PAYOUTS, label: 'Payouts' },
                { key: SCREENS.LEADERS, label: 'Leaders' },
                { key: SCREENS.SEATING, label: 'Seating' },
                { key: SCREENS.SCHEDULE, label: 'Schedule' },
                { key: SCREENS.ICM, label: 'ICM' },
              ].map(({ key, label }) => (
                <button
                  type="button"
                  key={key}
                  onClick={() => setActiveScreen(key)}
                  style={{
                    ...S.controlBtn,
                    padding: '8px 12px',
                    fontSize: 13,
                    background: activeScreen === key ? 'rgba(25, 129, 236, 0.45)' : 'rgba(255,255,255,0.1)',
                    borderColor: activeScreen === key ? '#1981EC' : 'rgba(255,255,255,0.2)',
                  }}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* Auto-Rotation Kiosk Controls */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginLeft: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() => {
                  rotationUserTouchedRef.current = true;
                  setRotationEnabled(prev => !prev);
                }}
                style={{
                  ...S.controlBtn,
                  padding: '8px 12px',
                  fontSize: 13,
                  background: rotationEnabled ? 'rgba(49, 162, 76, 0.35)' : 'rgba(255,255,255,0.1)',
                  borderColor: rotationEnabled ? '#31A24C' : 'rgba(255,255,255,0.2)',
                }}
              >
                {rotationEnabled ? `Auto-Rotate: On (${rotationIntervalSec}s)` : 'Auto-Rotate: Off'}
              </button>
              {rotationEnabled && (
                <>
                  {[10, 15, 30].map((sec) => (
                    <button
                      type="button"
                      key={sec}
                      onClick={() => { rotationUserTouchedRef.current = true; setRotationIntervalSec(sec); }}
                      style={{
                        ...S.controlBtn,
                        padding: '6px 10px',
                        fontSize: 12,
                        background: rotationIntervalSec === sec ? 'rgba(34, 211, 238, 0.3)' : 'rgba(255,255,255,0.08)',
                        borderColor: rotationIntervalSec === sec ? '#22D3EE' : 'rgba(255,255,255,0.2)',
                      }}
                    >
                      {sec}s
                    </button>
                  ))}
                  {ROTATABLE_SCREENS.map(({ key, label }) => {
                    const included = rotationScreens.includes(key);
                    return (
                      <button
                        type="button"
                        key={`rot-${key}`}
                        onClick={() => toggleRotationScreen(key)}
                        style={{
                          ...S.controlBtn,
                          padding: '6px 10px',
                          fontSize: 12,
                          background: included ? 'rgba(25, 129, 236, 0.3)' : 'rgba(255,255,255,0.05)',
                          borderColor: included ? '#86DAFF' : 'rgba(255,255,255,0.15)',
                          opacity: included ? 1 : 0.55,
                        }}
                      >
                        {included ? '✓ ' : ''}{label}
                      </button>
                    );
                  })}
                </>
              )}
              <button
                type="button"
                onClick={() => setIsMuted(prev => !prev)}
                style={{
                  ...S.controlBtn,
                  padding: '8px 12px',
                  fontSize: 13,
                  background: effectiveMuted ? 'rgba(239, 68, 68, 0.25)' : 'rgba(255,255,255,0.1)',
                  borderColor: effectiveMuted ? '#EF4444' : 'rgba(255,255,255,0.2)',
                }}
              >
                {effectiveMuted ? 'Sound: Muted' : 'Sound: On'}
              </button>
              <button
                type="button"
                onClick={() => setShowQr(prev => !prev)}
                style={{
                  ...S.controlBtn,
                  padding: '8px 12px',
                  fontSize: 13,
                  background: showQr ? 'rgba(34, 211, 238, 0.25)' : 'rgba(255,255,255,0.1)',
                  borderColor: showQr ? '#22D3EE' : 'rgba(255,255,255,0.2)',
                }}
              >
                {showQr ? 'QR: On' : 'QR: Off'}
              </button>
            </div>
          </div>
        )}

        {/* ===== HEADER ===== */}
        <div style={{ ...S.header, background: theme.headerBg, borderBottomColor: theme.accent }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 14 }}>
            {displayOpts.logo_url && <img src={displayOpts.logo_url} alt="Venue Logo" style={{ height: 36 }} loading="lazy" />}
            <div style={{ ...S.headerTitle, fontSize: 42, textTransform: 'uppercase', color: theme.text }}>
              {t.name || 'Tournament'}
            </div>
            {rotationEnabled && (
              <span style={{
                padding: '4px 12px',
                borderRadius: 999,
                fontSize: 13,
                fontWeight: 700,
                background: 'rgba(25, 129, 236, 0.25)',
                border: '1px solid #86DAFF',
                color: '#86DAFF',
              }}>
                {ROTATABLE_SCREENS.find(s => s.key === activeScreen)?.label || 'Clock'}
              </span>
            )}
          </div>
        </div>

        {/* ===== FULL-WIDTH CUSTOM ANNOUNCEMENT TICKER ===== */}
        {messageActive && (
          <div
            role="status"
            style={{
              ...S.messageBanner,
              background: msgStyle.bg,
              borderBottomColor: msgStyle.border,
            }}
          >
            {currentMessage.text.length > 65 ? (
              <div style={{ overflow: 'hidden', whiteSpace: 'nowrap', width: '100%' }}>
                <div className="announce-ticker" style={{ display: 'inline-flex', gap: 48 }}>
                  <span>
                    <strong style={{ color: msgStyle.border, marginRight: 12 }}>[{msgStyle.badge.toUpperCase()}]</strong>
                    {currentMessage.text}
                  </span>
                  <span>
                    <strong style={{ color: msgStyle.border, marginRight: 12 }}>[{msgStyle.badge.toUpperCase()}]</strong>
                    {currentMessage.text}
                  </span>
                </div>
              </div>
            ) : (
              <div>
                <span style={{ color: msgStyle.border, marginRight: 12, fontSize: 22 }}>[{msgStyle.badge.toUpperCase()}]</span>
                <span>{currentMessage.text}</span>
              </div>
            )}
          </div>
        )}

        {/* ===== MAIN CONTENT - SCREEN SWITCHER ===== */}
        {activeScreen === SCREENS.CLOCK && (
          <>
            <div style={S.main}>
              {/* LEFT - Stats */}
              <div style={S.leftPanel}>
                <StatCell label="Round" value={(isBreak || rowIsBreak) ? (currentRow?.label || 'Break') : currentLevel} accent={theme.accent} text={theme.text} />
                <StatCell label="Entries" value={totalEntries} accent={theme.accent} text={theme.text} />
                <StatCell label="Players In" value={playersIn} accent={theme.accent} text={theme.text} />
                {t.allows_rebuys && <StatCell label="Rebuys" value={totalRebuys} accent={theme.accent} text={theme.text} />}
                <StatCell label="Chip Count" value={formatChipCount(totalChips)} accent={theme.accent} text={theme.text} />
                <StatCell label="Avg Stack" value={formatChipCount(avgStack)} accent={theme.accent} text={theme.text} />
                {displayOpts.show_prize_pool !== false && (
                  <StatCell label="Total Pot" value={formatMoney(prizePool)} accent={theme.accent} text={theme.text} />
                )}
                {(stats.overlay_amount || 0) > 0 && (
                  <StatCell label="Overlay" value={formatMoney(stats.overlay_amount)} accent={theme.accent} text={theme.text} />
                )}
              </div>

              {/* CENTER - Clock + Blinds + Next Round + Top 3 Leaders */}
              <div style={S.centerPanel}>
                <div style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center', width: '100%' }}>
                  {isH4H && <div style={S.h4hBanner}>HAND FOR HAND</div>}
                  {isBreak && !isH4H && <div style={S.breakBanner}>BREAK</div>}

                  <div style={{ ...S.timer, color: theme.text, cursor: 'pointer' }} onClick={toggleControls}>
                    {formatClock(displaySeconds)}
                  </div>

                  {clockState.status === 'paused' && !['scheduled', 'registration', 'registering'].includes(t.status) && (
                    <div style={S.pausedBanner}>PAUSED</div>
                  )}
                  {['scheduled', 'registration', 'registering'].includes(t.status) && clockState.status !== 'running' && (
                    <div style={S.pausedBanner}>REGISTRATION OPEN</div>
                  )}
                </div>

                <div style={S.blindsBlock}>
                  <div style={{ ...S.blindsLabel, color: theme.blinds }}>Blinds</div>
                  <div style={{ ...S.blindsValue, color: theme.blinds }}>
                    {(blinds.small_blind || 0).toLocaleString()} / {(blinds.big_blind || 0).toLocaleString()}
                  </div>
                  {(blinds.ante || 0) > 0 && (
                    <div style={{ ...S.blindsAnte, color: theme.accent }}>
                      BB Ante: {(blinds.ante || 0).toLocaleString()}
                    </div>
                  )}
                </div>

                {/* Late Reg indicator */}
                {t.late_registration_levels > 0 && (
                  <div style={{ width: '100%', textAlign: 'center', padding: '5px 8px', fontSize: 19, fontWeight: 700, flexShrink: 0 }}>
                    {stats.late_reg_open ? (() => {
                      const closeAt = lateRegCloseDate(blindStructure, currentLevelIdx, displaySeconds, t.late_registration_levels, nowMs);
                      return (
                        <>
                          <span style={{ color: '#31A24C' }}>Late Reg Open</span>
                          {closeAt && (
                            <span style={{ opacity: 0.75, marginLeft: 10 }}>
                              Closes ~{closeAt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
                            </span>
                          )}
                        </>
                      );
                    })() : (
                      <span style={{ color: '#BDD0E2', opacity: 0.75 }}>Late Reg Closed</span>
                    )}
                  </div>
                )}

                {displayOpts.show_next_round !== false && Object.keys(nextBlinds).length > 0 && (
                  <div style={S.nextRound}>
                    {nextBlinds.is_break ? (
                      <>
                        <div><strong>Next Round</strong> - BREAK ({nextBlinds.duration ?? nextBlinds.duration_minutes ?? 0} Min)</div>
                        {afterBreakBlinds && (
                          <div style={{ fontSize: '0.78em', opacity: 0.75, marginTop: 4 }}>
                            After Break: {(afterBreakBlinds.small_blind || 0).toLocaleString()} / {(afterBreakBlinds.big_blind || 0).toLocaleString()}
                            {(afterBreakBlinds.ante || 0) > 0 && <> - BB Ante: {(afterBreakBlinds.ante || 0).toLocaleString()}</>}
                          </div>
                        )}
                      </>
                    ) : (
                      <>
                        <strong>Next Round</strong> - Blinds: {(nextBlinds.small_blind || 0).toLocaleString()} / {(nextBlinds.big_blind || 0).toLocaleString()}
                        {(nextBlinds.ante || 0) > 0 && <> | BB Ante: {(nextBlinds.ante || 0).toLocaleString()}</>}
                      </>
                    )}
                  </div>
                )}

                {/* Optional Chip Denominations Strip */}
                {displayOpts.show_chip_colors && chipDenoms.length > 0 && (
                  <div style={{ display: 'flex', justifyContent: 'center', gap: 12, padding: '6px 12px', flexWrap: 'wrap', background: 'rgba(0,0,0,0.2)', borderTop: '1px solid rgba(255,255,255,0.1)' }}>
                    {chipDenoms.map((ch, idx) => (
                      <div key={idx} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 15, fontWeight: 700 }}>
                        <span style={{ width: 16, height: 16, borderRadius: '50%', background: normalizeSdColor(ch.color, '#86DAFF'), border: '2px solid rgba(255,255,255,0.6)', display: 'inline-block' }} />
                        <span>{ch.label || Number(ch.value || 0).toLocaleString()}</span>
                      </div>
                    ))}
                  </div>
                )}

                {/* Top 3 Chip Leaders - fixed under Next Round */}
                {top3Leaders.length > 0 && (
                  <div style={S.top3Container}>
                    <div style={S.top3Header}>CURRENT CHIP LEADERS</div>
                    {top3Leaders.map((player, i) => (
                      <div key={i} style={{ ...S.top3Row, borderBottom: i === top3Leaders.length - 1 ? 'none' : S.top3Row.borderBottom }}>
                        <span style={{ fontSize: 32, fontWeight: 800, opacity: 0.55, minWidth: 30 }}>{i + 1}</span>
                        <span style={{ flex: 1, fontSize: 32, fontWeight: 700 }}>{player.name || 'Player'}</span>
                        <span style={{ fontSize: 32, fontWeight: 800, color: theme.text }}>{formatChipCount(player.chips)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* RIGHT - Next Break + Payouts Ticker + Corner QR Code */}
              <div style={S.rightPanel}>
                <div style={S.nextBreakCompact}>
                  <div style={S.statLabel}>Next Break</div>
                  <div style={{ ...S.statValue, color: theme.text }}>{nextBreakSec ? formatClock(nextBreakSec) : '--:--'}</div>
                </div>

                {/* Payouts - auto-scrolling ticker (reads both p.pct and p.percentage) */}
                {displayOpts.show_payouts !== false && remainingPayouts.length > 0 && (
                  <div style={S.rightSection}>
                    <div style={S.rightSectionHeader}>Remaining Payouts</div>
                    <div style={S.payoutTickerViewport} ref={payoutViewportRef}>
                      <div className={needsPayoutScroll ? 'payout-ticker' : ''} ref={payoutContentRef}>
                        {(needsPayoutScroll ? [...remainingPayouts, ...remainingPayouts] : remainingPayouts).map((p, i) => {
                          const idx = i % remainingPayouts.length;
                          const amount = resolvePayoutAmount(p, prizePool);
                          const place = formatOrdinal(p.place || idx + 1);
                          return (
                            <div key={i} style={S.payoutRow}>
                              <span style={{ opacity: 0.65, minWidth: 48, fontSize: 24, fontWeight: 600 }}>{place}</span>
                              <span style={{ color: theme.text, fontWeight: 700, fontSize: 28 }}>{formatMoney(amount)}</span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}

                {/* Corner QR Code to Live Public Page */}
                {showQr && !previewParam && qrImageUrl && (
                  <div
                    style={S.qrCard}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <img
                      src={qrImageUrl}
                      alt="Live Tournament Public Page QR Code"
                      style={{ width: 92, height: 92, borderRadius: 6, background: '#FFFFFF', padding: 4, flexShrink: 0 }}
                    />
                    <div style={{ textAlign: 'left', minWidth: 0 }}>
                      <div style={{ fontSize: 13, fontWeight: 800, color: '#86DAFF', letterSpacing: 0.5, textTransform: 'uppercase' }}>
                        Live Updates
                      </div>
                      <div style={{ fontSize: 12, color: '#BDD0E2', lineHeight: 1.35, marginTop: 3 }}>
                        Scan For Live Clock, Chip Counts &amp; Payouts
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* BOTTOM - Chip Leaders horizontal sports ticker (top 20) */}
            {top20Leaders.length > 0 && (
              <div style={S.sportsTickerBar}>
                <div className="sports-ticker" style={S.sportsTickerTrack}>
                  {[...top20Leaders, ...top20Leaders].map((player, i) => (
                    <span key={i} style={S.sportsTickerItem}>
                      <span style={{ opacity: 0.55, fontWeight: 800 }}>{(i % top20Leaders.length) + 1}.</span>{' '}
                      <span style={{ fontWeight: 700 }}>{player.name || 'Player'}</span>{' '}
                      <span style={{ color: '#86DAFF', fontWeight: 800 }}>{formatChipCount(player.chips)}</span>
                    </span>
                  ))}
                </div>
              </div>
            )}
          </>
        )}

        {/* ===== PAYOUTS SCREEN ===== */}
        {activeScreen === SCREENS.PAYOUTS && (
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 28, overflowY: 'auto' }}>
            <div style={{ fontSize: 22, fontWeight: 800, letterSpacing: 3, color: '#86DAFF', marginBottom: 20, textTransform: 'uppercase' }}>
              Prize Pool: {formatMoney(prizePool)}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'auto auto auto auto', gap: '12px 28px', fontSize: 28, fontWeight: 700 }}>
              {payouts.slice(0, 12).map((p, i) => {
                const amount = resolvePayoutAmount(p, prizePool);
                const pct = resolvePayoutPct(p);
                const place = formatOrdinal(p.place || i + 1);
                const placeColor = i === 0 ? '#22D3EE' : i === 1 ? '#BDD0E2' : i === 2 ? '#86DAFF' : theme.text;
                return (
                  <React.Fragment key={i}>
                    <span style={{ opacity: 0.7, textAlign: 'right' }}>{place}</span>
                    <span style={{ opacity: 0.4 }}>-</span>
                    <span style={{ color: placeColor }}>{formatMoney(amount)}</span>
                    <span style={{ fontSize: 18, opacity: 0.6, alignSelf: 'center' }}>{pct > 0 ? `${pct}%` : ''}</span>
                  </React.Fragment>
                );
              })}
            </div>
            {payouts.length === 0 && <div style={{ opacity: 0.5, fontSize: 22, marginTop: 20 }}>Payouts TBD</div>}
          </div>
        )}

        {/* ===== CHIP LEADERS SCREEN ===== */}
        {activeScreen === SCREENS.LEADERS && (
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', padding: '20px 36px', overflow: 'hidden' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
              <div style={{ fontSize: 22, fontWeight: 800, letterSpacing: 2, color: '#86DAFF', textTransform: 'uppercase' }}>
                Top Chip Leaders
              </div>
              <div style={{ fontSize: 18, color: '#BDD0E2', fontWeight: 600 }}>
                Avg Stack: {formatChipCount(avgStack)} · {playersIn} Remaining
              </div>
            </div>
            {chipLeaders.length > 0 ? (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px 32px', flex: 1, overflowY: 'auto' }}>
                {chipLeaders.slice(0, 16).map((player, i) => (
                  <div key={i} style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 14,
                    padding: '10px 18px',
                    borderRadius: 10,
                    background: i < 3 ? 'rgba(34, 211, 238, 0.12)' : 'rgba(255,255,255,0.05)',
                    border: i < 3 ? '1px solid rgba(34, 211, 238, 0.4)' : '1px solid rgba(255,255,255,0.1)',
                  }}>
                    <span style={{ fontSize: 24, fontWeight: 800, color: i < 3 ? '#22D3EE' : '#BDD0E2', minWidth: 40 }}>
                      #{i + 1}
                    </span>
                    <span style={{ flex: 1, fontSize: 24, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {player.name || 'Player'}
                    </span>
                    <span style={{ fontSize: 26, fontWeight: 800, color: '#31A24C', fontVariantNumeric: 'tabular-nums' }}>
                      {formatChipCount(player.chips)}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 24, opacity: 0.55 }}>
                Chip Counts Will Appear Once Stacks Are Recorded
              </div>
            )}
          </div>
        )}

        {/* ===== SEATING SCREEN ===== */}
        {activeScreen === SCREENS.SEATING && (
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', padding: '18px 28px', overflow: 'hidden' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
              <div style={{ fontSize: 22, fontWeight: 800, letterSpacing: 2, color: '#86DAFF', textTransform: 'uppercase' }}>
                Live Table Seating
              </div>
              <div style={{ fontSize: 18, color: '#BDD0E2', fontWeight: 600 }}>
                {tablesList.length} Active Tables · {playersIn} Players Remaining
              </div>
            </div>
            {tablesList.length > 0 ? (
              <div style={{
                display: 'grid',
                gridTemplateColumns: tablesList.length <= 4 ? 'repeat(2, 1fr)' : 'repeat(3, 1fr)',
                gap: 14,
                flex: 1,
                overflowY: 'auto',
              }}>
                {tablesList.slice(0, 9).map((tbl) => (
                  <div key={tbl.table_number} style={{
                    background: 'rgba(10, 24, 41, 0.85)',
                    border: '1px solid rgba(134, 218, 255, 0.25)',
                    borderRadius: 12,
                    padding: '12px 16px',
                  }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, borderBottom: '1px solid rgba(255,255,255,0.1)', paddingBottom: 6 }}>
                      <span style={{ fontSize: 20, fontWeight: 800, color: '#86DAFF' }}>Table {tbl.table_number}</span>
                      <span style={{ fontSize: 15, color: '#BDD0E2' }}>{asArray(tbl.players).length} Players</span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      {[...asArray(tbl.players)]
                        .sort((a, b) => (a.seat_number || 0) - (b.seat_number || 0))
                        .map((p, idx) => (
                          <div key={p.entry_id || p.id || idx} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 16 }}>
                            <span style={{ opacity: 0.65, width: 32 }}>S{p.seat_number || '-'}</span>
                            <span style={{ flex: 1, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {p.player_name || p.name || 'Player'}
                            </span>
                            {p.current_chips > 0 && (
                              <span style={{ color: '#31A24C', fontWeight: 700, marginLeft: 8 }}>
                                {formatChipCount(p.current_chips)}
                              </span>
                            )}
                          </div>
                        ))}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 22, opacity: 0.55 }}>
                No Active Tables Seated Yet
              </div>
            )}
          </div>
        )}

        {/* ===== SCHEDULE SCREEN ===== */}
        {activeScreen === SCREENS.SCHEDULE && (
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
            <div style={{ fontSize: 20, fontWeight: 800, letterSpacing: 3, color: '#86DAFF', marginBottom: 18, textTransform: 'uppercase' }}>
              Blind Schedule
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'auto auto auto auto auto', gap: '10px 28px', fontSize: 22, fontWeight: 600 }}>
              <span style={{ fontWeight: 700, opacity: 0.6, fontSize: 15 }}>Level</span>
              <span style={{ fontWeight: 700, opacity: 0.6, fontSize: 15 }}>Small</span>
              <span style={{ fontWeight: 700, opacity: 0.6, fontSize: 15 }}>Big</span>
              <span style={{ fontWeight: 700, opacity: 0.6, fontSize: 15 }}>Ante</span>
              <span style={{ fontWeight: 700, opacity: 0.6, fontSize: 15 }}>Time</span>
              {blindStructure.slice(Math.max(0, currentLevelIdx - 1), currentLevelIdx + 7).map((level, i) => {
                const rowIdx = Math.max(0, currentLevelIdx - 1) + i;
                const levelNum = blindStructure.slice(0, rowIdx + 1).filter(l => !l.is_break).length;
                const isCurrent = rowIdx === currentLevelIdx;
                return (
                  <React.Fragment key={i}>
                    <span style={{ color: isCurrent ? theme.accent : theme.text, fontWeight: isCurrent ? 800 : 600 }}>
                      {level.is_break ? (level.label || 'Break') : levelNum}
                    </span>
                    <span style={{ color: isCurrent ? theme.accent : theme.text }}>{level.is_break ? '-' : (level.small_blind || 0).toLocaleString()}</span>
                    <span style={{ color: isCurrent ? theme.accent : theme.text }}>{level.is_break ? '-' : (level.big_blind || 0).toLocaleString()}</span>
                    <span style={{ color: isCurrent ? theme.accent : theme.text }}>{level.is_break ? '-' : (level.ante || 0).toLocaleString()}</span>
                    <span style={{ color: isCurrent ? theme.accent : theme.text }}>{(level.duration ?? level.duration_minutes) || '-'}m</span>
                  </React.Fragment>
                );
              })}
            </div>
          </div>
        )}

        {/* ===== ICM / CHOP CALCULATOR SCREEN ===== */}
        {activeScreen === SCREENS.ICM && (
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', padding: 20, overflow: 'hidden' }} onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 16, marginBottom: 12, flexShrink: 0 }}>
              <div style={{ fontSize: 16, fontWeight: 700, letterSpacing: 3, opacity: 0.7, textTransform: 'uppercase' }}>
                {chopMode === 'icm' ? 'ICM Chop Calculator' : 'Chip Chop Calculator'}
              </div>
              <div style={{ display: 'flex', gap: 4 }}>
                <button
                  type="button"
                  onClick={() => setChopMode('icm')}
                  style={{
                    padding: '6px 16px',
                    borderRadius: 6,
                    border: '2px solid',
                    borderColor: chopMode === 'icm' ? '#31A24C' : 'rgba(255,255,255,0.2)',
                    background: chopMode === 'icm' ? 'rgba(49,162,76,0.3)' : 'rgba(255,255,255,0.05)',
                    color: '#FFFFFF',
                    fontSize: 13,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  ICM
                </button>
                <button
                  type="button"
                  onClick={() => setChopMode('chip_chop')}
                  style={{
                    padding: '6px 16px',
                    borderRadius: 6,
                    border: '2px solid',
                    borderColor: chopMode === 'chip_chop' ? '#1981EC' : 'rgba(255,255,255,0.2)',
                    background: chopMode === 'chip_chop' ? 'rgba(25, 129, 236, 0.3)' : 'rgba(255,255,255,0.05)',
                    color: '#FFFFFF',
                    fontSize: 13,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  Chip Chop
                </button>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 20, marginBottom: 12, flexShrink: 0 }}>
              <div style={{ fontSize: 16, fontWeight: 700 }}>
                Prize Pool: <span style={{ color: '#31A24C' }}>{formatMoney(prizePool)}</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  const stacks = [...asArray(stats.player_stacks)].filter(p => p.chips > 0).sort((a, b) => b.chips - a.chips);
                  setEditableStacks(stacks.map(p => ({ name: p.name || 'Player', chips: p.chips })));
                }}
                style={{
                  padding: '6px 14px',
                  borderRadius: 6,
                  border: '2px solid rgba(25, 129, 236, 0.5)',
                  background: 'rgba(25, 129, 236, 0.15)',
                  color: '#86DAFF',
                  fontSize: 13,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Load From Tournament
              </button>
              <button
                type="button"
                onClick={() => {
                  setEditableStacks([...editableStacks, { name: `Player ${editableStacks.length + 1}`, chips: 0 }]);
                }}
                style={{
                  padding: '6px 14px',
                  borderRadius: 6,
                  border: '2px solid rgba(49,162,76,0.5)',
                  background: 'rgba(49,162,76,0.15)',
                  color: '#31A24C',
                  fontSize: 13,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                + Add Player
              </button>
              <div style={{ fontSize: 13, opacity: 0.65 }}>{editableStacks.length} Players</div>
            </div>

            {editableStacks.length > 0 ? (
              <div style={{ flex: 1, overflow: 'auto', minHeight: 0 }}>
                <div style={{ display: 'grid', gridTemplateColumns: '34px 1fr 140px 140px 140px 84px 36px', gap: '0 12px', padding: '6px 8px', position: 'sticky', top: 0, background: 'rgba(13,25,46,0.95)', zIndex: 2 }}>
                  <span style={{ fontSize: 12, fontWeight: 700, opacity: 0.6 }}>#</span>
                  <span style={{ fontSize: 12, fontWeight: 700, opacity: 0.6 }}>Player</span>
                  <span style={{ fontSize: 12, fontWeight: 700, opacity: 0.6 }}>Chips</span>
                  <span style={{ fontSize: 12, fontWeight: 700, color: '#31A24C' }}>{chopMode === 'icm' ? 'ICM Value' : 'Chop Value'}</span>
                  <span style={{ fontSize: 12, fontWeight: 700, color: '#86DAFF' }}>{chopMode === 'icm' ? 'Chip Chop' : 'Vs ICM'}</span>
                  <span style={{ fontSize: 12, fontWeight: 700, opacity: 0.6 }}>Equity</span>
                  <span></span>
                </div>

                {(() => {
                  const stacks = editableStacks.map(p => p.chips).filter(c => c > 0);
                  const icm = stacks.length > 1 ? calculateICM(stacks, prizeAmounts) : [];
                  const chipChop = stacks.length > 1 ? calculateChipChop(stacks, prizePool) : [];
                  let icmIdx = 0;

                  return editableStacks.map((player, i) => {
                    const isValid = player.chips > 0;
                    const icmRow = isValid ? icm[icmIdx] : null;
                    const chopRow = isValid ? chipChop[icmIdx] : null;
                    if (isValid) icmIdx++;

                    return (
                      <div key={i} style={{
                        display: 'grid',
                        gridTemplateColumns: '34px 1fr 140px 140px 140px 84px 36px',
                        gap: '0 12px',
                        padding: '6px 8px',
                        alignItems: 'center',
                        background: i % 2 === 0 ? 'rgba(255,255,255,0.03)' : 'transparent',
                        borderBottom: '1px solid rgba(255,255,255,0.06)',
                      }}>
                        <span style={{ fontSize: 14, fontWeight: 800, opacity: 0.5 }}>{i + 1}</span>
                        <input
                          value={player.name}
                          onChange={e => {
                            const updated = [...editableStacks];
                            updated[i] = { ...updated[i], name: e.target.value };
                            setEditableStacks(updated);
                          }}
                          style={{
                            background: 'rgba(255,255,255,0.08)',
                            border: '1px solid rgba(255,255,255,0.15)',
                            borderRadius: 4,
                            padding: '5px 8px',
                            color: '#FFFFFF',
                            fontSize: 14,
                            fontWeight: 600,
                            fontFamily: "var(--font-inter), sans-serif",
                            width: '100%',
                          }}
                        />
                        <input
                          type="number"
                          value={player.chips || ''}
                          onChange={e => {
                            const updated = [...editableStacks];
                            updated[i] = { ...updated[i], chips: parseInt(e.target.value, 10) || 0 };
                            setEditableStacks(updated);
                          }}
                          style={{
                            background: 'rgba(255,255,255,0.08)',
                            border: '1px solid rgba(255,255,255,0.15)',
                            borderRadius: 4,
                            padding: '5px 8px',
                            color: '#FFFFFF',
                            fontSize: 14,
                            fontWeight: 700,
                            fontFamily: "var(--font-inter), sans-serif",
                            width: '100%',
                            textAlign: 'right',
                          }}
                        />
                        <span style={{ color: '#31A24C', fontWeight: 700, fontSize: 15, textAlign: 'right' }}>
                          {isValid && icmRow ? formatMoney(chopMode === 'icm' ? icmRow.equity : chopRow?.chop || 0) : '-'}
                        </span>
                        <span style={{ color: '#86DAFF', fontWeight: 700, fontSize: 15, textAlign: 'right' }}>
                          {isValid && chopRow ? formatMoney(chopMode === 'icm' ? chopRow.chop : icmRow?.equity || 0) : '-'}
                        </span>
                        <span style={{ opacity: 0.7, fontSize: 13, textAlign: 'right' }}>
                          {isValid && icmRow ? `${icmRow.percentage}%` : '-'}
                        </span>
                        <button
                          type="button"
                          aria-label="Remove Player"
                          onClick={() => setEditableStacks(editableStacks.filter((_, j) => j !== i))}
                          style={{
                            background: 'rgba(239,68,68,0.15)',
                            border: '1px solid rgba(239,68,68,0.3)',
                            borderRadius: 4,
                            color: '#EF4444',
                            fontSize: 14,
                            cursor: 'pointer',
                            padding: '4px 8px',
                            fontWeight: 700,
                          }}
                        >
                          ×
                        </button>
                      </div>
                    );
                  });
                })()}
              </div>
            ) : (
              <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 16, opacity: 0.55 }}>
                <div style={{ fontSize: 20, fontWeight: 700 }}>No Players Entered</div>
                <div style={{ fontSize: 14 }}>Click Load From Tournament Or Add Player To Begin</div>
              </div>
            )}
          </div>
        )}

        {/* Branding */}
        <div style={{ position: 'absolute', bottom: 4, right: 12, opacity: 0.2, fontSize: 12, color: '#FFFFFF' }}>
          Powered By Smarter.Poker
        </div>
      </div>
    </>
  );
}

function adjustColor(hex, amount) {
  try {
    const h = hex.replace('#', '');
    const r = Math.max(0, Math.min(255, parseInt(h.substring(0, 2), 16) + amount));
    const g = Math.max(0, Math.min(255, parseInt(h.substring(2, 4), 16) + amount));
    const b = Math.max(0, Math.min(255, parseInt(h.substring(4, 6), 16) + amount));
    return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
  } catch {
    return hex;
  }
}

function StatCell({ label, value, text = '#FFFFFF' }) {
  return (
    <div style={S.statCell}>
      <div style={{ ...S.statLabel, color: text }}>{label}</div>
      <div style={{ ...S.statValue, color: text }}>{value}</div>
    </div>
  );
}

const S = {
  loading: { minHeight: '100vh', background: '#0D192E', display: 'flex', alignItems: 'center', justifyContent: 'center' },
  container: {
    height: '100vh', maxHeight: '100vh', fontFamily: "var(--font-inter), 'Segoe UI', sans-serif", color: '#FFFFFF',
    display: 'flex', flexDirection: 'column', userSelect: 'none', position: 'relative',
    overflow: 'hidden', transition: 'transform 0.5s ease', fontFeatureSettings: "'zero' 0",
    overscrollBehavior: 'none',
  },
  header: {
    background: 'rgba(0,0,0,0.35)', textAlign: 'center', padding: '10px 16px 8px',
    borderBottom: '2px solid #1981EC', flexShrink: 0,
  },
  headerTitle: { fontSize: 28, fontWeight: 700 },
  main: {
    flex: 1, display: 'grid', gridTemplateColumns: '175px 1fr 270px', minHeight: 0,
    overflow: 'hidden', borderBottom: '2px solid rgba(255,255,255,0.15)',
  },
  leftPanel: { display: 'flex', flexDirection: 'column', overflow: 'hidden' },
  rightPanel: { display: 'flex', flexDirection: 'column', overflow: 'hidden' },
  centerPanel: {
    display: 'flex', flexDirection: 'column',
    position: 'relative', padding: '0', overflow: 'hidden',
  },
  statCell: {
    flex: 1, background: 'rgba(255,255,255,0.06)', border: '2px solid rgba(255,255,255,0.15)',
    display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
    padding: '4px 8px', textAlign: 'center',
  },
  statLabel: { fontSize: 17, color: '#FFFFFF', fontWeight: 600, lineHeight: 1.2 },
  statValue: { fontSize: 26, color: '#FFFFFF', fontWeight: 800, lineHeight: 1.3 },
  timer: {
    fontSize: 'min(15vw, 156px)', fontWeight: 800, fontVariantNumeric: 'tabular-nums',
    lineHeight: 1, textShadow: '0 4px 20px rgba(0,0,0,0.5)', letterSpacing: -2,
    fontFamily: "var(--font-inter), 'Segoe UI', sans-serif", padding: '8px 0', textAlign: 'center', width: '100%',
    fontFeatureSettings: "'zero' 0",
  },
  blindsBlock: {
    background: 'rgba(0,0,0,0.25)', border: '2px solid rgba(255,255,255,0.15)',
    width: '100%', textAlign: 'center', padding: '8px 16px',
  },
  blindsLabel: { fontSize: 26, fontWeight: 600, opacity: 0.6 },
  blindsValue: { fontSize: 48, fontWeight: 800, lineHeight: 1.15 },
  blindsAnte: { fontSize: 32, fontWeight: 700 },
  nextRound: {
    background: 'rgba(0,0,0,0.15)', border: '2px solid rgba(255,255,255,0.12)',
    width: '100%', textAlign: 'center', padding: '14px 12px', fontSize: 25, lineHeight: 1.4, flexShrink: 0,
    overflow: 'hidden',
  },
  rightSection: {
    flex: 1, display: 'flex', flexDirection: 'column',
    background: 'rgba(255,255,255,0.04)',
    border: '2px solid rgba(255,255,255,0.12)',
    overflow: 'hidden', minHeight: 0,
  },
  top3Container: {
    width: '100%', background: 'rgba(0,0,0,0.2)', border: '2px solid rgba(255,255,255,0.10)',
    borderBottom: 'none', padding: '4px 16px', marginTop: 0, flexShrink: 0,
  },
  top3Row: {
    display: 'flex', alignItems: 'center', gap: 8,
    padding: '2px 0', borderBottom: '1px solid rgba(255,255,255,0.06)',
  },
  nextBreakCompact: {
    background: 'rgba(255,255,255,0.06)', border: '2px solid rgba(255,255,255,0.15)',
    display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
    padding: '8px', textAlign: 'center', flexShrink: 0,
  },
  qrCard: {
    display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px',
    background: 'rgba(4, 13, 24, 0.88)', border: '2px solid rgba(134, 218, 255, 0.35)',
    flexShrink: 0,
  },
  payoutTickerViewport: {
    flex: 1, overflow: 'hidden', position: 'relative', minHeight: 0, padding: '0 10px',
    WebkitMaskImage: 'linear-gradient(to bottom, transparent, black 2%, black 98%, transparent)',
    maskImage: 'linear-gradient(to bottom, transparent, black 2%, black 98%, transparent)',
  },
  sportsTickerBar: {
    flexShrink: 0, background: 'rgba(0,0,0,0.4)',
    borderTop: '2px solid rgba(255,255,255,0.15)',
    overflow: 'hidden', whiteSpace: 'nowrap', height: 70,
    display: 'flex', alignItems: 'center',
  },
  sportsTickerTrack: {
    display: 'inline-flex', gap: 32, whiteSpace: 'nowrap', fontSize: 32,
  },
  sportsTickerItem: {
    display: 'inline-flex', gap: 6, alignItems: 'center',
  },
  rightSectionHeader: {
    fontSize: 20, fontWeight: 700, letterSpacing: 2, textTransform: 'uppercase',
    textAlign: 'center', padding: '8px 8px', color: '#FFFFFF',
    borderBottom: '1px solid rgba(255,255,255,0.1)',
    background: 'rgba(0,0,0,0.2)', flexShrink: 0,
  },
  top3Header: {
    fontSize: 20, fontWeight: 700, letterSpacing: 2, textTransform: 'uppercase',
    textAlign: 'center', padding: '8px 8px', color: '#FFFFFF',
    borderBottom: '1px solid rgba(255,255,255,0.1)',
    marginBottom: 6,
  },
  payoutRow: {
    display: 'flex', justifyContent: 'space-between', alignItems: 'center',
    padding: '4px 0', borderBottom: '1px solid rgba(255,255,255,0.06)',
  },
  breakBanner: {
    position: 'absolute', top: 8, background: 'rgba(34, 211, 238, 0.2)',
    border: '2px solid rgba(34, 211, 238, 0.5)', padding: '8px 32px', borderRadius: 8,
    color: '#22D3EE', fontSize: 28, fontWeight: 800, letterSpacing: 4, zIndex: 10,
  },
  h4hBanner: {
    position: 'absolute', top: 8, background: 'rgba(239,68,68,0.2)',
    border: '2px solid rgba(239,68,68,0.5)', padding: '8px 32px', borderRadius: 8,
    color: '#EF4444', fontSize: 28, fontWeight: 800, letterSpacing: 4, zIndex: 10,
  },
  messageBanner: {
    flexShrink: 0, textAlign: 'center', padding: '10px 24px',
    background: 'rgba(25, 129, 236, 0.25)', borderBottom: '2px solid #1981EC',
    color: '#FFFFFF', fontSize: 26, fontWeight: 800, letterSpacing: 1,
  },
  pausedBanner: {
    background: 'rgba(34, 211, 238, 0.2)', border: '2px solid rgba(34, 211, 238, 0.5)',
    padding: '6px 28px', borderRadius: 8, color: '#22D3EE', fontSize: 22,
    fontWeight: 800, letterSpacing: 4, marginTop: 4,
  },
  controlBar: {
    position: 'absolute', top: 0, left: 0, right: 0, zIndex: 50,
    background: 'rgba(4, 13, 24, 0.92)', backdropFilter: 'blur(8px)',
    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10,
    padding: '12px 20px', borderBottom: '2px solid #445E77',
    flexWrap: 'wrap',
  },
  controlBtn: {
    padding: '8px 16px', borderRadius: 8, border: '2px solid', color: '#FFFFFF',
    fontSize: 14, fontWeight: 700, cursor: 'pointer', fontFamily: "var(--font-inter), sans-serif",
    transition: 'all 0.2s', opacity: 0.95,
  },
  controlBtnPrimary: { padding: '10px 26px', fontSize: 16 },
  handTimerOverlay: {
    position: 'absolute', inset: 0, zIndex: 100,
    background: 'rgba(0,0,0,0.85)', backdropFilter: 'blur(4px)',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    cursor: 'pointer',
  },
  handTimerBox: {
    textAlign: 'center', padding: 40,
    border: '4px solid rgba(239,68,68,0.5)', borderRadius: 24,
    background: 'rgba(239,68,68,0.1)',
  },
};
