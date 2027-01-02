import { withChipsIssued } from '../../../../src/lib/commander/chipsIssued';
import { pushBreakEnding } from '../../../../src/lib/commander/breakEndingPush';
import { registrationRefusal } from '../../../../src/lib/commander/registrationWindow';
import crypto from 'node:crypto';
import { venueDisplayBrand } from '../../../../src/lib/commander/venueDisplayBrand';
/**
 * Tournament Clock API
 * Reference: IMPLEMENTATION_PHASES.md - Phase 3 & Phase 5 (P5-17 decomposed)
 * GET /api/commander/tournaments/[id]/clock - Get clock state
 * POST /api/commander/tournaments/[id]/clock - Clock actions (start, pause, resume, next_level, etc.)
 *
 * Sub-handlers and telemetry builders live in `src/lib/commander/tournamentClockSubHandlers.js`.
 */
import { applyTournamentSettingsPatch } from '../../../../src/lib/commander/tournamentSettingsPatch';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardWriteStaff } from '../../../../src/lib/commander/auth';
import { denyNonDirector, denyTournamentMediaWrite, isTournamentDirector } from '../../../../src/lib/commander/tournamentRoles';
import { releaseEventTables } from '../../../../src/lib/commander/releaseEventTables';
import { applyTournamentToLeagues } from '../../../../src/lib/commander/leagueStandings';
import { notifySeatTables, tablesOfMoves } from '../../../../src/lib/commander/seatTableSync';
import { checkAndExecuteAutoBreak } from '../../../../src/lib/commander/tournamentAutoBreak';
import {
  effectivePrizePool,
  collectedPrizePool,
  collectedBountyPool,
  buildPayoutTable,
  bountyPortionPerEntry,
} from './payout';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { publishTournamentCoverage } from '../../../../src/lib/commander/tournamentCoverage';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { resolveFloorCaller } from '../../../../src/lib/commander/deviceCredential';
import { publicAlias } from '../../../../src/lib/commander/publicAlias';
import { isPublicTournamentRow, isClubJaqkSampleVenueId } from '../../../../src/lib/commander/publicVisibility';
import {
  JAQK_SANDBOX_DRY_RUN_MESSAGE,
  isClubJaqkProtectedDemoMutation,
} from '../../../../src/lib/commander/clubJaqkDemo24x7';
import { readAllPages } from '../../../../src/lib/commander/pagedRead';
import {
  getActiveMixedGame,
  getMilestoneAnnouncement,
  normalizeShotClockConfig,
  calculateRegistrationVelocityAndOverlay,
  validateStructurePreflight,
  evaluateFinalTableStructureAdjustment,
  computeLivePaceDriftAndOverflow,
} from '../../../../src/lib/commander/tournamentAnalytics';
import {
  summarizeFloorDispatchQueue,
  evaluatePlayerPenaltyState,
} from '../../../../src/lib/commander/tournamentOperationsWave5';
import {
  buildFloorWalkQuickQueue,
} from '../../../../src/lib/commander/tournamentOperationsWave7';
import { summarizeMysteryBountyPool } from '../../../../src/lib/commander/mysteryBounty';
import { dispatchLifecycleStage } from '../../../../src/lib/commander/tournamentLifecycle';
import { sanitizePauseReason } from '../../../../src/lib/commander/announcementVoices';
import {
  broadcastTableSync,
  resolveTableTabletCaller,
  denyWrongDeviceTable,
} from '../../../../src/lib/commander/tableTabletAuth';
import { lateRegistrationFeed } from '../../../../src/lib/commander/clockExtras';
import { loadScreenClockPreset } from '../../../../src/lib/commander/screenClockPreset';
import { describeNextColorUp } from '../../../../src/lib/commander/colorUpDisplay';
import { isStaleWrite } from '../../../../src/lib/commander/dbErrors';
import { prizePoolCounts, tournamentEntryTotal } from '../../../../src/lib/commander/prizePoolCounts';
import { dealPayoutTable, dealSavedForFirst } from '../../../../src/lib/commander/recordedDeal';
import {
  parseBlindStructure,
  displayLevelNumber,
  levelDurationMs,
  isBigBlindAnte,
  findNextColorUp,
  VALID_ANNOUNCER_VOICES,
  RESUMABLE_STATUSES,
  EMPTY_ANNOUNCER_CONFIG,
  sanitizeVenueAnnouncerConfig,
  parseClientPausedAtMs,
  resolvePauseEtaInput,
  closeOpenPauseHistory,
  computeTotalPausedMs,
  nextLevelStartTime,
  serverAdvanceDue,
  manualBreakMinutes,
  breakSecondsLeft,
  breakEndDue,
} from '../../../../src/lib/commander/tournamentClockEngine';
import {
  WAVE3_SETTINGS_CLOCK_ACTIONS,
  WAVE5_TO_8_DIRECTOR_CLOCK_ACTIONS,
  computeColorUpPrepAlert,
  computeMysteryRevealSplash,
  sanitizeClockPresetRow,
  formatClockBlindRow,
  buildPublicChipsPayload,
  buildPublicPayoutsPayload,
  buildWave3And4TelemetryBundle,
  buildWave5OperationalTelemetry,
  buildWave6BaseTelemetry,
  buildWave8TelemetryBundle,
  broadcastWave6FloorEvent,
  executeTagFeatureMoment,
  executeWave5TabletOrStaffSubAction,
  executeWave3SettingsSubAction,
  executeWave5To8DirectorSubAction,
  pushBlindsToTournamentTables,
  persistClockUndoAndAuditLog,
  fireTournamentStartNotification,
} from '../../../../src/lib/commander/tournamentClockSubHandlers';

export {
  isBigBlindAnte,
  findNextColorUp,
  VALID_ANNOUNCER_VOICES,
  RESUMABLE_STATUSES,
  closeOpenPauseHistory,
  computeTotalPausedMs,
  nextLevelStartTime,
  serverAdvanceDue,
  manualBreakMinutes,
  breakSecondsLeft,
  breakEndDue,
  computeColorUpPrepAlert,
  computeMysteryRevealSplash,
  sanitizeClockPresetRow,
  formatClockBlindRow,
  buildPublicChipsPayload,
  buildPublicPayoutsPayload,
  buildWave3And4TelemetryBundle,
  buildWave5OperationalTelemetry,
  buildWave6BaseTelemetry,
  buildWave8TelemetryBundle,
  broadcastWave6FloorEvent,
  executeTagFeatureMoment,
  executeWave5TabletOrStaffSubAction,
  executeWave3SettingsSubAction,
  executeWave5To8DirectorSubAction,
  pushBlindsToTournamentTables,
  persistClockUndoAndAuditLog,
  fireTournamentStartNotification,
};

const PRESET_PUBLIC_DISPLAY_OPTION_KEYS = [
  'show_prize_pool', 'show_payouts', 'show_icm', 'show_chip_chop', 'show_chip_colors',
  'show_next_round', 'show_schedule_preview', 'show_seating', 'screen_cycle_enabled',
  'screen_cycle_interval', 'sound_level_change', 'sound_break', 'sound_final_table',
  'voice_announcements', 'announcer_voice', 'burn_in_prevention', 'sound_pack',
  'logo_url', 'background_image_url',
];

const CARRIED_CLOCK_FIELDS = [
  'hand_for_hand',
  'hand_for_hand_started_at',
  'messages',
  'current_message',
  'on_break',
  'break_started_at',
  'break_ends_at',
  'break_minutes',
  'final_table',
  'final_table_started_at',
  'pre_break_status',
  'pause_reason',
  'pause_history',
  'pause_started_at',
  'total_paused_ms',
  'final_level_completed_pause',
  'late_reg_close_paused',
  'stop_at_level_paused',
  'bubble_auto_paused',
  'bag_pct_auto_paused',
  'completed_redraw_pauses',
  'itm_reached_at',
  'estimated_resume_at',
  'final_hands',
  'last_pause_idempotency_key',
];

export async function clockCallerSeesFullNames(req, supabase, tournamentVenueId) {
  if (tournamentVenueId === undefined || tournamentVenueId === null) return false;
  let caller;
  try {
    caller = await resolveFloorCaller(req, supabase);
  } catch (err) {
    console.warn('[clock.js] caller check failed:', err?.message || err);
    return false;
  }
  if (!caller || (caller.kind !== 'staff' && caller.kind !== 'device')) return false;
  return caller.venue_id !== undefined && caller.venue_id !== null
    && String(caller.venue_id) === String(tournamentVenueId);
}

const VENUE_VOICE_CACHE_TTL_MS = 60 * 1000;
const _venueAnnouncerConfigCache = new Map();

export function clearVenueAnnouncerCache(venueId) {
  if (venueId === undefined || venueId === null) {
    _venueAnnouncerConfigCache.clear();
    return;
  }
  _venueAnnouncerConfigCache.delete(String(venueId));
}

export async function getVenueAnnouncerConfig(venueId, sbClient = null) {
  if (!venueId) {
    return {
      defaultAnnouncerVoice: null,
      voiceRouting: { byTournamentType: {}, byZone: {} },
      customPaClips: [],
    };
  }
  const key = String(venueId);
  const now = Date.now();
  const cached = _venueAnnouncerConfigCache.get(key);
  if (cached && now - cached.at < VENUE_VOICE_CACHE_TTL_MS) {
    return cached.config;
  }
  try {
    const client = sbClient || getSupabase();
    const { data: vRow, error: vErr } = await client
      .from('commander_venue_settings')
      .select('desk_customization')
      .eq('venue_id', venueId)
      .maybeSingle();
    if (vErr) {
      return cached?.config || {
        defaultAnnouncerVoice: EMPTY_ANNOUNCER_CONFIG.defaultAnnouncerVoice,
        voiceRouting: { byTournamentType: {}, byZone: {} },
        customPaClips: [],
      };
    }
    const config = sanitizeVenueAnnouncerConfig(vRow?.desk_customization?.tc_config, vRow?.desk_customization);
    if (vRow) {
      if (_venueAnnouncerConfigCache.size > 500) _venueAnnouncerConfigCache.clear();
      _venueAnnouncerConfigCache.set(key, { config, at: now });
    }
    return config;
  } catch {
    return cached?.config || {
      defaultAnnouncerVoice: null,
      voiceRouting: { byTournamentType: {}, byZone: {} },
      customPaClips: [],
    };
  }
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/clock');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const CLOCK_TOURNAMENT_COLUMNS = [
  'id', 'venue_id', 'name', 'status', 'current_level', 'current_entries',
  'players_remaining', 'average_stack', 'total_chips_in_play', 'blind_structure',
  'settings', 'updated_at', 'buyin_amount', 'rebuy_amount', 'addon_amount',
  'guaranteed_pool', 'actual_prizepool', 'payout_structure', 'paying_places',
  'final_payouts', 'tournament_type', 'bounty_amount',
  'variant', 'is_multi_day', 'total_days', 'current_day', 'flight_label',
  'resume_time', 'late_registration_levels', 'late_reg_open', 'starting_chips',
  'allows_rebuys', 'rebuy_chips', 'addon_chips', 'actual_start', 'scheduled_start', 'tables_remaining',
  'broadcast_to_smarter',
  'poker_venues(id,name,logo_url,is_active,is_suppressed,canonical_venue_id)',
].join(', ');

const CLOCK_BACKFILL_TTL_MS = 60 * 1000;
const _clockBackfillAt = new Map();
function claimClockBackfill(tournamentId) {
  const now = Date.now();
  const last = _clockBackfillAt.get(tournamentId);
  if (last && now - last < CLOCK_BACKFILL_TTL_MS) return false;
  if (_clockBackfillAt.size > 500) _clockBackfillAt.clear();
  _clockBackfillAt.set(tournamentId, now);
  return true;
}

const SERVER_ADVANCE_CLAIM_TTL_MS = 30 * 1000;
const _serverAdvanceAt = new Map();
function claimServerAdvance(tournamentId, level) {
  const key = `${tournamentId}:${level}`;
  const now = Date.now();
  const last = _serverAdvanceAt.get(key);
  if (last && now - last < SERVER_ADVANCE_CLAIM_TTL_MS) return false;
  if (_serverAdvanceAt.size > 500) _serverAdvanceAt.clear();
  _serverAdvanceAt.set(key, now);
  return true;
}

