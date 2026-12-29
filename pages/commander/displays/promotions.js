/**
 * Promotions & High Hand TV Display - Player-Facing
 * /commander/displays/promotions
 * Full-screen 100vh TV display with active promotions, Live High Hand Hero Slide,
 * Bad Beat Jackpot Ticker, interactive slide dots, and verified high hands.
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useRouter } from 'next/router';
import { supabase } from '../../../src/lib/supabase';
import { Loader2, Trophy, Sparkles, AlertTriangle } from 'lucide-react';
import DisplayPreviewBackButton from '../../../src/components/commander/displays/DisplayPreviewBackButton';
import CobaltDisplayPreviewTools from '../../../src/components/commander/displays/CobaltDisplayPreviewTools';
import portrait from '../../../src/components/commander/displays/CobaltDisplayPortrait.module.css';
import { useCommanderSync } from '../../../src/lib/commander/useCommanderSync';
import { BoardTicker, BoardDots, boardKitStyles as kit } from '../../../src/components/commander/displays/DisplayBoardKit';
import useClubBranding from '../../../src/lib/commander/useClubBranding';
import useWakeLock from '../../../src/hooks/useWakeLock';
import { getVenueId } from '../../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../../src/lib/commander/commanderFetch';
import { busEmit } from '../../../src/engine/EventBus';
import SEOHead from '../../../src/components/seo/SEOHead';
import InlineStyle from '../../../src/components/commander/shared/InlineStyle';
import useClientNow, { formatClientTime, formatClientDate } from '../../../src/hooks/useClientNow';
import useDisplayHeartbeat from '../../../src/hooks/useDisplayHeartbeat';
import useVisibilityPolling from '../../../src/hooks/useVisibilityPolling';
import { useSponsorAirtime } from '../../../src/lib/commander/useSponsorAirtime';
import { parseDateKey } from '../../../src/lib/commander/businessDate';
import { apiData, asArray } from '../../../src/lib/commander/apiShape';
import { readDisplayHighHand } from '../../../src/lib/commander/displayHighHand';
import { stripPaidTag } from '../../../src/lib/commander/handScore';
import TvDisplayShell from '../../../src/components/commander/displays/TvDisplayShell';
import TvSlideRotation, {
  TvRewardsLadderSlide,
  useVenueDisplaySlides,
  useVenueRewardsLadder,
} from '../../../src/components/commander/displays/TvSlideRotation';
import WaitlistQr from '../../../src/components/commander/displays/WaitlistQr';
import usePublicWaitlistAccess from '../../../src/hooks/usePublicWaitlistAccess';
import { useTvScreen } from '../../../src/lib/commander/tvScreen';
import { requestElementFullscreen } from '../../../src/lib/commander/tvViewportFit';
import { useVenueBilingualMode } from '../../../src/lib/commander/tvBilingual';
import { useTvRealtime, broadcastTvSignal } from '../../../src/lib/commander/tvRealtime';
import { triggerTvAudioAlert } from '../../../src/lib/commander/tvAudio';
import { displayPlayerName } from '../../../src/lib/commander/displayPrivacy';
import { resolveSmartTvQr } from '../../../src/lib/commander/tvSmartQr';
import {
  saveTvBoardSnapshot,
  loadTvBoardSnapshot,
  formatSnapshotAgeLabel,
} from '../../../src/lib/commander/tvOfflineSnapshot';
import {
  getCachedVenueMeta,
  setCachedVenueMeta,
  getPrefetchedScreenData,
} from '../../../src/lib/commander/tvSessionCache';

const PROMO_TYPE_STYLES = {
  high_hand: { bg: 'from-blue-900/40 to-blue-800/20', accent: '#F2F7FF', label: 'HIGH HAND' },
  bad_beat: { bg: 'from-red-900/40 to-red-700/20', accent: '#FF7A7A', label: 'BAD BEAT JACKPOT' },
  splash_pot: { bg: 'from-blue-900/40 to-blue-700/20', accent: '#F2F7FF', label: 'SPLASH POT' },
  happy_hour: { bg: 'from-blue-900/40 to-blue-800/20', accent: '#F2F7FF', label: 'HAPPY HOUR' },
  new_player: { bg: 'from-blue-900/40 to-blue-800/20', accent: '#F2F7FF', label: 'NEW PLAYER BONUS' },
  referral: { bg: 'from-blue-900/40 to-blue-800/20', accent: '#F2F7FF', label: 'REFERRAL BONUS' },
  loyalty: { bg: 'from-blue-900/40 to-blue-800/20', accent: '#F2F7FF', label: 'LOYALTY REWARD' },
  drawing: { bg: 'from-blue-900/40 to-blue-800/20', accent: '#F2F7FF', label: 'DRAWING' },
  tournament_bonus: { bg: 'from-blue-900/40 to-blue-800/20', accent: '#F2F7FF', label: 'TOURNAMENT BONUS' },
  cash_back: { bg: 'from-blue-900/40 to-blue-800/20', accent: '#F2F7FF', label: 'CASH BACK' },
  custom: { bg: 'from-slate-900/60 to-slate-800/30', accent: '#F2F7FF', label: 'PROMOTION' },
  default: { bg: 'from-blue-900/40 to-blue-700/20', accent: '#F2F7FF', label: 'PROMOTION' },
};

export default function PromotionsDisplay() {
  useEffect(() => { busEmit.sessionStart('commander-displays-promotions'); }, []);
  const router = useRouter();
  const isPreview = router.query.preview === '1';
  const highHandOnly = router.query.screen === 'high_hand';

  const [promotions, setPromotions] = useState([]);
  const [jackpots, setJackpots] = useState([]);
  const [highHand, setHighHand] = useState(null);
  const [recentHighHands, setRecentHighHands] = useState([]);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState('');
  const [currentIndex, setCurrentIndex] = useState(0);
  const [now, setNow] = useClientNow();
  const [venueId, setVenueId] = useState(null);
  useWakeLock();
  const { deviceId, deviceConfig } = useDisplayHeartbeat({ venueId, currentScreen: highHandOnly ? 'high_hand' : 'promotions' });
  // Sponsor screen time (Phase 5): paired room TVs only, never a preview.
  useSponsorAirtime({ venueId, deviceId, enabled: !isPreview });
  const { loaded: boardLoaded, staleLabel, markGood } = useTvScreen();
  const bilingual = useVenueBilingualMode(venueId, router.query.bilingual || router.query.lang);
  const tr = bilingual.tr;
  const [publicProfile, setPublicProfile] = useState(null);
  const [offlineSnapLabel, setOfflineSnapLabel] = useState('');
  const boardLoadedRef = useRef(false);
  boardLoadedRef.current = boardLoaded;
  const customSlides = useVenueDisplaySlides(venueId, deviceConfig, {
    isIdle: !loading && promotions.length === 0 && !highHand,
  });
  const rewardsLadder = useVenueRewardsLadder(venueId);
  const lastHighHandIdRef = useRef(undefined);
  const deviceConfigRef = useRef(deviceConfig);
  deviceConfigRef.current = deviceConfig;

  useEffect(() => {
    try {
      const vid = router.query.venue_id || router.query.venue || getVenueId();
      if (vid) {
        setVenueId(vid);
        if (!isPreview) {
          const prefetched = getPrefetchedScreenData(highHandOnly ? 'high_hand' : 'promotions', vid)
            || getPrefetchedScreenData('promotions', vid);
          if (prefetched?.endpoints) {
            const encVid = encodeURIComponent(String(vid));
            const pJson = prefetched.endpoints[`/api/commander/promotions?venue_id=${encVid}&status=active`];
            if (pJson?.success) {
              const d = apiData(pJson);
              const list = asArray(d.promotions).length > 0 ? asArray(d.promotions) : asArray(pJson.data);
              setPromotions(
                list
                  .filter(p => p.status === 'active')
                  .sort((a, b) => ((a.settings?.display_order ?? 999) - (b.settings?.display_order ?? 999)))
              );
              setLoading(false);
            }
            const hJson = prefetched.endpoints[`/api/commander/high-hands?venue_id=${encVid}&limit=5`];
            const hFeed = hJson ? readDisplayHighHand(hJson) : null;
            if (hFeed) {
              setHighHand(hFeed.current ?? null);
              setRecentHighHands(hFeed.recent ?? []);
              setLoading(false);
            }
            const bJson = prefetched.endpoints[`/api/commander/promotions?venue_id=${encVid}&resource=jackpots`];
            if (bJson?.success) {
              const bd = apiData(bJson);
              const bList = asArray(bd.jackpots).length > 0 ? asArray(bd.jackpots) : asArray(bJson?.jackpots);
              setJackpots(bList.filter(j => j && (j.status === 'active' || !j.status)));
              setLoading(false);
            }
          }
        }
      }
    } catch { /* ignore */ }
  }, [router.query.venue_id, router.query.venue, isPreview, highHandOnly]);

  const { clubName, logoUrl: clubLogoUrl } = useClubBranding();

  // Hydrate immediately from reboot-resilient offline snapshot during temporary Wi-Fi outages.
  useEffect(() => {
    if (!venueId) return;
    const cached = loadTvBoardSnapshot(venueId, 'promotions');
    if (cached?.data) {
      if (cached.data.highHand) setHighHand((prev) => prev || cached.data.highHand);
      if (Array.isArray(cached.data.recentHighHands) && cached.data.recentHighHands.length > 0) {
        setRecentHighHands((prev) => (prev.length > 0 ? prev : cached.data.recentHighHands));
      }
      if (Array.isArray(cached.data.promotions) && cached.data.promotions.length > 0) {
        setPromotions((prev) => (prev.length > 0 ? prev : cached.data.promotions));
      }
      if (Array.isArray(cached.data.jackpots) && cached.data.jackpots.length > 0) {
        setJackpots((prev) => (prev.length > 0 ? prev : cached.data.jackpots));
      }
      setLoading(false);
    }
  }, [venueId]);

  const fetchData = useCallback(async (signal) => {
    const vid = venueId;
    if (!vid) {
      setLoading(false);
      return;
    }
    const opts = signal ? { signal } : {};
    try {
      const [promoRes, hhRes, bbjRes] = await Promise.all([
        commanderFetch(`/api/commander/promotions?venue_id=${vid}&status=active`, opts).catch(() => null),
        commanderFetch(`/api/commander/high-hands?venue_id=${vid}&limit=5`, opts).catch(() => null),
        commanderFetch(`/api/commander/promotions?venue_id=${vid}&resource=jackpots`, opts).catch(() => null),
      ]);
      if (signal?.aborted) return;

      let promotionsReady = false;
      let jackpotsReady = false;
      let nextPromos = null;
      let nextJackpots = null;

      if (promoRes?.ok) {
        const json = await promoRes.json().catch(() => null);
        if (json?.success) {
          const d = apiData(json);
          const promos = asArray(d.promotions).length > 0 ? asArray(d.promotions) : asArray(json.data);
          nextPromos = promos
            .filter(p => p.status === 'active')
            .sort((a, b) => ((a.settings?.display_order ?? 999) - (b.settings?.display_order ?? 999)));
          setPromotions(nextPromos);
          promotionsReady = true;
        }
      }

      if (bbjRes?.ok) {
        const bbjJson = await bbjRes.json().catch(() => null);
        if (bbjJson?.success) {
          const bd = apiData(bbjJson);
          const list = asArray(bd.jackpots).length > 0 ? asArray(bd.jackpots) : asArray(bbjJson?.jackpots);
          nextJackpots = list.filter(j => j && (j.status === 'active' || !j.status));
          setJackpots(nextJackpots);
          jackpotsReady = true;
        }
      }

      const handFeed = hhRes?.ok ? readDisplayHighHand(await hhRes.json().catch(() => null)) : null;
      // A failed read keeps the last good high hand on the TV.
      if (handFeed) {
        const nextHh = handFeed.current ?? null;
        const nextHhId = nextHh?.id ? String(nextHh.id) : null;
        if (lastHighHandIdRef.current === undefined) {
          lastHighHandIdRef.current = nextHhId;
        } else if (nextHhId && nextHhId !== lastHighHandIdRef.current) {
          lastHighHandIdRef.current = nextHhId;
          const hhDesc = stripPaidTag(nextHh.hand_description || nextHh.notes || '') || nextHh.hand_rank;
          triggerTvAudioAlert('high_hand', {
            hand: hhDesc,
            tableNumber: nextHh.table_number,
            prizeAmount: nextHh.prize_amount,
          }, deviceConfigRef.current, { timeZone: deviceConfigRef.current?.time_zone });
          const celebPayload = {
            id: nextHhId,
            hand: hhDesc,
            player_name: displayPlayerName(nextHh.player_name, false),
            table_number: nextHh.table_number,
            prize_amount: nextHh.prize_amount,
          };
          broadcastTvSignal(vid, 'high_hand_celebration', celebPayload);
          if (typeof window !== 'undefined') {
            try {
              window.dispatchEvent(new CustomEvent('commander-tv-celebration', {
                detail: { ...celebPayload, event: 'high_hand_celebration', audioHandled: true },
              }));
            } catch { /* ignore */ }
          }
        }
        setHighHand(nextHh);
        setRecentHighHands(handFeed.recent ?? []);
      }
      if (promotionsReady || jackpotsReady || Boolean(handFeed)) {
        markGood();
        setOfflineSnapLabel('');
        saveTvBoardSnapshot(venueId, 'promotions', {
          promotions: nextPromos || [],
          jackpots: nextJackpots || [],
          highHand: handFeed?.current ?? null,
          recentHighHands: handFeed?.recent ?? [],
        });
      }
      if (!promotionsReady && !jackpotsReady && !handFeed) {
        if (!boardLoadedRef.current) {
          const snap = loadTvBoardSnapshot(venueId, 'promotions');
          if (snap?.data) {
            if (Array.isArray(snap.data.promotions)) setPromotions(snap.data.promotions);
            if (Array.isArray(snap.data.jackpots)) setJackpots(snap.data.jackpots);
            if (snap.data.highHand !== undefined) setHighHand(snap.data.highHand);
            if (Array.isArray(snap.data.recentHighHands)) setRecentHighHands(snap.data.recentHighHands);
            setOfflineSnapLabel(formatSnapshotAgeLabel(snap.savedAt));
          }
        }
        setFetchError('Live Promotions Feed Unavailable. Reconnecting.');
      } else if (!handFeed) {
        setFetchError('Live High Hand Unavailable. Reconnecting.');
      } else if (!promotionsReady || !jackpotsReady) {
        setFetchError('Some Promotions Are Unavailable. Reconnecting.');
      } else {
        setFetchError('');
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        console.warn('[displays/promotions]', err);
        if (!boardLoadedRef.current) {
          const snap = loadTvBoardSnapshot(venueId, 'promotions');
          if (snap?.data) {
            if (Array.isArray(snap.data.promotions)) setPromotions(snap.data.promotions);
            if (Array.isArray(snap.data.jackpots)) setJackpots(snap.data.jackpots);
            if (snap.data.highHand !== undefined) setHighHand(snap.data.highHand);
            if (Array.isArray(snap.data.recentHighHands)) setRecentHighHands(snap.data.recentHighHands);
            setOfflineSnapLabel(formatSnapshotAgeLabel(snap.savedAt));
          }
        }
        setFetchError('Connection Interrupted - Retrying Automatically');
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
    setNow(new Date());
  }, [venueId, setNow, markGood]);

  // The "Scan For Promotions" QR follows the waitlist TV's rule: only a venue
  // whose public profile is this room gets a QR to its smarter.poker page.
  const loadPublicProfile = useCallback(async (signal) => {
    if (!venueId) return;
    try {
      const res = await commanderFetch('/api/commander/settings', signal ? { signal } : {});
      const json = res.ok ? await res.json().catch(() => null) : null;
      if (signal?.aborted || !json) return;
      const profile = apiData(json)?.venue_profile;
      const matched = json.success && profile?.id != null && String(profile.id) === String(venueId) ? profile : null;
      setPublicProfile(matched);
      if (matched) setCachedVenueMeta(venueId, { publicProfile: matched });
    } catch { /* keep the last answer until the next read */ }
  }, [venueId]);

  useEffect(() => {
    const cached = venueId ? getCachedVenueMeta(venueId) : null;
    setPublicProfile(cached?.publicProfile || null);
    if (!venueId) return undefined;
    const controller = new AbortController();
    loadPublicProfile(controller.signal);
    return () => { controller.abort(); };
  }, [venueId, loadPublicProfile]);

  useVisibilityPolling(() => {
    loadPublicProfile();
  }, 5 * 60 * 1000, { enabled: Boolean(venueId) });
  const publicMode = usePublicWaitlistAccess(venueId ? String(venueId) : '', publicProfile);
  const smartPromoQr = resolveSmartTvQr({
    venueId: venueId ? String(venueId) : '',
    publicMode,
    hasActiveWaitlist: false,
    hasActiveTournamentReg: false,
    deviceId: isPreview ? '' : deviceId,
    defaultKind: 'promotions',
  });
  const promotionsQrTarget = smartPromoQr.url;
  const promotionsQrLabel = smartPromoQr.label || 'Scan For Promotions';

  const activeJackpot = useMemo(() => {
    if (jackpots.length === 0) return null;
    return jackpots.find(j => Number(j.current_amount) > 0) || jackpots[0];
  }, [jackpots]);

  // Build combined slide deck: Live High Hand Hero Slide + Progressive BBJ Slide + active promotions
  const slides = useMemo(() => {
    const deck = [];
    if (highHand) {
      deck.push({ kind: 'high_hand', id: `hh-${highHand.id || 'live'}`, highHand, recent: recentHighHands });
    }
    if (highHandOnly) return deck;
    if (activeJackpot) {
      deck.push({
        kind: 'promo',
        id: `bbj-${activeJackpot.id || 'live'}`,
        promo: {
          id: activeJackpot.id,
          name: activeJackpot.name || 'Progressive Bad Beat Jackpot',
          promotion_type: 'bad_beat',
          prize_type: 'cash',
          prize_value: Number(activeJackpot.current_amount ?? activeJackpot.seed_amount ?? 0),
          description: activeJackpot.description || 'Live Progressive Bad Beat Jackpot Pool',
          qualifying_hands: activeJackpot.qualifying_hand || '',
        },
      });
    }
    promotions.forEach(p => {
      deck.push({ kind: 'promo', id: p.id || p.name, promo: p });
    });
    customSlides.forEach((slide, idx) => {
      deck.push({
        kind: 'custom_slide',
        // A weighted sponsor can appear more than once per cycle; each turn keeps its own key.
        id: `custom-${slide.id || 'slide'}-${idx}`,
        slide,
        durationMs: Math.max(5000, Math.min(120000, (Number(slide.duration_seconds) || 10) * 1000)),
      });
    });
    if (rewardsLadder && Array.isArray(rewardsLadder.tiers) && rewardsLadder.tiers.length > 0) {
      deck.push({
        kind: 'rewards_ladder',
        id: `rewards-ladder-${rewardsLadder.venue_id || 'venue'}`,
        ladder: rewardsLadder,
        durationMs: 12000,
      });
    }
    return deck;
  }, [highHand, highHandOnly, recentHighHands, activeJackpot, promotions, customSlides, rewardsLadder]);

  const badBeatPromo = useMemo(() => {
    if (activeJackpot) {
      return {
        name: activeJackpot.name || 'Bad Beat Jackpot',
        promotion_type: 'bad_beat',
        prize_type: 'cash',
        prize_value: Number(activeJackpot.current_amount ?? activeJackpot.seed_amount ?? 0),
        prize_description: activeJackpot.qualifying_hand || '',
      };
    }
    return promotions.find(p => p.promotion_type === 'bad_beat') || null;
  }, [activeJackpot, promotions]);

  useEffect(() => {
    setCurrentIndex(prev => (slides.length === 0 ? 0 : prev >= slides.length ? 0 : prev));
  }, [slides.length]);

  useEffect(() => {
    if (!venueId) return undefined;
    const _c = new AbortController();
    fetchData(_c.signal);
    const clock = setInterval(() => setNow(new Date()), 1000);
    return () => { _c.abort(); clearInterval(clock); };
  }, [venueId, fetchData, setNow]);

  useVisibilityPolling(() => {
    fetchData();
  }, 30000, { enabled: Boolean(venueId) });

  // Commander Data Bus - sync promotions, high_hands, settings
  useCommanderSync(venueId, () => fetchData(), { entities: ['promotions', 'high_hands', 'settings'] });
  useTvRealtime(venueId, () => fetchData(), {
    events: ['high_hand', 'config', 'takeover', 'emergency'],
    enabled: Boolean(venueId),
  });

  // Supabase realtime for promotions + high hands + progressive jackpots
  useEffect(() => {
    if (!venueId || !supabase) return undefined;
    let reconnects = 0;
    const MAX_RECONNECT = 3;
    let currentChannel = null;
    let reconnectTimer = null;

    function connectChannel() {
      if (currentChannel) {
        try { supabase.removeChannel(currentChannel); } catch { /* ignore */ }
      }
      const channel = supabase.channel(`display-promotions-realtime-${venueId}-${Date.now()}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'commander_promotions', filter: `venue_id=eq.${venueId}` }, () => { fetchData(); })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'commander_high_hands', filter: `venue_id=eq.${venueId}` }, () => { fetchData(); })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'commander_progressive_jackpots', filter: `venue_id=eq.${venueId}` }, () => { fetchData(); })
        .subscribe((status) => {
          if (status === 'SUBSCRIBED') {
            reconnects = 0;
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            if (reconnects < MAX_RECONNECT) {
              reconnects++;
              reconnectTimer = setTimeout(connectChannel, 3000 * reconnects);
            }
          }
        });
      currentChannel = channel;
    }

    connectChannel();
    return () => {
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (currentChannel) supabase.removeChannel(currentChannel);
    };
  }, [venueId, fetchData]);

  // Auto-rotate slides honoring custom slide duration_seconds (clean timeout, zero leak)
  const currentSlideDurationMs = slides[currentIndex]?.durationMs || 8000;
  useEffect(() => {
    if (slides.length <= 1) return undefined;
    const rotate = setTimeout(() => {
      setCurrentIndex(i => (i + 1) % slides.length);
    }, currentSlideDurationMs);
    return () => clearTimeout(rotate);
  }, [slides.length, currentIndex, currentSlideDurationMs]);

  const goFullscreen = () => {
    // A staff preview is worked with the mouse; only a room TV goes fullscreen on a click.
    if (isPreview) return;
    requestElementFullscreen(document.documentElement);
  };

  const currentSlide = slides[currentIndex];

  const formatPrize = (promo) => {
    if (!promo) return '';
    if (promo.prize_value && Number(promo.prize_value) > 0) {
      if (promo.prize_type === 'cash' || promo.prize_type === 'chips') {
        return `$${Number(promo.prize_value).toLocaleString()}`;
      }
      return promo.prize_description || `${promo.prize_value}`;
    }
    return promo.prize_description || '';
  };

  const getDaysRemaining = (promo) => {
    if (!promo?.end_date || !now) return null;
    const end = parseDateKey(promo.end_date);
    if (!end) return null;
    end.setHours(23, 59, 59, 999);
    const diff = end - now;
    if (diff <= 0) return null;
    const days = Math.floor(diff / (1000 * 60 * 60 * 24));
    if (days > 0) return `${days} ${days === 1 ? 'Day' : 'Days'} Remaining`;
    const hours = Math.floor(diff / (1000 * 60 * 60));
    return `${hours} ${hours === 1 ? 'Hour' : 'Hours'} Remaining`;
  };

  const content = (
    <>
      <SEOHead
        title="Commander - Promotions & High Hand Display"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />
      <InlineStyle css={`
        @keyframes shimmer { 0% { opacity: 0.8; } 50% { opacity: 1; } 100% { opacity: 0.8; } }
        .shimmer { animation: shimmer 3s ease-in-out infinite; }
        @keyframes slideIn { from { opacity: 0; transform: translateY(14px); } to { opacity: 1; transform: translateY(0); } }
        .slide-in { animation: slideIn 0.45s ease-out; }
        @keyframes pulse-glow { 0%, 100% { box-shadow: 0 0 30px rgba(16, 84, 174,0.28); } 50% { box-shadow: 0 0 56px rgba(16, 84, 174,0.42); } }
        .pulse-glow { animation: pulse-glow 3s ease-in-out infinite; }
      `} />

      <TvDisplayShell
        screenName="Promotions"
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
        className={`h-screen relative bg-black text-white font-sans select-none overflow-hidden flex flex-col ${portrait.preview}`}
      >
        {/* STAFF BAR: only a staff preview shows it; a room TV never does. */}
        <div className={kit.staffBar} data-display-staff-bar onClick={(e) => e.stopPropagation()}>
          {isPreview && (
            <CobaltDisplayPreviewTools title="Promotions Display" manageHref="/commander/promotions" manageLabel="Manage Promotions">
              <DisplayPreviewBackButton />
            </CobaltDisplayPreviewTools>
          )}
          <span className={kit.staffSpacer} />
          <span className={kit.staffLabel}>Staff Preview</span>
        </div>

        {/* CLUB BRANDING HEADER */}
        <div className={`cmd-tv-header-stack ${portrait.header}`} style={{
          background: 'var(--sd-cobalt, #1054AE)',
          padding: 'var(--cobalt-preview-header-padding, 14px 32px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '12px 32px',
          borderBottom: '3px solid rgba(255,255,255,0.15)',
          flexShrink: 0,
        }}>
          <div className={`${portrait.identity} ${portrait.heading}`} style={{ display: 'flex', alignItems: 'center', gap: 'var(--cobalt-preview-brand-gap, 16px)' }}>
            <div style={{
              width: 54, height: 54, borderRadius: 14,
              background: 'rgba(255,255,255,0.15)',
              border: '2px solid rgba(255,255,255,0.25)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              overflow: 'hidden', flexShrink: 0,
            }}>
              {clubLogoUrl ? (
                <img src={clubLogoUrl} alt={clubName} style={{ width: '100%', height: '100%', objectFit: 'cover' }} onError={e => { e.target.style.display = 'none'; }} />
              ) : (
                <span style={{ fontSize: 28, fontWeight: 900, color: '#fff', fontFamily: "var(--font-orbitron), sans-serif", textTransform: 'uppercase' }}>
                  {(clubName || 'C').charAt(0)}
                </span>
              )}
            </div>
            <div className={portrait.brandCopy}>
              <h1 className={portrait.title} style={{ fontSize: 'var(--cobalt-preview-brand-title, 28px)', fontWeight: 900, color: '#fff', margin: 0, fontFamily: "var(--font-orbitron), sans-serif", letterSpacing: '2px', textTransform: 'uppercase' }}>
                {clubName || 'Poker Room'}
              </h1>
              <p className={portrait.subtitle} style={{ fontSize: 'var(--cobalt-preview-brand-subtitle, 18px)', color: '#F2F7FF', margin: '2px 0 0', fontWeight: 700, letterSpacing: 'var(--cobalt-preview-brand-tracking, 3px)', textTransform: 'uppercase' }}>
                {tr('PROMOTIONS & HIGH HANDS')}
                {bilingual.badgeLabel ? ` (${bilingual.badgeLabel})` : ''}
              </p>
            </div>
          </div>

          {/* Progressive Bad Beat Jackpot Pill */}
          {!highHandOnly && badBeatPromo && (
            <div style={{
              background: '#3A1420',
              border: '2px solid rgba(239, 68, 68, 0.7)',
              borderRadius: 14,
              padding: '8px 20px',
              textAlign: 'center',
              minWidth: 0,
            }}>
              <div style={{ fontSize: 'var(--cobalt-preview-label, 18px)', fontWeight: 800, color: '#F2F7FF', letterSpacing: 2, textTransform: 'uppercase' }}>
                {tr('BAD BEAT JACKPOT')}
              </div>
              <div style={{ fontSize: 28, fontWeight: 900, color: '#FFFFFF', lineHeight: 1.1 }}>
                {formatPrize(badBeatPromo) || 'LIVE'}
              </div>
            </div>
          )}

          <div style={{ textAlign: 'right', marginLeft: 'auto', whiteSpace: 'nowrap' }}>
            <p style={{ fontSize: 'var(--cobalt-preview-time, 38px)', fontWeight: 700, color: '#fff', margin: 0, fontFamily: "var(--font-orbitron), monospace", letterSpacing: '2px', fontVariantNumeric: 'tabular-nums' }}>
              {formatClientTime(now, { hour: 'numeric', minute: '2-digit', second: '2-digit' })}
            </p>
            <p style={{ fontSize: 'var(--cobalt-preview-date, 18px)', color: '#F2F7FF', margin: 0, fontWeight: 600, letterSpacing: '1px' }}>
              {formatClientDate(now, { weekday: 'long', month: 'long', day: 'numeric' })}
            </p>
          </div>
        </div>

        {/* After the first good board a failed refresh keeps the slides and shows the freshness note instead. */}
        {fetchError && !boardLoaded && (
          <div className="bg-[#3A1420] border-b border-[#EF4444]/40 px-6 py-2 flex items-center justify-center gap-2 text-lg font-semibold text-white">
            <AlertTriangle className="w-5 h-5 text-[#EF4444]" /> {fetchError}
          </div>
        )}

        {/* FULL-SCREEN PROMOTION / HIGH HAND DISPLAY */}
        <main className={`flex-1 flex items-center justify-center min-h-0 ${portrait.promotionsMain}`} style={{ padding: 'var(--cobalt-preview-main-padding, 24px 32px)' }}>
          {loading ? (
            <div className="text-center">
              <Loader2 className="w-12 h-12 text-[#F2F7FF] animate-spin mx-auto" />
            </div>
          ) : slides.length === 0 ? (
            <div className="text-center">
              <Sparkles className="w-16 h-16 text-white/20 mx-auto mb-4" />
              <p className="text-3xl sm:text-5xl cmd-tv-desktop-text-5xl font-bold text-[#BDD0E2] mb-3">{tr(highHandOnly ? 'No Qualifying High Hand' : 'No Active Promotions')}</p>
              <p className="text-xl text-[#BDD0E2]">{tr('Check Back Soon!')}</p>
            </div>
          ) : currentSlide?.kind === 'high_hand' ? (
            <div
              key={currentSlide.id}
              className={`slide-in w-full cmd-tv-panel cmd-tv-panel--hero rounded-3xl text-center pulse-glow ${portrait.promotionSlide}`}
              style={{ padding: 'var(--cobalt-preview-card-padding, 40px 56px)', maxWidth: '100%' }}
            >
              <div className={`inline-flex items-center gap-3 px-8 py-3 rounded-full mb-5 ${portrait.promotionBadge}`} style={{ backgroundColor: '#0A1829', border: '2px solid rgba(16, 84, 174, 0.55)' }}>
                <Trophy size={24} color="#1054AE" />
                <p className="text-lg font-extrabold tracking-[0.25em] uppercase text-[#F2F7FF] m-0">
                  {tr('CURRENT HIGH HAND LEADER')}
                </p>
              </div>

              <h2 style={{ fontSize: 'var(--cobalt-preview-slide-title, clamp(40px, calc(var(--tv-stage-w, 100vw) * 0.055), 76px))', fontWeight: 900, color: '#FFFFFF', margin: '0 0 10px', lineHeight: 1.1 }}>
                {stripPaidTag(currentSlide.highHand.hand_description || currentSlide.highHand.notes || '') || currentSlide.highHand.hand_rank || 'Qualifying High Hand'}
              </h2>

              {Number(currentSlide.highHand.prize_amount) > 0 && (
                <p className="shimmer" style={{ fontSize: 'var(--cobalt-preview-prize, clamp(60px, calc(var(--tv-stage-w, 100vw) * 0.09), 112px))', fontWeight: 900, margin: '0 0 12px', lineHeight: 1, color: '#F2F7FF', textShadow: '0 0 40px rgba(16, 84, 174,0.4)' }}>
                  ${Number(currentSlide.highHand.prize_amount).toLocaleString()}
                </p>
              )}

              <div className={`flex flex-wrap items-center justify-center gap-4 text-2xl font-bold text-[#F2F7FF] mt-2 mb-5 ${portrait.heroDetails}`}>
                <span>{currentSlide.highHand.player_name || 'Player'}</span>
                {currentSlide.highHand.table_number && (
                  <span className="px-4 py-1 rounded-full bg-[#132A42] text-[#F2F7FF] text-lg">
                    {tr(`Table ${currentSlide.highHand.table_number}`)}
                  </span>
                )}
                {(currentSlide.highHand.cards || currentSlide.highHand.hand_cards) && (
                  <span className="px-4 py-1 rounded-full bg-[#0A1829] border border-[#445E77] text-[#F2F7FF] font-mono text-lg">
                    {Array.isArray(currentSlide.highHand.cards || currentSlide.highHand.hand_cards)
                      ? (currentSlide.highHand.cards || currentSlide.highHand.hand_cards).join(' ')
                      : String(currentSlide.highHand.cards || currentSlide.highHand.hand_cards)}
                  </span>
                )}
              </div>
            </div>
          ) : currentSlide?.promo ? (
            <div
              key={currentSlide.id}
              className={`slide-in w-full bg-gradient-to-br ${(PROMO_TYPE_STYLES[currentSlide.promo.promotion_type] || PROMO_TYPE_STYLES.default).bg} rounded-3xl text-center border border-white/10 pulse-glow ${portrait.promotionSlide}`}
              style={{ padding: 'var(--cobalt-preview-card-padding, 44px 60px)', maxWidth: '100%' }}
            >
              {currentSlide.promo.image_url && (
                <div className="mb-6 rounded-2xl overflow-hidden mx-auto" style={{ maxHeight: 220, maxWidth: 800 }}>
                  <img src={currentSlide.promo.image_url} alt={currentSlide.promo.name} className="w-full h-full object-cover" onError={e => { e.target.style.display = 'none'; }} />
                </div>
              )}

              <div
                className={`inline-block px-8 py-3 rounded-full mb-5 ${portrait.promotionBadge}`}
                style={{
                  backgroundColor: `${(PROMO_TYPE_STYLES[currentSlide.promo.promotion_type] || PROMO_TYPE_STYLES.default).accent}28`,
                  border: `2px solid ${(PROMO_TYPE_STYLES[currentSlide.promo.promotion_type] || PROMO_TYPE_STYLES.default).accent}55`,
                }}
              >
                <p
                  className="text-lg font-bold tracking-[0.3em] uppercase m-0"
                  style={{ color: (PROMO_TYPE_STYLES[currentSlide.promo.promotion_type] || PROMO_TYPE_STYLES.default).accent }}
                >
                  {tr((PROMO_TYPE_STYLES[currentSlide.promo.promotion_type] || PROMO_TYPE_STYLES.default).label)}
                </p>
              </div>

              <h2 style={{ fontSize: 'var(--cobalt-preview-slide-title, clamp(36px, calc(var(--tv-stage-w, 100vw) * 0.05), 72px))', fontWeight: 900, color: '#fff', margin: '0 0 12px', lineHeight: 1.1, textShadow: '0 4px 16px rgba(0,0,0,0.4)' }}>
                {currentSlide.promo.name}
              </h2>

              {formatPrize(currentSlide.promo) && (
                <p
                  className="shimmer"
                  style={{
                    fontSize: 'var(--cobalt-preview-prize, clamp(64px, calc(var(--tv-stage-w, 100vw) * 0.1), 120px))',
                    fontWeight: 900,
                    margin: '0 0 12px',
                    lineHeight: 1,
                    color: (PROMO_TYPE_STYLES[currentSlide.promo.promotion_type] || PROMO_TYPE_STYLES.default).accent,
                    textShadow: `0 0 40px ${(PROMO_TYPE_STYLES[currentSlide.promo.promotion_type] || PROMO_TYPE_STYLES.default).accent}40`,
                  }}
                >
                  {formatPrize(currentSlide.promo)}
                </p>
              )}

              {currentSlide.promo.description && (
                <p style={{ fontSize: 'clamp(18px, calc(var(--tv-stage-w, 100vw) * 0.025), 28px)', color: 'rgba(255,255,255,0.78)', maxWidth: 900, margin: '0 auto 20px', lineHeight: 1.4 }}>
                  {currentSlide.promo.description}
                </p>
              )}

              {getDaysRemaining(currentSlide.promo) && (
                <div className="inline-block px-8 py-3 rounded-full bg-white/5 border border-white/15">
                  <p style={{ fontSize: 20, color: 'rgba(255,255,255,0.75)', fontWeight: 600, margin: 0 }}>
                    {getDaysRemaining(currentSlide.promo)}
                  </p>
                </div>
              )}

              {currentSlide.promo.qualifying_hands && (
                <p style={{ fontSize: 18, color: 'rgba(255,255,255,0.5)', marginTop: 16 }}>
                  Qualifying: {currentSlide.promo.qualifying_hands}
                </p>
              )}
            </div>
          ) : currentSlide?.kind === 'custom_slide' && currentSlide?.slide ? (
            <TvSlideRotation key={currentSlide.id} slide={currentSlide.slide} deviceId={deviceId} venueId={venueId} isPreview={isPreview} />
          ) : currentSlide?.kind === 'rewards_ladder' && currentSlide?.ladder ? (
            <TvRewardsLadderSlide key={currentSlide.id} ladder={currentSlide.ladder} />
          ) : null}
        </main>

        {/* Slide position: a click selects that slide, the live one fills over its time */}
        <BoardDots
          className={`pb-3 flex-shrink-0 ${portrait.slideControls}`}
          items={slides.map((sl, i) => ({ id: sl.id || i, title: `Slide ${i + 1}` }))}
          activeIndex={currentIndex}
          onSelect={setCurrentIndex}
          durationMs={currentSlideDurationMs}
          label="Promotion Slides"
        />

        {/* DEALER TICKER */}
        <div className="flex-shrink-0">
          <BoardTicker
            accentColor="#1054AE"
            bgColor="rgba(0,0,0,0.95)"
            fontSize={22}
            borderColor="rgba(255,255,255,0.15)"
            speed={44}
            showBorder={true}
          />
        </div>

        {/* Branding and the room's public page */}
        <footer aria-label="Promotions Display Footer" className={`shrink-0 border-t border-[#445E77] bg-[#040D18] px-4 py-2 flex items-center justify-between gap-6 text-lg text-[#BDD0E2] ${portrait.footer}`}>
          <span>{tr('Powered By Smarter.Poker')}</span>
          {promotionsQrTarget && (
            <a href={promotionsQrTarget} onClick={e => e.stopPropagation()} className="inline-flex items-center gap-4 text-2xl font-bold text-[#F2F7FF] no-underline">
              <span>{tr(promotionsQrLabel)}</span>
              <WaitlistQr target={promotionsQrTarget} />
            </a>
          )}
        </footer>
      </div>
      </TvDisplayShell>
    </>
  );

  return content;
}
