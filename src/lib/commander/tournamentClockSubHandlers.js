/**
 * Tournament Clock API Sub-Handlers & Telemetry Builders (P5-17).
 *
 * Extracted from `pages/api/tournaments/[id]/clock.js` to decompose the
 * 5,320-line monolith into pure calculation helpers and focused sub-handlers
 * (Wave 3-8 telemetry, public chips/payouts/preset builders, table-tablet &
 * director settings actions, blind table broadcasts, 30s Undo/Audit persistence,
 * and tournament-start push notifications) with zero behavioral regression.
 */
import crypto from 'node:crypto';
import { withChipsIssued } from './chipsIssued';
import { fetchTournamentToolSwitches, isToolOn, TOOL_OFF_BODY } from './tournamentToolSwitches';
import { applyTournamentSettingsPatch } from './tournamentSettingsPatch';
import { requireTournamentShotClock, validateTournamentShotClockSettings } from './tournamentShotClock';
import { toFloorCageRadarEntries } from './floorCageRadarEntries';
import { recordToolUse } from './toolUsage';
import {
  sendPushNotification,
  isOneSignalConfigured,
} from './pushNotifications';
import { denyCrossVenue } from './venueScope';
import { publishTournamentCoverage } from './tournamentCoverage';
import { noteWrite } from './writeGuard';
import { LIVE_ENTRY_STATUSES } from './tournamentEntryStatus';
import { publicAlias } from './publicAlias';
import {
  CLOCK_SCREEN_MAIN_ID,
  cleanClockPortraits,
  cleanClockScreens,
  normalizeClockLayout,
} from './clockLayout';
import { cleanClockMoments } from './clockMoments';
import { readAllPages } from './pagedRead';
import {
  normalizeShotClockConfig,
  calculateChipsetBreakdown,
  evaluateFinalTableStructureAdjustment,
  computeLiveLateRegMetrics,
  estimateTournamentFinishTime,
  evaluateFloorCageExceptions,
  PRESET_FLOOR_ANNOUNCEMENTS,
  computeLivePaceDriftAndOverflow,
  evaluateBubbleProtectionAndVipAlerts,
} from './tournamentAnalytics';
import {
  buildFloorDispatchTicket,
  summarizeFloorDispatchQueue,
  evaluatePlayerPenaltyState,
  computeMixedGameRotationState,
  WAVE5_MIXED_GAME_ROTATIONS,
  reconcileOfflineMutationQueue,
  predictCashFloorSurgeFromTournament,
  buildLateRegLastCallCampaign,
  reconcileBreakChipCounts,
  evaluateTagTeamRosterState,
} from './tournamentOperationsWave5';
import {
  computeChipRaceAudit,
  evaluateBestStackForwardForfeiture,
  selectBreakSponsorSlideAndLogAirtime,
  summarizePlayerSatisfactionPulse,
  computeLiveSeatAvailabilityMeter,
  buildRealtimeFloorBroadcastPayload,
} from './tournamentOperationsWave6';
import {
  normalizeRfidFeatureTableSnapshot,
} from './tournamentOperationsWave7';
import {
  WAVE8_FX_CURRENCIES,
  computeGuaranteeOverlayVelocity,
  evaluateAlternatesQueue,
  computeMysteryBountyPodiumState,
  evaluateTdaPenaltyAndRuling,
  buildLiveMediaUpdateEntry,
  formatTournamentCurrencyAndFx,
  evaluateSatelliteSeatBridge,
} from './tournamentOperationsWave8';
import { buildMysteryVaultState } from './mysteryVaultState';
import { WAVE5_SETTING_KEYS, cleanWave5Setting } from './wave5Settings';
import { sanitizePauseReason } from './announcementVoices';
import {
  broadcastTableSync,
  denyWrongDeviceTable,
} from './tableTabletAuth';
import { loadClockExtras, requestedClockExtras } from './clockExtras';
import { dealerStrings } from './dealerStrings';
import { prizePoolCounts, tournamentEntryTotal } from './prizePoolCounts';
import {
  parseBlindStructure,
  displayLevelNumber,
  UNDOABLE_CLOCK_ACTIONS,
  CLOCK_UNDO_TTL_MS,
  parseClientPausedAtMs,
} from './tournamentClockEngine';

export const WAVE3_SETTINGS_CLOCK_ACTIONS = Object.freeze([
  'fleet_shot_clock_activate',
  'fleet_time_bank_grant',
  'apply_heads_up_halve',
  'table_break_ready',
  'broadcast_preset_announcement',
]);

export const WAVE5_TO_8_DIRECTOR_CLOCK_ACTIONS = Object.freeze([
  'resolve_floor_dispatch',
  'record_player_penalty',
  'advance_player_penalty_hand',
  'approve_chip_edit_queue',
  'wave5_settings_patch',
  'log_sponsor_airtime',
  'record_bsf_forfeiture',
  'ingest_rfid_snapshot',
  'mystery_bounty_reveal',
  'record_tda_penalty',
  'publish_media_update',
  'enroll_satellite_winner',
  'save_fx_currency',
  'replay_offline_queue',
]);

/** Pure Color-Up cage prep alert when the next break within 1 play level retires a chip denomination. */
export function computeColorUpPrepAlert({ blindStructure = [], currentLevel = 0, tournament = {}, nextColorUp = null } = {}) {
  let playLevelsAhead = 0;
  for (let i = Math.max(0, currentLevel); i < blindStructure.length; i += 1) {
    const row = blindStructure[i];
    if (!row) continue;
    if (row.is_break) {
      const retiredDenom = Number(row.color_up) || 0;
      if (retiredDenom > 0 && playLevelsAhead <= 1) {
        const liveEntries = Math.max(1, Number(tournament.current_entries) || 1);
        const breakdown = calculateChipsetBreakdown({
          startingChips: Number(tournament.starting_chips) || 20000,
          expectedEntries: liveEntries,
          blindStructure,
          reentryRate: 0,
        });
        const matchedCu = (breakdown.colorUps || []).find((cu) => Number(cu.retiredDenomination) === retiredDenom);
        const replacementDenom = matchedCu?.replacementDenomination || retiredDenom * 5;
        const replacementChips = matchedCu?.replacementChips || 0;
        return {
          label: row.label || `Color Up ${retiredDenom}`,
          retired_denomination: retiredDenom,
          replacement_denomination: replacementDenom,
          replacement_chips: replacementChips,
          replacement_racks: Math.ceil(replacementChips / 100),
          levels_away: playLevelsAhead,
          minutes_until: nextColorUp?.minutes_until ?? null,
        };
      }
      break;
    }
    if (i > currentLevel) {
      playLevelsAhead += 1;
      if (playLevelsAhead > 1) break;
    }
  }
  return null;
}

/** Pure 5-minute freshness filter for the TV Mystery Bounty reveal splash. */
export function computeMysteryRevealSplash(settings = {}, serverNowMs = Date.now()) {
  if (!settings?.latest_mystery_reveal || typeof settings.latest_mystery_reveal !== 'object') {
    return null;
  }
  const revealedMs = Date.parse(settings.latest_mystery_reveal.revealed_at || '');
  if (Number.isFinite(revealedMs) && (serverNowMs - revealedMs) < 5 * 60 * 1000 && (serverNowMs - revealedMs) >= -60 * 1000) {
    return settings.latest_mystery_reveal;
  }
  return null;
}

/** Sanitize a `commander_clock_presets` row down to public TV display options. */
export function sanitizeClockPresetRow(data, displayOptionKeys) {
  if (data === null) return null;
  if (!data) return undefined;
  const pick = (source, keys) => Object.fromEntries(keys.filter((key) => source?.[key] !== undefined).map((key) => [key, source[key]]));
  const screenPreset = {
    id: data.id,
    theme: pick(data.theme, ['background', 'text', 'accent', 'blinds', 'headerBg']),
    display_options: pick(data.display_options, displayOptionKeys),
  };
  if (Array.isArray(data.display_options?.chip_denominations)) {
    screenPreset.display_options.chip_denominations = data.display_options.chip_denominations.map((chip) => pick(chip, ['value', 'color', 'label']));
  }
  const screenLayout = normalizeClockLayout(data.display_options?.layout);
  if (screenLayout) screenPreset.display_options.layout = screenLayout;
  const presetScreens = cleanClockScreens(data.display_options?.screens);
  if (presetScreens) screenPreset.display_options.screens = presetScreens;
  const presetMoments = cleanClockMoments(data.display_options?.moments);
  if (presetMoments) screenPreset.display_options.moments = presetMoments;
  const presetPortraits = cleanClockPortraits(
    data.display_options?.portraits,
    [CLOCK_SCREEN_MAIN_ID, ...(presetScreens?.list || []).map((screen) => screen.id)]
  );
  if (presetPortraits) screenPreset.display_options.portraits = presetPortraits;
  return screenPreset;
}

/** Format one blind-structure row for the GET /clock response payload. */
export function formatClockBlindRow(row, blindStructure, levelIndex, { currentIndex = null } = {}) {
  if (!row) return null;
  const formatted = {
    level: displayLevelNumber(blindStructure, levelIndex),
    smallBlind: row.small_blind,
    bigBlind: row.big_blind,
    ante: row.ante || 0,
    smallBet: row.small_bet || null,
    bigBet: row.big_bet || null,
    bringIn: row.bring_in || null,
    duration: row.duration ?? row.duration_minutes ?? 0,
    isBreak: row.is_break || false,
    isDinnerBreak: Boolean(row.is_dinner_break) || /dinner/i.test(String(row.label || '')),
    isDayBreak: Boolean(row.is_day_break) || /bag\s*&\s*tag|end\s+of\s+day/i.test(String(row.label || '')),
    colorUp: row.color_up || null,
    label: row.label || null,
  };
  if (currentIndex !== null) {
    formatted.isCurrent = levelIndex === currentIndex;
  }
  return formatted;
}

/** Build `?include=chips` public/staff chip board payload. */
export function buildPublicChipsPayload({ entries = [], tournament = {}, fullNames = false } = {}) {
  const latestBust = entries
    .filter((e) => e.status === 'eliminated' && e.eliminated_at)
    .sort((a, b) => Date.parse(b.eliminated_at) - Date.parse(a.eliminated_at))[0];
  const stringEnds = tournament.settings?.dealer_string_ends;
  const occupied = new Set(
    entries
      .filter((e) => ['seated', 'active'].includes(e.status) && e.table_number != null)
      .map((e) => e.table_number)
  );
  return {
    ...(fullNames && Array.isArray(stringEnds) && stringEnds.length
      ? {
          dealer_strings: dealerStrings([...occupied].map((table_number) => ({ table_number })), stringEnds),
        }
      : {}),
    last_eliminated: latestBust
      ? (fullNames ? latestBust.player_name : publicAlias(latestBust.player_name))
      : null,
    updated_at: tournament.updated_at,
    players: entries
      .filter((e) => ['seated', 'active', 'bagged'].includes(e.status))
      .sort((a, b) => (b.current_chips || 0) - (a.current_chips || 0))
      .map((e) => ({
        player_name: fullNames ? (e.player_name || 'Player') : publicAlias(e.player_name),
        table_number: e.table_number,
        seat_number: e.seat_number,
        chips: e.current_chips || 0,
      })),
  };
}

/** Build `?include=payouts` public/staff payout ladder payload. */
export function buildPublicPayoutsPayload({
  entries = [],
  tournament = {},
  isDeal = false,
  dealTable = null,
  payoutHelpers,
} = {}) {
  const {
    effectivePrizePool,
    collectedPrizePool,
    collectedBountyPool,
    buildPayoutTable,
    bountyPortionPerEntry,
  } = payoutHelpers;
  const poolCounts = prizePoolCounts(entries);
  const { rebuys: totalRebuys, addons: totalAddons } = poolCounts;
  const collected = collectedPrizePool(tournament, poolCounts);
  const pool = effectivePrizePool(tournament, collected);
  const built = isDeal ? null : buildPayoutTable(tournament, pool, tournamentEntryTotal(poolCounts));
  const table = isDeal
    ? dealTable
    : built.rows.map((r) => ({
        position: r.position,
        percentage: r.percentage,
        amount: r.amount,
        is_seat: r.is_seat || false,
        is_bubble: r.is_bubble || false,
      }));

  return {
    prize_pool: pool,
    collected_pool: collected,
    overlay_amount: Math.max(0, (tournament.guaranteed_pool || 0) - collected),
    guaranteed_pool: tournament.guaranteed_pool || 0,
    is_deal: isDeal,
    is_satellite: built ? built.is_satellite : false,
    seat_value: built ? built.seat_value : 0,
    seats_awarded: built ? built.seats_awarded : 0,
    denomination: built ? built.denomination : 1,
    tournament_type: tournament.tournament_type || null,
    bounty_pool: collectedBountyPool(tournament, poolCounts),
    bounty_per_entry: bountyPortionPerEntry(tournament),
    total_entries: tournamentEntryTotal(poolCounts),
    total_rebuys: totalRebuys,
    total_addons: totalAddons,
    players_eliminated: entries.filter((e) => e.status === 'eliminated').length,
    tables_active: new Set(
      entries
        .filter((e) => ['registered', 'seated', 'active'].includes(e.status))
        .map((e) => e.table_number)
        .filter(Boolean)
    ).size,
    places: table,
  };
}