async function serverAdvanceLevel(tournament, fromLevel) {
  const capture = {
    statusCode: 200,
    body: null,
    headersSent: false,
    setHeader() { return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; this.headersSent = true; return this; },
  };
  const systemReq = {
    method: 'POST',
    headers: {},
    query: { id: tournament.id },
    body: { action: 'next_level', from_level: fromLevel, server_auto: true },
  };
  const systemStaff = { id: null, venue_id: tournament.venue_id, role: 'system', name: 'Clock Auto-Advance' };
  await handleClockAction(systemReq, capture, tournament.id, systemStaff);
  return capture.statusCode === 200 && capture.body?.success !== false;
}

export async function advanceOverdueLevel(tournament, nowMs = Date.now()) {
  if (!tournament?.id) return false;
  const structure = parseBlindStructure(tournament.blind_structure);
  const level = tournament.current_level || 0;
  const row = structure[level];
  const clockState = tournament.settings?.clock_state || null;
  const levelDurationMs = (row?.duration ?? row?.duration_minutes ?? 0) * 60 * 1000;
  if (!serverAdvanceDue({ status: tournament.status, clockState, levelDurationMs, nowMs })) return false;
  if (!claimServerAdvance(tournament.id, level)) return false;
  try {
    return await serverAdvanceLevel(tournament, level);
  } catch (err) {
    console.warn('[clock.js] Server level advance skipped:', err?.message || err);
    return false;
  }
}

export async function endOverdueBreak(tournament, nowMs = Date.now()) {
  if (!tournament?.id) return false;
  const clockState = tournament.settings?.clock_state || null;
  if (!breakEndDue(clockState, nowMs)) return false;
  if (!claimServerAdvance(tournament.id, `break:${clockState.break_ends_at}`)) return false;
  const capture = {
    statusCode: 200, body: null, headersSent: false,
    setHeader() { return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; this.headersSent = true; return this; },
  };
  try {
    await handleClockAction(
      { method: 'POST', headers: {}, query: { id: tournament.id }, body: { action: 'end_break', server_auto: true } },
      capture, tournament.id,
      { id: null, venue_id: tournament.venue_id, role: 'system', name: 'Break Timer' }
    );
    return capture.statusCode === 200 && capture.body?.success !== false;
  } catch (err) {
    console.warn('[clock.js] Server break end skipped:', err?.message || err);
    return false;
  }
}

