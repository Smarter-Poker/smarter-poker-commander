/**
 * Public Website Live Embed Widget
 * /commander/displays/embed?venue_id=<id>&theme=dark|compact
 *
 * Clean, responsive, headerless <iframe>-embeddable live poker room board
 * showing Live Cash Games & Waitlist Counts, Upcoming Tournaments, and
 * Active High-Hand / Promo Banners. Strictly zero PII.
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import { useRouter } from 'next/router';
import {
  Activity,
  Users,
  Trophy,
  Sparkles,
  RefreshCw,
  Clock,
  AlertTriangle,
  Layers,
} from 'lucide-react';
import SEOHead from '../../../src/components/seo/SEOHead';
import { commanderFetch } from '../../../src/lib/commander/commanderFetch';
import { apiData, asArray, asNumber, apiFailed, apiError, readJson } from '../../../src/lib/commander/apiShape';
import useClientNow, { formatClientTime } from '../../../src/hooks/useClientNow';
import { SatinButton, SatinPanel } from '../../../src/components/commander/shared/Satin';
import { EMBED_DISPLAY_POLL_MS } from '../../../src/lib/requestPace/publicRoomBudget.mjs';

// The feed's cap is computed from this pace (publicRoomBudget.mjs).
const POLL_INTERVAL_MS = EMBED_DISPLAY_POLL_MS;

function formatCurrency(amount) {
  const n = asNumber(amount, 0);
  return n > 0 ? `$${n.toLocaleString()}` : '';
}

function formatCountdownMs(targetIso, nowDate) {
  if (!targetIso || !nowDate) return '';
  const targetMs = Date.parse(targetIso);
  if (!Number.isFinite(targetMs)) return '';
  const diffSec = Math.max(0, Math.floor((targetMs - nowDate.getTime()) / 1000));
  const hrs = Math.floor(diffSec / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  const secs = diffSec % 60;
  if (hrs > 0) return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatTournamentStatus(status) {
  const s = String(status || 'scheduled').toLowerCase();
  if (s === 'running') return 'Running Now';
  if (s === 'final_table') return 'Final Table';
  if (s === 'paused') return 'Paused';
  if (s === 'registration') return 'Registration Open';
  return 'Scheduled';
}

function formatPromoType(promoType) {
  const raw = String(promoType || 'promotion').replace(/_/g, ' ').trim();
  if (!raw) return 'Promotion';
  return raw.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

export default function PublicEmbedDisplayPage() {
  const router = useRouter();
  const rawVenueId = Array.isArray(router.query.venue_id)
    ? router.query.venue_id[0]
    : router.query.venue_id || (Array.isArray(router.query.venue) ? router.query.venue[0] : router.query.venue);
  const venueId = rawVenueId ? String(rawVenueId).trim() : '';

  const rawTheme = Array.isArray(router.query.theme) ? router.query.theme[0] : router.query.theme;
  const isCompact = String(rawTheme || 'dark').toLowerCase() === 'compact';

  const [feed, setFeed] = useState(null);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState('');
  const [lastUpdated, setLastUpdated] = useState(null);
  const [now] = useClientNow({ intervalMs: 1000 });

  const fetchFeed = useCallback(async (signal) => {
    if (!venueId) {
      setLoading(false);
      return;
    }
    try {
      const url = `/api/commander/public/embed-feed?venue_id=${encodeURIComponent(venueId)}`;
      const res = await commanderFetch(url, signal ? { signal } : {});
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMessage(apiError(res, json, 'Live Room Board'));
        return;
      }
      const data = apiData(json);
      setFeed({
        venue: data.venue || null,
        summary: data.summary || {},
        cash_games: asArray(data.cash_games),
        table_house_rules: data.table_house_rules && typeof data.table_house_rules === 'object' ? data.table_house_rules : {},
        tournaments: asArray(data.tournaments),
        promotions: asArray(data.promotions),
        jackpots: asArray(data.jackpots),
        high_hand: data.high_hand && typeof data.high_hand === 'object' ? data.high_hand : null,
        updated_at: data.updated_at || null,
      });
      setLastUpdated(new Date());
      setErrorMessage('');
    } catch (err) {
      if (err?.name !== 'AbortError') {
        console.warn('[displays/embed]', err?.message || err);
        setErrorMessage('Live Feed Temporarily Unavailable');
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    if (!router.isReady) return;
    if (!venueId) {
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    fetchFeed(controller.signal);

    const pollTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      fetchFeed(controller.signal);
    }, POLL_INTERVAL_MS);

    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        fetchFeed(controller.signal);
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    return () => {
      controller.abort();
      clearInterval(pollTimer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, [router.isReady, venueId, fetchFeed]);

  const venue = feed?.venue || null;
  const summary = feed?.summary || {};
  const cashGames = useMemo(() => asArray(feed?.cash_games), [feed]);
  const tournaments = useMemo(() => asArray(feed?.tournaments), [feed]);
  const promotions = useMemo(() => asArray(feed?.promotions), [feed]);
  const jackpots = useMemo(() => asArray(feed?.jackpots), [feed]);
  const highHand = feed?.high_hand || null;
  const highHandCountdown = formatCountdownMs(highHand?.next_reset_at, now);

  const highHandPromos = useMemo(
    () => promotions.filter((p) => String(p.promotion_type || '').toLowerCase().includes('high_hand')),
    [promotions]
  );
  const featuredBannerPromos = useMemo(
    () => (highHandPromos.length > 0 ? highHandPromos : promotions).slice(0, isCompact ? 2 : 4),
    [highHandPromos, promotions, isCompact]
  );

  const tablesRunning = asNumber(summary.tables_running, 0);
  const openSeats = asNumber(summary.open_seats, 0);
  const totalWaiting = asNumber(summary.total_waiting, 0);

  const roomName = venue?.name || 'Live Poker Room';
  const roomLocation = [venue?.city, venue?.state].filter(Boolean).join(', ');
  const updatedTimeLabel = lastUpdated
    ? formatClientTime(lastUpdated, { hour: 'numeric', minute: '2-digit' })
    : formatClientTime(now, { hour: 'numeric', minute: '2-digit' });

  return (
    <>
      <SEOHead
        title={`${roomName} - Live Poker Room Board`}
        description="Live Poker Room Cash Games, Waitlist Counts, Tournaments, And Promotions."
        noindex={true}
      />

      <div className={`min-h-screen bg-[#040D18] text-[#F2F7FF] ${isCompact ? 'p-3' : 'p-4 sm:p-5'}`}>
        <div className="max-w-4xl mx-auto space-y-3">
          {/* Room Header & Live Status */}
          <header className={`bg-[#0D192E] border border-[#1E3A5F] rounded-2xl ${isCompact ? 'px-3.5 py-2.5' : 'px-4 py-3.5'} flex flex-wrap items-center justify-between gap-3`}>
            <div className="flex items-center gap-3 min-w-0">
              {venue?.logo_url ? (
                <img
                  src={venue.logo_url}
                  alt={roomName}
                  className={`${isCompact ? 'w-8 h-8' : 'w-10 h-10'} rounded-xl object-contain bg-[#132240] border border-[#445E77] p-1 shrink-0`}
                />
              ) : (
                <div className={`${isCompact ? 'w-8 h-8' : 'w-10 h-10'} rounded-xl bg-[#132240] border border-[#445E77] flex items-center justify-center shrink-0`}>
                  <Layers className="w-5 h-5 text-[#F2F7FF]" />
                </div>
              )}
              <div className="min-w-0">
                <h1 className={`${isCompact ? 'text-base' : 'text-lg sm:text-xl'} font-extrabold text-[#F2F7FF] truncate`}>
                  {roomName}
                </h1>
                <p className="text-xs text-[#9FB3C8] truncate">
                  {roomLocation ? `${roomLocation} · Live Room Board` : 'Live Poker Room Board'}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#1054AE]/15 border border-[#1054AE]/40 text-xs font-bold text-[#F2F7FF]">
                <Activity className="w-3.5 h-3.5" />
                Live Feed
              </span>
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#132240] border border-[#1E3A5F] text-xs font-semibold text-[#A9BDD1] tabular-nums">
                <Clock className="w-3.5 h-3.5 text-[#F2F7FF]" />
                {updatedTimeLabel}
              </span>
            </div>
          </header>

          {/* Missing Venue ID State */}
          <main className="space-y-3" aria-label="Live Poker Room Board">
          {router.isReady && !venueId && (
            <div className="bg-[#0D192E] border border-[#445E77] rounded-2xl p-6 text-center">
              <AlertTriangle className="w-8 h-8 text-[#F2F7FF] mx-auto mb-2" />
              <p className="text-base font-bold text-[#F2F7FF]">Venue ID Required</p>
              <p className="text-xs text-[#9FB3C8] mt-1">
                Pass A Valid Venue ID Parameter To Display Live Room Games.
              </p>
            </div>
          )}

          {/* Error Banner */}
          {errorMessage && venueId && (
            <div className="bg-[#EF4444]/15 border border-[#EF4444]/40 rounded-xl px-4 py-2.5 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" />
                <span className="text-xs sm:text-sm font-semibold text-[#F2F7FF] truncate">
                  {errorMessage}
                </span>
              </div>
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => fetchFeed()}
                className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1 text-xs font-bold text-[#F2F7FF]"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Retry
              </SatinButton>
            </div>
          )}

          {/* Loading Skeleton */}
          {loading && venueId && (
            <div className="bg-[#0D192E] border border-[#1E3A5F] rounded-2xl p-6 text-center">
              <RefreshCw className="w-6 h-6 text-[#F2F7FF] animate-spin mx-auto mb-2" />
              <p className="text-sm font-semibold text-[#A9BDD1]">Loading Live Room Board...</p>
            </div>
          )}

          {/* Live Room Content */}
          {!loading && venueId && feed && (
            <>
              {/* KPI Strip */}
              <section aria-label="Room Telemetry Summary" className="grid grid-cols-3 gap-2.5">
                <div className={`bg-[#0D192E] border border-[#1E3A5F] rounded-xl ${isCompact ? 'p-2.5' : 'p-3.5'} text-center`}>
                  <p className="text-xs font-bold text-[#9FB3C8] uppercase tracking-wider">Tables Running</p>
                  <p className={`${isCompact ? 'text-xl' : 'text-2xl'} font-black text-[#F2F7FF] tabular-nums mt-0.5`}>
                    {tablesRunning}
                  </p>
                </div>
                <div className={`bg-[#0D192E] border border-[#1E3A5F] rounded-xl ${isCompact ? 'p-2.5' : 'p-3.5'} text-center`}>
                  <p className="text-xs font-bold text-[#9FB3C8] uppercase tracking-wider">Open Seats</p>
                  <p className={`${isCompact ? 'text-xl' : 'text-2xl'} font-black text-[#F2F7FF] tabular-nums mt-0.5`}>
                    {openSeats}
                  </p>
                </div>
                <div className={`bg-[#0D192E] border border-[#1E3A5F] rounded-xl ${isCompact ? 'p-2.5' : 'p-3.5'} text-center`}>
                  <p className="text-xs font-bold text-[#9FB3C8] uppercase tracking-wider">Waitlist Total</p>
                  <p className={`${isCompact ? 'text-xl' : 'text-2xl'} font-black text-[#F2F7FF] tabular-nums mt-0.5`}>
                    {totalWaiting}
                  </p>
                </div>
              </section>

              {/* Progressive Jackpots & Live High Hand Countdown */}
              {(jackpots.length > 0 || highHand) && (
                <section
                  aria-label="Progressive Jackpots And Live High Hand"
                  className={`grid grid-cols-1 ${jackpots.length > 0 && highHand && !isCompact ? 'sm:grid-cols-2' : ''} gap-2.5`}
                >
                  {jackpots.length > 0 && (
                    <SatinPanel depth="raised" className={`rounded-2xl ${isCompact ? 'p-3' : 'p-4'} space-y-2`}>
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-[#EF4444]">
                          <Sparkles className="w-4 h-4" aria-hidden="true" />
                          Progressive Jackpots
                        </span>
                        <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#2A0A0A] border border-[#EF4444]/50 text-[#F2F7FF]">
                          Live Pool
                        </span>
                      </div>
                      <div className="space-y-1.5">
                        {jackpots.slice(0, isCompact ? 2 : 3).map((jp, idx) => (
                          <div
                            key={jp.id || idx}
                            className="flex items-center justify-between gap-2 rounded-xl bg-[#040D18]/80 border border-[#2A4560] px-3 py-2"
                          >
                            <span className="text-sm font-bold text-[#F2F7FF] truncate">{jp.name}</span>
                            <span className="text-lg font-black text-[#F2F7FF] tabular-nums shrink-0">
                              {formatCurrency(jp.current_amount) || 'Active'}
                            </span>
                          </div>
                        ))}
                      </div>
                    </SatinPanel>
                  )}

                  {highHand && (
                    <SatinPanel depth="raised" className={`rounded-2xl ${isCompact ? 'p-3' : 'p-4'} flex flex-col justify-between gap-2`}>
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-[#F2F7FF]">
                          <Trophy className="w-4 h-4" aria-hidden="true" />
                          Current High Hand
                        </span>
                        {highHandCountdown && (
                          <span
                            data-testid="embed-high-hand-countdown"
                            className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#132A42] border border-[#1054AE]/50 text-xs font-extrabold text-[#F2F7FF] tabular-nums"
                          >
                            <Clock className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                            Next Reset {highHandCountdown}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center justify-between gap-3 rounded-xl bg-[#040D18]/80 border border-[#1054AE]/40 px-3.5 py-2.5">
                        <div className="min-w-0">
                          <p className={`${isCompact ? 'text-base' : 'text-lg'} font-black text-[#FFFFFF] truncate`}>
                            {highHand.hand_label}
                          </p>
                          <p className="text-xs text-[#BDD0E2] mt-0.5">
                            {highHand.table_number != null ? `Table ${highHand.table_number}` : 'Verified Qualifying Hand'}
                            {asArray(highHand.cards).length > 0 ? ` · ${asArray(highHand.cards).join(' ')}` : ''}
                          </p>
                        </div>
                        {highHand.prize_amount > 0 && (
                          <span className="shrink-0 px-3 py-1 rounded-lg bg-[#0A1829] border border-[#1054AE]/50 text-lg font-black text-[#F2F7FF] tabular-nums">
                            {formatCurrency(highHand.prize_amount)}
                          </span>
                        )}
                      </div>
                    </SatinPanel>
                  )}
                </section>
              )}

              {/* High-Hand & Active Promo Banners */}
              {featuredBannerPromos.length > 0 && (
                <section aria-label="Active High-Hand And Promotions" className="space-y-2">
                  <div className={`grid grid-cols-1 ${featuredBannerPromos.length > 1 && !isCompact ? 'sm:grid-cols-2' : ''} gap-2.5`}>
                    {featuredBannerPromos.map((promo, idx) => {
                      const prizeLabel = formatCurrency(promo.prize_value) || promo.prize_description || '';
                      return (
                        <div
                          key={promo.id || idx}
                          className="bg-[#132240] border border-[#1054AE]/40 rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <Sparkles className="w-3.5 h-3.5 text-[#F2F7FF] shrink-0" />
                              <span className="text-xs font-extrabold uppercase tracking-wider text-[#F2F7FF] truncate">
                                {formatPromoType(promo.promotion_type)}
                              </span>
                            </div>
                            <p className={`${isCompact ? 'text-sm' : 'text-base'} font-extrabold text-[#F2F7FF] truncate mt-0.5`}>
                              {promo.name}
                            </p>
                            {!isCompact && promo.description && (
                              <p className="text-xs text-[#A9BDD1] truncate mt-0.5">{promo.description}</p>
                            )}
                          </div>
                          {prizeLabel && (
                            <span className="shrink-0 px-3 py-1 rounded-lg bg-[#0A1829] border border-[#1054AE]/50 text-sm font-black text-[#F2F7FF] tabular-nums">
                              {prizeLabel}
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {/* Live Cash Games & Waitlist Counts */}
              <section aria-label="Live Cash Games And Waitlist" className="bg-[#0D192E] border border-[#1E3A5F] rounded-2xl overflow-hidden">
                <div className="cmd-device-band px-4 py-2.5 bg-[#132240] border-b border-[#1E3A5F] flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Users className="w-4 h-4 text-[#F2F7FF]" />
                    <h2 className="text-sm font-extrabold text-[#F2F7FF] uppercase tracking-wider">
                      Live Cash Games &amp; Waitlist
                    </h2>
                  </div>
                  <span className="text-xs font-bold text-[#9FB3C8]">
                    {cashGames.length} {cashGames.length === 1 ? 'Game' : 'Games'}
                  </span>
                </div>

                {cashGames.length === 0 ? (
                  <div className="px-4 py-6 text-center">
                    <p className="text-sm font-bold text-[#9FB3C8]">No Active Cash Games Reported</p>
                  </div>
                ) : (
                  <div className="divide-y divide-[#1E3A5F]">
                    {cashGames.map((g, idx) => {
                      const ruleLabels = asArray(g.house_rule_labels);
                      return (
                      <div
                        key={`${g.game_type}-${g.stakes}-${idx}`}
                        className={`${isCompact ? 'px-3.5 py-2' : 'px-4 py-3'} flex items-center justify-between gap-3`}
                      >
                        <div className="min-w-0">
                          <p className={`${isCompact ? 'text-sm' : 'text-base'} font-extrabold text-[#F2F7FF] truncate`}>
                            {g.title || (g.stakes ? `${g.stakes} ${g.game_type}` : g.game_type)}
                          </p>
                          <p className="text-xs text-[#9FB3C8]">
                            {g.tables_running > 0
                              ? `${g.tables_running} ${g.tables_running === 1 ? 'Table' : 'Tables'} Running`
                              : 'Interest List Open'}
                            {g.min_buyin ? ` · Min $${asNumber(g.min_buyin).toLocaleString()}` : ''}
                            {g.max_buyin ? ` / Max $${asNumber(g.max_buyin).toLocaleString()}` : ''}
                          </p>
                          {ruleLabels.length > 0 && (
                            <div className="flex flex-wrap items-center gap-1.5 mt-1.5" aria-label="Active Table House Rules">
                              {ruleLabels.map((label) => (
                                <span
                                  key={label}
                                  className="px-2 py-0.5 rounded-full bg-[#1054AE]/15 border border-[#1054AE]/40 text-[11px] font-bold text-[#F2F7FF]"
                                >
                                  {label}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {g.open_seats > 0 && (
                            <span className="px-2.5 py-1 rounded-lg bg-[#1054AE]/15 border border-[#1054AE]/40 text-xs font-extrabold text-[#F2F7FF] tabular-nums">
                              {g.open_seats} Open
                            </span>
                          )}
                          <span className="px-2.5 py-1 rounded-lg bg-[#132240] border border-[#445E77] text-xs font-extrabold text-[#F2F7FF] tabular-nums">
                            {g.waitlist_count} Waiting
                          </span>
                        </div>
                      </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* Upcoming & Running Tournaments */}
              <section aria-label="Upcoming Tournaments" className="bg-[#0D192E] border border-[#1E3A5F] rounded-2xl overflow-hidden">
                <div className="cmd-device-band px-4 py-2.5 bg-[#132240] border-b border-[#1E3A5F] flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Trophy className="w-4 h-4 text-[#F2F7FF]" />
                    <h2 className="text-sm font-extrabold text-[#F2F7FF] uppercase tracking-wider">
                      Upcoming Tournaments
                    </h2>
                  </div>
                  <span className="text-xs font-bold text-[#9FB3C8]">
                    {tournaments.length} {tournaments.length === 1 ? 'Event' : 'Events'}
                  </span>
                </div>

                {tournaments.length === 0 ? (
                  <div className="px-4 py-5 text-center">
                    <p className="text-sm font-bold text-[#9FB3C8]">No Upcoming Tournaments Posted</p>
                  </div>
                ) : (
                  <div className="divide-y divide-[#1E3A5F]">
                    {tournaments.slice(0, isCompact ? 3 : 6).map((t, idx) => {
                      const isLive = ['running', 'final_table', 'paused'].includes(t.status);
                      const buyinTotal = asNumber(t.buyin_amount, 0) + asNumber(t.buyin_fee, 0);
                      const startTimeLabel = t.scheduled_start
                        ? formatClientTime(new Date(t.scheduled_start), { hour: 'numeric', minute: '2-digit' })
                        : '';
                      return (
                        <div
                          key={t.id || idx}
                          className={`${isCompact ? 'px-3.5 py-2' : 'px-4 py-3'} flex items-center justify-between gap-3`}
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <p className={`${isCompact ? 'text-sm' : 'text-base'} font-extrabold text-[#F2F7FF] truncate`}>
                                {t.name}
                              </p>
                              <span
                                className={`shrink-0 px-2 py-0.5 rounded-full text-xs font-bold ${
                                  isLive
                                    ? 'bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/40'
                                    : 'bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/40'
                                }`}
                              >
                                {formatTournamentStatus(t.status)}
                              </span>
                            </div>
                            <p className="text-xs text-[#9FB3C8] mt-0.5">
                              {buyinTotal > 0 ? `$${buyinTotal.toLocaleString()} Buy-In` : 'Freeroll'}
                              {t.guaranteed_pool > 0 ? ` · $${asNumber(t.guaranteed_pool).toLocaleString()} GTD` : ''}
                              {startTimeLabel ? ` · ${startTimeLabel}` : ''}
                            </p>
                          </div>

                          <div className="shrink-0 text-right">
                            {t.current_entries > 0 ? (
                              <span className="px-2.5 py-1 rounded-lg bg-[#132240] border border-[#445E77] text-xs font-extrabold text-[#F2F7FF] tabular-nums">
                                {isLive && t.players_remaining > 0
                                  ? `${t.players_remaining}/${t.current_entries} Left`
                                  : `${t.current_entries} Entries`}
                              </span>
                            ) : (
                              <span className="text-xs font-bold text-[#9FB3C8]">Open</span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </>
          )}
          </main>

          {/* Footer Attribution */}
          <footer className="text-center pt-1">
            <p className="text-xs font-semibold text-[#9FB3C8]">
              Powered By Club Commander · Smarter.Poker
            </p>
          </footer>
        </div>
      </div>
    </>
  );
}