/** Build Wave 3 & Wave 4 telemetry + optional clock tile extras. */
export async function buildWave3And4TelemetryBundle({
  sb,
  tournament,
  tournamentId,
  settings,
  blindStructure,
  currentLevel,
  currentBlind,
  currentPlayLevel,
  remainingSeconds,
  lateRegLevels,
  serverNowMs,
  totalPausedMs,
  loadedEntries,
  fieldEntries,
  fullNamesResolved,
  isLateRegStillOpen,
  include,
  tilesQuery,
}) {
  const finalTableAdjustment = evaluateFinalTableStructureAdjustment({
    playersRemaining: Number(tournament.players_remaining) || 0,
    totalChipsInPlay: Number(tournament.total_chips_in_play) || 0,
    blindStructure,
    currentLevelIndex: currentLevel,
    ftMinAvgBb: Number(settings.ft_min_avg_bb ?? settings.final_table_rules?.min_avg_bb_rollback) || 25,
    ftTargetAvgBb: Number(settings.ft_target_avg_bb) || 30,
    headsUpHalveMinutes: (settings.heads_up_halve_minutes ?? settings.final_table_rules?.heads_up_halve_minutes) !== false,
    tableMax: Number(settings.table_max) || 9,
  });
  const lateRegMetrics = computeLiveLateRegMetrics({
    startingChips: Number(tournament.starting_chips) || 0,
    currentBigBlind: Number(currentBlind?.big_blind) || 0,
    blindStructure,
    currentLevelIndex: currentLevel,
    secondsRemainingInLevel: remainingSeconds,
    lateRegLevels,
    nowMs: serverNowMs,
  });
  const finishEta = estimateTournamentFinishTime({
    totalChipsInPlay: Number(tournament.total_chips_in_play) || 0,
    blindStructure,
    currentLevelIndex: currentLevel,
    secondsRemainingInLevel: remainingSeconds,
    nowMs: serverNowMs,
  });
  const radarEntries = loadedEntries.length > 0
    ? loadedEntries.map((e) => ({
        ...e,
        player_name: fullNamesResolved ? (e.player_name || 'Player') : publicAlias(e.player_name),
      }))
    : [];
  const exceptionRadar = evaluateFloorCageExceptions({
    entries: toFloorCageRadarEntries(radarEntries),
    nowMs: serverNowMs,
  });
  let mysteryVaultTelemetry = null;
  if (String(tournament.tournament_type || '').toLowerCase() === 'mystery_bounty') {
    mysteryVaultTelemetry = buildMysteryVaultState(tournament, { currentLevel: currentPlayLevel });
  }

  let clockExtras;
  if (include.includes('extras')) {
    const extraTiles = requestedClockExtras(tilesQuery);
    const namesNeeded = extraTiles.includes('last_eliminated') || extraTiles.includes('league_standings');
    const extraFullNames = namesNeeded ? Boolean(fullNamesResolved) : false;
    clockExtras = extraTiles.length
      ? await loadClockExtras(sb, {
          tournament,
          tiles: extraTiles,
          fullNames: Boolean(extraFullNames),
          mysteryVault: mysteryVaultTelemetry,
          nowMs: serverNowMs,
        })
      : {};
  }

  const wave3Telemetry = {
    final_table_adjustment: finalTableAdjustment,
    late_reg_metrics: lateRegMetrics,
    finish_eta: finishEta,
    exception_radar: exceptionRadar,
    mystery_vault: mysteryVaultTelemetry,
    break_readiness: (settings.break_readiness_checks && typeof settings.break_readiness_checks === 'object' && !Array.isArray(settings.break_readiness_checks))
      ? settings.break_readiness_checks
      : {},
    fleet_shot_clock: {
      active: normalizeShotClockConfig(settings).enabled && Boolean(settings.fleet_shot_clock_active),
      time_bank_grants: Array.isArray(settings.global_time_bank_grants) ? settings.global_time_bank_grants : [],
    },
  };

  const plannedTotalMinutes = Math.max(
    60,
    blindStructure.reduce((sum, r) => sum + Math.max(0, Number(r?.duration ?? r?.duration_minutes ?? 20) || 0), 0) || 360
  );
  const actualStartMs = tournament.actual_start ? Date.parse(tournament.actual_start) : NaN;
  const elapsedPlayMinutes = Number.isFinite(actualStartMs) && serverNowMs > actualStartMs
    ? Math.max(0, Math.round((serverNowMs - actualStartMs - totalPausedMs) / 60000))
    : 0;
  const tableMaxSeats = Math.max(2, Number(settings.table_max) || 9);
  const activePlayersNow = Math.max(0, Number(tournament.players_remaining) || 0);
  const allocatedTablesNow = Math.max(
    1,
    Number(tournament.tables_remaining)
      || Number(settings.allocated_tables)
      || Math.ceil(Math.max(1, activePlayersNow) / tableMaxSeats)
  );
  const recentWindowStartMs = serverNowMs - 30 * 60 * 1000;
  const recentEntries30m = loadedEntries.length > 0
    ? loadedEntries.filter((e) => e?.created_at && Date.parse(e.created_at) >= recentWindowStartMs).length
    : Number(settings.recent_entries_30m) || 0;
  const recentBusts30m = Number(settings.recent_busts_30m) || 0;

  const paceDriftOverflow = computeLivePaceDriftAndOverflow({
    totalEntries: fieldEntries,
    activePlayers: activePlayersNow,
    elapsedMinutes: elapsedPlayMinutes,
    plannedTotalMinutes,
    allocatedTables: allocatedTablesNow,
    tableMax: tableMaxSeats,
    lateRegOpen: Boolean(isLateRegStillOpen),
    entriesPer30Min: recentEntries30m,
    bustsPer30Min: recentBusts30m,
  });

  let vipLateRegNudges = [];
  if (isLateRegStillOpen) {
    const minutesToLateRegClose = lateRegMetrics?.secondsUntilLateRegClose != null
      ? Math.round(Number(lateRegMetrics.secondsUntilLateRegClose) / 60)
      : Math.max(1, Math.round(remainingSeconds / 60));
    const isAuthorizedFloor = Boolean(fullNamesResolved);
    let regularCashPlayers = [];
    let registeredPlayerIds = [];
    if (isAuthorizedFloor) {
      if (Array.isArray(settings.regular_players_in_cash_games)) {
        regularCashPlayers = settings.regular_players_in_cash_games;
      } else if (minutesToLateRegClose > 0 && minutesToLateRegClose <= 45) {
        try {
          const [cashSessRes, regIdsRes] = await Promise.all([
            sb
              .from('commander_table_sessions')
              .select('id, member_id, player_name, table_number')
              .eq('venue_id', tournament.venue_id)
              .eq('status', 'active')
              .limit(100),
            sb
              .from('commander_tournament_entries')
              .select('player_id, metadata')
              .eq('tournament_id', tournamentId)
              .neq('status', 'cancelled')
              .limit(500),
          ]);
          regularCashPlayers = (cashSessRes.data || [])
            .filter((s) => s && s.member_id)
            .map((s) => ({
              player_id: String(s.member_id),
              player_name: s.player_name || 'VIP Regular',
              table_number: s.table_number ?? null,
            }));
          registeredPlayerIds = (regIdsRes.data || [])
            .flatMap((r) => [r?.player_id, r?.metadata?.member_id])
            .filter(Boolean)
            .map(String);
        } catch (vipErr) {
          console.warn('[clock.js] VIP late-reg nudge lookup skipped:', vipErr?.message || vipErr);
        }
      }
    }
    const vipEval = evaluateBubbleProtectionAndVipAlerts({
      payingPlaces: Number(tournament.paying_places) || 0,
      bubbleProtectionEnabled: Boolean(settings.bubble_protection_enabled),
      buyinAmount: Number(tournament.buyin_amount) || 0,
      regularPlayersInCashGames: regularCashPlayers,
      registeredPlayerIds,
      minutesToLateRegClose,
    });
    vipLateRegNudges = vipEval.vipLateRegNudges;
  }

  const rawFeatureMoments = (Array.isArray(settings.feature_moments) ? settings.feature_moments : []).slice(-20);
  const publicSafeFeatureMoments = fullNamesResolved
    ? rawFeatureMoments
    : rawFeatureMoments.map((m) => {
        if (!m || typeof m !== 'object') return m;
        const next = { ...m };
        if (next.player_name) next.player_name = publicAlias(next.player_name);
        if (next.opponent_name) next.opponent_name = publicAlias(next.opponent_name);
        if (next.actor_name) next.actor_name = publicAlias(next.actor_name);
        if (next.tagged_by) next.tagged_by = publicAlias(next.tagged_by);
        if ('player_id' in next) next.player_id = null;
        return next;
      });

  const wave4Telemetry = {
    pace_drift_overflow: paceDriftOverflow,
    vip_late_reg_nudges: vipLateRegNudges,
    feature_moments: publicSafeFeatureMoments,
    jurisdiction_compliance: {
      preset: settings.jurisdiction_preset || null,
      code: settings.jurisdiction_code || null,
      fee_label: settings.fee_display_label || null,
      disclosure: settings.receipt_compliance_disclosure || null,
    },
  };

  return {
    clockExtras,
    lateRegMetrics,
    wave3Telemetry,
    wave4Telemetry,
    elapsedPlayMinutes,
    tableMaxSeats,
    activePlayersNow,
    allocatedTablesNow,
    recentBusts30m,
  };
}

/** Build Wave 5 non-PII operational telemetry fields + sanitized Tag-Team & Break-Chip views. */
export function buildWave5OperationalTelemetry({
  tournament,
  settings,
  currentBlind,
  elapsedPlayMinutes,
  activePlayersNow,
  fieldEntries,
  tableMaxSeats,
  wave5LateRegMins,
  loadedEntries,
  fullNamesResolved,
  sanitizedFloorDispatchQueue,
  wave5ActivePenalties,
}) {
  const wave5MixedCfg = (settings.wave5_mixed_game && typeof settings.wave5_mixed_game === 'object')
    ? settings.wave5_mixed_game
    : {};

  return {
    floor_dispatch_queue: sanitizedFloorDispatchQueue,
    mixed_game_rotation: computeMixedGameRotationState({
      rotationKey: wave5MixedCfg.rotation_key || settings.game_variant || tournament.variant || 'horse',
      customGames: Array.isArray(wave5MixedCfg.custom_games) ? wave5MixedCfg.custom_games : null,
      mode: wave5MixedCfg.mode || 'hands',
      handsPerGame: Number(wave5MixedCfg.hands_per_game) || 8,
      minutesPerGame: Number(wave5MixedCfg.minutes_per_game) || 30,
      currentHandNumber: Number(wave5MixedCfg.current_hand_number) || 1,
      elapsedMinutes: elapsedPlayMinutes,
      dealerSelectedGame: wave5MixedCfg.dealer_selected_game || '',
    }),
    cash_floor_surge: predictCashFloorSurgeFromTournament({
      activePlayers: activePlayersNow,
      totalEntries: fieldEntries,
      minutesToLateRegClose: wave5LateRegMins,
      playersToBubble: Math.max(0, activePlayersNow - (Number(tournament.paying_places) || 0)),
      historicalCashConversionRate: Number(settings.wave5_cash_conversion_rate) || 0.28,
      avgSeatsPerCashTable: tableMaxSeats,
    }),
    late_reg_last_call: buildLateRegLastCallCampaign({
      minutesRemaining: wave5LateRegMins,
      guaranteedPool: Number(tournament.guaranteed_pool) || 0,
      currentPrizePool: Number(tournament.actual_prizepool)
        || (Math.max(0, Number(tournament.current_entries) || 0) * (Number(tournament.buyin_amount) || 0)),
      startingStack: Number(tournament.starting_chips) || 20000,
      currentBigBlind: Number(currentBlind?.big_blind) || 400,
      eligibleRegularIds: Array.isArray(settings.regular_players_in_cash_games)
        ? settings.regular_players_in_cash_games.map((p) => p?.player_id).filter(Boolean)
        : [],
      alreadyEnteredIds: loadedEntries.map((e) => e?.player_id).filter(Boolean),
    }),
    break_chip_counts: reconcileBreakChipCounts(
      (Array.isArray(settings.wave5_break_chips) ? settings.wave5_break_chips : []).map((s) => {
        if (fullNamesResolved || !s || typeof s !== 'object') return s;
        const { verified_by: _stripVerifiedBy, ...rest } = s;
        return {
          ...rest,
          player_id: null,
          player_name: publicAlias(s.player_name || 'Player'),
        };
      }),
      { totalChipsInPlay: Number(tournament.total_chips_in_play) || 0 }
    ),
    active_penalties: wave5ActivePenalties,
    tag_team_rosters: (Array.isArray(settings.wave5_tag_team) ? settings.wave5_tag_team : [])
      .filter((team) => team && typeof team === 'object')
      .map((team) => {
        const safeMembers = (Array.isArray(team.members) ? team.members : []).map((m) => {
          if (!m || typeof m !== 'object' || fullNamesResolved) return m;
          return {
            id: m.id || null,
            name: publicAlias(m.name || m.player_name || 'Partner'),
          };
        });
        const evaluated = evaluateTagTeamRosterState({
          teamId: team.team_id || team.id || '',
          members: safeMembers,
          activeMemberId: fullNamesResolved ? (team.active_member_id || null) : null,
          swapHistory: fullNamesResolved && Array.isArray(team.swap_history) ? team.swap_history : [],
          mandatoryMinSwaps: Number(team.mandatory_min_swaps ?? 1),
        });
        if (fullNamesResolved) {
          return {
            ...evaluated,
            team_name: team.team_name || null,
            table_number: team.table_number ?? null,
            members: Array.isArray(team.members) ? team.members : [],
            swap_history: Array.isArray(team.swap_history) ? team.swap_history : [],
            updated_at: team.updated_at || null,
          };
        }
        return {
          ...evaluated,
          active_member_id: null,
          active_player_name:
            evaluated.active_player_name && evaluated.active_player_name !== 'Unassigned'
              ? publicAlias(evaluated.active_player_name)
              : evaluated.active_player_name,
          team_name: team.team_name || null,
          table_number: team.table_number ?? null,
          members: (Array.isArray(team.members) ? team.members : []).map((m) => {
            if (!m || typeof m !== 'object') return m;
            return {
              name: publicAlias(m.name || m.player_name || 'Player'),
              ...(m.player_name !== undefined ? { player_name: publicAlias(m.player_name) } : {}),
            };
          }),
          swap_history: (Array.isArray(team.swap_history) ? team.swap_history : []).map((sh) => {
            if (!sh || typeof sh !== 'object') return sh;
            return {
              swapped_at: sh.swapped_at || null,
              table_number: sh.table_number ?? null,
              ...(sh.from_player_name ? { from_player_name: publicAlias(sh.from_player_name) } : {}),
              ...(sh.to_player_name ? { to_player_name: publicAlias(sh.to_player_name) } : {}),
            };
          }),
          updated_at: team.updated_at || null,
        };
      }),
  };
}