export default async function handler(req, res) {
  try {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const { id: tournamentId } = req.query;
    if (!tournamentId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Tournament ID Required' },
      });
    }

    if (req.method === 'GET') {
      return getClockState(req, res, tournamentId);
    }

    if (req.method === 'POST') {
      const body = req.body || {};
      // A hand report belongs to the media desk, never to a table device.
      if (body.action === 'tag_feature_moment') {
        const staff = await guardWriteStaff(req, res);
        if (!staff || denyTournamentMediaWrite(req, res, staff)) return;
        return executeTagFeatureMoment({ sb: getSupabase(), req, res, tournamentId, staff });
      }

      const isTabletTdaPenaltyServe = body.action === 'record_tda_penalty'
        && ['serve_hand', 'decrement'].includes(String(body.operation || body.mode || '').toLowerCase());
      if (isTabletTdaPenaltyServe || [
        'floor_dispatch_ticket',
        'advance_mixed_game',
        'submit_break_chips',
        'tag_team_swap',
        'record_chip_race',
        'record_satisfaction_pulse',
        'hand_for_hand_table_complete',
        'hand_for_hand_table_in_progress',
        'hand_for_hand_next_hand',
      ].includes(body.action)) {
        const caller = await resolveTableTabletCaller(req, res, getSupabase(), {
          allowDevice: body.action !== 'hand_for_hand_next_hand',
          guardStaffImpl: guardWriteStaff,
        });
        if (!caller.ok) return;
        if (body.action === 'hand_for_hand_next_hand' && caller.access === 'staff' && denyNonDirector(res, caller.staff)) {
          return;
        }
        return handleWave5TabletOrStaffAction(req, res, tournamentId, caller);
      }

      const _g = await guardWriteStaff(req, res);
      if (!_g) return;
      const isDisplayAutoAdvance = body.action === 'next_level' && body.from_level !== undefined && body.from_level !== null;
      if (!isDisplayAutoAdvance && denyNonDirector(res, _g)) return;
      return handleClockAction(req, res, tournamentId, _g);
    }

    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({
      success: false,
      error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function getClockState(req, res, tournamentId, alreadyAdvanced = false) {
  try {
    res.setHeader('Cache-Control', 'no-store, max-age=0');

    const include = String(req.query.include || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const wantsEntries = include.includes('chips') || include.includes('payouts') || include.includes('telemetry');

    const [tournamentRes, entriesRes] = await Promise.all([
      getSupabase()
        .from('commander_tournaments')
        .select(CLOCK_TOURNAMENT_COLUMNS)
        .eq('id', tournamentId)
        .maybeSingle(),
      wantsEntries
        ? readAllPages(
            () => getSupabase()
              .from('commander_tournament_entries')
              .select('commander_unlisted, id, player_name, status, table_number, seat_number, current_chips, rebuy_count, addon_taken, finish_position, payout_amount, payout_status, paid_at, created_at, eliminated_at')
              .eq('tournament_id', tournamentId)
              .neq('status', 'cancelled'),
            { maxRows: 50000 }
          ).then((r) => ({ data: r.rows, error: null }), (error) => ({ data: null, error }))
        : Promise.resolve({ data: null }),
    ]);

    const { data: storedTournament, error } = tournamentRes;
    const [tournament] = await withChipsIssued(getSupabase(), [storedTournament]);

    if (error || !tournament) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Not Found' },
      });
    }

    const fullNamesResolved = await clockCallerSeesFullNames(req, getSupabase(), tournament.venue_id);

    const isPublicForCaller = isClubJaqkSampleVenueId(tournament.venue_id)
      ? isPublicTournamentRow(tournament, { allowClubJaqkSampleVenue: true })
      : isPublicTournamentRow(tournament);
    if (!fullNamesResolved && !isPublicForCaller) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Not Found' },
      });
    }

    const blindStructure = parseBlindStructure(tournament.blind_structure);
    const currentLevel = tournament.current_level || 0;
    const currentBlind = blindStructure[currentLevel] || null;
    const settings = tournament.settings || {};
    let clockState = settings.clock_state || null;

    if (!clockState && ['running', 'paused', 'final_table'].includes(tournament.status)) {
      clockState = {
        isRunning: ['running', 'final_table'].includes(tournament.status),
        levelStartedAt: new Date().toISOString(),
        pausedAt: tournament.status === 'paused' ? new Date().toISOString() : null,
        pausedDuration: 0,
      };
      if (claimClockBackfill(tournamentId)) {
        try {
          const { error: guardErr } = await getSupabase()
            .from('commander_tournaments')
            .update({ settings: { ...settings, clock_state: clockState } })
            .eq('id', tournamentId)
            .is('settings->>clock_state', null);
          if (guardErr) {
            const { error: clockWriteErr } = await getSupabase().rpc('commander_clock_write', {
              p_tournament_id: tournamentId,
              p_clock_state: clockState,
            });
            if (clockWriteErr) {
              console.error('[clock.js] Clock backfill RPC fallback failed:', {
                tournamentId,
                code: clockWriteErr.code,
                message: clockWriteErr.message || clockWriteErr,
              });
            }
          }
        } catch (backfillErr) {
          console.warn('[clock.js] Clock backfill skipped:', backfillErr?.message || backfillErr);
        }
      }
    }

    if (!alreadyAdvanced && await endOverdueBreak(tournament)) {
      return getClockState(req, res, tournamentId, true);
    }

    const serverNowMs = Date.now();
    let timeRemaining = 0;
    if (currentBlind && clockState) {
      const levelDuration = (currentBlind.duration ?? currentBlind.duration_minutes ?? 0) * 60 * 1000;
      const elapsed = clockState.isRunning
        ? serverNowMs - new Date(clockState.levelStartedAt).getTime() - (clockState.pausedDuration || 0)
        : clockState.pausedAt
          ? new Date(clockState.pausedAt).getTime() - new Date(clockState.levelStartedAt).getTime() - (clockState.pausedDuration || 0)
          : 0;

      timeRemaining = Math.max(0, levelDuration - elapsed);

      if (!alreadyAdvanced
          && serverAdvanceDue({ status: tournament.status, clockState, levelDurationMs: levelDuration, nowMs: serverNowMs })
          && claimServerAdvance(tournamentId, currentLevel)) {
        try {
          const advanced = await serverAdvanceLevel(tournament, currentLevel);
          if (advanced) return getClockState(req, res, tournamentId, true);
        } catch (advanceErr) {
          console.warn('[clock.js] Server level advance skipped:', advanceErr?.message || advanceErr);
        }
      }
    }

    pushBreakEnding(getSupabase(), { tournament, clockState, blindRow: currentBlind, levelRemainingMs: timeRemaining, nowMs: serverNowMs });

    const remainingSeconds = Math.floor(timeRemaining / 1000);
    const isBba = isBigBlindAnte(currentBlind);
    const nextColorUp = findNextColorUp(blindStructure, currentLevel, remainingSeconds);
    const nextBlind = blindStructure[currentLevel + 1] || null;
    const currentPlayLevel = displayLevelNumber(blindStructure, currentLevel) || 1;
    const lateRegLevels = Number(tournament.late_registration_levels) || 0;

    const colorUpPrepAlert = computeColorUpPrepAlert({
      blindStructure,
      currentLevel,
      tournament,
      nextColorUp,
    });

    const isLateRegStillOpen = !registrationRefusal(tournament);
    const overlayForecast = (Number(tournament.guaranteed_pool) > 0 && isLateRegStillOpen)
      ? calculateRegistrationVelocityAndOverlay({
          guarantee: Number(tournament.guaranteed_pool) || 0,
          buyinAmount: Number(tournament.buyin_amount) || 0,
          bountyAmount: Number(tournament.bounty_amount) || 0,
          staffPoolPct: Number(settings.fee_breakdown?.staff_pool_pct ?? settings.staff_pool_pct ?? 0) || 0,
          promoDropPct: Number(settings.fee_breakdown?.promo_drop_pct ?? settings.promo_drop_pct ?? 0) || 0,
          currentEntries: Number(tournament.current_entries) || 0,
          currentLevel: currentPlayLevel,
          lateRegLevels: lateRegLevels || 8,
        })
      : null;

    const mysteryBountyReveal = computeMysteryRevealSplash(settings, serverNowMs);

    const preflight = ['scheduled', 'registration', 'registering'].includes(tournament.status)
      ? validateStructurePreflight({
          blindStructure,
          startingChips: Number(tournament.starting_chips) || 20000,
          lateRegLevels,
          gameVariant: settings.game_variant || tournament.variant || 'nlh',
          tournamentType: tournament.tournament_type || 'freezeout',
          bountyAmount: Number(tournament.bounty_amount) || 0,
          expectedEntries: Number(tournament.current_entries) || 50,
          mysteryBountyEnvelopes: settings.mystery_bounty?.tiers || settings.mystery_bounty_envelopes || null,
        })
      : null;

    let publicChips;
    let publicPayouts;
    let loadedEntries = [];

    if (wantsEntries) {
      if (entriesRes?.error) throw entriesRes.error;
      const entries = entriesRes.data || [];
      // Keep actual entry and payout totals while omitting retired names from telemetry.
      loadedEntries = entries.map(e => e.commander_unlisted ? { ...e, player_name: null } : e);

      if (include.includes('chips')) {
        publicChips = buildPublicChipsPayload({
          entries: entries.filter(e => !e.commander_unlisted),
          tournament,
          fullNames: Boolean(fullNamesResolved),
        });
      }

      if (include.includes('payouts')) {
        const isDeal = Array.isArray(tournament.final_payouts) && tournament.final_payouts.length > 0;
        const dealTable = isDeal
          ? dealPayoutTable(tournament.final_payouts, entries, dealSavedForFirst(tournament))
          : null;
        publicPayouts = buildPublicPayoutsPayload({
          entries,
          tournament,
          isDeal,
          dealTable,
          payoutHelpers: {
            effectivePrizePool,
            collectedPrizePool,
            collectedBountyPool,
            buildPayoutTable,
            bountyPortionPerEntry,
          },
        });
      }
    }

    let screenPreset;
    let presetRule;
    if (include.includes('preset')) {
      const askedPreset = typeof req.query.preset_id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(req.query.preset_id)
        ? req.query.preset_id
        : null;
      let loaded;
      if (askedPreset) {
        const { data: asked, error: askedError } = await getSupabase()
          .from('commander_clock_presets')
          .select('id,theme,display_options,is_default')
          .eq('venue_id', tournament.venue_id)
          .eq('id', askedPreset)
          .maybeSingle();
        if (askedError) console.warn('[clock] Could not load the asked preset:', askedError.message);
        loaded = { row: askedError ? undefined : (asked || null), rule: undefined };
      } else {
        loaded = await loadScreenClockPreset(getSupabase(), tournament, {
          nowMs: serverNowMs,
          columns: 'id,theme,display_options,is_default',
          tvPresetId: typeof req.query.tv_preset === 'string' ? req.query.tv_preset : null,
        });
      }
      presetRule = loaded.rule;
      screenPreset = sanitizeClockPresetRow(loaded.row, PRESET_PUBLIC_DISPLAY_OPTION_KEYS);
    }

    const announcerConfig = await getVenueAnnouncerConfig(tournament.venue_id);
    const defaultAnnouncerVoice = announcerConfig.defaultAnnouncerVoice;
    const voiceRouting = announcerConfig.voiceRouting;
    const customPaClips = announcerConfig.customPaClips;
    const paChimePreset = announcerConfig.paChimePreset || 'classic_chime';
    const paEqPreset = announcerConfig.paEqPreset || 'standard';
    const paSchedule = Array.isArray(announcerConfig.paSchedule) ? announcerConfig.paSchedule : [];
    const shotClockCouplePause = Boolean(announcerConfig.shotClockCouplePause);

    const rawLastUndo = settings.last_clock_undo && typeof settings.last_clock_undo === 'object'
      ? settings.last_clock_undo
      : null;
    const lastUndoExpiresMs = rawLastUndo?.expires_at ? Date.parse(String(rawLastUndo.expires_at)) : NaN;
    const lastClockUndo = rawLastUndo && Number.isFinite(lastUndoExpiresMs) && lastUndoExpiresMs > serverNowMs
      ? rawLastUndo
      : null;
    const clockAuditLog = Array.isArray(settings.clock_audit_log)
      ? settings.clock_audit_log.slice(-50).map((entry) => ({
          id: entry?.id || null,
          action: entry?.action || null,
          actor_name: entry?.actor_name
            ? (fullNamesResolved ? entry.actor_name : publicAlias(entry.actor_name))
            : null,
          at: entry?.at || null,
          level: Number.isFinite(Number(entry?.level)) ? Number(entry.level) : null,
          remaining_seconds: Number.isFinite(Number(entry?.remaining_seconds)) ? Number(entry.remaining_seconds) : null,
          reason: entry?.reason || null,
          client_paused_at: entry?.client_paused_at || null,
          skew_ms: Number.isFinite(Number(entry?.skew_ms)) ? Number(entry.skew_ms) : null,
        }))
      : [];
    const colorUpDetails = describeNextColorUp(blindStructure, currentLevel);
    const syncBreakGroup = settings.sync_break_group || null;
    const isPaused = tournament.status === 'paused';
    const parsedResumeMs = (isPaused && clockState?.estimated_resume_at)
      ? Date.parse(clockState.estimated_resume_at)
      : NaN;
    const publicPauseHistory = Array.isArray(clockState?.pause_history)
      ? clockState.pause_history.slice(-25).map((entry) => ({
          pausedAt: entry?.pausedAt || null,
          resumedAt: entry?.resumedAt || null,
          reason: entry?.reason || null,
          durationSeconds: Number.isFinite(Number(entry?.durationSeconds)) ? Number(entry.durationSeconds) : null,
        }))
      : [];
    const totalPausedMs = computeTotalPausedMs(clockState, tournament.status === 'paused', serverNowMs);
    const openPauseEntry = Array.isArray(clockState?.pause_history) && clockState.pause_history.length > 0 && !clockState.pause_history[clockState.pause_history.length - 1]?.resumedAt
      ? clockState.pause_history[clockState.pause_history.length - 1]
      : null;

    const fieldEntries = wantsEntries
      ? tournamentEntryTotal(prizePoolCounts(loadedEntries))
      : Number(tournament.current_entries) || 0;

    const {
      clockExtras,
      lateRegMetrics,
      wave3Telemetry,
      wave4Telemetry,
      elapsedPlayMinutes,
      tableMaxSeats,
      activePlayersNow,
      allocatedTablesNow,
      recentBusts30m,
    } = await buildWave3And4TelemetryBundle({
      sb: getSupabase(),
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
      tilesQuery: req.query.tiles,
    });

    // Wave 5 public-caller PII redaction gate (penalties & floor dispatch notes)
    const wave5LateRegMins = isLateRegStillOpen
      ? (lateRegMetrics?.secondsUntilLateRegClose != null
          ? Math.round(Number(lateRegMetrics.secondsUntilLateRegClose) / 60)
          : Math.max(0, Math.round(remainingSeconds / 60)))
      : 0;
    const wave5PenaltiesRaw = Array.isArray(settings.wave5_penalties) ? settings.wave5_penalties : [];
    const wave5ActivePenalties = wave5PenaltiesRaw
      .map((p) => {
        if (!p || typeof p !== 'object') return null;
        const evalState = evaluatePlayerPenaltyState({
          penaltyType: p.penalty_type || '1_orbit',
          tableSeats: Number(p.table_seats) || tableMaxSeats,
          handsElapsed: Number(p.hands_elapsed) || 0,
          startedAtMs: Number(p.started_at_ms) || serverNowMs,
          nowMs: serverNowMs,
          priorPenaltyCount: Number(p.prior_penalty_count) || 0,
          reason: fullNamesResolved ? (p.reason || '') : '',
        });
        const row = {
          id: p.id || null,
          player_id: fullNamesResolved ? (p.player_id || null) : null,
          player_name: fullNamesResolved ? (p.player_name || 'Player') : publicAlias(p.player_name || 'Player'),
          table_number: p.table_number ?? null,
          seat_number: p.seat_number ?? null,
          started_at_ms: Number(p.started_at_ms) || serverNowMs,
          ...evalState,
        };
        if (!fullNamesResolved) {
          delete row.reason;
        }
        return row;
      })
      .filter((p) => p && p.is_active);

    const rawFloorDispatchTickets = Array.isArray(settings.wave5_floor_dispatch) ? settings.wave5_floor_dispatch : [];
    const sanitizedFloorDispatchInput = fullNamesResolved
      ? rawFloorDispatchTickets
      : rawFloorDispatchTickets.map((t) => {
          if (!t || typeof t !== 'object') return t;
          const {
            notes: _omitNotes,
            ruling_summary: _omitRulingSummary,
            requested_by: _omitRequestedBy,
            ...rest
          } = t;
          return rest;
        });
    const rawFloorDispatchSummary = summarizeFloorDispatchQueue(sanitizedFloorDispatchInput, { nowMs: serverNowMs });
    const sanitizedFloorDispatchQueue = fullNamesResolved
      ? rawFloorDispatchSummary
      : (() => {
          if (!rawFloorDispatchSummary || typeof rawFloorDispatchSummary !== 'object') return rawFloorDispatchSummary;
          const stripTicketNotes = (ticket) => {
            if (!ticket || typeof ticket !== 'object') return ticket;
            const { notes: _n, ruling_summary: _rs, requested_by: _rb, ...safeTicket } = ticket;
            return safeTicket;
          };
          return {
            ...rawFloorDispatchSummary,
            ...(Array.isArray(rawFloorDispatchSummary.open_tickets)
              ? { open_tickets: rawFloorDispatchSummary.open_tickets.map(stripTicketNotes) }
              : {}),
            ...(Array.isArray(rawFloorDispatchSummary.tickets)
              ? { tickets: rawFloorDispatchSummary.tickets.map(stripTicketNotes) }
              : {}),
          };
        })();

    const wave5Telemetry = buildWave5OperationalTelemetry({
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
    });

    // Wave 6 & Wave 7 public-caller PII redaction gate
    const wave6RawChipRaces = Array.isArray(settings.wave6_chip_races) ? settings.wave6_chip_races : [];
    const wave6ChipRaceHistory = fullNamesResolved
      ? wave6RawChipRaces
      : wave6RawChipRaces.map((r) => {
          if (!r || typeof r !== 'object') return r;
          const { recorded_by: _stripRecordedBy, ...rest } = r;
          return {
            ...rest,
            winners: Array.isArray(r.winners)
              ? r.winners.map((w) => (w && typeof w === 'object' ? { ...w, player_name: publicAlias(w.player_name) } : w))
              : [],
          };
        });
    const wave6Telemetry = {
      ...buildWave6BaseTelemetry({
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
      }),
      chip_race_history: wave6ChipRaceHistory,
    };

    const wave7OpenFloorTickets = Array.isArray(wave5Telemetry?.floor_dispatch_queue?.open_tickets)
      ? wave5Telemetry.floor_dispatch_queue.open_tickets
      : (Array.isArray(settings.wave5_floor_dispatch)
          ? settings.wave5_floor_dispatch.filter((t) => t && String(t.status || 'open') !== 'resolved')
          : []);
    const wave7RawRfid = (settings.wave7_rfid_snapshot && typeof settings.wave7_rfid_snapshot === 'object' && !Array.isArray(settings.wave7_rfid_snapshot))
      ? settings.wave7_rfid_snapshot
      : null;
    const wave7RfidFeatureTable = !wave7RawRfid
      ? null
      : fullNamesResolved
        ? wave7RawRfid
        : (() => {
            const { ingested_by: _stripIngestedBy, ...rfidRest } = wave7RawRfid;
            return {
              ...rfidRest,
              seats: Array.isArray(wave7RawRfid.seats)
                ? wave7RawRfid.seats.map((s) => (s && typeof s === 'object' ? { ...s, player_name: publicAlias(s.player_name) } : s))
                : [],
              eliminations_detected: Array.isArray(wave7RawRfid.eliminations_detected)
                ? wave7RawRfid.eliminations_detected.map((n) => publicAlias(n))
                : [],
            };
          })();
    const wave7Telemetry = {
      floor_walk_queue: fullNamesResolved
        ? buildFloorWalkQuickQueue({
            floorTickets: wave7OpenFloorTickets,
            activePenalties: wave5ActivePenalties,
            pendingChipApprovals: Array.isArray(settings.wave7_pending_chip_approvals) ? settings.wave7_pending_chip_approvals : [],
            readyTableBreaks: Array.isArray(settings.wave7_ready_table_breaks) ? settings.wave7_ready_table_breaks : [],
          })
        : { total: 0, total_items: 0, urgent_count: 0, items: [] },
      rfid_feature_table: wave7RfidFeatureTable,
      lifecycle_cadence_history: fullNamesResolved
        ? (Array.isArray(settings.wave7_lifecycle_cadence) ? settings.wave7_lifecycle_cadence : [])
        : [],
    };

    const wave8Telemetry = buildWave8TelemetryBundle({
      tournament,
      settings,
      currentBlind,
      elapsedPlayMinutes,
      loadedEntries,
      serverNowMs,
      tableMaxSeats,
      fullNamesResolved,
      bountyPortion: bountyPortionPerEntry(tournament),
    });

    const venueBrand = venueDisplayBrand(tournament.poker_venues, tournament.venue_id);

    return res.status(200).json({
      success: true,
      data: {
        preset: screenPreset,
        ...(presetRule ? { preset_rule: { source: presetRule.source, next_change_ms: presetRule.next_change_ms } } : {}),
        defaultAnnouncerVoice,
        voiceRouting,
        customPaClips,
        paChimePreset,
        paEqPreset,
        paSchedule,
        shotClockCouplePause,
        lastClockUndo,
        clockAuditLog,
        colorUpDetails,
        syncBreakGroup,
        server_now: new Date(serverNowMs).toISOString(),
        server_now_ms: serverNowMs,
        is_bba: isBba,
        next_color_up: nextColorUp,
        tournament: {
          id: tournament.id,
          venue_id: tournament.venue_id,
          venue_name: venueBrand.name,
          venue_logo_url: venueBrand.logo_url,
          name: tournament.name,
          status: tournament.status,
          current_level: currentLevel,
          current_entries: tournament.current_entries,
          total_entries: fieldEntries,
          public_results: isPublicTournamentRow(tournament),
          players_remaining: tournament.players_remaining,
          average_stack: tournament.average_stack,
          total_chips_in_play: tournament.total_chips_in_play,
        },
        clock: {
          isRunning: clockState?.isRunning || false,
          isPaused: tournament.status === 'paused',
          handForHand: Boolean(clockState?.hand_for_hand || tournament.status === 'hand_for_hand'),
          handForHandState: (settings.hand_for_hand_state && typeof settings.hand_for_hand_state === 'object')
            ? settings.hand_for_hand_state
            : null,
          timeRemaining: remainingSeconds,
          remaining_ms: timeRemaining,
          levelDuration: currentBlind?.duration ?? currentBlind?.duration_minutes ?? 0,
          levelStartedAt: clockState?.levelStartedAt,
          pausedAt: tournament.status === 'paused' ? (openPauseEntry?.pausedAt || clockState?.pause_started_at || clockState?.pausedAt || null) : null,
          pauseReason: isPaused ? (clockState?.pause_reason || null) : null,
          estimatedResumeAt: isPaused ? (clockState?.estimated_resume_at || null) : null,
          estimatedResumeSecondsLeft: (isPaused && clockState?.estimated_resume_at && Number.isFinite(parsedResumeMs))
            ? Math.max(0, Math.floor((parsedResumeMs - serverNowMs) / 1000))
            : null,
          pauseEtaReady: Boolean(isPaused && clockState?.estimated_resume_at && Number.isFinite(parsedResumeMs) && parsedResumeMs <= serverNowMs),
          finalHands: clockState?.final_hands || null,
          pauseHistory: publicPauseHistory,
          totalPausedMs,
          onBreak: Boolean(clockState?.on_break),
          breakEndsAt: clockState?.on_break ? (clockState.break_ends_at || null) : null,
          breakSecondsLeft: breakSecondsLeft(clockState, serverNowMs),
          lateRegistration: lateRegistrationFeed({
            tournament,
            blindStructure,
            currentLevelIndex: currentLevel,
            remainingSeconds,
            clockState,
            nowMs: serverNowMs,
          }),
        },
        ...(clockExtras ? { extras: clockExtras } : {}),
        currentMessage: (() => {
          const m = clockState?.current_message || settings?.current_message || null;
          if (!m) return null;
          if (m.expires_at && new Date(m.expires_at).getTime() <= Date.now()) return null;
          return m;
        })(),
        currentBlind: currentBlind ? {
          ...formatClockBlindRow(currentBlind, blindStructure, currentLevel),
          isDinnerBreak: Boolean(currentBlind.is_dinner_break) || /dinner/i.test(String(currentBlind.label || '')),
          isDayBreak: Boolean(currentBlind.is_day_break) || /bag\s*&\s*tag|end\s+of\s+day/i.test(String(currentBlind.label || '')),
        } : null,
        nextBlind: formatClockBlindRow(nextBlind, blindStructure, currentLevel + 1),
        blindStructure: blindStructure.map((b, i) => formatClockBlindRow(b, blindStructure, i, { currentIndex: currentLevel })),
        meta: {
          game_variant: settings.game_variant || tournament.variant || 'nlh',
          flight_label: tournament.flight_label || settings.flight_label || null,
          is_multi_day: Boolean(tournament.is_multi_day || settings.is_multi_day),
          total_days: tournament.total_days || settings.total_days || 1,
          current_day: tournament.current_day || 1,
          table_max: settings.table_max || 9,
          redraw_levels: Array.isArray(settings.redraw_levels) ? settings.redraw_levels : [27, 18, 9],
          currency: settings.currency || 'USD',
          shot_clock: normalizeShotClockConfig(tournament),
          color_up_prep_alert: colorUpPrepAlert,
          overlay_forecast: overlayForecast,
          mystery_bounty_reveal: mysteryBountyReveal,
          preflight,
          mixed_game: getActiveMixedGame(
            settings.game_variant || tournament.variant || 'nlh',
            Math.max(0, currentPlayLevel - 1)
          ),
          mystery_bounty_summary: (settings.mystery_bounty?.tiers?.length || settings.mystery_bounty_envelopes?.length)
            ? summarizeMysteryBountyPool(
                settings.mystery_bounty?.tiers?.length
                  ? settings.mystery_bounty
                  : { tiers: settings.mystery_bounty_envelopes, draws: settings.mystery_bounty_draws || [] }
              )
            : null,
          milestone_cue: getMilestoneAnnouncement({
            currentRow: currentBlind,
            nextRow: nextBlind,
            secondsRemaining: timeRemaining,
            currentPlayLevel,
            lateRegLevels: Number(tournament.late_registration_levels) || 0,
            flightLabel: tournament.flight_label || '',
          }),
          bag_and_tag_alert: Boolean(
            currentBlind?.is_day_break
            || (Number(settings.bag_and_tag_level) > 0 && currentPlayLevel >= Number(settings.bag_and_tag_level))
          ),
        },
        wave3_telemetry: wave3Telemetry,
        wave4_telemetry: wave4Telemetry,
        wave5_telemetry: wave5Telemetry,
        wave6_telemetry: wave6Telemetry,
        wave7_telemetry: wave7Telemetry,
        wave8_telemetry: wave8Telemetry,
        chips: publicChips,
        payouts: publicPayouts,
      },
    });
  } catch (error) {
    console.warn('Get clock state error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Get Clock State' },
    });
  }
}

