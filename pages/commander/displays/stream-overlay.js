/**
 * Transparent OBS / vMix Tournament Stream Overlay
 * /commander/displays/stream-overlay?tournamentId=...&venueId=... (or venue / venue_id, QA wave 2 A26)&bg=transparent|chroma&position=bottom|top
 *
 * 16:9 broadcast browser source with #SMARTERDESIGN lower-third ticker and
 * top-right compact prize-pool / chip-leader bug. With ?mode=clock it draws
 * the tournament clock's tiles instead (ClockTilesOverlay, Phase 5). Strictly zero sensitive PII
 * (chip leader shown as First Name + Last Initial only).
 */
import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import {
  Radio,
  Clock,
  Users,
  Trophy,
  Crown,
  PauseCircle,
  Coffee,
  AlertTriangle,
  Layers,
} from 'lucide-react';
import SEOHead from '../../../src/components/seo/SEOHead';
import InlineStyle from '../../../src/components/commander/shared/InlineStyle';
import { useCommanderSync } from '../../../src/lib/commander/useCommanderSync';
import { apiData, asArray, asObject, asNumber } from '../../../src/lib/commander/apiShape';
import { commanderFetch } from '../../../src/lib/commander/commanderFetch';
import { AUTO_DETECT_RETRY_MS, pickOverlayTournament } from '../../../src/lib/commander/streamSettings';
import { clampStreamDelaySeconds, createStreamDelayBuffer } from '../../../src/lib/commander/streamDelayBuffer';
import useDisplayHeartbeat from '../../../src/hooks/useDisplayHeartbeat';
import {
  formatPublicPlayerAlias,
  formatCashFeatureTableSummary,
} from '../../../src/components/commander/streaming/streamOverlayUtils';
import {
  summarizeMysteryBountyVault,
} from '../../../src/lib/commander/tournamentAnalytics';
import {
  computeMixedGameRotationState,
  computeSeriesLeaderboardPoints,
  reconcileBreakChipCounts,
} from '../../../src/lib/commander/tournamentOperationsWave5';
import {
  selectBreakSponsorSlideAndLogAirtime,
  computeLiveSeatAvailabilityMeter,
} from '../../../src/lib/commander/tournamentOperationsWave6';
import {
  computeMysteryBountyPodiumState,
} from '../../../src/lib/commander/tournamentOperationsWave8';

export { formatPublicPlayerAlias, formatCashFeatureTableSummary };

// Phase 5 (2026-12-13): ?mode=clock draws the tournament clock's own tiles for OBS / vMix.
const ClockTilesOverlay = dynamic(
  () => import('../../../src/components/commander/streaming/ClockTilesOverlay'),
  { ssr: false }
);

const TvEmergencyOverlay = dynamic(
  () => import('../../../src/components/commander/displays/TvEmergencyOverlay'),
  { ssr: false }
);

const POLL_FAST_MS = 5000;
const POLL_SLOW_MS = 15000;