/** Build Wave 6 core metrics (excluding caller-redacted chip_race_history injected by clock.js). */
export function buildWave6BaseTelemetry({
  tournament,
  tournamentId,
  settings,
  clockState,
  currentBlind,
  allocatedTablesNow,
  tableMaxSeats,
  activePlayersNow,
  loadedEntries,
  recentBusts30m,
}) {
  const wave6TotalSeatsConfigured = Number(settings.wave6_total_seats_configured)
    || Number(tournament.max_entries)
    || (allocatedTablesNow * tableMaxSeats);
  const wave6AlternatesWaiting = loadedEntries.length > 0
    ? loadedEntries.filter((e) => String(e?.status || '').toLowerCase() === 'alternate').length
    : 0;
  const wave6AvgBustsPerHour = Number(settings.wave6_avg_busts_per_hour)
    || Math.max(1, (Number(recentBusts30m) || 0) * 2 || 12);
  const wave6SponsorAirtimeLog = Array.isArray(settings.wave6_sponsor_airtime) ? settings.wave6_sponsor_airtime : [];

  return {
    seat_availability_meter: computeLiveSeatAvailabilityMeter({
      totalSeatsConfigured: wave6TotalSeatsConfigured,
      seatedPlayers: activePlayersNow,
      alternatesWaiting: wave6AlternatesWaiting,
      avgBustsPerHour: wave6AvgBustsPerHour,
    }),
    break_sponsor_slides: Array.isArray(settings.wave6_sponsor_slides) ? settings.wave6_sponsor_slides : [],
    sponsor_rotator: selectBreakSponsorSlideAndLogAirtime({
      slides: Array.isArray(settings.wave6_sponsor_slides) ? settings.wave6_sponsor_slides : [],
      isBreak: Boolean(clockState?.on_break || currentBlind?.is_break),
      rotationIndex: Number(settings.wave6_sponsor_rotation_index ?? wave6SponsorAirtimeLog.length) || 0,
      slotSeconds: Number(settings.wave6_sponsor_slot_seconds) || 20,
    }),
    satisfaction_pulse: summarizePlayerSatisfactionPulse({
      responses: Array.isArray(settings.wave6_satisfaction_pulse) ? settings.wave6_satisfaction_pulse : [],
    }),
    realtime_channel: buildRealtimeFloorBroadcastPayload({ tournamentId }).channel,
  };
}

/** Build Wave 8 live telemetry bundle with full public PII redaction. */
export function buildWave8TelemetryBundle({
  tournament,
  settings,
  currentBlind,
  elapsedPlayMinutes,
  loadedEntries,
  serverNowMs,
  tableMaxSeats,
  fullNamesResolved,
  bountyPortion = 0,
}) {
  const wave8State = (settings.wave8_state && typeof settings.wave8_state === 'object' && !Array.isArray(settings.wave8_state))
    ? settings.wave8_state
    : {};
  const wave8BuyinToPool = Math.max(1, (Number(tournament.buyin_amount) || 0) - (Number(bountyPortion) || 0));
  const wave8LateRegTotalMins = Math.max(
    1,
    Number(wave8State.late_reg_total_minutes)
      || ((Number(tournament.late_registration_levels) || 6) * (Number(currentBlind?.duration ?? currentBlind?.duration_minutes) || 20))
  );
  const wave8LateRegElapsedMins = Math.max(
    1,
    Math.min(wave8LateRegTotalMins, Number(elapsedPlayMinutes) || 1)
  );
  const wave8OverlayVelocity = computeGuaranteeOverlayVelocity({
    guaranteed_pool: Number(tournament.guaranteed_pool) || 0,
    buyin_to_pool: wave8BuyinToPool,
    buyin_amount: Number(tournament.buyin_amount) || 0,
    current_entries: Math.max(0, Number(tournament.current_entries) || loadedEntries.length || 0),
    late_reg_elapsed_minutes: wave8LateRegElapsedMins,
    late_reg_total_minutes: wave8LateRegTotalMins,
    historical_late_surge_multiplier: Number(wave8State.historical_late_surge_multiplier) || 1.15,
  });
  const wave8RawAlternates = loadedEntries
    .filter((e) => String(e?.status || '').toLowerCase() === 'alternate')
    .map((e) => ({
      id: String(e.id),
      player_name: e.player_name || 'Alternate',
      status: 'waiting',
      added_at: e.created_at || null,
    }));
  const wave8RawAlternatesQueue = evaluateAlternatesQueue(wave8RawAlternates, {
    now_ms: serverNowMs,
    callout_window_seconds: Number(wave8State.callout_window_seconds) || 300,
    open_seats: Math.max(0, Number(settings.wave5_open_seats) || 0),
  });
  const wave8AlternatesQueue = fullNamesResolved
    ? wave8RawAlternatesQueue
    : {
        ...wave8RawAlternatesQueue,
        next_to_call: (wave8RawAlternatesQueue.next_to_call || []).map((a) => ({
          ...a,
          player_name: publicAlias(a.player_name),
          phone: '',
        })),
        items: (wave8RawAlternatesQueue.items || []).map((a) => ({
          ...a,
          player_name: publicAlias(a.player_name),
          phone: '',
        })),
      };
  const wave8MysteryRaw = (wave8State.mystery_bounty_podium && typeof wave8State.mystery_bounty_podium === 'object' && !Array.isArray(wave8State.mystery_bounty_podium))
    ? wave8State.mystery_bounty_podium
    : computeMysteryBountyPodiumState(
        Array.isArray(wave8State.mystery_bounty_envelopes) ? wave8State.mystery_bounty_envelopes : [],
        wave8State.last_mystery_reveal || null
      );
  const wave8MysteryPodium = fullNamesResolved
    ? wave8MysteryRaw
    : {
        ...wave8MysteryRaw,
        active_reveal: wave8MysteryRaw?.active_reveal
          ? { ...wave8MysteryRaw.active_reveal, player_name: publicAlias(wave8MysteryRaw.active_reveal.player_name) }
          : null,
      };
  const wave8RawTda = evaluateTdaPenaltyAndRuling(
    Array.isArray(wave8State.tda_penalties) ? wave8State.tda_penalties : [],
    { table_players: tableMaxSeats }
  );
  const wave8TdaRulings = fullNamesResolved
    ? wave8RawTda
    : {
        ...wave8RawTda,
        active_penalties: (wave8RawTda.active_penalties || []).map((p) => ({
          ...p,
          player_name: publicAlias(p.player_name),
        })),
        repeat_offenders: (wave8RawTda.repeat_offenders || []).map((n) => publicAlias(n)),
        rulings: (wave8RawTda.rulings || []).map((p) => ({
          ...p,
          player_name: publicAlias(p.player_name),
        })),
      };
  const wave8MediaAll = Array.isArray(wave8State.media_updates) ? wave8State.media_updates : [];
  const wave8MediaUpdates = (fullNamesResolved
    ? wave8MediaAll
    : wave8MediaAll.filter((m) => m && m.public_visible !== false)
  ).slice(0, 50);
  const wave8CurrencyCode = String(wave8State.currency_fx?.source_currency || settings.currency || 'USD').toUpperCase();
  const wave8TargetCurrencyCode = String(wave8State.currency_fx?.target_currency || wave8CurrencyCode).toUpperCase();
  const wave8CurrencyFx = formatTournamentCurrencyAndFx(
    Number(tournament.actual_prizepool) || Number(tournament.guaranteed_pool) || Number(tournament.buyin_amount) || 0,
    wave8CurrencyCode,
    wave8TargetCurrencyCode,
    { fx_rate: Number(wave8State.currency_fx?.fx_rate) || 0 }
  );
  return {
    overlay_velocity: wave8OverlayVelocity,
    alternates_queue: wave8AlternatesQueue,
    mystery_bounty_podium: wave8MysteryPodium,
    tda_rulings: wave8TdaRulings,
    media_updates: wave8MediaUpdates,
    currency_fx: wave8CurrencyFx,
  };
}

/** Fire-and-forget Wave 6 sub-250ms Supabase Realtime floor event broadcast. */
export function broadcastWave6FloorEvent(rawOpts) {
  try {
    const envelope = buildRealtimeFloorBroadcastPayload(rawOpts);
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!supabaseUrl || !serviceKey || typeof fetch !== 'function') {
      return Promise.resolve(envelope);
    }
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 2000) : null;
    if (timer && typeof timer.unref === 'function') timer.unref();

    const body = JSON.stringify({
      messages: [
        {
          topic: envelope.channel,
          event: envelope.event,
          payload: {
            ...envelope,
            ts: Date.now(),
          },
        },
      ],
    });

    return Promise.resolve(
      fetch(`${supabaseUrl}/realtime/v1/api/broadcast`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: serviceKey,
          Authorization: `Bearer ${serviceKey}`,
        },
        body,
        ...(controller ? { signal: controller.signal } : {}),
      })
    )
      .catch(() => {})
      .finally(() => {
        if (timer) clearTimeout(timer);
      })
      .then(() => envelope);
  } catch {
    return Promise.resolve(null);
  }
}

/** Sub-handler for Wave 4 `tag_feature_moment` (staff + paired table tablets). */
export async function executeTagFeatureMoment({ sb, req, res, tournamentId, caller }) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    const body = req.body || {};
    const { data: tournament, error: fetchError } = await sb
      .from('commander_tournaments')
      .select('id, venue_id, name, status, current_level, blind_structure, settings, updated_at')
      .eq('id', tournamentId)
      .maybeSingle();

    if (fetchError || !tournament) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Not Found' },
      });
    }

    if (caller.access === 'staff') {
      if (denyCrossVenue(res, caller.staff, tournament)) return;
    } else if (String(caller.venueId ?? '') !== String(tournament.venue_id ?? '')) {
      return res.status(403).json({
        success: false,
        error: { code: 'VENUE_MISMATCH', message: 'Device Credential Is Locked To Another Venue' },
      });
    }

    const rawTableNum = body.table_number;
    const hasExplicitTable = rawTableNum !== undefined && rawTableNum !== null && rawTableNum !== '';
    if (caller.access === 'device' && hasExplicitTable && denyWrongDeviceTable(res, caller, rawTableNum)) {
      return;
    }
    const tableNumber = hasExplicitTable
      ? Number(rawTableNum)
      : (caller.tableNumber != null ? Number(caller.tableNumber) : null);
    if (hasExplicitTable && (!Number.isInteger(tableNumber) || tableNumber <= 0)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'table_number Must Be A Positive Integer' },
      });
    }

    const momentType = typeof body.moment_type === 'string' && body.moment_type.trim()
      ? body.moment_type.trim().slice(0, 64)
      : 'notable_pot';
    const summary = typeof body.summary === 'string' ? body.summary.trim().slice(0, 500) : '';
    if (!summary && !body.moment_type) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Feature Moment Summary Or moment_type Required' },
      });
    }
    const playerName = typeof body.player_name === 'string' && body.player_name.trim()
      ? body.player_name.trim().slice(0, 120)
      : null;
    const structureRows = parseBlindStructure(tournament.blind_structure);
    const resolvedLevel = body.level !== undefined && body.level !== null && body.level !== ''
      ? Number(body.level)
      : (displayLevelNumber(structureRows, Number(tournament.current_level) || 0) || 1);

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const moment = {
      id: `fm_${nowMs}_${Math.random().toString(36).slice(2, 7)}`,
      moment_type: momentType,
      table_number: Number.isFinite(tableNumber) ? tableNumber : null,
      player_name: playerName,
      summary: summary || momentType,
      level: Number.isFinite(resolvedLevel) ? resolvedLevel : 1,
      created_at: nowIso,
    };

    let nextMoments = [];
    const patched = await applyTournamentSettingsPatch(sb, {
      tournamentId,
      venueId: tournament.venue_id,
      computePatch: (fresh) => {
        const prev = Array.isArray(fresh.feature_moments) ? fresh.feature_moments : [];
        nextMoments = [...prev, moment].slice(-100);
        return { feature_moments: nextMoments };
      },
    });
    if (patched.notFound) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    }
    if (patched.conflict) {
      return res.status(409).json({
        success: false,
        error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' },
      });
    }
    if (patched.error) {
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Save Feature Moment' },
      });
    }

    broadcastTableSync({
      venueId: tournament.venue_id,
      tournamentId,
      tableNumber: moment.table_number,
      reason: 'feature_moment_tagged',
    });

    return res.status(200).json({
      success: true,
      data: {
        moment,
        feature_moments: nextMoments,
      },
    });
  } catch (err) {
    console.warn('[clock.js] tag_feature_moment exception:', err?.message || err);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Tag Feature Moment' },
    });
  }
}