async function handleWave5TabletOrStaffAction(req, res, tournamentId, caller) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    const action = String(req.body?.action || '').trim();
    const { data: storedTournament, error: fetchError } = await getSupabase()
      .from('commander_tournaments')
      .select('id, venue_id, name, status, variant, total_chips_in_play, players_remaining, current_entries, starting_chips, rebuy_chips, addon_chips, actual_start, settings, updated_at')
      .eq('id', tournamentId)
      .maybeSingle();
    const [tournament] = await withChipsIssued(getSupabase(), [storedTournament]);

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

    const rawTableNum = req.body?.table_number;
    const hasExplicitTable = rawTableNum !== undefined && rawTableNum !== null && rawTableNum !== '';
    if (caller.access === 'device' && hasExplicitTable && denyWrongDeviceTable(res, caller, rawTableNum)) {
      return;
    }
    const tableNumber = hasExplicitTable
      ? Number(rawTableNum)
      : (caller.tableNumber != null ? Number(caller.tableNumber) : 1);
    if (hasExplicitTable && (!Number.isInteger(tableNumber) || tableNumber <= 0)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'table_number Must Be A Positive Integer' },
      });
    }

    const nowMs = Date.now();

    if ([
      'hand_for_hand_table_complete',
      'hand_for_hand_table_in_progress',
      'hand_for_hand_next_hand',
    ].includes(action)) {
      const nowIso = new Date(nowMs).toISOString();
      const [entriesTblRes, roomTblRes] = await Promise.all([
        getSupabase()
          .from('commander_tournament_entries')
          .select('table_number')
          .eq('tournament_id', tournamentId)
          .in('status', ['active', 'seated'])
          .not('table_number', 'is', null),
        getSupabase()
          .from('commander_tables')
          .select('table_number')
          .eq('venue_id', tournament.venue_id)
          .eq('tournament_id', tournamentId),
      ]);
      const tableSet = new Set();
      for (const row of entriesTblRes.data || []) {
        const n = Number(row?.table_number);
        if (Number.isInteger(n) && n > 0) tableSet.add(n);
      }
      for (const row of roomTblRes.data || []) {
        const n = Number(row?.table_number);
        if (Number.isInteger(n) && n > 0) tableSet.add(n);
      }
      const discoveredTables = Array.from(tableSet).sort((a, b) => a - b);

      if (action !== 'hand_for_hand_next_hand') {
        if (!Number.isInteger(tableNumber) || tableNumber <= 0) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Valid Positive table_number Is Required' },
          });
        }
        if (discoveredTables.length > 0 && !discoveredTables.includes(tableNumber)) {
          return res.status(400).json({
            success: false,
            error: { code: 'TABLE_NOT_IN_TOURNAMENT', message: `Table ${tableNumber} Is Not An Active Table In This Tournament` },
          });
        }
      }

      let responseState = null;
      const patched = await applyTournamentSettingsPatch(getSupabase(), {
        tournamentId,
        venueId: tournament.venue_id,
        computePatch: (fresh) => {
          const prevH4h = (fresh.hand_for_hand_state && typeof fresh.hand_for_hand_state === 'object')
            ? fresh.hand_for_hand_state
            : {};
          const prevClock = (fresh.clock_state && typeof fresh.clock_state === 'object')
            ? fresh.clock_state
            : {};
          const activeTables = discoveredTables.length > 0
            ? discoveredTables
            : (Array.isArray(prevH4h.active_tables)
                ? prevH4h.active_tables.map((t) => Number(t)).filter((n) => Number.isInteger(n) && n > 0)
                : [tableNumber].filter((n) => Number.isInteger(n) && n > 0));
          const prevRound = Math.max(1, Number(prevH4h.round_number) || 1);
          const prevCompleted = (Array.isArray(prevH4h.completed_tables) ? prevH4h.completed_tables : [])
            .map((t) => Number(t))
            .filter((n) => activeTables.includes(n));

          let nextRound = prevRound;
          let nextCompleted = prevCompleted;
          let autoUnlocked = false;
          let nextAnnouncement = null;

          if (action === 'hand_for_hand_next_hand') {
            nextRound = prevRound + 1;
            nextCompleted = [];
            nextAnnouncement = {
              id: `h4h_round_${nextRound}_${nowMs}`,
              text: `Hand-For-Hand Round #${nextRound}: Dealers, Deal One Hand Only!`,
              message: `Hand-For-Hand Round #${nextRound}: Dealers, Deal One Hand Only!`,
              type: 'hand_for_hand',
              created_at: nowIso,
              expires_at: new Date(nowMs + 60 * 1000).toISOString(),
            };
          } else if (action === 'hand_for_hand_table_in_progress') {
            nextCompleted = prevCompleted.filter((n) => n !== tableNumber);
          } else {
            nextCompleted = Array.from(new Set([...prevCompleted, tableNumber])).sort((a, b) => a - b);
            if (activeTables.length > 0 && activeTables.every((t) => nextCompleted.includes(t))) {
              autoUnlocked = true;
              nextRound = prevRound + 1;
              nextCompleted = [];
              nextAnnouncement = {
                id: `h4h_auto_unlock_${nextRound}_${nowMs}`,
                text: `All ${activeTables.length} Tables Complete - Dealers, Deal Hand #${nextRound}!`,
                message: `All ${activeTables.length} Tables Complete - Dealers, Deal Hand #${nextRound}!`,
                type: 'hand_for_hand',
                created_at: nowIso,
                expires_at: new Date(nowMs + 60 * 1000).toISOString(),
              };
            }
          }

          const pendingTables = activeTables.filter((t) => !nextCompleted.includes(t));
          const nextH4hState = {
            ...prevH4h,
            active: Boolean(prevClock.hand_for_hand || tournament.status === 'hand_for_hand' || prevH4h.active !== false),
            round_number: nextRound,
            active_tables: activeTables,
            completed_tables: nextCompleted,
            pending_tables: pendingTables,
            completed_count: nextCompleted.length,
            total_tables: activeTables.length,
            all_tables_complete: activeTables.length > 0 && nextCompleted.length >= activeTables.length,
            auto_unlocked: autoUnlocked,
            ...(autoUnlocked || action === 'hand_for_hand_next_hand'
              ? { last_unlocked_round: prevRound, last_unlocked_at: nowIso }
              : {}),
            updated_at: nowIso,
          };
          responseState = nextH4hState;

          const patchOut = { hand_for_hand_state: nextH4hState };
          if (nextAnnouncement) {
            patchOut.current_message = nextAnnouncement;
            patchOut.clock_state = {
              ...prevClock,
              hand_for_hand: true,
              current_message: nextAnnouncement,
            };
          }
          return patchOut;
        },
      });

      if (patched.notFound) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
      if (patched.conflict) return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' } });
      if (patched.error) return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Sync Hand-For-Hand State' } });

      broadcastTableSync({
        venueId: tournament.venue_id,
        tournamentId,
        tableNumber: action === 'hand_for_hand_next_hand' ? null : tableNumber,
        reason: responseState?.auto_unlocked ? 'hand_for_hand_auto_unlocked' : 'hand_for_hand_updated',
      });
      broadcastWave6FloorEvent({
        tournamentId,
        eventType: responseState?.auto_unlocked ? 'hand_for_hand_auto_unlocked' : 'hand_for_hand_table_status',
        tableNumber: action === 'hand_for_hand_next_hand' ? null : tableNumber,
        payload: responseState,
      });

      return res.status(200).json({
        success: true,
        data: {
          ...responseState,
          hand_for_hand_state: responseState,
        },
      });
    }

    return executeWave5TabletOrStaffSubAction({
      sb: getSupabase(),
      req,
      res,
      tournamentId,
      tournament,
      caller,
      action,
      tableNumber,
      hasExplicitTable,
      nowMs,
      submissions: req.body?.submissions,
    });
  } catch (err) {
    console.warn('[clock.js] Wave 5 tablet/staff action exception:', err?.message || err);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Process Wave 5 Clock Action' },
    });
  }
}

