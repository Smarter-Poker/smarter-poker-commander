/**
 * Free Rolls Live Qualification & Bubble Wallboard - Room TV Display
 * /commander/displays/freerolls
 *
 * Full-screen 100vh zero-scroll Fire TV safe wallboard showing:
 *  - Active Freeroll Name, Live Countdown Timer, $GTD Prize Pool Hero Badge,
 *    Qualification Type/Threshold pill, and optional Sponsor Banner
 *  - Sub-second real-time push via BroadcastChannel('commander_sync' & 'commander-sync'),
 *    window 'commander-venue-push', and 'storage' sync events + immediate "Just Qualified!" banner
 *  - 40-foot auto-pagination cycling through Qualifiers Standings Page 1..N,
 *    Bubble Watch Spotlight, and Prize Breakdown & Official Rules QR Slide
 *  - OLED/LED +-3px 60s pixel-shift burn-in guard honoring prefers-reduced-motion
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useRouter } from 'next/router';
import {
  Loader2,
  Trophy,
  Sparkles,
  AlertTriangle,
  Clock,
  Award,
  Flame,
  QrCode,
  UserCheck,
  Users,
  Pause,
  Play,
  DollarSign,
  Shield,
} from 'lucide-react';
import DisplayPreviewBackButton from '../../../src/components/commander/displays/DisplayPreviewBackButton';
import TvDisplayShell from '../../../src/components/commander/displays/TvDisplayShell';
import WaitlistQr from '../../../src/components/commander/displays/WaitlistQr';
import SEOHead from '../../../src/components/seo/SEOHead';
import InlineStyle from '../../../src/components/commander/shared/InlineStyle';
import { SatinButton } from '../../../src/components/commander/shared/Satin';
import useClubBranding from '../../../src/lib/commander/useClubBranding';
import { playClockWarning } from '../../../src/lib/commander/soundEngine';
import useWakeLock from '../../../src/hooks/useWakeLock';
import useClientNow, { formatClientTime, formatClientDate } from '../../../src/hooks/useClientNow';
import useDisplayHeartbeat from '../../../src/hooks/useDisplayHeartbeat';
import useVisibilityPolling from '../../../src/hooks/useVisibilityPolling';
import { useCommanderSync } from '../../../src/lib/commander/useCommanderSync';
import { useTvScreen } from '../../../src/lib/commander/tvScreen';
import { useVenueBilingualMode } from '../../../src/lib/commander/tvBilingual';
import { getVenueId } from '../../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../../src/lib/commander/commanderFetch';
import { apiData, asArray } from '../../../src/lib/commander/apiShape';
import { requestElementFullscreen } from '../../../src/lib/commander/tvViewportFit';
import { displayPlayerName } from '../../../src/lib/commander/displayPrivacy';
import { busEmit } from '../../../src/engine/EventBus';
import {
  FREEROLL_QUALIFICATION_TYPES,
  calculatePlayerStartingStack,
  computePayoutBreakdown,
  evaluateQualification,
  normalizeFreerollSettings,
} from '../../../src/lib/commander/freerollTemplates';
import {
  saveTvBoardSnapshot,
  loadTvBoardSnapshot,
  formatSnapshotAgeLabel,
} from '../../../src/lib/commander/tvOfflineSnapshot';
import {
  computeCutoffCountdownAlert,
  normalizeFreerollLang,
  tFreeroll,
} from '../../../src/lib/commander/freerollBilingual';

const ROTATE_INTERVAL_MS = 20000;
const BURN_IN_CYCLE_MS = 60000;
const BURN_IN_OFFSETS = [
  [0, 0],
  [3, 2],
  [-2, 3],
  [-3, -2],
  [2, -3],
];
const FREEROLL_SYNC_ENTITIES = new Set([
  'freerolls',
  'freeroll-attendance',
  'tournaments',
  'promotions',
  'settings',
]);

function formatMoney(val) {
  const n = Math.max(0, Number(val) || 0);
  return `$${Math.round(n).toLocaleString('en-US')}`;
}

function formatChips(val) {
  const n = Math.max(0, Number(val) || 0);
  return Math.round(n).toLocaleString('en-US');
}

function formatCountdown(scheduledDate, nowDate) {
  if (!scheduledDate || !nowDate) return 'Schedule TBA';
  const target = new Date(scheduledDate);
  if (Number.isNaN(target.getTime())) return 'Schedule TBA';
  const diffMs = target.getTime() - nowDate.getTime();
  if (diffMs <= 0) return 'Event Live Now';
  const totalSec = Math.floor(diffMs / 1000);
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  if (days > 0) return `${days}d ${pad(hours)}h ${pad(mins)}m`;
  return `${pad(hours)}h ${pad(mins)}m ${pad(secs)}s`;
}

function getQualTypeMeta(qType) {
  return (
    FREEROLL_QUALIFICATION_TYPES.find((t) => t.value === qType) || {
      value: qType || 'cash_hours',
      label: 'Cash Game Hours',
      shortLabel: 'Cash Hours',
      unit: 'hrs',
    }
  );
}

function formatMetricValue(row, qType) {
  if (qType === 'tournament_points') {
    return `${Math.round(Number(row.points_earned) || 0).toLocaleString('en-US')} Pts`;
  }
  if (qType === 'high_hand') {
    const hits = Number(row.points_earned ?? row.custom_value ?? 0) || 0;
    return `${hits} ${hits === 1 ? 'Hit' : 'Hits'}`;
  }
  if (qType === 'hybrid') {
    const h = Number(row.hours_logged) || 0;
    const p = Math.round(Number(row.points_earned) || 0);
    return `${h.toFixed(1)}h / ${p} Pts`;
  }
  const hrs = Number(row.hours_logged) || 0;
  return `${hrs.toFixed(1)} Hrs`;
}

function maskWallboardPlayer(row) {
  const preMasked = row?.masked_name || row?.display_name;
  if (preMasked && typeof preMasked === 'string' && preMasked.trim()) {
    return preMasked.trim();
  }
  return displayPlayerName(row?.player_name || 'Player', false) || 'Player';
}

function isEventDaySeatClaimWindow(event, nowDate) {
  if (!event) return false;
  if (event.status === 'running') return true;
  if (!event.scheduledDate || !nowDate) return false;
  const target = new Date(event.scheduledDate);
  if (Number.isNaN(target.getTime())) return false;
  const diffMs = target.getTime() - nowDate.getTime();
  return diffMs <= 60 * 60 * 1000 && diffMs >= -15 * 60 * 1000;
}

function formatAlternateCallCountdown(expiresAt, nowDate) {
  if (!expiresAt || !nowDate) return null;
  const expiresMs = Date.parse(String(expiresAt));
  if (!Number.isFinite(expiresMs)) return null;
  const diffMs = expiresMs - nowDate.getTime();
  if (diffMs <= 0) return null;
  const totalSec = Math.ceil(diffMs / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function playSoftCutoffChime() {
  if (typeof window === 'undefined') return;
  try {
    playClockWarning();
  } catch {
    // Ignore muted / headless TV audio restrictions
  }
}

export function buildTvWallboardSlides(activeEvent, isSeatClaimMode = false) {
  if (!activeEvent) return [];
  const rowsPerPage = Math.max(
    4,
    Math.min(25, Number(activeEvent.settings?.tv_display?.rows_per_page) || 12)
  );
  const qualifiers = asArray(activeEvent.qualifiers);
  const totalQualPages = Math.max(1, Math.ceil(qualifiers.length / rowsPerPage));
  const slides = [];

  for (let p = 0; p < totalQualPages; p += 1) {
    const pageNum = p + 1;
    slides.push({
      key: `qualifiers-${pageNum}`,
      kind: 'qualifiers',
      pageNum,
      totalQualPages,
      rows: qualifiers.slice(p * rowsPerPage, (p + 1) * rowsPerPage),
      pillLabel: totalQualPages > 1 ? `Standings ${pageNum}` : 'Standings',
    });
  }

  if (!isSeatClaimMode && asArray(activeEvent.bubble).length > 0) {
    slides.push({
      key: 'bubble-spotlight',
      kind: 'bubble',
      pageNum: slides.length + 1,
      totalQualPages,
      rows: asArray(activeEvent.bubble).slice(0, 12),
      pillLabel: 'Bubble Watch',
    });
  }

  const hasPrizesOrRules =
    activeEvent.effectivePrizePool > 0 ||
    asArray(activeEvent.payoutRows).length > 0 ||
    Boolean(activeEvent.qualificationRulesText) ||
    Boolean(activeEvent.prizeDescription);

  if (hasPrizesOrRules) {
    slides.push({
      key: 'prizes-rules',
      kind: 'prizes',
      pageNum: slides.length + 1,
      totalQualPages,
      rows: asArray(activeEvent.payoutRows),
      pillLabel: 'Prizes & Rules',
    });
  }

  return slides;
}

function normalizePublicFreeroll(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const fr = raw.freeroll && typeof raw.freeroll === 'object' ? { ...raw, ...raw.freeroll } : raw;
  if (!fr.id && !fr.name) return null;

  const mergedSettingsInput = {
    ...(fr.settings && typeof fr.settings === 'object' ? fr.settings : {}),
    ...(fr.stack_config ? { stack_config: fr.stack_config } : {}),
    ...(fr.bonus_chips ? { bonus_chips: fr.bonus_chips } : {}),
    ...(fr.off_peak_bonus ? { off_peak_bonus: fr.off_peak_bonus } : {}),
  };
  const settings = normalizeFreerollSettings(mergedSettingsInput);
  const qType = fr.qualification_type || 'cash_hours';
  const threshold = Math.max(0, Number(fr.qualification_threshold) || 0);
  const pointsThreshold = Math.max(0, Number(settings.points_threshold) || threshold);
  const targetValue = qType === 'tournament_points' ? pointsThreshold : threshold;
  const unitLabel = qType === 'tournament_points' ? 'Pts' : qType === 'high_hand' ? 'Hits' : 'Hrs';

  const rawQualifiers = asArray(
    raw.leaderboard ||
      raw.qualifiers ||
      raw.top_qualifiers ||
      raw.qualified_players ||
      fr.leaderboard ||
      fr.qualifiers
  );
  const rawBubble = asArray(
    raw.bubble ||
      raw.on_the_bubble ||
      raw.bubble_players ||
      raw.near_qualifiers ||
      fr.bubble ||
      fr.on_the_bubble
  );
  const allRows = asArray(raw.qualifications || fr.qualifications);

  let topQualifiers = rawQualifiers;
  let bubbleWatch = rawBubble;

  if (topQualifiers.length === 0 && allRows.length > 0) {
    topQualifiers = allRows.filter((r) => r && r.is_qualified && !r.is_alternate);
  }
  if (bubbleWatch.length === 0 && allRows.length > 0) {
    bubbleWatch = allRows.filter((r) => r && !r.is_qualified && !r.is_alternate);
  }

  const enrichedQualifiers = topQualifiers
    .filter((r) => r && typeof r === 'object')
    .map((r, idx) => {
      const stack = calculatePlayerStartingStack(fr, r);
      const totalChips =
        Number(r.total_chips) > 0
          ? Number(r.total_chips)
          : (Number(r.starting_chips) > 0 ? Number(r.starting_chips) : stack.tierChips) +
            (Number.isFinite(Number(r.bonus_chips)) ? Math.max(0, Number(r.bonus_chips)) : stack.bonusChips);
      return {
        id: String(r.id || `q-${idx}`),
        rank: Number(r.rank || r.seat_priority) || idx + 1,
        displayName: maskWallboardPlayer(r),
        tierLabel: r.tier_label || stack.tierLabel || 'Qualified',
        metricDisplay: formatMetricValue(r, qType),
        sortScore: qType === 'tournament_points' ? Number(r.points_earned) || 0 : Number(r.hours_logged) || 0,
        totalChips,
        checkedIn: Boolean(r.checked_in_at || r.attendance?.checked_in_at),
        seatTable: r.seat_draw_table || null,
        seatNumber: r.seat_draw_seat || null,
      };
    })
    .sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : b.sortScore - a.sortScore))
    .slice(0, 200);

  const enrichedBubble = bubbleWatch
    .filter((r) => r && typeof r === 'object')
    .map((r, idx) => {
      const evalRes = evaluateQualification(fr, r);
      const currentVal = qType === 'tournament_points' ? Number(r.points_earned) || 0 : Number(r.hours_logged) || 0;
      const remaining =
        Number.isFinite(Number(r.remaining))
          ? Math.max(0, Number(r.remaining))
          : Math.max(0, Math.round((targetValue - currentVal) * 10) / 10);
      const pct = Number.isFinite(Number(r.progress_percent))
        ? Math.max(0, Math.min(99, Math.round(Number(r.progress_percent))))
        : Math.min(99, evalRes.progressPercent);
      return {
        id: String(r.id || `b-${idx}`),
        displayName: maskWallboardPlayer(r),
        currentVal,
        remaining,
        unitLabel,
        progressPct: pct,
        raffleTickets: Math.max(0, Number(r.raffle_tickets) || 0),
      };
    })
    .sort((a, b) => b.progressPct - a.progressPct || a.remaining - b.remaining)
    .slice(0, 24);

  const prizePool = Math.max(0, Number(fr.prize_pool) || 0);
  const progressivePoolAccrued = Math.max(
    0,
    Number(fr.progressive_pool_accrued ?? raw.progressive_pool_accrued) || 0
  );
  const effectivePrizePool = Math.max(
    0,
    Number(fr.effective_prize_pool ?? raw.effective_prize_pool) || prizePool + progressivePoolAccrued
  );
  const liveAddonRebuyTotal = Math.max(
    0,
    Number(fr.live_addon_rebuy_total ?? raw.live_addon_rebuy_total ?? settings.live_addon_rebuy_total) || 0
  );
  const livePrizePool = Math.max(
    effectivePrizePool,
    Number(fr.live_prize_pool ?? raw.live_prize_pool) || effectivePrizePool + liveAddonRebuyTotal
  );
  const alternateCallState =
    (fr.alternate_call_state && typeof fr.alternate_call_state === 'object' ? fr.alternate_call_state : null) ||
    (raw.alternate_call_state && typeof raw.alternate_call_state === 'object' ? raw.alternate_call_state : null) ||
    (settings.alternate_call_state && typeof settings.alternate_call_state === 'object'
      ? settings.alternate_call_state
      : null);
  const payoutRows = computePayoutBreakdown(livePrizePool || effectivePrizePool, settings.payout_config);

  const qualifiedCount = Number(fr.qualified_count ?? raw.qualified_count ?? enrichedQualifiers.length) || 0;
  const checkedInCount =
    Number(
      fr.checked_in_count ??
        raw.checked_in_count ??
        raw.attendance_summary?.checked_in_count ??
        enrichedQualifiers.filter((q) => q.checkedIn).length
    ) || 0;
  const unclaimedSeats = Number.isFinite(Number(fr.unclaimed_seats ?? raw.unclaimed_seats))
    ? Math.max(0, Number(fr.unclaimed_seats ?? raw.unclaimed_seats))
    : Math.max(0, qualifiedCount - checkedInCount);

  const rawRecent = asArray(
    raw.recent_qualifiers ?? raw.recentQualifiers ?? fr.recent_qualifiers ?? fr.recentQualifiers
  );
  const recentQualifiers = rawRecent
    .filter((r) => r && typeof r === 'object')
    .map((r, idx) => ({
      id: String(r.id || `recent-${idx}`),
      displayName: maskWallboardPlayer(r),
      tierLabel: r.tier_label || 'Qualified',
      qualifiedAt: r.qualified_at || null,
    }))
    .slice(0, 8);

  const rawAlternates = asArray(
    raw.standby_alternates ??
      raw.standbyAlternates ??
      raw.alternates ??
      fr.standby_alternates ??
      fr.alternates
  );
  const standbyAlternates = rawAlternates
    .filter((r) => r && typeof r === 'object')
    .map((r, idx) => ({
      id: String(r.id || `alt-${idx}`),
      priority: Number(r.seat_priority || r.rank) || idx + 1,
      displayName: maskWallboardPlayer(r),
      metricDisplay: formatMetricValue(r, qType),
      checkedIn: Boolean(r.checked_in_at || r.attendance?.checked_in_at),
    }))
    .sort((a, b) => a.priority - b.priority)
    .slice(0, 6);

  return {
    id: String(fr.id || fr.name),
    name: String(fr.name || 'Club Free Roll'),
    status: String(fr.status || 'qualifying').toLowerCase(),
    scheduledDate: fr.scheduled_date || null,
    qualificationEnd: fr.qualification_end || raw.qualification_end || null,
    prizePool,
    progressivePoolAccrued,
    effectivePrizePool,
    liveAddonRebuyTotal,
    livePrizePool,
    alternateCallState,
    payoutRows,
    prizeDescription: fr.prize_description || '',
    qualificationRulesText: fr.qualification_rules_text || '',
    qualificationType: qType,
    qualificationMeta: getQualTypeMeta(qType),
    threshold: targetValue,
    unitLabel,
    maxQualifiers: Number(fr.max_qualifiers) || 0,
    qualifiedCount,
    checkedInCount,
    unclaimedSeats,
    settings,
    sponsor:
      (fr.sponsor && fr.sponsor.name ? fr.sponsor : null) ||
      (raw.sponsor && raw.sponsor.name ? raw.sponsor : null) ||
      (settings.sponsor?.enabled && settings.sponsor?.name ? settings.sponsor : null),
    qualifiers: enrichedQualifiers,
    bubble: enrichedBubble,
    recentQualifiers,
    standbyAlternates,
  };
}

export default function FreerollsDisplay() {
  useEffect(() => {
    busEmit.sessionStart('commander-displays-freerolls');
  }, []);

  const router = useRouter();
  const isPreview = router.query.preview === '1';
  const queryFreerollId = typeof router.query.freeroll_id === 'string' ? router.query.freeroll_id.trim() : '';

  const [freerolls, setFreerolls] = useState([]);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState('');
  const [currentIndex, setCurrentIndex] = useState(0);
  const [slideIndex, setSlideIndex] = useState(0);
  const [autoPagePaused, setAutoPagePaused] = useState(false);
  const [liveQualifiedFlash, setLiveQualifiedFlash] = useState(null);
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);
  const [burnInStep, setBurnInStep] = useState(0);
  const [now, setNow] = useClientNow();
  const [venueId, setVenueId] = useState(null);
  const [offlineSnapLabel, setOfflineSnapLabel] = useState('');
  const [manualLang, setManualLang] = useState('');

  useWakeLock();
  const { deviceId, deviceConfig } = useDisplayHeartbeat({ venueId, currentScreen: 'freerolls' });
  const { loaded: boardLoaded, staleLabel, markGood } = useTvScreen();
  const bilingual = useVenueBilingualMode(venueId, router.query.bilingual || router.query.lang);
  const tr = bilingual.tr;
  const { clubName, logoUrl: clubLogoUrl } = useClubBranding();

  const boardLoadedRef = useRef(false);
  boardLoadedRef.current = boardLoaded;
  const prevQualIdsByEventRef = useRef(new Map());
  const flashTimerRef = useRef(null);
  const lastChimeKeyRef = useRef('');

  const triggerLiveCelebration = useCallback((displayName, tierLabel = 'Qualified') => {
    const clean = String(displayName || '').trim();
    if (!clean) return;
    setLiveQualifiedFlash({ displayName: clean, tierLabel });
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    flashTimerRef.current = setTimeout(() => {
      flashTimerRef.current = null;
      setLiveQualifiedFlash(null);
    }, 15000);
  }, []);

  useEffect(() => {
    return () => {
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    };
  }, []);

  // Detect prefers-reduced-motion to disable burn-in shift and CSS animations
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const syncMotion = () => setPrefersReducedMotion(Boolean(mq.matches));
    syncMotion();
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', syncMotion);
      return () => mq.removeEventListener('change', syncMotion);
    }
    if (typeof mq.addListener === 'function') {
      mq.addListener(syncMotion);
      return () => mq.removeListener(syncMotion);
    }
    return undefined;
  }, []);

  useEffect(() => {
    try {
      const vid = router.query.venue_id || router.query.venue || deviceConfig?.venue_id || getVenueId();
      if (vid) setVenueId(vid);
    } catch {
      // Ignore auth storage errors
    }
  }, [router.query.venue_id, router.query.venue, deviceConfig?.venue_id]);

  // Hydrate offline snapshot for temporary Wi-Fi resilience
  useEffect(() => {
    if (!venueId) return;
    const cached = loadTvBoardSnapshot(venueId, 'freerolls');
    if (Array.isArray(cached?.data?.freerolls) && cached.data.freerolls.length > 0) {
      setFreerolls((prev) => (prev.length > 0 ? prev : cached.data.freerolls));
      setLoading(false);
    }
  }, [venueId]);

  const fetchData = useCallback(
    async (signal) => {
      const vid = venueId;
      if (!vid) {
        setLoading(false);
        return;
      }
      const opts = signal ? { signal } : {};
      try {
        const params = new URLSearchParams({ venue_id: String(vid) });
        if (queryFreerollId) params.set('freeroll_id', queryFreerollId);

        const res = await commanderFetch(`/api/commander/freerolls/public?${params.toString()}`, opts).catch(
          () => null
        );
        if (signal?.aborted) return;

        if (res?.ok) {
          const json = await res.json().catch(() => null);
          if (signal?.aborted) return;
          if (json && json.success !== false) {
            const d = apiData(json);
            const rawList =
              asArray(d.freerolls).length > 0
                ? asArray(d.freerolls)
                : d.freeroll && typeof d.freeroll === 'object'
                  ? [d.freeroll]
                  : asArray(json.data);
            const normalized = rawList.map(normalizePublicFreeroll).filter(Boolean);

            // Detect newly unlocked qualifiers across real-time updates
            for (const ev of normalized) {
              const prevIds = prevQualIdsByEventRef.current.get(ev.id);
              const nextIds = new Set(ev.qualifiers.map((q) => `${q.id}:${q.displayName}`));
              if (prevIds && prevIds.size > 0) {
                const newlyAdded = ev.qualifiers.find((q) => !prevIds.has(`${q.id}:${q.displayName}`));
                if (newlyAdded) {
                  triggerLiveCelebration(newlyAdded.displayName, newlyAdded.tierLabel);
                }
              }
              prevQualIdsByEventRef.current.set(ev.id, nextIds);
            }

            setFreerolls(normalized);
            setFetchError('');
            setOfflineSnapLabel('');
            markGood();
            saveTvBoardSnapshot(vid, 'freerolls', { freerolls: normalized });
            setNow(new Date());
            return;
          }
        }

        if (!boardLoadedRef.current) {
          const snap = loadTvBoardSnapshot(vid, 'freerolls');
          if (Array.isArray(snap?.data?.freerolls) && snap.data.freerolls.length > 0) {
            setFreerolls(snap.data.freerolls);
            setOfflineSnapLabel(formatSnapshotAgeLabel(snap.savedAt));
          }
        }
        setFetchError('Live Free Roll Feed Unavailable. Reconnecting.');
      } catch (err) {
        if (err?.name !== 'AbortError') {
          if (!boardLoadedRef.current) {
            const snap = loadTvBoardSnapshot(vid, 'freerolls');
            if (Array.isArray(snap?.data?.freerolls) && snap.data.freerolls.length > 0) {
              setFreerolls(snap.data.freerolls);
              setOfflineSnapLabel(formatSnapshotAgeLabel(snap.savedAt));
            }
          }
          setFetchError('Connection Interrupted - Retrying Automatically');
        }
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
      setNow(new Date());
    },
    [venueId, queryFreerollId, markGood, setNow, triggerLiveCelebration]
  );

  useEffect(() => {
    if (!venueId) {
      setLoading(false);
      return undefined;
    }
    const controller = new AbortController();
    fetchData(controller.signal);
    const clock = setInterval(() => setNow(new Date()), 1000);
    return () => {
      controller.abort();
      clearInterval(clock);
    };
  }, [venueId, fetchData, setNow]);

  useVisibilityPolling(() => {
    fetchData();
  }, 30000, { enabled: Boolean(venueId) });

  // Layer 1: Commander cross-device / cross-tab hook
  useCommanderSync(venueId, () => fetchData(), {
    entities: ['freerolls', 'freeroll-attendance', 'tournaments', 'promotions', 'settings'],
  });

  // Layer 2: Sub-second direct BroadcastChannel ('commander_sync' & 'commander-sync'),
  // window 'commander-venue-push', and 'storage' listeners for <1s updates
  useEffect(() => {
    if (typeof window === 'undefined' || !venueId) return undefined;

    const handleSyncPayload = (payload) => {
      if (!payload) return;
      if (payload === 'refresh') {
        fetchData();
        return;
      }
      if (typeof payload !== 'object') return;

      const msgType = String(payload.type || payload.event || '').toLowerCase();
      const entity = String(payload.entity || '').toLowerCase();
      const isFreerollEvent =
        msgType === 'freeroll_updated' ||
        msgType === 'just_qualified' ||
        msgType === 'freeroll_sync' ||
        (msgType === 'data-changed' && (!entity || FREEROLL_SYNC_ENTITIES.has(entity))) ||
        FREEROLL_SYNC_ENTITIES.has(entity);

      if (!isFreerollEvent) return;

      const rawQualifierName =
        payload.just_qualified_name ||
        payload.qualified_player_name ||
        (msgType === 'just_qualified' ? payload.display_name || payload.player_name : '');

      if (rawQualifierName) {
        const masked =
          payload.display_name && String(payload.display_name).trim()
            ? String(payload.display_name).trim()
            : displayPlayerName(String(rawQualifierName), false) || String(rawQualifierName);
        triggerLiveCelebration(masked, payload.tier_label || 'Qualified');
      }

      fetchData();
    };

    const channels = [];
    if (typeof BroadcastChannel !== 'undefined') {
      for (const chName of ['commander_sync', 'commander-sync']) {
        try {
          const bc = new BroadcastChannel(chName);
          bc.onmessage = (ev) => handleSyncPayload(ev?.data);
          channels.push(bc);
        } catch {
          // Ignore BroadcastChannel creation errors
        }
      }
    }

    const onVenuePush = (ev) => {
      const detail = ev?.detail;
      if (Array.isArray(detail?.entities)) {
        if (detail.entities.some((e) => FREEROLL_SYNC_ENTITIES.has(String(e)))) {
          fetchData();
        }
        return;
      }
      handleSyncPayload(detail || { type: 'freeroll_updated' });
    };

    const onStorage = (ev) => {
      const key = String(ev?.key || '');
      if (!key) return;
      if (
        key === 'commander_sync' ||
        key === 'commander-sync' ||
        key.includes('freeroll')
      ) {
        fetchData();
      }
    };

    window.addEventListener('commander-venue-push', onVenuePush);
    window.addEventListener('storage', onStorage);

    return () => {
      channels.forEach((bc) => {
        try {
          bc.close();
        } catch {
          // Ignore close errors
        }
      });
      window.removeEventListener('commander-venue-push', onVenuePush);
      window.removeEventListener('storage', onStorage);
    };
  }, [venueId, fetchData, triggerLiveCelebration]);

  useEffect(() => {
    setCurrentIndex((prev) => (freerolls.length === 0 ? 0 : prev >= freerolls.length ? 0 : prev));
  }, [freerolls.length]);

  const activeEvent = freerolls[currentIndex] || null;
  const isSeatClaimMode = isEventDaySeatClaimWindow(activeEvent, now);

  // Resolve active EN/ES language: manual toggle > ?lang query > tv_display.default_language > venue bilingual
  const queryLang = typeof router.query.lang === 'string' ? router.query.lang.trim() : '';
  const defaultEventLang = activeEvent?.settings?.tv_display?.default_language || '';
  const tvLang = useMemo(() => {
    if (manualLang) return normalizeFreerollLang(manualLang);
    if (queryLang) return normalizeFreerollLang(queryLang);
    if (defaultEventLang) return normalizeFreerollLang(defaultEventLang);
    if (bilingual?.mode === 'es') return 'es';
    return 'en';
  }, [manualLang, queryLang, defaultEventLang, bilingual?.mode]);

  const tx = useCallback(
    (key, fallback) => {
      if (tvLang === 'es') return tFreeroll('es', key, fallback || key);
      return tr(fallback || key);
    },
    [tvLang, tr]
  );

  // Layer 3: Cross-device Supabase Realtime push for <1s updates across separate physical devices
  const activeFreerollId = activeEvent?.id || queryFreerollId || '';
  useEffect(() => {
    if (typeof window === 'undefined' || !venueId) return undefined;
    let active = true;
    let sbClient = null;
    let channel = null;

    import('../../../src/lib/supabase')
      .then((mod) => {
        if (!active) return;
        const client = mod?.supabase || mod?.default;
        if (!client || typeof client.channel !== 'function') return;
        sbClient = client;
        try {
          const chName = `display-freerolls-rt-${venueId}-${activeFreerollId || 'all'}-${Date.now()}`;
          let builder = client
            .channel(chName)
            .on(
              'postgres_changes',
              {
                event: '*',
                schema: 'public',
                table: 'commander_freerolls',
                filter: `venue_id=eq.${venueId}`,
              },
              () => {
                fetchData();
              }
            );

          const qualFilter = activeFreerollId
            ? {
                event: '*',
                schema: 'public',
                table: 'commander_freeroll_qualifications',
                filter: `freeroll_id=eq.${activeFreerollId}`,
              }
            : {
                event: '*',
                schema: 'public',
                table: 'commander_freeroll_qualifications',
              };

          builder = builder.on('postgres_changes', qualFilter, (payload) => {
            const nextRow = payload?.new;
            const prevRow = payload?.old;
            if (nextRow?.is_qualified && !prevRow?.is_qualified && (nextRow.player_name || nextRow.display_name)) {
              const masked = maskWallboardPlayer(nextRow);
              triggerLiveCelebration(masked, nextRow.tier_label || 'Qualified');
            }
            fetchData();
          });

          channel = builder.subscribe();
        } catch {
          // Ignore realtime subscription failures on restricted networks
        }
      })
      .catch(() => {
        // Ignore dynamic supabase load failures
      });

    return () => {
      active = false;
      if (sbClient && channel) {
        try {
          sbClient.removeChannel(channel);
        } catch {
          // Ignore cleanup errors
        }
      }
    };
  }, [venueId, activeFreerollId, fetchData, triggerLiveCelebration]);

  // Event-Day Alternate Call-Up 5-minute countdown state
  const alternateCallRemaining = useMemo(() => {
    const callState = activeEvent?.alternateCallState;
    if (!callState || !callState.active) return null;
    return formatAlternateCallCountdown(callState.expires_at, now);
  }, [activeEvent?.alternateCallState, now]);

  const alternateCallPlayerName = useMemo(() => {
    const callState = activeEvent?.alternateCallState;
    if (!callState || !callState.active) return '';
    return maskWallboardPlayer({
      display_name: callState.display_name,
      masked_name: callState.masked_name,
      player_name: callState.player_name || 'Alternate',
    });
  }, [activeEvent?.alternateCallState]);

  // Synchronized 30m / 15m / 5m cutoff & check-in countdown alert
  const cutoffAlert = useMemo(
    () =>
      computeCutoffCountdownAlert({
        freeroll: activeEvent,
        nowMs: now ? now.getTime() : 0,
        lang: tvLang,
      }),
    [activeEvent, now, tvLang]
  );

  // Optional Web Audio chime when entering a cutoff/check-in alert tier
  useEffect(() => {
    if (!cutoffAlert || !activeEvent?.settings?.tv_display?.cutoff_chime_enabled) return;
    const chimeKey = `${activeEvent.id}:${cutoffAlert.level}`;
    if (lastChimeKeyRef.current === chimeKey) return;
    lastChimeKeyRef.current = chimeKey;
    playSoftCutoffChime();
  }, [cutoffAlert, activeEvent?.id, activeEvent?.settings?.tv_display?.cutoff_chime_enabled]);

  const tvSlides = useMemo(
    () => buildTvWallboardSlides(activeEvent, isSeatClaimMode),
    [activeEvent, isSeatClaimMode]
  );

  useEffect(() => {
    setSlideIndex((prev) => (tvSlides.length === 0 ? 0 : prev >= tvSlides.length ? 0 : prev));
  }, [tvSlides.length, activeEvent?.id]);

  const autoPaginateEnabled = activeEvent?.settings?.tv_display?.auto_paginate !== false;
  const pageSeconds = Math.max(
    4,
    Math.min(120, Number(activeEvent?.settings?.tv_display?.page_seconds) || 15)
  );

  // 40-foot slide auto-pagination + multi-freeroll rotation
  useEffect(() => {
    if (!activeEvent || autoPagePaused) return undefined;

    if (autoPaginateEnabled && (tvSlides.length > 1 || freerolls.length > 1)) {
      const timer = setTimeout(() => {
        if (slideIndex + 1 < tvSlides.length) {
          setSlideIndex((s) => s + 1);
        } else if (freerolls.length > 1) {
          setSlideIndex(0);
          setCurrentIndex((i) => (i + 1) % freerolls.length);
        } else {
          setSlideIndex(0);
        }
      }, pageSeconds * 1000);
      return () => clearTimeout(timer);
    }

    if (!autoPaginateEnabled && freerolls.length > 1) {
      const rotate = setTimeout(() => {
        setSlideIndex(0);
        setCurrentIndex((i) => (i + 1) % freerolls.length);
      }, ROTATE_INTERVAL_MS);
      return () => clearTimeout(rotate);
    }

    return undefined;
  }, [
    activeEvent,
    autoPagePaused,
    autoPaginateEnabled,
    pageSeconds,
    slideIndex,
    tvSlides.length,
    freerolls.length,
    currentIndex,
  ]);

  // OLED / LED +-3px slow pixel-shift burn-in guard every 60s
  const burnInGuardEnabled =
    activeEvent?.settings?.tv_display?.pixel_shift_burn_in_guard !== false && !prefersReducedMotion;

  useEffect(() => {
    if (!burnInGuardEnabled) {
      setBurnInStep(0);
      return undefined;
    }
    const timer = setInterval(() => {
      setBurnInStep((step) => (step + 1) % BURN_IN_OFFSETS.length);
    }, BURN_IN_CYCLE_MS);
    return () => clearInterval(timer);
  }, [burnInGuardEnabled]);

  const [shiftX, shiftY] = burnInGuardEnabled ? BURN_IN_OFFSETS[burnInStep] : [0, 0];

  const activeRecentQualifiers = asArray(activeEvent?.recentQualifiers);
  const celebrationIdx =
    activeRecentQualifiers.length > 0 && now
      ? Math.floor(now.getTime() / 6000) % activeRecentQualifiers.length
      : 0;
  const featuredRecentQualifier = liveQualifiedFlash || activeRecentQualifiers[celebrationIdx] || null;

  const currentSlide = tvSlides[slideIndex] || tvSlides[0] || null;

  const qrTarget = useMemo(() => {
    const base = 'https://commander.smarter.poker/commander/my-promos';
    const params = new URLSearchParams();
    if (venueId) params.set('venue_id', String(venueId));
    if (deviceId && !isPreview) params.set('src', String(deviceId));
    const qs = params.toString();
    return qs ? `${base}?${qs}` : base;
  }, [venueId, deviceId, isPreview]);

  const goFullscreen = () => {
    requestElementFullscreen(document.documentElement);
  };

  const stackCards = useMemo(() => {
    if (!activeEvent) return [];
    const sc = activeEvent.settings?.stack_config || {};
    if (sc.mode === 'tiered' && Array.isArray(sc.tiers) && sc.tiers.length > 0) {
      return sc.tiers.slice(0, 4).map((t, i) => ({
        key: `tier-${i}`,
        label: t.label || (t.max_rank ? `Top ${t.max_rank}` : `${t.min_value || 0}+ ${activeEvent.unitLabel}`),
        chips: `${formatChips(t.chips || sc.base_chips)} Chips`,
      }));
    }
    if (sc.mode === 'per_unit') {
      const list = [{ key: 'base', label: 'Base Stack', chips: `${formatChips(sc.base_chips)} Chips` }];
      if (Number(sc.unit_bonus_chips) > 0) {
        list.push({
          key: 'unit',
          label: `Per Extra ${sc.unit_step || 1} ${activeEvent.unitLabel}`,
          chips: `+${formatChips(sc.unit_bonus_chips)} Chips`,
        });
      }
      return list;
    }
    return [{ key: 'flat', label: 'Starting Stack', chips: `${formatChips(sc.base_chips || 15000)} Chips` }];
  }, [activeEvent]);

  const bonusSummaryLines = useMemo(() => {
    if (!activeEvent) return [];
    const bc = activeEvent.settings?.bonus_chips || {};
    const lines = [];
    if (bc.early_bird_enabled && Number(bc.early_bird_chips) > 0) {
      lines.push(`Early Bird: +${formatChips(bc.early_bird_chips)} Chips (${bc.early_bird_minutes_before || 15}m Prior)`);
    }
    if (bc.dealer_addon_enabled && Number(bc.dealer_addon_chips) > 0) {
      lines.push(`Dealer Add-On: ${formatMoney(bc.dealer_addon_fee)} (+${formatChips(bc.dealer_addon_chips)})`);
    }
    if (bc.vip_bonus_enabled && Number(bc.vip_bonus_chips) > 0) {
      lines.push(`VIP Bonus: +${formatChips(bc.vip_bonus_chips)} Chips`);
    }
    return lines;
  }, [activeEvent]);

  const offPeakMult = Number(activeEvent?.settings?.off_peak_multiplier) || 1;
  const offPeakSchedule = activeEvent?.settings?.off_peak_schedule || '';

  return (
    <>
      <SEOHead
        title="Commander - Free Rolls Wallboard Display"
        description="Club Commander Live Free Roll Qualification Leaderboard And Bubble Watch TV Display."
        noindex={true}
      />
      <InlineStyle
        css={`
          @keyframes freerollFadeIn {
            from { opacity: 0; transform: translateY(8px); }
            to { opacity: 1; transform: translateY(0); }
          }
          .freeroll-slide-in { animation: freerollFadeIn 0.4s ease-out; }
          @media (prefers-reduced-motion: reduce) {
            .freeroll-slide-in {
              animation: none !important;
              transition: none !important;
            }
          }
        `}
      />

      <TvDisplayShell
        screenName="Free Rolls"
        venueId={venueId}
        venueName={clubName || ''}
        deviceId={deviceId}
        deviceConfig={deviceConfig}
        queryOrientation={router.query.orientation}
        queryAmbient={router.query.ambient}
        staleLabel={tr(staleLabel) || offlineSnapLabel}
        isPreview={isPreview}
      >
        <div
          onClick={goFullscreen}
          className="h-screen relative bg-[#040D18] text-[#F2F7FF] font-sans select-none overflow-hidden flex flex-col overflow-x-hidden"
        >
          <div
            data-testid="tv-burn-in-stage"
            data-burn-in-guard={burnInGuardEnabled ? 'active' : 'off'}
            data-reduced-motion={prefersReducedMotion ? 'true' : 'false'}
            style={{
              transform:
                burnInGuardEnabled && (shiftX !== 0 || shiftY !== 0)
                  ? `translate3d(${shiftX}px, ${shiftY}px, 0)`
                  : 'none',
              transition: prefersReducedMotion ? 'none' : 'transform 1.6s ease-in-out',
            }}
            className="flex-1 min-h-0 flex flex-col overflow-hidden"
          >
            {/* CLUB & EVENT HEADER BAR */}
            <header
              className="cmd-tv-header-stack shrink-0 px-4 sm:px-7 py-3 flex flex-wrap items-center justify-between gap-3 border-b-2 border-[#445E77]"
              style={{ background: 'var(--sd-cobalt, #1054AE)' }}
            >
              <div className="flex items-center gap-3.5 min-w-0">
                {isPreview && <DisplayPreviewBackButton />}
                <div className="w-12 h-12 rounded-xl bg-[#0D192E] border-2 border-[#BDD0E2]/40 flex items-center justify-center overflow-hidden flex-shrink-0">
                  {clubLogoUrl ? (
                    <img
                      src={clubLogoUrl}
                      alt={clubName || 'Club Logo'}
                      className="w-full h-full object-cover"
                      onError={(e) => {
                        e.target.style.display = 'none';
                      }}
                    />
                  ) : (
                    <Trophy className="w-6 h-6 text-[#FFFFFF]" aria-hidden="true" />
                  )}
                </div>
                <div className="min-w-0">
                  <p className="text-xs sm:text-sm font-extrabold uppercase tracking-[0.2em] text-[#F2F7FF] truncate">
                    {clubName || 'Poker Room'} - {tx('FREE ROLL QUALIFICATION BOARD')}
                  </p>
                  <h1 className="text-lg sm:text-2xl lg:text-3xl font-black text-[#FFFFFF] leading-tight truncate">
                    {activeEvent ? activeEvent.name : tx('Club Free Rolls')}
                  </h1>
                </div>
              </div>

              {/* Event Prize Pool + Countdown + Qualification Pill */}
              {activeEvent && (
                <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
                  {activeEvent.effectivePrizePool > 0 && (
                    <div className="rounded-xl bg-[#0D192E] border-2 border-[#BDD0E2]/60 px-4 py-1.5 text-center">
                      <p className="text-[11px] font-extrabold uppercase tracking-wider text-[#BDD0E2]">
                        {tx('Guaranteed Prize Pool')}
                      </p>
                      <p className="text-xl sm:text-2xl font-black text-[#FFFFFF] leading-tight">
                        {formatMoney(activeEvent.effectivePrizePool)} GTD
                      </p>
                      {activeEvent.progressivePoolAccrued > 0 && (
                        <p
                          data-testid="tv-progressive-pool-sublabel"
                          className="text-[11px] font-bold text-[#F2F7FF] leading-tight"
                        >
                          +{formatMoney(activeEvent.progressivePoolAccrued)} Progressive
                        </p>
                      )}
                    </div>
                  )}

                  <div className="rounded-xl bg-[#0D192E] border border-[#445E77] px-3.5 py-1.5 text-center">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-[#9FB3C8] flex items-center justify-center gap-1">
                      <Clock className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                      <span>{tx('Countdown')}</span>
                    </p>
                    <p className="text-base sm:text-xl font-extrabold font-mono text-[#FFFFFF] leading-tight">
                      {formatCountdown(activeEvent.scheduledDate, now)}
                    </p>
                  </div>

                  <div className="hidden md:block rounded-xl bg-[#132A42] border border-[#445E77] px-3.5 py-1.5 text-center">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-[#9FB3C8]">
                      {activeEvent.qualificationMeta.shortLabel}
                    </p>
                    <p className="text-sm sm:text-base font-extrabold text-[#F2F7FF] leading-tight">
                      {activeEvent.threshold > 0
                        ? `${activeEvent.threshold} ${activeEvent.unitLabel}`
                        : activeEvent.qualificationMeta.label}
                    </p>
                  </div>
                </div>
              )}

              {/* Bilingual EN / ES Toggle + Room Clock */}
              <div className="flex items-center gap-3 flex-shrink-0">
                <SatinButton
                  type="button"
                  variant="secondary"
                  size="sm"
                  data-testid="tv-lang-toggle"
                  aria-label={tvLang === 'es' ? 'Switch Display Language To English' : 'Cambiar Idioma A Espanol'}
                  onClick={(e) => {
                    e.stopPropagation();
                    setManualLang(tvLang === 'es' ? 'en' : 'es');
                  }}
                  className="px-3 py-1.5 rounded-lg text-xs font-extrabold tracking-wider"
                >
                  {tvLang === 'es' ? 'ES / EN' : 'EN / ES'}
                </SatinButton>
                <div className="text-right hidden xl:block flex-shrink-0">
                  <p className="text-2xl font-bold font-mono text-[#FFFFFF] leading-none">
                    {formatClientTime(now, { hour: 'numeric', minute: '2-digit', second: '2-digit' })}
                  </p>
                  <p className="text-xs font-semibold text-[#F2F7FF] mt-1">
                    {formatClientDate(now, { weekday: 'short', month: 'short', day: 'numeric' })}
                  </p>
                </div>
              </div>
            </header>

            {/* Event-Day Alternate Call-Up 5-Minute Countdown Banner */}
            {activeEvent && alternateCallRemaining && alternateCallPlayerName && (
              <div
                role="alert"
                data-testid="tv-alternate-callup-banner"
                className="shrink-0 bg-[#C62828] border-b-2 border-[#FFFFFF]/80 px-5 py-2 flex flex-wrap items-center justify-center gap-3 text-sm sm:text-lg font-black uppercase tracking-wider text-[#FFFFFF]"
              >
                <AlertTriangle className="w-5 h-5 text-[#FFFFFF] flex-shrink-0" aria-hidden="true" />
                <span>
                  {tvLang === 'es'
                    ? `${tx('Seat Open')} · ${tx('Alternate Called')}: ${alternateCallPlayerName} · ${alternateCallRemaining} ${tx('To Claim At Podium')}`
                    : `SEAT OPEN · ALTERNATE CALLED: ${alternateCallPlayerName} · ${alternateCallRemaining} TO CLAIM AT PODIUM`}
                </span>
              </div>
            )}

            {/* Synchronized 30m / 15m / 5m Cutoff & Check-In Countdown Banner */}
            {activeEvent && cutoffAlert && (
              <div
                role="status"
                data-testid="tv-cutoff-alert-banner"
                data-cutoff-level={cutoffAlert.level}
                className={`shrink-0 border-b border-[#BDD0E2]/60 px-5 py-1.5 flex flex-wrap items-center justify-center gap-2.5 text-xs sm:text-sm font-extrabold text-[#FFFFFF] ${
                  cutoffAlert.level === 'cutoff_5m' ? 'bg-[#C62828]' : 'bg-[#132240]'
                }`}
              >
                <Clock className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" aria-hidden="true" />
                <span>{cutoffAlert.headline}</span>
                <span className="text-[#BDD0E2] font-semibold">· {cutoffAlert.subtext}</span>
              </div>
            )}

            {/* Live Event-Day Prize Pool Ticker (GTD + Add-Ons = Live Prize Pool) */}
            {activeEvent && activeEvent.liveAddonRebuyTotal > 0 && (
              <div
                data-testid="tv-live-prize-ticker"
                className="shrink-0 bg-[#0D192E] border-b border-[#1054AE] px-5 py-1.5 flex flex-wrap items-center justify-center gap-2 text-xs sm:text-sm font-black text-[#F2F7FF]"
              >
                <DollarSign className="w-4 h-4 text-[#FFFFFF] flex-shrink-0" aria-hidden="true" />
                <span>
                  {`${formatMoney(activeEvent.effectivePrizePool)} GTD + ${formatMoney(activeEvent.liveAddonRebuyTotal)} ${tx('Add-Ons')} = ${formatMoney(activeEvent.livePrizePool)} ${tx('Live Prize Pool')}`}
                </span>
              </div>
            )}

            {/* Optional Sponsor Banner */}
            {activeEvent?.sponsor && (
              <div className="shrink-0 bg-[#132A42] border-b border-[#445E77] px-5 py-1.5 flex flex-wrap items-center justify-center gap-3 text-sm">
                {activeEvent.sponsor.logo_url &&
                  (activeEvent.sponsor.logo_url.startsWith('https://') ||
                    (activeEvent.sponsor.logo_url.startsWith('/') &&
                      !activeEvent.sponsor.logo_url.startsWith('//'))) && (
                    <img
                      src={activeEvent.sponsor.logo_url}
                      alt={activeEvent.sponsor.name}
                      className="h-6 w-auto object-contain rounded"
                      onError={(e) => {
                        e.target.style.display = 'none';
                      }}
                    />
                  )}
                  <span className="font-extrabold uppercase tracking-wider text-[#FFFFFF]">
                    {tx('Presented By')} {activeEvent.sponsor.name}
                  </span>
                {activeEvent.sponsor.tagline && (
                  <span className="text-[#BDD0E2] font-medium">{activeEvent.sponsor.tagline}</span>
                )}
              </div>
            )}

            {/* Just Qualified! Celebration Banner */}
            {featuredRecentQualifier && (
              <div
                data-testid="tv-just-qualified-banner"
                className="shrink-0 bg-[#0C55C0] border-b-2 border-[#BDD0E2]/70 px-5 py-1.5 flex flex-wrap items-center justify-center gap-2.5 text-sm sm:text-base font-black text-[#FFFFFF]"
              >
                <Sparkles className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" aria-hidden="true" />
                <span>
                  Just Qualified! {featuredRecentQualifier.displayName} Locked In A Seat!
                </span>
                {activeRecentQualifiers.length > 1 && (
                  <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-[#0D192E] border border-[#BDD0E2]/50 text-[#F2F7FF]">
                    +{activeRecentQualifiers.length - 1} Recent
                  </span>
                )}
              </div>
            )}

            {/* Error Banner (only before first good load) */}
            {fetchError && !boardLoaded && (
              <div className="shrink-0 bg-[#EF4444]/15 border-b border-[#EF4444]/50 px-4 py-1.5 flex items-center justify-center gap-2 text-sm font-semibold text-[#FFFFFF]">
                <AlertTriangle className="w-4 h-4 text-[#EF4444]" aria-hidden="true" />
                <span>{fetchError}</span>
              </div>
            )}

            {/* MAIN 16:9 WALLBOARD STAGE */}
            <main className="flex-1 min-h-0 px-4 sm:px-6 py-3 flex flex-col overflow-hidden">
              {loading ? (
                <div className="flex-1 flex flex-col items-center justify-center gap-3">
                  <Loader2 className="w-12 h-12 text-[#F2F7FF] animate-spin" aria-hidden="true" />
                  <p className="text-lg font-semibold text-[#BDD0E2]">{tx('Loading Free Rolls...')}</p>
                </div>
              ) : !activeEvent ? (
                <div className="flex-1 flex flex-col items-center justify-center text-center gap-3 px-4">
                  <Sparkles className="w-14 h-14 text-[#BDD0E2]" aria-hidden="true" />
                  <h2 className="text-2xl sm:text-4xl font-extrabold text-[#FFFFFF]">
                    {tx('No Active Free Rolls Right Now')}
                  </h2>
                  <p className="text-base sm:text-lg text-[#BDD0E2] max-w-xl">
                    {tx('Ask The Front Desk About Upcoming Loyalty Free Rolls And Qualification Windows.')}
                  </p>
                </div>
              ) : currentSlide?.kind === 'bubble' ? (
                /* SLIDE VIEW: BUBBLE WATCH SPOTLIGHT */
                <div
                  key={`${activeEvent.id}-bubble`}
                  data-testid="tv-slide-bubble-spotlight"
                  className={`${prefersReducedMotion ? '' : 'freeroll-slide-in'} flex-1 min-h-0 rounded-2xl bg-[#0D192E] border-2 border-[#1054AE] p-5 flex flex-col overflow-hidden`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-3 pb-3 mb-3 border-b border-[#445E77]/70 shrink-0">
                    <h2 className="text-xl sm:text-2xl font-black uppercase tracking-wide text-[#FFFFFF] flex items-center gap-2.5">
                      <Flame className="w-6 h-6 text-[#F2F7FF]" aria-hidden="true" />
                      <span>{tx('Bubble Watch Spotlight')}</span>
                    </h2>
                    <div className="flex items-center gap-2.5">
                      {offPeakMult > 1 && (
                        <span className="text-xs sm:text-sm font-extrabold px-3 py-1 rounded-full bg-[#1054AE] text-[#FFFFFF]">
                          {offPeakMult}x Off-Peak Hours Active
                        </span>
                      )}
                      <span className="text-xs sm:text-sm font-bold px-3 py-1 rounded-full bg-[#132A42] border border-[#445E77] text-[#F2F7FF]">
                        {activeEvent.bubble.length} {tx('Players Chasing A Seat')}
                      </span>
                    </div>
                  </div>

                  <div className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 content-start overflow-hidden">
                    {currentSlide.rows.map((b, idx) => (
                      <div
                        key={b.id}
                        className="rounded-xl bg-[#132A42] border border-[#445E77] p-3.5 flex flex-col justify-between gap-2.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="text-sm font-mono font-black px-2 py-0.5 rounded bg-[#0D192E] border border-[#445E77] text-[#F2F7FF]">
                              #{idx + 1}
                            </span>
                            <span className="text-base sm:text-lg font-extrabold text-[#FFFFFF] truncate">
                              {b.displayName}
                            </span>
                          </div>
                          <span className="text-sm font-mono font-black text-[#F2F7FF] flex-shrink-0">
                            {b.progressPct}%
                          </span>
                        </div>

                        <div className="w-full h-3.5 rounded-full bg-[#0D192E] overflow-hidden border border-[#445E77]/70">
                          <div
                            className="h-full bg-[#1054AE] rounded-full"
                            style={{ width: `${Math.max(8, b.progressPct)}%` }}
                          />
                        </div>

                        <div className="flex items-center justify-between gap-2 text-xs sm:text-sm text-[#BDD0E2]">
                          <span className="font-mono font-bold">
                            {b.currentVal} {b.unitLabel} Logged
                          </span>
                          <span className="font-mono font-extrabold text-[#FFFFFF]">
                            {b.remaining > 0 ? `${b.remaining} ${b.unitLabel} Needed` : 'On Target'}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : currentSlide?.kind === 'prizes' ? (
                /* SLIDE VIEW: PRIZE BREAKDOWN & OFFICIAL RULES QR */
                <div
                  key={`${activeEvent.id}-prizes`}
                  data-testid="tv-slide-prizes-rules"
                  className={`${prefersReducedMotion ? '' : 'freeroll-slide-in'} flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 gap-4 overflow-hidden`}
                >
                  <section
                    aria-label="Prize Pool Payout Breakdown"
                    className="lg:col-span-7 min-h-0 rounded-2xl bg-[#0D192E] border border-[#445E77] p-5 flex flex-col overflow-hidden"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-3 mb-3 border-b border-[#445E77]/70 shrink-0">
                      <h2 className="text-xl sm:text-2xl font-black uppercase tracking-wide text-[#FFFFFF] flex items-center gap-2">
                        <DollarSign className="w-6 h-6 text-[#F2F7FF]" aria-hidden="true" />
                        <span>{tx('Prize Breakdown & Payout Schedule')}</span>
                      </h2>
                      <span className="text-sm font-black px-3.5 py-1 rounded-full bg-[#1054AE] text-[#FFFFFF]">
                        {activeEvent.effectivePrizePool > 0
                          ? `${formatMoney(activeEvent.effectivePrizePool)} GTD`
                          : tx('Promotional Prizes')}
                      </span>
                    </div>

                    {activeEvent.prizeDescription && (
                      <p className="text-sm sm:text-base font-semibold text-[#BDD0E2] mb-3 shrink-0">
                        {activeEvent.prizeDescription}
                      </p>
                    )}

                    {asArray(activeEvent.payoutRows).length === 0 ? (
                      <div className="flex-1 flex items-center justify-center text-center text-base text-[#BDD0E2]">
                        {tx('Official Payout Table Posted At Podium Prior To Shuffle Up And Deal.')}
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 content-start overflow-hidden">
                        {asArray(activeEvent.payoutRows)
                          .slice(0, 12)
                          .map((row) => (
                            <div
                              key={row.place}
                              className={`rounded-xl border px-4 py-3 flex flex-col justify-between ${
                                row.place === 1
                                  ? 'bg-[#0C55C0]/30 border-[#1054AE]'
                                  : 'bg-[#132A42] border-[#445E77]'
                              }`}
                            >
                              <div className="flex items-center justify-between text-xs sm:text-sm font-bold text-[#BDD0E2]">
                                <span>Place #{row.place}</span>
                                <span>{row.percent}%</span>
                              </div>
                              <p className="text-xl sm:text-2xl font-black font-mono text-[#FFFFFF] mt-1">
                                {formatMoney(row.amount)}
                              </p>
                            </div>
                          ))}
                      </div>
                    )}
                  </section>

                  <section
                    aria-label="Official House Rules And QR Code"
                    className="lg:col-span-5 min-h-0 rounded-2xl bg-[#0D192E] border border-[#445E77] p-5 flex flex-col justify-between gap-4 overflow-hidden"
                  >
                    <div className="space-y-3 min-h-0 overflow-hidden">
                      <h2 className="text-lg sm:text-xl font-black uppercase tracking-wide text-[#FFFFFF] flex items-center gap-2">
                        <Shield className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
                        <span>{tx('Official Rules & Stack Tiers')}</span>
                      </h2>

                      <div className="grid grid-cols-2 gap-2">
                        {stackCards.map((sc) => (
                          <div
                            key={sc.key}
                            className="rounded-xl bg-[#132A42] border border-[#445E77] px-3 py-2 min-w-0"
                          >
                            <p className="text-xs font-bold text-[#BDD0E2] truncate">{sc.label}</p>
                            <p className="text-base font-black font-mono text-[#FFFFFF] truncate">{sc.chips}</p>
                          </div>
                        ))}
                      </div>

                      {bonusSummaryLines.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {bonusSummaryLines.map((line) => (
                            <span
                              key={line}
                              className="text-xs font-bold px-2.5 py-1 rounded-full bg-[#0C55C0]/20 border border-[#1054AE]/60 text-[#F2F7FF]"
                            >
                              {line}
                            </span>
                          ))}
                        </div>
                      )}

                      <p className="text-xs sm:text-sm text-[#BDD0E2] leading-relaxed line-clamp-4">
                        {activeEvent.qualificationRulesText ||
                          'Valid Government Photo ID And Active Club Membership Card Required At Podium Check-In. Unclaimed Seats Release To Standby Alternates Per Official House Policy.'}
                      </p>
                    </div>

                    <div className="shrink-0 rounded-xl bg-[#132A42] border border-[#1054AE] p-3.5 flex items-center justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-extrabold uppercase tracking-wider text-[#BDD0E2] flex items-center gap-1.5">
                          <QrCode className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                          <span>{tx('Official Rules & Self-Service')}</span>
                        </p>
                        <p className="text-base font-black text-[#FFFFFF] mt-0.5">
                          {tx('Scan To RSVP, View Rules & Track Hours')}
                        </p>
                      </div>
                      <div className="shrink-0 rounded-xl bg-[#FFFFFF] p-1.5">
                        <WaitlistQr target={qrTarget} label="Scan For Official Free Roll Rules And RSVP" />
                      </div>
                    </div>
                  </section>
                </div>
              ) : (
                /* SLIDE VIEW: QUALIFIERS STANDINGS PAGE 1 .. PAGE N (+ RIGHT COLUMN OVERVIEW) */
                <div
                  key={`${activeEvent.id}-${currentSlide?.key || 'qualifiers-1'}`}
                  className={`${prefersReducedMotion ? '' : 'freeroll-slide-in'} flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 gap-4 overflow-hidden`}
                >
                  {/* LEFT COLUMN (60% -> 7/12): TOP QUALIFIERS LEADERBOARD */}
                  <section
                    aria-label="Top Qualifiers Leaderboard"
                    className="lg:col-span-7 min-h-0 rounded-2xl bg-[#0D192E] border border-[#445E77] p-4 flex flex-col overflow-hidden"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 mb-2.5 border-b border-[#445E77]/70 shrink-0">
                      <h2 className="text-lg sm:text-xl font-black uppercase tracking-wide text-[#FFFFFF] flex items-center gap-2">
                        <Trophy className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
                        <span>{tx('Top Qualifiers Leaderboard')}</span>
                      </h2>
                      <div className="flex items-center gap-2">
                        {currentSlide && currentSlide.totalQualPages > 1 && (
                          <span
                            data-testid="tv-qualifiers-page-badge"
                            className="text-xs font-extrabold px-2.5 py-1 rounded-full bg-[#132A42] border border-[#445E77] text-[#F2F7FF]"
                          >
                            Page {currentSlide.pageNum} Of {currentSlide.totalQualPages}
                          </span>
                        )}
                        <span className="text-xs sm:text-sm font-bold px-3 py-1 rounded-full bg-[#1054AE] text-[#FFFFFF]">
                          {activeEvent.qualifiedCount}
                          {activeEvent.maxQualifiers > 0 ? ` / ${activeEvent.maxQualifiers}` : ''} {tx('Qualified')}
                        </span>
                      </div>
                    </div>

                    {activeEvent.qualifiers.length === 0 ? (
                      <div className="flex-1 flex flex-col items-center justify-center text-center p-6">
                        <Award className="w-10 h-10 text-[#9FB3C8] mb-2" aria-hidden="true" />
                        <p className="text-lg font-bold text-[#F2F7FF]">
                          {tx('Qualification Race Is Open!')}
                        </p>
                        <p className="text-sm text-[#BDD0E2] mt-1">
                          {tx('Swipe In At Your Table To Claim The First Qualifying Spot.')}
                        </p>
                      </div>
                    ) : (
                      <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
                        <div className="grid grid-cols-12 gap-2 px-3 py-1.5 text-xs font-extrabold uppercase tracking-wider text-[#9FB3C8] border-b border-[#445E77]/60 shrink-0">
                          <span className="col-span-1">#</span>
                          <span className="col-span-4">{tx('Player')}</span>
                          <span className="col-span-3">{tx('Tier')}</span>
                          <span className="col-span-2 text-right">{activeEvent.qualificationMeta.shortLabel}</span>
                          <span className="col-span-2 text-right">{tx('Stack')}</span>
                        </div>

                        <div className="flex-1 min-h-0 flex flex-col justify-start divide-y divide-[#445E77]/40 overflow-hidden">
                          {asArray(currentSlide?.rows || activeEvent.qualifiers.slice(0, 12)).map((q) => (
                            <div
                              key={q.id}
                              className={`grid grid-cols-12 gap-2 items-center px-3 py-2 text-sm sm:text-base ${
                                q.rank <= 3 ? 'bg-[#0C55C0]/20' : ''
                              }`}
                            >
                              <span className="col-span-1 font-black font-mono text-[#F2F7FF]">
                                #{q.rank}
                              </span>
                              <span className="col-span-4 font-bold text-[#FFFFFF] truncate">
                                {q.displayName}
                              </span>
                              <span className="col-span-3 min-w-0">
                                <span className="inline-block max-w-full truncate text-xs font-bold px-2 py-0.5 rounded-full bg-[#132A42] border border-[#445E77] text-[#F2F7FF]">
                                  {q.tierLabel}
                                </span>
                              </span>
                              <span className="col-span-2 text-right font-mono font-bold text-[#BDD0E2] truncate">
                                {q.metricDisplay}
                              </span>
                              <span className="col-span-2 text-right font-mono font-extrabold text-[#FFFFFF] truncate">
                                {formatChips(q.totalChips)}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </section>

                  {/* RIGHT COLUMN (40% -> 5/12): EVENT-DAY SEAT-CLAIM OR BUBBLE WATCH + STACK TIERS + QR */}
                  <div className="lg:col-span-5 min-h-0 flex flex-col gap-3 overflow-hidden">
                    {isSeatClaimMode ? (
                      <section
                        aria-label="Event-Day Seat-Claim Countdown"
                        data-testid="tv-seat-claim-countdown"
                        className="flex-1 min-h-0 rounded-2xl bg-[#0D192E] border-2 border-[#1054AE] p-3.5 flex flex-col overflow-hidden gap-2.5"
                      >
                        <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#445E77]/70 shrink-0">
                          <h2 className="text-base sm:text-lg font-black uppercase tracking-wide text-[#FFFFFF] flex items-center gap-2">
                            <UserCheck className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
                            <span>{tx('Seat-Claim Countdown')}</span>
                          </h2>
                          <span className="text-xs font-extrabold px-2.5 py-0.5 rounded-full bg-[#1054AE] text-[#FFFFFF]">
                            {activeEvent.status === 'running' ? tx('Event Live') : tx('Check-In Open')}
                          </span>
                        </div>

                        <div className="grid grid-cols-2 gap-2.5 shrink-0">
                          <div className="rounded-xl bg-[#0C55C0]/25 border border-[#1054AE] px-3 py-2 text-center">
                            <p className="text-[11px] font-bold uppercase tracking-wider text-[#BDD0E2]">
                              {tx('Checked-In')}
                            </p>
                            <p className="text-2xl sm:text-3xl font-black font-mono text-[#FFFFFF] leading-tight">
                              {activeEvent.checkedInCount}
                            </p>
                          </div>
                          <div
                            className={`rounded-xl px-3 py-2 text-center border ${
                              activeEvent.unclaimedSeats > 0
                                ? 'bg-[#EF4444]/15 border-[#EF4444]/60'
                                : 'bg-[#132A42] border-[#445E77]'
                            }`}
                          >
                            <p className="text-[11px] font-bold uppercase tracking-wider text-[#BDD0E2]">
                              {tx('Unclaimed Seats')}
                            </p>
                            <p className="text-2xl sm:text-3xl font-black font-mono text-[#FFFFFF] leading-tight">
                              {activeEvent.unclaimedSeats}
                            </p>
                          </div>
                        </div>

                        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
                          <div className="flex items-center justify-between gap-2 pb-1.5 shrink-0">
                            <p className="text-xs font-extrabold uppercase tracking-wider text-[#9FB3C8] flex items-center gap-1.5">
                              <Users className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                              <span>{tx('Standby Alternates On Deck')}</span>
                            </p>
                            <span className="text-xs font-mono font-bold text-[#BDD0E2]">
                              {asArray(activeEvent.standbyAlternates).length} Ready
                            </span>
                          </div>

                          {asArray(activeEvent.standbyAlternates).length === 0 ? (
                            <div className="flex-1 flex items-center justify-center text-center text-xs sm:text-sm text-[#BDD0E2] px-2">
                              {tx('See The Podium To Join The Standby Alternate List.')}
                            </div>
                          ) : (
                            <div className="space-y-1.5 overflow-hidden">
                              {asArray(activeEvent.standbyAlternates).map((alt) => (
                                <div
                                  key={alt.id}
                                  className="rounded-lg bg-[#132A42] border border-[#445E77] px-2.5 py-1.5 flex items-center justify-between gap-2 text-xs sm:text-sm"
                                >
                                  <div className="flex items-center gap-2 min-w-0">
                                    <span className="font-mono font-black text-[#F2F7FF]">
                                      #{alt.priority}
                                    </span>
                                    <span className="font-bold text-[#FFFFFF] truncate">
                                      {alt.displayName}
                                    </span>
                                  </div>
                                  <span className="font-mono font-bold text-[#BDD0E2] flex-shrink-0">
                                    {alt.checkedIn ? tx('At Podium') : alt.metricDisplay}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      </section>
                    ) : (
                      /* On The Bubble Watch */
                      <section
                        aria-label="On The Bubble Watch"
                        className="flex-1 min-h-0 rounded-2xl bg-[#0D192E] border border-[#445E77] p-3.5 flex flex-col overflow-hidden"
                      >
                        <div className="flex items-center justify-between gap-2 pb-2 mb-2 border-b border-[#445E77]/70 shrink-0">
                          <h2 className="text-base sm:text-lg font-black uppercase tracking-wide text-[#FFFFFF] flex items-center gap-2">
                            <Flame className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
                            <span>{tx('On The Bubble Watch')}</span>
                          </h2>
                          <span className="text-xs font-bold text-[#BDD0E2]">{tx('Closest To Seat')}</span>
                        </div>

                        {activeEvent.bubble.length === 0 ? (
                          <div className="flex-1 flex items-center justify-center text-center text-sm text-[#BDD0E2] px-2">
                            {tx('Log Live Sessions With Your Club Card To Appear On Bubble Watch.')}
                          </div>
                        ) : (
                          <div className="space-y-2.5 overflow-hidden">
                            {activeEvent.bubble.slice(0, 5).map((b) => (
                              <div key={b.id} className="space-y-1">
                                <div className="flex items-center justify-between gap-2 text-xs sm:text-sm">
                                  <span className="font-bold text-[#FFFFFF] truncate">{b.displayName}</span>
                                  <span className="font-mono font-bold text-[#BDD0E2] flex-shrink-0">
                                    {b.remaining > 0
                                      ? `${b.remaining} ${b.unitLabel} Needed`
                                      : `${b.progressPct}%`}
                                  </span>
                                </div>
                                <div className="w-full h-2.5 rounded-full bg-[#132A42] overflow-hidden border border-[#445E77]/60">
                                  <div
                                    className="h-full bg-[#1054AE] rounded-full"
                                    style={{ width: `${Math.max(6, b.progressPct)}%` }}
                                  />
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </section>
                    )}

                    {/* Starting Stack Tiers & Bonus Chips + Off-Peak Multiplier */}
                    <section
                      aria-label="Starting Stack Tiers And Bonus Chips"
                      className="shrink-0 rounded-2xl bg-[#0D192E] border border-[#445E77] p-3.5 space-y-2.5"
                    >
                      <h2 className="text-sm sm:text-base font-black uppercase tracking-wide text-[#FFFFFF] flex items-center gap-2">
                        <Sparkles className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                        <span>{tx('Starting Stack Tiers & Bonus Chips')}</span>
                      </h2>

                      {offPeakMult > 1 && (
                        <div className="rounded-xl bg-[#1054AE] px-3 py-1.5 flex flex-wrap items-center justify-between gap-1 text-xs sm:text-sm font-extrabold text-[#FFFFFF]">
                          <span>{offPeakMult}x Off-Peak Hours Active</span>
                          {offPeakSchedule && <span className="text-[#F2F7FF] font-semibold">{offPeakSchedule}</span>}
                        </div>
                      )}

                      <div className="grid grid-cols-2 gap-2">
                        {stackCards.map((sc) => (
                          <div
                            key={sc.key}
                            className="rounded-xl bg-[#132A42] border border-[#445E77] px-3 py-2 min-w-0"
                          >
                            <p className="text-[11px] font-bold text-[#BDD0E2] truncate">{sc.label}</p>
                            <p className="text-sm sm:text-base font-black font-mono text-[#FFFFFF] truncate">
                              {sc.chips}
                            </p>
                          </div>
                        ))}
                      </div>

                      {bonusSummaryLines.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-0.5">
                          {bonusSummaryLines.map((line) => (
                            <span
                              key={line}
                              className="text-[11px] font-bold px-2.5 py-1 rounded-full bg-[#0C55C0]/20 border border-[#1054AE]/60 text-[#F2F7FF]"
                            >
                              {line}
                            </span>
                          ))}
                        </div>
                      )}
                    </section>

                    {/* Check-In / Progress QR Code Card */}
                    <section
                      aria-label="Check-In And Progress QR Code"
                      className="shrink-0 rounded-2xl bg-[#0D192E] border border-[#445E77] p-3 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-extrabold uppercase tracking-wider text-[#9FB3C8] flex items-center gap-1.5">
                          <QrCode className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                          <span>{tx('Player Progress & RSVP')}</span>
                        </p>
                        <p className="text-sm sm:text-base font-extrabold text-[#FFFFFF] mt-0.5">
                          {tx('Scan To Track Hours & Confirm Seat')}
                        </p>
                        <p className="text-xs text-[#BDD0E2] mt-0.5">
                          {tx('Check Live Tier Progress Or Self Check-In On Event Day')}
                        </p>
                      </div>
                      <div className="shrink-0 rounded-xl bg-[#FFFFFF] p-1.5">
                        <WaitlistQr target={qrTarget} label="Scan For Free Roll Progress And Check-In" />
                      </div>
                    </section>
                  </div>
                </div>
              )}
            </main>

            {/* 40-Foot Pagination Pills, Page Indicator & Pause Auto-Page Control */}
            {activeEvent && tvSlides.length >= 1 && (
              <div
                data-testid="tv-pagination-bar"
                onClick={(e) => e.stopPropagation()}
                className="shrink-0 px-4 sm:px-6 pb-2 flex flex-wrap items-center justify-between gap-2"
              >
                <div className="flex items-center gap-2">
                  <span
                    data-testid="tv-page-indicator"
                    className="text-xs sm:text-sm font-extrabold font-mono px-3 py-1 rounded-full bg-[#0D192E] border border-[#445E77] text-[#F2F7FF]"
                  >
                    Page {slideIndex + 1} Of {tvSlides.length}
                  </span>

                  {freerolls.length > 1 && (
                    <div className="flex items-center gap-1.5">
                      {freerolls.map((fr, idx) => (
                        <SatinButton
                          key={fr.id}
                          variant={idx === currentIndex ? 'primary' : 'secondary'}
                          size="sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            setCurrentIndex(idx);
                            setSlideIndex(0);
                          }}
                          aria-label={`Show Free Roll ${idx + 1}: ${fr.name}`}
                          className={`h-3 rounded-full transition-all border-0 ${
                            idx === currentIndex ? 'w-8' : 'w-3'
                          }`}
                        />
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {tvSlides.map((slide, idx) => (
                    <SatinButton
                      key={slide.key}
                      variant={idx === slideIndex ? 'primary' : 'secondary'}
                      size="sm"
                      data-testid={`tv-page-pill-${idx + 1}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSlideIndex(idx);
                      }}
                      className="px-2.5 py-1 rounded-full text-xs font-bold"
                    >
                      {slide.pillLabel}
                    </SatinButton>
                  ))}

                  {tvSlides.length > 1 && (
                    <SatinButton
                      variant={autoPagePaused ? 'primary' : 'secondary'}
                      size="sm"
                      aria-pressed={autoPagePaused}
                      data-testid="tv-auto-page-toggle"
                      onClick={(e) => {
                        e.stopPropagation();
                        setAutoPagePaused((prev) => !prev);
                      }}
                      className="px-3 py-1 rounded-full text-xs font-bold flex items-center gap-1"
                    >
                      {autoPagePaused ? (
                        <Play className="w-3.5 h-3.5" aria-hidden="true" />
                      ) : (
                        <Pause className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                      <span>{autoPagePaused ? 'Resume Auto-Page' : 'Pause Auto-Page'}</span>
                    </SatinButton>
                  )}
                </div>
              </div>
            )}

            {/* Footer Bar */}
            <footer
              aria-label="Free Rolls Display Footer"
              className="shrink-0 border-t border-[#445E77] bg-[#0A1829] px-5 py-1.5 flex items-center justify-between gap-4 text-xs sm:text-sm text-[#BDD0E2]"
            >
              <span className="font-semibold">{tx('Powered By Smarter.Poker Club Commander')}</span>
              {freerolls.length > 1 ? (
                <span className="font-mono font-bold text-[#F2F7FF]">
                  Event {currentIndex + 1} / {freerolls.length}
                </span>
              ) : (
                <span className="font-mono font-bold text-[#F2F7FF]">
                  {autoPaginateEnabled && !autoPagePaused
                    ? `Auto-Page ${pageSeconds}s`
                    : autoPagePaused
                      ? 'Auto-Page Paused'
                      : 'Live Standings'}
                </span>
              )}
            </footer>
          </div>
        </div>
      </TvDisplayShell>
    </>
  );
}