/** Sub-handler for Wave 5/6/8 table-tablet or staff actions (`floor_dispatch_ticket`, `advance_mixed_game`, `submit_break_chips`, `tag_team_swap`, `record_chip_race`, `record_satisfaction_pulse`, `record_tda_penalty` serve/decrement). */
export async function executeWave5TabletOrStaffSubAction({
  sb,
  req,
  res,
  tournamentId,
  tournament,
  caller,
  action,
  tableNumber,
  hasExplicitTable,
  nowMs,
}) {
  const body = req.body || {};

  if (action === 'floor_dispatch_ticket') {
    const clientTicket = (body.ticket && typeof body.ticket === 'object' && !Array.isArray(body.ticket))
      ? body.ticket
      : null;
    const ticketTableNum = (clientTicket?.table_number != null && Number.isInteger(Number(clientTicket.table_number)) && Number(clientTicket.table_number) > 0)
      ? Number(clientTicket.table_number)
      : tableNumber;
    if (caller.access === 'device' && clientTicket?.table_number != null && denyWrongDeviceTable(res, caller, ticketTableNum)) {
      return;
    }
    const requestedBy = clientTicket?.requested_by
      || body.requested_by
      || (caller.access === 'staff' ? (caller.staff?.name || caller.staff?.display_name || 'Floor Staff') : `Table ${ticketTableNum} Tablet`);
    const builtTicket = buildFloorDispatchTicket({
      tableNumber: ticketTableNum,
      category: clientTicket?.category || body.category || 'floor_call',
      requestedBy,
      notes: clientTicket?.notes ?? body.notes ?? '',
      rulingCode: clientTicket?.ruling_code ?? body.ruling_code ?? '',
      rulingSummary: clientTicket?.ruling_summary ?? body.ruling_summary ?? '',
      nowMs: Number(clientTicket?.created_at_ms) || nowMs,
    });
    const clientTicketId = typeof clientTicket?.id === 'string' && clientTicket.id.trim()
      ? clientTicket.id.trim().slice(0, 64)
      : null;
    const ticket = clientTicketId ? { ...builtTicket, id: clientTicketId } : builtTicket;

    let nextTickets = [];
    const patched = await applyTournamentSettingsPatch(sb, {
      tournamentId,
      venueId: tournament.venue_id,
      computePatch: (fresh) => {
        const prev = Array.isArray(fresh.wave5_floor_dispatch) ? fresh.wave5_floor_dispatch : [];
        nextTickets = [...prev.filter((t) => !t || String(t.id) !== String(ticket.id)), ticket].slice(-200);
        return { wave5_floor_dispatch: nextTickets };
      },
    });
    if (patched.notFound) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    if (patched.conflict) return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' } });
    if (patched.error) return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Save Floor Dispatch Ticket' } });

    broadcastTableSync({
      venueId: tournament.venue_id,
      tournamentId,
      tableNumber: ticket.table_number,
      reason: 'wave5_floor_dispatch',
    });
    broadcastWave6FloorEvent({
      tournamentId,
      eventType: 'floor_dispatch_ticket',
      tableNumber: ticket.table_number,
      payload: {
        ticket_id: ticket.id,
        category: ticket.category,
        table_number: ticket.table_number,
      },
    });

    return res.status(200).json({
      success: true,
      data: {
        ticket,
        floor_dispatch_queue: summarizeFloorDispatchQueue(nextTickets, { nowMs }),
      },
    });
  }

  if (action === 'advance_mixed_game') {
    let nextMixed = null;
    const patched = await applyTournamentSettingsPatch(sb, {
      tournamentId,
      venueId: tournament.venue_id,
      computePatch: (fresh) => {
        const prev = (fresh.wave5_mixed_game && typeof fresh.wave5_mixed_game === 'object')
          ? fresh.wave5_mixed_game
          : {};
        const prevHand = Math.max(1, Number(prev.current_hand_number) || 1);
        const inc = body.increment_hands !== undefined ? Number(body.increment_hands) : 1;
        const nextHand = body.current_hand_number !== undefined
          ? Math.max(1, Number(body.current_hand_number) || 1)
          : Math.max(1, prevHand + (Number.isFinite(inc) ? inc : 1));
        const { custom_games: prevGames, ...prevRest } = prev;
        const rotationKey = body.rotation_key ?? prev.rotation_key ?? fresh.game_variant ?? tournament.variant ?? 'horse';
        const games = WAVE5_MIXED_GAME_ROTATIONS[String(rotationKey).toLowerCase()]
          ? null
          : (Array.isArray(body.custom_games) ? body.custom_games : (rotationKey === prev.rotation_key ? prevGames : null));
        nextMixed = {
          ...prevRest,
          rotation_key: rotationKey,
          ...(Array.isArray(games) ? { custom_games: games.slice(0, 20).map((g) => String(g).slice(0, 60)) } : {}),
          mode: body.mode ?? prev.mode ?? 'hands',
          hands_per_game: Number(body.hands_per_game ?? prev.hands_per_game ?? 8) || 8,
          minutes_per_game: Number(body.minutes_per_game ?? prev.minutes_per_game ?? 30) || 30,
          current_hand_number: nextHand,
          dealer_selected_game: body.dealer_selected_game !== undefined
            ? String(body.dealer_selected_game || '')
            : (prev.dealer_selected_game || ''),
          updated_at: new Date(nowMs).toISOString(),
        };
        return { wave5_mixed_game: nextMixed };
      },
    });
    if (patched.notFound) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    if (patched.conflict) return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' } });
    if (patched.error) return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Advance Mixed Game Rotation' } });

    const startMs = tournament.actual_start ? Date.parse(tournament.actual_start) : NaN;
    const elapsedMins = Number.isFinite(startMs) && nowMs > startMs ? Math.round((nowMs - startMs) / 60000) : 0;
    const rotationState = computeMixedGameRotationState({
      rotationKey: nextMixed.rotation_key,
      customGames: nextMixed.custom_games || null,
      mode: nextMixed.mode,
      handsPerGame: nextMixed.hands_per_game,
      minutesPerGame: nextMixed.minutes_per_game,
      currentHandNumber: nextMixed.current_hand_number,
      elapsedMinutes: elapsedMins,
      dealerSelectedGame: nextMixed.dealer_selected_game,
    });

    broadcastTableSync({
      venueId: tournament.venue_id,
      tournamentId,
      tableNumber: hasExplicitTable ? tableNumber : null,
      reason: 'wave5_mixed_game_advanced',
    });
    broadcastWave6FloorEvent({
      tournamentId,
      eventType: 'advance_mixed_game',
      tableNumber: hasExplicitTable ? tableNumber : 0,
      payload: {
        current_game: rotationState?.current_game || null,
        next_game: rotationState?.next_game || null,
        current_hand_number: nextMixed.current_hand_number,
      },
    });

    return res.status(200).json({
      success: true,
      data: {
        mixed_game_config: nextMixed,
        mixed_game_rotation: rotationState,
      },
    });
  }

  if (action === 'submit_break_chips') {
    const verifier = caller.access === 'staff' ? (caller.staff?.id || 'staff') : `tablet:${tableNumber}`;
    const submittedAt = new Date(nowMs).toISOString();
    const rawBatch = Array.isArray(body.submissions) ? body.submissions : null;
    let incomingSubmissions = [];

    if (rawBatch) {
      for (const item of rawBatch.slice(0, 200)) {
        if (!item || typeof item !== 'object') continue;
        const itemTableRaw = item.table_number;
        const hasItemTable = itemTableRaw !== undefined && itemTableRaw !== null && itemTableRaw !== '';
        if (caller.access === 'device' && hasItemTable && denyWrongDeviceTable(res, caller, itemTableRaw)) {
          return;
        }
        const itemTable = (hasItemTable && Number.isInteger(Number(itemTableRaw)) && Number(itemTableRaw) > 0)
          ? Number(itemTableRaw)
          : tableNumber;
        incomingSubmissions.push({
          player_id: item.player_id || null,
          player_name: String(item.player_name || 'Player').trim().slice(0, 120),
          table_number: itemTable,
          chip_count: Math.max(0, Number(item.chip_count) || 0),
          dealer_verified: true,
          verified_by: verifier,
          submitted_at: submittedAt,
        });
      }
      if (incomingSubmissions.length === 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'submissions Must Contain At Least One Valid Chip Count Entry' },
        });
      }
    } else {
      incomingSubmissions = [{
        player_id: body.player_id || null,
        player_name: String(body.player_name || 'Player').trim().slice(0, 120),
        table_number: tableNumber,
        chip_count: Math.max(0, Number(body.chip_count) || 0),
        dealer_verified: true,
        verified_by: verifier,
        submitted_at: submittedAt,
      }];
    }

    let nextBreakChips = [];
    const patched = await applyTournamentSettingsPatch(sb, {
      tournamentId,
      venueId: tournament.venue_id,
      computePatch: (fresh) => {
        const prev = Array.isArray(fresh.wave5_break_chips) ? fresh.wave5_break_chips : [];
        const keyOf = (s) => (s?.player_id ? `id:${s.player_id}` : `name:${String(s?.player_name || '').toLowerCase()}|t:${Number(s?.table_number) || 0}`);
        const byKey = new Map();
        for (const p of prev) {
          if (p && typeof p === 'object') byKey.set(keyOf(p), p);
        }
        for (const sub of incomingSubmissions) {
          byKey.set(keyOf(sub), sub);
        }
        nextBreakChips = Array.from(byKey.values()).slice(-500);
        return { wave5_break_chips: nextBreakChips };
      },
    });
    if (patched.notFound) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    if (patched.conflict) return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' } });
    if (patched.error) return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Save Break Chip Count' } });

    broadcastTableSync({
      venueId: tournament.venue_id,
      tournamentId,
      tableNumber: incomingSubmissions[0]?.table_number ?? tableNumber,
      reason: 'wave5_break_chips_verified',
    });

    return res.status(200).json({
      success: true,
      data: {
        coverage: await publishTournamentCoverage(sb, tournamentId, tournament.venue_id),
        submission: incomingSubmissions[0] || null,
        submissions: incomingSubmissions,
        break_chip_counts: reconcileBreakChipCounts(nextBreakChips, {
          totalChipsInPlay: Number(tournament.total_chips_in_play) || 0,
        }),
      },
    });
  }

  if (action === 'tag_team_swap') {
    const teamId = String(body.team_id || body.entry_id || body.team_name || '').trim().slice(0, 80);
    if (!teamId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'team_id Is Required For tag_team_swap' },
      });
    }
    const rawMembers = Array.isArray(body.members)
      ? body.members
          .filter((m) => m && typeof m === 'object' && (m.id || m.player_id || m.name || m.player_name))
          .slice(0, 8)
          .map((m, idx) => ({
            id: String(m.id || m.player_id || `member_${idx + 1}`).trim().slice(0, 80),
            name: String(m.name || m.player_name || `Teammate ${idx + 1}`).trim().slice(0, 120),
          }))
      : null;
    const requestedActiveId = body.active_member_id ?? body.next_member_id ?? body.to_member_id ?? null;
    const actor = caller.access === 'staff' ? (caller.staff?.id || 'staff') : `tablet:${tableNumber}`;
    const swapNotes = String(body.notes || body.reason || '').trim().slice(0, 200);
    const nowIso = new Date(nowMs).toISOString();

    let updatedTeam = null;
    let evaluatedState = null;
    let nextTagTeams = [];

    const patched = await applyTournamentSettingsPatch(sb, {
      tournamentId,
      venueId: tournament.venue_id,
      computePatch: (fresh) => {
        const prevList = Array.isArray(fresh.wave5_tag_team) ? fresh.wave5_tag_team : [];
        const existing = prevList.find((t) => t && String(t.team_id) === teamId) || null;
        const members = (rawMembers && rawMembers.length > 0)
          ? rawMembers
          : (Array.isArray(existing?.members) ? existing.members : []);
        const prevActiveId = existing?.active_member_id ?? members[0]?.id ?? null;
        let nextActiveId = requestedActiveId != null && String(requestedActiveId).trim()
          ? String(requestedActiveId).trim()
          : prevActiveId;
        if ((requestedActiveId == null || !String(requestedActiveId).trim()) && members.length >= 2) {
          const curIdx = members.findIndex((m) => String(m.id) === String(prevActiveId));
          nextActiveId = members[(curIdx + 1) % members.length]?.id || members[0].id;
        }
        const prevHistory = Array.isArray(existing?.swap_history) ? existing.swap_history : [];
        const didSwap = Boolean(nextActiveId && (
          (prevActiveId && String(nextActiveId) !== String(prevActiveId))
          || body.record_swap === true
          || (existing && prevActiveId == null)
        ));
        const swapHistory = didSwap
          ? [
              ...prevHistory,
              {
                swapped_at: nowIso,
                from_member_id: prevActiveId || null,
                to_member_id: nextActiveId,
                table_number: tableNumber,
                recorded_by: actor,
                ...(swapNotes ? { notes: swapNotes } : {}),
              },
            ].slice(-100)
          : prevHistory;
        const mandatoryMinSwaps = body.mandatory_min_swaps !== undefined
          ? Math.max(0, Number(body.mandatory_min_swaps) || 0)
          : Math.max(0, Number(existing?.mandatory_min_swaps ?? 1) || 0);
        evaluatedState = evaluateTagTeamRosterState({
          teamId,
          members,
          activeMemberId: nextActiveId,
          swapHistory,
          mandatoryMinSwaps,
        });
        updatedTeam = {
          team_id: teamId,
          team_name: String(body.team_name || existing?.team_name || teamId).trim().slice(0, 120),
          table_number: tableNumber,
          members,
          active_member_id: evaluatedState.active_member_id,
          swap_history: swapHistory,
          mandatory_min_swaps: mandatoryMinSwaps,
          updated_at: nowIso,
          updated_by: actor,
        };
        nextTagTeams = [
          ...prevList.filter((t) => !t || String(t.team_id) !== teamId),
          updatedTeam,
        ].slice(-200);
        return { wave5_tag_team: nextTagTeams };
      },
    });
    if (patched.notFound) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    if (patched.conflict) return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' } });
    if (patched.error) return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Save Tag-Team Swap' } });

    broadcastTableSync({
      venueId: tournament.venue_id,
      tournamentId,
      tableNumber,
      reason: 'wave5_tag_team_swap',
    });

    return res.status(200).json({
      success: true,
      data: {
        team: updatedTeam,
        roster_state: evaluatedState,
        tag_team_rosters: nextTagTeams,
      },
    });
  }

  if (action === 'record_chip_race') {
    if (!Array.isArray(body.seats) || body.seats.length === 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Non-Empty Seats Array Is Required For Chip Race Audit' },
      });
    }
    const audit = computeChipRaceAudit({
      retiringDenom: body.retiring_denom ?? body.retiringDenom,
      nextDenom: body.next_denom ?? body.nextDenom,
      seats: body.seats,
    });
    const actor = caller.access === 'staff' ? (caller.staff?.id || 'staff') : `tablet:${tableNumber}`;
    const raceRecord = {
      id: String(body.race_id || `race_${nowMs}_${Math.random().toString(36).slice(2, 7)}`).slice(0, 64),
      table_number: tableNumber,
      recorded_at: new Date(nowMs).toISOString(),
      recorded_by: actor,
      ...audit,
    };
    let nextRaces = [];
    const patched = await applyTournamentSettingsPatch(sb, {
      tournamentId,
      venueId: tournament.venue_id,
      computePatch: (fresh) => {
        const prev = Array.isArray(fresh.wave6_chip_races) ? fresh.wave6_chip_races : [];
        nextRaces = [...prev.filter((r) => !r || String(r.id) !== String(raceRecord.id)), raceRecord].slice(-200);
        return { wave6_chip_races: nextRaces };
      },
    });
    if (patched.notFound) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    if (patched.conflict) return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' } });
    if (patched.error) return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Persist Chip Race Audit' } });

    broadcastTableSync({
      venueId: tournament.venue_id,
      tournamentId,
      tableNumber,
      reason: 'wave6_chip_race_recorded',
    });

    return res.status(200).json({
      success: true,
      data: {
        chip_race: raceRecord,
        chip_race_history: nextRaces,
      },
    });
  }

  if (action === 'record_satisfaction_pulse') {
    const actor = caller.access === 'staff' ? (caller.staff?.id || 'staff') : `tablet:${tableNumber}`;
    const pulseEntry = {
      id: String(body.pulse_id || `pulse_${nowMs}_${Math.random().toString(36).slice(2, 7)}`).slice(0, 64),
      rating: body.rating != null ? Number(body.rating) : null,
      structure_rating: body.structure_rating != null ? Number(body.structure_rating) : (body.rating != null ? Number(body.rating) : 5),
      dealers_rating: body.dealers_rating != null ? Number(body.dealers_rating) : (body.rating != null ? Number(body.rating) : 5),
      room_rating: body.room_rating != null ? Number(body.room_rating) : (body.rating != null ? Number(body.rating) : 5),
      comment: String(body.comment || '').trim().slice(0, 300),
      table_number: hasExplicitTable ? tableNumber : null,
      recorded_at: new Date(nowMs).toISOString(),
      recorded_by: actor,
    };
    let nextResponses = [];
    const patched = await applyTournamentSettingsPatch(sb, {
      tournamentId,
      venueId: tournament.venue_id,
      computePatch: (fresh) => {
        const prev = Array.isArray(fresh.wave6_satisfaction_pulse) ? fresh.wave6_satisfaction_pulse : [];
        nextResponses = [...prev.filter((r) => !r || String(r.id) !== String(pulseEntry.id)), pulseEntry].slice(-500);
        return { wave6_satisfaction_pulse: nextResponses };
      },
    });
    if (patched.notFound) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    if (patched.conflict) return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' } });
    if (patched.error) return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Persist Satisfaction Pulse' } });

    return res.status(200).json({
      success: true,
      data: {
        pulse: pulseEntry,
        satisfaction_pulse: summarizePlayerSatisfactionPulse({ responses: nextResponses }),
      },
    });
  }

  if (action === 'record_tda_penalty') {
    const op = String(body.operation || body.mode || '').toLowerCase();
    const targetPenaltyId = String(body.penalty_id || body.id || '').trim();
    if (!['serve_hand', 'decrement'].includes(op) || !targetPenaltyId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid penalty_id And serve_hand/decrement Operation Required' },
      });
    }
    const nowIso = new Date(nowMs).toISOString();
    const delta = Math.max(1, Math.round(Number(body.hands_served ?? 1) || 1));
    const tablePlayers = Number(body.table_players ?? tournament.settings?.table_max) || 9;
    let foundPenalty = false;
    let wrongTable = false;
    let resolvedTableNum = tableNumber;
    let evaluated = null;
    const patched = await applyTournamentSettingsPatch(sb, {
      tournamentId,
      venueId: tournament.venue_id,
      computePatch: (fresh) => {
        foundPenalty = false;
        wrongTable = false;
        const prevW8 = (fresh.wave8_state && typeof fresh.wave8_state === 'object' && !Array.isArray(fresh.wave8_state))
          ? fresh.wave8_state
          : {};
        const prevList = Array.isArray(prevW8.tda_penalties) ? [...prevW8.tda_penalties] : [];
        const target = prevList.find((p) => p && String(p.id) === targetPenaltyId) || null;
        if (!target) return {};
        foundPenalty = true;
        const targetTable = Number(target.table_number) || 0;
        if (caller.access === 'device' && targetTable !== Number(caller.tableNumber)) {
          wrongTable = true;
          return {};
        }
        resolvedTableNum = targetTable > 0 ? targetTable : tableNumber;
        const nextPenalties = prevList.map((p) => {
          if (!p || String(p.id) !== targetPenaltyId) return p;
          return {
            ...p,
            missed_hands_served: Math.max(0, Number(p.missed_hands_served ?? p.served_missed_hands ?? 0) + delta),
            updated_at: nowIso,
          };
        });
        evaluated = evaluateTdaPenaltyAndRuling(nextPenalties, { table_players: tablePlayers });
        return {
          wave8_state: {
            ...prevW8,
            tda_penalties: nextPenalties,
          },
        };
      },
    });
    if (patched.notFound) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    if (patched.conflict) return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' } });
    if (patched.error) return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Update TDA Penalty Hand Count' } });
    if (!foundPenalty) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'TDA Penalty Not Found' } });
    if (wrongTable) {
      return res.status(403).json({
        success: false,
        error: { code: 'TABLE_MISMATCH', message: 'Penalty Does Not Belong To This Table Tablet' },
      });
    }

    broadcastTableSync({
      venueId: tournament.venue_id,
      tournamentId,
      tableNumber: resolvedTableNum,
      reason: 'wave8_tda_penalty_hand_served',
    });

    return res.status(200).json({
      success: true,
      data: {
        tda_rulings: evaluated,
        served_penalty_id: targetPenaltyId,
        table_number: resolvedTableNum,
        action: 'record_tda_penalty',
      },
    });
  }

  return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Unsupported Wave 5/6 Action' } });
}