export async function handleClockAction(req, res, tournamentId, staff) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    const { action } = req.body || {};

    const { data: tournament, error: fetchError } = await getSupabase()
      .from('commander_tournaments')
      .select('*')
      .eq('id', tournamentId)
      .maybeSingle();

    if (fetchError || !tournament) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Not Found' },
      });
    }

    if (denyCrossVenue(res, staff, tournament)) return;

    const settings = tournament.settings || {};
    let clockState = settings.clock_state || {
      isRunning: false,
      levelStartedAt: null,
      pausedAt: null,
      pausedDuration: 0,
    };

    const RUNNING_STATES = ['running', 'final_table', 'hand_for_hand'];
    const ACTIVE_STATES = ['running', 'paused', 'final_table', 'hand_for_hand'];
    const isCurrentlyRunning = RUNNING_STATES.includes(tournament.status);
    const resumeStatus = (state) => (RESUMABLE_STATUSES.includes(state.pre_break_status)
      ? state.pre_break_status
      : (state.pre_break_status && state.final_table === true ? 'final_table' : 'running'));

    // Wave 3 TD floor/tablet settings actions (`fleet_shot_clock_activate`, `fleet_time_bank_grant`, `apply_heads_up_halve`, `table_break_ready`, `broadcast_preset_announcement`)
    if (
      action === 'fleet_shot_clock_activate'
      || action === 'fleet_time_bank_grant'
      || action === 'apply_heads_up_halve'
      || action === 'table_break_ready'
      || action === 'broadcast_preset_announcement'
      || WAVE3_SETTINGS_CLOCK_ACTIONS.includes(action)
    ) {
      return executeWave3SettingsSubAction({
        sb: getSupabase(),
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
      });
    }

    // Wave 7 lifecycle cadence dispatch
    if (action === 'dispatch_lifecycle_cadence') {
      const stageId = String(req.body?.stage_id || '').trim();
      const outcome = await dispatchLifecycleStage(getSupabase(), {
        tournamentId,
        venueId: tournament.venue_id,
        stageId,
        source: 'director',
        actorId: staff?.id || null,
      });
      if (!outcome.ok) {
        return res.status(outcome.httpStatus).json({
          success: false,
          error: { code: outcome.code, message: outcome.message },
          data: { cadence: outcome.counts || null },
        });
      }
      return res.status(200).json({ success: true, data: { cadence: outcome.record } });
    }

    // Wave 5-8 director settings actions (`resolve_floor_dispatch`, `record_player_penalty`, `advance_player_penalty_hand`, `approve_chip_edit_queue`, `wave5_settings_patch`, `log_sponsor_airtime`, `record_bsf_forfeiture`, `ingest_rfid_snapshot`, `mystery_bounty_reveal`, `record_tda_penalty`, `publish_media_update`, `enroll_satellite_winner`, `save_fx_currency`, `replay_offline_queue`)
    if (
      action === 'mystery_bounty_reveal'
      || action === 'record_tda_penalty'
      || action === 'publish_media_update'
      || action === 'enroll_satellite_winner'
      || action === 'save_fx_currency'
      || action === 'replay_offline_queue'
      || action === 'wave5_settings_patch'
      || action === 'advance_player_penalty_hand'
      || action === 'approve_chip_edit_queue'
      || action === 'record_bsf_forfeiture'
      || action === 'ingest_rfid_snapshot'
      || WAVE5_TO_8_DIRECTOR_CLOCK_ACTIONS.includes(action)
    ) {
      return executeWave5To8DirectorSubAction({
        sb: getSupabase(),
        req,
        res,
        action,
        tournamentId,
        tournament,
        staff,
        settings,
      });
    }

    // Snapshot previous state before mutating so 30s Undo and Clock Audit Log capture exact pre-change state.
    const preActionNowMs = Date.now();
    const preActionStructure = parseBlindStructure(tournament.blind_structure);
    const preActionLevel = Number(tournament.current_level || 0);
    const preActionBlind = preActionStructure[preActionLevel] || null;
    const previousClockStateSnapshot = settings.clock_state && typeof settings.clock_state === 'object'
      ? JSON.parse(JSON.stringify(settings.clock_state))
      : null;
    let preActionRemainingSeconds = null;
    if (preActionBlind && clockState && clockState.levelStartedAt) {
      const preDurationMs = (preActionBlind.duration ?? preActionBlind.duration_minutes ?? 0) * 60 * 1000;
      const preElapsedMs = clockState.isRunning
        ? preActionNowMs - new Date(clockState.levelStartedAt).getTime() - (clockState.pausedDuration || 0)
        : clockState.pausedAt
          ? new Date(clockState.pausedAt).getTime() - new Date(clockState.levelStartedAt).getTime() - (clockState.pausedDuration || 0)
          : 0;
      preActionRemainingSeconds = Math.floor(Math.max(0, preDurationMs - preElapsedMs) / 1000);
    } else if (Number.isFinite(Number(tournament.level_time_remaining))) {
      preActionRemainingSeconds = Number(tournament.level_time_remaining);
    }

    let updates = {};

    switch (action) {
      case 'undo_last': {
        const undoRecord = settings.last_clock_undo && typeof settings.last_clock_undo === 'object'
          ? settings.last_clock_undo
          : null;
        const undoExpiresMs = undoRecord?.expires_at ? Date.parse(String(undoRecord.expires_at)) : NaN;
        if (!undoRecord || !Number.isFinite(undoExpiresMs) || Date.now() > undoExpiresMs) {
          return res.status(409).json({
            success: false,
            error: { code: 'UNDO_EXPIRED', message: 'Last Clock Action Undo Window Has Expired' },
          });
        }
        updates = {};
        if (typeof undoRecord.previous_status === 'string' && undoRecord.previous_status) {
          updates.status = undoRecord.previous_status;
        }
        if (Number.isInteger(Number(undoRecord.previous_level))) {
          updates.current_level = Number(undoRecord.previous_level);
        }
        if (undoRecord.previous_time_remaining !== undefined && undoRecord.previous_time_remaining !== null) {
          const prevRem = Number(undoRecord.previous_time_remaining);
          if (Number.isFinite(prevRem) && prevRem >= 0) {
            updates.level_time_remaining = Math.round(prevRem);
          }
        }
        clockState = undoRecord.previous_clock_state && typeof undoRecord.previous_clock_state === 'object'
          ? { ...undoRecord.previous_clock_state }
          : {
              isRunning: RUNNING_STATES.includes(undoRecord.previous_status),
              levelStartedAt: new Date().toISOString(),
              pausedAt: undoRecord.previous_status === 'paused' ? new Date().toISOString() : null,
              pausedDuration: 0,
            };
        break;
      }

      case 'start':
        if (['completed', 'cancelled'].includes(tournament.status)) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Cannot Start A Completed Or Cancelled Tournament' },
          });
        }
        if (tournament.status === 'paused') {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Paused. Use Resume Instead.' },
          });
        }
        if (isCurrentlyRunning) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Already Running' },
          });
        }
        updates = {
          status: 'running',
          actual_start: new Date().toISOString(),
          current_level: 0,
        };
        clockState = {
          isRunning: true,
          levelStartedAt: new Date().toISOString(),
          pausedAt: null,
          pause_started_at: null,
          pausedDuration: 0,
          total_paused_ms: 0,
          pause_reason: null,
          pause_history: [],
          final_level_completed_pause: false,
          late_reg_close_paused: false,
          stop_at_level_paused: false,
          bubble_auto_paused: false,
          bag_pct_auto_paused: false,
          completed_redraw_pauses: [],
          itm_reached_at: null,
          estimated_resume_at: null,
          final_hands: null,
          last_pause_idempotency_key: null,
          on_break: false,
          break_started_at: null,
          break_ends_at: null,
          break_minutes: null,
          pre_break_status: null,
        };

        fireTournamentStartNotification(getSupabase(), tournamentId, tournament.name).catch((err) =>
          console.warn('[clock.js] Start notification failed:', err.message)
        );
        break;

      case 'pause': {
        const rawIdempotencyKey = typeof req.body?.idempotency_key === 'string'
          ? req.body.idempotency_key.trim().slice(0, 80)
          : '';
        if (
          rawIdempotencyKey
          && clockState.isRunning === false
          && clockState.last_pause_idempotency_key === rawIdempotencyKey
        ) {
          const idemNowMs = Date.now();
          const idemStructure = parseBlindStructure(tournament.blind_structure);
          const idemLevel = Number(tournament.current_level || 0);
          const idemBlind = idemStructure[idemLevel] || null;
          let idemRemainingMs = 0;
          if (idemBlind && clockState.levelStartedAt) {
            const idemDuration = (idemBlind.duration ?? idemBlind.duration_minutes ?? 0) * 60 * 1000;
            const idemElapsed = clockState.pausedAt
              ? new Date(clockState.pausedAt).getTime() - new Date(clockState.levelStartedAt).getTime() - (clockState.pausedDuration || 0)
              : 0;
            idemRemainingMs = Math.max(0, idemDuration - idemElapsed);
          }
          const idemRemainingSeconds = Math.floor(idemRemainingMs / 1000);
          return res.status(200).json({
            success: true,
            data: {
              server_now: new Date(idemNowMs).toISOString(),
              server_now_ms: idemNowMs,
              remaining_seconds: idemRemainingSeconds,
              is_bba: isBigBlindAnte(idemBlind),
              next_color_up: findNextColorUp(idemStructure, idemLevel, idemRemainingSeconds),
              tournament,
              clock: clockState,
              idempotent: true,
              message: 'Tournament Pause Successful',
            },
          });
        }
        if (!isCurrentlyRunning) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Running' },
          });
        }
        const now = new Date();
        const pauseEta = resolvePauseEtaInput(req.body, now.getTime());
        if (pauseEta.error) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: pauseEta.error },
          });
        }
        const clientMs = parseClientPausedAtMs(req.body?.client_paused_at);
        const rawLevelStartMs = clockState.levelStartedAt ? new Date(clockState.levelStartedAt).getTime() : 0;
        const levelStartMs = Number.isFinite(rawLevelStartMs) ? rawLevelStartMs : 0;
        const effectivePauseMs = Number.isFinite(clientMs) && clientMs > 0
          ? Math.min(now.getTime(), Math.max(levelStartMs, now.getTime() - 15000, clientMs))
          : now.getTime();
        const pauseNow = new Date(effectivePauseMs).toISOString();
        const pauseReason = sanitizePauseReason(req.body?.pause_reason);
        const prevHistory = Array.isArray(clockState.pause_history) ? clockState.pause_history : [];
        const nextHistory = [
          ...prevHistory.slice(-24),
          {
            pausedAt: pauseNow,
            resumedAt: null,
            reason: pauseReason,
            durationSeconds: null,
            actor: staff.display_name || staff.name || null,
          },
        ];
        updates = { status: 'paused' };
        clockState = {
          isRunning: false,
          levelStartedAt: clockState.levelStartedAt || pauseNow,
          pausedAt: pauseNow,
          pause_started_at: pauseNow,
          pausedDuration: clockState.pausedDuration || 0,
          pause_reason: pauseReason,
          pause_history: nextHistory,
          estimated_resume_at: pauseEta.provided ? pauseEta.iso : null,
          last_pause_idempotency_key: rawIdempotencyKey || null,
          pre_break_status: tournament.status,
        };
        break;
      }

      case 'set_pause_reason': {
        if (tournament.status !== 'paused') {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Paused' },
          });
        }
        const pauseEta = resolvePauseEtaInput(req.body, Date.now());
        if (pauseEta.error) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: pauseEta.error },
          });
        }
        const nextReason = sanitizePauseReason(req.body?.pause_reason);
        const prevHistory = Array.isArray(clockState.pause_history) ? [...clockState.pause_history] : [];
        if (prevHistory.length > 0 && !prevHistory[prevHistory.length - 1]?.resumedAt) {
          prevHistory[prevHistory.length - 1] = {
            ...prevHistory[prevHistory.length - 1],
            reason: nextReason,
          };
        }
        clockState = {
          ...clockState,
          pause_reason: nextReason,
          pause_history: prevHistory,
          ...(pauseEta.provided ? { estimated_resume_at: pauseEta.iso } : {}),
        };
        break;
      }

      case 'set_pause_eta': {
        if (tournament.status !== 'paused') {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Paused' },
          });
        }
        const pauseEta = resolvePauseEtaInput(req.body, Date.now());
        if (pauseEta.error) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: pauseEta.error },
          });
        }
        clockState = {
          ...clockState,
          estimated_resume_at: pauseEta.provided ? pauseEta.iso : null,
        };
        break;
      }

      case 'clear_pause_eta': {
        if (!ACTIVE_STATES.includes(tournament.status)) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Active' },
          });
        }
        clockState = {
          ...clockState,
          estimated_resume_at: null,
        };
        break;
      }

      case 'start_final_hands': {
        if (!ACTIVE_STATES.includes(tournament.status)) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Active' },
          });
        }
        const now = new Date();
        const nowIso = now.toISOString();
        const drawnRandomly = Boolean(req.body?.draw_random === true || req.body?.total_hands == null);
        const total = drawnRandomly
          ? crypto.randomInt(3, 8)
          : Math.min(7, Math.max(3, Math.round(Number(req.body.total_hands) || 5)));
        const finalHandsReason = `Final ${total} Hands Of The Night`;
        const nextFinalHands = {
          active: true,
          total,
          current: 1,
          completed: false,
          drawn_randomly: drawnRandomly,
          started_at: nowIso,
        };
        if (isCurrentlyRunning) {
          const prevHistory = Array.isArray(clockState.pause_history) ? clockState.pause_history : [];
          updates = { status: 'paused' };
          clockState = {
            ...clockState,
            isRunning: false,
            levelStartedAt: clockState.levelStartedAt || nowIso,
            pausedAt: nowIso,
            pause_started_at: nowIso,
            pausedDuration: clockState.pausedDuration || 0,
            pause_reason: finalHandsReason,
            estimated_resume_at: null,
            final_hands: nextFinalHands,
            pause_history: [
              ...prevHistory.slice(-24),
              {
                pausedAt: nowIso,
                resumedAt: null,
                reason: finalHandsReason,
                durationSeconds: null,
                actor: staff.display_name || staff.name || null,
              },
            ],
            pre_break_status: tournament.status,
          };
        } else {
          const prevHistory = Array.isArray(clockState.pause_history) ? [...clockState.pause_history] : [];
          if (prevHistory.length > 0 && !prevHistory[prevHistory.length - 1]?.resumedAt) {
            prevHistory[prevHistory.length - 1] = {
              ...prevHistory[prevHistory.length - 1],
              reason: finalHandsReason,
            };
          }
          clockState = {
            ...clockState,
            isRunning: false,
            pause_reason: finalHandsReason,
            pause_history: prevHistory,
            final_hands: nextFinalHands,
          };
        }
        break;
      }

      case 'advance_final_hand': {
        if (!clockState.final_hands?.active) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Final Hands Countdown Is Not Active' },
          });
        }
        const now = new Date();
        const fh = clockState.final_hands;
        const current = Number(fh.current) || 1;
        const total = Number(fh.total) || 5;
        let nextFinalHands;
        let nextReason;
        if (current < total) {
          nextFinalHands = { ...fh, current: current + 1 };
          nextReason = `Final ${total} Hands Of The Night (Hand ${current + 1} Of ${total})`;
        } else {
          nextFinalHands = {
            ...fh,
            current: total,
            completed: true,
            completed_at: fh.completed_at || now.toISOString(),
          };
          nextReason = 'Final Hands Complete - Bag And Tag';
        }
        const prevHistory = Array.isArray(clockState.pause_history) ? [...clockState.pause_history] : [];
        if (prevHistory.length > 0 && !prevHistory[prevHistory.length - 1]?.resumedAt) {
          prevHistory[prevHistory.length - 1] = {
            ...prevHistory[prevHistory.length - 1],
            reason: nextReason,
          };
        }
        clockState = {
          ...clockState,
          pause_reason: nextReason,
          pause_history: prevHistory,
          final_hands: nextFinalHands,
        };
        break;
      }

      case 'clear_final_hands': {
        if (!ACTIVE_STATES.includes(tournament.status)) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Active' },
          });
        }
        clockState = { ...clockState, final_hands: null };
        break;
      }

      case 'resume': {
        if (tournament.status !== 'paused') {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Paused' },
          });
        }
        const resumeNowMs = Date.now();
        const resumeNowIso = new Date(resumeNowMs).toISOString();
        const resumeTo = resumeStatus(clockState);
        const closedPause = closeOpenPauseHistory(clockState, resumeNowMs);
        const wasFinalLevelAutoPaused = clockState.final_level_completed_pause === true;
        updates = { status: resumeTo };
        clockState = {
          isRunning: true,
          levelStartedAt: wasFinalLevelAutoPaused ? resumeNowIso : clockState.levelStartedAt,
          pausedAt: null,
          pause_started_at: null,
          pausedDuration: wasFinalLevelAutoPaused
            ? 0
            : (clockState.pausedDuration || 0) + (clockState.pausedAt ? resumeNowMs - new Date(clockState.pausedAt).getTime() : 0),
          pause_reason: null,
          pause_history: closedPause.pause_history,
          total_paused_ms: closedPause.total_paused_ms,
          final_level_completed_pause: false,
          estimated_resume_at: null,
          final_hands: req.body?.keep_final_hands === true ? (clockState.final_hands || null) : null,
          last_pause_idempotency_key: null,
          ...(wasFinalLevelAutoPaused ? { extended: true } : {}),
          on_break: false,
          break_started_at: null,
          break_ends_at: null,
          break_minutes: null,
          pre_break_status: null,
        };
        break;
      }

      case 'next_level': {
        if (!ACTIVE_STATES.includes(tournament.status)) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Active' },
          });
        }
        const { from_level } = req.body || {};
        if (from_level !== undefined && from_level !== null &&
            Number(tournament.current_level || 0) !== Number(from_level)) {
          return res.status(409).json({
            success: false,
            error: { code: 'LEVEL_CONFLICT', message: 'Level Already Advanced By Another Client' },
          });
        }
        const isSystemAutoAdvance = staff?.role === 'system' || req.body?.server_auto === true;
        if (!isSystemAutoAdvance && !isTournamentDirector(staff)) {
          const currentDurationMs = levelDurationMs(tournament, clockState);
          if (!serverAdvanceDue({
            status: tournament.status,
            clockState,
            levelDurationMs: currentDurationMs,
            nowMs: Date.now(),
            graceMs: 0,
          })) {
            return res.status(409).json({
              success: false,
              error: {
                code: 'LEVEL_NOT_ELAPSED',
                message: 'Current Blind Level Timer Has Not Elapsed On The Server Clock',
              },
            });
          }
        }
        const blindStructure = parseBlindStructure(tournament.blind_structure);
        const prevLevelIdx = Number(tournament.current_level || 0);
        const nextLevel = prevLevelIdx + 1;

        let effectiveRules = {};
        if (isCurrentlyRunning) {
          let venueRules = {};
          try {
            const { data: vRow, error: vRowErr } = await getSupabase()
              .from('commander_venue_settings')
              .select('desk_customization')
              .eq('venue_id', tournament.venue_id)
              .maybeSingle();
            if (vRowErr) {
              console.warn('[clock.js] Venue settings read failed:', vRowErr.message);
            }
            if (
              vRow?.desk_customization?.tc_config?.auto_pause_rules
              && typeof vRow.desk_customization.tc_config.auto_pause_rules === 'object'
              && !Array.isArray(vRow.desk_customization.tc_config.auto_pause_rules)
            ) {
              venueRules = vRow.desk_customization.tc_config.auto_pause_rules;
            }
          } catch { /* fallback */ }
          const tourneyRules = (
            settings.auto_pause_rules
            && typeof settings.auto_pause_rules === 'object'
            && !Array.isArray(settings.auto_pause_rules)
          ) ? settings.auto_pause_rules : {};
          effectiveRules = { ...venueRules, ...tourneyRules };
        }

        const priorLevelRow = blindStructure[prevLevelIdx];
        const priorPlayLevel = displayLevelNumber(blindStructure, prevLevelIdx);
        const stopAtLevelTarget = Number(effectiveRules.stop_at_level) || 0;
        if (
          isCurrentlyRunning
          && stopAtLevelTarget > 0
          && !clockState.stop_at_level_paused
          && !priorLevelRow?.is_break
          && priorPlayLevel === stopAtLevelTarget
        ) {
          const pauseNow = new Date().toISOString();
          const prevHistory = Array.isArray(clockState.pause_history) ? clockState.pause_history : [];
          const hasNextRow = nextLevel < blindStructure.length;
          updates = hasNextRow
            ? { current_level: nextLevel, status: 'paused' }
            : { status: 'paused' };
          clockState = {
            isRunning: false,
            levelStartedAt: hasNextRow ? pauseNow : (clockState.levelStartedAt || pauseNow),
            pausedAt: pauseNow,
            pause_started_at: pauseNow,
            pausedDuration: hasNextRow ? 0 : (clockState.pausedDuration || 0),
            pause_reason: 'Day 1 Bag And Tag Target Reached',
            stop_at_level_paused: true,
            estimated_resume_at: null,
            ...(hasNextRow ? {} : { final_level_completed_pause: true, extended: true }),
            pause_history: [
              ...prevHistory.slice(-24),
              {
                pausedAt: pauseNow,
                resumedAt: null,
                reason: 'Day 1 Bag And Tag Target Reached',
                durationSeconds: null,
                actor: 'Auto-Pause (Day 1 Stop Level)',
              },
            ],
            pre_break_status: tournament.status,
          };
          break;
        }

        if (nextLevel >= blindStructure.length) {
          const autoPauseFinal = req.body?.auto_pause_final_level === true || effectiveRules.on_final_level_end === true;
          if (autoPauseFinal && isCurrentlyRunning) {
            const pauseNow = new Date().toISOString();
            const prevHistory = Array.isArray(clockState.pause_history) ? clockState.pause_history : [];
            updates = { status: 'paused' };
            clockState = {
              isRunning: false,
              levelStartedAt: clockState.levelStartedAt || pauseNow,
              pausedAt: pauseNow,
              pause_started_at: pauseNow,
              pausedDuration: clockState.pausedDuration || 0,
              pause_reason: 'Final Level Completed',
              final_level_completed_pause: true,
              estimated_resume_at: null,
              pause_history: [
                ...prevHistory.slice(-24),
                {
                  pausedAt: pauseNow,
                  resumedAt: null,
                  reason: 'Final Level Completed',
                  durationSeconds: null,
                  actor: staff.display_name || staff.name || 'Auto-Pause',
                },
              ],
              pre_break_status: tournament.status,
              extended: true,
            };
            break;
          }
          updates = {};
          clockState = {
            isRunning: isCurrentlyRunning,
            levelStartedAt: new Date().toISOString(),
            pausedAt: tournament.status === 'paused' ? new Date().toISOString() : null,
            pausedDuration: 0,
            extended: true,
          };
          break;
        }

        const lateRegCap = Number(tournament.late_registration_levels) || 0;
        const nextLevelRow = blindStructure[nextLevel];
        const nextPlayLevel = displayLevelNumber(blindStructure, nextLevel);
        if (
          isCurrentlyRunning
          && effectiveRules.on_late_reg_close === true
          && lateRegCap > 0
          && !clockState.late_reg_close_paused
          && priorPlayLevel <= lateRegCap
          && !nextLevelRow?.is_break
          && nextPlayLevel > lateRegCap
        ) {
          const pauseNow = new Date().toISOString();
          const prevHistory = Array.isArray(clockState.pause_history) ? clockState.pause_history : [];
          updates = { current_level: nextLevel, status: 'paused' };
          clockState = {
            isRunning: false,
            levelStartedAt: pauseNow,
            pausedAt: pauseNow,
            pause_started_at: pauseNow,
            pausedDuration: 0,
            pause_reason: 'Late Registration Closed - Prize Pool Verification',
            late_reg_close_paused: true,
            estimated_resume_at: null,
            pause_history: [
              ...prevHistory.slice(-24),
              {
                pausedAt: pauseNow,
                resumedAt: null,
                reason: 'Late Registration Closed - Prize Pool Verification',
                durationSeconds: null,
                actor: 'Auto-Pause (Late Reg Close)',
              },
            ],
            pre_break_status: tournament.status,
          };
          break;
        }

        const nextLevelStartMs = nextLevelStartTime({
          priorClockState: clockState,
          priorDurationMs: (priorLevelRow?.duration ?? priorLevelRow?.duration_minutes ?? 0) * 60 * 1000,
          isRunning: isCurrentlyRunning,
          nowMs: Date.now(),
        });
        updates = { current_level: nextLevel };
        clockState = {
          isRunning: isCurrentlyRunning,
          levelStartedAt: new Date(nextLevelStartMs).toISOString(),
          pausedAt: tournament.status === 'paused' ? new Date().toISOString() : null,
          pausedDuration: 0,
        };
        break;
      }

      case 'prev_level':
      case 'previous_level': {
        if (!ACTIVE_STATES.includes(tournament.status)) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Active' },
          });
        }
        const currentLevelNow = tournament.current_level || 0;
        if (currentLevelNow <= 0) {
          return res.status(400).json({
            success: false,
            error: { code: 'AT_FIRST_LEVEL', message: 'Already On The First Level' },
          });
        }
        updates = { current_level: currentLevelNow - 1 };
        clockState = {
          isRunning: isCurrentlyRunning,
          levelStartedAt: new Date().toISOString(),
          pausedAt: tournament.status === 'paused' ? new Date().toISOString() : null,
          pausedDuration: 0,
        };
        break;
      }

      case 'set_level': {
        if (!ACTIVE_STATES.includes(tournament.status)) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Active' },
          });
        }
        const { level, level_index } = req.body || {};
        const structureRows = parseBlindStructure(tournament.blind_structure);
        const maxLevel = Math.max(0, structureRows.length - 1);
        let targetLevel;
        if (level_index !== undefined && level_index !== null) {
          const parsedIdx = Number(level_index);
          if (!Number.isInteger(parsedIdx)) {
            return res.status(400).json({
              success: false,
              error: { code: 'VALIDATION_ERROR', message: 'Valid Level Index Required' },
            });
          }
          targetLevel = structureRows.length > 0
            ? Math.min(maxLevel, Math.max(0, parsedIdx))
            : Math.max(0, parsedIdx);
        } else {
          if (typeof level !== 'number' || !Number.isInteger(level) || level < 0) {
            return res.status(400).json({
              success: false,
              error: { code: 'VALIDATION_ERROR', message: 'Valid Level Required' },
            });
          }
          if (structureRows.length > 0 && level > maxLevel) {
            return res.status(400).json({
              success: false,
              error: {
                code: 'LEVEL_OUT_OF_RANGE',
                message: `Level Must Be Between 0 And ${maxLevel.toLocaleString()}`,
              },
            });
          }
          targetLevel = level;
        }
        const nowIso = new Date().toISOString();
        updates = { current_level: targetLevel };
        clockState = {
          isRunning: isCurrentlyRunning,
          levelStartedAt: nowIso,
          pausedAt: tournament.status === 'paused' ? nowIso : null,
          pausedDuration: 0,
        };
        break;
      }

      case 'adjust_time': {
        if (!ACTIVE_STATES.includes(tournament.status)) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Active' },
          });
        }
        const rawDelta = Number(req.body?.delta_seconds);
        if (!Number.isFinite(rawDelta) || !Number.isInteger(rawDelta)) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Valid Delta Seconds Required' },
          });
        }
        const clampedDelta = Math.min(3600, Math.max(-3600, rawDelta));
        const nowMs = Date.now();
        const levelMs = levelDurationMs(tournament, clockState);
        const refMs = (!clockState.isRunning && clockState.pausedAt)
          ? new Date(clockState.pausedAt).getTime()
          : nowMs;
        let currentRemainingMs = levelMs;
        if (clockState.levelStartedAt) {
          const startedMs = new Date(clockState.levelStartedAt).getTime();
          const elapsedMs = refMs - startedMs - (clockState.pausedDuration || 0);
          currentRemainingMs = Math.max(0, levelMs - elapsedMs);
        }
        const nextRemainingMs = Math.max(0, currentRemainingMs + clampedDelta * 1000);
        const baseMs = levelMs > 0 ? levelMs : Math.max(nextRemainingMs, 60000);
        const levelStartedAtMs = nowMs - baseMs + nextRemainingMs;
        clockState = {
          ...clockState,
          isRunning: isCurrentlyRunning,
          levelStartedAt: new Date(levelStartedAtMs).toISOString(),
          pausedAt: tournament.status === 'paused' ? new Date(nowMs).toISOString() : null,
          pausedDuration: 0,
        };
        break;
      }

      case 'set_time': {
        if (!ACTIVE_STATES.includes(tournament.status)) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Active' },
          });
        }
        const rawSeconds = Number(req.body?.seconds);
        if (!Number.isFinite(rawSeconds) || rawSeconds < 0) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Valid Seconds Required' },
          });
        }
        const targetSecs = Math.min(7200, Math.max(0, Math.round(rawSeconds)));
        const levelMs = levelDurationMs(tournament, clockState);
        const nowMs = Date.now();
        const baseMs = levelMs > 0 ? levelMs : Math.max(targetSecs * 1000, 60000);
        const levelStartedAtMs = nowMs - baseMs + targetSecs * 1000;
        clockState = {
          ...clockState,
          isRunning: isCurrentlyRunning,
          levelStartedAt: new Date(levelStartedAtMs).toISOString(),
          pausedAt: tournament.status === 'paused' ? new Date(nowMs).toISOString() : null,
          pausedDuration: 0,
        };
        break;
      }

      case 'add_time': {
        if (!ACTIVE_STATES.includes(tournament.status)) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Active' },
          });
        }
        if (!clockState.levelStartedAt) break;
        const addSecs = Math.min(3600, Math.max(1, Number(req.body?.seconds) || 60));
        const started = new Date(clockState.levelStartedAt);
        started.setSeconds(started.getSeconds() + addSecs);
        clockState.levelStartedAt = started.toISOString();
        break;
      }

      case 'subtract_time': {
        if (!ACTIVE_STATES.includes(tournament.status)) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Active' },
          });
        }
        if (!clockState.levelStartedAt) break;
        const subSecs = Math.min(3600, Math.max(1, Number(req.body?.seconds) || 60));
        const startedMs = new Date(clockState.levelStartedAt).getTime();
        const refMs = (!clockState.isRunning && clockState.pausedAt)
          ? new Date(clockState.pausedAt).getTime()
          : Date.now();
        const elapsedMs = refMs - startedMs - (clockState.pausedDuration || 0);
        const levelMs = levelDurationMs(tournament, clockState);
        const maxRemoveMs = Math.max(0, levelMs - elapsedMs);
        const removeMs = Math.min(subSecs * 1000, maxRemoveMs);
        clockState.levelStartedAt = new Date(startedMs - removeMs).toISOString();
        break;
      }

      case 'start_break': {
        if (!ACTIVE_STATES.includes(tournament.status)) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Active' },
          });
        }
        const breakNow = new Date().toISOString();
        const breakMinutes = manualBreakMinutes(req.body?.minutes ?? req.body?.break_minutes, tournament);
        const breakEndsAt = new Date(Date.now() + breakMinutes * 60000).toISOString();
        if (isCurrentlyRunning) {
          updates = { status: 'paused' };
          clockState = {
            ...clockState,
            isRunning: false,
            pausedAt: breakNow,
            pause_started_at: breakNow,
            pause_reason: null,
            estimated_resume_at: null,
            pausedDuration: clockState.pausedDuration || 0,
            on_break: true,
            break_started_at: breakNow,
            break_minutes: breakMinutes,
            break_ends_at: breakEndsAt,
            pre_break_status: tournament.status,
          };
        } else {
          clockState = {
            ...clockState,
            isRunning: false,
            estimated_resume_at: null,
            on_break: true,
            break_started_at: clockState.break_started_at || breakNow,
            break_minutes: breakMinutes,
            break_ends_at: breakEndsAt,
          };
        }
        break;
      }

      case 'end_break': {
        if (!ACTIVE_STATES.includes(tournament.status)) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Active' },
          });
        }
        if (tournament.status === 'paused') {
          const endBreakNowMs = Date.now();
          const closedPause = closeOpenPauseHistory(clockState, endBreakNowMs);
          updates = { status: resumeStatus(clockState) };
          clockState = {
            ...clockState,
            isRunning: true,
            pausedAt: null,
            pause_started_at: null,
            pause_reason: null,
            estimated_resume_at: null,
            pause_history: closedPause.pause_history,
            total_paused_ms: closedPause.total_paused_ms,
            pausedDuration: (clockState.pausedDuration || 0) + (clockState.pausedAt ? endBreakNowMs - new Date(clockState.pausedAt).getTime() : 0),
            on_break: false,
            break_started_at: null,
            break_ends_at: null,
            break_minutes: null,
            pre_break_status: null,
          };
        } else {
          clockState = {
            ...clockState,
            estimated_resume_at: null,
            on_break: false,
            break_started_at: null,
            break_ends_at: null,
            break_minutes: null,
          };
        }
        break;
      }

      case 'break': {
        if (!ACTIVE_STATES.includes(tournament.status)) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Active' },
          });
        }
        const isCurrentlyOnBreak = clockState?.on_break || false;
        clockState = {
          ...clockState,
          estimated_resume_at: null,
          on_break: !isCurrentlyOnBreak,
          break_started_at: !isCurrentlyOnBreak ? new Date().toISOString() : null,
          break_ends_at: null,
          break_minutes: null,
        };
        if (!isCurrentlyOnBreak && isCurrentlyRunning) {
          const breakToggleNow = new Date().toISOString();
          updates = { status: 'paused' };
          clockState = {
            ...clockState,
            isRunning: false,
            pausedAt: breakToggleNow,
            pause_started_at: breakToggleNow,
            pause_reason: null,
            pausedDuration: clockState.pausedDuration || 0,
            pre_break_status: tournament.status,
          };
        } else if (isCurrentlyOnBreak && tournament.status === 'paused') {
          const resumeNowMs = Date.now();
          const closedPause = closeOpenPauseHistory(clockState, resumeNowMs);
          updates = { status: resumeStatus(clockState) };
          clockState = {
            ...clockState,
            isRunning: true,
            pausedAt: null,
            pause_started_at: null,
            pause_reason: null,
            pause_history: closedPause.pause_history,
            total_paused_ms: closedPause.total_paused_ms,
            pausedDuration: (clockState.pausedDuration || 0) + (clockState.pausedAt ? resumeNowMs - new Date(clockState.pausedAt).getTime() : 0),
            pre_break_status: null,
          };
        }
        break;
      }

      case 'final_table': {
        if (!ACTIVE_STATES.includes(tournament.status)) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Running' },
          });
        }
        const alreadyFinalTable = tournament.status === 'final_table' || clockState.final_table === true;
        const ftNow = new Date().toISOString();
        let autoPauseFt = req.body?.auto_pause === true;
        if (!autoPauseFt && tournament.status !== 'paused' && !alreadyFinalTable) {
          try {
            const { data: vRow, error: vRowErr } = await getSupabase()
              .from('commander_venue_settings')
              .select('desk_customization')
              .eq('venue_id', tournament.venue_id)
              .maybeSingle();
            if (vRowErr) {
              console.warn('[clock.js] Venue settings read failed:', vRowErr.message);
            }
            autoPauseFt = vRow?.desk_customization?.tc_config?.auto_pause_rules?.on_final_table === true;
          } catch { /* fallback */ }
        }
        if (tournament.status === 'paused') {
          clockState = {
            ...clockState,
            final_table: true,
            final_table_started_at: clockState.final_table_started_at || ftNow,
            pre_break_status: 'final_table',
          };
        } else if (autoPauseFt && !alreadyFinalTable) {
          const prevHistory = Array.isArray(clockState.pause_history) ? clockState.pause_history : [];
          updates = { status: 'paused' };
          clockState = {
            ...clockState,
            isRunning: false,
            levelStartedAt: clockState.levelStartedAt || ftNow,
            pausedAt: ftNow,
            pause_started_at: ftNow,
            pausedDuration: clockState.pausedDuration || 0,
            pause_reason: 'Final Table Redraw',
            final_table: true,
            final_table_started_at: clockState.final_table_started_at || ftNow,
            pause_history: [
              ...prevHistory.slice(-24),
              {
                pausedAt: ftNow,
                resumedAt: null,
                reason: 'Final Table Redraw',
                durationSeconds: null,
                actor: staff.display_name || staff.name || 'Auto-Pause',
              },
            ],
            pre_break_status: 'final_table',
          };
        } else {
          updates = { status: 'final_table' };
          clockState = {
            ...clockState,
            final_table: true,
            final_table_started_at: clockState.final_table_started_at || ftNow,
          };
        }
        break;
      }

      case 'apply_ft_rollback': {
        if (!ACTIVE_STATES.includes(tournament.status)) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Active' },
          });
        }
        const structureRows = parseBlindStructure(tournament.blind_structure);
        const maxLevel = Math.max(0, structureRows.length - 1);
        let rollbackTarget = req.body?.target_level_index;
        if (rollbackTarget === undefined || rollbackTarget === null || rollbackTarget === '') {
          const evalRes = evaluateFinalTableStructureAdjustment({
            playersRemaining: Number(tournament.players_remaining) || 0,
            totalChipsInPlay: Number((await withChipsIssued(getSupabase(), [tournament]))[0].total_chips_in_play) || 0,
            blindStructure: structureRows,
            currentLevelIndex: Number(tournament.current_level) || 0,
            ftMinAvgBb: Number(settings.ft_min_avg_bb) || 25,
            ftTargetAvgBb: Number(settings.ft_target_avg_bb) || 30,
            tableMax: Number(settings.table_max) || 9,
          });
          rollbackTarget = evalRes.recommendedLevelIndex;
        }
        const parsedIdx = Number(rollbackTarget);
        if (!Number.isInteger(parsedIdx) || parsedIdx < 0 || (structureRows.length > 0 && parsedIdx > maxLevel)) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Valid target_level_index Required For Final Table Rollback' },
          });
        }
        const rollbackNowIso = new Date().toISOString();
        updates = { current_level: parsedIdx };
        clockState = {
          isRunning: isCurrentlyRunning,
          levelStartedAt: rollbackNowIso,
          pausedAt: tournament.status === 'paused' ? rollbackNowIso : null,
          pausedDuration: 0,
        };
        break;
      }

      case 'end': {
        if (!ACTIVE_STATES.includes(tournament.status)) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Cannot Be Ended' },
          });
        }
        if (isClubJaqkProtectedDemoMutation(req, staff, tournament.venue_id)) {
          const { data: runTourneys, error: runErr } = await getSupabase()
            .from('commander_tournaments')
            .select('id')
            .eq('venue_id', tournament.venue_id)
            .in('status', ['running', 'paused', 'final_table'])
            .limit(10);
          if (runErr) {
            console.warn('[clock.js] demo tournament count warning:', runErr.message || runErr);
          }
          if (runErr || (Array.isArray(runTourneys) ? runTourneys.length : 0) <= 2) {
            return res.status(200).json({
              success: true,
              data: {
                dry_run: true,
                demo_protected: true,
                message: JAQK_SANDBOX_DRY_RUN_MESSAGE,
              },
            });
          }
        }
        const endNowMs = Date.now();
        const closedEndPause = tournament.status === 'paused'
          ? closeOpenPauseHistory(clockState, endNowMs)
          : {
              pause_history: Array.isArray(clockState?.pause_history) ? clockState.pause_history.slice(-25) : [],
              total_paused_ms: computeTotalPausedMs(clockState, false, endNowMs),
            };
        updates = {
          status: 'completed',
          ended_at: new Date(endNowMs).toISOString(),
        };
        clockState = {
          isRunning: false,
          levelStartedAt: null,
          pausedAt: null,
          pause_started_at: null,
          pausedDuration: 0,
          pause_reason: null,
          pause_history: closedEndPause.pause_history,
          total_paused_ms: closedEndPause.total_paused_ms,
          on_break: false,
          break_started_at: null,
          break_ends_at: null,
          break_minutes: null,
          pre_break_status: null,
          final_level_completed_pause: false,
          estimated_resume_at: null,
          final_hands: null,
        };
        break;
      }

      default:
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Invalid Action' },
        });
    }

    if (clockState) {
      const previous = settings.clock_state || {};
      const carried = {};
      for (const key of CARRIED_CLOCK_FIELDS) {
        if (clockState[key] === undefined && previous[key] !== undefined) {
          carried[key] = previous[key];
        }
      }
      clockState = { ...carried, ...clockState };
    }

    const { data: updatedRow, error: updateError } = await getSupabase()
      .rpc('commander_record_clock_correction', {
        p_tournament_id: tournamentId,
        p_clock_state: clockState,
        p_updates: updates,
        p_expected: {
          clock_state: settings.clock_state ?? null,
          status: tournament.status,
          current_level: tournament.current_level ?? null,
        },
        p_actor_id: staff.id ?? null,
        p_actor_name: staff.display_name || staff.name || null,
        p_action: action,
      });

    if (isStaleWrite(updateError)) {
      return res.status(409).json({
        success: false,
        error: { code: 'CLOCK_CONFLICT', message: 'Clock Changed On Another Device. Review The Current Clock Before Retrying.' },
      });
    }
    if (updateError) {
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Update Clock State' },
      });
    }

    if (updates.status === 'completed' && tournament.status !== 'completed') {
      try {
        await releaseEventTables(getSupabase(), { tournamentId, venueId: tournament.venue_id });
      } catch (relErr) {
        console.error('[clock.js] end: releasing tables failed', relErr?.message || relErr);
      }
      try {
        await applyTournamentToLeagues(getSupabase(), tournamentId);
      } catch (leagueErr) {
        console.error('[clock.js] end: league standings update failed', leagueErr?.message || leagueErr);
      }
    }

    if (updates.current_level !== undefined && updates.current_level !== tournament.current_level) {
      await pushBlindsToTournamentTables({
        sb: getSupabase(),
        tournamentId,
        blindStructure: parseBlindStructure(tournament.blind_structure),
        levelIndex: updates.current_level,
      });
    }

    const updated = updatedRow;

    let autoBreakResult = null;
    if (
      (action === 'next_level' || action === 'set_level') &&
      updates.current_level !== undefined &&
      updated
    ) {
      autoBreakResult = await checkAndExecuteAutoBreak(tournamentId, updated);
      if (autoBreakResult && autoBreakResult.executed !== false) {
        notifySeatTables({
          venueId: updated.venue_id ?? tournament.venue_id,
          tournamentId,
          tables: [autoBreakResult.break_table, ...tablesOfMoves(autoBreakResult.moves)],
          reason: 'auto_table_break',
        });
      }
    }

    const coverage = ['start', 'final_table', 'end'].includes(action)
      ? await publishTournamentCoverage(getSupabase(), tournamentId, tournament.venue_id)
      : null;

    const postNowMs = Date.now();
    const postNowIso = new Date(postNowMs).toISOString();
    const postBlindStructure = parseBlindStructure(updated?.blind_structure ?? tournament.blind_structure);
    const postCurrentLevel = Number(updated?.current_level ?? updates.current_level ?? tournament.current_level ?? 0);
    const postCurrentBlind = postBlindStructure[postCurrentLevel] || null;
    let postRemainingMs = 0;
    if (postCurrentBlind && clockState && clockState.levelStartedAt) {
      const postLevelDuration = (postCurrentBlind.duration ?? postCurrentBlind.duration_minutes ?? 0) * 60 * 1000;
      const postElapsed = clockState.isRunning
        ? postNowMs - new Date(clockState.levelStartedAt).getTime() - (clockState.pausedDuration || 0)
        : clockState.pausedAt
          ? new Date(clockState.pausedAt).getTime() - new Date(clockState.levelStartedAt).getTime() - (clockState.pausedDuration || 0)
          : 0;
      postRemainingMs = Math.max(0, postLevelDuration - postElapsed);
    }
    const postRemainingSeconds = Math.floor(postRemainingMs / 1000);

    const { savedLastClockUndo, savedClockAuditLog } = await persistClockUndoAndAuditLog({
      sb: getSupabase(),
      action,
      tournamentId,
      tournament,
      staff,
      reqBody: req.body,
      settings,
      preActionLevel,
      preActionRemainingSeconds,
      previousClockStateSnapshot,
      postNowMs,
      postNowIso,
      postCurrentLevel,
      postRemainingSeconds,
      updated,
    });

    return res.status(200).json({
      success: true,
      ...(coverage ? { coverage } : {}),
      data: {
        server_now: postNowIso,
        server_now_ms: postNowMs,
        remaining_seconds: postRemainingSeconds,
        is_bba: isBigBlindAnte(postCurrentBlind),
        next_color_up: findNextColorUp(postBlindStructure, postCurrentLevel, postRemainingSeconds),
        colorUpDetails: describeNextColorUp(postBlindStructure, postCurrentLevel),
        lastClockUndo: savedLastClockUndo,
        clockAuditLog: Array.isArray(savedClockAuditLog) ? savedClockAuditLog.slice(-50) : undefined,
        tournament: updated,
        clock: clockState,
        message: `Tournament ${action} Successful`,
        auto_break: autoBreakResult || undefined,
      },
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[clock.js] Clock action exception:', error.message, error.stack);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
    });
  }
}
