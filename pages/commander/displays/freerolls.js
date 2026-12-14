/**
 * Free Rolls Live Qualification & Bubble Wallboard - Room TV Display
 * /commander/displays/freerolls
 *
 * Full-screen 100vh zero-scroll Fire TV safe wallboard showing:
 *  - Active Freeroll Name, Live Countdown Timer, $GTD Prize Pool Hero Badge,
 *    Qualification Type/Threshold pill, and optional Sponsor Banner
 *  - Left Column (60%): Top Qualifiers Leaderboard (Rank #, Privacy-Masked Name,
 *    Tier Badge, Hours/Points, Starting Stack Chips)
 *  - Right Column (40%): On The Bubble Watch with visual progress bars,
 *    Starting Stack Tiers & Bonus Chips Card (with Off-Peak Multiplier Banner),
 *    and Check-In / Progress QR Code
 *  - Auto-rotates cleanly between multiple active freerolls every 20s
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
} from 'lucide-react';
import DisplayPreviewBackButton from '../../../src/components/commander/displays/DisplayPreviewBackButton';
import TvDisplayShell from '../../../src/components/commander/displays/TvDisplayShell';
import WaitlistQr from '../../../src/components/commander/displays/WaitlistQr';
import SEOHead from '../../../src/components/seo/SEOHead';
import InlineStyle from '../../../src/components/commander/shared/InlineStyle';
import { SatinButton } from '../../../src/components/commander/shared/Satin';
import useClubBranding from '../../../src/lib/commander/useClubBranding';
import useWakeLock from '../../../src/hooks/useWakeLock';
import useClientNow, { formatClientTime, formatClientDate } from '../../../src/hooks/useClientNow';
import useDisplayHeartbeat from '../../../src/hooks/useDisplayHeartbeat';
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
  evaluateQualification,
  normalizeFreerollSettings,
} from '../../../src/lib/commander/freerollTemplates';
import {
  saveTvBoardSnapshot,
  loadTvBoardSnapshot,
  formatSnapshotAgeLabel,
} from '../../../src/lib/commander/tvOfflineSnapshot';

const ROTATE_INTERVAL_MS = 20000;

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
      };
    })
    .sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : b.sortScore - a.sortScore))
    .slice(0, 10);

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
      };
    })
    .sort((a, b) => b.progressPct - a.progressPct || a.remaining - b.remaining)
    .slice(0, 5);

  const prizePool = Math.max(0, Number(fr.prize_pool) || 0);
  const progressivePoolAccrued = Math.max(
    0,
    Number(fr.progressive_pool_accrued ?? raw.progressive_pool_accrued) || 0
  );
  const effectivePrizePool = Math.max(
    0,
    Number(fr.effective_prize_pool ?? raw.effective_prize_pool) || prizePool + progressivePoolAccrued
  );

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
    .slice(0, 6);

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
    prizePool,
    progressivePoolAccrued,
    effectivePrizePool,
    prizeDescription: fr.prize_description || '',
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
  const [now, setNow] = useClientNow();
  const [venueId, setVenueId] = useState(null);
  const [offlineSnapLabel, setOfflineSnapLabel] = useState('');

  useWakeLock();
  const { deviceId, deviceConfig } = useDisplayHeartbeat({ venueId, currentScreen: 'freerolls' });
  const { loaded: boardLoaded, staleLabel, markGood } = useTvScreen();
  const bilingual = useVenueBilingualMode(venueId, router.query.bilingual || router.query.lang);
  const tr = bilingual.tr;
  const { clubName, logoUrl: clubLogoUrl } = useClubBranding();

  const boardLoadedRef = useRef(false);
  boardLoadedRef.current = boardLoaded;

  useEffect(() => {
    try {
      const vid = router.query.venue_id || router.query.venue || getVenueId();
      if (vid) setVenueId(vid);
    } catch {
      // Ignore auth storage errors
    }
  }, [router.query.venue_id, router.query.venue]);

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
    [venueId, queryFreerollId, markGood, setNow]
  );

  useEffect(() => {
    if (!venueId) {
      setLoading(false);
      return undefined;
    }
    const controller = new AbortController();
    fetchData(controller.signal);
    const poll = setInterval(() => fetchData(controller.signal), 30000);
    const clock = setInterval(() => setNow(new Date()), 1000);
    return () => {
      controller.abort();
      clearInterval(poll);
      clearInterval(clock);
    };
  }, [venueId, fetchData, setNow]);

  useCommanderSync(venueId, () => fetchData(), { entities: ['freerolls', 'promotions', 'settings'] });

  useEffect(() => {
    setCurrentIndex((prev) => (freerolls.length === 0 ? 0 : prev >= freerolls.length ? 0 : prev));
  }, [freerolls.length]);

  // Auto-rotate between multiple active freerolls every 20s
  useEffect(() => {
    if (freerolls.length <= 1) return undefined;
    const rotate = setTimeout(() => {
      setCurrentIndex((i) => (i + 1) % freerolls.length);
    }, ROTATE_INTERVAL_MS);
    return () => clearTimeout(rotate);
  }, [freerolls.length, currentIndex]);

  const activeEvent = freerolls[currentIndex] || null;
  const isSeatClaimMode = isEventDaySeatClaimWindow(activeEvent, now);
  const activeRecentQualifiers = asArray(activeEvent?.recentQualifiers);
  const celebrationIdx =
    activeRecentQualifiers.length > 0 && now
      ? Math.floor(now.getTime() / 6000) % activeRecentQualifiers.length
      : 0;
  const featuredRecentQualifier = activeRecentQualifiers[celebrationIdx] || null;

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
                  {clubName || 'Poker Room'} - {tr('FREE ROLL QUALIFICATION BOARD')}
                </p>
                <h1 className="text-lg sm:text-2xl lg:text-3xl font-black text-[#FFFFFF] leading-tight truncate">
                  {activeEvent ? activeEvent.name : tr('Club Free Rolls')}
                </h1>
              </div>
            </div>

            {/* Event Prize Pool + Countdown + Qualification Pill */}
            {activeEvent && (
              <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
                {activeEvent.effectivePrizePool > 0 && (
                  <div className="rounded-xl bg-[#0D192E] border-2 border-[#BDD0E2]/60 px-4 py-1.5 text-center">
                    <p className="text-[11px] font-extrabold uppercase tracking-wider text-[#BDD0E2]">
                      {tr('Guaranteed Prize Pool')}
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
                    <span>{tr('Countdown')}</span>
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

            {/* Room Clock */}
            <div className="text-right hidden xl:block flex-shrink-0">
              <p className="text-2xl font-bold font-mono text-[#FFFFFF] leading-none">
                {formatClientTime(now, { hour: 'numeric', minute: '2-digit', second: '2-digit' })}
              </p>
              <p className="text-xs font-semibold text-[#F2F7FF] mt-1">
                {formatClientDate(now, { weekday: 'short', month: 'short', day: 'numeric' })}
              </p>
            </div>
          </header>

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
                {tr('Presented By')} {activeEvent.sponsor.name}
              </span>
              {activeEvent.sponsor.tagline && (
                <span className="text-[#BDD0E2] font-medium">{activeEvent.sponsor.tagline}</span>
              )}
            </div>
          )}

          {/* Just Qualified Celebration Banner */}
          {featuredRecentQualifier && (
            <div
              data-testid="tv-just-qualified-banner"
              className="shrink-0 bg-[#0C55C0] border-b-2 border-[#BDD0E2]/70 px-5 py-1.5 flex flex-wrap items-center justify-center gap-2.5 text-sm sm:text-base font-black text-[#FFFFFF]"
            >
              <Sparkles className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" aria-hidden="true" />
              <span>
                Just Qualified: {featuredRecentQualifier.displayName} Locked In A Seat!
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

          {/* MAIN 16:9 TWO-COLUMN WALLBOARD STAGE */}
          <main className="flex-1 min-h-0 px-4 sm:px-6 py-3 flex flex-col overflow-hidden">
            {loading ? (
              <div className="flex-1 flex flex-col items-center justify-center gap-3">
                <Loader2 className="w-12 h-12 text-[#F2F7FF] animate-spin" aria-hidden="true" />
                <p className="text-lg font-semibold text-[#BDD0E2]">{tr('Loading Free Rolls...')}</p>
              </div>
            ) : !activeEvent ? (
              <div className="flex-1 flex flex-col items-center justify-center text-center gap-3 px-4">
                <Sparkles className="w-14 h-14 text-[#BDD0E2]" aria-hidden="true" />
                <h2 className="text-2xl sm:text-4xl font-extrabold text-[#FFFFFF]">
                  {tr('No Active Free Rolls Right Now')}
                </h2>
                <p className="text-base sm:text-lg text-[#BDD0E2] max-w-xl">
                  {tr('Ask The Front Desk About Upcoming Loyalty Free Rolls And Qualification Windows.')}
                </p>
              </div>
            ) : (
              <div
                key={activeEvent.id}
                className="freeroll-slide-in flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 gap-4 overflow-hidden"
              >
                {/* LEFT COLUMN (60% -> 7/12): TOP QUALIFIERS LEADERBOARD */}
                <section
                  aria-label="Top Qualifiers Leaderboard"
                  className="lg:col-span-7 min-h-0 rounded-2xl bg-[#0D192E] border border-[#445E77] p-4 flex flex-col overflow-hidden"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 mb-2.5 border-b border-[#445E77]/70 shrink-0">
                    <h2 className="text-lg sm:text-xl font-black uppercase tracking-wide text-[#FFFFFF] flex items-center gap-2">
                      <Trophy className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
                      <span>{tr('Top Qualifiers Leaderboard')}</span>
                    </h2>
                    <span className="text-xs sm:text-sm font-bold px-3 py-1 rounded-full bg-[#1054AE] text-[#FFFFFF]">
                      {activeEvent.qualifiedCount}
                      {activeEvent.maxQualifiers > 0 ? ` / ${activeEvent.maxQualifiers}` : ''} {tr('Qualified')}
                    </span>
                  </div>

                  {activeEvent.qualifiers.length === 0 ? (
                    <div className="flex-1 flex flex-col items-center justify-center text-center p-6">
                      <Award className="w-10 h-10 text-[#9FB3C8] mb-2" aria-hidden="true" />
                      <p className="text-lg font-bold text-[#F2F7FF]">
                        {tr('Qualification Race Is Open!')}
                      </p>
                      <p className="text-sm text-[#BDD0E2] mt-1">
                        {tr('Swipe In At Your Table To Claim The First Qualifying Spot.')}
                      </p>
                    </div>
                  ) : (
                    <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
                      <div className="grid grid-cols-12 gap-2 px-3 py-1.5 text-xs font-extrabold uppercase tracking-wider text-[#9FB3C8] border-b border-[#445E77]/60 shrink-0">
                        <span className="col-span-1">#</span>
                        <span className="col-span-4">{tr('Player')}</span>
                        <span className="col-span-3">{tr('Tier')}</span>
                        <span className="col-span-2 text-right">{activeEvent.qualificationMeta.shortLabel}</span>
                        <span className="col-span-2 text-right">{tr('Stack')}</span>
                      </div>

                      <div className="flex-1 min-h-0 flex flex-col justify-start divide-y divide-[#445E77]/40 overflow-hidden">
                        {activeEvent.qualifiers.map((q) => (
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
                          <span>{tr('Seat-Claim Countdown')}</span>
                        </h2>
                        <span className="text-xs font-extrabold px-2.5 py-0.5 rounded-full bg-[#1054AE] text-[#FFFFFF]">
                          {activeEvent.status === 'running' ? tr('Event Live') : tr('Check-In Open')}
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-2.5 shrink-0">
                        <div className="rounded-xl bg-[#0C55C0]/25 border border-[#1054AE] px-3 py-2 text-center">
                          <p className="text-[11px] font-bold uppercase tracking-wider text-[#BDD0E2]">
                            {tr('Checked-In')}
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
                            {tr('Unclaimed Seats')}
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
                            <span>{tr('Standby Alternates On Deck')}</span>
                          </p>
                          <span className="text-xs font-mono font-bold text-[#BDD0E2]">
                            {asArray(activeEvent.standbyAlternates).length} Ready
                          </span>
                        </div>

                        {asArray(activeEvent.standbyAlternates).length === 0 ? (
                          <div className="flex-1 flex items-center justify-center text-center text-xs sm:text-sm text-[#BDD0E2] px-2">
                            {tr('See The Podium To Join The Standby Alternate List.')}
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
                                  {alt.checkedIn ? tr('At Podium') : alt.metricDisplay}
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
                          <span>{tr('On The Bubble Watch')}</span>
                        </h2>
                        <span className="text-xs font-bold text-[#BDD0E2]">{tr('Closest To Seat')}</span>
                      </div>

                      {activeEvent.bubble.length === 0 ? (
                        <div className="flex-1 flex items-center justify-center text-center text-sm text-[#BDD0E2] px-2">
                          {tr('Log Live Sessions With Your Club Card To Appear On Bubble Watch.')}
                        </div>
                      ) : (
                        <div className="space-y-2.5 overflow-hidden">
                          {activeEvent.bubble.map((b) => (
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
                      <span>{tr('Starting Stack Tiers & Bonus Chips')}</span>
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
                        <span>{tr('Player Progress & RSVP')}</span>
                      </p>
                      <p className="text-sm sm:text-base font-extrabold text-[#FFFFFF] mt-0.5">
                        {tr('Scan To Track Hours & Confirm Seat')}
                      </p>
                      <p className="text-xs text-[#BDD0E2] mt-0.5">
                        {tr('Check Live Tier Progress Or Self Check-In On Event Day')}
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

          {/* Auto-Rotation Slide Indicator Dots */}
          {freerolls.length > 1 && (
            <div className="flex items-center justify-center gap-2.5 pb-2 shrink-0">
              {freerolls.map((fr, idx) => (
                <SatinButton
                  key={fr.id}
                  variant={idx === currentIndex ? 'primary' : 'secondary'}
                  size="sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    setCurrentIndex(idx);
                  }}
                  aria-label={`Show Free Roll ${idx + 1}: ${fr.name}`}
                  className={`h-3 rounded-full transition-all border-0 ${
                    idx === currentIndex ? 'w-10' : 'w-3'
                  }`}
                />
              ))}
            </div>
          )}

          {/* Footer Bar */}
          <footer
            aria-label="Free Rolls Display Footer"
            className="shrink-0 border-t border-[#445E77] bg-[#0A1829] px-5 py-1.5 flex items-center justify-between gap-4 text-xs sm:text-sm text-[#BDD0E2]"
          >
            <span className="font-semibold">{tr('Powered By Smarter.Poker Club Commander')}</span>
            {freerolls.length > 1 && (
              <span className="font-mono font-bold text-[#F2F7FF]">
                {currentIndex + 1} / {freerolls.length}
              </span>
            )}
          </footer>
        </div>
      </TvDisplayShell>
    </>
  );
}
