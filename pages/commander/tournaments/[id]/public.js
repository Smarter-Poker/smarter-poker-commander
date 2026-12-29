/**
 * Tournament Public Page
 * /commander/tournaments/[id]/public
 *
 * Player-facing tournament info page (linked from QR codes, texts, clock display).
 * Features:
 * - Dynamic SEO/OG tags (shareable on social media)
 * - Tournament name, date, buy-in, status (including Paused & Hand-For-Hand)
 * - Live clock & blinds (when running/paused/break/hand-for-hand/final table)
 * - Live Player Search ("Find My Seat / Stack") & Chip Counts Leaderboard
 * - Final standings (when completed)
 * - Blind structure & payouts (supporting both p.pct & p.percentage + official clock payouts)
 * - Share button (native share / clipboard copy with toast)
 * - Post Tournament Story (via first-party /api/commander/tournaments/[id]/story with graceful clipboard fallback)
 *
 * No staff login required for viewing.
 */
import { isToolOn } from '../../../../src/lib/commander/tournamentToolSwitches';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import Head from 'next/head';
import { Users, DollarSign, Trophy, Loader2, ChevronDown, ChevronUp, Share2, CheckCircle2, Copy, Search, Clock, Printer, QrCode, X } from 'lucide-react';
import LoadError from '../../../../src/components/commander/shared/LoadError';
import { countsTowardPrizePool } from '../../../../src/lib/commander/prizePoolCounts';
import useTournamentRealtime from '../../../../src/hooks/useTournamentRealtime';
import useVisibilityPolling from '../../../../src/hooks/useVisibilityPolling';
import { busEmit, eventBus, EventType } from '../../../../src/engine/EventBus';
import useTrainingBus from '../../../../src/hooks/useTrainingBus';
import { getAuthData } from '../../../../src/lib/getAuthToken';
import { commanderFetch } from '../../../../src/lib/commander/commanderFetch';
import { apiData, asArray, asObject } from '../../../../src/lib/commander/apiShape';
import { SatinButton, SatinDialog } from '../../../../src/components/commander/shared/Satin';
const ChipPlaybackChart = dynamic(
  () => import('../../../../src/components/commander/tournaments/ChipPlaybackChart'),
  { ssr: false }
);
import { getGameVariantLabel } from '../../../../src/components/commander/tournaments/tournamentTemplates';
import {
  simulateTournamentRun,
  formatTournamentCurrency,
  normalizeShotClockConfig,
  computeLiveLateRegMetrics,
  estimateTournamentFinishTime,
  summarizeMysteryBountyVault,
  translatePublicTournamentLabel,
  buildBustToCashConversionOffer,
} from '../../../../src/lib/commander/tournamentAnalytics';
import {
  findPlayerSeatAssignment,
  buildPreRegistrationFastTrackToken,
  reconcileBreakChipCounts,
  buildLateRegLastCallCampaign,
  buildAnnualPlayerWinLossStatement,
} from '../../../../src/lib/commander/tournamentOperationsWave5';
import {
  computeLiveSeatAvailabilityMeter,
  summarizePlayerSatisfactionPulse,
} from '../../../../src/lib/commander/tournamentOperationsWave6';
import {
  buildMobileWalletPassPayload,
  buildShareableFinisherCard,
  buildLiveMediaUpdateEntry,
} from '../../../../src/lib/commander/tournamentOperationsWave8';
import { buildTournamentWinnerShareCard } from '../../../../src/lib/commander/tournamentMediaFeed';
import { qrSymbol } from '../../../../src/lib/commander/qrSymbol';
const TournamentStory = dynamic(
  () => import('../../../../src/components/commander/tournaments/TournamentStory'),
  { ssr: false }
);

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

export const LIVE_PUBLIC_STATUSES = Object.freeze(['active', 'playing', 'registered', 'seated', 'bagged']);

export function countRemainingPlayers(entries, tournament) {
  const list = asArray(entries);
  if (list.length > 0) {
    return list.filter((e) => LIVE_PUBLIC_STATUSES.includes(e?.status)).length;
  }
  const fallback = Number(tournament?.players_remaining);
  return Number.isFinite(fallback) && fallback >= 0 ? fallback : 0;
}