/** Sub-handler for Wave 3 director settings actions (`fleet_shot_clock_activate`, `fleet_time_bank_grant`, `apply_heads_up_halve`, `table_break_ready`, `broadcast_preset_announcement`). */
export async function executeWave3SettingsSubAction({
  sb,
  req,
  res,
  action,
  tournamentId,
  tournament,
  staff,
  settings,
  clockState,
  isCurrentlyRunning,
  ACTIVE_STATES,
}) {
  const body = req.body || {};
  const toolForAction = {
    fleet_shot_clock_activate: 'shot_clock_fleet',
    fleet_time_bank_grant: 'shot_clock_fleet',
    apply_heads_up_halve: 'final_table_rollback',
    table_break_ready: 'restart_gate',
    broadcast_preset_announcement: 'floor_pa_deck',
  }[action];

  if (!isToolOn(await fetchTournamentToolSwitches(sb, tournament.venue_id), toolForAction)) {
    return res.status(403).json(TOOL_OFF_BODY(toolForAction));
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const nextSettings = { ...settings };
  let nextBlindStructure = null;
  let responseExtra = {};
  let computePatch = null;

  if (action === 'fleet_shot_clock_activate') {
    const requestedClock = Object.fromEntries(
      ['seconds', 'time_bank_chips', 'time_bank_seconds']
        .filter((field) => body[field] !== undefined)
        .map((field) => [field, body[field]])
    );
    const shotClockError = validateTournamentShotClockSettings({ shot_clock: requestedClock });
    if (shotClockError) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: shotClockError } });
    }
    computePatch = (fresh) => {
      requireTournamentShotClock(fresh);
      const baseShotClock = normalizeShotClockConfig({ ...tournament, settings: fresh });
      const nextShotClock = {
        ...baseShotClock,
        ...requestedClock,
        device_target: 'table_tablet',
      };
      responseExtra = { fleet_shot_clock: { active: true, shot_clock: nextShotClock } };
      return {
        fleet_shot_clock_active: true,
        shot_clock_enabled: true,
        shot_clock_seconds: nextShotClock.seconds,
        shot_clock_time_banks: nextShotClock.time_bank_chips,
        shot_clock_time_bank_seconds: nextShotClock.time_bank_seconds,
        shot_clock: nextShotClock,
      };
    };
  } else if (action === 'fleet_time_bank_grant') {
    const grantCount = body.count === undefined ? 1 : body.count;
    if (!Number.isInteger(grantCount) || grantCount < 1 || grantCount > 20) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Time Bank Grant Must Be A Whole Number From 1 To 20' } });
    }
    const grantReason = (typeof body.reason === 'string' && body.reason.trim())
      ? body.reason.trim().slice(0, 200)
      : 'Director Time Bank Grant';
    const grant = {
      id: `tbg_${nowMs}`,
      count: grantCount,
      reason: grantReason,
      granted_at: nowIso,
      granted_by: staff.display_name || staff.name || null,
    };
    computePatch = (fresh) => {
      requireTournamentShotClock(fresh);
      const prevGrants = Array.isArray(fresh.global_time_bank_grants) ? fresh.global_time_bank_grants : [];
      const nextGrants = [...prevGrants, grant].slice(-100);
      responseExtra = { grant, time_bank_grants: nextGrants };
      return { global_time_bank_grants: nextGrants };
    };
  } else if (action === 'apply_heads_up_halve') {
    if (!ACTIVE_STATES.includes(tournament.status)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Active' },
      });
    }
    const structureRows = parseBlindStructure(tournament.blind_structure);
    const curIdx = Math.max(0, Math.min(structureRows.length - 1, Number(tournament.current_level) || 0));
    const curRow = structureRows[curIdx];
    if (!curRow) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'No Active Blind Level To Halve' },
      });
    }
    const origMinutes = Math.max(1, Number(curRow.duration ?? curRow.duration_minutes ?? 20));
    const halvedMinutes = Math.max(5, Math.round(origMinutes / 2));
    nextBlindStructure = structureRows.map((row, idx) => {
      if (idx < curIdx || row?.is_break) return row;
      if (idx === curIdx || body.halve_remaining_levels === true) {
        const m = Math.max(1, Number(row.duration ?? row.duration_minutes ?? origMinutes));
        const nextM = Math.max(5, Math.round(m / 2));
        return { ...row, duration: nextM };
      }
      return row;
    });

    const origDurationMs = origMinutes * 60 * 1000;
    const newDurationMs = halvedMinutes * 60 * 1000;
    const refMs = (!clockState.isRunning && clockState.pausedAt)
      ? new Date(clockState.pausedAt).getTime()
      : nowMs;
    let currentRemainingMs = origDurationMs;
    if (clockState.levelStartedAt) {
      const startedMs = new Date(clockState.levelStartedAt).getTime();
      const elapsedMs = refMs - startedMs - (clockState.pausedDuration || 0);
      currentRemainingMs = Math.max(0, origDurationMs - elapsedMs);
    }
    const halvedRemainingMs = Math.min(newDurationMs, Math.max(60 * 1000, Math.round(currentRemainingMs / 2)));
    const nextLevelStartedAt = new Date(nowMs - newDurationMs + halvedRemainingMs).toISOString();
    const nextClockState = {
      ...clockState,
      isRunning: isCurrentlyRunning,
      levelStartedAt: nextLevelStartedAt,
      pausedAt: tournament.status === 'paused' ? nowIso : null,
      pausedDuration: 0,
    };
    nextSettings.clock_state = nextClockState;
    nextSettings.heads_up_halved_at = nowIso;
    responseExtra = {
      halved_duration_minutes: halvedMinutes,
      remaining_seconds: Math.floor(halvedRemainingMs / 1000),
      clock: nextClockState,
    };
  } else if (action === 'table_break_ready') {
    const tableNum = Number(body.table_number);
    if (!Number.isInteger(tableNum) || tableNum <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Positive table_number Required' },
      });
    }
    const checkEntry = {
      dealer_seated: Boolean(body.dealer_seated),
      color_up_verified: Boolean(body.color_up_verified),
      bags_unbagged: Boolean(body.bags_unbagged),
      updated_at: nowIso,
      updated_by: staff.display_name || staff.name || null,
    };
    const breakItemId = body.item_id ? String(body.item_id).trim() : (body.break_id ? String(body.break_id).trim() : '');
    computePatch = (fresh) => {
      const prevChecks = (fresh.break_readiness_checks && typeof fresh.break_readiness_checks === 'object' && !Array.isArray(fresh.break_readiness_checks))
        ? fresh.break_readiness_checks
        : {};
      const nextChecks = { ...prevChecks, [String(tableNum)]: checkEntry };
      const prevReadyBreaks = Array.isArray(fresh.wave7_ready_table_breaks) ? fresh.wave7_ready_table_breaks : [];
      const nextReadyBreaks = prevReadyBreaks.filter((b) => {
        if (!b || typeof b !== 'object') return false;
        if (breakItemId && String(b.id) === breakItemId) return false;
        if (Number(b.table_number) === tableNum) return false;
        return true;
      });
      responseExtra = { table_number: tableNum, break_readiness: nextChecks, ready_table_breaks: nextReadyBreaks };
      return {
        break_readiness_checks: nextChecks,
        wave7_ready_table_breaks: nextReadyBreaks,
      };
    };
  } else if (action === 'broadcast_preset_announcement') {
    const presetId = typeof body.preset_id === 'string' ? body.preset_id.trim() : '';
    const preset = presetId ? PRESET_FLOOR_ANNOUNCEMENTS.find((p) => p.id === presetId) : null;
    const customMessage = typeof body.message === 'string' ? body.message.trim() : '';
    const messageText = preset ? preset.message : customMessage.slice(0, 500);
    if (!messageText) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid preset_id Or Message Text Required' },
      });
    }
    const rawType = typeof body.type === 'string' && /^[a-z_]{1,32}$/.test(body.type)
      ? body.type
      : null;
    const durationSec = Math.min(3600, Math.max(10, Number(body.duration_seconds) || 60));
    const announcement = {
      id: preset ? preset.id : `custom_${nowMs}`,
      type: preset ? preset.type : (rawType || 'announcement'),
      message: messageText,
      text: messageText,
      updated_at: nowIso,
      created_at: nowIso,
      expires_at: new Date(nowMs + durationSec * 1000).toISOString(),
    };
    nextSettings.current_message = announcement;
    nextSettings.clock_state = {
      ...clockState,
      current_message: announcement,
    };
    responseExtra = { current_message: announcement };
  }

  if (computePatch) {
    const patched = await applyTournamentSettingsPatch(sb, {
      tournamentId,
      venueId: tournament.venue_id,
      computePatch,
    });
    if (patched.notFound) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    }
    if (patched.conflict) {
      return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'The Tournament Kept Changing. Nothing Was Saved, Please Try Again' } });
    }
    if (patched.error) {
      if (patched.error.code === 'SHOT_CLOCK_DISABLED') {
        return res.status(409).json({ success: false, error: { code: patched.error.code, message: patched.error.message } });
      }
      return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Save Tournament Clock Setting' } });
    }
    await recordToolUse(sb, tournament.venue_id, toolForAction, staff?.role);
    broadcastTableSync({
      venueId: tournament.venue_id,
      tournamentId,
      tableNumber: action === 'table_break_ready' ? Number(body.table_number) : null,
      reason: action,
    });
    return res.status(200).json({
      success: true,
      data: {
        server_now: nowIso,
        server_now_ms: nowMs,
        tournament: { ...tournament, settings: patched.settings, updated_at: patched.updated_at },
        message: `Tournament ${action} Successful`,
        ...responseExtra,
      },
    });
  }

  const patchPayload = {
    settings: nextSettings,
    updated_at: nowIso,
    ...(nextBlindStructure ? { blind_structure: nextBlindStructure } : {}),
  };
  const { data: updatedDirect, error: directErr } = await sb
    .from('commander_tournaments')
    .update(patchPayload)
    .eq('id', tournamentId)
    .eq('venue_id', tournament.venue_id)
    .eq('updated_at', tournament.updated_at)
    .select('*')
    .maybeSingle();

  if (directErr) {
    return res.status(500).json({
      success: false,
      error: { code: 'DB_ERROR', message: 'Failed To Save Tournament Clock Setting' },
    });
  }
  if (!updatedDirect) {
    return res.status(409).json({
      success: false,
      error: { code: 'TOURNAMENT_CHANGED', message: 'The Clock Changed While This Was Being Saved. Nothing Was Changed, Please Try Again' },
    });
  }

  await recordToolUse(sb, tournament.venue_id, toolForAction, staff?.role);
  broadcastTableSync({
    venueId: tournament.venue_id,
    tournamentId,
    tableNumber: action === 'table_break_ready' ? Number(body.table_number) : null,
    reason: action,
  });

  return res.status(200).json({
    success: true,
    data: {
      server_now: nowIso,
      server_now_ms: nowMs,
      tournament: updatedDirect || { ...tournament, ...patchPayload },
      message: `Tournament ${action} Successful`,
      ...responseExtra,
    },
  });
}

