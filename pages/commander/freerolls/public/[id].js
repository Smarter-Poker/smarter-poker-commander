/**
 * Public Shareable Free Roll Standings & Compact Website Embed Widget
 * /commander/freerolls/public/[id]
 * /commander/freerolls/public/[id]?embed=1
 *
 * Fetches GET /api/commander/freerolls/public?freeroll_id=<id> (privacy-masked, zero PII).
 * Displays Event Name, Effective Prize Pool ($GTD + Progressive Accrued), Live Countdown,
 * Sponsor Banner (strict https:// or relative logo check), Qualification Rules & Tiers,
 * Top 25 Privacy-Masked Qualifiers Leaderboard, and Top 10 On The Bubble Progress Watch.
 *
 * Strictly #SMARTERDESIGN palette, Satin primitives, Title Case UI strings, zero em-dashes.
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useRouter } from 'next/router';
import Head from 'next/head';
import Link from 'next/link';
import {
  Trophy,
  Clock,
  Flame,
  Sparkles,
  Award,
  Users,
  Calendar,
  Share2,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  DollarSign,
  Loader2,
  ExternalLink,
} from 'lucide-react';
import SEOHead from '../../../../src/components/seo/SEOHead';
import { SatinButton, SatinPanel } from '../../../../src/components/commander/shared/Satin';
import { apiData, asArray } from '../../../../src/lib/commander/apiShape';
import { displayPlayerName } from '../../../../src/lib/commander/displayPrivacy';
import {
  FREEROLL_QUALIFICATION_TYPES,
  GAME_VARIANTS,
  TOURNAMENT_FORMATS,
  calculatePlayerStartingStack,
  evaluateQualification,
  normalizeFreerollSettings,
} from '../../../../src/lib/commander/freerollTemplates';
import { normalizeFreerollLang, tFreeroll } from '../../../../src/lib/commander/freerollBilingual';
import useClientNow, { formatClientDateTime } from '../../../../src/hooks/useClientNow';
import useVisibilityPolling from '../../../../src/hooks/useVisibilityPolling';

function formatMoney(val) {
  const n = Math.max(0, Number(val) || 0);
  return `$${Math.round(n).toLocaleString('en-US')}`;
}

function formatChips(val) {
  const n = Math.max(0, Number(val) || 0);
  return Math.round(n).toLocaleString('en-US');
}

function isSafeLogoUrl(url) {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('https://')) return true;
  return trimmed.startsWith('/') && !trimmed.startsWith('//');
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

function formatAlternateCallRemaining(expiresAt, nowDate) {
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

function getGameVariantLabel(val) {
  return GAME_VARIANTS.find((g) => g.value === val)?.label || "No-Limit Hold'em (NLHE)";
}

function getFormatLabel(val) {
  return TOURNAMENT_FORMATS.find((f) => f.value === val)?.label || 'Freezeout (Single Entry)';
}

function maskPublicName(row) {
  const preMasked = row?.display_name || row?.masked_name;
  if (typeof preMasked === 'string' && preMasked.trim()) {
    return preMasked.trim();
  }
  return displayPlayerName(row?.player_name || 'Player', false) || 'Player';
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

const STATUS_LABELS = {
  upcoming: 'Upcoming',
  qualifying: 'Qualifying Open',
  closed: 'Qualifying Closed',
  running: 'Event Live',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

export function normalizeWinnerRecap(rawRecap) {
  if (!rawRecap || typeof rawRecap !== 'object' || Array.isArray(rawRecap)) return null;
  const rawWinners =
    asArray(rawRecap.winners_summary).length > 0
      ? asArray(rawRecap.winners_summary)
      : asArray(rawRecap.winners);

  const winnersSummary = rawWinners
    .filter((w) => w && typeof w === 'object')
    .map((w, idx) => {
      const finishPosition = Math.max(1, Number(w.finish_position ?? w.place) || idx + 1);
      const rawName = String(w.display_name || w.masked_name || w.player_name || '').trim();
      const displayName = rawName
        ? displayPlayerName(rawName, false) || rawName
        : `Finisher #${finishPosition}`;
      const payoutAmount = Math.max(0, Number(w.payout_amount ?? w.payout) || 0);
      return {
        finish_position: finishPosition,
        display_name: displayName,
        payout_amount: payoutAmount,
      };
    })
    .sort((a, b) => a.finish_position - b.finish_position);

  const rawChampName = String(
    rawRecap.champion_display_name ||
      rawRecap.champion_name ||
      rawRecap.winner_name ||
      rawRecap.champion ||
      ''
  ).trim();
  const championName = rawChampName
    ? displayPlayerName(rawChampName, false) || rawChampName
    : winnersSummary[0]?.display_name || 'Event Champion';

  const championPayout = Math.max(
    0,
    Number(
      rawRecap.champion_payout ??
        rawRecap.first_place_payout ??
        rawRecap.payout ??
        winnersSummary[0]?.payout_amount
    ) || 0
  );

  const totalField = Math.max(0, Number(rawRecap.total_field) || winnersSummary.length || 0);
  const totalPrizePool = Math.max(0, Number(rawRecap.total_prize_pool) || 0);
  const chopMethod = rawRecap.chop_method ? String(rawRecap.chop_method).trim() : '';
  const summaryText = String(rawRecap.summary || rawRecap.headline || '').trim();

  return {
    champion_name: championName,
    champion_payout: championPayout,
    total_field: totalField,
    total_prize_pool: totalPrizePool,
    chop_method: chopMethod,
    summary: summaryText,
    winners_summary: winnersSummary,
  };
}

function normalizePublicStandings(raw) {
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
  const rawWinnerRecap =
    (fr.winner_recap_payload && typeof fr.winner_recap_payload === 'object' ? fr.winner_recap_payload : null) ||
    (raw.winner_recap_payload && typeof raw.winner_recap_payload === 'object' ? raw.winner_recap_payload : null) ||
    (settings.winner_recap_payload && typeof settings.winner_recap_payload === 'object'
      ? settings.winner_recap_payload
      : null);
  const winnerRecapPayload = normalizeWinnerRecap(rawWinnerRecap);

  const rawQualifiers = asArray(
    raw.top_qualifiers ||
      raw.leaderboard ||
      raw.qualifiers ||
      raw.qualified_players ||
      fr.top_qualifiers ||
      fr.qualifiers
  );
  const rawBubble = asArray(
    raw.on_the_bubble ||
      raw.bubble ||
      raw.bubble_players ||
      raw.near_qualifiers ||
      fr.on_the_bubble ||
      fr.bubble
  );

  const qualifiers = rawQualifiers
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
        displayName: maskPublicName(r),
        tierLabel: r.tier_label || stack.tierLabel || 'Qualified',
        metricDisplay: formatMetricValue(r, qType),
        sortScore: qType === 'tournament_points' ? Number(r.points_earned) || 0 : Number(r.hours_logged) || 0,
        totalChips,
      };
    })
    .sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : b.sortScore - a.sortScore))
    .slice(0, 25);

  const bubble = rawBubble
    .filter((r) => r && typeof r === 'object')
    .map((r, idx) => {
      const evalRes = evaluateQualification(fr, r);
      const currentVal = qType === 'tournament_points' ? Number(r.points_earned) || 0 : Number(r.hours_logged) || 0;
      const remaining = Number.isFinite(Number(r.remaining))
        ? Math.max(0, Number(r.remaining))
        : Math.max(0, Math.round((targetValue - currentVal) * 10) / 10);
      const progressPct = Number.isFinite(Number(r.progress_percent))
        ? Math.max(0, Math.min(99, Math.round(Number(r.progress_percent))))
        : Math.min(99, evalRes.progressPercent);
      return {
        id: String(r.id || `b-${idx}`),
        displayName: maskPublicName(r),
        metricDisplay: formatMetricValue(r, qType),
        remaining,
        unitLabel,
        progressPct,
      };
    })
    .sort((a, b) => b.progressPct - a.progressPct || a.remaining - b.remaining)
    .slice(0, 10);

  const sponsorCandidate =
    (fr.sponsor && fr.sponsor.name ? fr.sponsor : null) ||
    (raw.sponsor && raw.sponsor.name ? raw.sponsor : null) ||
    (settings.sponsor?.enabled && settings.sponsor?.name ? settings.sponsor : null);

  const sponsor = sponsorCandidate
    ? {
        name: String(sponsorCandidate.name || '').trim(),
        tagline: String(sponsorCandidate.tagline || '').trim(),
        logoUrl: isSafeLogoUrl(sponsorCandidate.logo_url) ? sponsorCandidate.logo_url.trim() : '',
      }
    : null;

  const recentQualifiers = asArray(
    raw.recent_qualifiers || raw.recentQualifiers || fr.recent_qualifiers || fr.recentQualifiers
  )
    .filter((r) => r && typeof r === 'object')
    .map((r, idx) => ({
      id: String(r.id || `rq-${idx}`),
      displayName: maskPublicName(r),
    }))
    .slice(0, 5);

  return {
    id: String(fr.id || fr.name),
    venueId: fr.venue_id ?? raw.venue_id ?? null,
    venueName: String(fr.venue_name || raw.venue_name || '').trim(),
    name: String(fr.name || 'Club Free Roll'),
    description: String(fr.description || '').trim(),
    status: String(fr.status || 'qualifying').toLowerCase(),
    scheduledDate: fr.scheduled_date || null,
    qualificationStart: fr.qualification_start || null,
    qualificationEnd: fr.qualification_end || null,
    qualificationType: qType,
    qualificationMeta: getQualTypeMeta(qType),
    threshold: targetValue,
    unitLabel,
    eligibleGames: asArray(fr.qualification_game_types),
    minStakes: fr.qualification_min_stakes || '',
    rulesText: fr.qualification_rules_text || '',
    prizePool,
    progressivePoolAccrued,
    effectivePrizePool,
    liveAddonRebuyTotal,
    livePrizePool,
    alternateCallState,
    winnerRecapPayload,
    prizeDescription: fr.prize_description || '',
    maxQualifiers: Math.max(0, Number(fr.max_qualifiers) || 0),
    qualifiedCount: Math.max(0, Number(fr.qualified_count ?? raw.qualified_count ?? qualifiers.length) || 0),
    alternateCount: Math.max(0, Number(fr.alternate_count ?? raw.alternate_count) || 0),
    sponsor,
    settings,
    qualifiers,
    bubble,
    recentQualifiers,
  };
}

export function serializeJsonLd(value) {
  return JSON.stringify(value ?? null)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export default function PublicFreerollStandingsPage() {
  const router = useRouter();
  const freerollId = typeof router.query.id === 'string' ? router.query.id.trim() : '';
  const isEmbed = router.query.embed === '1';
  const rawTheme = typeof router.query.theme === 'string' ? router.query.theme.trim().toLowerCase() : '';
  const resolvedTheme = rawTheme === 'light' ? 'light' : rawTheme === 'cobalt' ? 'cobalt' : 'dark';
  const isLightTheme = resolvedTheme === 'light';

  const [event, setEvent] = useState(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [copied, setCopied] = useState(false);
  const [manualLang, setManualLang] = useState('');
  const [now, setNow] = useClientNow();
  const sponsorImpressionSentRef = useRef('');

  const queryLang = typeof router.query.lang === 'string' ? router.query.lang.trim() : '';
  const lang = useMemo(() => {
    if (manualLang) return normalizeFreerollLang(manualLang);
    if (queryLang) return normalizeFreerollLang(queryLang);
    return 'en';
  }, [manualLang, queryLang]);
  const tx = useCallback((key, fallback) => tFreeroll(lang, key, fallback), [lang]);

  const fetchStandings = useCallback(
    async (signal) => {
      if (!freerollId) return;
      try {
        const res = await fetch(
          `/api/commander/freerolls/public?freeroll_id=${encodeURIComponent(freerollId)}`,
          signal ? { signal } : {}
        );
        if (signal?.aborted) return;

        if (!res.ok) {
          if (res.status === 404) {
            setEvent(null);
            setErrorMsg('This Free Roll Standings Page Was Not Found Or Is No Longer Public.');
          } else {
            setErrorMsg('Unable To Load Live Free Roll Standings Right Now.');
          }
          return;
        }

        const json = await res.json().catch(() => null);
        if (signal?.aborted) return;

        if (!json || json.success === false) {
          setEvent(null);
          setErrorMsg('Unable To Load Live Free Roll Standings Right Now.');
          return;
        }

        const d = apiData(json);
        const list =
          asArray(d.freerolls).length > 0
            ? asArray(d.freerolls)
            : d.freeroll && typeof d.freeroll === 'object'
              ? [d.freeroll]
              : asArray(json.data);

        const match =
          list.find((item) => String(item?.id || item?.freeroll?.id || '') === freerollId) || list[0] || null;
        const normalized = normalizePublicStandings(match);
        if (!normalized) {
          setEvent(null);
          setErrorMsg('No Public Free Roll Found For This Link.');
          return;
        }

        setEvent(normalized);
        setErrorMsg('');
      } catch (err) {
        if (err?.name !== 'AbortError' && !signal?.aborted) {
          setErrorMsg('Connection Error Loading Free Roll Standings.');
        }
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [freerollId]
  );

  useEffect(() => {
    if (!router.isReady) return undefined;
    if (!freerollId) {
      setLoading(false);
      setErrorMsg('Missing Free Roll Identifier.');
      return undefined;
    }
    const controller = new AbortController();
    fetchStandings(controller.signal);
    const clock = setInterval(() => setNow(new Date()), 1000);
    return () => {
      controller.abort();
      clearInterval(clock);
    };
  }, [router.isReady, freerollId, fetchStandings, setNow]);

  useVisibilityPolling(() => {
    fetchStandings();
  }, 60000, { enabled: Boolean(router.isReady && freerollId) });

  // Lightweight cross-device Supabase Realtime refresh subscription
  useEffect(() => {
    if (typeof window === 'undefined' || !router.isReady || !freerollId) return undefined;
    let active = true;
    let sbClient = null;
    let channel = null;

    import('../../../../src/lib/supabase')
      .then((mod) => {
        if (!active) return;
        const client = mod?.supabase || mod?.default;
        if (!client || typeof client.channel !== 'function') return;
        sbClient = client;
        try {
          channel = client
            .channel(`public-freeroll-rt-${freerollId}-${Date.now()}`)
            .on(
              'postgres_changes',
              {
                event: '*',
                schema: 'public',
                table: 'commander_freerolls',
                filter: `id=eq.${freerollId}`,
              },
              () => {
                fetchStandings();
              }
            )
            .on(
              'postgres_changes',
              {
                event: '*',
                schema: 'public',
                table: 'commander_freeroll_qualifications',
                filter: `freeroll_id=eq.${freerollId}`,
              },
              () => {
                fetchStandings();
              }
            )
            .subscribe();
        } catch {
          // Ignore realtime subscription errors on restricted networks
        }
      })
      .catch(() => {
        // Ignore dynamic supabase import errors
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
  }, [router.isReady, freerollId, fetchStandings]);

  // Privacy-safe Sponsor Impression Beacon (fires once per mounted freeroll sponsor)
  useEffect(() => {
    if (!event?.id || !event?.sponsor?.name) return;
    if (sponsorImpressionSentRef.current === event.id) return;
    sponsorImpressionSentRef.current = event.id;
    fetch(`/api/commander/freerolls/${encodeURIComponent(event.id)}/sponsor-metric`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ metric: 'impression' }),
    }).catch(() => {});
  }, [event?.id, event?.sponsor?.name]);

  const handleSponsorClick = useCallback(() => {
    if (!event?.id || !event?.sponsor?.name) return;
    fetch(`/api/commander/freerolls/${encodeURIComponent(event.id)}/sponsor-metric`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ metric: 'click' }),
    }).catch(() => {});
  }, [event?.id, event?.sponsor?.name]);

  const stackCards = useMemo(() => {
    if (!event) return [];
    const sc = event.settings?.stack_config || {};
    if (sc.mode === 'tiered' && Array.isArray(sc.tiers) && sc.tiers.length > 0) {
      return sc.tiers.slice(0, 6).map((t, idx) => ({
        key: `tier-${idx}`,
        label: t.label || (t.max_rank ? `Top ${t.max_rank}` : `${t.min_value || 0}+ ${event.unitLabel}`),
        chips: `${formatChips(t.chips || sc.base_chips)} Chips`,
      }));
    }
    if (sc.mode === 'per_unit') {
      const list = [{ key: 'base', label: 'Base Stack', chips: `${formatChips(sc.base_chips)} Chips` }];
      if (Number(sc.unit_bonus_chips) > 0) {
        list.push({
          key: 'unit',
          label: `Per Extra ${sc.unit_step || 1} ${event.unitLabel}`,
          chips: `+${formatChips(sc.unit_bonus_chips)} Chips`,
        });
      }
      return list;
    }
    return [{ key: 'flat', label: 'Starting Stack', chips: `${formatChips(sc.base_chips || 15000)} Chips` }];
  }, [event]);

  const bonusLines = useMemo(() => {
    if (!event) return [];
    const bc = event.settings?.bonus_chips || {};
    const lines = [];
    if (bc.early_bird_enabled && Number(bc.early_bird_chips) > 0) {
      lines.push(`Early Bird: +${formatChips(bc.early_bird_chips)} Chips (${bc.early_bird_minutes_before || 15}m Prior)`);
    }
    if (bc.dealer_addon_enabled && Number(bc.dealer_addon_chips) > 0) {
      lines.push(`Dealer Add-On: ${formatMoney(bc.dealer_addon_fee)} (+${formatChips(bc.dealer_addon_chips)} Chips)`);
    }
    if (bc.vip_bonus_enabled && Number(bc.vip_bonus_chips) > 0) {
      lines.push(`VIP Bonus: +${formatChips(bc.vip_bonus_chips)} Chips`);
    }
    return lines;
  }, [event]);

  const handleShare = async () => {
    if (typeof window === 'undefined') return;
    const shareUrl = window.location.href.split('?')[0];
    const title = event ? `${event.name} Standings` : 'Club Free Roll Standings';
    try {
      if (navigator.share) {
        await navigator.share({ title, url: shareUrl });
        return;
      }
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareUrl);
        setCopied(true);
        setTimeout(() => setCopied(false), 2200);
      }
    } catch {
      // Ignore share cancellation
    }
  };

  const offPeakMult = Number(event?.settings?.off_peak_multiplier) || 1;
  const offPeakSchedule = event?.settings?.off_peak_schedule || '';
  const tc = event?.settings?.tournament_config || {};
  const statusLabel = STATUS_LABELS[event?.status] || 'Active';

  const alternateCallRemaining = useMemo(() => {
    const cs = event?.alternateCallState;
    if (!cs || !cs.active) return null;
    return formatAlternateCallRemaining(cs.expires_at, now);
  }, [event?.alternateCallState, now]);

  const alternateCallPlayer = useMemo(() => {
    const cs = event?.alternateCallState;
    if (!cs || !cs.active) return '';
    return maskPublicName({
      display_name: cs.display_name,
      masked_name: cs.masked_name,
      player_name: cs.player_name || 'Alternate',
    });
  }, [event?.alternateCallState]);

  const ogId = event?.id || freerollId || '';
  const ogTitle = event ? `${event.name} | Free Roll Standings` : 'Free Roll Standings | Club Commander';
  const ogDescription = event
    ? `${event.effectivePrizePool > 0 ? `${formatMoney(event.effectivePrizePool)} GTD ` : ''}${event.name}${event.venueName ? ` At ${event.venueName}` : ''} - Live Privacy-Masked Qualification Standings And Bubble Watch.`
    : 'Live Privacy-Masked Club Free Roll Qualification Standings, Starting Stack Tiers, And Bubble Watch.';
  const ogImageUrl = ogId ? `/api/og/freeroll-card/${encodeURIComponent(ogId)}` : '';

  const sportsEventJsonLd = useMemo(() => {
    const schema = {
      '@context': 'https://schema.org',
      '@type': 'SportsEvent',
      name: event?.name || 'Club Commander Free Roll',
      description: ogDescription,
      sport: 'Poker',
      eventStatus:
        event?.status === 'cancelled'
          ? 'https://schema.org/EventCancelled'
          : 'https://schema.org/EventScheduled',
    };
    if (event?.scheduledDate) schema.startDate = event.scheduledDate;
    if (event?.venueName) {
      schema.location = {
        '@type': 'Place',
        name: event.venueName,
      };
    }
    if (event?.sponsor?.name) {
      schema.sponsor = {
        '@type': 'Organization',
        name: event.sponsor.name,
      };
    }
    return schema;
  }, [event, ogDescription]);

  const pageSurfaceClass = isLightTheme
    ? 'bg-[#FFFFFF] text-[#0D192E]'
    : resolvedTheme === 'cobalt'
      ? 'bg-[#0D192E] text-[#F2F7FF]'
      : 'bg-[#040D18] text-[#F2F7FF]';
  const cardSurfaceClass = isLightTheme
    ? 'rounded-2xl bg-[#F2F7FF] border border-[#BDD0E2] text-[#0D192E] shadow-sm'
    : '';
  const innerCardClass = isLightTheme
    ? 'rounded-xl bg-[#FFFFFF] border border-[#BDD0E2] text-[#0D192E]'
    : 'rounded-xl bg-[#0D192E] border border-[#445E77]/70';
  const chipCardClass = isLightTheme
    ? 'rounded-xl bg-[#EBF3FF] border border-[#BDD0E2] text-[#0D192E]'
    : 'rounded-xl bg-[#132A42] border border-[#445E77]';
  const headingTextClass = isLightTheme ? 'text-[#0D192E]' : 'text-[#FFFFFF]';
  const mutedTextClass = isLightTheme ? 'text-[#445E77]' : 'text-[#BDD0E2]';
  const subtleTextClass = isLightTheme ? 'text-[#445E77]' : 'text-[#9FB3C8]';

  const PanelContainer = isLightTheme ? 'section' : SatinPanel;
  const panelProps = isLightTheme ? {} : { depth: 'raised' };

  return (
    <div
      className={`${
        isEmbed ? 'min-h-0 p-2 sm:p-3' : 'min-h-screen px-3 sm:px-6 py-5 sm:py-8'
      } ${pageSurfaceClass} font-sans overflow-x-hidden`}
      data-theme={resolvedTheme}
      data-testid={isEmbed ? 'public-freeroll-embed' : 'public-freeroll-standings-page'}
    >
      <Head>
        <meta property="og:type" content="website" />
        <meta property="og:title" content={ogTitle} />
        <meta property="og:description" content={ogDescription} />
        <meta property="og:image" content={ogImageUrl} />
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="twitter:title" content={ogTitle} />
        <meta name="twitter:description" content={ogDescription} />
        <meta name="twitter:image" content={ogImageUrl} />
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: serializeJsonLd(sportsEventJsonLd) }}
        />
      </Head>

      {!isEmbed && (
        <SEOHead
          title={ogTitle}
          description={ogDescription}
          noindex={false}
        />
      )}

      <div className={`${isEmbed ? 'max-w-full' : 'max-w-4xl mx-auto'} space-y-4 min-w-0`}>
        {/* Public Cardroom Header Chrome (omitted in ?embed=1 mode) */}
        {!isEmbed ? (
          <header
            className={`flex flex-wrap items-center justify-between gap-2.5 pb-3 border-b ${
              isLightTheme ? 'border-[#BDD0E2]' : 'border-[#445E77]/60'
            }`}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-[#1054AE] flex items-center justify-center flex-shrink-0">
                <Trophy className="w-5 h-5 text-[#FFFFFF]" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <p className={`text-[11px] font-bold uppercase tracking-wider ${subtleTextClass} truncate`}>
                  {event?.venueName || 'Club Commander Poker Room'}
                </p>
                <p className={`text-sm font-extrabold ${headingTextClass} truncate`}>
                  {tx('Live Free Roll Standings')}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <SatinButton
                type="button"
                variant="secondary"
                size="sm"
                data-testid="public-lang-toggle"
                onClick={() => setManualLang(lang === 'es' ? 'en' : 'es')}
                className="min-h-[44px] sm:min-h-[38px] px-3 py-1.5 text-xs font-extrabold"
              >
                {lang === 'es' ? 'ES / EN' : 'EN / ES'}
              </SatinButton>
              <SatinButton
                type="button"
                variant="secondary"
                size="sm"
                onClick={handleShare}
                className="min-h-[44px] sm:min-h-[38px] px-3 py-1.5 text-xs font-semibold inline-flex items-center gap-1.5"
              >
                {copied ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                ) : (
                  <Share2 className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                )}
                <span>{copied ? tx('Link Copied') : tx('Share')}</span>
              </SatinButton>
              <Link
                href="/commander/my-promos"
                className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-[#1054AE] text-[#FFFFFF] text-xs font-bold inline-flex items-center gap-1.5 hover:opacity-95"
              >
                <span>{tx('My Progress & RSVP')}</span>
                <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
              </Link>
            </div>
          </header>
        ) : (
          <div className="flex items-center justify-end">
            <SatinButton
              type="button"
              variant="secondary"
              size="sm"
              data-testid="public-lang-toggle"
              onClick={() => setManualLang(lang === 'es' ? 'en' : 'es')}
              className="px-2.5 py-1 text-[11px] font-extrabold"
            >
              {lang === 'es' ? 'ES / EN' : 'EN / ES'}
            </SatinButton>
          </div>
        )}

        <main className="space-y-4 min-w-0" aria-label="Free Roll Standings">
        {loading ? (
          <SatinPanel depth="raised" className="rounded-2xl p-8 text-center">
            <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin mx-auto mb-3" aria-hidden="true" />
            <p className="text-sm font-semibold text-[#BDD0E2]">Loading Live Free Roll Standings...</p>
          </SatinPanel>
        ) : !event ? (
          <SatinPanel depth="raised" className="rounded-2xl p-6 text-center space-y-3">
            <AlertCircle className="w-8 h-8 text-[#EF4444] mx-auto" aria-hidden="true" />
            <h1 className="text-lg font-bold text-[#FFFFFF]">Free Roll Standings Unavailable</h1>
            <p className="text-sm text-[#BDD0E2] [overflow-wrap:anywhere]">
              {errorMsg || 'This Free Roll Event Could Not Be Loaded.'}
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
              <SatinButton
                type="button"
                variant="primary"
                size="sm"
                onClick={() => {
                  setLoading(true);
                  setErrorMsg('');
                  fetchStandings();
                }}
              >
                Retry
              </SatinButton>
              {!isEmbed && (
                <Link
                  href="/commander/my-promos"
                  className="text-xs font-semibold text-[#F2F7FF] underline px-2 py-1"
                >
                  Open My Promos &amp; Free Rolls
                </Link>
              )}
            </div>
          </SatinPanel>
        ) : (
          <>
            {/* Event Hero Banner */}
            <PanelContainer
              {...panelProps}
              className={`${cardSurfaceClass} rounded-2xl p-4 sm:p-5 space-y-4 min-w-0`}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[11px] font-extrabold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-[#1054AE] text-[#FFFFFF]">
                      {statusLabel}
                    </span>
                    <span
                      className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${
                        isLightTheme
                          ? 'bg-[#EBF3FF] border-[#BDD0E2] text-[#0D192E]'
                          : 'bg-[#132A42] border-[#445E77] text-[#F2F7FF]'
                      }`}
                    >
                      {event.qualificationMeta.shortLabel}
                    </span>
                    {event.qualifiedCount > 0 && (
                      <span
                        className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border inline-flex items-center gap-1 ${
                          isLightTheme
                            ? 'bg-[#EBF3FF] border-[#1054AE]/50 text-[#1054AE]'
                            : 'bg-[#0C55C0]/25 border-[#1054AE]/60 text-[#F2F7FF]'
                        }`}
                      >
                        <Users className="w-3 h-3" aria-hidden="true" />
                        <span>
                          {event.qualifiedCount}
                          {event.maxQualifiers > 0 ? ` / ${event.maxQualifiers}` : ''} {tx('Qualified')}
                        </span>
                      </span>
                    )}
                  </div>

                  <h1 className={`text-xl sm:text-2xl font-black ${headingTextClass} leading-tight [overflow-wrap:anywhere]`}>
                    {event.name}
                  </h1>

                  {event.scheduledDate && (
                    <p className={`text-xs sm:text-sm ${mutedTextClass} flex items-center gap-1.5`}>
                      <Calendar className={`w-3.5 h-3.5 ${subtleTextClass} flex-shrink-0`} aria-hidden="true" />
                      <span>
                        {formatClientDateTime(event.scheduledDate, {
                          weekday: 'short',
                          month: 'short',
                          day: 'numeric',
                          hour: 'numeric',
                          minute: '2-digit',
                        })}
                      </span>
                    </p>
                  )}
                </div>

                {/* Prize Pool & Countdown */}
                <div className="flex flex-wrap sm:flex-nowrap items-stretch gap-2.5 w-full sm:w-auto">
                  {event.effectivePrizePool > 0 && (
                    <div
                      className={`flex-1 sm:flex-initial rounded-xl border-2 border-[#1054AE] px-3.5 py-2 text-center min-w-[130px] ${
                        isLightTheme ? 'bg-[#FFFFFF]' : 'bg-[#0D192E]'
                      }`}
                      data-testid="public-freeroll-prize-pool"
                    >
                      <p className={`text-[10px] font-extrabold uppercase tracking-wider ${subtleTextClass}`}>
                        {tx('Guaranteed Pool')}
                      </p>
                      <p className={`text-xl font-black ${headingTextClass} leading-tight`}>
                        {formatMoney(event.effectivePrizePool)} GTD
                      </p>
                      {event.progressivePoolAccrued > 0 && (
                        <p
                          className={`text-[11px] font-bold mt-0.5 px-2 py-0.5 rounded-full border inline-block ${
                            isLightTheme
                              ? 'bg-[#EBF3FF] border-[#1054AE]/50 text-[#1054AE]'
                              : 'bg-[#0C55C0]/30 border-[#1054AE]/60 text-[#F2F7FF]'
                          }`}
                        >
                          +{formatMoney(event.progressivePoolAccrued)} Progressive
                        </p>
                      )}
                    </div>
                  )}

                  <div className={`flex-1 sm:flex-initial ${innerCardClass} px-3.5 py-2 text-center min-w-[130px]`}>
                    <p className={`text-[10px] font-extrabold uppercase tracking-wider ${subtleTextClass} flex items-center justify-center gap-1`}>
                      <Clock className={`w-3 h-3 ${isLightTheme ? 'text-[#1054AE]' : 'text-[#F2F7FF]'}`} aria-hidden="true" />
                      <span>{tx('Countdown')}</span>
                    </p>
                    <p className={`text-base sm:text-lg font-extrabold font-mono ${headingTextClass} leading-tight mt-0.5`}>
                      {formatCountdown(event.scheduledDate, now)}
                    </p>
                  </div>
                </div>
              </div>

              {/* Event-Day Alternate Call-Up Notice */}
              {alternateCallRemaining && alternateCallPlayer && (
                <div
                  role="alert"
                  data-testid="public-alternate-callup-banner"
                  className="rounded-xl bg-[#C62828] border border-[#FFFFFF]/40 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs sm:text-sm font-black uppercase tracking-wide text-[#FFFFFF]"
                >
                  <span className="inline-flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 flex-shrink-0" aria-hidden="true" />
                    <span>
                      {lang === 'es'
                        ? `${tx('Seat Open')} · ${tx('Alternate Called')}: ${alternateCallPlayer}`
                        : `SEAT OPEN · ALTERNATE CALLED: ${alternateCallPlayer}`}
                    </span>
                  </span>
                  <span className="font-mono">
                    {alternateCallRemaining} {tx('To Claim At Podium')}
                  </span>
                </div>
              )}

              {/* Live Event-Day Prize Pool Ticker */}
              {(event.liveAddonRebuyTotal > 0 || event.livePrizePool > event.effectivePrizePool) && (
                <div
                  data-testid="public-live-prize-ticker"
                  className="rounded-xl bg-[#1054AE] px-3.5 py-2 flex flex-wrap items-center justify-center gap-2 text-xs sm:text-sm font-black text-[#FFFFFF]"
                >
                  <DollarSign className="w-4 h-4 flex-shrink-0" aria-hidden="true" />
                  <span>
                    {`${formatMoney(event.effectivePrizePool)} GTD + ${formatMoney(event.liveAddonRebuyTotal)} ${tx('Add-Ons')} = ${formatMoney(event.livePrizePool)} ${tx('Live Prize Pool')}`}
                  </span>
                </div>
              )}

              {/* Official Final Results Spotlight Card (Completed Events With Winner Recap Payload) */}
              {event.status === 'completed' && event.winnerRecapPayload && (
                <section
                  aria-label="Official Final Results"
                  data-testid="public-winner-recap-banner"
                  className={`rounded-xl border-2 border-[#1054AE] p-4 space-y-3 ${
                    isLightTheme ? 'bg-[#EBF3FF] text-[#0D192E]' : 'bg-[#132240] text-[#FFFFFF]'
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2.5">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-10 h-10 rounded-xl bg-[#1054AE] flex items-center justify-center flex-shrink-0">
                        <Trophy className="w-5 h-5 text-[#FFFFFF]" aria-hidden="true" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p className={`text-[11px] font-extrabold uppercase tracking-wider ${subtleTextClass}`}>
                            Official Final Results
                          </p>
                          <span className="text-[10px] font-extrabold uppercase tracking-wider px-2 py-0.5 rounded-full bg-[#1054AE] text-[#FFFFFF]">
                            {tx('Winner Spotlight')}
                          </span>
                          {event.winnerRecapPayload.chop_method && (
                            <span
                              className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full border ${
                                isLightTheme
                                  ? 'bg-[#FFFFFF] border-[#BDD0E2] text-[#0D192E]'
                                  : 'bg-[#0D192E] border-[#445E77] text-[#F2F7FF]'
                              }`}
                            >
                              {event.winnerRecapPayload.chop_method} Chop
                            </span>
                          )}
                        </div>
                        <p
                          data-testid="public-final-results-champion"
                          className={`text-base sm:text-lg font-black ${headingTextClass} [overflow-wrap:anywhere] mt-0.5`}
                        >
                          {event.winnerRecapPayload.champion_name}
                          {event.winnerRecapPayload.champion_payout > 0
                            ? ` · ${formatMoney(event.winnerRecapPayload.champion_payout)}`
                            : ''}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {event.winnerRecapPayload.total_field > 0 && (
                        <span
                          data-testid="public-final-results-field"
                          className={`text-xs font-bold px-2.5 py-1 rounded-full border inline-flex items-center gap-1 ${
                            isLightTheme
                              ? 'bg-[#FFFFFF] border-[#BDD0E2] text-[#0D192E]'
                              : 'bg-[#0D192E] border-[#445E77] text-[#F2F7FF]'
                          }`}
                        >
                          <Users className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>
                            {event.winnerRecapPayload.total_field}{' '}
                            {event.winnerRecapPayload.total_field === 1 ? 'Player' : 'Players'}
                          </span>
                        </span>
                      )}
                      {event.winnerRecapPayload.champion_payout > 0 && (
                        <span
                          data-testid="public-final-results-payout"
                          className="text-xs font-extrabold px-2.5 py-1 rounded-full bg-[#0C55C0] text-[#FFFFFF]"
                        >
                          1st Place: {formatMoney(event.winnerRecapPayload.champion_payout)}
                        </span>
                      )}
                    </div>
                  </div>

                  {event.winnerRecapPayload.winners_summary.length > 0 && (
                    <div
                      data-testid="public-final-results-winners"
                      className={`rounded-xl border divide-y ${
                        isLightTheme
                          ? 'bg-[#FFFFFF] border-[#BDD0E2] divide-[#BDD0E2]'
                          : 'bg-[#0D192E] border-[#445E77]/70 divide-[#445E77]/40'
                      }`}
                    >
                      <div
                        className={`grid grid-cols-12 gap-2 px-3 py-1.5 text-[11px] font-extrabold uppercase tracking-wider ${subtleTextClass}`}
                      >
                        <span className="col-span-2">Place</span>
                        <span className="col-span-6">{tx('Player')}</span>
                        <span className="col-span-4 text-right">Payout</span>
                      </div>
                      {event.winnerRecapPayload.winners_summary.map((w) => (
                        <div
                          key={`${w.finish_position}-${w.display_name}`}
                          className={`grid grid-cols-12 gap-2 items-center px-3 py-2 text-xs sm:text-sm ${
                            w.finish_position === 1
                              ? isLightTheme
                                ? 'bg-[#EBF3FF]/70'
                                : 'bg-[#0C55C0]/20'
                              : ''
                          }`}
                        >
                          <span className={`col-span-2 font-black font-mono ${headingTextClass}`}>
                            #{w.finish_position}
                          </span>
                          <span className={`col-span-6 font-bold ${headingTextClass} truncate`}>
                            {w.display_name}
                          </span>
                          <span className={`col-span-4 text-right font-mono font-extrabold ${headingTextClass}`}>
                            {formatMoney(w.payout_amount)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              )}

              {/* Sponsor Banner (strict https:// or relative path check, privacy-safe impression/click beacon) */}
              {event.sponsor && (
                <div
                  role="button"
                  tabIndex={0}
                  onClick={handleSponsorClick}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      handleSponsorClick();
                    }
                  }}
                  data-testid="public-freeroll-sponsor-banner"
                  className={`${chipCardClass} px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5 text-xs sm:text-sm cursor-pointer`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {event.sponsor.logoUrl && (
                      <img
                        src={event.sponsor.logoUrl}
                        alt={event.sponsor.name}
                        className="h-7 w-auto max-w-[100px] object-contain rounded flex-shrink-0"
                        onError={(e) => {
                          e.target.style.display = 'none';
                        }}
                      />
                    )}
                    <span className={`font-extrabold uppercase tracking-wide ${headingTextClass} [overflow-wrap:anywhere]`}>
                      {tx('Presented By')} {event.sponsor.name}
                    </span>
                  </div>
                  {event.sponsor.tagline && (
                    <span className={`${mutedTextClass} font-medium [overflow-wrap:anywhere]`}>
                      {event.sponsor.tagline}
                    </span>
                  )}
                </div>
              )}

              {/* Just Qualified Celebration Strip */}
              {event.recentQualifiers.length > 0 && (
                <div
                  className={`rounded-xl border border-[#1054AE] px-3.5 py-2 flex flex-wrap items-center gap-2 text-xs font-bold ${
                    isLightTheme ? 'bg-[#EBF3FF] text-[#0D192E]' : 'bg-[#0C55C0]/25 text-[#FFFFFF]'
                  }`}
                >
                  <Sparkles className={`w-4 h-4 flex-shrink-0 ${isLightTheme ? 'text-[#1054AE]' : 'text-[#F2F7FF]'}`} aria-hidden="true" />
                  <span>
                    {tx('Just Qualified')}: {event.recentQualifiers[0].displayName} {tx('Locked In A Seat')}!
                  </span>
                </div>
              )}
            </PanelContainer>

            {/* Qualification Rules & Stack Tiers */}
            <PanelContainer
              {...panelProps}
              className={`${cardSurfaceClass} rounded-2xl p-4 sm:p-5 space-y-3.5 min-w-0`}
            >
              <div
                className={`flex flex-wrap items-center justify-between gap-2 pb-2 border-b ${
                  isLightTheme ? 'border-[#BDD0E2]' : 'border-[#445E77]/60'
                }`}
              >
                <h2 className={`text-sm sm:text-base font-extrabold uppercase tracking-wide ${headingTextClass} flex items-center gap-2`}>
                  <Award className={`w-4 h-4 ${isLightTheme ? 'text-[#1054AE]' : 'text-[#F2F7FF]'}`} aria-hidden="true" />
                  <span>{tx('Qualification Rules & Stack Tiers')}</span>
                </h2>
                {event.threshold > 0 && (
                  <span
                    className={`text-xs font-bold px-2.5 py-1 rounded-full border ${
                      isLightTheme
                        ? 'bg-[#EBF3FF] border-[#BDD0E2] text-[#0D192E]'
                        : 'bg-[#132A42] border-[#445E77] text-[#F2F7FF]'
                    }`}
                  >
                    Target: {event.threshold} {event.unitLabel}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                <div className={`${innerCardClass} p-3 space-y-1 min-w-0`}>
                  <p className={`text-[11px] font-bold uppercase tracking-wider ${subtleTextClass}`}>
                    {tx('Qualification Method')}
                  </p>
                  <p className={`text-sm font-bold ${headingTextClass}`}>
                    {event.qualificationMeta.label}
                  </p>
                  {(event.eligibleGames.length > 0 || event.minStakes) && (
                    <p className={`${mutedTextClass} [overflow-wrap:anywhere]`}>
                      {event.eligibleGames.length > 0
                        ? `Eligible Games: ${event.eligibleGames.join(', ').toUpperCase()}`
                        : ''}
                      {event.eligibleGames.length > 0 && event.minStakes ? ' · ' : ''}
                      {event.minStakes ? `Stakes: ${event.minStakes}` : ''}
                    </p>
                  )}
                </div>

                <div className={`${innerCardClass} p-3 space-y-1 min-w-0`}>
                  <p className={`text-[11px] font-bold uppercase tracking-wider ${subtleTextClass}`}>
                    {tx('Tournament Format')}
                  </p>
                  <p className={`text-sm font-bold ${headingTextClass} [overflow-wrap:anywhere]`}>
                    {getGameVariantLabel(tc.game_variant)} · {getFormatLabel(tc.format)}
                  </p>
                  <p className={mutedTextClass}>
                    {tc.blind_level_minutes || 15} Min Levels · Blinds {tc.starting_blinds || '100/200'}
                    {tc.big_blind_ante ? ' (BBA)' : ''}
                  </p>
                </div>
              </div>

              {offPeakMult > 1 && (
                <div className="rounded-xl bg-[#1054AE] px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs font-extrabold text-[#FFFFFF]">
                  <span>{offPeakMult}x Off-Peak Hours Bonus Active</span>
                  {offPeakSchedule && <span className="text-[#F2F7FF] font-semibold">{offPeakSchedule}</span>}
                </div>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {stackCards.map((sc) => (
                  <div
                    key={sc.key}
                    className={`${chipCardClass} px-3 py-2 min-w-0`}
                  >
                    <p className={`text-[11px] font-bold ${mutedTextClass} truncate`}>{sc.label}</p>
                    <p className={`text-sm font-black font-mono ${headingTextClass} truncate`}>{sc.chips}</p>
                  </div>
                ))}
              </div>

              {bonusLines.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {bonusLines.map((line) => (
                    <span
                      key={line}
                      className={`text-[11px] font-bold px-2.5 py-1 rounded-full border ${
                        isLightTheme
                          ? 'bg-[#EBF3FF] border-[#1054AE]/50 text-[#1054AE]'
                          : 'bg-[#0C55C0]/20 border-[#1054AE]/60 text-[#F2F7FF]'
                      }`}
                    >
                      {line}
                    </span>
                  ))}
                </div>
              )}

              {event.rulesText && (
                <p className={`text-xs ${mutedTextClass} ${innerCardClass} p-3 leading-relaxed [overflow-wrap:anywhere]`}>
                  {event.rulesText}
                </p>
              )}
            </PanelContainer>

            {/* Leaderboard + On The Bubble Grid */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 min-w-0">
              {/* Top 25 Privacy-Masked Qualifiers Leaderboard */}
              <PanelContainer
                {...panelProps}
                className={`lg:col-span-7 ${cardSurfaceClass} rounded-2xl p-4 space-y-3 min-w-0`}
                data-testid="public-freeroll-qualifiers-list"
              >
                <div
                  className={`flex flex-wrap items-center justify-between gap-2 pb-2 border-b ${
                    isLightTheme ? 'border-[#BDD0E2]' : 'border-[#445E77]/60'
                  }`}
                >
                  <h2 className={`text-sm sm:text-base font-extrabold uppercase tracking-wide ${headingTextClass} flex items-center gap-2`}>
                    <Trophy className={`w-4 h-4 ${isLightTheme ? 'text-[#1054AE]' : 'text-[#F2F7FF]'}`} aria-hidden="true" />
                    <span>{tx('Top Qualifiers Leaderboard')}</span>
                  </h2>
                  <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-[#1054AE] text-[#FFFFFF]">
                    {event.qualifiers.length} {tx('Shown')}
                  </span>
                </div>

                {event.qualifiers.length === 0 ? (
                  <div className="py-8 text-center space-y-1.5">
                    <Award className={`w-8 h-8 ${subtleTextClass} mx-auto`} aria-hidden="true" />
                    <p className={`text-sm font-bold ${headingTextClass}`}>{tx('Qualification Race Is Open!')}</p>
                    <p className={`text-xs ${mutedTextClass}`}>
                      Swipe In At Your Table With Your Club Card To Claim A Qualifying Spot.
                    </p>
                  </div>
                ) : (
                  <div className={`divide-y ${isLightTheme ? 'divide-[#BDD0E2]' : 'divide-[#445E77]/40'}`}>
                    <div className={`grid grid-cols-12 gap-2 px-2 py-1.5 text-[11px] font-extrabold uppercase tracking-wider ${subtleTextClass}`}>
                      <span className="col-span-2 sm:col-span-1">#</span>
                      <span className="col-span-5 sm:col-span-4">{tx('Player')}</span>
                      <span className="hidden sm:block sm:col-span-3">{tx('Tier')}</span>
                      <span className="col-span-2 text-right">{event.qualificationMeta.shortLabel}</span>
                      <span className="col-span-3 sm:col-span-2 text-right">{tx('Stack')}</span>
                    </div>
                    {event.qualifiers.map((q) => (
                      <div
                        key={q.id}
                        className={`grid grid-cols-12 gap-2 items-center px-2 py-2 text-xs sm:text-sm ${
                          q.rank <= 3
                            ? isLightTheme
                              ? 'bg-[#EBF3FF] rounded-lg'
                              : 'bg-[#0C55C0]/20 rounded-lg'
                            : ''
                        }`}
                      >
                        <span className={`col-span-2 sm:col-span-1 font-black font-mono ${headingTextClass}`}>
                          #{q.rank}
                        </span>
                        <div className="col-span-5 sm:col-span-4 min-w-0">
                          <p className={`font-bold ${headingTextClass} truncate`}>{q.displayName}</p>
                          <p className={`sm:hidden text-[10px] ${subtleTextClass} truncate`}>{q.tierLabel}</p>
                        </div>
                        <span className="hidden sm:block sm:col-span-3 min-w-0">
                          <span
                            className={`inline-block max-w-full truncate text-[11px] font-bold px-2 py-0.5 rounded-full border ${
                              isLightTheme
                                ? 'bg-[#FFFFFF] border-[#BDD0E2] text-[#0D192E]'
                                : 'bg-[#132A42] border-[#445E77] text-[#F2F7FF]'
                            }`}
                          >
                            {q.tierLabel}
                          </span>
                        </span>
                        <span className={`col-span-2 text-right font-mono font-bold ${mutedTextClass} truncate`}>
                          {q.metricDisplay}
                        </span>
                        <span className={`col-span-3 sm:col-span-2 text-right font-mono font-extrabold ${headingTextClass} truncate`}>
                          {formatChips(q.totalChips)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </PanelContainer>

              {/* Top 10 On The Bubble Progress Watch */}
              <PanelContainer
                {...panelProps}
                className={`lg:col-span-5 ${cardSurfaceClass} rounded-2xl p-4 space-y-3 min-w-0`}
                data-testid="public-freeroll-bubble-watch"
              >
                <div
                  className={`flex flex-wrap items-center justify-between gap-2 pb-2 border-b ${
                    isLightTheme ? 'border-[#BDD0E2]' : 'border-[#445E77]/60'
                  }`}
                >
                  <h2 className={`text-sm sm:text-base font-extrabold uppercase tracking-wide ${headingTextClass} flex items-center gap-2`}>
                    <Flame className={`w-4 h-4 ${isLightTheme ? 'text-[#1054AE]' : 'text-[#F2F7FF]'}`} aria-hidden="true" />
                    <span>{tx('On The Bubble Watch')}</span>
                  </h2>
                  <span className={`text-xs font-bold ${mutedTextClass}`}>{tx('Top 10 Closest')}</span>
                </div>

                {event.bubble.length === 0 ? (
                  <div className={`py-8 text-center text-xs ${mutedTextClass}`}>
                    No Players On The Bubble Yet. Log Live Sessions To Track Progress Here.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {event.bubble.map((b) => (
                      <div key={b.id} className="space-y-1">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className={`font-bold ${headingTextClass} truncate`}>{b.displayName}</span>
                          <span className={`font-mono font-bold ${mutedTextClass} flex-shrink-0`}>
                            {b.remaining > 0
                              ? `${b.remaining} ${b.unitLabel} Left`
                              : `${b.progressPct}%`}
                          </span>
                        </div>
                        <div
                          className={`w-full h-2.5 rounded-full overflow-hidden border ${
                            isLightTheme
                              ? 'bg-[#FFFFFF] border-[#BDD0E2]'
                              : 'bg-[#132A42] border-[#445E77]/60'
                          }`}
                        >
                          <div
                            className="h-full bg-[#1054AE] rounded-full"
                            style={{ width: `${Math.max(6, b.progressPct)}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </PanelContainer>
            </div>

            {/* Compact Footer */}
            <footer className={`flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] ${subtleTextClass}`}>
              <span>{tx('Powered By Smarter.Poker Club Commander')}</span>
              {isEmbed && (
                <a
                  href={`/commander/freerolls/public/${encodeURIComponent(event.id)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={`font-semibold underline inline-flex items-center gap-1 ${
                    isLightTheme ? 'text-[#1054AE]' : 'text-[#F2F7FF]'
                  }`}
                >
                  <span>{tx('Open Full Standings')}</span>
                  <ExternalLink className="w-3 h-3" aria-hidden="true" />
                </a>
              )}
            </footer>
          </>
        )}
        </main>
      </div>
    </div>
  );
}