export function resolvePublicPayoutPct(payout) {
  if (!payout || typeof payout !== 'object') return 0;
  const raw = payout.pct ?? payout.percentage ?? 0;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function computePublicPayoutAmount(payout, prizePool) {
  if (!payout || typeof payout !== 'object') return 0;
  const explicit = Number(payout.amount);
  if (Number.isFinite(explicit) && explicit > 0) return explicit;
  const pct = resolvePublicPayoutPct(payout);
  const pool = Number(prizePool) || 0;
  return pct > 0 && pool > 0 ? Math.round((pool * pct) / 100) : 0;
}

function displayedEntries(t, entries, payouts) {
  return payouts?.total_entries ?? t.total_entries ??
    ((entries.length || Number(t.current_entries) || 0) + entries.reduce((n, e) => n + (Number(e?.rebuy_count) || 0), 0));
}

export function computePublicPrizePool(tournament, entries, publicPayouts) {
  if (publicPayouts && Number(publicPayouts.prize_pool) > 0) {
    return Number(publicPayouts.prize_pool);
  }
  const t = asObject(tournament);
  if (Number(t.actual_prizepool) > 0) return Number(t.actual_prizepool);
  const list = asArray(entries);
  const entryCount = list.length || Number(t.current_entries) || 0;
  const buyin = Number(t.buyin_amount) || 0;
  const bounty = ['bounty', 'pko', 'mystery_bounty'].includes(t.tournament_type) ? Math.min(buyin, Number(t.bounty_amount) || 0) : 0;
  const netBuyin = Math.max(0, buyin - bounty);
  const rebuys = list.reduce((sum, e) => sum + (Number(e?.rebuy_count) || 0), 0);
  const addons = list.filter((e) => e?.addon_taken).length;
  const rebuyNet = Math.max(0, (Number(t.rebuy_amount) || buyin) - bounty);
  const addonAmt = Number(t.addon_amount) || 0;
  const collected = entryCount * netBuyin + rebuys * rebuyNet + addons * addonAmt;
  const guarantee = Number(t.guaranteed_pool) || 0;
  return Math.max(collected, guarantee);
}

// Prefer real name from profiles over alias / player_name
function getName(e) {
  return e?.profiles?.display_name || e?.player_name || e?.alias || 'Player';
}

function formatTime(seconds) {
  if (!seconds && seconds !== 0) return '--:--';
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function ordinal(n) {
  if (!n) return '-';
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

export const STATUS_CONFIG = {
  scheduled: { color: '#BDD0E2', label: 'Upcoming', bg: '#BDD0E2' },
  registering: { color: '#F2F7FF', label: 'Registration Open', bg: '#F2F7FF' },
  registration: { color: '#F2F7FF', label: 'Registration Open', bg: '#F2F7FF' },
  running: { color: '#F2F7FF', label: 'In Progress', bg: '#F2F7FF' },
  paused: { color: '#F2F7FF', label: 'Paused', bg: '#F2F7FF' },
  break: { color: '#F2F7FF', label: 'On Break', bg: '#F2F7FF' },
  hand_for_hand: { color: '#EF4444', label: 'Hand-For-Hand', bg: '#EF4444' },
  final_table: { color: '#F2F7FF', label: 'Final Table', bg: '#F2F7FF' },
  completed: { color: '#F2F7FF', label: 'Completed', bg: '#F2F7FF' },
  cancelled: { color: '#EF4444', label: 'Cancelled', bg: '#EF4444' },
};

export function resolveCurrentBigBlind(clock, blindStructure, tournament) {
  const clockBB = Number(clock?.blinds?.big_blind);
  if (Number.isFinite(clockBB) && clockBB > 0) return clockBB;
  const levels = asArray(blindStructure).filter((l) => l && !l.is_break);
  if (levels.length === 0) return 0;
  const rawLevel = Number(clock?.current_level ?? tournament?.current_level);
  const idx = Number.isFinite(rawLevel) && rawLevel >= 1 ? Math.min(rawLevel - 1, levels.length - 1) : 0;
  const bb = Number(levels[idx]?.big_blind);
  return Number.isFinite(bb) && bb > 0 ? bb : 0;
}

export function computePublicAverageStackBB(entries, tournament, currentBigBlind) {
  const t = asObject(tournament);
  const list = asArray(entries);
  const active = list.filter((e) => LIVE_PUBLIC_STATUSES.includes(e?.status));
  const remaining = countRemainingPlayers(list, t);
  const summedChips = active.reduce((sum, e) => sum + (Number(e?.current_chips) || 0), 0);
  const fallbackChips =
    Number(t.total_chips_in_play) ||
    (list.length || Number(t.current_entries) || 0) * (Number(t.starting_chips) || 0);
  // Chips issued, not the last typed counts, which stand still as players bust.
  const totalChips = Number(t.total_chips_in_play) || summedChips || fallbackChips;
  const avgStack = remaining > 0
    ? Math.round(totalChips / remaining)
    : Math.round(Number(t.average_stack) || 0);
  const bb = Number(currentBigBlind) || 0;
  const avgBB = bb > 0 && avgStack > 0 ? Math.round(avgStack / bb) : null;
  return { avgStack, avgBB };
}

export function resolveTournamentStageBadge(tournament, remainingCount, paidPlaces) {
  const t = asObject(tournament);
  const paid = Number(paidPlaces) || 0;
  const remaining = Number(remainingCount) || 0;
  if (t.status === 'completed') {
    return { key: 'completed', label: 'Completed', color: '#F2F7FF' };
  }
  if (paid > 0 && remaining > 0 && remaining <= paid) {
    return { key: 'itm', label: 'In The Money', color: '#F2F7FF' };
  }
  if (t.status === 'hand_for_hand' || (paid > 0 && remaining > 0 && remaining <= paid + 1)) {
    return { key: 'bubble', label: 'Money Bubble - Hand-For-Hand', color: '#EF4444' };
  }
  if (['scheduled', 'registration', 'registering'].includes(t.status)) {
    return { key: 'registration', label: 'Registration Open', color: '#F2F7FF' };
  }
  return { key: 'in_progress', label: 'In Progress', color: '#F2F7FF' };
}

export default function TournamentPublic() {
  const router = useRouter();
  const { id } = router.query;
  useTrainingBus('commander-tournament-public');

  useEffect(() => { busEmit.sessionStart('commander-tournament-public'); }, []);
  const [tournament, setTournament] = useState(null);
  const [clock, setClock] = useState(null);
  const [publicPayouts, setPublicPayouts] = useState(null);
  const [entries, setEntries] = useState([]);
  // The playback refetches when any stack changes, not on a timer of its own.
  const playbackRefresh = useMemo(() => (Array.isArray(entries) ? entries : []).map((e) => `${e.id}:${e.current_chips ?? ''}:${e.status}`).join('|'), [entries]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [showStructure, setShowStructure] = useState(false);
  const [showPayouts, setShowPayouts] = useState(true);
  const [showChipCounts, setShowChipCounts] = useState(true);
  const [rosterTab, setRosterTab] = useState('chips'); // 'chips' | 'tables'
  const [showResults, setShowResults] = useState(true);
  const [playerQuery, setPlayerQuery] = useState('');
  const [seatCardQuery, setSeatCardQuery] = useState('');
  const [copied, setCopied] = useState(false);
  const [posting, setPosting] = useState(false);
  const [posted, setPosted] = useState(false);
  const [pageUrl, setPageUrl] = useState('');

  const [toast, setToast] = useState(null);
  // Room switches for Wave 3 tools (sent with the tournament; every tool on until read).
  const [publicToolSwitches, setPublicToolSwitches] = useState({});
  const [publicLang, setPublicLang] = useState('en');
  const [featureMoments, setFeatureMoments] = useState([]);
  const [roomCashGames, setRoomCashGames] = useState([]);
  const [careerQuery, setCareerQuery] = useState('');
  const [selectedCareerEntry, setSelectedCareerEntry] = useState(null);
  const [careerStats, setCareerStats] = useState(null);
  const [careerLoading, setCareerLoading] = useState(false);

  // Wave 5: Find My Seat, Fast-Track Pre-Reg QR, Live Break Chip Counts, Annual Win/Loss CSV
  const [findMySeatQuery, setFindMySeatQuery] = useState('');
  const [preRegName, setPreRegName] = useState('');
  const [preRegFlight, setPreRegFlight] = useState('Flight A');
  const [preRegWaiver, setPreRegWaiver] = useState(false);
  const [preRegToken, setPreRegToken] = useState(null);
  const [breakChipSubmissions, setBreakChipSubmissions] = useState([]);
  const [breakChipTelemetry, setBreakChipTelemetry] = useState(null);
  const [serverLateRegLastCall, setServerLateRegLastCall] = useState(null);
  const [winLossPlayerName, setWinLossPlayerName] = useState('');
  const [winLossTaxYear, setWinLossTaxYear] = useState(() => String(new Date().getFullYear()));

  // Wave 6: Live Seat-Availability Meter & 1-Tap Player Satisfaction Pulse
  const [wave6Telemetry, setWave6Telemetry] = useState(null);
  const [wave8Telemetry, setWave8Telemetry] = useState(null);
  const [gallery, setGallery] = useState(false);
  const [storyLimit, setStoryLimit] = useState(20);
  const [liveMediaCoverage, setLiveMediaCoverage] = useState(null);
  const [finisherCopied, setFinisherCopied] = useState(false);
  const [pulseStructure, setPulseStructure] = useState(5);
  const [pulseDealers, setPulseDealers] = useState(5);
  const [pulseRoom, setPulseRoom] = useState(5);
  const [pulseResponses, setPulseResponses] = useState([]);
  const [serverPulseSummary, setServerPulseSummary] = useState(null);
  const [pulseSubmitted, setPulseSubmitted] = useState(false);
  const [seatPassOpen, setSeatPassOpen] = useState(false);
  const [deepLinkVerifyState, setDeepLinkVerifyState] = useState({ status: 'idle', kind: '', code: '' });

  useEffect(() => {
    if (router.query?.lang && String(router.query.lang).toLowerCase() === 'es') {
      setPublicLang('es');
    }
  }, [router.query?.lang]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    if (typeof window !== 'undefined') setPageUrl(window.location.href);
  }, [id]);

  const requestSequence = useRef(0);
  const fetchData = useCallback(async (signal) => {
    if (!id) return;
    const sequence = ++requestSequence.current;
    // Staff can post without changing a stack, even after the final hand.
    // Reuse the existing live refresh without blocking on media.
    fetch('/api/commander/tournaments/' + encodeURIComponent(String(id)) + '/media-feed', {
      signal, credentials: 'omit', cache: 'no-store',
    }).then(async (response) => {
      const payload = response.ok ? await response.json() : null;
      if (signal?.aborted || sequence !== requestSequence.current) return;
      if (response.status === 404) setLiveMediaCoverage(null);
      if (payload?.success && String(apiData(payload).tournament_id) === String(id)) {
        setLiveMediaCoverage(asObject(apiData(payload)));
      }
    }).catch((error) => {
      if (error.name !== 'AbortError') console.warn('Tournament media unavailable', error);
    });

    try {
      // A public QR must show the same privacy-safe view on a staff device.
      const fo = { signal, credentials: 'omit', cache: 'no-store' };
      const reqStartMs = Date.now();
      const [tRes, cRes, eRes] = await Promise.all([
        fetch(`/api/commander/tournaments/${id}`, fo).then(r => r.json()).catch(() => ({ success: false })),
        fetch(`/api/commander/tournaments/${id}/clock?include=payouts`, fo).then(r => r.json()).catch(() => ({})),
        fetch(`/api/commander/tournaments/${id}/entries`, fo).then(r => r.json()).catch(() => ({ entries: [] })),
      ]);
      if (signal?.aborted || sequence !== requestSequence.current) return;
      const reqEndMs = Date.now();

      const tPayload = apiData(tRes);
      if (tPayload.tool_switches && typeof tPayload.tool_switches === 'object') {
        setPublicToolSwitches(tPayload.tool_switches);
      }
      if (tPayload.tournament) {
        setTournament(tPayload.tournament);
        setLoadError(null);
      } else if (tRes?.success && tPayload.id) {
        setTournament(tPayload);
        setLoadError(null);
      } else if (!tRes?.success) {
        const msg = typeof tRes?.error === 'string'
          ? tRes.error
          : (tRes?.error?.message || 'Tournament Not Found');
        if (tRes?.error?.code === 'NOT_FOUND' || msg === 'Tournament Not Found') setTournament(null);
        setLoadError(msg);
      }

      const cd = apiData(cRes);
      const tSettings = asObject(tPayload.tournament?.settings);
      const ctSettings = asObject(cd.tournament?.settings);
      const wave5Tel = asObject(cd.wave5_telemetry || ctSettings.wave5_telemetry || tSettings.wave5_telemetry);
      if (Object.keys(cd).length > 0) {
        const cb = asObject(cd.currentBlind);
        const ck = asObject(cd.clock);
        const ct = asObject(cd.tournament);
        const halfRttSec = Number.isFinite(Number(cd.server_now_ms ?? ck.server_now_ms))
          ? Math.max(0, (reqEndMs - reqStartMs) / 2000)
          : 0;
        const adjustedRemaining = ck.timeRemaining != null
          ? (ck.isRunning ? Math.max(0, Math.round(ck.timeRemaining - halfRttSec)) : ck.timeRemaining)
          : null;
        setClock({
          current_level: cb.level || ct.current_level || null,
          is_break: Boolean(cb.isBreak || ck.onBreak),
          break_label: cb.label || null,
          break_ends_at: ck.breakEndsAt || null,
          time_remaining: adjustedRemaining,
          is_running: Boolean(ck.isRunning),
          is_paused: Boolean(ck.isPaused || ct.status === 'paused'),
          pause_reason: (ck.isPaused || ct.status === 'paused') ? (ck.pauseReason || null) : null,
          blinds: cb.smallBlind != null || cb.bigBlind != null ? {
            small_blind: cb.smallBlind,
            big_blind: cb.bigBlind,
            ante: cb.ante || 0,
          } : null,
        });
        if (cd.payouts) setPublicPayouts(cd.payouts);
        const moments = asArray(
          cd.wave4_telemetry?.feature_moments
          || cd.feature_moments
          || ctSettings.feature_moments
          || ctSettings.wave4_telemetry?.feature_moments
          || tSettings.feature_moments
          || tSettings.wave4_telemetry?.feature_moments
        );
        setFeatureMoments(moments);
        setServerLateRegLastCall(wave5Tel.late_reg_last_call || null);
        const wave6Tel = asObject(cd.wave6_telemetry || ctSettings.wave6_telemetry || tSettings.wave6_telemetry);
        setWave6Telemetry(Object.keys(wave6Tel).length > 0 ? wave6Tel : null);
        const wave8Tel = asObject(cd.wave8_telemetry || ctSettings.wave8_telemetry || tSettings.wave8_telemetry);
        setWave8Telemetry(Object.keys(wave8Tel).length > 0 ? wave8Tel : null);
        if (wave6Tel.satisfaction_pulse && typeof wave6Tel.satisfaction_pulse === 'object' && Number(wave6Tel.satisfaction_pulse.response_count) > 0) {
          setServerPulseSummary(wave6Tel.satisfaction_pulse);
        } else {
          const existingPulse = asArray(wave6Tel.satisfaction_responses || ctSettings.satisfaction_responses || tSettings.satisfaction_responses);
          if (existingPulse.length > 0) setPulseResponses(existingPulse);
        }
      } else {
        if (tSettings.feature_moments || tSettings.wave4_telemetry?.feature_moments) {
          setFeatureMoments(asArray(
            tSettings.feature_moments
            || tSettings.wave4_telemetry?.feature_moments
          ));
        }
        setServerLateRegLastCall(wave5Tel.late_reg_last_call || null);
        const wave6Tel = asObject(tSettings.wave6_telemetry);
        setWave6Telemetry(Object.keys(wave6Tel).length > 0 ? wave6Tel : null);
        if (wave6Tel.satisfaction_pulse && typeof wave6Tel.satisfaction_pulse === 'object' && Number(wave6Tel.satisfaction_pulse.response_count) > 0) {
          setServerPulseSummary(wave6Tel.satisfaction_pulse);
        } else {
          const existingPulse = asArray(wave6Tel.satisfaction_responses || tSettings.satisfaction_responses);
          if (existingPulse.length > 0) setPulseResponses(existingPulse);
        }
        const wave8Tel = asObject(tSettings.wave8_telemetry);
        setWave8Telemetry(Object.keys(wave8Tel).length > 0 ? wave8Tel : null);
      }

      const rawTelBreak = wave5Tel.break_chip_counts;
      const telBreakObj = rawTelBreak && typeof rawTelBreak === 'object' && !Array.isArray(rawTelBreak)
        ? rawTelBreak
        : null;
      const rawSettingsBreak = ctSettings.wave5_break_chips ?? tSettings.wave5_break_chips;
      const settingsBreakObj = rawSettingsBreak && typeof rawSettingsBreak === 'object' && !Array.isArray(rawSettingsBreak)
        ? rawSettingsBreak
        : null;
      const breakSubs = asArray(
        telBreakObj?.submissions
        || telBreakObj?.entries
        || (Array.isArray(rawTelBreak) ? rawTelBreak : null)
        || settingsBreakObj?.submissions
        || settingsBreakObj?.entries
        || (Array.isArray(rawSettingsBreak) ? rawSettingsBreak : null)
        || cd.break_chip_counts
        || cd.wave5?.break_chip_counts
        || ctSettings.break_chip_counts
        || ctSettings.wave5?.break_chip_counts
        || tSettings.break_chip_counts
        || tSettings.wave5?.break_chip_counts
      );
      setBreakChipSubmissions(breakSubs);
      setBreakChipTelemetry(
        telBreakObj && typeof telBreakObj.verified_count === 'number'
          ? telBreakObj
          : (settingsBreakObj?.summary && typeof settingsBreakObj.summary.verified_count === 'number'
            ? settingsBreakObj.summary
            : null)
      );

      const ePayload = apiData(eRes);
      const loadedEntries = asArray(ePayload.entries).length > 0
        ? asArray(ePayload.entries)
        : (asArray(eRes?.entries).length > 0 ? asArray(eRes.entries) : asArray(tPayload.tournament?.entries));
      setEntries(loadedEntries);
    } catch (err) {
      if (err.name !== 'AbortError') {
        console.warn(err);
        setLoadError('Connection Error Loading Tournament.');
      }
    } finally {
      if (!signal?.aborted && sequence === requestSequence.current) setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    if (!router.isReady || !id) return;
    const controller = new AbortController();
    fetchData(controller.signal);
    return () => { controller.abort(); requestSequence.current += 1; };
  }, [id, fetchData, router.isReady]);

  useTournamentRealtime(id, () => fetchData(), { poll: false });
  useVisibilityPolling(() => fetchData(), 30000, {
    enabled: Boolean(router.isReady && id),
  });

  useEffect(() => {
    const unsub = eventBus.on(EventType.DATA_MUTATED, (e) => {
      const relevant = ['tournament_updated', 'tournament_registration', 'tournament_created'];
      if (relevant.includes(e?.payload?.entity)) fetchData();
    });
    return () => unsub();
  }, [fetchData]);

  // Local clock tick
  useEffect(() => {
    if (!clock?.is_running) return;
    const tick = setInterval(() => {
      setClock(prev => (prev ? {
        ...prev,
        time_remaining: Math.max(0, (prev.time_remaining || 0) - 1),
      } : null));
    }, 1000);
    return () => clearInterval(tick);
  }, [clock?.is_running, clock?.current_level]);

  // Best-effort open room cash games fetch for Post-Bust Cash Waitlist & Express Re-Entry card
  useEffect(() => {
    const vid = tournament?.venue_id;
    if (!vid) {
      setRoomCashGames([]);
      return undefined;
    }
    const ctrl = new AbortController();
    fetch(`/api/commander/public/embed-feed?venue_id=${encodeURIComponent(String(vid))}`, { signal: ctrl.signal })
      .then((r) => r.json().catch(() => null))
      .then((json) => {
        if (ctrl.signal.aborted || !json) return;
        const payload = apiData(json);
        const games = asArray(payload.cash_games?.length ? payload.cash_games : payload.games);
        setRoomCashGames(games);
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [tournament?.venue_id]);

  // Single-Event Public Player Summary (computed locally without calling staff-only endpoints)
  const loadPlayerCareerStats = useCallback((entry) => {
    if (!entry) return;
    setSelectedCareerEntry(entry);
    setCareerLoading(false);
    const targetName = getName(entry).trim().toLowerCase();
    const targetPid = String(entry.player_id || entry.user_id || entry.metadata?.member_id || '').trim();
    const matchingEntries = entries.filter((e) => {
      if (targetPid && String(e.player_id || e.user_id || e.metadata?.member_id || '').trim() === targetPid) return true;
      return Boolean(targetName && getName(e).trim().toLowerCase() === targetName);
    });
    const scoped = matchingEntries.length > 0 ? matchingEntries : [entry];
    const totalCashes = scoped.filter((e) => Number(e.payout_amount) > 0).length;
    const totalWins = scoped.filter((e) => Number(e.finish_position) === 1).length;
    const finishedCount = scoped.filter((e) => Boolean(e.finish_position)).length;
    const totalEarnings = scoped.reduce((sum, e) => sum + (Number(e.payout_amount) || 0), 0);
    setCareerStats({
      total_cashes: totalCashes,
      total_wins: totalWins,
      itm_pct: finishedCount > 0 ? Math.round((totalCashes / finishedCount) * 1000) / 10 : 0,
      total_earnings: totalEarnings,
      scope: 'single_event',
    });
  }, [entries]);

  const handleShare = async () => {
    const url = pageUrl || (typeof window !== 'undefined' ? window.location.href : '');
    const title = tournament ? `${tournament.name} - Tournament Results` : 'Tournament';
    const text = tournament ? `Check Out ${tournament.name}, $${grossBuyin} Buy-In Tournament` : '';

    if (navigator.share) {
      try {
        await navigator.share({ title, text, url });
      } catch (err) {
        if (err.name !== 'AbortError') console.warn(err);
      }
    } else {
      try {
        await navigator.clipboard.writeText(url);
        setCopied(true);
        setToast({ type: 'success', text: 'Tournament Link Copied To Clipboard.' });
        setTimeout(() => setCopied(false), 2000);
      } catch {
        setToast({ type: 'error', text: 'Could Not Copy Link.' });
      }
    }
  };

  // Post tournament milestone story via first-party /api/commander/tournaments/[id]/story
  const handlePostToMyPage = async () => {
    const authData = getAuthData();
    const token = authData?.access_token;
    if (!token) {
      router.push(`/commander/login?redirect=${encodeURIComponent(router.asPath)}`);
      return;
    }

    setPosting(true);
    try {
      const t = tournament;
      const url = pageUrl || (typeof window !== 'undefined' ? window.location.href : '');

      const content = t.status === 'completed'
        ? `Tournament Results: ${t.name} | $${grossBuyin} Buy-In | ${allEntries} Entries | $${prizePool.toLocaleString()} Prize Pool | ${url}`
        : `Playing In: ${t.name} | $${grossBuyin} Buy-In | ${remainingCount} Players Remaining | ${url}`;

      const res = await commanderFetch(`/api/commander/tournaments/${id}/story`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          story_type: t.status === 'completed' ? 'itm' : 'chip_update',
          content,
        }),
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        setPosted(true);
        setToast({ type: 'success', text: 'Tournament Update Shared To Your Story.' });
        setTimeout(() => setPosted(false), 3000);
      } else if (res.status === 403 || res.status === 404) {
        // Spectator or non-registered user: copy formatted share update cleanly without 404 error
        try {
          await navigator.clipboard.writeText(content);
          setToast({ type: 'success', text: 'Update Copied To Clipboard To Share.' });
        } catch {
          const msg = typeof json?.error === 'string'
            ? json.error
            : (json?.error?.message || 'Only Registered Players Can Post Stories.');
          setToast({ type: 'error', text: msg });
        }
      } else {
        const msg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || 'Could Not Share Update. Please Try Again.');
        setToast({ type: 'error', text: msg });
      }
    } catch (err) {
      console.warn('Post error:', err);
      setToast({ type: 'error', text: 'Share Failed. Please Try Again.' });
    } finally {
      setPosting(false);
    }
  };

  // H-10: Authoritatively verify ?prereg=, ?voucher=, and ?payout_pass= against the server API (never render "Verified" purely from raw unverified query params!)
  const rawDeepLinkParam = useMemo(() => {
    const readParam = (v) => (Array.isArray(v) ? String(v[0] || '').trim() : String(v || '').trim());
    const preregCode = readParam(router.query?.prereg);
    if (preregCode) return { kind: 'prereg', code: preregCode };
    const voucherCode = readParam(router.query?.voucher);
    if (voucherCode) return { kind: 'voucher', code: voucherCode };
    const payoutPassCode = readParam(router.query?.payout_pass);
    if (payoutPassCode) return { kind: 'payout_pass', code: payoutPassCode };
    return null;
  }, [router.query?.prereg, router.query?.voucher, router.query?.payout_pass]);

  useEffect(() => {
    if (!id || !rawDeepLinkParam) {
      setDeepLinkVerifyState({ status: 'idle', kind: '', code: '' });
      return undefined;
    }
    const { kind, code } = rawDeepLinkParam;
    if (kind === 'prereg' && preRegToken?.token_code && preRegToken.token_code === code) {
      setDeepLinkVerifyState({ status: 'verified', kind, code });
      return undefined;
    }
    let cancelled = false;
    const controller = new AbortController();
    setDeepLinkVerifyState({ status: 'checking', kind, code });
    fetch(
      `/api/commander/tournaments/${encodeURIComponent(String(id))}/satisfaction-pulse?verify_kind=${encodeURIComponent(kind)}&code=${encodeURIComponent(code)}`,
      { signal: controller.signal, credentials: 'omit', cache: 'no-store' }
    )
      .then((r) => r.json().catch(() => null))
      .then((json) => {
        if (cancelled) return;
        const isVerified = Boolean(json?.success && apiData(json)?.verified === true);
        setDeepLinkVerifyState({
          status: isVerified ? 'verified' : 'unverified',
          kind,
          code,
        });
      })
      .catch(() => {
        if (!cancelled) {
          setDeepLinkVerifyState({ status: 'unverified', kind, code });
        }
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [id, rawDeepLinkParam, preRegToken?.token_code]);

  if (loading) {
    return (
      <main className="min-h-screen bg-[#040D18] flex items-center justify-center overflow-x-clip">
        <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" />
      </main>
    );
  }

  if (!tournament || String(tournament.id) !== String(id)) {
    return (
      <main className="min-h-screen bg-[#040D18] flex items-center justify-center p-6 overflow-x-clip">
        <LoadError
          message={loadError || 'Tournament Not Found'}
          onRetry={() => { setLoading(true); setLoadError(null); fetchData(); }}
        />
      </main>
    );
  }

  const t = tournament;
  const tr = (label) => translatePublicTournamentLabel(label, publicLang);
  const sc = STATUS_CONFIG[t.status] || STATUS_CONFIG.scheduled;
  const activeEntries = entries.filter((e) => LIVE_PUBLIC_STATUSES.includes(e?.status));
  const remainingCount = countRemainingPlayers(entries, t);
  const blindStructure = parseBlinds(t.blind_structure);
  const isCompleted = t.status === 'completed';
  const coverage = liveMediaCoverage?.tournament_id === t.id ? liveMediaCoverage : null;
  const recap = isCompleted ? coverage?.recap : null;
  const finalStandings = entries
    .filter(e => countsTowardPrizePool(e) && Number(e.finish_position) > 0)
    .sort((a, b) => a.finish_position - b.finish_position);
  const firstPlace = finalStandings.filter(e => Number(e.finish_position) === 1);
  const champion = firstPlace.length === 1 ? firstPlace[0] : null;
  const awards = finalStandings.filter(e => Number(e.payout_amount) > 0);
  // A recorded deal or denomination rounding can differ from a projected ladder.
  const officialPlaces = isCompleted && awards.length && !publicPayouts?.is_satellite
    ? awards.map(e => ({ position: e.finish_position, amount: e.payout_amount }))
    : asArray(publicPayouts?.places);
  const payoutStructure = officialPlaces.length > 0
    ? officialPlaces
    : (asArray(t.payout_structure).length > 0 ? asArray(t.payout_structure) : asArray(t.custom_payouts));
  const grossBuyin = recap?.buyin ?? (Number(t.buyin_amount || 0) + Number(t.buyin_fee || 0));
  const allEntries = recap?.entries ?? displayedEntries(t, entries, publicPayouts);
  const prizePool = recap?.pool ?? computePublicPrizePool(t, entries, publicPayouts);
  const isLive = ['running', 'break', 'paused', 'hand_for_hand', 'final_table'].includes(t.status);

  const tSettings = asObject(t.settings);
  const publicGameVariant = tSettings.game_variant || t.variant || 'nlh';
  const publicCurrency = tSettings.currency || 'USD';
  const publicTableMax = tSettings.table_max || 9;
  const publicFlightLabel = t.flight_label || tSettings.flight_label || null;
  const publicShotClock = normalizeShotClockConfig(t);
  const publicSim = simulateTournamentRun({
    startingChips: Number(t.starting_chips) || 20000,
    expectedEntries: allEntries || 50,
    blindStructure,
    lateRegLevels: Number(t.late_registration_levels) || 0,
  });

  // Live players for chip counts & "Find My Seat / Stack" search
  const livePlayersSorted = [...activeEntries]
    .sort((a, b) => (Number(b.current_chips) || 0) - (Number(a.current_chips) || 0));

  const currentBigBlind = resolveCurrentBigBlind(clock, blindStructure, t);
  const { avgStack, avgBB } = computePublicAverageStackBB(entries, t, currentBigBlind);
  const paidPlaces = payoutStructure.length || Number(t.paying_places) || 0;
  const stageBadge = resolveTournamentStageBadge(t, remainingCount, paidPlaces);
  const topTenStacks = livePlayersSorted.slice(0, 10);

  const currentLevelIdx = (() => {
    const rawLevel = Number(clock?.current_level ?? t.current_level ?? 0);
    if (blindStructure.length === 0) return 0;
    if (clock?.current_level) {
      let seenPlay = 0;
      for (let i = 0; i < blindStructure.length; i += 1) {
        if (!blindStructure[i]?.is_break) {
          seenPlay += 1;
          if (seenPlay === rawLevel) return i;
        }
      }
    }
    return Math.max(0, Math.min(blindStructure.length - 1, Math.round(rawLevel)));
  })();

  const totalChipsInPlayPublic = (() => {
    const issued = Number(t.total_chips_in_play) || 0;
    if (issued > 0) return issued;
    const summed = activeEntries.reduce((sum, e) => sum + (Number(e?.current_chips) || 0), 0);
    return summed || ((entries.length || Number(t.current_entries) || 0) * (Number(t.starting_chips) || 0));
  })();

  const lateRegStackOn = isToolOn(publicToolSwitches, 'late_reg_stack');
  const finishEtaOn = isToolOn(publicToolSwitches, 'finish_eta');
  const liveLateReg = computeLiveLateRegMetrics({
    startingChips: Number(t.starting_chips) || 0,
    currentBigBlind,
    blindStructure,
    currentLevelIndex: currentLevelIdx,
    secondsRemainingInLevel: Number(clock?.time_remaining) || 0,
    lateRegLevels: Number(t.late_registration_levels) || 0,
  });

  const projectedFinish = estimateTournamentFinishTime({
    totalChipsInPlay: totalChipsInPlayPublic,
    blindStructure,
    currentLevelIndex: currentLevelIdx,
    secondsRemainingInLevel: Number(clock?.time_remaining) || 0,
  });

  const mysteryTiers = asArray(
    tSettings.mystery_bounty?.tiers?.length ? tSettings.mystery_bounty.tiers : tSettings.mystery_bounty_envelopes
  );
  const isMysteryBountyPublic = String(t.tournament_type || '').toLowerCase() === 'mystery_bounty' || mysteryTiers.length > 0;
  const mysteryVaultPublic = isMysteryBountyPublic
    ? summarizeMysteryBountyVault(
        mysteryTiers.map((tier) => ({
          ...tier,
          count: tier?.count ?? tier?.total_count ?? tier?.total ?? 0,
          drawn: tier?.drawn ?? tier?.drawn_count ?? tier?.claimed ?? 0,
        })),
        asArray(tSettings.mystery_bounty?.drawn_history || tSettings.mystery_bounty?.pulls),
        {
          activationMode: tSettings.mystery_bounty?.activation_mode || 'itm',
          activationLevel: Number(tSettings.mystery_bounty?.activation_level) || 0,
          currentLevel: Number(clock?.current_level ?? t.current_level ?? 1) || 1,
          isItm: Boolean(paidPlaces > 0 && remainingCount > 0 && remainingCount <= paidPlaces),
          currentDay: Number(t.current_day) || 1,
        }
      )
    : null;

  const nextPayJump = (() => {
    if (isCompleted || paidPlaces <= 0 || payoutStructure.length === 0 || remainingCount <= 0) return null;
    const amounts = payoutStructure.map((p, idx) => ({
      place: Number(p.position || p.place || idx + 1),
      amount: computePublicPayoutAmount(p, prizePool),
    })).sort((a, b) => a.place - b.place);
    if (amounts.length === 0) return null;
    if (remainingCount > paidPlaces) {
      const minCash = amounts[amounts.length - 1];
      return {
        mode: 'bubble',
        awayFromMoney: remainingCount - paidPlaces,
        targetPlace: minCash.place,
        targetAmount: minCash.amount,
      };
    }
    const currentIdx = Math.min(Math.max(0, remainingCount - 1), amounts.length - 1);
    const currentLocked = amounts[currentIdx];
    let nextHigher = null;
    for (let i = currentIdx - 1; i >= 0; i -= 1) {
      if (amounts[i].amount > currentLocked.amount) {
        nextHigher = amounts[i];
        break;
      }
    }
    return {
      mode: 'itm',
      lockedAmount: currentLocked.amount,
      nextPlace: nextHigher?.place || null,
      nextAmount: nextHigher?.amount || null,
      jumpDelta: nextHigher ? Math.max(0, nextHigher.amount - currentLocked.amount) : 0,
    };
  })();

  const trimmedQuery = playerQuery.trim().toLowerCase();
  const filteredPlayers = trimmedQuery
    ? livePlayersSorted.filter((e) => {
        const nm = getName(e).toLowerCase();
        const tbl = e.table_number != null ? `table ${e.table_number}` : '';
        return nm.includes(trimmedQuery) || tbl.includes(trimmedQuery) || String(e.table_number || '') === trimmedQuery;
      })
    : livePlayersSorted;

  const rosterByTable = (() => {
    const map = new Map();
    for (const p of filteredPlayers) {
      const key = p.table_number != null ? String(p.table_number) : 'Unassigned';
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(p);
    }
    const keys = Array.from(map.keys()).sort((a, b) => {
      if (a === 'Unassigned') return 1;
      if (b === 'Unassigned') return -1;
      return Number(a) - Number(b);
    });
    return keys.map((k) => ({
      tableKey: k,
      players: map.get(k).sort((a, b) => (Number(a.seat_number) || 99) - (Number(b.seat_number) || 99)),
    }));
  })();

  const trimmedSeatCardQuery = seatCardQuery.trim().toLowerCase();
  const seatCardMatches = trimmedSeatCardQuery
    ? livePlayersSorted
        .filter((e) => {
          const nm = getName(e).toLowerCase();
          const tbl = e.table_number != null ? `table ${e.table_number}` : '';
          return nm.includes(trimmedSeatCardQuery) || tbl.includes(trimmedSeatCardQuery) || String(e.table_number || '') === trimmedSeatCardQuery;
        })
        .slice(0, 5)
    : [];
  const resumeLevelLabel = clock?.current_level
    ? `Level ${clock.current_level}`
    : (Number(t.current_level) > 0 ? `Level ${Number(t.current_level) + 1}` : 'Level 1');

  const canTournamentReenter = Boolean(
    t.allows_rebuys || ['reentry', 'rebuy'].includes(String(t.tournament_type || '').toLowerCase())
  );
  const eliminatedEntries = entries.filter((e) => e && e.status === 'eliminated');
  const bustConversionOffer = buildBustToCashConversionOffer({
    tournament: t,
    bustedEntry: eliminatedEntries[0] || {},
    cashGames: roomCashGames,
    canReenter: canTournamentReenter,
    lateRegOpen: Boolean(liveLateReg.isLateRegOpen),
    payoutAmount: Number(eliminatedEntries[0]?.payout_amount) || 0,
    finishPosition: eliminatedEntries[0]?.finish_position || null,
  });

  const trimmedCareerQuery = careerQuery.trim().toLowerCase();
  const careerMatches = trimmedCareerQuery
    ? entries
        .filter((e) => getName(e).toLowerCase().includes(trimmedCareerQuery))
        .slice(0, 6)
    : [];

  // Wave 5: "Find My Seat" instant lookup via findPlayerSeatAssignment
  const seatLookupPool = livePlayersSorted.map((e) => ({
    player_id: e.player_id || e.id || null,
    player_name: getName(e),
    seat_code: e.seat_code || e.entry_code || e.id || '',
    table_number: e.table_number ?? 0,
    seat_number: e.seat_number ?? 0,
    zone_name: e.zone_name || e.metadata?.zone_name || 'Main Room',
    chip_count: Number(e.current_chips) || 0,
  }));
  const findMySeatMatches = findPlayerSeatAssignment(seatLookupPool, findMySeatQuery);

  // Wave 5: Late-Reg Last-Call countdown banner (pure server telemetry or liveLateReg.minutesRemaining; zero Date.now() in render)
  const lateRegMinutesLeft = (() => {
    if (serverLateRegLastCall && Number.isFinite(Number(serverLateRegLastCall.minutes_remaining))) {
      return Math.max(0, Number(serverLateRegLastCall.minutes_remaining));
    }
    if (!liveLateReg?.isLateRegOpen) return 0;
    return Math.max(0, Number(liveLateReg.minutesRemaining) || 0);
  })();
  const lateRegLastCall = (() => {
    if (serverLateRegLastCall && (serverLateRegLastCall.headline || Number(serverLateRegLastCall.minutes_remaining) > 0)) {
      return serverLateRegLastCall;
    }
    if (liveLateReg?.isLateRegOpen && lateRegMinutesLeft > 0) {
      return buildLateRegLastCallCampaign({
        minutesRemaining: lateRegMinutesLeft,
        guaranteedPool: Number(t.guaranteed_pool) || 0,
        currentPrizePool: prizePool,
        startingStack: Number(t.starting_chips) || 20000,
        currentBigBlind: currentBigBlind || 100,
      });
    }
    return null;
  })();

  // Wave 5: QR Deep-Link query params (?prereg=, ?entry=, ?voucher=, ?payout_pass=)
  const qrDeepLink = (() => {
    const readParam = (v) => (Array.isArray(v) ? String(v[0] || '').trim() : String(v || '').trim());
    const serverConfirmed = (kind, code) => (
      deepLinkVerifyState.status === 'verified'
      && deepLinkVerifyState.kind === kind
      && deepLinkVerifyState.code === code
    );
    const isChecking = (kind, code) => (
      (deepLinkVerifyState.status === 'checking' || deepLinkVerifyState.status === 'idle')
      && (!deepLinkVerifyState.code || (deepLinkVerifyState.kind === kind && deepLinkVerifyState.code === code))
    );

    const preregCode = readParam(router.query?.prereg);
    if (preregCode) {
      const ok = serverConfirmed('prereg', preregCode);
      const pending = !ok && isChecking('prereg', preregCode);
      return {
        kind: 'prereg',
        code: preregCode,
        verified: ok,
        badge: ok ? 'Fast-Track Pre-Reg Verified' : (pending ? 'Verifying Pre-Reg Pass...' : 'Pre-Reg Pass Unverified'),
        title: 'Pre-Registration Check-In Pass',
        detail: ok
          ? 'Present This QR Code And Photo ID At The Tournament Cage Express Lane For 5-Second Seat Assignment.'
          : (pending
              ? 'Checking This Pre-Registration Token Against Live Tournament Records...'
              : 'This Pre-Registration Code Could Not Be Confirmed Online. Present Photo ID At The Tournament Cage.'),
      };
    }
    const entryCode = readParam(router.query?.entry);
    if (entryCode) {
      const matched = entries.find(
        (e) => String(e.id || '') === entryCode
          || String(e.entry_code || '') === entryCode
          || String(e.wristband_code || '') === entryCode
          || String(e.seat_code || '') === entryCode
      );
      return {
        kind: 'entry',
        code: entryCode,
        verified: Boolean(matched),
        badge: matched ? 'Entry Wristband Verified' : 'Entry Pass Unverified',
        title: matched ? `${getName(matched)} · Table ${matched.table_number || 'TBD'} Seat ${matched.seat_number || 'TBD'}` : 'Festival Entry Wristband Pass',
        detail: matched
          ? `Active Stack: ${Number(matched.current_chips || 0).toLocaleString()} Chips. Keep Wristband Visible At Your Assigned Seat.`
          : 'Entry Code Was Not Found In Active Roster. Verify Your Seat Ticket At The Tournament Desk.',
      };
    }
    const voucherCode = readParam(router.query?.voucher);
    if (voucherCode) {
      const ok = serverConfirmed('voucher', voucherCode);
      const pending = !ok && isChecking('voucher', voucherCode);
      return {
        kind: 'voucher',
        code: voucherCode,
        verified: ok,
        badge: ok ? 'Satellite Voucher Verified' : (pending ? 'Verifying Satellite Voucher...' : 'Satellite Voucher Unverified'),
        title: 'Satellite Seat Award Voucher',
        detail: ok
          ? 'Present This Verified Voucher Code And Photo ID At The Tournament Cage To Claim Your Target Event Seat.'
          : (pending
              ? 'Checking Satellite Voucher Signature Against Venue Ledger...'
              : 'This Voucher Code Could Not Be Confirmed Online. Present Voucher And Photo ID At The Tournament Cage.'),
      };
    }
    const payoutPassCode = readParam(router.query?.payout_pass);
    if (payoutPassCode) {
      const ok = serverConfirmed('payout_pass', payoutPassCode);
      const pending = !ok && isChecking('payout_pass', payoutPassCode);
      return {
        kind: 'payout_pass',
        code: payoutPassCode,
        verified: ok,
        badge: ok ? 'Express Payout Pass Verified' : (pending ? 'Verifying Express Payout Pass...' : 'Payout Pass Unverified'),
        title: 'ITM Express Cage Payout Pass',
        detail: ok
          ? 'Present This Pass And Photo ID At The Tournament Cage Express Lane For Disbursement.'
          : (pending
              ? 'Verifying Payout Pass Against Authoritative Tournament Payout Records...'
              : 'This Payout Pass Could Not Be Verified Online. Cage Staff Must Verify Official Tournament Payout Ledger.'),
      };
    }
    return null;
  })();

  // Wave 5: Live Break Chip Counts with Dealer-Verified badges
  const normalizedBreakSubmissions = breakChipSubmissions.length > 0
    ? breakChipSubmissions
    : livePlayersSorted
        .filter((e) => Number(e.current_chips) > 0 && (e.dealer_verified || e.break_chip_verified || e.chip_count_verified))
        .map((e) => ({
          player_id: e.player_id || e.id,
          player_name: getName(e),
          table_number: e.table_number || 0,
          chip_count: Number(e.current_chips) || 0,
          dealer_verified: Boolean(e.dealer_verified || e.break_chip_verified || e.chip_count_verified),
        }));
  const computedBreakReconcile = reconcileBreakChipCounts(normalizedBreakSubmissions, {
    totalChipsInPlay: totalChipsInPlayPublic,
  });
  const breakChipReconcile = breakChipTelemetry && typeof breakChipTelemetry.verified_count === 'number'
    ? { ...computedBreakReconcile, ...breakChipTelemetry }
    : computedBreakReconcile;

  // Wave 5: Fast-Track Pre-Reg QR Symbol
  const preRegQrSymbol = (() => {
    if (!preRegToken?.token_code) return null;
    try {
      const originStr = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : 'https://commander.smarter.poker';
      return qrSymbol(`${originStr}/commander/tournaments/${encodeURIComponent(String(id || t.id || 'event'))}/public?prereg=${encodeURIComponent(preRegToken.token_code)}`);
    } catch {
      return null;
    }
  })();

  const handleGenerateFastTrackPreReg = (e) => {
    e?.preventDefault?.();
    const cleaned = preRegName.trim();
    if (!cleaned) {
      setToast({ type: 'error', text: 'Enter Player Name To Generate Fast-Track QR.' });
      return;
    }
    const generated = buildPreRegistrationFastTrackToken({
      venueId: t.venue_id || 'venue',
      tournamentId: id || t.id || 'event',
      playerName: cleaned,
      flightLabel: preRegFlight || publicFlightLabel || 'Flight A',
      waiverAccepted: Boolean(preRegWaiver),
      waiverVersion: 'TDA-2026-V1',
      buyinAmount: Number(t.buyin_amount) || 0,
    });
    setPreRegToken(generated);
    setToast({
      type: 'success',
      text: generated.cage_fast_track_ready
        ? `Fast-Track Pre-Reg QR Ready (${generated.token_code}).`
        : 'Token Created. Accept Digital Media Waiver For 5-Second Cage Fast-Track.',
    });
  };

  const handleDownloadAnnualWinLossCsv = () => {
    const targetName = winLossPlayerName.trim() || (selectedCareerEntry ? getName(selectedCareerEntry) : '') || 'Player';
    const selectedYear = Number(winLossTaxYear) || new Date().getFullYear();
    const parseValidDate = (val) => {
      if (!val) return null;
      const d = new Date(val);
      return Number.isFinite(d.getTime()) ? d : null;
    };
    const eventDt = parseValidDate(t.scheduled_start || t.created_at);
    const matchedRows = entries
      .filter((e) => {
        if (winLossPlayerName.trim() && !getName(e).toLowerCase().includes(winLossPlayerName.trim().toLowerCase())) {
          return false;
        }
        const rowDt = parseValidDate(e.created_at || t.scheduled_start || t.created_at) || eventDt;
        if (rowDt && rowDt.getFullYear() !== selectedYear) {
          return false;
        }
        return true;
      })
      .map((e) => {
        const rowDt = parseValidDate(e.created_at || t.scheduled_start || t.created_at) || eventDt;
        return {
          event_date: rowDt ? rowDt.toLocaleDateString('en-US') : '',
          tournament_name: t.name || 'Tournament',
          buyin_amount: Number(t.buyin_amount) || 0,
          rebuy_amount: (Number(e.rebuy_count) || 0) * (Number(t.rebuy_amount) || Number(t.buyin_amount) || 0),
          addon_amount: e.addon_taken ? (Number(t.addon_amount) || 0) : 0,
          payout_amount: Number(e.payout_amount) || 0,
          bounty_payout: Number(e.bounty_payout || e.bounty_winnings) || 0,
        };
      });
    const statement = buildAnnualPlayerWinLossStatement({
      playerName: targetName,
      taxYear: selectedYear,
      entries: matchedRows,
    });
    try {
      const blob = new Blob([statement.csv_export], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `win-loss-${statement.tax_year}-${targetName.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32)}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setToast({
        type: 'success',
        text: `Downloaded ${statement.tax_year} Single-Event Win/Loss CSV (${statement.total_events} Row${statement.total_events === 1 ? '' : 's'}).`,
      });
    } catch {
      setToast({ type: 'error', text: 'Could Not Download Win/Loss CSV.' });
    }
  };

  // Wave 6: Live Late-Reg Seat-Availability & Wait-Time Meter
  const seatAvailabilityMeter = (() => {
    const serverMeter = wave6Telemetry?.seat_availability_meter;
    if (serverMeter && typeof serverMeter === 'object' && serverMeter.label) {
      return computeLiveSeatAvailabilityMeter({
        totalSeatsConfigured: Number(serverMeter.total_seats_configured ?? serverMeter.totalSeatsConfigured ?? 0),
        seatedPlayers: Number(serverMeter.seated_players ?? serverMeter.seatedPlayers ?? remainingCount),
        alternatesWaiting: Number(serverMeter.alternates_waiting ?? serverMeter.alternatesWaiting ?? 0),
        avgBustsPerHour: Number(serverMeter.avg_busts_per_hour ?? serverMeter.avgBustsPerHour ?? 12),
      });
    }
    const maxCap = Number(t.max_entries || tSettings.total_seats_configured || (Math.max(1, Math.ceil((remainingCount || 1) / (publicTableMax || 9))) * (publicTableMax || 9)));
    const alternatesWaiting = entries.filter((e) => String(e?.status || '').toLowerCase() === 'alternate').length;
    return computeLiveSeatAvailabilityMeter({
      totalSeatsConfigured: maxCap,
      seatedPlayers: remainingCount,
      alternatesWaiting,
      avgBustsPerHour: Number(tSettings.avg_busts_per_hour) || 12,
    });
  })();

  // Wave 6: 1-Tap Post-Event Player Satisfaction Pulse summary
  const satisfactionSummary = (() => {
    const localSummary = summarizePlayerSatisfactionPulse({ responses: pulseResponses });
    const baseCount = Number(serverPulseSummary?.response_count) || 0;
    if (baseCount <= 0) return localSummary;
    if (localSummary.response_count <= 0) return serverPulseSummary;
    const totalCount = baseCount + localSummary.response_count;
    const round1 = (v) => Math.round(v * 10) / 10;
    return {
      response_count: totalCount,
      avg_overall: round1(((Number(serverPulseSummary.avg_overall) || 0) * baseCount + localSummary.avg_overall * localSummary.response_count) / totalCount),
      avg_structure: round1(((Number(serverPulseSummary.avg_structure) || 0) * baseCount + localSummary.avg_structure * localSummary.response_count) / totalCount),
      avg_dealers: round1(((Number(serverPulseSummary.avg_dealers) || 0) * baseCount + localSummary.avg_dealers * localSummary.response_count) / totalCount),
      avg_room: round1(((Number(serverPulseSummary.avg_room) || 0) * baseCount + localSummary.avg_room * localSummary.response_count) / totalCount),
      nps_score: Math.round(((Number(serverPulseSummary.nps_score) || 0) * baseCount + localSummary.nps_score * localSummary.response_count) / totalCount),
    };
  })();

  const handleSubmitSatisfactionPulse = async () => {
    const rating = Math.round(((pulseStructure + pulseDealers + pulseRoom) / 3) * 10) / 10;
    const comment = '';
    const nextEntry = {
      structure_rating: pulseStructure,
      dealers_rating: pulseDealers,
      room_rating: pulseRoom,
      rating,
    };
    setPulseResponses((prev) => [...prev, nextEntry]);
    setPulseSubmitted(true);
    setToast({ type: 'success', text: 'Thank You For Rating This Tournament!' });

    if (!id) return;
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${encodeURIComponent(id)}/satisfaction-pulse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'record_satisfaction_pulse',
          rating,
          structure_rating: pulseStructure,
          dealers_rating: pulseDealers,
          room_rating: pulseRoom,
          comment,
        }),
      });
      if (res?.ok) {
        const json = await res.json().catch(() => null);
        const serverPulse = apiData(json)?.satisfaction_pulse;
        if (serverPulse && typeof serverPulse === 'object' && Number(serverPulse.response_count) > 0) {
          setServerPulseSummary(serverPulse);
          setPulseResponses([]);
        }
      }
    } catch {
      // Best-effort persistence: preserve local rating cleanly if 401 or offline
    }
  };

  const icsSubscribeHref = t.venue_id
    ? `/api/commander/tournaments?venue_id=${encodeURIComponent(String(t.venue_id))}&format=ics`
    : '/api/commander/tournaments?format=ics';

  // Wave 8: Alternates Queue badge, Live Media Updates Feed, Digital Wallet Pass & Shareable Finisher Card
  const wave8AlternatesWaiting = Math.max(0, Number(wave8Telemetry?.alternates_queue?.waiting_count) || 0);
  const dbMediaUpdates = asArray(coverage?.updates).map((row) => ({
    id: row.id || `media_${row.created_at || ''}`,
    category: row.update_type || 'hand_update',
    reporter_name: row.author_name || 'Tournament Media',
    created_at: row.created_at,
    ...row.share_card_meta?.report,
    headline: row.headline || 'Live Media Update',
    body: row.body_markdown || '',
    photoUrl: row.share_card_meta?.photo_url,
    public_visible: true,
  }));
  const wave8MediaUpdates = [
    ...dbMediaUpdates,
    ...asArray(wave8Telemetry?.media_updates)
      .map((item) => ({ ...buildLiveMediaUpdateEntry(item), created_at: item?.created_at }))
      .filter((item) => item.public_visible !== false),
  ].sort((a, b) => (Date.parse(b.created_at) || 0) - (Date.parse(a.created_at) || 0));
  const photos = wave8MediaUpdates.filter(item=>item.photoUrl);
  const articles = gallery && photos.length ? photos : wave8MediaUpdates;
  const recorded = livePlayersSorted.map(e=>Number(e.current_chips));
  const completeCounts = recorded.length > 0 && recorded.length === remainingCount &&
    recorded.every(n=>Number.isSafeInteger(n) && n>0) &&
    recorded.reduce((sum,n)=>sum+n,0) === Number(t.total_chips_in_play);
  const mid = Math.floor(recorded.length/2);
  const median = completeCounts ? (recorded[mid]+recorded[recorded.length-1-mid])/2 : null;
  const brandedWinnerShareCard = !isCompleted || firstPlace.length > 1 ? null : coverage?.winner_share_card
    || (champion
      ? buildTournamentWinnerShareCard({
          tournament: t,
          venue: { name: t.venue_name || 'Club Commander' },
          entry: champion,
          finishPosition: Number(champion?.finish_position) || 1,
          payoutAmount: Number(champion?.payout_amount) || 0,
          totalEntries: allEntries || 1,
        })
      : null);

  const walletTargetEntry = (() => {
    const matched = seatCardMatches[0]
      || (findMySeatMatches[0]
        ? livePlayersSorted.find((e) => String(e.player_id || e.id) === String(findMySeatMatches[0].player_id))
        : null)
      || livePlayersSorted[0]
      || entries[0]
      || null;
    if (!matched) {
      return { id: 'guest', player_name: 'Registered Player', current_chips: Number(t.starting_chips) || 0 };
    }
    return {
      id: matched.id || matched.entry_id || 'entry-1',
      player_name: getName(matched),
      table_number: matched.table_number ?? 0,
      seat_number: matched.seat_number ?? 0,
      current_chips: Number(matched.current_chips) || 0,
      bag_chips: matched.status === 'bagged' ? (Number(matched.current_chips) || 0) : undefined,
    };
  })();
  const walletPassPayload = buildMobileWalletPassPayload(
    walletTargetEntry,
    { id: id || t.id, name: t.name, venue_name: t.venue_name, starting_chips: t.starting_chips },
    { venue_name: t.venue_name, qr_url: pageUrl || undefined }
  );

  const seatPassQrSymbol = (() => {
    try {
      const qrPayload = walletPassPayload.qr_payload
        || pageUrl
        || `https://commander.smarter.poker/commander/tournaments/${encodeURIComponent(String(id || t.id || 'event'))}/public?entry=${encodeURIComponent(String(walletTargetEntry.id || 'entry'))}`;
      return qrSymbol(qrPayload);
    } catch {
      return null;
    }
  })();

  const handleOpenSeatPassModal = () => {
    setSeatPassOpen(true);
  };

  const finisherTargetEntry = (() => {
    if (!isCompleted || !champion) return null;
    const chosen = (trimmedQuery && awards.find(e => getName(e).toLowerCase().includes(trimmedQuery))) || champion;
    return {
      player_name: getName(chosen),
      finish_position: Number(chosen.finish_position),
      payout_amount: Number(chosen.payout_amount) || 0,
    };
  })();
  const finisherCard = finisherTargetEntry && buildShareableFinisherCard(
    finisherTargetEntry,
    { id: id || t.id, name: t.name, venue_name: t.venue_name, total_entries: allEntries, currency: publicCurrency },
    { venue_name: t.venue_name, currency: publicCurrency }
  );

  const handleCopyFinisherShare = async () => {
    try {
      await navigator.clipboard.writeText(finisherCard.share_text);
      setFinisherCopied(true);
      setToast({ type: 'success', text: 'Finisher Share Text Copied To Clipboard.' });
      setTimeout(() => setFinisherCopied(false), 2000);
    } catch {
      setToast({ type: 'error', text: 'Could Not Copy Finisher Share Text.' });
    }
  };

  const pageTitle = t.name ? `${t.name} - ${isCompleted ? 'Results' : isLive ? 'Live' : 'Tournament'}` : 'Tournament';
  const pageDesc = `${t.name || 'Tournament'} - $${grossBuyin} Buy-In | ${allEntries} Entries | $${prizePool.toLocaleString()} Prize Pool`;

  return (
    <>
      <Head>
        <title>{pageTitle} | Smarter.Poker</title>
        <meta name="description" content={pageDesc} />
        <meta property="og:title" content={pageTitle} />
        <meta property="og:description" content={pageDesc} />
        <meta property="og:type" content="website" />
        <meta property="og:url" content={pageUrl} />
        <meta property="og:site_name" content="Smarter.Poker" />
        <meta name="twitter:card" content="summary" />
        <meta name="twitter:title" content={pageTitle} />
        <meta name="twitter:description" content={pageDesc} />
      </Head>
      <main className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans pb-12 overflow-x-clip">

        {/* Header */}
        <div id="event-info" className="px-6 py-6 text-center" style={{ backgroundColor: `${sc.bg}10` }}>
          <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full text-xs font-bold mb-3"
            style={{ backgroundColor: `${sc.bg}20`, color: sc.color }}>
            <div className="w-2 h-2 rounded-full" style={{ backgroundColor: sc.bg }} />
            {sc.label}
          </div>
          <h1 className="text-2xl font-bold text-white">{t.name}</h1>
          {t.scheduled_start && (
            <p className="text-sm text-[#BDD0E2] mt-1">
              {new Date(t.scheduled_start).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}
              {' At '}
              {new Date(t.scheduled_start).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
            </p>
          )}
          {/* Share + Post + Bilingual EN/ES buttons */}
          <div className="flex items-center justify-center gap-2 flex-wrap mt-3">
            <SatinButton
              variant={publicLang === 'es' ? 'primary' : 'secondary'}
              type="button"
              pressed={publicLang === 'es'}
              data-testid="public-bilingual-toggle"
              aria-label="Toggle English Or Spanish Language"
              onClick={() => setPublicLang((prev) => (prev === 'es' ? 'en' : 'es'))}
              className="inline-flex items-center gap-1 px-3.5 py-2 rounded-full border border-[#1054AE] text-[#F2F7FF] text-xs font-extrabold"
            >
              {publicLang === 'es' ? 'ES / EN' : 'EN / ES'}
            </SatinButton>
            <SatinButton variant="secondary" type="button" onClick={handleShare}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full border border-[#445E77] text-[#F2F7FF] text-xs font-semibold active:bg-[#132A42]">
              {copied ? <CheckCircle2 className="w-3.5 h-3.5 text-[#F2F7FF]" /> : <Share2 className="w-3.5 h-3.5" />}
              {copied ? 'Link Copied' : 'Share'}
            </SatinButton>
            <SatinButton variant="primary" type="button" onClick={handlePostToMyPage} disabled={posting || posted}
              className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold ${posted ? 'border border-[#1054AE]/40 text-[#F2F7FF]' : 'text-white active:bg-[#0A4AA8]'} disabled:opacity-60`}>
              {posting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : posted ? <CheckCircle2 className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {posted ? 'Shared' : 'Post To My Page'}
            </SatinButton>
            {id && (
              <a
                href={`/commander/tournaments/${id}/structure-display?print=1${publicLang === 'es' ? '&lang=es' : ''}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full border border-[#445E77] bg-[#0A1829] text-[#F2F7FF] text-xs font-semibold hover:border-[#1054AE]"
              >
                {publicLang === 'es' ? tr('Official Structure Sheet') : 'Structure Sheet'}
              </a>
            )}
            <a
              href={icsSubscribeHref}
              data-testid="public-ics-subscribe-link"
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full border border-[#1054AE] bg-[#0D192E] text-[#F2F7FF] text-xs font-semibold hover:bg-[#1054AE]/25"
            >
              Subscribe To Schedule (.ics)
            </a>
          </div>
          <div className="flex items-center justify-center gap-2 flex-wrap mt-2 text-xs text-[#BDD0E2]">
            <span className="px-2 py-0.5 rounded bg-[#0A1829] border border-[#445E77] text-[#F2F7FF] font-semibold">
              {getGameVariantLabel(publicGameVariant)}
            </span>
            {publicFlightLabel && (
              <span className="px-2 py-0.5 rounded bg-[#1054AE]/25 border border-[#1054AE]/60 text-white font-semibold">
                {publicFlightLabel}
              </span>
            )}
            <span>{publicTableMax}-Max</span>
            {publicSim.maxLateRegBB > 0 && <span>· Max Late Reg {publicSim.maxLateRegBB} BB</span>}
            {publicShotClock.enabled && <span>· Table-Tablet Shot Clock: {publicShotClock.seconds}s</span>}
          </div>
        </div>

        {/* QR Deep-Link Verified Status Card (?prereg=, ?entry=, ?voucher=, ?payout_pass=) */}
        {qrDeepLink && (
          <div className="mx-4 mt-4">
            <div
              data-testid="public-qr-deeplink-card"
              data-deeplink-kind={qrDeepLink.kind}
              className="bg-[#0D192E] border-2 border-[#1054AE] rounded-2xl p-4 space-y-2"
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="px-2.5 py-0.5 rounded-full bg-[#1054AE] text-[10px] font-extrabold uppercase tracking-wider text-[#FFFFFF]">
                  {qrDeepLink.badge}
                </span>
                <span className="font-mono text-xs font-extrabold text-[#F2F7FF] bg-[#0A1829] border border-[#445E77] px-2.5 py-0.5 rounded-lg">
                  {qrDeepLink.code}
                </span>
              </div>
              <p className="text-sm font-extrabold text-[#FFFFFF]">{qrDeepLink.title}</p>
              <p className="text-xs text-[#BDD0E2] leading-relaxed">{qrDeepLink.detail}</p>
            </div>
          </div>
        )}

        {/* Live Clock (if running / paused / break / hand-for-hand / final table) */}
        {clock && isLive && (
          <div className="mx-4 mt-4 bg-[#0A1829] border border-[#445E77] rounded-2xl p-5 text-center">
            <p className="text-xs text-[#BDD0E2] uppercase tracking-wider mb-1">
              {(t.status === 'break' || clock.is_break)
                ? (clock.break_label || tr('Break'))
                : `${publicLang === 'es' ? tr('Current Level') : 'Level'} ${clock.current_level || '?'}`}
              {(t.status === 'paused' || clock.is_paused) && !clock.is_break ? ' · Paused' : ''}
              {t.status === 'hand_for_hand' ? ' · Hand-For-Hand' : ''}
            </p>
            {(t.status === 'paused' || clock.is_paused) && !clock.is_break && clock.pause_reason && (
              <p className="text-xs font-semibold text-[#F2F7FF] mb-1.5">{clock.pause_reason}</p>
            )}
            <p className="text-5xl font-mono font-bold text-white mb-2">
              {formatTime(clock.time_remaining)}
            </p>
            {clock.blinds && (
              <p className="text-lg text-[#F2F7FF] font-semibold">
                {tr('Blinds')}: {clock.blinds.small_blind?.toLocaleString()}/{clock.blinds.big_blind?.toLocaleString()}
                {clock.blinds.ante > 0 && (
                  Number(clock.blinds.ante) === Number(clock.blinds.big_blind)
                    ? ` (BBA ${clock.blinds.ante.toLocaleString()})`
                    : ` (Ante ${clock.blinds.ante.toLocaleString()})`
                )}
              </p>
            )}
          </div>
        )}

        {/* COMPLETED: Winner banner */}
        {isCompleted && (recap?.champion || champion) && (
          <div className="mx-4 mt-4 bg-gradient-to-r from-[#1054AE]/20 to-[#1054AE]/5 border border-[#1054AE]/30 rounded-2xl p-5 text-center">
            <Trophy className="w-10 h-10 text-[#F2F7FF] mx-auto mb-2" />
            <p className="text-xs text-[#F2F7FF] uppercase tracking-wider mb-1">Champion</p>
            <p className="text-2xl font-bold text-white">{recap?.champion || getName(champion)}</p>
            {recap?.isSeat ? <p className="text-lg font-semibold text-[#F2F7FF] mt-1">Seat</p> : (recap?.amount ?? champion?.payout_amount) > 0 && (
              <p className="text-lg font-semibold text-[#F2F7FF] mt-1">${Number(recap?.amount ?? champion?.payout_amount).toLocaleString()}</p>
            )}
          </div>
        )}

        {/* Stats */}
        <div className="px-4 mt-4 grid grid-cols-3 gap-2">
          <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-3 text-center">
            <DollarSign className="w-5 h-5 text-[#F2F7FF] mx-auto mb-1" />
            <p className="text-lg font-bold text-white">
              {formatTournamentCurrency(grossBuyin, publicCurrency)}
            </p>
            <p className="text-xs text-[#BDD0E2]">Buy-In</p>
          </div>
          <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-3 text-center">
            <Users className="w-5 h-5 text-[#F2F7FF] mx-auto mb-1" />
            <p className="text-lg font-bold text-white">{isCompleted ? allEntries : remainingCount}</p>
            <p className="text-xs text-[#BDD0E2]">
              {isCompleted
                ? tr('Total Entries')
                : isLive
                  ? (publicLang === 'es' ? tr('Players Remaining') : 'Remaining')
                  : 'Registered'}
            </p>
          </div>
          <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-3 text-center">
            <Trophy className="w-5 h-5 text-[#F2F7FF] mx-auto mb-1" />
            <p className="text-lg font-bold text-white">${prizePool.toLocaleString()}</p>
            <p className="text-xs text-[#BDD0E2]">{tr('Prize Pool')}</p>
          </div>
        </div>

        {recap && (
          <div data-testid="public-result-totals" className="mx-4 mt-2 flex justify-center gap-4 rounded-xl border border-[#445E77] bg-[#0A1829] p-3 text-sm font-semibold text-[#F2F7FF] tabular-nums">
            <span>{recap.players} {publicLang === 'es' ? (recap.players === 1 ? 'Jugador' : 'Jugadores') : (recap.players === 1 ? 'Player' : 'Players')}</span>
            <span>{recap.places} {publicLang === 'es' ? (recap.places === 1 ? 'Puesto Premiado' : 'Puestos Premiados') : (recap.places === 1 ? 'Paid Place' : 'Paid Places')}</span>
          </div>
        )}

        <div className="px-4 mt-3 max-w-4xl mx-auto">
          <nav aria-label={publicLang === 'es' ? 'Torneo' : 'Tournament'}
            className="grid grid-cols-2 sm:grid-flow-col sm:auto-cols-fr sm:grid-cols-none gap-1 mb-3 text-sm font-bold text-center">
            <a href="#coverage" className="rounded-lg px-2 py-3 bg-[#1054AE] text-white">
              {publicLang === 'es' ? 'Cobertura En Vivo' : 'Live Coverage'}
            </a>
            {!isCompleted && topTenStacks.length > 0 && (
              <a href="#chip-counts" className="rounded-lg px-2 py-3 bg-[#132A42] text-white">{tr('Chip Counts')}</a>
            )}
            {isCompleted && finalStandings.length > 0 && (
              <a href="#standings" onClick={() => setShowResults(true)} className="rounded-lg px-2 py-3 bg-[#132A42] text-white">
                {publicLang === 'es' ? 'Clasificación' : 'Standings'}
              </a>
            )}
            {payoutStructure.length > 0 && (
              <a href="#payouts" onClick={() => setShowPayouts(true)} className="rounded-lg px-2 py-3 bg-[#132A42] text-white">{tr('Payouts')}</a>
            )}
            <a href="#event-info" className="rounded-lg px-2 py-3 bg-[#132A42] text-white">
              {publicLang === 'es' ? 'Información' : 'Event Info'}
            </a>
          </nav>
          {/* 1. Live Media Updates Feed */}
          <div
            id="coverage" data-testid="public-live-media-feed"
            className="bg-[#0A1829] border border-[#1054AE]/60 rounded-2xl p-4 space-y-2.5"
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div>
                <h2 className="text-lg font-extrabold text-white">
                  {publicLang === 'es' ? 'Crónica Del Torneo' : 'Tournament Report'}
                </h2>
              </div>
              <div className="flex items-center gap-2">
                {Number(liveMediaCoverage?.rfid_embargo_minutes) > 0 && (
                  <span
                    data-testid="public-rfid-embargo-badge"
                    className="px-2.5 py-0.5 rounded-full bg-[#0D192E] border border-[#1054AE] text-[10px] font-bold text-[#F2F7FF]"
                  >
                    RFID {liveMediaCoverage.rfid_embargo_minutes}m Delay Protected
                  </span>
                )}
                <span className="px-2.5 py-0.5 rounded-full bg-[#0D192E] border border-[#445E77] text-[11px] font-bold text-[#F2F7FF] tabular-nums">
                  {wave8MediaUpdates.length} {wave8MediaUpdates.length === 1 ? 'Update' : 'Updates'}
                </span>
              </div>
            </div>
            {photos.length > 0 && (
              <SatinButton variant="secondary" type="button" className="mt-3 rounded-lg px-3 py-2 text-sm font-semibold text-white"
                aria-pressed={gallery} onClick={()=>{setGallery(!gallery);setStoryLimit(20);}}>
                {gallery ? (publicLang==='es'?'Todas Las Crónicas':'All Stories') :
                  (publicLang==='es'?'Galería De Fotos':'Photo Gallery')+' ('+photos.length+')'}
              </SatinButton>
            )}
            {recap?.champion && (
              <section className="mt-4 rounded-lg bg-[#132A42] p-4 text-white">
                <p className="text-xs uppercase tracking-wider text-[#BDD0E2]">{publicLang==='es'?'Resumen Automático':'Automatic Recap'}</p>
                <h3 className="text-xl font-bold mt-2">{recap.champion} {publicLang==='es'?'gana':'wins'} {t.name}</h3>
                <p className="mt-2">{publicLang==='es'?'Entradas':'Entries'} {recap.entries} · {publicLang==='es'?'Premios':'Prize Pool'} {formatTournamentCurrency(recap.pool,publicCurrency)}
                  {recap.isSeat ? (publicLang==='es'?' · Asiento':' · Seat') : recap.amount>0 ? ' · '+(publicLang==='es'?'Primer Premio':'First Prize')+' '+formatTournamentCurrency(recap.amount,publicCurrency) : ''}
                </p>
              </section>
            )}
            {wave8MediaUpdates.length === 0 ? (
              <p className="text-xs text-[#9FB3C8]">
                Live Reporter Chip Counts, Notable Hands &amp; Bustouts Appear Here Automatically.
              </p>
            ) : (
              <div className="divide-y divide-[#445E77]">
                {articles.slice(0,storyLimit).map((item) => (
                  <TournamentStory key={item.id} lang={publicLang} headline={item.headline}
                    body={item.body} reporter={item.reporter_name} published={item.created_at}
                    category={item.category} photo={item.photoUrl} isBreak={item.is_break}
                    level={item.level} sb={item.sb} bb={item.bb} ante={item.ante} />
                ))}
                {articles.length > storyLimit && <SatinButton variant="secondary" type="button" className="w-full py-3 text-white" onClick={()=>setStoryLimit(n=>n+20)}>
                  {publicLang==='es'?'Ver Anteriores':'Show Earlier Updates'}
                </SatinButton>}
              </div>
            )}
          </div>
        </div>

        {/* Live Top Chip Counts Wall (Top 10 Active Stacks) */}
        {!isCompleted && topTenStacks.length > 0 && (
          <div id="chip-counts" className="scroll-mt-24 px-4 mt-3">
            <div className="bg-[#0A1829] border border-[#2A4560] rounded-xl overflow-hidden">
              <div className="cmd-device-band px-4 py-3 border-b border-[#2A4560] flex items-center justify-between bg-[#132A42]/50">
                <div className="flex items-center gap-2">
                  <Trophy className="w-4 h-4 text-[#F2F7FF]" />
                  <h2 className="text-sm font-bold text-[#F2F7FF]">Live Top Chip Counts</h2>
                </div>
                <span className="text-xs text-[#F2F7FF] font-semibold">
                  Top {topTenStacks.length} Stacks
                </span>
              </div>
              <div className="divide-y divide-[#2A4560]">
                {completeCounts && <p className="px-4 py-3 text-sm text-[#BDD0E2]">
                  {publicLang==='es'?'Mediana':'Median Stack'} {median.toLocaleString()} · {publicLang==='es'?'Promedio':'Average Stack'} {avgStack.toLocaleString()}
                </p>}
                {topTenStacks.map((e, idx) => {
                  const chips = Number(e.current_chips) || 0;
                  const stackBB = currentBigBlind > 0 && chips > 0 ? Math.round(chips / currentBigBlind) : null;
                  return (
                    <div key={e.id || idx} className="px-4 py-2.5 flex items-center gap-3">
                      <span
                        className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold flex-shrink-0 ${
                          idx === 0
                            ? 'bg-[#1054AE]/20 text-[#F2F7FF]'
                            : idx < 3
                              ? 'bg-[#0C55C0]/30 text-[#F2F7FF]'
                              : 'bg-[#132A42] text-[#BDD0E2]'
                        }`}
                      >
                        {idx + 1}
                      </span>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-semibold text-[#F2F7FF] truncate">{getName(e)}</p>
                        {(e.table_number || e.status === 'bagged') && (
                          <p className="text-xs text-[#9FB3C8]">
                            {e.status === 'bagged'
                              ? 'Bagged'
                              : `Table ${e.table_number}${e.seat_number ? ` · Seat ${e.seat_number}` : ''}`}
                          </p>
                        )}
                      </div>
                      <div className="text-right flex-shrink-0">
                        <p className="text-sm font-bold text-[#F2F7FF] tabular-nums">
                          {chips.toLocaleString()}{completeCounts && <span className="text-xs text-[#BDD0E2]"> · {(100*chips/totalChipsInPlayPublic).toFixed(1)}%</span>}
                        </p>
                        {stackBB != null && (
                          <p className="text-xs font-semibold text-[#F2F7FF] tabular-nums">
                            {stackBB} BB
                          </p>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* COMPLETED: Final Standings */}
        {isCompleted && finalStandings.length > 0 && (
          <div id="standings" className="scroll-mt-24 px-4 mt-4">
            <SatinButton variant="secondary" type="button" onClick={() => setShowResults(!showResults)}
              className="w-full flex items-center justify-between px-4 py-3 border border-[#445E77] rounded-xl">
              <span className="text-sm font-semibold text-white">Final Standings ({finalStandings.length} {finalStandings.length === 1 ? 'Place' : 'Places'})</span>
              {showResults ? <ChevronUp className="w-4 h-4 text-[#BDD0E2]" /> : <ChevronDown className="w-4 h-4 text-[#BDD0E2]" />}
            </SatinButton>
            {showResults && (
              <div className="mt-1 space-y-1 max-h-[60vh] overflow-y-auto">
                {finalStandings.map((e, i) => (
                  <div key={e.id || i} className={`flex items-center gap-3 px-4 py-2.5 rounded-lg border ${
                    i === 0 ? 'bg-[#1054AE]/10 border-[#1054AE]/30' :
                    i === 1 ? 'bg-[#BDD0E2]/10 border-[#BDD0E2]/20' :
                    i === 2 ? 'bg-[#1054AE]/10 border-[#1054AE]/25' :
                    'bg-[#0A1829] border-[#445E77]'
                  }`}>
                    <span className={`w-8 text-center text-sm font-bold ${
                      i === 0 ? 'text-[#F2F7FF]' : i === 1 ? 'text-[#BDD0E2]' : i === 2 ? 'text-[#F2F7FF]' : 'text-[#BDD0E2]'
                    }`}>
                      {ordinal(e.finish_position)}
                    </span>
                    <span className="flex-1 text-sm font-medium text-white">{getName(e)}</span>
                    {e.payout_amount > 0 && (
                      <span className="text-sm font-bold text-[#F2F7FF]">${Number(e.payout_amount).toLocaleString()}</span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Live Status Strip: Tournament Stage Badge + Average Stack In Big Blinds */}
        {!isCompleted && (
          <div className="px-4 mt-3 space-y-2.5">
            <div className="bg-[#0A1829] border border-[#2A4560] rounded-xl p-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span
                  className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-bold border"
                  style={{
                    backgroundColor: `${stageBadge.color}20`,
                    borderColor: `${stageBadge.color}66`,
                    color: stageBadge.color,
                  }}
                >
                  <span
                    className="w-2 h-2 rounded-full"
                    style={{ backgroundColor: stageBadge.color }}
                  />
                  {stageBadge.label}
                </span>
                {paidPlaces > 0 && (
                  <span className="text-xs text-[#A9BDD1]">
                    {paidPlaces} Paid {paidPlaces === 1 ? 'Place' : 'Places'}
                  </span>
                )}
                {wave8AlternatesWaiting > 0 && (
                  <span
                    data-testid="public-alternates-queue-badge"
                    className="inline-flex items-center px-2.5 py-1 rounded-full bg-[#0D192E] border border-[#1054AE] text-[11px] font-extrabold text-[#F2F7FF] tabular-nums"
                  >
                    Alternates Queue: {wave8AlternatesWaiting} Waiting
                  </span>
                )}
              </div>
              <div className="flex items-center justify-between sm:justify-end gap-3 border-t sm:border-t-0 border-[#2A4560] pt-2.5 sm:pt-0">
                <div className="text-left sm:text-right">
                  <p className="text-xs text-[#A9BDD1]">{publicLang === 'es' ? tr('Average Stack') : 'Average Stack In Big Blinds'}</p>
                  <p className="text-base font-bold text-[#F2F7FF] tabular-nums">
                    {avgBB != null ? `${avgBB} BB` : '-- BB'}
                    {avgStack > 0 && (
                      <span className="text-xs font-semibold text-[#BDD0E2] ml-2">
                        ({avgStack.toLocaleString()} Chips)
                      </span>
                    )}
                  </p>
                </div>
              </div>
            </div>

            {/* Live Late-Reg Starting Stack BB + Exact Cutoff & Projected Finish Banner */}
            {((lateRegStackOn && liveLateReg.isLateRegOpen) || (finishEtaOn && projectedFinish.estimatedFinishIso)) && (
              <div
                data-testid="public-latereg-finish-banner"
                className="bg-[#0D192E] border border-[#1E3A5F] rounded-xl p-3.5 grid grid-cols-1 sm:grid-cols-2 gap-3"
              >
                {lateRegStackOn && liveLateReg.isLateRegOpen && (
                  <div className="flex items-start gap-2.5">
                    <Clock className="w-4 h-4 text-[#1054AE] mt-0.5 flex-shrink-0" aria-hidden="true" />
                    <div>
                      <p className="text-[11px] font-bold uppercase tracking-wider text-[#A9BDD1]">
                        Late Registration Open (Thru L{liveLateReg.lateRegLevels})
                      </p>
                      <p className="text-sm font-extrabold text-[#F2F7FF] tabular-nums">
                        Start Stack Now: {liveLateReg.startingStackBb > 0 ? `${liveLateReg.startingStackBb} BB` : '-- BB'}
                        {liveLateReg.estimatedLateRegCloseIso && (
                          <span className="text-xs font-semibold text-[#A9BDD1] ml-2">
                            · Closes ~{new Date(liveLateReg.estimatedLateRegCloseIso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
                          </span>
                        )}
                      </p>
                      {liveLateReg.isLowStackWarning && (
                        <span className="inline-block mt-1 px-2 py-0.5 rounded bg-[#EF4444]/20 border border-[#EF4444] text-[10px] font-extrabold text-[#F2F7FF]">
                          Short Entry Window (&lt; 10 BB)
                        </span>
                      )}
                    </div>
                  </div>
                )}
                {finishEtaOn && projectedFinish.estimatedFinishIso && (
                  <div className="flex items-start gap-2.5">
                    <Trophy className="w-4 h-4 text-[#F2F7FF] mt-0.5 flex-shrink-0" aria-hidden="true" />
                    <div>
                      <p className="text-[11px] font-bold uppercase tracking-wider text-[#A9BDD1]">
                        Projected Finish Time
                      </p>
                      <p className="text-sm font-extrabold text-[#F2F7FF] tabular-nums">
                        Est. End ~{new Date(projectedFinish.estimatedFinishIso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
                        {projectedFinish.projectedEndLevel && (
                          <span className="text-xs font-semibold text-[#A9BDD1] ml-2">
                            (~Level {projectedFinish.projectedEndLevel})
                          </span>
                        )}
                      </p>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Wave 5: Late-Reg Last-Call Countdown Banner */}
            {lateRegLastCall && (
              <div
                data-testid="public-late-reg-last-call-banner"
                className={`rounded-xl px-4 py-3 border flex items-center justify-between gap-3 flex-wrap ${
                  lateRegLastCall.should_trigger_15m
                    ? 'bg-[#0D192E] border-[#EF4444]'
                    : 'bg-[#0D192E] border-[#1054AE]'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <Clock className="w-4 h-4 text-[#F2F7FF] shrink-0" aria-hidden="true" />
                  <div className="min-w-0">
                    <p className="text-[10px] font-extrabold uppercase tracking-wider text-[#A9BDD1]">
                      Late-Reg Last-Call Countdown
                    </p>
                    <p className="text-xs sm:text-sm font-extrabold text-[#FFFFFF]">
                      {lateRegLastCall.lobby_banner_text}
                    </p>
                  </div>
                </div>
                <span className="px-2.5 py-1 rounded-full bg-[#0D192E] border border-[#1054AE] text-[11px] font-extrabold text-[#F2F7FF] tabular-nums shrink-0">
                  {lateRegLastCall.minutes_remaining}m Left · {lateRegLastCall.starting_bb_depth} BB
                </span>
              </div>
            )}

            {/* Next Pay Jump Callout */}
            {nextPayJump && (
              <div
                data-testid="public-next-pay-jump"
                className="bg-[#0A1829] border border-[#1054AE]/70 rounded-xl px-4 py-2.5 flex items-center justify-between gap-2 flex-wrap"
              >
                <span className="text-xs font-extrabold uppercase tracking-wider text-[#A9BDD1]">
                  Next Pay Jump
                </span>
                {nextPayJump.mode === 'bubble' ? (
                  <span className="text-xs font-bold text-[#F2F7FF] tabular-nums">
                    {nextPayJump.awayFromMoney} {nextPayJump.awayFromMoney === 1 ? 'Elimination' : 'Eliminations'} To Min-Cash ({formatTournamentCurrency(nextPayJump.targetAmount, publicCurrency)} For #{nextPayJump.targetPlace})
                  </span>
                ) : (
                  <span className="text-xs font-bold text-[#F2F7FF] tabular-nums">
                    Locked: {formatTournamentCurrency(nextPayJump.lockedAmount, publicCurrency)}
                    {nextPayJump.nextAmount != null && (
                      <> · Next Jump (#{nextPayJump.nextPlace}): <strong className="text-[#F2F7FF]">{formatTournamentCurrency(nextPayJump.nextAmount, publicCurrency)}</strong> (+{formatTournamentCurrency(nextPayJump.jumpDelta, publicCurrency)})</>
                    )}
                  </span>
                )}
              </div>
            )}
          </div>
        )}

        {/* Mystery Bounty Remaining Vault + Live Pull EV */}
        {!isCompleted && mysteryVaultPublic && (
          <div className="px-4 mt-3">
            <div
              data-testid="public-mystery-bounty-vault"
              className="bg-[#0A1829] border border-[#1054AE]/70 rounded-2xl p-4 space-y-3"
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div>
                  <h2 className="text-sm font-extrabold text-[#FFFFFF]">{publicLang === 'es' ? tr('Mystery Bounty Vault') : 'Mystery Bounty Remaining Vault'}</h2>
                  <p className="text-xs text-[#A9BDD1]">Live Unclaimed Bounty Pool &amp; Envelope Expected Value</p>
                </div>
                <span
                  className={`px-2.5 py-1 rounded-full text-[11px] font-extrabold border ${
                    mysteryVaultPublic.isActivated
                      ? 'bg-[#1054AE]/25 border-[#1054AE] text-[#F2F7FF]'
                      : 'bg-[#0D192E] border-[#445E77] text-[#A9BDD1]'
                  }`}
                >
                  {mysteryVaultPublic.activationLabel}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="bg-[#0D192E] border border-[#1E3A5F] rounded-xl p-2.5">
                  <p className="text-[10px] uppercase tracking-wider text-[#A9BDD1] font-bold">Top Remaining</p>
                  <p className="text-base font-black text-[#F2F7FF] tabular-nums">
                    {formatTournamentCurrency(mysteryVaultPublic.topRemainingBounty, publicCurrency)}
                  </p>
                </div>
                <div className="bg-[#0D192E] border border-[#1E3A5F] rounded-xl p-2.5">
                  <p className="text-[10px] uppercase tracking-wider text-[#A9BDD1] font-bold">{tr('Live Pull EV')}</p>
                  <p className="text-base font-black text-[#F2F7FF] tabular-nums">
                    {formatTournamentCurrency(mysteryVaultPublic.livePullEv, publicCurrency)}
                  </p>
                </div>
                <div className="bg-[#0D192E] border border-[#1E3A5F] rounded-xl p-2.5">
                  <p className="text-[10px] uppercase tracking-wider text-[#A9BDD1] font-bold">Envelopes Left</p>
                  <p className="text-base font-black text-[#F2F7FF] tabular-nums">
                    {mysteryVaultPublic.totalRemainingEnvelopes} / {mysteryVaultPublic.totalEnvelopes}
                  </p>
                </div>
              </div>
              {mysteryVaultPublic.tiers.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {mysteryVaultPublic.tiers.map((tier) => (
                    <span
                      key={`${tier.index}-${tier.amount}`}
                      className={`px-2.5 py-1 rounded-lg text-xs font-bold border tabular-nums ${
                        tier.remaining > 0
                          ? 'bg-[#0D192E] border-[#1054AE] text-[#F2F7FF]'
                          : 'bg-[#0D192E] border-[#1E3A5F] text-[#A9BDD1] line-through opacity-60'
                      }`}
                    >
                      {formatTournamentCurrency(tier.amount, publicCurrency)}: {tier.remaining}/{tier.total}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Wave 5: Find My Seat Instant Lookup Bar */}
        {!isCompleted && (
          <div className="px-4 mt-3">
            <div
              data-testid="public-find-my-seat-bar"
              className="bg-[#0A1829] border border-[#1054AE]/70 rounded-2xl p-4 space-y-2.5"
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div>
                  <h2 className="text-sm font-extrabold text-[#FFFFFF]">Find My Seat</h2>
                  <p className="text-xs text-[#9FB3C8]">Instant Seat, Table, Room Zone &amp; Stack Lookup</p>
                </div>
                <span className="px-2.5 py-0.5 rounded-full bg-[#0D192E] border border-[#445E77] text-[11px] font-bold text-[#F2F7FF]">
                  {seatLookupPool.length} Seated
                </span>
              </div>
              <div className="relative">
                <Search className="w-4 h-4 text-[#9FB3C8] absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
                <input
                  type="text"
                  value={findMySeatQuery}
                  onChange={(e) => setFindMySeatQuery(e.target.value)}
                  placeholder="Name Or Seat Code"
                  aria-label="Find My Seat Instant Lookup"
                  className="w-full pl-9 pr-3 py-2.5 bg-[#0D192E] border border-[#445E77] rounded-xl text-sm text-[#F2F7FF] placeholder-[#9FB3C8] focus:border-[#1054AE] focus:outline-none"
                />
              </div>
              {findMySeatQuery.trim() && findMySeatMatches.length === 0 && (
                <p className="text-xs text-[#9FB3C8] text-center py-1">No Seat Assignment Found For &ldquo;{findMySeatQuery.trim()}&rdquo;</p>
              )}
              {findMySeatMatches.length > 0 && (
                <div className="space-y-1.5">
                  {findMySeatMatches.slice(0, 6).map((m, idx) => (
                    <div
                      key={`${m.player_id || m.player_name}-${idx}`}
                      className="rounded-xl bg-[#0D192E] border border-[#1054AE] px-3 py-2 flex items-center justify-between gap-2 flex-wrap"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-extrabold text-[#FFFFFF] truncate">{m.player_name}</p>
                        <p className="text-[11px] font-semibold text-[#A9BDD1]">{m.zone_name}</p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="px-2.5 py-1 rounded-lg bg-[#0D192E] border border-[#445E77] text-xs font-extrabold text-[#F2F7FF] tabular-nums">
                          Table {m.table_number || 'TBD'} · Seat {m.seat_number || 'TBD'}
                        </span>
                        {m.chip_count > 0 && (
                          <span className="text-xs font-bold text-[#A9BDD1] tabular-nums">
                            {m.chip_count.toLocaleString()} Chips
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Wave 5: Fast-Track Pre-Registration & Digital Media Waiver QR Generator */}
        {!isCompleted && (
          <div className="px-4 mt-3">
            <div
              data-testid="public-fast-track-prereg-card"
              className="bg-[#0A1829] border border-[#2A4560] rounded-2xl p-4 space-y-3"
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div>
                  <h2 className="text-sm font-extrabold text-[#FFFFFF]">Fast-Track Pre-Registration &amp; Digital Media Waiver</h2>
                  <p className="text-xs text-[#9FB3C8]">
                    Generate Your 5-Second Cage Express QR Code And Sign The Digital Media Waiver Before Arrival.
                  </p>
                </div>
                <span className="px-2.5 py-0.5 rounded-full bg-[#0D192E] border border-[#1054AE] text-[10px] font-extrabold text-[#F2F7FF]">
                  TDA-2026-V1
                </span>
              </div>
              <form onSubmit={handleGenerateFastTrackPreReg} className="space-y-2.5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={preRegName}
                    onChange={(e) => setPreRegName(e.target.value)}
                    placeholder="Player Full Name"
                    aria-label="Pre-Registration Player Name"
                    className="w-full px-3 py-2 bg-[#0D192E] border border-[#445E77] rounded-xl text-sm text-[#F2F7FF] placeholder-[#9FB3C8] focus:border-[#1054AE] focus:outline-none"
                  />
                  <input
                    type="text"
                    value={preRegFlight}
                    onChange={(e) => setPreRegFlight(e.target.value)}
                    placeholder="Flight Label (e.g., Flight A)"
                    aria-label="Pre-Registration Flight Label"
                    className="w-full px-3 py-2 bg-[#0D192E] border border-[#445E77] rounded-xl text-sm text-[#F2F7FF] placeholder-[#9FB3C8] focus:border-[#1054AE] focus:outline-none"
                  />
                </div>
                <label className="flex items-start gap-2 text-xs text-[#BDD0E2] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={preRegWaiver}
                    onChange={(e) => setPreRegWaiver(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>I Accept The Official Tournament Rules &amp; Digital Media Release Waiver (TDA-2026-V1).</span>
                </label>
                <SatinButton
                  variant="primary"
                  size="sm"
                  type="submit"
                  data-testid="public-generate-prereg-qr-btn"
                  className="w-full min-h-[44px] sm:min-h-[40px] rounded-xl text-xs font-extrabold text-[#FFFFFF]"
                >
                  Generate Fast-Track Pre-Reg QR
                </SatinButton>
              </form>
              {preRegToken && (
                <div
                  data-testid="public-prereg-qr-result"
                  className="rounded-xl bg-[#0D192E] border border-[#1054AE] p-3.5 flex flex-col sm:flex-row items-center gap-4"
                >
                  {preRegQrSymbol && (
                    <svg
                      aria-label="Fast-Track Pre-Registration QR Code"
                      width={124}
                      height={124}
                      viewBox={`-4 -4 ${preRegQrSymbol.width} ${preRegQrSymbol.width}`}
                      shapeRendering="crispEdges"
                      className="rounded-lg shrink-0"
                    >
                      <rect x="-4" y="-4" width={preRegQrSymbol.width} height={preRegQrSymbol.width} fill="#FFFFFF" />
                      <path d={preRegQrSymbol.path} fill="#040D18" />
                    </svg>
                  )}
                  <div className="space-y-1 text-center sm:text-left min-w-0">
                    <p className="text-xs font-extrabold uppercase tracking-wider text-[#A9BDD1]">
                      Fast-Track Check-In Token
                    </p>
                    <p className="text-base font-mono font-black text-[#FFFFFF]">{preRegToken.token_code}</p>
                    <p className="text-xs font-semibold text-[#F2F7FF]">
                      {preRegToken.player_name} · {preRegToken.flight_label} · {formatTournamentCurrency(preRegToken.buyin_amount, publicCurrency)}
                    </p>
                    <span className="inline-block px-2.5 py-0.5 rounded-full bg-[#0D192E] border border-[#1054AE] text-[10px] font-extrabold text-[#F2F7FF]">
                      {preRegToken.cage_fast_track_ready ? 'Cage Fast-Track Ready' : 'Waiver Pending'}
                    </span>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Wave 5: Live Break Chip Counts Panel (With Dealer-Verified Badges) */}
        {!isCompleted && breakChipReconcile.top_stacks.length > 0 && (
          <div className="px-4 mt-3">
            <div
              data-testid="public-live-break-chip-counts"
              className="bg-[#0A1829] border border-[#2A4560] rounded-2xl overflow-hidden"
            >
              <div className="px-4 py-3 border-b border-[#2A4560] flex items-center justify-between gap-2 flex-wrap">
                <div>
                  <h2 className="text-sm font-extrabold text-[#FFFFFF]">Live Break Chip Counts</h2>
                  <p className="text-xs text-[#9FB3C8]">
                    {breakChipReconcile.verified_count} Dealer-Verified · {breakChipReconcile.pending_count} Pending Confirm
                  </p>
                </div>
                <span className="px-2.5 py-0.5 rounded-full bg-[#0D192E] border border-[#1054AE] text-[10px] font-extrabold text-[#F2F7FF]">
                  Dealer-Verified
                </span>
              </div>
              <div className="divide-y divide-[#2A4560]">
                {breakChipReconcile.top_stacks.slice(0, 10).map((row, idx) => (
                  <div key={`${row.player_id || row.player_name}-${idx}`} className="px-4 py-2.5 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-xs font-extrabold text-[#A9BDD1] w-5">#{idx + 1}</span>
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-[#F2F7FF] truncate">{row.player_name}</p>
                        {row.table_number > 0 && (
                          <p className="text-[10px] text-[#9FB3C8]">Table {row.table_number}</p>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="px-2 py-0.5 rounded bg-[#0D192E] border border-[#1054AE] text-[10px] font-extrabold text-[#F2F7FF]">
                        {row.badge}
                      </span>
                      <span className="text-xs font-extrabold text-[#FFFFFF] tabular-nums">
                        {Number(row.chip_count || 0).toLocaleString()}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Live Digital Day 2 / Redraw Seat Card Lookup */}
        {!isCompleted && livePlayersSorted.length > 0 && (
          <div className="px-4 mt-3">
            <div className="bg-[#0A1829] border border-[#1054AE]/60 rounded-2xl p-4 space-y-3" data-testid="digital-seat-card-lookup">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div>
                  <h2 className="text-sm font-bold text-[#FFFFFF]">
                    {publicLang === 'es' ? tr('Seat Card Lookup') : 'Digital Day 2 & Redraw Seat Card'}
                  </h2>
                  <p className="text-xs text-[#9FB3C8]">
                    {publicLang === 'es' ? tr('Find Your Seat') : 'Search Your Name To View Your Table, Seat, Stack & Resume Level'}
                  </p>
                </div>
                {publicFlightLabel && (
                  <span className="px-2.5 py-0.5 rounded-full bg-[#0C55C0]/30 border border-[#1054AE] text-[#F2F7FF] text-xs font-bold">
                    {publicFlightLabel}
                  </span>
                )}
              </div>
              <div className="relative">
                <Search className="w-4 h-4 text-[#9FB3C8] absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
                <input
                  type="text"
                  value={seatCardQuery}
                  onChange={(e) => setSeatCardQuery(e.target.value)}
                  placeholder="Enter Player Name For Digital Seat Card..."
                  aria-label="Digital Day 2 Or Redraw Seat Card Search"
                  className="w-full pl-9 pr-3 py-2.5 bg-[#0D192E] border border-[#445E77] rounded-xl text-sm text-[#F2F7FF] placeholder-[#9FB3C8] focus:border-[#1054AE] focus:outline-none"
                />
              </div>
              {trimmedSeatCardQuery && seatCardMatches.length === 0 && (
                <p className="text-xs text-[#9FB3C8] text-center py-2">No Active Or Bagged Entry Matched &ldquo;{seatCardQuery.trim()}&rdquo;</p>
              )}
              {seatCardMatches.length > 0 && (
                <div className="space-y-2.5">
                  {seatCardMatches.map((entry, idx) => {
                    const chipsVal = Number(entry.current_chips) || 0;
                    const bbVal = currentBigBlind > 0 && chipsVal > 0 ? Math.round(chipsVal / currentBigBlind) : null;
                    const isBagged = entry.status === 'bagged';
                    const entryFlight = entry.flight_label || entry.metadata?.flight_label || publicFlightLabel || (t.is_multi_day ? `Day ${t.current_day || 2}` : 'Main Event');
                    return (
                      <div
                        key={entry.id || idx}
                        data-testid="digital-seat-card"
                        className="rounded-xl bg-[#0D192E] border-2 border-[#1054AE] p-4 space-y-3"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-[11px] font-bold uppercase tracking-wider text-[#9FB3C8]">
                              {isBagged ? 'Bagged Day 2 Seat Card' : 'Live Tournament Seat Card'}
                            </p>
                            <p className="text-lg font-extrabold text-[#FFFFFF] truncate">{getName(entry)}</p>
                          </div>
                          <span className="px-2.5 py-1 rounded-full bg-[#1054AE]/25 border border-[#1054AE] text-[#F2F7FF] text-xs font-bold flex-shrink-0">
                            {isBagged ? 'Bagged' : 'Active'}
                          </span>
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                          <div className="bg-[#0A1829] border border-[#1E3A5F] rounded-lg p-2.5 text-center">
                            <p className="text-[10px] uppercase tracking-wider text-[#9FB3C8] font-bold">{tr('Table')}</p>
                            <p className="text-xl font-black text-[#FFFFFF] tabular-nums">
                              {entry.table_number != null ? entry.table_number : 'TBD'}
                            </p>
                          </div>
                          <div className="bg-[#0A1829] border border-[#1E3A5F] rounded-lg p-2.5 text-center">
                            <p className="text-[10px] uppercase tracking-wider text-[#9FB3C8] font-bold">{tr('Seat')}</p>
                            <p className="text-xl font-black text-[#FFFFFF] tabular-nums">
                              {entry.seat_number != null ? entry.seat_number : 'TBD'}
                            </p>
                          </div>
                          <div className="bg-[#0A1829] border border-[#1E3A5F] rounded-lg p-2.5 text-center">
                            <p className="text-[10px] uppercase tracking-wider text-[#9FB3C8] font-bold">
                              {isBagged ? 'Bagged Chips' : 'Chip Stack'}
                            </p>
                            <p className="text-base font-extrabold text-[#F2F7FF] tabular-nums">
                              {chipsVal > 0 ? chipsVal.toLocaleString() : '--'}
                            </p>
                            {bbVal != null && (
                              <p className="text-[10px] font-bold text-[#A9BDD1]">{bbVal} BB</p>
                            )}
                          </div>
                          <div className="bg-[#0A1829] border border-[#1E3A5F] rounded-lg p-2.5 text-center">
                            <p className="text-[10px] uppercase tracking-wider text-[#9FB3C8] font-bold">Flight / Level</p>
                            <p className="text-xs font-extrabold text-[#F2F7FF] truncate">{entryFlight}</p>
                            <p className="text-[11px] font-bold text-[#A9BDD1]">{resumeLevelLabel}</p>
                          </div>
                        </div>
                        {t.resume_time && (
                          <p className="text-[11px] text-[#A9BDD1] text-center">
                            Resume Time: {new Date(t.resume_time).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Wave 4: Live Feature-Table Updates / Tagged Moments Feed */}
        {(featureMoments.length > 0 || isLive) && (
          <div className="px-4 mt-3">
            <div
              data-testid="public-feature-moments-feed"
              className="bg-[#0A1829] border border-[#1E3A5F] rounded-2xl p-4 space-y-2.5"
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-extrabold text-[#FFFFFF]">{tr('Live Updates')}</h2>
                <span className="px-2.5 py-0.5 rounded-full bg-[#0D192E] border border-[#445E77] text-[11px] font-bold text-[#A9BDD1]">
                  {featureMoments.length} {featureMoments.length === 1 ? 'Moment' : 'Moments'}
                </span>
              </div>
              {featureMoments.length === 0 ? (
                <p className="text-xs text-[#9FB3C8]">
                  Live Feature-Table Moments (All-In, Double-Up, Knockout, Mystery Pull) Appear Here When Tournament Staff Publish Them.
                </p>
              ) : (
                <div className="space-y-1.5 max-h-56 overflow-y-auto">
                  {[...featureMoments].reverse().slice(0, 10).map((m, idx) => {
                    const stampVal = m?.created_at || m?.tagged_at || null;
                    return (
                      <div
                        key={m?.id || `${stampVal || idx}-${idx}`}
                        className="rounded-xl bg-[#0D192E] border border-[#1E3A5F] px-3 py-2 flex items-center justify-between gap-2 flex-wrap"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="px-2 py-0.5 rounded bg-[#0C55C0] text-[10px] font-extrabold uppercase text-[#FFFFFF] shrink-0">
                            {m?.label || String(m?.moment_type || 'Update').replace(/_/g, ' ')}
                          </span>
                          <span className="text-xs font-semibold text-[#F2F7FF] truncate">
                            {m?.summary
                              || `${m?.table_number ? `${tr('Table')} ${m.table_number}` : 'Feature'}${m?.seat_number ? ` · ${tr('Seat')} ${m.seat_number}` : ''}${m?.player_name ? ` · ${m.player_name}` : ''}${m?.note ? ` · ${m.note}` : ''}`}
                          </span>
                        </div>
                        {stampVal && (
                          <span className="text-[11px] font-mono text-[#9FB3C8] shrink-0">
                            {new Date(stampVal).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Wave 4: Post-Bust Cash Waitlist & Express Re-Entry Card */}
        {!isCompleted && (
          <div className="px-4 mt-3">
            <div
              data-testid="public-bust-to-cash-card"
              className="bg-[#0A1829] border border-[#1054AE]/60 rounded-2xl p-4 space-y-3"
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div>
                  <h2 className="text-sm font-extrabold text-[#FFFFFF]">
                    {tr('Join Cash Waitlist')} &amp; {tr('Express Re-Entry')}
                  </h2>
                  <p className="text-xs text-[#9FB3C8]">
                    Eliminated Or Looking For Live Action? Re-Enter Instantly While Late Reg Is Open Or Jump Onto Live Cash Waitlists.
                  </p>
                </div>
                {bustConversionOffer.reentry_eligible && (
                  <span className="px-2.5 py-1 rounded-full bg-[#1054AE]/25 border border-[#1054AE] text-[11px] font-extrabold text-[#F2F7FF]">
                    {tr('Express Re-Entry')}: {formatTournamentCurrency(bustConversionOffer.reentry_total_cost, publicCurrency)}
                  </span>
                )}
              </div>

              {bustConversionOffer.recommended_cash_games.length > 0 ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {bustConversionOffer.recommended_cash_games.map((g, idx) => (
                    <div
                      key={g.game_id || `${g.game_type}-${g.stakes}-${idx}`}
                      className="rounded-xl bg-[#0D192E] border border-[#1E3A5F] px-3 py-2 flex items-center justify-between gap-2"
                    >
                      <div>
                        <p className="text-xs font-extrabold text-[#F2F7FF]">
                          {String(g.game_type).toUpperCase()} {g.stakes}
                        </p>
                        <p className="text-[11px] text-[#A9BDD1]">
                          {g.instant_seat_available
                            ? `${g.open_seats} Open Seat${g.open_seats === 1 ? '' : 's'} Now`
                            : `${g.waitlist_count} Waiting (~${g.estimated_wait_minutes}m)`}
                        </p>
                      </div>
                      <span className="px-2 py-0.5 rounded bg-[#0D192E] border border-[#445E77] text-[10px] font-bold text-[#F2F7FF]">
                        {g.instant_seat_available ? 'Open Seat' : 'Waitlist'}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-[#A9BDD1]">
                  Open The Live Room Lobby To View Active Cash Games, Stakes, And Instant Mobile Waitlist Check-In.
                </p>
              )}

              <div className="flex items-center gap-2 flex-wrap">
                <a
                  href={`/commander/lobby${t.venue_id ? `?venue=${encodeURIComponent(String(t.venue_id))}` : ''}`}
                  data-testid="public-join-cash-waitlist-link"
                  className="inline-flex items-center justify-center min-h-[40px] px-4 py-2 rounded-xl bg-[#0C55C0] border border-[#1054AE] text-xs font-extrabold text-[#FFFFFF] hover:bg-[#1054AE]"
                >
                  {tr('Join Cash Waitlist')}
                </a>
                {bustConversionOffer.reentry_eligible && bustConversionOffer.express_reentry_code && (
                  <span
                    data-testid="public-express-reentry-badge"
                    className="inline-flex items-center min-h-[40px] px-3.5 py-2 rounded-xl bg-[#0D192E] border border-[#445E77] text-xs font-bold text-[#F2F7FF]"
                  >
                    {tr('Express Re-Entry')} Code: {bustConversionOffer.express_reentry_code}
                  </span>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Wave 4: Verified Player Tournament Career Stats Lookup */}
        {entries.length > 0 && (
          <div className="px-4 mt-3">
            <div
              data-testid="public-career-stats-lookup"
              className="bg-[#0A1829] border border-[#2A4560] rounded-2xl p-4 space-y-3"
            >
              <div>
                <h2 className="text-sm font-extrabold text-[#FFFFFF]">Verified Player Tournament Career Stats</h2>
                <p className="text-xs text-[#9FB3C8]">
                  Select Any Registered Player To View Verified Room Tournament Cashes, Wins, ITM %, And Earnings.
                </p>
              </div>
              <div className="relative">
                <Search className="w-4 h-4 text-[#9FB3C8] absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
                <input
                  type="text"
                  value={careerQuery}
                  onChange={(e) => setCareerQuery(e.target.value)}
                  placeholder="Search Player Name For Verified Career Stats..."
                  aria-label="Search Player Name For Verified Career Stats"
                  className="w-full pl-9 pr-3 py-2.5 bg-[#0D192E] border border-[#445E77] rounded-xl text-sm text-[#F2F7FF] placeholder-[#9FB3C8] focus:border-[#1054AE] focus:outline-none"
                />
              </div>
              {careerMatches.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {careerMatches.map((entry, idx) => {
                    const isSelected = selectedCareerEntry && (selectedCareerEntry.id || selectedCareerEntry.player_name) === (entry.id || entry.player_name);
                    return (
                      <SatinButton
                        key={entry.id || idx}
                        variant={isSelected ? 'primary' : 'secondary'}
                        size="sm"
                        type="button"
                        pressed={Boolean(isSelected)}
                        onClick={() => loadPlayerCareerStats(entry)}
                        className="min-h-[44px] sm:min-h-[36px] px-3 text-xs font-bold"
                      >
                        {getName(entry)}
                      </SatinButton>
                    );
                  })}
                </div>
              )}
              {careerLoading && (
                <div className="py-3 flex items-center justify-center gap-2 text-xs text-[#A9BDD1]">
                  <Loader2 className="w-4 h-4 animate-spin" /> Loading Verified Career Stats...
                </div>
              )}
              {!careerLoading && selectedCareerEntry && careerStats && (
                <div
                  data-testid="public-career-stats-card"
                  className="rounded-xl bg-[#0D192E] border border-[#1054AE] p-3.5 space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-extrabold text-[#FFFFFF]">{getName(selectedCareerEntry)}</span>
                    <span className="px-2 py-0.5 rounded-full bg-[#1054AE]/25 border border-[#1054AE] text-[10px] font-extrabold text-[#F2F7FF]">
                      Single-Event Public Summary
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
                    <div className="rounded-lg bg-[#0A1829] border border-[#1E3A5F] p-2">
                      <p className="text-[10px] uppercase font-bold text-[#9FB3C8]">Total Cashes</p>
                      <p className="text-base font-black text-[#F2F7FF] tabular-nums">{careerStats.total_cashes}</p>
                    </div>
                    <div className="rounded-lg bg-[#0A1829] border border-[#1E3A5F] p-2">
                      <p className="text-[10px] uppercase font-bold text-[#9FB3C8]">Total Wins</p>
                      <p className="text-base font-black text-[#F2F7FF] tabular-nums">{careerStats.total_wins}</p>
                    </div>
                    <div className="rounded-lg bg-[#0A1829] border border-[#1E3A5F] p-2">
                      <p className="text-[10px] uppercase font-bold text-[#9FB3C8]">ITM %</p>
                      <p className="text-base font-black text-[#F2F7FF] tabular-nums">{careerStats.itm_pct}%</p>
                    </div>
                    <div className="rounded-lg bg-[#0A1829] border border-[#1E3A5F] p-2">
                      <p className="text-[10px] uppercase font-bold text-[#9FB3C8]">Total Earnings</p>
                      <p className="text-base font-black text-[#F2F7FF] tabular-nums">
                        {formatTournamentCurrency(careerStats.total_earnings, publicCurrency)}
                      </p>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Wave 6: Live Late-Reg Seat-Availability & Wait-Time Meter */}
        <div className="px-4 mt-3">
          <div
            data-testid="public-seat-availability-meter"
            className="bg-[#0A1829] border border-[#1054AE]/60 rounded-2xl p-4 space-y-2.5"
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div>
                <h2 className="text-sm font-extrabold text-[#FFFFFF]">
                  Live Seat Availability &amp; Alternate Wait Meter
                </h2>
                <p className="text-xs text-[#9FB3C8]">
                  Real-Time Capacity And Estimated Alternate Seating Time.
                </p>
              </div>
              <span className="px-2.5 py-1 rounded-full bg-[#0D192E] border border-[#1054AE] text-xs font-extrabold text-[#F2F7FF]">
                {seatAvailabilityMeter.label}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-xl bg-[#0D192E] border border-[#1E3A5F] p-2.5">
                <p className="text-[10px] font-bold uppercase text-[#9FB3C8]">Open Seats</p>
                <p className="text-lg font-black text-[#FFFFFF] tabular-nums">
                  {seatAvailabilityMeter.open_seats_now}
                </p>
              </div>
              <div className="rounded-xl bg-[#0D192E] border border-[#1E3A5F] p-2.5">
                <p className="text-[10px] font-bold uppercase text-[#9FB3C8]">Alternates</p>
                <p className="text-lg font-black text-[#F2F7FF] tabular-nums">
                  {seatAvailabilityMeter.alternates_waiting}
                </p>
              </div>
              <div className="rounded-xl bg-[#0D192E] border border-[#1E3A5F] p-2.5">
                <p className="text-[10px] font-bold uppercase text-[#9FB3C8]">Est. Wait</p>
                <p className="text-lg font-black text-[#F2F7FF] tabular-nums">
                  {seatAvailabilityMeter.est_wait_minutes === 0 ? 'Immediate' : `~${seatAvailabilityMeter.est_wait_minutes}m`}
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Wave 5: Self-Service Annual Win/Loss Statement CSV Download */}
        <div className="px-4 mt-3">
          <div
            data-testid="public-annual-win-loss-card"
            className="bg-[#0A1829] border border-[#2A4560] rounded-2xl p-4 space-y-3"
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div>
                <h2 className="text-sm font-extrabold text-[#FFFFFF]">Event Win/Loss Summary CSV</h2>
                <p className="text-xs text-[#9FB3C8]">
                  Single-Event Public Buy-In &amp; Payout Summary Filtered By Selected Tax Year.
                </p>
              </div>
              <span className="px-2.5 py-0.5 rounded-full bg-[#0D192E] border border-[#445E77] text-[10px] font-bold text-[#F2F7FF]">
                Tax Year {winLossTaxYear}
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="text"
                value={winLossPlayerName}
                onChange={(e) => setWinLossPlayerName(e.target.value)}
                placeholder="Player Name For Statement"
                aria-label="Annual Win Loss Player Name"
                className="sm:col-span-2 w-full px-3 py-2 bg-[#0D192E] border border-[#445E77] rounded-xl text-sm text-[#F2F7FF] placeholder-[#9FB3C8] focus:border-[#1054AE] focus:outline-none"
              />
              <input
                type="number"
                min="2020"
                max="2035"
                value={winLossTaxYear}
                onChange={(e) => setWinLossTaxYear(e.target.value)}
                aria-label="Annual Win Loss Tax Year"
                className="w-full px-3 py-2 bg-[#0D192E] border border-[#445E77] rounded-xl text-sm text-[#F2F7FF] focus:border-[#1054AE] focus:outline-none"
              />
            </div>
            <SatinButton
              variant="secondary"
              size="sm"
              type="button"
              data-testid="public-download-win-loss-csv-btn"
              onClick={handleDownloadAnnualWinLossCsv}
              className="w-full min-h-[44px] sm:min-h-[40px] rounded-xl text-xs font-extrabold text-[#F2F7FF]"
            >
              Download Annual Win/Loss CSV
            </SatinButton>
          </div>
        </div>

        {/* Wave 8: Live Media Updates Feed, Digital Wallet Pass & Shareable Finisher Card */}
        <div className="px-4 mt-3 space-y-3">
          {/* 2. Digital Seat & Day-2 Wallet Pass */}
          <div
            data-testid="public-wallet-pass-card"
            className="bg-[#0A1829] border border-[#1054AE]/60 rounded-2xl p-4 space-y-3"
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div>
                <h2 className="text-sm font-extrabold text-[#FFFFFF]">Digital Seat &amp; Day-2 Wallet Pass</h2>
                <p className="text-xs text-[#9FB3C8]">
                  Apple Wallet &amp; Google Wallet Compatible Pass With Live Push Seat Updates.
                </p>
              </div>
              <span className="px-2.5 py-0.5 rounded-full bg-[#0D192E] border border-[#1054AE] text-[10px] font-mono font-extrabold text-[#F2F7FF]">
                {walletPassPayload.serial_number}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-xl bg-[#0D192E] border border-[#1E3A5F] p-2.5">
                <p className="text-[10px] font-bold uppercase text-[#9FB3C8]">Player</p>
                <p className="text-xs font-extrabold text-[#FFFFFF] truncate">{walletPassPayload.player_name}</p>
              </div>
              <div className="rounded-xl bg-[#0D192E] border border-[#1E3A5F] p-2.5">
                <p className="text-[10px] font-bold uppercase text-[#9FB3C8]">Assignment</p>
                <p className="text-xs font-extrabold text-[#F2F7FF] truncate">{walletPassPayload.table_seat_label}</p>
              </div>
              <div className="rounded-xl bg-[#0D192E] border border-[#1E3A5F] p-2.5">
                <p className="text-[10px] font-bold uppercase text-[#9FB3C8]">Chips</p>
                <p className="text-xs font-extrabold text-[#F2F7FF] tabular-nums">{walletPassPayload.chip_count_label}</p>
              </div>
            </div>
              <SatinButton
                variant="primary"
                size="sm"
                type="button"
                data-testid="public-wallet-pass-download-btn"
                onClick={handleOpenSeatPassModal}
                className="w-full min-h-[44px] sm:min-h-[40px] rounded-xl text-xs font-extrabold text-[#FFFFFF] inline-flex items-center justify-center gap-1.5"
              >
                <QrCode className="w-4 h-4" aria-hidden="true" />
                Open Scannable Digital Seat Pass
              </SatinButton>
          </div>

          {/* 3. Shareable Winner / Cash Finisher Card */}
          {finisherCard && <div
            data-testid="public-finisher-card"
            className="bg-[#0A1829] border border-[#1054AE]/60 rounded-2xl p-4 space-y-3"
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div>
                <h2 className="text-sm font-extrabold text-[#FFFFFF]">Shareable Winner / Cash Finisher Card</h2>
                <p className="text-xs text-[#9FB3C8]">Verified Official Result Badge Ready For Instant Social Sharing.</p>
              </div>
              <span className="px-2.5 py-0.5 rounded-full bg-[#0C55C0] text-[10px] font-extrabold uppercase tracking-wider text-[#FFFFFF]">
                {finisherCard.badge}
              </span>
            </div>
            <div className="rounded-xl bg-[#0D192E] border border-[#1E3A5F] p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div>
                  <p className="text-base font-black text-[#FFFFFF]">{finisherCard.player_name}</p>
                  <p className="text-xs font-semibold text-[#A9BDD1]">
                    {finisherCard.place_ordinal} Of {finisherCard.total_entries} · {finisherCard.event_name}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-lg font-black text-[#F2F7FF] tabular-nums">{finisherCard.payout_formatted}</p>
                  <p className="text-[10px] font-mono font-bold text-[#9FB3C8]">{finisherCard.verification_code}</p>
                </div>
              </div>
            </div>
            {brandedWinnerShareCard?.svg_data_uri && (
              <div
                data-testid="public-branded-winner-social-card"
                className="rounded-xl overflow-hidden border border-[#1E3A5F] bg-[#040D18]"
              >
                <img
                  src={brandedWinnerShareCard.svg_data_uri}
                  alt={`${brandedWinnerShareCard.badge_title} Social Card For ${brandedWinnerShareCard.player_name}`}
                  className="w-full h-auto block"
                />
              </div>
            )}
            <SatinButton
              variant="primary"
              size="sm"
              type="button"
              data-testid="public-finisher-copy-btn"
              onClick={handleCopyFinisherShare}
              className="w-full min-h-[44px] sm:min-h-[40px] rounded-xl text-xs font-extrabold text-[#FFFFFF]"
            >
              {finisherCopied ? 'Share Text Copied!' : 'Copy Share Text'}
            </SatinButton>
          </div>}
        </div>

        {/* Wave 6: 1-Tap Post-Event Player Satisfaction Pulse */}
        <div className="px-4 mt-3">
          <div
            data-testid="public-satisfaction-pulse-card"
            className="bg-[#0A1829] border border-[#1054AE]/60 rounded-2xl p-4 space-y-3"
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div>
                <h2 className="text-sm font-extrabold text-[#FFFFFF]">
                  1-Tap Player Satisfaction Pulse
                </h2>
                <p className="text-xs text-[#9FB3C8]">
                  Rate Structure, Dealers, And Room Experience To Improve Future Events.
                </p>
              </div>
              {satisfactionSummary.response_count > 0 && (
                <span
                  data-testid="public-satisfaction-summary-badge"
                  className="px-2.5 py-1 rounded-full bg-[#0D192E] border border-[#1054AE] text-xs font-extrabold text-[#F2F7FF] tabular-nums"
                >
                  Avg {satisfactionSummary.avg_overall} / 5 · NPS {satisfactionSummary.nps_score} ({satisfactionSummary.response_count})
                </span>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              {[
                { key: 'structure', label: 'Structure', value: pulseStructure, setValue: setPulseStructure },
                { key: 'dealers', label: 'Dealers', value: pulseDealers, setValue: setPulseDealers },
                { key: 'room', label: 'Room', value: pulseRoom, setValue: setPulseRoom },
              ].map((cat) => (
                <div key={cat.key} className="rounded-xl bg-[#0D192E] border border-[#1E3A5F] p-2.5 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-[#F2F7FF]">{cat.label}</span>
                    <span className="text-xs font-extrabold text-[#A9BDD1] tabular-nums">{cat.value}/5</span>
                  </div>
                  <div className="flex items-center gap-1">
                    {[1, 2, 3, 4, 5].map((star) => {
                      const active = star <= cat.value;
                      return (
                        <SatinButton
                          key={star}
                          variant={active ? 'primary' : 'secondary'}
                          size="sm"
                          data-testid={`pulse-${cat.key}-star-${star}`}
                          aria-label={`Rate ${cat.label} ${star} Out Of 5`}
                          onClick={() => { cat.setValue(star); setPulseSubmitted(false); }}
                          className="min-h-[44px] sm:min-h-[34px]"
                          style={{ flex: 1, padding: '4px 6px', fontSize: 12, fontWeight: 900 }}
                        >
                          {star}★
                        </SatinButton>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
            <SatinButton
              variant="primary"
              size="sm"
              type="button"
              data-testid="public-satisfaction-submit-btn"
              onClick={handleSubmitSatisfactionPulse}
              className="w-full min-h-[44px] sm:min-h-[40px] rounded-xl text-xs font-extrabold text-[#FFFFFF]"
            >
              {pulseSubmitted ? 'Rating Recorded · Tap To Submit Another' : 'Submit 1-Tap Rating'}
            </SatinButton>
          </div>
        </div>

        {/* Chip Count Playback (2026-12-08): every recorded stack change, replayable. */}
        <div className="px-4 mt-3">
          <ChipPlaybackChart tournamentId={id} refreshKey={playbackRefresh} />
        </div>

        {/* Info cards */}
        <div className="px-4 mt-4 space-y-2">
          {t.starting_chips && (() => {
            const firstPlay = blindStructure.find(l => l && !l.is_break);
            const firstBb = Number(firstPlay?.big_blind) || 0;
            const startBb = firstBb > 0 ? Math.round(Number(t.starting_chips) / firstBb) : 0;
            return (
              <div className="flex items-center justify-between px-4 py-3 bg-[#0A1829] border border-[#445E77] rounded-xl">
                <span className="text-sm text-[#BDD0E2]">Starting Chips</span>
                <span className="text-sm font-bold text-white">
                  {Number(t.starting_chips).toLocaleString()}
                  {startBb > 0 ? <span className="text-[#F2F7FF] ml-1.5">({startBb} BB)</span> : null}
                </span>
              </div>
            );
          })()}
          {t.tournament_type && (
            <div className="flex items-center justify-between px-4 py-3 bg-[#0A1829] border border-[#445E77] rounded-xl">
              <span className="text-sm text-[#BDD0E2]">Format</span>
              <span className="text-sm font-bold text-white capitalize">{t.tournament_type}</span>
            </div>
          )}
          {t.late_registration_levels > 0 && (
            <div className="flex items-center justify-between px-4 py-3 bg-[#0A1829] border border-[#445E77] rounded-xl">
              <span className="text-sm text-[#BDD0E2]">Late Reg</span>
              <span className="text-sm font-bold text-white">Through Level {t.late_registration_levels}</span>
            </div>
          )}
          {t.guaranteed_pool > 0 && (
            <div className="flex items-center justify-between px-4 py-3 bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-xl">
              <span className="text-sm text-[#F2F7FF]">Guaranteed</span>
              <span className="text-sm font-bold text-[#F2F7FF]">${Number(t.guaranteed_pool).toLocaleString()}</span>
            </div>
          )}
        </div>

        {/* Blind Structure (collapsible) */}
        {blindStructure.length > 0 && (
          <div className="px-4 mt-4">
            <SatinButton variant="secondary" type="button" onClick={() => setShowStructure(!showStructure)}
              className="w-full flex items-center justify-between px-4 py-3 border border-[#445E77] rounded-xl">
              <span className="text-sm font-semibold text-white">{tr('Blind Structure')} ({blindStructure.filter(l => !l.is_break).length} Levels)</span>
              {showStructure ? <ChevronUp className="w-4 h-4 text-[#BDD0E2]" /> : <ChevronDown className="w-4 h-4 text-[#BDD0E2]" />}
            </SatinButton>
            {showStructure && (
              <div className="mt-1 bg-[#0A1829] border border-[#445E77] rounded-xl overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-[#445E77] text-[#BDD0E2]">
                      <th className="px-3 py-2 text-left">Lvl</th>
                      <th className="px-3 py-2 text-right">SB</th>
                      <th className="px-3 py-2 text-right">BB</th>
                      <th className="px-3 py-2 text-right">Ante</th>
                      <th className="px-3 py-2 text-right">Min</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(() => {
                      let displayNum = 0;
                      return blindStructure.map((level, i) => {
                        const isBreakLvl = level.is_break;
                        if (!isBreakLvl) displayNum++;
                        const isCurrent = !isBreakLvl && !clock?.is_break && clock?.current_level === displayNum;
                        return (
                          <tr key={i} className={`border-b border-[#445E77]/50 ${
                            isCurrent ? 'bg-[#0C55C0]/15 text-[#F2F7FF]' :
                            isBreakLvl ? 'bg-[#1054AE]/5 text-[#F2F7FF]' : 'text-white'
                          }`}>
                            <td className="px-3 py-2 font-medium">
                              {isBreakLvl ? (level.label || 'Break') : displayNum}{isCurrent ? ' *' : ''}
                            </td>
                            <td className="px-3 py-2 text-right">{isBreakLvl ? '-' : level.small_blind?.toLocaleString()}</td>
                            <td className="px-3 py-2 text-right">{isBreakLvl ? '-' : level.big_blind?.toLocaleString()}</td>
                            <td className="px-3 py-2 text-right">
                              {isBreakLvl
                                ? '-'
                                : (level.ante > 0
                                  ? (Number(level.ante) === Number(level.big_blind)
                                    ? `BBA ${level.ante.toLocaleString()}`
                                    : level.ante.toLocaleString())
                                  : '-')}
                            </td>
                            <td className="px-3 py-2 text-right">{(level.duration ?? level.duration_minutes) || 20}</td>
                          </tr>
                        );
                      });
                    })()}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* Payouts (collapsible - reads BOTH p.pct and p.percentage) */}
        {payoutStructure.length > 0 && (
          <div id="payouts" className="scroll-mt-24 px-4 mt-3">
            <SatinButton variant="secondary" type="button" onClick={() => setShowPayouts(!showPayouts)}
              className="w-full flex items-center justify-between px-4 py-3 border border-[#445E77] rounded-xl">
              <span className="text-sm font-semibold text-white">{tr('Payouts')} ({payoutStructure.length} {payoutStructure.length === 1 ? 'Place' : 'Places'})</span>
              {showPayouts ? <ChevronUp className="w-4 h-4 text-[#BDD0E2]" /> : <ChevronDown className="w-4 h-4 text-[#BDD0E2]" />}
            </SatinButton>
            {showPayouts && (
              <div className="mt-1 space-y-1">
                {payoutStructure.map((p, i) => {
                  const placeColors = ['#1054AE', '#BDD0E2', '#1054AE'];
                  const color = placeColors[i] || '#BDD0E2';
                  const pct = resolvePublicPayoutPct(p);
                  const amount = computePublicPayoutAmount(p, prizePool);
                  const placeNum = p.position || p.place || i + 1;
                  return (
                    <div key={i} className="flex items-center justify-between px-4 py-2 bg-[#0A1829] border border-[#445E77] rounded-lg">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-bold" style={{ color }}>
                          {ordinal(placeNum)}
                        </span>
                        {p.is_seat && (
                          <span className="text-xs px-2 py-0.5 rounded bg-[#0C55C0]/25 text-[#F2F7FF] font-semibold">Seat</span>
                        )}
                      </div>
                      <div className="text-right">
                        <span className="text-sm font-bold text-white">${amount.toLocaleString()}</span>
                        {pct > 0 && <span className="text-xs text-[#BDD0E2] ml-1.5">({pct}%)</span>}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Live Chip Counts & Table Roster (With BBs, % Of Avg Stack & Next Pay Jump) */}
        {!isCompleted && livePlayersSorted.length > 0 && (
          <div className="px-4 mt-3">
            <SatinButton variant="secondary" type="button" onClick={() => setShowChipCounts(!showChipCounts)}
              className="w-full flex items-center justify-between px-4 py-3 border border-[#445E77] rounded-xl">
              <span className="text-sm font-semibold text-white">
                Live Chip Counts &amp; Table Roster ({livePlayersSorted.length} Players)
              </span>
              {showChipCounts ? <ChevronUp className="w-4 h-4 text-[#BDD0E2]" /> : <ChevronDown className="w-4 h-4 text-[#BDD0E2]" />}
            </SatinButton>
            {showChipCounts && (
              <div className="mt-2 space-y-2.5">
                <div className="flex items-center gap-2 flex-wrap">
                  <div className="flex rounded-xl overflow-hidden border border-[#445E77] bg-[#0D192E]">
                    <SatinButton
                      variant={rosterTab === 'chips' ? 'primary' : 'secondary'}
                      size="sm"
                      type="button"
                      pressed={rosterTab === 'chips'}
                      onClick={() => setRosterTab('chips')}
                      className="px-3 py-1.5 text-xs font-extrabold"
                    >
                      {tr('Chip Counts')}
                    </SatinButton>
                    <SatinButton
                      variant={rosterTab === 'tables' ? 'primary' : 'secondary'}
                      size="sm"
                      type="button"
                      pressed={rosterTab === 'tables'}
                      onClick={() => setRosterTab('tables')}
                      className="px-3 py-1.5 text-xs font-extrabold"
                    >
                      {tr('Table Roster')}
                    </SatinButton>
                  </div>
                  <div className="relative flex-1 min-w-0 w-full sm:w-auto sm:min-w-[200px]">
                    <Search className="w-4 h-4 text-[#A9BDD1] absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={playerQuery}
                      onChange={(e) => setPlayerQuery(e.target.value)}
                      placeholder="Find My Seat Or Stack..."
                      aria-label="Find My Seat Or Stack"
                      className="w-full pl-9 pr-3 py-2 bg-[#0A1829] border border-[#445E77] rounded-xl text-sm text-[#F2F7FF] placeholder-[#A9BDD1] focus:border-[#1054AE] focus:outline-none"
                    />
                  </div>
                </div>
                {filteredPlayers.length === 0 ? (
                  <p className="text-xs text-[#A9BDD1] text-center py-4">No Matching Players Found</p>
                ) : rosterTab === 'tables' ? (
                  <div className="space-y-2.5" data-testid="public-table-roster">
                    {rosterByTable.map(({ tableKey, players }) => (
                      <div key={tableKey} className="bg-[#0A1829] border border-[#445E77] rounded-xl p-3 space-y-1.5">
                        <div className="flex items-center justify-between border-b border-[#1E3A5F] pb-1.5">
                          <span className="text-xs font-extrabold uppercase tracking-wider text-[#F2F7FF]">
                            {tableKey === 'Unassigned' ? 'Unassigned' : `Table ${tableKey}`}
                          </span>
                          <span className="text-xs font-semibold text-[#A9BDD1]">{players.length} Seated</span>
                        </div>
                        {players.map((e, idx) => {
                          const chips = Number(e.current_chips) || 0;
                          const bbVal = currentBigBlind > 0 && chips > 0 ? Math.round((chips / currentBigBlind) * 10) / 10 : null;
                          const pctAvg = avgStack > 0 && chips > 0 ? Math.round((chips / avgStack) * 100) : null;
                          return (
                            <div key={e.id || idx} className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[#0D192E]">
                              <div className="flex items-center gap-2 min-w-0">
                                <span className="text-xs font-extrabold text-[#A9BDD1] w-6">S{e.seat_number || '-'}</span>
                                <span className="text-sm font-semibold text-[#F2F7FF] truncate">{getName(e)}</span>
                              </div>
                              <div className="text-right flex-shrink-0 tabular-nums">
                                <span className="text-sm font-bold text-[#F2F7FF]">
                                  {chips > 0 ? chips.toLocaleString() : '--'}
                                </span>
                                {(bbVal != null || pctAvg != null) && (
                                  <span className="block text-[11px] font-semibold text-[#A9BDD1]">
                                    {bbVal != null ? `${bbVal} BB` : ''}{bbVal != null && pctAvg != null ? ' · ' : ''}{pctAvg != null ? `${pctAvg}% Avg` : ''}
                                  </span>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="space-y-1" data-testid="public-chip-counts-list">
                    {filteredPlayers.map((e, i) => {
                      const chips = Number(e.current_chips) || 0;
                      const bbVal = currentBigBlind > 0 && chips > 0 ? Math.round((chips / currentBigBlind) * 10) / 10 : null;
                      const pctAvg = avgStack > 0 && chips > 0 ? Math.round((chips / avgStack) * 100) : null;
                      return (
                        <div key={e.id || i} className="flex items-center gap-3 px-4 py-2 bg-[#0A1829] border border-[#445E77] rounded-lg">
                          <span className="w-8 text-center text-sm font-bold text-[#BDD0E2]">
                            {i + 1}.
                          </span>
                          <div className="flex-1 min-w-0">
                            <p className="text-sm font-medium text-white truncate">{getName(e)}</p>
                            {(e.table_number || e.status === 'bagged') && (
                              <p className="text-xs text-[#A9BDD1]">
                                {e.status === 'bagged'
                                  ? 'Bagged'
                                  : `Table ${e.table_number}${e.seat_number ? ` · Seat ${e.seat_number}` : ''}`}
                              </p>
                            )}
                          </div>
                          {chips > 0 && (
                            <div className="text-right flex-shrink-0 tabular-nums">
                              <span className="block text-sm font-bold text-[#F2F7FF]">
                                {chips.toLocaleString()}{completeCounts && <span className="text-xs text-[#BDD0E2]"> · {(100*chips/totalChipsInPlayPublic).toFixed(1)}%</span>}
                              </span>
                              <span className="block text-[11px] font-semibold text-[#A9BDD1]">
                                {bbVal != null ? `${bbVal} BB` : ''}{bbVal != null && pctAvg != null ? ' · ' : ''}{pctAvg != null ? `${pctAvg}% Avg` : ''}
                              </span>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Branding */}
        <div className="mt-8 text-center">
          <p className="text-[#A9BDD1] text-xs tracking-wider">Powered By Smarter.Poker</p>
        </div>
      </main>

      {seatPassOpen && (
        <SatinDialog
          id="public-digital-seat-pass"
          open={seatPassOpen}
          onDismiss={() => setSeatPassOpen(false)}
          labelledBy="public-digital-seat-pass-title"
          sheetClassName="w-full max-w-sm p-5 space-y-4"
        >
          <div className="flex items-start justify-between gap-2 border-b border-[#2A4560] pb-3">
            <div>
              <h3 id="public-digital-seat-pass-title" className="text-base font-extrabold text-[#FFFFFF]">
                Digital Seat &amp; Day-2 Pass
              </h3>
              <p className="text-xs text-[#9FB3C8]">{t.name}</p>
            </div>
            <SatinButton
              variant="ghost"
              size="sm"
              onClick={() => setSeatPassOpen(false)}
              aria-label="Close Digital Seat Pass"
              className="min-w-[44px] min-h-[44px] flex items-center justify-center"
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </SatinButton>
          </div>

          <div className="rounded-xl bg-[#0D192E] border-2 border-[#1054AE] p-4 space-y-3 text-center">
            {seatPassQrSymbol && (
              <svg
                aria-label="Scannable Digital Seat Pass QR Code"
                width={156}
                height={156}
                viewBox={`-4 -4 ${seatPassQrSymbol.width} ${seatPassQrSymbol.width}`}
                shapeRendering="crispEdges"
                className="rounded-lg mx-auto"
              >
                <rect x="-4" y="-4" width={seatPassQrSymbol.width} height={seatPassQrSymbol.width} fill="#FFFFFF" />
                <path d={seatPassQrSymbol.path} fill="#040D18" />
              </svg>
            )}
            <p className="text-xs font-mono font-extrabold text-[#A9BDD1]">{walletPassPayload.serial_number}</p>
            <p className="text-lg font-black text-[#FFFFFF] break-words">{walletPassPayload.player_name}</p>
            <div className="grid grid-cols-2 gap-2 text-center pt-1">
              <div className="rounded-lg bg-[#0A1829] border border-[#1E3A5F] p-2">
                <p className="text-[10px] font-bold uppercase text-[#9FB3C8]">Seat Assignment</p>
                <p className="text-sm font-extrabold text-[#F2F7FF]">{walletPassPayload.table_seat_label}</p>
              </div>
              <div className="rounded-lg bg-[#0A1829] border border-[#1E3A5F] p-2">
                <p className="text-[10px] font-bold uppercase text-[#9FB3C8]">Chip Stack</p>
                <p className="text-sm font-extrabold text-[#F2F7FF] tabular-nums">{walletPassPayload.chip_count_label}</p>
              </div>
            </div>
            {t.venue_name && (
              <p className="text-[11px] font-semibold text-[#BDD0E2]">{t.venue_name} · Present With Photo ID</p>
            )}
          </div>

          <div className="flex gap-2">
            <SatinButton
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setSeatPassOpen(false)}
              className="flex-1 min-h-[44px] text-xs font-bold"
            >
              Close
            </SatinButton>
            <SatinButton
              type="button"
              variant="primary"
              size="sm"
              data-testid="public-print-digital-seat-pass-btn"
              onClick={() => { if (typeof window !== 'undefined' && typeof window.print === 'function') window.print(); }}
              className="flex-1 min-h-[44px] text-xs font-extrabold inline-flex items-center justify-center gap-1.5"
            >
              <Printer className="w-4 h-4" aria-hidden="true" />
              Print Seat Pass
            </SatinButton>
          </div>
        </SatinDialog>
      )}

      {/* TOAST */}
      {toast && (
        <div style={{
          position: 'fixed', bottom: 24, left: 16, right: 16, marginLeft: 'auto', zIndex: 9999,
          padding: '12px 20px', borderRadius: 12,
          background: toast.type === 'success' ? '#1054AE' : '#DC2626',
          color: '#FFFFFF', fontSize: 13, fontWeight: 600,
          boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
          display: 'flex', alignItems: 'center', gap: 8,
          maxWidth: 'min(360px, calc(100vw - 32px))',
        }}>
          <span>{toast.text}</span>
          <button
            type="button"
            aria-label="Dismiss Notification"
            onClick={() => setToast(null)}
            style={{
              background: 'none', border: 'none', color: '#FFFFFF',
              cursor: 'pointer', fontSize: 16, lineHeight: 1, padding: 0, marginLeft: 8,
            }}
          >
            ×
          </button>
        </div>
      )}
    </>
  );
}