/** Format countdown clock MM:SS (or H:MM:SS for levels >= 60m). */
export function formatOverlayClock(totalSeconds) {
  if (totalSeconds === null || totalSeconds === undefined || !Number.isFinite(Number(totalSeconds))) {
    return '--:--';
  }
  const safe = Math.max(0, Math.floor(Number(totalSeconds)));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/** Format chip counts compactly when large, or exact with commas. */
export function formatChips(value) {
  const n = Math.max(0, Math.round(Number(value) || 0));
  return n.toLocaleString('en-US');
}

export function formatCurrency(value) {
  const n = Math.max(0, Math.round(Number(value) || 0));
  return `$${n.toLocaleString('en-US')}`;
}

export function formatBlindsLine(currentBlind, isBba) {
  if (!currentBlind) return '-- / --';
  if (currentBlind.isBreak || currentBlind.is_break) {
    return currentBlind.label ? String(currentBlind.label) : 'Scheduled Break';
  }
  const sb = asNumber(currentBlind.smallBlind ?? currentBlind.small_blind, 0);
  const bb = asNumber(currentBlind.bigBlind ?? currentBlind.big_blind, 0);
  const ante = asNumber(currentBlind.ante, 0);
  const base = `${formatChips(sb)} / ${formatChips(bb)}`;
  if (ante <= 0) return base;
  const bbaFlag = Boolean(isBba) || (bb > 0 && ante === bb);
  return bbaFlag ? `${base} (${formatChips(ante)} BBA)` : `${base} (${formatChips(ante)} Ante)`;
}

export function formatAvgStackDisplay(avgChips, bigBlind) {
  const chips = Math.max(0, Math.round(Number(avgChips) || 0));
  const bb = Number(bigBlind) || 0;
  const chipsLabel = formatChips(chips);
  if (chips <= 0 || bb <= 0) {
    return { chipsLabel, bbLabel: '-- BB' };
  }
  const bbVal = (chips / bb).toFixed(1);
  return { chipsLabel, bbLabel: `${bbVal} BB` };
}

export function computeNextBreakInfo(blindStructure, currentLevelIdx, remainingSeconds) {
  const rows = Array.isArray(blindStructure) ? blindStructure : [];
  if (rows.length === 0) {
    return { onBreak: false, minutesUntil: null, label: 'None Scheduled' };
  }
  const idx = Math.max(0, Math.min(rows.length - 1, Number(currentLevelIdx) || 0));
  const currentRow = rows[idx];
  if (currentRow?.isBreak || currentRow?.is_break) {
    const minsLeft = Math.max(0, Math.ceil((Number(remainingSeconds) || 0) / 60));
    return { onBreak: true, minutesUntil: 0, label: minsLeft > 0 ? `On Break (${minsLeft}m)` : 'On Break' };
  }

  let secs = Math.max(0, Number(remainingSeconds) || 0);
  for (let i = idx + 1; i < rows.length; i += 1) {
    const row = rows[i];
    if (row?.isBreak || row?.is_break) {
      const mins = Math.max(1, Math.ceil(secs / 60));
      if (mins >= 60) {
        const h = Math.floor(mins / 60);
        const m = mins % 60;
        return { onBreak: false, minutesUntil: mins, label: m > 0 ? `${h}h ${m}m` : `${h}h` };
      }
      return { onBreak: false, minutesUntil: mins, label: `${mins}m` };
    }
    const dur = Number(row?.duration ?? row?.duration_minutes ?? 0);
    if (Number.isFinite(dur) && dur > 0) {
      secs += dur * 60;
    }
  }
  return { onBreak: false, minutesUntil: null, label: 'None Scheduled' };
}

function firstQueryValue(val) {
  if (Array.isArray(val)) return val[0] ? String(val[0]).trim() : '';
  return val ? String(val).trim() : '';
}

function formatStatusLabel(status, isRunning, isPaused, onBreak) {
  if (onBreak || status === 'break') return 'Break';
  if (isPaused || status === 'paused') return 'Paused';
  if (status === 'final_table') return 'Final Table';
  if (isRunning || status === 'running') return 'Live';
  if (status === 'registering' || status === 'registration') return 'Registration Open';
  if (status === 'completed') return 'Completed';
  return 'Scheduled';
}

export default function TournamentStreamOverlay() {
  const router = useRouter();
  if (firstQueryValue(router.query.mode).toLowerCase() === 'clock') return <ClockTilesOverlay />;
  return <ClassicStreamOverlay />;
}

function ClassicStreamOverlay() {
  const router = useRouter();
  const queryTournamentId = firstQueryValue(router.query.tournamentId || router.query.tournament_id);
  const queryVenueId = firstQueryValue(router.query.venueId || router.query.venue_id || router.query.venue);
  const rawQueryTable = firstQueryValue(router.query.table || router.query.table_number);
  const parsedTableNum = rawQueryTable && /^\d+$/.test(rawQueryTable) ? Number(rawQueryTable) : null;
  const queryTableNumber = parsedTableNum && parsedTableNum >= 1 && parsedTableNum <= 500 ? parsedTableNum : null;
  const bgMode = firstQueryValue(router.query.bg).toLowerCase() === 'chroma' ? 'chroma' : 'transparent';
  const positionMode = firstQueryValue(router.query.position).toLowerCase() === 'top' ? 'top' : 'bottom';
  const delaySec = clampStreamDelaySeconds(firstQueryValue(router.query.delay_sec || router.query.delaySec));
  const eventsEnabled = ['1', 'true'].includes(firstQueryValue(router.query.events).toLowerCase());
  const rawWidget = firstQueryValue(router.query.widget).toLowerCase().replace(/_/g, '-');
  const normalizedWidget = rawWidget === 'heads-up'
    ? 'headsup'
    : (rawWidget === 'pots' || rawWidget === 'poy-leaderboard' ? 'pots-leaderboard' : rawWidget);
  const widgetMode = [
    'blinds',
    'top10',
    'payouts',
    'mystery-vault',
    'mystery-bounty',
    'headsup',
    'mixed-game',
    'pots-leaderboard',
    'sponsor-break',
    'seat-availability',
  ].includes(normalizedWidget)
    ? normalizedWidget
    : '';
  const isCashTableMode = Boolean(!widgetMode && !queryTournamentId && queryTableNumber && queryVenueId);

  const [resolvedTournamentId, setResolvedTournamentId] = useState('');
  const [resolvedVenueId, setResolvedVenueId] = useState('');
  const [overlayData, setOverlayData] = useState(null);
  const [cashOverlay, setCashOverlay] = useState(null);
  const [livePotsStandings, setLivePotsStandings] = useState([]);
  const [sponsorSlideIndex, setSponsorSlideIndex] = useState(0);
  const [remainingSeconds, setRemainingSeconds] = useState(null);
  const [bufferingSecondsLeft, setBufferingSecondsLeft] = useState(0);
  const [loadError, setLoadError] = useState('');
  const [detectAttempt, setDetectAttempt] = useState(0);
  const delayBufferRef = useRef(createStreamDelayBuffer(0));
  const appliedDelayAtRef = useRef(0);

  useEffect(() => {
    delayBufferRef.current = createStreamDelayBuffer(delaySec);
    appliedDelayAtRef.current = 0;
    if (delaySec > 0) {
      setOverlayData(null);
      setRemainingSeconds(null);
      setBufferingSecondsLeft(delaySec);
    } else {
      setBufferingSecondsLeft(0);
    }
  }, [delaySec, resolvedTournamentId]);
  const { deviceId, deviceConfig } = useDisplayHeartbeat({
    venueId: resolvedVenueId || queryVenueId || null,
    currentScreen: 'stream_overlay',
    tournamentId: resolvedTournamentId || null,
  });

  const serverOffsetRef = useRef(0);
  const clockAnchorRef = useRef(null);
  const isRunningRef = useRef(false);
  const timerRef = useRef(null);
  const prevObsEventStateRef = useRef(null);

  // Resolve tournamentId directly or auto-discover active/upcoming tournament for venueId
  // When ?table=N is provided without tournamentId, run in Cash Feature Table mode.
  const isCashTableModeRef = useRef(isCashTableMode);
  isCashTableModeRef.current = isCashTableMode;

  useEffect(() => {
    if (!router.isReady) return;
    if (isCashTableMode) {
      setResolvedTournamentId('');
      setResolvedVenueId(queryVenueId);
    } else {
      setCashOverlay(null);
      if (!queryTournamentId && queryVenueId) {
        setDetectAttempt((n) => n + 1);
      }
    }
  }, [router.isReady, isCashTableMode, queryTournamentId, queryVenueId]);

  useEffect(() => {
    if (!router.isReady) return;
    if (queryTournamentId) {
      setResolvedTournamentId(queryTournamentId);
      setCashOverlay(null);
      if (queryVenueId) setResolvedVenueId(queryVenueId);
      return;
    }
    if (isCashTableModeRef.current) {
      return;
    }
    if (!queryVenueId) {
      setResolvedTournamentId('');
      setCashOverlay(null);
      return;
    }

    setResolvedVenueId(queryVenueId);
    const controller = new AbortController();
    fetch(`/api/commander/public/embed-feed?venue_id=${encodeURIComponent(queryVenueId)}`, {
      signal: controller.signal,
    })
      .then((r) => r.json().catch(() => null))
      .then((json) => {
        if (controller.signal.aborted) return;
        const payload = apiData(json);
        const active = pickOverlayTournament(asArray(payload.tournaments));
        if (active?.id) {
          setResolvedTournamentId(String(active.id));
          setLoadError('');
        } else {
          setLoadError('No Active Tournament Found For Venue');
        }
      })
      .catch((err) => {
        if (err?.name !== 'AbortError') {
          setLoadError('Unable To Resolve Active Tournament');
        }
      });

    return () => controller.abort();
  }, [router.isReady, queryTournamentId, queryVenueId, detectAttempt]);

  // Keep looking while auto-detect has found nothing yet (tournament mode only).
  useEffect(() => {
    if (!router.isReady || queryTournamentId || isCashTableMode || !queryVenueId || resolvedTournamentId) return undefined;
    const t = setInterval(() => setDetectAttempt((n) => n + 1), AUTO_DETECT_RETRY_MS);
    return () => clearInterval(t);
  }, [router.isReady, queryTournamentId, isCashTableMode, queryVenueId, resolvedTournamentId]);

  const fetchCashTableState = useCallback(async (signal) => {
    if (!isCashTableMode || !queryVenueId || !queryTableNumber) return;
    const fetchOpts = signal instanceof AbortSignal ? { signal } : {};
    try {
      const res = await fetch(
        `/api/commander/public/stream-table?venue_id=${encodeURIComponent(queryVenueId)}&table=${encodeURIComponent(queryTableNumber)}`,
        fetchOpts
      );
      const json = await res.json().catch(() => null);
      if (signal?.aborted) return;
      if (!res.ok || !json?.success) {
        setLoadError('Waiting For Feature Table Stream Feed');
        return;
      }
      const summary = formatCashFeatureTableSummary(apiData(json));
      if (!summary) {
        setLoadError('Waiting For Feature Table Stream Feed');
        return;
      }
      setCashOverlay(summary);
      setLoadError('');
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setLoadError('Reconnecting To Feature Table Feed');
      }
    }
  }, [isCashTableMode, queryVenueId, queryTableNumber]);

  const fetchOverlayState = useCallback(async (signal) => {
    if (!resolvedTournamentId) return;
    const reqStartMs = Date.now();
    const fetchOpts = signal instanceof AbortSignal ? { signal } : {};
    try {
      const [clockRes, tourneyRes] = await Promise.all([
        // The room's own signed-in overlay keeps full names on the chip
        // board; an overlay with no session gets the public alias.
        commanderFetch(
          `/api/commander/tournaments/${encodeURIComponent(resolvedTournamentId)}/clock?include=chips,payouts`,
          fetchOpts
        ),
        fetch(
          `/api/commander/tournaments/${encodeURIComponent(resolvedTournamentId)}`,
          fetchOpts
        ).catch(() => null),
      ]);

      const [clockJson, tourneyJson] = await Promise.all([
        clockRes.json().catch(() => null),
        tourneyRes ? tourneyRes.json().catch(() => null) : Promise.resolve(null),
      ]);
      const reqEndMs = Date.now();

      if (signal?.aborted) return;
      if (!clockRes.ok || !clockJson?.success) {
        setLoadError('Waiting For Tournament Feed');
        return;
      }

      const cData = apiData(clockJson);
      const tData = tourneyJson?.success ? apiData(tourneyJson) : {};
      const tFull = asObject(tData.tournament);
      const cTourney = asObject(cData.tournament);
      const mergedTournament = { ...tFull, ...cTourney };

      const clockInfo = asObject(cData.clock);
      const settingsObj = asObject(tFull.settings);
      const savedClockState = asObject(settingsObj.clock_state);
      const handForHand = Boolean(
        clockInfo.handForHand
        || savedClockState.hand_for_hand
        || mergedTournament.hand_for_hand
        || mergedTournament.status === 'hand_for_hand'
      );

      const payoutsInfo = asObject(cData.payouts);
      const chipsInfo = asObject(cData.chips);
      const chipPlayers = asArray(chipsInfo.players);
      const wave5Telemetry = asObject(cData.wave5_telemetry || settingsObj.wave5_telemetry);
      const wave6Telemetry = asObject(cData.wave6_telemetry || settingsObj.wave6_telemetry);
      const wave8Telemetry = asObject(cData.wave8_telemetry || settingsObj.wave8_telemetry);
      const wave5Obj = asObject(cData.wave5 || settingsObj.wave5 || settingsObj.wave5_state);
      const telBreakObj = wave5Telemetry.break_chip_counts && !Array.isArray(wave5Telemetry.break_chip_counts)
        ? asObject(wave5Telemetry.break_chip_counts)
        : null;
      const settingsBreakObj = settingsObj.wave5_break_chips && !Array.isArray(settingsObj.wave5_break_chips)
        ? asObject(settingsObj.wave5_break_chips)
        : null;
      const rawBreakSubmissions = asArray(
        telBreakObj?.submissions
        || telBreakObj?.entries
        || (Array.isArray(wave5Telemetry.break_chip_counts) ? wave5Telemetry.break_chip_counts : null)
        || settingsBreakObj?.submissions
        || settingsBreakObj?.entries
        || (Array.isArray(settingsObj.wave5_break_chips) ? settingsObj.wave5_break_chips : null)
        || cData.break_chip_counts
        || wave5Obj.break_chip_counts
        || settingsObj.break_chip_counts
      );
      const computedBreakSummary = reconcileBreakChipCounts(rawBreakSubmissions, {
        totalChipsInPlay: asNumber(mergedTournament.total_chips_in_play, 0),
      });
      const breakChipSummary = telBreakObj && typeof telBreakObj.verified_count === 'number'
        ? { ...computedBreakSummary, ...telBreakObj }
        : (settingsBreakObj?.summary && typeof settingsBreakObj.summary.verified_count === 'number'
          ? { ...computedBreakSummary, ...settingsBreakObj.summary }
          : computedBreakSummary);
      const verifiedBreakNames = new Set(
        [
          ...rawBreakSubmissions.filter((s) => Boolean(s?.dealer_verified)),
          ...asArray(telBreakObj?.verified_players),
        ]
          .map((s) => (typeof s === 'string' ? s : String(s?.player_id || s?.player_name || '')).trim().toLowerCase())
          .filter(Boolean)
      );
      const leaderRaw = chipPlayers.length > 0 ? chipPlayers[0] : null;
      const topStacks = chipPlayers.slice(0, 10).map((p, idx) => {
        const pidKey = String(p?.player_id || p?.entry_id || p?.id || '').trim().toLowerCase();
        const pnameKey = String(p?.player_name || p?.name || '').trim().toLowerCase();
        const isDealerVerified = Boolean(
          p?.dealer_verified
          || p?.chip_count_verified
          || p?.break_chip_verified
          || (pidKey && verifiedBreakNames.has(pidKey))
          || (pnameKey && verifiedBreakNames.has(pnameKey))
        );
        return {
          rank: idx + 1,
          alias: formatPublicPlayerAlias(p?.player_name || p?.name || `Player ${idx + 1}`),
          chips: asNumber(p?.chips ?? p?.current_chips, 0),
          seat: p?.seat_number ?? null,
          dealerVerified: isDealerVerified,
        };
      });
      const rawMixedCfg = asObject(
        wave5Telemetry.mixed_game_rotation
        || settingsObj.wave5_mixed_game
        || cData.mixed_game
        || wave5Obj.mixed_game
        || settingsObj.mixed_game
      );
      const mixedGameState = computeMixedGameRotationState({
        rotationKey: rawMixedCfg.rotation_key || rawMixedCfg.rotationKey || mergedTournament.game_variant || 'horse',
        customGames: Array.isArray(rawMixedCfg.custom_games || rawMixedCfg.games) ? (rawMixedCfg.custom_games || rawMixedCfg.games) : null,
        mode: rawMixedCfg.mode || 'hands',
        handsPerGame: asNumber(rawMixedCfg.hands_per_game ?? rawMixedCfg.handsPerGame ?? rawMixedCfg.units_per_game, 8) || 8,
        minutesPerGame: asNumber(rawMixedCfg.minutes_per_game ?? rawMixedCfg.minutesPerGame, 30) || 30,
        currentHandNumber: asNumber(rawMixedCfg.current_hand_number ?? rawMixedCfg.currentHandNumber, 1) || 1,
        elapsedMinutes: asNumber(rawMixedCfg.elapsed_minutes ?? rawMixedCfg.elapsedMinutes, 0),
        dealerSelectedGame: rawMixedCfg.dealer_selected_game || rawMixedCfg.dealerSelectedGame || '',
      });
      const rawPotsCfg = asObject(
        wave5Telemetry.pots_leaderboard
        || cData.pots_leaderboard
        || wave5Obj.pots_leaderboard
        || settingsObj.pots_leaderboard
      );
      const rawPotsStandings = asArray(
        cData.wave5_pots_standings
        || wave5Telemetry.wave5_pots_standings
        || rawPotsCfg.standings
        || cData.pots_standings
        || settingsObj.wave5_pots_standings
        || settingsObj.pots_standings
      );
      const rawPotsResults = asArray(rawPotsCfg.event_results || rawPotsCfg.results);
      const computedPots = rawPotsStandings.length > 0
        ? {
            formula: rawPotsCfg.formula || 'wsop_weighted',
            total_players: rawPotsStandings.length,
            standings: rawPotsStandings.slice(0, 10).map((row, idx) => ({
              rank: asNumber(row?.rank, idx + 1),
              alias: formatPublicPlayerAlias(row?.player_name || row?.name || `Player ${idx + 1}`),
              points: asNumber(row?.points, 0),
              wins: asNumber(row?.wins, 0),
              cashes: asNumber(row?.cashes, 0),
            })),
          }
        : (() => {
            const calc = computeSeriesLeaderboardPoints(rawPotsResults, {
              formula: rawPotsCfg.formula || 'wsop_weighted',
            });
            return {
              formula: calc.formula,
              total_players: calc.total_players,
              standings: calc.standings.slice(0, 10).map((row) => ({
                rank: row.rank,
                alias: formatPublicPlayerAlias(row.player_name),
                points: row.points,
                wins: row.wins,
                cashes: row.cashes,
              })),
            };
          })();
      const rawPlaces = asArray(payoutsInfo.places).length > 0
        ? asArray(payoutsInfo.places)
        : asArray(mergedTournament.payout_structure);
      const resolvedPool = asNumber(payoutsInfo.prize_pool ?? mergedTournament.actual_prizepool, 0);
      const payoutPlaces = rawPlaces.slice(0, 10).map((pl, idx) => {
        const pos = asNumber(pl?.position ?? pl?.place, idx + 1);
        const explicitAmt = asNumber(pl?.amount, 0);
        const pct = asNumber(pl?.pct ?? pl?.percentage, 0);
        const amt = explicitAmt > 0 ? explicitAmt : (pct > 0 && resolvedPool > 0 ? Math.round((resolvedPool * pct) / 100) : 0);
        return { position: pos, amount: amt, pct };
      });
      const rawMysteryTiers = asArray(
        settingsObj.mystery_bounty?.tiers?.length
          ? settingsObj.mystery_bounty.tiers
          : settingsObj.mystery_bounty_envelopes
      );
      const curDispLevel = asNumber(cData.currentBlind?.level, asNumber(mergedTournament.current_level, 0) + 1);
      const paidCnt = rawPlaces.length || asNumber(mergedTournament.paying_places, 0);
      const remPlayers = asNumber(mergedTournament.players_remaining, 0);
      const mysteryVault = summarizeMysteryBountyVault(
        rawMysteryTiers.map((tier) => ({
          ...tier,
          count: tier?.count ?? tier?.total_count ?? tier?.total ?? 0,
          drawn: tier?.drawn ?? tier?.drawn_count ?? tier?.claimed ?? 0,
        })),
        asArray(settingsObj.mystery_bounty?.drawn_history || settingsObj.mystery_bounty?.pulls),
        {
          activationMode: settingsObj.mystery_bounty?.activation_mode || 'itm',
          activationLevel: asNumber(settingsObj.mystery_bounty?.activation_level, 0),
          currentLevel: curDispLevel,
          isItm: Boolean(paidCnt > 0 && remPlayers > 0 && remPlayers <= paidCnt),
          currentDay: asNumber(mergedTournament.current_day, 1) || 1,
        }
      );

      if (mergedTournament.venue_id) {
        setResolvedVenueId(String(mergedTournament.venue_id));
      }

      // Compute drift-corrected countdown anchor
      const rawServerNow = Number(cData.server_now_ms);
      let oneWaySec = 0;
      if (Number.isFinite(rawServerNow) && rawServerNow > 0) {
        const clientMid = Math.round((reqStartMs + reqEndMs) / 2);
        serverOffsetRef.current = rawServerNow - clientMid;
        oneWaySec = Math.max(0, (reqEndMs - clientMid) / 1000);
      }

      const running = Boolean(clockInfo.isRunning);
      const rawRemaining = asNumber(clockInfo.timeRemaining, 0);
      const adjustedSec = running ? Math.max(0, Math.round(rawRemaining - oneWaySec)) : rawRemaining;

      const nonEmptySlides = (list) => (Array.isArray(list) && list.length > 0 ? list : null);
      const rawBreakSponsorSlides = asArray(
        nonEmptySlides(wave6Telemetry.break_sponsor_slides)
        || nonEmptySlides(wave6Telemetry.sponsor_slides)
        || nonEmptySlides(settingsObj.wave6_sponsor_slides)
        || nonEmptySlides(settingsObj.break_sponsor_slides)
        || nonEmptySlides(settingsObj.sponsor_slides)
        || (wave6Telemetry.sponsor_rotator?.active_slide ? [wave6Telemetry.sponsor_rotator.active_slide] : [])
      );
      const rawSeatAvail = asObject(wave6Telemetry.seat_availability_meter || settingsObj.seat_availability_meter);
      const totalSeatsConfigured = asNumber(
        rawSeatAvail.total_seats_configured ?? rawSeatAvail.totalSeatsConfigured ?? mergedTournament.max_entries,
        Math.max(asNumber(mergedTournament.players_remaining, 0), 90)
      );
      const seatAvailabilityMeter = computeLiveSeatAvailabilityMeter({
        totalSeatsConfigured,
        seatedPlayers: asNumber(rawSeatAvail.seated_players ?? rawSeatAvail.seatedPlayers, remPlayers),
        alternatesWaiting: asNumber(rawSeatAvail.alternates_waiting ?? rawSeatAvail.alternatesWaiting, 0),
        avgBustsPerHour: asNumber(rawSeatAvail.avg_busts_per_hour ?? rawSeatAvail.avgBustsPerHour, 12) || 12,
      });

      const rawPodiumCfg = asObject(wave8Telemetry.mystery_bounty_podium || settingsObj.mystery_bounty_podium);
      const rawPodiumEnvelopes = (() => {
        const direct = asArray(
          rawPodiumCfg.envelopes
          || wave8Telemetry.mystery_bounty_envelopes
          || settingsObj.mystery_bounty?.envelopes
        );
        if (direct.length > 0) return direct;
        const sourceTiers = asArray(rawPodiumCfg.tiers).length > 0 ? asArray(rawPodiumCfg.tiers) : rawMysteryTiers;
        const expanded = [];
        for (const tier of sourceTiers) {
          const amt = asNumber(tier?.amount, 0);
          const total = Math.max(0, Math.round(asNumber(tier?.total ?? tier?.count ?? tier?.total_count, 0)));
          const claimedCnt = Math.max(0, Math.min(total, Math.round(asNumber(tier?.claimed ?? tier?.drawn ?? tier?.drawn_count, 0))));
          for (let i = 0; i < total; i += 1) {
            expanded.push({
              id: `env-${amt}-${i + 1}`,
              amount: amt,
              claimed: i < claimedCnt,
            });
          }
        }
        return expanded;
      })();
      const rawPodiumReveal = asObject(
        rawPodiumCfg.active_reveal
        || wave8Telemetry.active_reveal
        || wave8Telemetry.last_mystery_reveal
        || settingsObj.mystery_bounty?.active_reveal
        || settingsObj.mystery_bounty?.last_reveal
      );
      const mysteryBountyPodium = computeMysteryBountyPodiumState(
        rawPodiumEnvelopes,
        asNumber(rawPodiumReveal.amount, 0) > 0 ? rawPodiumReveal : null
      );

      const nextOverlayPayload = {
        tournament: mergedTournament,
        clock: clockInfo,
        isBba: Boolean(cData.is_bba),
        currentBlind: cData.currentBlind || null,
        nextBlind: cData.nextBlind || null,
        blindStructure: asArray(cData.blindStructure),
        handForHand,
        prizePool: asNumber(payoutsInfo.prize_pool ?? mergedTournament.actual_prizepool, 0),
        guaranteedPool: asNumber(payoutsInfo.guaranteed_pool ?? mergedTournament.guaranteed_pool, 0),
        chipLeader: leaderRaw
          ? {
              alias: formatPublicPlayerAlias(leaderRaw.player_name),
              chips: asNumber(leaderRaw.chips, 0),
            }
          : null,
        topStacks,
        payoutPlaces,
        mysteryVault,
        mysteryBountyPodium,
        mixedGameState,
        potsLeaderboard: computedPots,
        breakChipSummary,
        breakSponsorSlides: rawBreakSponsorSlides,
        seatAvailabilityMeter,
      };

      if (delaySec > 0) {
        delayBufferRef.current.push({
          overlayData: nextOverlayPayload,
          remainingSeconds: adjustedSec,
          running,
          capturedAtMs: reqEndMs,
        }, reqEndMs);
        const delayed = delayBufferRef.current.readState(reqEndMs);
        setBufferingSecondsLeft(delayed.bufferingSecondsLeft || 0);
        if (delayed.snapshot && delayed.snapshot.capturedAtMs !== appliedDelayAtRef.current) {
          appliedDelayAtRef.current = delayed.snapshot.capturedAtMs;
          isRunningRef.current = delayed.snapshot.running;
          clockAnchorRef.current = delayed.snapshot.running
            ? { remainingSeconds: delayed.snapshot.remainingSeconds, capturedAtMs: delayed.snapshot.capturedAtMs }
            : null;
          setOverlayData(delayed.snapshot.overlayData);
          setRemainingSeconds(delayed.snapshot.remainingSeconds);
        }
      } else {
        isRunningRef.current = running;
        if (running) {
          clockAnchorRef.current = {
            remainingSeconds: adjustedSec,
            syncedServerMs: reqEndMs + serverOffsetRef.current,
          };
        } else {
          clockAnchorRef.current = null;
        }
        setRemainingSeconds(adjustedSec);
        setOverlayData(nextOverlayPayload);
      }
      setLoadError('');
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setLoadError('Reconnecting To Live Feed');
      }
    }
  }, [resolvedTournamentId, delaySec]);

  // Initial fetch with AbortController cleanup
  useEffect(() => {
    if (!router.isReady) return undefined;
    if (isCashTableMode) {
      const controller = new AbortController();
      fetchCashTableState(controller.signal);
      return () => controller.abort();
    }
    if (!resolvedTournamentId) return undefined;
    const controller = new AbortController();
    fetchOverlayState(controller.signal);
    return () => controller.abort();
  }, [router.isReady, isCashTableMode, resolvedTournamentId, fetchOverlayState, fetchCashTableState]);

  // Best-effort non-blocking fetch of venue Player-Of-The-Series standings for ?widget=pots-leaderboard
  const fetchVenuePotsLeaderboard = useCallback(async (signal) => {
    const vid = resolvedVenueId || queryVenueId;
    if (!vid) return;
    if (widgetMode !== 'pots-leaderboard') return;
    const fetchOpts = signal instanceof AbortSignal ? { signal } : {};
    try {
      const res = await commanderFetch(
        `/api/commander/tournaments/leaderboards?venue_id=${encodeURIComponent(vid)}`,
        fetchOpts
      );
      const json = await res.json().catch(() => null);
      if (signal?.aborted || !res.ok || !json) return;
      const d = apiData(json);
      const rawRows = asArray(
        d.wave5_pots_standings
        || json.wave5_pots_standings
        || d.standings
        || d.leaderboard
        || asArray(d.leaderboards)[0]?.wave5_pots_standings
        || asArray(d.leaderboards)[0]?.standings
      );
      if (rawRows.length > 0) {
        setLivePotsStandings(
          rawRows.slice(0, 10).map((row, idx) => ({
            rank: asNumber(row?.rank, idx + 1),
            alias: formatPublicPlayerAlias(row?.player_name || row?.name || `Player ${idx + 1}`),
            points: asNumber(row?.points ?? row?.total_points, 0),
            wins: asNumber(row?.wins, 0),
            cashes: asNumber(row?.cashes, 0),
          }))
        );
      }
    } catch { /* non-blocking best-effort */ }
  }, [resolvedVenueId, queryVenueId, widgetMode]);

  useEffect(() => {
    if (!router.isReady || widgetMode !== 'pots-leaderboard') return undefined;
    const vid = resolvedVenueId || queryVenueId;
    if (!vid) return undefined;
    const controller = new AbortController();
    fetchVenuePotsLeaderboard(controller.signal);
    return () => controller.abort();
  }, [router.isReady, widgetMode, resolvedVenueId, queryVenueId, fetchVenuePotsLeaderboard]);

  // Supabase broadcast sync + adaptive polling fallback (automatically cleaned up on unmount)
  useCommanderSync(resolvedVenueId || '', () => {
    if (isCashTableMode) fetchCashTableState();
    else {
      fetchOverlayState();
      if (widgetMode === 'pots-leaderboard') fetchVenuePotsLeaderboard();
    }
  }, {
    entities: isCashTableMode ? ['tables', 'games', 'streaming', 'dealers'] : ['tournaments'],
    poll: { fastMs: POLL_FAST_MS, slowMs: POLL_SLOW_MS },
  });

  // Drift-corrected 250ms timer tick with cleanup on unmount (plus delayed-stream buffer playback)
  useEffect(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (delaySec > 0 && !isCashTableMode) {
      timerRef.current = setInterval(() => {
        const tickNow = Date.now();
        const delayed = delayBufferRef.current.readState(tickNow);
        setBufferingSecondsLeft(delayed.bufferingSecondsLeft || 0);
        if (delayed.snapshot) {
          if (delayed.snapshot.capturedAtMs !== appliedDelayAtRef.current) {
            appliedDelayAtRef.current = delayed.snapshot.capturedAtMs;
            isRunningRef.current = delayed.snapshot.running;
            clockAnchorRef.current = delayed.snapshot.running
              ? { remainingSeconds: delayed.snapshot.remainingSeconds, capturedAtMs: delayed.snapshot.capturedAtMs }
              : null;
            setOverlayData(delayed.snapshot.overlayData);
          }
          if (delayed.snapshot.running) {
            const virtualNow = tickNow - delaySec * 1000;
            const elapsedSec = Math.max(0, Math.floor((virtualNow - delayed.snapshot.capturedAtMs) / 1000));
            const computed = Math.max(0, delayed.snapshot.remainingSeconds - elapsedSec);
            setRemainingSeconds((prev) => (prev !== computed ? computed : prev));
          } else {
            setRemainingSeconds(delayed.snapshot.remainingSeconds);
          }
        }
      }, 250);
      return () => {
        if (timerRef.current) {
          clearInterval(timerRef.current);
          timerRef.current = null;
        }
      };
    }
    const running = Boolean(overlayData?.clock?.isRunning);
    isRunningRef.current = running;
    if (running) {
      timerRef.current = setInterval(() => {
        if (!isRunningRef.current) return;
        const anchor = clockAnchorRef.current;
        if (anchor && Number.isFinite(anchor.syncedServerMs)) {
          const estServerNow = Date.now() + serverOffsetRef.current;
          const elapsedSec = Math.max(0, Math.floor((estServerNow - anchor.syncedServerMs) / 1000));
          const computed = Math.max(0, anchor.remainingSeconds - elapsedSec);
          setRemainingSeconds((prev) => (prev !== computed ? computed : prev));
        } else {
          setRemainingSeconds((prev) => (prev != null && prev > 0 ? prev - 1 : 0));
        }
      }, 250);
    }
    return () => {
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [overlayData?.clock?.isRunning, delaySec, isCashTableMode]);

  const tournament = overlayData?.tournament || {};
  const currentBlind = overlayData?.currentBlind || null;
  const isRunning = Boolean(overlayData?.clock?.isRunning);
  const isPaused = Boolean(overlayData?.clock?.isPaused || tournament.status === 'paused');
  const onBreak = Boolean(currentBlind?.isBreak || overlayData?.clock?.onBreak || tournament.status === 'break');
  const pauseReason = isPaused && !onBreak ? (overlayData?.clock?.pauseReason || null) : null;

  useEffect(() => {
    if (widgetMode !== 'sponsor-break' || !onBreak) return undefined;
    const t = setInterval(() => {
      setSponsorSlideIndex((idx) => idx + 1);
    }, 20000);
    return () => clearInterval(t);
  }, [widgetMode, onBreak]);
  const handForHand = Boolean(overlayData?.handForHand);

  const totalEntries = asNumber(tournament.current_entries, 0);
  const playersRemaining = asNumber(tournament.players_remaining, 0);
  const totalChips = asNumber(tournament.total_chips_in_play, 0);
  const computedAvgStack = useMemo(() => {
    const stored = asNumber(tournament.average_stack, 0);
    if (stored > 0) return stored;
    if (totalChips > 0 && playersRemaining > 0) return Math.round(totalChips / playersRemaining);
    return 0;
  }, [tournament.average_stack, totalChips, playersRemaining]);

  const bigBlindVal = asNumber(currentBlind?.bigBlind, 0);
  const avgDisplay = useMemo(
    () => formatAvgStackDisplay(computedAvgStack, bigBlindVal),
    [computedAvgStack, bigBlindVal]
  );

  const nextBreak = useMemo(
    () => computeNextBreakInfo(overlayData?.blindStructure, tournament.current_level, remainingSeconds),
    [overlayData?.blindStructure, tournament.current_level, remainingSeconds]
  );

  const blindsLine = useMemo(
    () => formatBlindsLine(currentBlind, overlayData?.isBba),
    [currentBlind, overlayData?.isBba]
  );

  const levelDisplay = onBreak
    ? 'Break'
    : `Level ${asNumber(currentBlind?.level, asNumber(tournament.current_level, 0) + 1)}`;

  // Reset OBS event baseline when switching tournament or delay window
  useEffect(() => {
    prevObsEventStateRef.current = null;
  }, [resolvedTournamentId, delaySec]);

  // Emit structured OBS automation events (?events=1) aligned to delayed overlay state
  useEffect(() => {
    if (!eventsEnabled || !overlayData || isCashTableMode) return;
    const displayLevelNum = asNumber(currentBlind?.level, asNumber(tournament.current_level, 0) + 1);
    const paidPlacesCount = asArray(overlayData.payoutPlaces).length || asNumber(tournament.paying_places, 0);
    const inTheMoneyNow = Boolean(paidPlacesCount > 0 && playersRemaining > 0 && playersRemaining <= paidPlacesCount);
    const h4hNow = Boolean(overlayData.handForHand);
    const finalHandsNow = Boolean(overlayData.clock?.finalHands?.active);

    const prev = prevObsEventStateRef.current;
    prevObsEventStateRef.current = {
      level: displayLevelNum,
      onBreak,
      inTheMoney: inTheMoneyNow,
      handForHand: h4hNow,
      finalHands: finalHandsNow,
    };
    if (!prev) return;

    const emitObsEvent = (eventName) => {
      if (typeof window === 'undefined') return;
      const payload = {
        type: 'commander_obs_event',
        event: eventName,
        tournamentId: resolvedTournamentId || null,
        level: displayLevelNum,
        delaySec,
        emittedAt: new Date().toISOString(),
      };
      try {
        if (window.parent && typeof window.parent.postMessage === 'function') {
          window.parent.postMessage(payload, window.location.origin);
        }
      } catch { /* ignore postMessage errors */ }
      try {
        const BcCtor = typeof window.BroadcastChannel === 'function'
          ? window.BroadcastChannel
          : (typeof BroadcastChannel === 'function' ? BroadcastChannel : null);
        if (BcCtor) {
          const ch = new BcCtor('commander-obs-events');
          ch.postMessage(payload);
          ch.close?.();
        }
      } catch { /* ignore BroadcastChannel errors */ }
    };

    if (!onBreak && displayLevelNum > prev.level) emitObsEvent('level_up');
    if (inTheMoneyNow && !prev.inTheMoney) emitObsEvent('in_the_money');
    if (h4hNow && !prev.handForHand) emitObsEvent('hand_for_hand');
    if (finalHandsNow && !prev.finalHands) emitObsEvent('final_hands');
  }, [eventsEnabled, overlayData, isCashTableMode, currentBlind?.level, tournament.current_level, tournament.paying_places, playersRemaining, onBreak, resolvedTournamentId, delaySec]);

  const statusLabel = formatStatusLabel(tournament.status, isRunning, isPaused, onBreak);
  const isChroma = bgMode === 'chroma';
  const isTopBar = positionMode === 'top';

  const globalCss = `
    html, body, #__next {
      background: ${isChroma ? '#0000FF' : 'transparent'} !important;
      margin: 0 !important;
      padding: 0 !important;
      overflow: hidden !important;
      width: 100vw;
      height: 100vh;
    }
    ${!isChroma ? 'body.cmd-sd::before { display: none !important; }' : ''}
  `;

  if (widgetMode) {
    const topStacks = asArray(overlayData?.topStacks);
    const payoutPlaces = asArray(overlayData?.payoutPlaces);
    const mv = overlayData?.mysteryVault || null;
    const mbPodium = overlayData?.mysteryBountyPodium || computeMysteryBountyPodiumState([], null);
    const mg = overlayData?.mixedGameState || computeMixedGameRotationState();
    const overlayPots = overlayData?.potsLeaderboard || { formula: 'wsop_weighted', total_players: 0, standings: [] };
    const potsBoard = asArray(overlayPots.standings).length > 0
      ? overlayPots
      : (livePotsStandings.length > 0
        ? {
            formula: overlayPots.formula || 'wsop_weighted',
            total_players: livePotsStandings.length,
            standings: livePotsStandings,
          }
        : overlayPots);
    const breakChipSummary = overlayData?.breakChipSummary || null;
    const configuredSlides = asArray(overlayData?.breakSponsorSlides);
    const effectiveBreakSlides = configuredSlides.length > 0
      ? configuredSlides
      : [
          {
            id: 'club-promo-default',
            sponsor_name: tournament.venue_name || 'Club Commander Poker Room',
            headline: tournament.name || 'Scheduled Tournament Break',
            tagline: 'Play Resumes When The Break Clock Expires',
            active: true,
          },
        ];
    const breakSponsorState = selectBreakSponsorSlideAndLogAirtime({
      slides: effectiveBreakSlides,
      isBreak: onBreak,
      rotationIndex: sponsorSlideIndex,
      slotSeconds: 20,
    });
    const seatAvail = overlayData?.seatAvailabilityMeter || computeLiveSeatAvailabilityMeter({
      totalSeatsConfigured: asNumber(tournament.max_entries, 90),
      seatedPlayers: playersRemaining,
      alternatesWaiting: 0,
      avgBustsPerHour: 12,
    });
    const huOne = topStacks[0] || { alias: 'Player 1', chips: 0 };
    const huTwo = topStacks[1] || { alias: 'Player 2', chips: 0 };
    const huTotal = Math.max(1, huOne.chips + huTwo.chips);
    const huOnePct = huOne.chips + huTwo.chips > 0 ? Math.round((huOne.chips / huTotal) * 100) : 50;
    const huTwoPct = 100 - huOnePct;

    return (
      <>
        <SEOHead
          title={`Commander - Stream Widget (${widgetMode})`}
          description="Zero-Config Transparent OBS And vMix Tournament Broadcast Widget."
          noindex={true}
        />
        <InlineStyle css={globalCss} />
        <main
          aria-label="Tournament Broadcast Stream Widget"
          data-stream-widget={widgetMode}
          className="relative w-screen h-screen overflow-hidden select-none font-sans p-6"
          style={{ background: isChroma ? '#0000FF' : 'transparent' }}
        >
          {widgetMode === 'blinds' && (
            <section
              aria-label="Broadcast Blinds And Clock Widget"
              className={`fixed left-6 right-6 z-20 ${isTopBar ? 'top-6' : 'bottom-6'}`}
            >
              <div className="rounded-xl border border-[#1054AE] bg-[#040D18]/94 shadow-2xl backdrop-blur-md overflow-hidden">
                <div className="h-1 w-full bg-gradient-to-r from-[#0C55C0] via-[#1054AE] to-[#1054AE]" />
                <div className="px-5 py-3 flex flex-wrap items-center justify-between gap-4">
                  <div className="min-w-[200px] flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="px-2 py-0.5 rounded bg-[#0C55C0] text-[11px] font-extrabold uppercase tracking-wider text-[#FFFFFF]">
                        {levelDisplay}
                      </span>
                      {handForHand && (
                        <span className="px-2.5 py-0.5 rounded bg-[#EF4444] text-[11px] font-extrabold uppercase tracking-wider text-[#FFFFFF]">
                          Hand-For-Hand
                        </span>
                      )}
                      <span className="px-2 py-0.5 rounded bg-[#132A42] border border-[#445E77] text-[10px] font-bold uppercase text-[#F2F7FF]">
                        {statusLabel}
                      </span>
                    </div>
                    <h1 className="text-lg font-extrabold text-[#FFFFFF] truncate mt-1">
                      {tournament.name || (loadError || 'Tournament Broadcast')}
                    </h1>
                  </div>
                  <div className="px-4 py-1.5 rounded-lg bg-[#0A1829] border border-[#1054AE] flex items-center gap-2.5 shrink-0">
                    <Clock className="w-5 h-5 text-[#F2F7FF]" />
                    <div>
                      <p className="text-[10px] font-bold uppercase tracking-wider text-[#9FB3C8] leading-none">
                        {onBreak ? 'Break Timer' : 'Level Clock'}
                      </p>
                      <p className="text-2xl font-black text-[#FFFFFF] tabular-nums leading-tight mt-0.5">
                        {formatOverlayClock(remainingSeconds)}
                      </p>
                    </div>
                  </div>
                  <div className="px-3.5 py-1.5 rounded-lg bg-[#0A1829] border border-[#445E77] shrink-0">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-[#9FB3C8] leading-none">
                      Blinds &amp; Ante
                    </p>
                    <p className="text-base font-extrabold text-[#F2F7FF] tabular-nums mt-1 leading-tight">
                      {blindsLine}
                    </p>
                  </div>
                  <div className="px-3.5 py-1.5 rounded-lg bg-[#0A1829] border border-[#445E77] shrink-0">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-[#9FB3C8] leading-none">
                      Players / Avg
                    </p>
                    <p className="text-sm font-extrabold text-[#F2F7FF] tabular-nums mt-1 leading-tight">
                      {playersRemaining}/{totalEntries} · {avgDisplay.bbLabel}
                    </p>
                  </div>
                </div>
              </div>
            </section>
          )}

          {widgetMode === 'top10' && (
            <aside
              aria-label="Broadcast Top 10 Chip Counts Widget"
              className="fixed top-6 right-6 z-20 w-[340px] rounded-xl border border-[#1054AE] bg-[#040D18]/94 shadow-2xl backdrop-blur-md overflow-hidden"
            >
              <div className="px-4 py-2.5 bg-gradient-to-r from-[#0C55C0] via-[#1054AE] to-[#0A1829] flex items-center justify-between gap-2">
                <span className="text-xs font-extrabold uppercase tracking-wider text-[#FFFFFF] flex items-center gap-1.5">
                  <Crown className="w-4 h-4 text-[#F2F7FF]" />
                  Top 10 Chip Counts
                </span>
                <div className="flex items-center gap-1.5">
                  {(breakChipSummary?.verified_count > 0 || topStacks.some((r) => r.dealerVerified)) && (
                    <span
                      data-testid="stream-top10-dealer-verified-badge"
                      className="px-2 py-0.5 rounded-full bg-[#0D192E] border border-[#1054AE] text-[10px] font-extrabold text-[#F2F7FF]"
                    >
                      Dealer-Verified
                    </span>
                  )}
                  <span className="text-[11px] font-bold text-[#F2F7FF]">{levelDisplay}</span>
                </div>
              </div>
              <div className="divide-y divide-[#1E3A5F]">
                {topStacks.length === 0 ? (
                  <p className="p-4 text-xs font-semibold text-[#A9BDD1] text-center">
                    {loadError || 'Waiting For Chip Leaderboard...'}
                  </p>
                ) : topStacks.map((row) => (
                  <div key={row.rank} className="px-3.5 py-2 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className={`w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-extrabold shrink-0 ${
                        row.rank === 1 ? 'bg-[#0C55C0] text-[#FFFFFF]' : 'bg-[#0D192E] border border-[#1E3A5F] text-[#A9BDD1]'
                      }`}>
                        {row.rank}
                      </span>
                      <span className="text-xs font-bold text-[#F2F7FF] truncate">{row.alias}</span>
                      {row.dealerVerified && (
                        <span className="px-1.5 py-0.5 rounded bg-[#0D192E] border border-[#1054AE] text-[9px] font-extrabold text-[#F2F7FF] shrink-0">
                          Dealer-Verified
                        </span>
                      )}
                    </div>
                    <div className="text-right shrink-0 tabular-nums">
                      <span className="text-xs font-extrabold text-[#FFFFFF] block">{formatChips(row.chips)}</span>
                      {bigBlindVal > 0 && row.chips > 0 && (
                        <span className="text-[10px] font-semibold text-[#9FB3C8] block">
                          {(row.chips / bigBlindVal).toFixed(1)} BB
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </aside>
          )}

          {widgetMode === 'payouts' && (
            <aside
              aria-label="Broadcast Payout Ladder Widget"
              className="fixed top-6 right-6 z-20 w-[330px] rounded-xl border border-[#1054AE] bg-[#040D18]/94 shadow-2xl backdrop-blur-md overflow-hidden"
            >
              <div className="px-4 py-2.5 bg-gradient-to-r from-[#0C55C0] via-[#1054AE] to-[#0A1829] flex items-center justify-between">
                <span className="text-xs font-extrabold uppercase tracking-wider text-[#FFFFFF] flex items-center gap-1.5">
                  <Trophy className="w-4 h-4 text-[#F2F7FF]" />
                  Official Payouts
                </span>
                <span className="text-xs font-extrabold text-[#FFFFFF] tabular-nums">
                  {formatCurrency(overlayData?.prizePool || 0)}
                </span>
              </div>
              <div className="divide-y divide-[#1E3A5F]">
                {payoutPlaces.length === 0 ? (
                  <p className="p-4 text-xs font-semibold text-[#A9BDD1] text-center">
                    {loadError || 'Payout Structure Pending'}
                  </p>
                ) : payoutPlaces.map((pl) => (
                  <div key={pl.position} className="px-3.5 py-2 flex items-center justify-between">
                    <span className="text-xs font-extrabold text-[#A9BDD1]">Place #{pl.position}</span>
                    <span className="text-xs font-extrabold text-[#F2F7FF] tabular-nums">
                      {formatCurrency(pl.amount)}
                      {pl.pct > 0 ? ` (${pl.pct}%)` : ''}
                    </span>
                  </div>
                ))}
              </div>
            </aside>
          )}

          {widgetMode === 'mystery-vault' && (
            <aside
              aria-label="Broadcast Mystery Bounty Vault Widget"
              className="fixed top-6 right-6 z-20 w-[350px] rounded-xl border border-[#1054AE] bg-[#040D18]/94 shadow-2xl backdrop-blur-md overflow-hidden"
            >
              <div className="px-4 py-2.5 bg-gradient-to-r from-[#0C55C0] via-[#1054AE] to-[#0A1829] flex items-center justify-between">
                <span className="text-xs font-extrabold uppercase tracking-wider text-[#FFFFFF]">
                  Mystery Bounty Vault
                </span>
                <span className="px-2 py-0.5 rounded bg-[#0D192E] text-[10px] font-bold text-[#F2F7FF]">
                  {mv?.activationLabel || 'Standby'}
                </span>
              </div>
              <div className="p-3.5 space-y-3">
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-lg bg-[#0D192E] border border-[#1E3A5F] p-2">
                    <p className="text-[9px] font-bold uppercase text-[#9FB3C8]">Top Left</p>
                    <p className="text-sm font-black text-[#FFFFFF] tabular-nums">
                      {formatCurrency(mv?.topRemainingBounty || 0)}
                    </p>
                  </div>
                  <div className="rounded-lg bg-[#0D192E] border border-[#1E3A5F] p-2">
                    <p className="text-[9px] font-bold uppercase text-[#9FB3C8]">Pull EV</p>
                    <p className="text-sm font-black text-[#F2F7FF] tabular-nums">
                      {formatCurrency(mv?.livePullEv || 0)}
                    </p>
                  </div>
                  <div className="rounded-lg bg-[#0D192E] border border-[#1E3A5F] p-2">
                    <p className="text-[9px] font-bold uppercase text-[#9FB3C8]">Envelopes</p>
                    <p className="text-sm font-black text-[#F2F7FF] tabular-nums">
                      {mv ? `${mv.totalRemainingEnvelopes}/${mv.totalEnvelopes}` : '--'}
                    </p>
                  </div>
                </div>
                {asArray(mv?.tiers).length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {mv.tiers.map((tier) => (
                      <span
                        key={`${tier.index}-${tier.amount}`}
                        className={`px-2 py-1 rounded text-[11px] font-bold border tabular-nums ${
                          tier.remaining > 0
                            ? 'bg-[#0D192E] border-[#1054AE] text-[#F2F7FF]'
                            : 'bg-[#0A1829] border-[#1E3A5F] text-[#9FB3C8] line-through opacity-60'
                        }`}
                      >
                        {formatCurrency(tier.amount)}: {tier.remaining}/{tier.total}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </aside>
          )}

          {widgetMode === 'mystery-bounty' && (
            <aside
              aria-label="Broadcast Mystery Bounty Live Podium Widget"
              data-testid="stream-mystery-bounty-widget"
              className="fixed top-6 right-6 z-20 w-[380px] rounded-xl border border-[#1054AE] bg-[#040D18]/94 shadow-2xl backdrop-blur-md overflow-hidden"
            >
              <div className="px-4 py-2.5 bg-gradient-to-r from-[#0C55C0] via-[#1054AE] to-[#0A1829] flex items-center justify-between gap-2">
                <span className="text-xs font-extrabold uppercase tracking-wider text-[#FFFFFF] flex items-center gap-1.5">
                  <Trophy className="w-4 h-4 text-[#F2F7FF]" />
                  Mystery Bounty Podium
                </span>
                <span className="px-2 py-0.5 rounded-full bg-[#0D192E] border border-[#445E77] text-[10px] font-bold text-[#F2F7FF] tabular-nums">
                  {mbPodium.remaining_envelopes}/{mbPodium.total_envelopes} Left
                </span>
              </div>
              <div className="p-3.5 space-y-3">
                {mbPodium.active_reveal && (
                  <div
                    data-testid="stream-mystery-bounty-reveal"
                    className={`rounded-xl p-3 bg-[#0D192E] border-2 animate-pulse ${
                      mbPodium.active_reveal.is_grand_prize ? 'border-[#EF4444]' : 'border-[#1054AE]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="px-2 py-0.5 rounded bg-[#0C55C0] text-[10px] font-extrabold uppercase tracking-wider text-[#FFFFFF]">
                        Live Podium Reveal
                      </span>
                      {mbPodium.active_reveal.is_grand_prize && (
                        <span className="px-2 py-0.5 rounded bg-[#EF4444] text-[10px] font-extrabold uppercase tracking-wider text-[#FFFFFF]">
                          Grand Prize
                        </span>
                      )}
                    </div>
                    <p className="text-base font-black text-[#FFFFFF] mt-1.5 truncate">
                      {formatPublicPlayerAlias(mbPodium.active_reveal.player_name)}
                    </p>
                    <p className="text-2xl font-black text-[#F2F7FF] tabular-nums leading-tight">
                      {formatCurrency(mbPodium.active_reveal.amount)}
                    </p>
                  </div>
                )}

                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-lg bg-[#0D192E] border border-[#1E3A5F] p-2">
                    <p className="text-[9px] font-bold uppercase text-[#9FB3C8]">Remaining Pool</p>
                    <p className="text-sm font-black text-[#FFFFFF] tabular-nums">
                      {formatCurrency(mbPodium.remaining_pool)}
                    </p>
                  </div>
                  <div className="rounded-lg bg-[#0D192E] border border-[#1E3A5F] p-2">
                    <p className="text-[9px] font-bold uppercase text-[#9FB3C8]">Top Bounty</p>
                    <p className="text-sm font-black text-[#F2F7FF] tabular-nums">
                      {formatCurrency(mbPodium.top_remaining_bounty)}
                    </p>
                  </div>
                  <div className="rounded-lg bg-[#0D192E] border border-[#1E3A5F] p-2">
                    <p className="text-[9px] font-bold uppercase text-[#9FB3C8]">Claimed</p>
                    <p className="text-sm font-black text-[#F2F7FF] tabular-nums">
                      {mbPodium.claimed_envelopes}
                    </p>
                  </div>
                </div>

                {asArray(mbPodium.tiers).length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {mbPodium.tiers.map((tier) => (
                      <span
                        key={`mb-tier-${tier.amount}`}
                        className={`px-2.5 py-1 rounded-lg text-xs font-extrabold border tabular-nums ${
                          tier.remaining > 0
                            ? 'bg-[#0D192E] border-[#1054AE] text-[#FFFFFF]'
                            : 'bg-[#0A1829] border-[#1E3A5F] text-[#9FB3C8] line-through opacity-60'
                        }`}
                      >
                        {tier.remaining}x {formatCurrency(tier.amount)}
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs font-semibold text-[#A9BDD1] text-center py-1">
                    {loadError || 'Waiting For Mystery Bounty Envelopes...'}
                  </p>
                )}
              </div>
            </aside>
          )}

          {widgetMode === 'headsup' && (
            <section
              aria-label="Broadcast Heads-Up Comparison Widget"
              className={`fixed left-6 right-6 z-20 ${isTopBar ? 'top-6' : 'bottom-6'}`}
            >
              <div className="max-w-4xl mx-auto rounded-xl border border-[#1054AE] bg-[#040D18]/94 shadow-2xl backdrop-blur-md overflow-hidden p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <p className="text-[10px] font-extrabold uppercase tracking-wider text-[#9FB3C8]">Heads-Up Contender</p>
                    <p className="text-lg font-black text-[#FFFFFF]">{huOne.alias}</p>
                    <p className="text-sm font-extrabold text-[#F2F7FF] tabular-nums">
                      {formatChips(huOne.chips)}{bigBlindVal > 0 ? ` (${(huOne.chips / bigBlindVal).toFixed(1)} BB)` : ''} · {huOnePct}%
                    </p>
                  </div>
                  <div className="text-center px-3">
                    <span className="px-2.5 py-1 rounded-full bg-[#0C55C0] text-[11px] font-extrabold uppercase tracking-wider text-[#FFFFFF]">
                      Heads-Up · {levelDisplay}
                    </span>
                    <p className="text-xs font-bold text-[#A9BDD1] mt-1 tabular-nums">{blindsLine}</p>
                  </div>
                  <div className="text-right">
                    <p className="text-[10px] font-extrabold uppercase tracking-wider text-[#9FB3C8]">Heads-Up Contender</p>
                    <p className="text-lg font-black text-[#FFFFFF]">{huTwo.alias}</p>
                    <p className="text-sm font-extrabold text-[#F2F7FF] tabular-nums">
                      {huTwoPct}% · {formatChips(huTwo.chips)}{bigBlindVal > 0 ? ` (${(huTwo.chips / bigBlindVal).toFixed(1)} BB)` : ''}
                    </p>
                  </div>
                </div>
                <div className="w-full h-3 rounded-full bg-[#1E3A5F] overflow-hidden flex">
                  <div className="h-full bg-[#0C55C0]" style={{ width: `${huOnePct}%` }} />
                  <div className="h-full bg-[#445E77]" style={{ width: `${huTwoPct}%` }} />
                </div>
              </div>
            </section>
          )}

          {widgetMode === 'mixed-game' && (
            <section
              aria-label="Broadcast Mixed-Game Rotation Ticker Widget"
              data-testid="stream-mixed-game-widget"
              className={`fixed left-6 right-6 z-20 ${isTopBar ? 'top-6' : 'bottom-6'}`}
            >
              <div className="max-w-4xl mx-auto rounded-xl border border-[#1054AE] bg-[#040D18]/94 shadow-2xl backdrop-blur-md overflow-hidden">
                <div className="h-1 w-full bg-gradient-to-r from-[#0C55C0] via-[#1054AE] to-[#0A1829]" />
                <div className="px-5 py-3 flex flex-wrap items-center justify-between gap-4">
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="px-2.5 py-1 rounded-full bg-[#0D192E] border border-[#1054AE] text-[11px] font-extrabold uppercase tracking-wider text-[#F2F7FF] shrink-0">
                      Mixed-Game Rotation
                    </span>
                    <div className="min-w-0">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-[#9FB3C8] leading-none">
                        Current Game
                      </p>
                      <p className="text-xl font-black text-[#FFFFFF] truncate mt-0.5">
                        {mg.active_game}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-3 flex-wrap">
                    <div className="px-3.5 py-1.5 rounded-lg bg-[#0D192E] border border-[#445E77] shrink-0">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-[#9FB3C8] leading-none">
                        Rotation Progress
                      </p>
                      <p className="text-sm font-extrabold text-[#F2F7FF] tabular-nums mt-0.5">
                        {mg.mode === 'minutes'
                          ? `${mg.units_remaining}m Remaining`
                          : mg.mode === 'dealers_choice'
                            ? 'Dealer Button Choice'
                            : `Hand ${mg.unit_in_game} Of ${mg.units_per_game}`}
                      </p>
                    </div>
                    <div className="px-3.5 py-1.5 rounded-lg bg-[#0D192E] border border-[#1054AE] shrink-0">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-[#9FB3C8] leading-none">
                        Up Next
                      </p>
                      <p className="text-sm font-extrabold text-[#FFFFFF] mt-0.5">
                        {mg.next_game}
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            </section>
          )}

          {widgetMode === 'pots-leaderboard' && (
            <aside
              aria-label="Broadcast Player Of The Series Leaderboard Widget"
              data-testid="stream-pots-leaderboard-widget"
              className="fixed top-6 right-6 z-20 w-[350px] rounded-xl border border-[#1054AE] bg-[#040D18]/94 shadow-2xl backdrop-blur-md overflow-hidden"
            >
              <div className="px-4 py-2.5 bg-gradient-to-r from-[#0C55C0] via-[#1054AE] to-[#0A1829] flex items-center justify-between gap-2">
                <span className="text-xs font-extrabold uppercase tracking-wider text-[#FFFFFF] flex items-center gap-1.5">
                  <Trophy className="w-4 h-4 text-[#F2F7FF]" />
                  Player Of The Series
                </span>
                <span className="px-2 py-0.5 rounded-full bg-[#0D192E] border border-[#445E77] text-[10px] font-bold text-[#F2F7FF]">
                  POTS / POY
                </span>
              </div>
              <div className="divide-y divide-[#1E3A5F]">
                {asArray(potsBoard.standings).length === 0 ? (
                  <p className="p-4 text-xs font-semibold text-[#A9BDD1] text-center">
                    {loadError || 'Waiting For Series Standings...'}
                  </p>
                ) : asArray(potsBoard.standings).map((row) => (
                  <div key={`${row.rank}-${row.alias}`} className="px-3.5 py-2 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className={`w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-extrabold shrink-0 ${
                        row.rank === 1 ? 'bg-[#0C55C0] text-[#FFFFFF]' : 'bg-[#0D192E] border border-[#1E3A5F] text-[#A9BDD1]'
                      }`}>
                        {row.rank}
                      </span>
                      <div className="min-w-0">
                        <span className="text-xs font-bold text-[#F2F7FF] truncate block">{row.alias}</span>
                        <span className="text-[10px] font-semibold text-[#9FB3C8] block">
                          {row.wins} {row.wins === 1 ? 'Win' : 'Wins'} · {row.cashes} {row.cashes === 1 ? 'Cash' : 'Cashes'}
                        </span>
                      </div>
                    </div>
                    <span className="px-2 py-0.5 rounded bg-[#0D192E] border border-[#1054AE] text-xs font-extrabold text-[#FFFFFF] tabular-nums shrink-0">
                      {Number(row.points || 0).toLocaleString()} Pts
                    </span>
                  </div>
                ))}
              </div>
            </aside>
          )}

          {widgetMode === 'sponsor-break' && (
            breakSponsorState.should_display && breakSponsorState.active_slide ? (
              <section
                aria-label="Broadcast Break-Time Sponsor Promo Widget"
                data-testid="stream-sponsor-break-widget"
                className={`fixed left-6 right-6 z-20 ${isTopBar ? 'top-6' : 'bottom-6'}`}
              >
                <div className="max-w-4xl mx-auto rounded-xl border border-[#1054AE] bg-[#040D18]/94 shadow-2xl backdrop-blur-md overflow-hidden">
                  <div className="h-1 w-full bg-gradient-to-r from-[#0C55C0] via-[#1054AE] to-[#0A1829]" />
                  <div className="px-6 py-4 flex flex-wrap items-center justify-between gap-4">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="px-2.5 py-0.5 rounded-full bg-[#0D192E] border border-[#1054AE] text-[10px] font-extrabold uppercase tracking-wider text-[#F2F7FF]">
                          Break Sponsor Spotlight
                        </span>
                        <span className="text-xs font-bold text-[#A9BDD1]">
                          {breakSponsorState.active_slide.sponsor_name}
                        </span>
                      </div>
                      <h2 className="text-xl font-black text-[#FFFFFF] truncate">
                        {breakSponsorState.active_slide.headline || breakSponsorState.active_slide.sponsor_name}
                      </h2>
                      {breakSponsorState.active_slide.tagline && (
                        <p className="text-sm font-semibold text-[#BDD0E2] truncate">
                          {breakSponsorState.active_slide.tagline}
                        </p>
                      )}
                    </div>
                    <div className="px-4 py-2 rounded-lg bg-[#0D192E] border border-[#1054AE] shrink-0 text-right">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-[#9FB3C8]">
                        Break Timer
                      </p>
                      <p className="text-2xl font-black text-[#FFFFFF] tabular-nums leading-tight">
                        {formatOverlayClock(remainingSeconds)}
                      </p>
                    </div>
                  </div>
                </div>
              </section>
            ) : (
              <div data-testid="stream-sponsor-break-standby" aria-hidden="true" />
            )
          )}

          {widgetMode === 'seat-availability' && (
            <aside
              aria-label="Broadcast Live Seat Availability Widget"
              data-testid="stream-seat-availability-widget"
              className="fixed top-6 right-6 z-20 w-[350px] rounded-xl border border-[#1054AE] bg-[#040D18]/94 shadow-2xl backdrop-blur-md overflow-hidden"
            >
              <div className="px-4 py-2.5 bg-gradient-to-r from-[#0C55C0] via-[#1054AE] to-[#0A1829] flex items-center justify-between gap-2">
                <span className="text-xs font-extrabold uppercase tracking-wider text-[#FFFFFF] flex items-center gap-1.5">
                  <Users className="w-4 h-4 text-[#F2F7FF]" />
                  Live Seat Availability
                </span>
                <span className="px-2 py-0.5 rounded-full bg-[#0D192E] border border-[#445E77] text-[10px] font-bold text-[#F2F7FF]">
                  {seatAvail.status === 'immediate_seating' ? 'Open' : 'Queue'}
                </span>
              </div>
              <div className="p-3.5 space-y-3">
                <p className="text-sm font-extrabold text-[#FFFFFF]">
                  {seatAvail.label}
                </p>
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-lg bg-[#0D192E] border border-[#1E3A5F] p-2">
                    <p className="text-[9px] font-bold uppercase text-[#9FB3C8]">Open</p>
                    <p className="text-base font-black text-[#FFFFFF] tabular-nums">
                      {seatAvail.open_seats_now}
                    </p>
                  </div>
                  <div className="rounded-lg bg-[#0D192E] border border-[#1E3A5F] p-2">
                    <p className="text-[9px] font-bold uppercase text-[#9FB3C8]">Alternates</p>
                    <p className="text-base font-black text-[#F2F7FF] tabular-nums">
                      {seatAvail.alternates_waiting}
                    </p>
                  </div>
                  <div className="rounded-lg bg-[#0D192E] border border-[#1E3A5F] p-2">
                    <p className="text-[9px] font-bold uppercase text-[#9FB3C8]">Est. Wait</p>
                    <p className="text-base font-black text-[#F2F7FF] tabular-nums">
                      {seatAvail.est_wait_minutes === 0 ? 'Now' : `~${seatAvail.est_wait_minutes}m`}
                    </p>
                  </div>
                </div>
              </div>
            </aside>
          )}
        </main>
        {deviceId && (resolvedVenueId || queryVenueId) && (
          <TvEmergencyOverlay venueId={resolvedVenueId || queryVenueId} deviceConfig={deviceConfig} />
        )}
      </>
    );
  }

  return (
    <>
      <SEOHead
        title="Commander - Broadcast Stream Overlay"
        description="Transparent 16:9 OBS And vMix Poker Tournament Broadcast Overlay."
        noindex={true}
      />
      <InlineStyle css={globalCss} />

      <main
        aria-label="Tournament Broadcast Stream Overlay"
        className="relative w-screen h-screen overflow-hidden select-none font-sans"
        style={{ background: isChroma ? '#0000FF' : 'transparent' }}
      >
        {/* Top-Right Compact Broadcast Bug (or Bottom-Right when ticker is pinned Top) */}
        <aside
          aria-label={isCashTableMode ? 'Broadcast Feature Table Status' : 'Broadcast Prize Pool And Chip Leader'}
          className={`fixed right-6 z-20 w-[300px] rounded-xl border border-[#1054AE]/70 bg-[#040D18]/92 shadow-2xl backdrop-blur-md overflow-hidden ${
            isTopBar ? 'bottom-6' : 'top-6'
          }`}
        >
          <div className="px-3.5 py-2 bg-gradient-to-r from-[#0C55C0] via-[#1054AE] to-[#0A1829] flex items-center justify-between gap-2">
            <span className="text-[11px] font-extrabold uppercase tracking-wider text-[#FFFFFF] flex items-center gap-1.5">
              <Radio className="w-3.5 h-3.5 text-[#F2F7FF]" />
              {isCashTableMode ? 'Feature Table' : 'Live Broadcast'}
            </span>
            <span
              className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wide ${
                isCashTableMode
                  ? 'bg-[#1054AE]/25 text-[#F2F7FF]'
                  : onBreak
                    ? 'bg-[#1054AE]/20 text-[#F2F7FF]'
                    : isPaused
                      ? 'bg-[#445E77]/60 text-[#F2F7FF]'
                      : 'bg-[#1054AE]/25 text-[#F2F7FF]'
              }`}
            >
              {isCashTableMode ? (cashOverlay?.streamStatus || 'Standby') : statusLabel}
            </span>
          </div>

          {isCashTableMode ? (
            <div className="p-3.5 space-y-2.5" data-stream-overlay-mode="cash_table">
              <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#2A4560]">
                <div className="min-w-0">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-[#9FB3C8] truncate">
                    {cashOverlay?.venueName || 'Poker Room'}
                  </p>
                  <p className="text-base font-extrabold text-[#FFFFFF] leading-tight truncate">
                    {cashOverlay?.tableLabel || `Table ${queryTableNumber}`}
                  </p>
                </div>
                {cashOverlay?.showBlinds !== false && (
                  <div className="text-right shrink-0">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-[#9FB3C8]">
                      Game
                    </p>
                    <p className="text-sm font-extrabold text-[#F2F7FF] tabular-nums">
                      {cashOverlay?.gameLine || 'NLH'}
                    </p>
                  </div>
                )}
              </div>
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-[#9FB3C8]">
                    Seated Players
                  </p>
                  <p className="text-sm font-extrabold text-[#F2F7FF] tabular-nums">
                    {cashOverlay ? `${cashOverlay.seatedCount} / ${cashOverlay.maxSeats}` : '--'}
                  </p>
                </div>
                <div className="text-right shrink-0">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-[#9FB3C8]">
                    {cashOverlay?.dealerAlias ? 'Dealer' : 'Broadcast Delay'}
                  </p>
                  <p className="text-sm font-bold text-[#F2F7FF] truncate">
                    {cashOverlay?.dealerAlias || (cashOverlay?.delayMinutes ? `${cashOverlay.delayMinutes}m Delay` : 'Live')}
                  </p>
                </div>
              </div>
            </div>
          ) : (
            <div className="p-3.5 space-y-2.5">
              {/* Prize Pool & Guarantee */}
              <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#2A4560]">
                <div className="flex items-center gap-2 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-[#0C55C0]/25 border border-[#1054AE]/40 flex items-center justify-center shrink-0">
                    <Trophy className="w-4 h-4 text-[#F2F7FF]" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-[#9FB3C8]">
                      Prize Pool
                    </p>
                    <p className="text-base font-extrabold text-[#FFFFFF] tabular-nums leading-tight">
                      {formatCurrency(overlayData?.prizePool || 0)}
                    </p>
                  </div>
                </div>
                {asNumber(overlayData?.guaranteedPool, 0) > 0 && (
                  <div className="text-right shrink-0">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-[#9FB3C8]">
                      Guarantee
                    </p>
                    <p className="text-xs font-bold text-[#F2F7FF] tabular-nums">
                      {formatCurrency(overlayData.guaranteedPool)} GTD
                    </p>
                  </div>
                )}
              </div>

              {/* Chip Leader (First Name + Last Initial Only - Zero PII) */}
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-[#132A42] border border-[#1054AE]/40 flex items-center justify-center shrink-0">
                    <Crown className="w-4 h-4 text-[#F2F7FF]" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-[#9FB3C8]">
                      Chip Leader
                    </p>
                    <p className="text-sm font-bold text-[#F2F7FF] truncate">
                      {overlayData?.chipLeader ? overlayData.chipLeader.alias : 'TBD'}
                    </p>
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <p className="text-sm font-extrabold text-[#F2F7FF] tabular-nums">
                    {overlayData?.chipLeader ? formatChips(overlayData.chipLeader.chips) : '--'}
                  </p>
                  {overlayData?.chipLeader && bigBlindVal > 0 && (
                    <p className="text-[10px] font-semibold text-[#BDD0E2] tabular-nums">
                      {(overlayData.chipLeader.chips / bigBlindVal).toFixed(1)} BB
                    </p>
                  )}
                </div>
              </div>
            </div>
          )}
        </aside>

        {/* Lower-Third (or Top Bar) Broadcast Ticker */}
        <section
          aria-label={isCashTableMode ? 'Cash Feature Table Broadcast Lower Third' : 'Tournament Broadcast Lower Third'}
          className={`fixed left-6 right-6 z-20 ${isTopBar ? 'top-6' : 'bottom-6'}`}
        >
          <div className="rounded-xl border border-[#1054AE]/80 bg-[#040D18]/94 shadow-2xl backdrop-blur-md overflow-hidden">
            {/* Top Accent Hairline */}
            <div className="h-1 w-full bg-gradient-to-r from-[#0C55C0] via-[#1054AE] to-[#1054AE]" />

            {isCashTableMode ? (
              cashOverlay ? (
                <div className="px-5 py-3 flex flex-wrap items-center justify-between gap-4" data-testid="cash-feature-table-lower-third">
                  <div className="min-w-[200px] max-w-[340px]">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="px-2 py-0.5 rounded bg-[#0C55C0] text-[11px] font-extrabold uppercase tracking-wider text-[#FFFFFF]">
                        {cashOverlay.tableLabel}
                      </span>
                      {cashOverlay.showBlinds && (
                        <span className="px-2 py-0.5 rounded bg-[#132A42] border border-[#1054AE]/50 text-[11px] font-bold uppercase tracking-wider text-[#F2F7FF]">
                          {cashOverlay.gameLine}
                        </span>
                      )}
                      {cashOverlay.delayMinutes > 0 && (
                        <span className="px-2 py-0.5 rounded bg-[#0A1829] border border-[#2A4560] text-[10px] font-bold text-[#BDD0E2]">
                          {cashOverlay.delayMinutes}m Delay
                        </span>
                      )}
                      {loadError && (
                        <span className="px-2 py-0.5 rounded bg-[#2A0A0A] border border-[#DC2626]/60 text-[10px] font-bold text-[#F2F7FF]">
                          {loadError}
                        </span>
                      )}
                    </div>
                    <h1 className="text-lg font-extrabold text-[#FFFFFF] truncate mt-1 leading-tight">
                      {cashOverlay.streamTitle}
                    </h1>
                  </div>

                  {cashOverlay.showPlayerNames && cashOverlay.seats.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 flex-1 justify-end">
                      {cashOverlay.seats.map((seat) => (
                        <div
                          key={seat.seatNumber}
                          className="px-3 py-1.5 rounded-lg bg-[#0A1829] border border-[#2A4560] flex items-center gap-2 shrink-0"
                        >
                          <span className="text-[10px] font-extrabold uppercase tracking-wider text-[#9FB3C8]">
                            S{seat.seatNumber}
                          </span>
                          <span className="text-sm font-bold text-[#F2F7FF] whitespace-nowrap">
                            {seat.alias}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {cashOverlay.houseRules.length > 0 && (
                    <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                      {cashOverlay.houseRules.map((rule) => (
                        <span
                          key={rule}
                          className="px-2.5 py-1 rounded-full bg-[#132A42] border border-[#1054AE]/60 text-[11px] font-bold text-[#F2F7FF]"
                        >
                          {rule}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div className="px-6 py-4 flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <AlertTriangle className="w-5 h-5 text-[#F2F7FF]" />
                    <div>
                      <p className="text-sm font-bold text-[#FFFFFF]">
                        Feature Table {queryTableNumber} Stream Overlay
                      </p>
                      <p className="text-xs text-[#BDD0E2]">
                        {loadError || 'Connecting To Live Feature Table Feed.'}
                      </p>
                    </div>
                  </div>
                  <span className="px-3 py-1 rounded-md bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#F2F7FF]">
                    16:9 Broadcast Source
                  </span>
                </div>
              )
            ) : !resolvedTournamentId && router.isReady ? (
              <div className="px-6 py-4 flex items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <AlertTriangle className="w-5 h-5 text-[#F2F7FF]" />
                  <div>
                    <p className="text-sm font-bold text-[#FFFFFF]">
                      Tournament Stream Overlay Ready
                    </p>
                    <p className="text-xs text-[#BDD0E2]">
                      {loadError || 'Pass Tournament ID Or Venue ID In The Browser Source URL.'}
                    </p>
                  </div>
                </div>
                <span className="px-3 py-1 rounded-md bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#F2F7FF]">
                  16:9 Broadcast Source
                </span>
              </div>
            ) : delaySec > 0 && !overlayData && bufferingSecondsLeft > 0 ? (
              <div className="px-6 py-4 flex items-center justify-between gap-4" data-testid="classic-overlay-delay-buffering">
                <div className="flex items-center gap-3">
                  <Clock className="w-5 h-5 text-[#F2F7FF]" />
                  <div>
                    <p className="text-sm font-bold text-[#FFFFFF]">
                      Buffering Delayed Stream ({formatOverlayClock(bufferingSecondsLeft)})
                    </p>
                    <p className="text-xs text-[#BDD0E2]">
                      Time-Shifting Live Clock To Match {delaySec >= 60 && delaySec % 60 === 0 ? `${delaySec / 60} Min` : `${delaySec}s`} Broadcast Delay.
                    </p>
                  </div>
                </div>
                <span className="px-3 py-1 rounded-md bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#F2F7FF]">
                  Delayed Sync Active
                </span>
              </div>
            ) : (
              <div className="px-5 py-3 flex flex-wrap items-center justify-between gap-4">
                {/* Identity + Hand-For-Hand Badge */}
                <div className="min-w-[210px] max-w-[340px] flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="px-2 py-0.5 rounded bg-[#0C55C0] text-[11px] font-extrabold uppercase tracking-wider text-[#FFFFFF]">
                      {levelDisplay}
                    </span>
                    {handForHand && (
                      <span className="px-2.5 py-0.5 rounded bg-[#DC2626] text-[11px] font-extrabold uppercase tracking-wider text-[#FFFFFF] animate-pulse">
                        Hand-For-Hand
                      </span>
                    )}
                    {overlayData?.clock?.finalHands?.active && (
                      <span className="px-2.5 py-0.5 rounded bg-[#132A42] border border-[#1054AE] text-[11px] font-extrabold uppercase tracking-wider text-[#F2F7FF]">
                        {`Final ${overlayData.clock.finalHands.total} Hands · Hand ${overlayData.clock.finalHands.current} Of ${overlayData.clock.finalHands.total}`}
                      </span>
                    )}
                    {delaySec > 0 && (
                      <span className="px-2 py-0.5 rounded bg-[#0A1829] border border-[#2A4560] text-[10px] font-bold text-[#BDD0E2]">
                        {delaySec >= 60 && delaySec % 60 === 0 ? `${delaySec / 60}m Delay` : `${delaySec}s Delay`}
                      </span>
                    )}
                    {isPaused && !onBreak && (
                      <span className="px-2 py-0.5 rounded bg-[#132A42] border border-[#1054AE]/50 text-[11px] font-bold uppercase tracking-wider text-[#F2F7FF] inline-flex items-center gap-1">
                        <PauseCircle className="w-3 h-3" />
                        {pauseReason ? `Clock Paused · ${pauseReason}` : 'Clock Paused'}
                      </span>
                    )}
                    {loadError && (
                      <span className="px-2 py-0.5 rounded bg-[#2A0A0A] border border-[#DC2626]/60 text-[10px] font-bold text-[#F2F7FF]">
                        {loadError}
                      </span>
                    )}
                  </div>
                  <h1 className="text-lg font-extrabold text-[#FFFFFF] truncate mt-1 leading-tight">
                    {tournament.name || 'Tournament Broadcast'}
                  </h1>
                </div>

                {/* Live Countdown Clock */}
                <div className="px-4 py-1.5 rounded-lg bg-[#0A1829] border border-[#1054AE]/70 flex items-center gap-2.5 shrink-0">
                  <Clock className="w-5 h-5 text-[#F2F7FF]" />
                  <div>
                    <p className="text-[10px] font-bold uppercase tracking-wider text-[#9FB3C8] leading-none">
                      {onBreak ? 'Break Timer' : 'Level Clock'}
                    </p>
                    <p className="text-2xl font-black text-[#FFFFFF] tabular-nums tracking-tight leading-tight mt-0.5">
                      {formatOverlayClock(remainingSeconds)}
                    </p>
                  </div>
                </div>

                {/* Blinds & Big Blind Ante */}
                <div className="px-3.5 py-1.5 rounded-lg bg-[#0A1829]/80 border border-[#2A4560] shrink-0">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-[#9FB3C8] leading-none">
                    Blinds &amp; Ante
                  </p>
                  <p className="text-base font-extrabold text-[#F2F7FF] tabular-nums mt-1 leading-tight">
                    {blindsLine}
                  </p>
                </div>

                {/* Players Remaining / Entries */}
                <div className="px-3.5 py-1.5 rounded-lg bg-[#0A1829]/80 border border-[#2A4560] shrink-0">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-[#9FB3C8] leading-none flex items-center gap-1">
                    <Users className="w-3 h-3 text-[#F2F7FF]" />
                    Players
                  </p>
                  <p className="text-base font-extrabold text-[#FFFFFF] tabular-nums mt-1 leading-tight">
                    {playersRemaining} <span className="text-[#9FB3C8] font-semibold">/ {totalEntries}</span>
                  </p>
                </div>

                {/* Average Stack (Chips + BB) */}
                <div className="px-3.5 py-1.5 rounded-lg bg-[#0A1829]/80 border border-[#2A4560] shrink-0">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-[#9FB3C8] leading-none flex items-center gap-1">
                    <Layers className="w-3 h-3 text-[#F2F7FF]" />
                    Avg Stack
                  </p>
                  <p className="text-base font-extrabold text-[#F2F7FF] tabular-nums mt-1 leading-tight">
                    {avgDisplay.chipsLabel}{' '}
                    <span className="text-xs font-bold text-[#F2F7FF]">({avgDisplay.bbLabel})</span>
                  </p>
                </div>

                {/* Next Break */}
                <div className="px-3.5 py-1.5 rounded-lg bg-[#0A1829]/80 border border-[#2A4560] shrink-0">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-[#9FB3C8] leading-none flex items-center gap-1">
                    <Coffee className="w-3 h-3 text-[#F2F7FF]" />
                    Next Break
                  </p>
                  <p className="text-base font-extrabold text-[#F2F7FF] tabular-nums mt-1 leading-tight">
                    {nextBreak.label}
                  </p>
                </div>
              </div>
            )}
          </div>
        </section>
      </main>
      {deviceId && (resolvedVenueId || queryVenueId) && (
        <TvEmergencyOverlay venueId={resolvedVenueId || queryVenueId} deviceConfig={deviceConfig} />
      )}
    </>
  );
}