/** Sub-handler for Wave 5-8 staff/director JSONB settings mutations. */
export async function executeWave5To8DirectorSubAction({
  sb,
  req,
  res,
  action,
  tournamentId,
  tournament,
  staff,
  settings,
}) {
  const body = req.body || {};

  if (action === 'resolve_floor_dispatch') {
    const ticketId = String(body.ticket_id || body.id || '').trim();
    if (!ticketId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'ticket_id Is Required' },
      });
    }
    const nowMs = Date.now();
    let found = false;
    let nextTickets = [];
    const patched = await applyTournamentSettingsPatch(sb, {
      tournamentId,
      venueId: tournament.venue_id,
      computePatch: (fresh) => {
        const prev = Array.isArray(fresh.wave5_floor_dispatch) ? fresh.wave5_floor_dispatch : [];
        nextTickets = prev.map((t) => {
          if (!t || String(t.id) !== ticketId) return t;
          found = true;
          return {
            ...t,
            status: 'resolved',
            resolved_at_ms: nowMs,
            resolved_by: staff?.id || staff?.name || 'staff',
            ...(body.ruling_code !== undefined ? { ruling_code: String(body.ruling_code || '').slice(0, 40) } : {}),
            ...(body.ruling_summary !== undefined ? { ruling_summary: String(body.ruling_summary || '').slice(0, 300) } : {}),
          };
        });
        return { wave5_floor_dispatch: nextTickets };
      },
    });
    if (patched.notFound) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    if (patched.conflict) return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' } });
    if (patched.error) return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Resolve Floor Dispatch Ticket' } });
    if (!found) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Floor Dispatch Ticket Not Found' } });

    broadcastTableSync({
      venueId: tournament.venue_id,
      tournamentId,
      tableNumber: null,
      reason: 'wave5_floor_dispatch_resolved',
    });

    return res.status(200).json({
      success: true,
      data: {
        resolved_ticket_id: ticketId,
        floor_dispatch_queue: summarizeFloorDispatchQueue(nextTickets, { nowMs }),
      },
    });
  }

  if (action === 'record_player_penalty') {
    const nowMs = Date.now();
    const playerId = body.player_id ? String(body.player_id) : null;
    const playerName = String(body.player_name || 'Player').trim().slice(0, 120);
    const penaltyType = String(body.penalty_type || '1_orbit').trim();
    const tableSeats = Number(body.table_seats) || Number(tournament.settings?.table_max) || 9;
    const handsElapsed = Math.max(0, Number(body.hands_elapsed) || 0);
    const startedAtMs = Number(body.started_at_ms) || nowMs;
    const reason = String(body.reason || '').trim().slice(0, 200);

    let recordedPenalty = null;
    let nextPenalties = [];
    const patched = await applyTournamentSettingsPatch(sb, {
      tournamentId,
      venueId: tournament.venue_id,
      computePatch: (fresh) => {
        const prev = Array.isArray(fresh.wave5_penalties) ? fresh.wave5_penalties : [];
        const priorCount = prev.filter((p) => (
          (playerId && p?.player_id && String(p.player_id) === playerId)
          || (!playerId && p?.player_name && String(p.player_name).toLowerCase() === playerName.toLowerCase())
        )).length;
        const evaluated = evaluatePlayerPenaltyState({
          penaltyType,
          tableSeats,
          handsElapsed,
          startedAtMs,
          nowMs,
          priorPenaltyCount: body.prior_penalty_count !== undefined ? Number(body.prior_penalty_count) : priorCount,
          reason,
        });
        recordedPenalty = {
          id: body.penalty_id || `pen_${nowMs}_${Math.random().toString(36).slice(2, 7)}`,
          player_id: playerId,
          player_name: playerName,
          table_number: body.table_number != null ? Number(body.table_number) : null,
          seat_number: body.seat_number != null ? Number(body.seat_number) : null,
          table_seats: tableSeats,
          hands_elapsed: handsElapsed,
          started_at_ms: startedAtMs,
          recorded_by: staff?.id || null,
          ...evaluated,
        };
        nextPenalties = [...prev.filter((p) => p?.id !== recordedPenalty.id), recordedPenalty].slice(-200);
        return { wave5_penalties: nextPenalties };
      },
    });
    if (patched.notFound) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    if (patched.conflict) return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' } });
    if (patched.error) return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Record Player Penalty' } });

    broadcastTableSync({
      venueId: tournament.venue_id,
      tournamentId,
      tableNumber: recordedPenalty?.table_number ?? null,
      reason: 'wave5_player_penalty_recorded',
    });
    broadcastWave6FloorEvent({
      tournamentId,
      eventType: 'record_player_penalty',
      tableNumber: recordedPenalty?.table_number ?? 0,
      payload: {
        penalty_id: recordedPenalty?.id || null,
        penalty_type: penaltyType,
        table_number: recordedPenalty?.table_number ?? null,
      },
    });

    return res.status(200).json({
      success: true,
      data: {
        penalty: recordedPenalty,
        active_penalties: nextPenalties.filter((p) => p && p.is_active),
      },
    });
  }

  if (action === 'advance_player_penalty_hand') {
    const targetId = String(body.penalty_id || body.id || '').trim();
    if (!targetId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'penalty_id Is Required' },
      });
    }
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const delta = Math.max(1, Math.round(Number(body.hands_delta ?? body.hands_served ?? 1) || 1));
    const defaultSeats = Number(body.table_seats ?? body.table_players ?? settings.table_max) || 9;
    let foundInWave5 = false;
    let foundInWave8 = false;
    let updatedTableNum = null;
    let nextWave5Penalties = [];
    let nextWave8Tda = null;

    const patched = await applyTournamentSettingsPatch(sb, {
      tournamentId,
      venueId: tournament.venue_id,
      computePatch: (fresh) => {
        foundInWave5 = false;
        foundInWave8 = false;
        updatedTableNum = null;
        const patch = {};

        const prevW5 = Array.isArray(fresh.wave5_penalties) ? fresh.wave5_penalties : [];
        nextWave5Penalties = prevW5.map((p) => {
          if (!p || String(p.id) !== targetId) return p;
          foundInWave5 = true;
          if (p.table_number != null) updatedTableNum = Number(p.table_number) || null;
          const nextHandsElapsed = Math.max(0, (Number(p.hands_elapsed) || 0) + delta);
          const evaluated = evaluatePlayerPenaltyState({
            penaltyType: p.penalty_type || '1_orbit',
            tableSeats: Number(p.table_seats) || defaultSeats,
            handsElapsed: nextHandsElapsed,
            startedAtMs: Number(p.started_at_ms) || nowMs,
            nowMs,
            priorPenaltyCount: Number(p.prior_penalty_count) || 0,
            reason: p.reason || '',
          });
          return {
            ...p,
            hands_elapsed: nextHandsElapsed,
            updated_at: nowIso,
            ...evaluated,
          };
        });
        if (foundInWave5) patch.wave5_penalties = nextWave5Penalties;

        const prevW8 = (fresh.wave8_state && typeof fresh.wave8_state === 'object' && !Array.isArray(fresh.wave8_state))
          ? fresh.wave8_state
          : {};
        const prevW8List = Array.isArray(prevW8.tda_penalties) ? prevW8.tda_penalties : [];
        const nextW8List = prevW8List.map((p) => {
          if (!p || String(p.id) !== targetId) return p;
          foundInWave8 = true;
          if (p.table_number != null && updatedTableNum == null) updatedTableNum = Number(p.table_number) || null;
          return {
            ...p,
            missed_hands_served: Math.max(0, Number(p.missed_hands_served ?? p.served_missed_hands ?? 0) + delta),
            updated_at: nowIso,
          };
        });
        if (foundInWave8) {
          nextWave8Tda = evaluateTdaPenaltyAndRuling(nextW8List, { table_players: defaultSeats });
          patch.wave8_state = { ...prevW8, tda_penalties: nextW8List };
        }
        return patch;
      },
    });
    if (patched.notFound) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    if (patched.conflict) return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' } });
    if (patched.error) return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Advance Player Penalty Hand' } });
    if (!foundInWave5 && !foundInWave8) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Penalty Not Found' } });
    }

    broadcastTableSync({
      venueId: tournament.venue_id,
      tournamentId,
      tableNumber: updatedTableNum,
      reason: 'penalty_hand_advanced',
    });

    return res.status(200).json({
      success: true,
      data: {
        penalty_id: targetId,
        active_penalties: nextWave5Penalties.filter((p) => p && p.is_active),
        ...(nextWave8Tda ? { tda_rulings: nextWave8Tda } : {}),
      },
    });
  }

  if (action === 'approve_chip_edit_queue') {
    const approvalId = String(body.approval_id || body.edit_id || body.id || '').trim();
    const targetTableNum = body.table_number != null ? Number(body.table_number) : null;
    if (!approvalId && !Number.isInteger(targetTableNum)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'approval_id Or table_number Is Required' },
      });
    }
    const nowIso = new Date().toISOString();
    let approvedItem = null;
    let remainingQueue = [];
    const patched = await applyTournamentSettingsPatch(sb, {
      tournamentId,
      venueId: tournament.venue_id,
      computePatch: (fresh) => {
        approvedItem = null;
        const prevQueue = Array.isArray(fresh.wave7_pending_chip_approvals) ? fresh.wave7_pending_chip_approvals : [];
        remainingQueue = prevQueue.filter((item) => {
          if (!item || typeof item !== 'object') return false;
          const matchesId = approvalId && String(item.id) === approvalId;
          const matchesTable = !approvalId && Number.isInteger(targetTableNum) && Number(item.table_number) === targetTableNum;
          if (matchesId || matchesTable) {
            if (!approvedItem) approvedItem = { ...item, approved_at: nowIso, approved_by: staff?.id || null };
            return false;
          }
          return true;
        });
        const prevEdits = Array.isArray(fresh.wave6_manual_chip_edits) ? fresh.wave6_manual_chip_edits : [];
        const nextEdits = approvalId
          ? prevEdits.map((ed) => (
              ed && String(ed.id) === approvalId
                ? { ...ed, supervisor_pin_verified: true, approved_at: nowIso, approved_by: staff?.id || null }
                : ed
            ))
          : prevEdits;
        return {
          wave7_pending_chip_approvals: remainingQueue,
          wave6_manual_chip_edits: nextEdits,
        };
      },
    });
    if (patched.notFound) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    if (patched.conflict) return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' } });
    if (patched.error) return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Approve Chip Edit Queue Item' } });

    broadcastTableSync({
      venueId: tournament.venue_id,
      tournamentId,
      tableNumber: approvedItem?.table_number ?? targetTableNum ?? null,
      reason: 'wave7_chip_edit_approved',
    });

    return res.status(200).json({
      success: true,
      data: {
        approved: approvedItem,
        pending_chip_approvals: remainingQueue,
      },
    });
  }

  if (action === 'wave5_settings_patch') {
    const rawPatchObj = (body.patch && typeof body.patch === 'object' && !Array.isArray(body.patch))
      ? body.patch
      : null;
    const sanitizedPatch = {};
    if (rawPatchObj) {
      for (const [k, v] of Object.entries(rawPatchObj)) {
        if (!WAVE5_SETTING_KEYS.includes(k)) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: `Setting Key "${k}" Is Not Permitted In wave5_settings_patch` },
          });
        }
        sanitizedPatch[k] = v;
      }
    } else {
      for (const k of WAVE5_SETTING_KEYS) {
        if (body[k] !== undefined) sanitizedPatch[k] = body[k];
      }
    }
    for (const [k, v] of Object.entries(sanitizedPatch)) {
      const cleaned = cleanWave5Setting(k, v);
      if (cleaned.error) {
        return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: cleaned.error } });
      }
      sanitizedPatch[k] = cleaned.value;
    }
    const patchedKeys = Object.keys(sanitizedPatch);
    if (patchedKeys.length === 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'At Least One Allowlisted Wave 5 Setting Key Is Required' },
      });
    }

    const patched = await applyTournamentSettingsPatch(sb, {
      tournamentId,
      venueId: tournament.venue_id,
      patch: sanitizedPatch,
    });
    if (patched.notFound) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    if (patched.conflict) return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' } });
    if (patched.error) return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Persist Wave 5 Settings Patch' } });

    broadcastTableSync({
      venueId: tournament.venue_id,
      tournamentId,
      tableNumber: null,
      reason: 'wave5_settings_patched',
    });

    return res.status(200).json({
      success: true,
      data: {
        patched_keys: patchedKeys,
        settings: sanitizedPatch,
      },
    });
  }

  if (action === 'log_sponsor_airtime') {
    const nowMs = Date.now();
    const slotSeconds = Math.max(5, Math.min(120, Number(body.seconds_displayed ?? body.slot_seconds ?? 20) || 20));
    let airtimeEntry = null;
    let nextAirtimeLog = [];
    const patched = await applyTournamentSettingsPatch(sb, {
      tournamentId,
      venueId: tournament.venue_id,
      computePatch: (fresh) => {
        const prevLog = Array.isArray(fresh.wave6_sponsor_airtime) ? fresh.wave6_sponsor_airtime : [];
        const slides = Array.isArray(body.slides)
          ? body.slides
          : (Array.isArray(fresh.wave6_sponsor_slides) ? fresh.wave6_sponsor_slides : []);
        const selected = (body.slide_id || body.sponsor_name)
          ? {
              slide_id: String(body.slide_id || `sponsor-${prevLog.length + 1}`).slice(0, 80),
              sponsor_name: String(body.sponsor_name || 'Club Partner').trim().slice(0, 120),
              seconds_displayed: slotSeconds,
              impressions: Math.max(1, Math.floor(Number(body.impressions) || 1)),
            }
          : (selectBreakSponsorSlideAndLogAirtime({
              slides,
              isBreak: true,
              rotationIndex: Number(body.rotation_index ?? prevLog.length) || 0,
              slotSeconds,
            }).airtime_entry || {
              slide_id: `sponsor-${prevLog.length + 1}`,
              sponsor_name: 'Club Partner',
              seconds_displayed: slotSeconds,
              impressions: 1,
            });
        airtimeEntry = {
          id: `air_${nowMs}_${Math.random().toString(36).slice(2, 7)}`,
          ...selected,
          logged_at: new Date(nowMs).toISOString(),
          logged_by: staff?.id || null,
        };
        nextAirtimeLog = [...prevLog, airtimeEntry].slice(-500);
        return {
          wave6_sponsor_airtime: nextAirtimeLog,
          wave6_sponsor_rotation_index: prevLog.length + 1,
        };
      },
    });
    if (patched.notFound) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    if (patched.conflict) return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' } });
    if (patched.error) return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Log Sponsor Airtime' } });

    return res.status(200).json({
      success: true,
      data: {
        airtime_entry: airtimeEntry,
        sponsor_airtime_log: nextAirtimeLog,
      },
    });
  }

  if (action === 'record_bsf_forfeiture') {
    const nowMs = Date.now();
    let bagsInput = Array.isArray(body.bags) && body.bags.length > 0 ? body.bags : null;
    if (!bagsInput) {
      const hasSingleBag = Boolean(
        (typeof body.bag_id === 'string' && body.bag_id.trim())
        || (typeof body.player_name === 'string' && body.player_name.trim())
      );
      if (!hasSingleBag) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Non-Empty Bags Array Or Single-Bag Payload (bag_id / player_name) Required' },
        });
      }
      bagsInput = [{
        bag_id: String(body.bag_id || `bag_${nowMs}`).trim(),
        player_id: body.player_id || null,
        player_name: String(body.player_name || 'Player').trim(),
        flight_label: String(body.flight_label || 'Day 1').trim(),
        chip_count: Math.max(0, Number(body.chip_count) || 0),
      }];
    }
    const evaluation = evaluateBestStackForwardForfeiture({
      bags: bagsInput,
      minCashBonusDollars: body.min_cash_bonus_dollars ?? body.minCashBonusDollars ?? body.min_cash_bonus ?? 0,
    });
    const forfeitureRecord = {
      id: String(body.forfeiture_id || `bsf_${nowMs}_${Math.random().toString(36).slice(2, 7)}`).slice(0, 64),
      recorded_at: new Date(nowMs).toISOString(),
      recorded_by: staff?.id || null,
      ...evaluation,
    };
    let nextForfeitures = [];
    const patched = await applyTournamentSettingsPatch(sb, {
      tournamentId,
      venueId: tournament.venue_id,
      computePatch: (fresh) => {
        const prev = Array.isArray(fresh.wave6_bsf_forfeitures) ? fresh.wave6_bsf_forfeitures : [];
        nextForfeitures = [...prev.filter((r) => !r || String(r.id) !== String(forfeitureRecord.id)), forfeitureRecord].slice(-100);
        return { wave6_bsf_forfeitures: nextForfeitures };
      },
    });
    if (patched.notFound) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    if (patched.conflict) return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' } });
    if (patched.error) return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Record Best-Stack-Forward Forfeiture' } });

    broadcastTableSync({
      venueId: tournament.venue_id,
      tournamentId,
      tableNumber: null,
      reason: 'wave6_bsf_forfeiture_recorded',
    });

    return res.status(200).json({
      success: true,
      data: {
        bsf_forfeiture: forfeitureRecord,
        bsf_forfeitures: nextForfeitures,
      },
    });
  }

  if (action === 'ingest_rfid_snapshot') {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const normalized = normalizeRfidFeatureTableSnapshot({
      source: body.source,
      tableNumber: body.table_number ?? body.tableNumber,
      handNumber: body.hand_number ?? body.handNumber,
      potSize: body.pot_size ?? body.potSize,
      totalChipsExpected: body.total_chips_expected ?? body.totalChipsExpected
        ?? (await withChipsIssued(sb, [tournament]))[0].total_chips_in_play,
      boardCards: body.board_cards ?? body.boardCards,
      seats: body.seats,
    });
    const rfidRecord = {
      ...normalized,
      ingested_at: nowIso,
      ingested_by: staff?.id || null,
    };
    let nextBreakChips = [];
    const patched = await applyTournamentSettingsPatch(sb, {
      tournamentId,
      venueId: tournament.venue_id,
      computePatch: (fresh) => {
        const prevBreakChips = Array.isArray(fresh.wave5_break_chips) ? fresh.wave5_break_chips : [];
        const keyOf = (s) => (s?.player_id ? `id:${s.player_id}` : `name:${String(s?.player_name || '').toLowerCase()}|t:${Number(s?.table_number) || 0}`);
        const byKey = new Map();
        for (const p of prevBreakChips) {
          if (p && typeof p === 'object') byKey.set(keyOf(p), p);
        }
        for (const seat of normalized.seats) {
          const sub = {
            player_id: null,
            player_name: seat.player_name,
            table_number: normalized.table_number,
            seat_number: seat.seat_number,
            chip_count: seat.chips,
            dealer_verified: true,
            rfid_synced: true,
            verified_by: `rfid:${normalized.source}`,
            submitted_at: nowIso,
          };
          byKey.set(keyOf(sub), sub);
        }
        nextBreakChips = Array.from(byKey.values()).slice(-500);
        return {
          wave7_rfid_snapshot: rfidRecord,
          wave5_break_chips: nextBreakChips,
        };
      },
    });
    if (patched.notFound) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    if (patched.conflict) return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' } });
    if (patched.error) return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Persist RFID Feature-Table Snapshot' } });

    broadcastTableSync({
      venueId: tournament.venue_id,
      tournamentId,
      tableNumber: normalized.table_number,
      reason: 'wave7_rfid_snapshot_ingested',
    });

    return res.status(200).json({
      success: true,
      data: {
        rfid_snapshot: rfidRecord,
        break_chip_counts: reconcileBreakChipCounts(nextBreakChips, {
          totalChipsInPlay: Number(tournament.total_chips_in_play) || 0,
        }),
      },
    });
  }

  if (action === 'mystery_bounty_reveal') {
    const nowIso = new Date().toISOString();
    const revealInput = body.reveal && typeof body.reveal === 'object'
      ? { ...body.reveal, revealed_at: body.reveal.revealed_at || nowIso }
      : {
          player_name: body.player_name || 'Winner',
          amount: body.amount,
          revealed_at: nowIso,
        };
    const revealAmount = Math.max(0, Math.round(Number(revealInput.amount) || 0));
    let podium = null;
    const patched = await applyTournamentSettingsPatch(sb, {
      tournamentId,
      venueId: tournament.venue_id,
      computePatch: (fresh) => {
        const prevW8 = (fresh.wave8_state && typeof fresh.wave8_state === 'object' && !Array.isArray(fresh.wave8_state))
          ? fresh.wave8_state
          : {};
        const sourceEnvelopes = Array.isArray(body.envelopes)
          ? body.envelopes
          : (Array.isArray(prevW8.mystery_bounty_envelopes) ? prevW8.mystery_bounty_envelopes : []);
        const envelopes = sourceEnvelopes.map((env) => (env && typeof env === 'object' ? { ...env } : env));
        if (revealAmount > 0) {
          const matchIdx = envelopes.findIndex(
            (env) => env && !env.claimed && !env.claimed_by && Math.round(Number(env.amount) || 0) === revealAmount
          );
          if (matchIdx >= 0) {
            envelopes[matchIdx] = {
              ...envelopes[matchIdx],
              claimed: true,
              claimed_by: String(revealInput.player_name || 'Winner'),
              claimed_at: nowIso,
            };
          }
        }
        podium = computeMysteryBountyPodiumState(envelopes, revealInput);
        return {
          wave8_state: {
            ...prevW8,
            mystery_bounty_envelopes: envelopes,
            last_mystery_reveal: revealInput,
            mystery_bounty_podium: podium,
          },
        };
      },
    });
    if (patched.notFound) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    if (patched.conflict) return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' } });
    if (patched.error) return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Persist Mystery Bounty Reveal' } });

    broadcastTableSync({
      venueId: tournament.venue_id,
      tournamentId,
      tableNumber: null,
      reason: 'wave8_mystery_bounty_reveal',
    });

    return res.status(200).json({
      success: true,
      data: {
        mystery_bounty_podium: podium,
      },
    });
  }

  if (action === 'record_tda_penalty') {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const tablePlayers = Number(body.table_players ?? settings.table_max) || 9;
    let evaluated = null;
    let nextPenalties = [];
    const patched = await applyTournamentSettingsPatch(sb, {
      tournamentId,
      venueId: tournament.venue_id,
      computePatch: (fresh) => {
        const prevW8 = (fresh.wave8_state && typeof fresh.wave8_state === 'object' && !Array.isArray(fresh.wave8_state))
          ? fresh.wave8_state
          : {};
        const prevList = Array.isArray(prevW8.tda_penalties) ? [...prevW8.tda_penalties] : [];
        const op = String(body.operation || body.mode || 'append').toLowerCase();
        const targetPenaltyId = body.penalty_id ? String(body.penalty_id) : '';
        if ((op === 'decrement' || op === 'serve_hand') && targetPenaltyId) {
          const delta = Math.max(1, Math.round(Number(body.hands_served ?? 1) || 1));
          nextPenalties = prevList.map((p) => {
            if (!p || String(p.id) !== targetPenaltyId) return p;
            return {
              ...p,
              missed_hands_served: Math.max(0, Number(p.missed_hands_served ?? p.served_missed_hands ?? 0) + delta),
              updated_at: nowIso,
            };
          });
        } else {
          const entry = {
            id: String(body.id || body.penalty_id || `pen_${nowMs}_${Math.random().toString(36).slice(2, 7)}`).slice(0, 64),
            player_id: body.player_id ? String(body.player_id) : '',
            entry_id: body.entry_id ? String(body.entry_id) : '',
            player_name: String(body.player_name || 'Player').trim().slice(0, 120),
            table_number: Number(body.table_number) || 0,
            seat_number: Number(body.seat_number) || 0,
            penalty_type: String(body.penalty_type || 'warning').toLowerCase(),
            orbits: Number(body.orbits) || 0,
            missed_hands_total: Number(body.missed_hands_total) || 0,
            missed_hands_served: Number(body.missed_hands_served) || 0,
            ruling_code: String(body.ruling_code || 'TDA-71').trim().slice(0, 32),
            reason: String(body.reason || 'Floor Ruling').trim().slice(0, 300),
            recorded_at: nowIso,
            recorded_by: staff?.id || null,
          };
          nextPenalties = [...prevList.filter((p) => p && String(p.id) !== entry.id), entry].slice(-200);
        }
        evaluated = evaluateTdaPenaltyAndRuling(nextPenalties, { table_players: tablePlayers });
        return {
          wave8_state: {
            ...prevW8,
            tda_penalties: nextPenalties,
          },
        };
      },
    });
    if (patched.notFound) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    if (patched.conflict) return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' } });
    if (patched.error) return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Persist TDA Penalty Ruling' } });

    broadcastTableSync({
      venueId: tournament.venue_id,
      tournamentId,
      tableNumber: body.table_number != null ? Number(body.table_number) || null : null,
      reason: 'wave8_tda_penalty_recorded',
    });

    return res.status(200).json({
      success: true,
      data: {
        tda_rulings: evaluated,
        action: 'record_tda_penalty',
      },
    });
  }

  if (action === 'publish_media_update') {
    const nowIso = new Date().toISOString();
    const mediaEntry = buildLiveMediaUpdateEntry(body.update || body || {}, {
      reporter_name: body.reporter_name || staff?.display_name || staff?.name || 'Media Desk',
      now_iso: nowIso,
    });
    let nextMedia = [];
    const patched = await applyTournamentSettingsPatch(sb, {
      tournamentId,
      venueId: tournament.venue_id,
      computePatch: (fresh) => {
        const prevW8 = (fresh.wave8_state && typeof fresh.wave8_state === 'object' && !Array.isArray(fresh.wave8_state))
          ? fresh.wave8_state
          : {};
        const prevMedia = Array.isArray(prevW8.media_updates) ? prevW8.media_updates : [];
        nextMedia = [mediaEntry, ...prevMedia.filter((m) => m && String(m.id) !== String(mediaEntry.id))].slice(0, 50);
        return {
          wave8_state: {
            ...prevW8,
            media_updates: nextMedia,
          },
        };
      },
    });
    if (patched.notFound) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    if (patched.conflict) return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' } });
    if (patched.error) return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Publish Media Update' } });

    return res.status(200).json({
      success: true,
      data: {
        coverage: mediaEntry.public_visible ? await publishTournamentCoverage(sb, tournamentId, tournament.venue_id) : null,
        media_update: mediaEntry,
        media_updates: nextMedia,
      },
    });
  }

  if (action === 'enroll_satellite_winner') {
    const nowIso = new Date().toISOString();
    const winners = Array.isArray(body.winners)
      ? body.winners
      : (body.winner ? [body.winner] : []);
    const existingTargetEntries = Array.isArray(body.existing_target_entries) ? body.existing_target_entries : [];
    const bridgeResult = evaluateSatelliteSeatBridge(winners, existingTargetEntries, {
      target_tournament_id: body.target_tournament_id || '',
      seat_value: body.seat_value ?? tournament.buyin_amount ?? 1100,
      multi_seat_policy: body.multi_seat_policy || 'tournament_credit',
    });
    const logEntry = {
      ...bridgeResult,
      recorded_at: nowIso,
      recorded_by: staff?.id || null,
    };
    let nextBridgeLog = [];
    const patched = await applyTournamentSettingsPatch(sb, {
      tournamentId,
      venueId: tournament.venue_id,
      computePatch: (fresh) => {
        const prevW8 = (fresh.wave8_state && typeof fresh.wave8_state === 'object' && !Array.isArray(fresh.wave8_state))
          ? fresh.wave8_state
          : {};
        const prevLog = Array.isArray(prevW8.satellite_bridge_log) ? prevW8.satellite_bridge_log : [];
        nextBridgeLog = [logEntry, ...prevLog].slice(0, 100);
        return {
          wave8_state: {
            ...prevW8,
            satellite_bridge_log: nextBridgeLog,
          },
        };
      },
    });
    if (patched.notFound) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    if (patched.conflict) return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' } });
    if (patched.error) return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Persist Satellite Bridge Enrollment' } });

    return res.status(200).json({
      success: true,
      data: {
        satellite_bridge: logEntry,
        satellite_bridge_log: nextBridgeLog,
      },
    });
  }

  if (action === 'save_fx_currency') {
    const nowIso = new Date().toISOString();
    const rawFrom = String(body.currency || body.from_currency || settings.currency || 'USD').toUpperCase();
    const fromCurrency = WAVE8_FX_CURRENCIES[rawFrom] ? rawFrom : 'USD';
    const rawTo = String(body.target_currency || body.to_currency || fromCurrency).toUpperCase();
    const toCurrency = WAVE8_FX_CURRENCIES[rawTo] ? rawTo : fromCurrency;
    const sampleAmount = Number(body.amount ?? tournament.buyin_amount ?? 0) || 0;
    const fxFormatted = formatTournamentCurrencyAndFx(sampleAmount, fromCurrency, toCurrency, {
      fx_rate: Number(body.fx_rate) || 0,
    });
    const fxRecord = {
      ...fxFormatted,
      updated_at: nowIso,
      updated_by: staff?.id || null,
    };
    const patched = await applyTournamentSettingsPatch(sb, {
      tournamentId,
      venueId: tournament.venue_id,
      computePatch: (fresh) => {
        const prevW8 = (fresh.wave8_state && typeof fresh.wave8_state === 'object' && !Array.isArray(fresh.wave8_state))
          ? fresh.wave8_state
          : {};
        return {
          currency: fromCurrency,
          wave8_state: {
            ...prevW8,
            currency_fx: fxRecord,
          },
        };
      },
    });
    if (patched.notFound) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    if (patched.conflict) return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' } });
    if (patched.error) return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Save FX Currency Settings' } });

    return res.status(200).json({
      success: true,
      data: {
        currency_fx: fxRecord,
      },
    });
  }

  if (action === 'replay_offline_queue') {
    const queue = Array.isArray(body.queue) ? body.queue : [];
    const reconciliation = reconcileOfflineMutationQueue(queue);
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const actorId = staff?.id || 'staff';
    const defaultTableSeats = Number(tournament.settings?.table_max) || 9;

    let executedCount = 0;
    let executedActions = [];

    const patched = await applyTournamentSettingsPatch(sb, {
      tournamentId,
      venueId: tournament.venue_id,
      computePatch: (fresh) => {
        const patch = {};
        let floorDispatch = Array.isArray(fresh.wave5_floor_dispatch) ? [...fresh.wave5_floor_dispatch] : [];
        let mixedGame = (fresh.wave5_mixed_game && typeof fresh.wave5_mixed_game === 'object') ? { ...fresh.wave5_mixed_game } : {};
        let breakChips = Array.isArray(fresh.wave5_break_chips) ? [...fresh.wave5_break_chips] : [];
        let penalties = Array.isArray(fresh.wave5_penalties) ? [...fresh.wave5_penalties] : [];

        let touchedDispatch = false;
        let touchedMixed = false;
        let touchedBreakChips = false;
        let touchedPenalties = false;
        executedCount = 0;
        executedActions = [];

        for (const item of reconciliation.replay_batch) {
          if (!item || typeof item !== 'object') continue;
          const payload = (item.payload && typeof item.payload === 'object' && !Array.isArray(item.payload))
            ? item.payload
            : item;
          const queuedAction = String(item.action || payload.action || '').trim();

          if (queuedAction === 'floor_dispatch_ticket') {
            const clientTicket = (payload.ticket && typeof payload.ticket === 'object' && !Array.isArray(payload.ticket))
              ? payload.ticket
              : null;
            const tblNum = Math.max(1, Number(clientTicket?.table_number ?? payload.table_number ?? 1) || 1);
            const built = buildFloorDispatchTicket({
              tableNumber: tblNum,
              category: clientTicket?.category || payload.category || 'floor_call',
              requestedBy: clientTicket?.requested_by || payload.requested_by || `Offline Replay (${actorId})`,
              notes: clientTicket?.notes ?? payload.notes ?? '',
              rulingCode: clientTicket?.ruling_code ?? payload.ruling_code ?? '',
              rulingSummary: clientTicket?.ruling_summary ?? payload.ruling_summary ?? '',
              nowMs: Number(clientTicket?.created_at_ms ?? item.client_ts) || nowMs,
            });
            const clientId = typeof clientTicket?.id === 'string' && clientTicket.id.trim()
              ? clientTicket.id.trim().slice(0, 64)
              : null;
            const ticket = clientId ? { ...built, id: clientId } : built;
            floorDispatch = [...floorDispatch.filter((t) => !t || String(t.id) !== String(ticket.id)), ticket].slice(-200);
            touchedDispatch = true;
            executedCount += 1;
            executedActions.push('floor_dispatch_ticket');
          } else if (queuedAction === 'advance_mixed_game') {
            const prevHand = Math.max(1, Number(mixedGame.current_hand_number) || 1);
            const inc = payload.increment_hands !== undefined ? Number(payload.increment_hands) : 1;
            const nextHand = payload.current_hand_number !== undefined
              ? Math.max(1, Number(payload.current_hand_number) || 1)
              : Math.max(1, prevHand + (Number.isFinite(inc) ? inc : 1));
            mixedGame = {
              ...mixedGame,
              rotation_key: payload.rotation_key ?? mixedGame.rotation_key ?? fresh.game_variant ?? tournament.variant ?? 'horse',
              ...(Array.isArray(payload.custom_games) ? { custom_games: payload.custom_games } : {}),
              mode: payload.mode ?? mixedGame.mode ?? 'hands',
              hands_per_game: Number(payload.hands_per_game ?? mixedGame.hands_per_game ?? 8) || 8,
              minutes_per_game: Number(payload.minutes_per_game ?? mixedGame.minutes_per_game ?? 30) || 30,
              current_hand_number: nextHand,
              dealer_selected_game: payload.dealer_selected_game !== undefined
                ? String(payload.dealer_selected_game || '')
                : (mixedGame.dealer_selected_game || ''),
              updated_at: nowIso,
            };
            touchedMixed = true;
            executedCount += 1;
            executedActions.push('advance_mixed_game');
          } else if (queuedAction === 'submit_break_chips') {
            const keyOf = (s) => (s?.player_id ? `id:${s.player_id}` : `name:${String(s?.player_name || '').toLowerCase()}|t:${Number(s?.table_number) || 0}`);
            const byKey = new Map();
            for (const p of breakChips) {
              if (p && typeof p === 'object') byKey.set(keyOf(p), p);
            }
            const subList = Array.isArray(payload.submissions)
              ? payload.submissions.filter((s) => s && typeof s === 'object').slice(0, 200)
              : [payload];
            for (const s of subList) {
              const entry = {
                player_id: s.player_id || null,
                player_name: String(s.player_name || 'Player').trim().slice(0, 120),
                table_number: Math.max(1, Number(s.table_number ?? payload.table_number ?? 1) || 1),
                chip_count: Math.max(0, Number(s.chip_count) || 0),
                dealer_verified: true,
                verified_by: `replay:${actorId}`,
                submitted_at: nowIso,
              };
              byKey.set(keyOf(entry), entry);
            }
            breakChips = Array.from(byKey.values()).slice(-500);
            touchedBreakChips = true;
            executedCount += 1;
            executedActions.push('submit_break_chips');
          } else if (queuedAction === 'record_player_penalty') {
            const playerId = payload.player_id ? String(payload.player_id) : null;
            const playerName = String(payload.player_name || 'Player').trim().slice(0, 120);
            const priorCount = penalties.filter((p) => (
              (playerId && p?.player_id && String(p.player_id) === playerId)
              || (!playerId && p?.player_name && String(p.player_name).toLowerCase() === playerName.toLowerCase())
            )).length;
            const tableSeats = Number(payload.table_seats) || defaultTableSeats;
            const handsElapsed = Math.max(0, Number(payload.hands_elapsed) || 0);
            const startedAtMs = Number(payload.started_at_ms ?? item.client_ts) || nowMs;
            const evaluated = evaluatePlayerPenaltyState({
              penaltyType: String(payload.penalty_type || '1_orbit').trim(),
              tableSeats,
              handsElapsed,
              startedAtMs,
              nowMs,
              priorPenaltyCount: payload.prior_penalty_count !== undefined ? Number(payload.prior_penalty_count) : priorCount,
              reason: String(payload.reason || '').trim().slice(0, 200),
            });
            const pen = {
              id: payload.penalty_id || `pen_${startedAtMs}_${Math.random().toString(36).slice(2, 7)}`,
              player_id: playerId,
              player_name: playerName,
              table_number: payload.table_number != null ? Number(payload.table_number) : null,
              seat_number: payload.seat_number != null ? Number(payload.seat_number) : null,
              table_seats: tableSeats,
              hands_elapsed: handsElapsed,
              started_at_ms: startedAtMs,
              recorded_by: actorId,
              ...evaluated,
            };
            penalties = [...penalties.filter((p) => !p || p.id !== pen.id), pen].slice(-200);
            touchedPenalties = true;
            executedCount += 1;
            executedActions.push('record_player_penalty');
          }
        }

        if (touchedDispatch) patch.wave5_floor_dispatch = floorDispatch;
        if (touchedMixed) patch.wave5_mixed_game = mixedGame;
        if (touchedBreakChips) patch.wave5_break_chips = breakChips;
        if (touchedPenalties) patch.wave5_penalties = penalties;

        const prevReplays = Array.isArray(fresh.wave5_offline_replays) ? fresh.wave5_offline_replays : [];
        const auditEntry = {
          replayed_at: nowIso,
          replayed_by: staff?.id || null,
          submitted_count: queue.length,
          accepted_count: reconciliation.replay_batch.length,
          executed_count: executedCount,
          executed_actions: executedActions,
          deduplicated_count: reconciliation.deduplicated_count,
          conflict_count: reconciliation.conflict_count,
        };
        patch.wave5_offline_replays = [...prevReplays, auditEntry].slice(-50);
        return patch;
      },
    });
    if (patched.notFound) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    if (patched.conflict) return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' } });
    if (patched.error) return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Persist Offline Replay Audit' } });

    if (executedCount > 0) {
      broadcastTableSync({
        venueId: tournament.venue_id,
        tournamentId,
        tableNumber: null,
        reason: 'wave5_offline_queue_replayed',
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        offline_replay: {
          ...reconciliation,
          executed_count: executedCount,
          executed_actions: executedActions,
        },
      },
    });
  }

  return res.status(400).json({
    success: false,
    error: { code: 'VALIDATION_ERROR', message: 'Invalid Action' },
  });
}

/** Push new blind stakes to active Commander and legacy Club Arena tables after a level change. */
export async function pushBlindsToTournamentTables({ sb, tournamentId, blindStructure, levelIndex }) {
  const newLevel = blindStructure[levelIndex];
  if (!newLevel) return;
  const smallBlind = newLevel.small_blind || 0;
  const bigBlind = newLevel.big_blind || 0;
  const stakesStr = `${smallBlind}/${bigBlind}` + (newLevel.ante ? ` (${newLevel.ante}a)` : '');

  noteWrite(
    await sb
      .from('commander_tables')
      .update({ stakes: stakesStr })
      .eq('tournament_id', tournamentId)
      .or('status.is.null,status.neq.maintenance'),
    'tournaments/[id]/clock:commander_tables.update'
  );

  noteWrite(
    await sb
      .from('tables')
      .update({
        small_blind: smallBlind,
        big_blind: bigBlind,
        stakes: stakesStr,
      })
      .eq('tournament_id', tournamentId)
      .neq('status', 'closed'),
    'tournaments/[id]/clock:tables.update'
  );
}

/** Persist 30-second Undo snapshot and Clock Audit Log entry on clock mutations and `undo_last`. */
export async function persistClockUndoAndAuditLog({
  sb,
  action,
  tournamentId,
  tournament,
  staff,
  reqBody,
  settings,
  preActionLevel,
  preActionRemainingSeconds,
  previousClockStateSnapshot,
  postNowMs,
  postNowIso,
  postCurrentLevel,
  postRemainingSeconds,
  updated,
}) {
  if (!UNDOABLE_CLOCK_ACTIONS.has(action) && action !== 'undo_last') {
    return { savedLastClockUndo: null, savedClockAuditLog: null };
  }
  const actorName = staff?.display_name || staff?.name || null;
  const rawClientPausedAt = reqBody?.client_paused_at ?? null;
  const parsedClientMs = parseClientPausedAtMs(rawClientPausedAt);
  const skewMs = Number.isFinite(parsedClientMs) ? Math.round(postNowMs - parsedClientMs) : null;
  const auditReason = sanitizePauseReason(reqBody?.pause_reason ?? reqBody?.reason)
    || (action === 'undo_last' ? `Undid ${settings.last_clock_undo?.action || 'clock_action'}` : null);
  const nextUndoRecord = action === 'undo_last'
    ? null
    : {
        action,
        actor_name: actorName,
        saved_at: postNowIso,
        expires_at: new Date(postNowMs + CLOCK_UNDO_TTL_MS).toISOString(),
        previous_status: tournament.status,
        previous_level: preActionLevel,
        previous_time_remaining: preActionRemainingSeconds,
        previous_clock_state: previousClockStateSnapshot,
      };
  const auditEntry = {
    id: crypto.randomUUID(),
    action,
    actor_name: actorName,
    at: postNowIso,
    level: postCurrentLevel,
    remaining_seconds: postRemainingSeconds,
    reason: auditReason,
    client_paused_at: rawClientPausedAt !== null && rawClientPausedAt !== '' ? String(rawClientPausedAt) : null,
    skew_ms: skewMs,
  };
  const savedLastClockUndo = nextUndoRecord;
  const prevAuditFallback = Array.isArray(settings.clock_audit_log) ? settings.clock_audit_log : [];
  let savedClockAuditLog = [...prevAuditFallback, auditEntry].slice(-200);
  try {
    const metaPatched = await applyTournamentSettingsPatch(sb, {
      tournamentId,
      venueId: tournament.venue_id,
      computePatch: (fresh) => {
        const prevAudit = Array.isArray(fresh.clock_audit_log) ? fresh.clock_audit_log : [];
        const nextAudit = [...prevAudit, auditEntry].slice(-200);
        savedClockAuditLog = nextAudit;
        return {
          last_clock_undo: nextUndoRecord,
          clock_audit_log: nextAudit,
        };
      },
    });
    if (metaPatched?.error) {
      console.warn('[clock.js] Undo/audit settings patch warning:', metaPatched.error.message || metaPatched.error);
    }
  } catch (metaErr) {
    console.warn('[clock.js] Undo/audit settings patch skipped:', metaErr?.message || metaErr);
  }
  if (updated && typeof updated === 'object') {
    updated.settings = {
      ...(updated.settings && typeof updated.settings === 'object' ? updated.settings : settings),
      last_clock_undo: savedLastClockUndo,
      clock_audit_log: savedClockAuditLog,
    };
  }
  return { savedLastClockUndo, savedClockAuditLog };
}

/** Mass push notification informing active & bagged players that the tournament is starting. */
export async function fireTournamentStartNotification(sb, tournamentId, tournamentName) {
  if (!isOneSignalConfigured()) return;
  let entries;
  try {
    ({ rows: entries } = await readAllPages(
      () => sb
        .from('commander_tournament_entries')
        .select('id, player_id')
        .eq('tournament_id', tournamentId)
        .in('status', LIVE_ENTRY_STATUSES),
      { maxRows: 50000 }
    ));
  } catch (entriesErr) {
    console.error('[clock] Start notification entries lookup error:', entriesErr.message || entriesErr);
    return;
  }

  const playerIds = (entries || []).map((e) => e.player_id).filter(Boolean);
  if (playerIds.length === 0) return;

  await sendPushNotification({
    externalUserIds: playerIds,
    title: `${tournamentName || 'Tournament'} Starting Now`,
    message: 'The Tournament Is Starting! Please Take Your Seat.',
    url: `/hub/commander/tournament/${tournamentId}/my-status`,
    data: { type: 'tournament_starting', tournament_id: tournamentId },
  });
}
