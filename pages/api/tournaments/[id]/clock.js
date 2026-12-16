import crypto from 'node:crypto';
import { venueDisplayBrand } from '../../../../src/lib/commander/venueDisplayBrand';
/**
 * Tournament Clock API
 * Reference: IMPLEMENTATION_PHASES.md - Phase 3
 * GET /api/commander/tournaments/[id]/clock - Get clock state
 * POST /api/commander/tournaments/[id]/clock - Clock actions (start, pause, resume, next_level, etc.)
 *
 * Clock state is persisted in the tournament row (clock_state JSONB column)
 * so it survives server restarts and works across multiple instances.
 */
import { fetchTournamentToolSwitches, isToolOn, TOOL_OFF_BODY } from '../../../../src/lib/commander/tournamentToolSwitches';
import { applyTournamentSettingsPatch } from '../../../../src/lib/commander/tournamentSettingsPatch';
import { requireTournamentShotClock, validateTournamentShotClockSettings } from '../../../../src/lib/commander/tournamentShotClock';
import { toFloorCageRadarEntries } from '../../../../src/lib/commander/floorCageRadarEntries';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardWriteStaff } from '../../../../src/lib/commander/auth';
import { recordToolUse } from '../../../../src/lib/commander/toolUsage';
import { denyNonDirector } from '../../../../src/lib/commander/tournamentRoles';
import { releaseEventTables } from '../../../../src/lib/commander/releaseEventTables';
import { applyTournamentToLeagues } from '../../../../src/lib/commander/leagueStandings';
import {
  sendPushNotification,
  isOneSignalConfigured
} from '../../../../src/lib/commander/pushNotifications';
import { checkAndExecuteAutoBreak } from '../../../../src/lib/commander/tournamentAutoBreak';
// Shared payout math so the public Payouts tab always matches the TD screen.
import {
  effectivePrizePool,
  collectedPrizePool,
  collectedBountyPool,
  buildPayoutTable,
  bountyPortionPerEntry
} from './payout';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { publishVenueSocialEvent } from '../../../../src/lib/commander/socialAutoPost';
import { noteWrite } from '../../../../src/lib/commander/writeGuard';
import { LIVE_ENTRY_STATUSES } from '../../../../src/lib/commander/tournamentEntryStatus';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { resolveFloorCaller } from '../../../../src/lib/commander/deviceCredential';
import { publicAlias } from '../../../../src/lib/commander/publicAlias';
import { CLOCK_SCREEN_MAIN_ID, cleanClockPortraits, cleanClockScreens, normalizeClockLayout } from '../../../../src/lib/commander/clockLayout';
import { cleanClockMoments } from '../../../../src/lib/commander/clockMoments';
import { readAllPages } from '../../../../src/lib/commander/pagedRead';
import {
  getActiveMixedGame,
  getMilestoneAnnouncement,
  normalizeShotClockConfig,
  calculateChipsetBreakdown,
  calculateRegistrationVelocityAndOverlay,
  validateStructurePreflight,
  evaluateFinalTableStructureAdjustment,
  computeLiveLateRegMetrics,
  estimateTournamentFinishTime,
  evaluateFloorCageExceptions,
  summarizeMysteryBountyVault,
  PRESET_FLOOR_ANNOUNCEMENTS,
  computeLivePaceDriftAndOverflow,
  evaluateBubbleProtectionAndVipAlerts,
} from '../../../../src/lib/commander/tournamentAnalytics';
import {
  buildFloorDispatchTicket,
  summarizeFloorDispatchQueue,
  evaluatePlayerPenaltyState,
  evaluateAlternateSeatHoldQueue,
  computeMixedGameRotationState,
  reconcileOfflineMutationQueue,
  predictCashFloorSurgeFromTournament,
  buildLateRegLastCallCampaign,
  evaluateTournamentHardwareReadiness,
  reconcileBreakChipCounts,
  evaluateTagTeamRosterState,
} from '../../../../src/lib/commander/tournamentOperationsWave5';
import {
  computeChipRaceAudit,
  detectTournamentIntegrityAnomalies,
  evaluateBestStackForwardForfeiture,
  selectBreakSponsorSlideAndLogAirtime,
  summarizePlayerSatisfactionPulse,
  computeLiveSeatAvailabilityMeter,
  buildRealtimeFloorBroadcastPayload,
} from '../../../../src/lib/commander/tournamentOperationsWave6';
import {
  buildTournamentLifecycleCadencePlan,
  normalizeRfidFeatureTableSnapshot,
  computeTournamentCompAccrual,
  buildFloorWalkQuickQueue,
} from '../../../../src/lib/commander/tournamentOperationsWave7';
import {
  TOURNAMENT_WEBHOOK_EVENTS,
  WAVE8_FX_CURRENCIES,
  buildTournamentWebhookEvent,
  computeGuaranteeOverlayVelocity,
  evaluateAlternatesQueue,
  buildRoomFloorplanTableState,
  generateCryptographicTableRedraw,
  computeMysteryBountyPodiumState,
  evaluateTdaPenaltyAndRuling,
  buildLiveMediaUpdateEntry,
  formatTournamentCurrencyAndFx,
  evaluateSatelliteSeatBridge,
  evaluateLastLongerSidePromo,
  computeOfflineClockContinuity,
  evaluateTournamentPreflightReadiness,
} from '../../../../src/lib/commander/tournamentOperationsWave8';
import { summarizeMysteryBountyPool } from '../../../../src/lib/commander/mysteryBounty';
import { sanitizePauseReason } from '../../../../src/lib/commander/announcementVoices';
import {
  broadcastTableSync,
  resolveTableTabletCaller,
  denyWrongDeviceTable,
} from '../../../../src/lib/commander/tableTabletAuth';
import { lateRegistrationFeed, loadClockExtras, requestedClockExtras } from '../../../../src/lib/commander/clockExtras';
import { loadScreenClockPreset } from '../../../../src/lib/commander/screenClockPreset';
import { describeNextColorUp } from '../../../../src/lib/commander/colorUpDisplay';
import { sanitizePaSchedule } from '../../../../src/lib/commander/paScheduler';

/**
 * Whether the caller of the public clock may see full player names on the
 * chip board (2026-12-09). Only a staff session or a paired floor device of
 * the tournament's own room may; everyone else, including staff of another
 * room and a device credential that does not verify, gets the same
 * "First L." alias the entries list and the chip history give a stranger.
 * "Could not tell" (a refused or unverifiable credential) is a stranger.
 */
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

// Inlined to avoid a broken CJS re-export shim (src/lib/parseBlindStructure ->
// @smarter-poker/commander-shared) that resolved to undefined at runtime and
// 500'd this route. Normalises a JSONB blind_structure (array or JSON string)
// to an array of level objects.
function parseBlindStructure(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string' && raw.length > 0) {
    try { const p = JSON.parse(raw); if (Array.isArray(p)) return p; } catch (_e) { /* not JSON */ }
  }
  return [];
}

// Display level number for a structure row. Break rows are interleaved in the
// same array as playing levels, so the array index is NOT the level number.
// Counts only non-break rows up to and including the given index.
function displayLevelNumber(structure, index) {
  let n = 0;
  for (let i = 0; i <= index && i < structure.length; i++) {
    if (!structure[i]?.is_break) n++;
  }
  return n;
}

/**
 * Duration in ms of the level the clock is currently sitting on.
 *
 * Reads the CURRENT level off clockState (falling back to the tournament row),
 * indexes the raw structure array - break rows are inline, so the index is the
 * array position, not the displayed level number - and tolerates both the
 * `duration` and `duration_minutes` key names.
 *
 * Returns 0 when the level cannot be resolved, which callers must treat as
 * "unknown", never as "zero length".
 */
function levelDurationMs(tournament, clockState) {
  const structure = parseBlindStructure(tournament?.blind_structure);
  const idx = Number(clockState?.currentLevel ?? tournament?.current_level ?? 0);
  const row = structure[idx];
  if (!row) return 0;
  const mins = Number(row.duration ?? row.duration_minutes ?? 0);
  return Number.isFinite(mins) && mins > 0 ? mins * 60 * 1000 : 0;
}

/**
 * True when the current playing level uses a Big Blind Ante (ante > 0 and ante === big_blind).
 */
export function isBigBlindAnte(row) {
  if (!row || row.is_break) return false;
  const ante = Number(row.ante || 0);
  const bigBlind = Number(row.big_blind || 0);
  return ante > 0 && bigBlind > 0 && ante === bigBlind;
}

/**
 * Scan forward from currentIndex for the next break row that marks a color-up
 * (via row.color_up or /color[\s-]*up/i in row.label).
 * Returns { break_index, label, color_up, minutes_until } or null if none.
 */
export function findNextColorUp(structure, currentIndex, remainingSeconds) {
  if (!Array.isArray(structure) || structure.length === 0) return null;
  const startIdx = Math.max(0, Number(currentIndex) || 0);
  let secs = Math.max(0, Number(remainingSeconds) || 0);
  for (let i = startIdx; i < structure.length; i++) {
    const row = structure[i];
    if (!row) continue;
    const isColorUpBreak = Boolean(
      row.is_break && (row.color_up || /color[\s-]*up/i.test(String(row.label || '')))
    );
    if (isColorUpBreak) {
      return {
        break_index: i,
        label: row.label || 'Color-Up Break',
        color_up: row.color_up || null,
        minutes_until: i === startIdx ? 0 : Math.max(0, Math.ceil(secs / 60))
      };
    }
    if (i > startIdx) {
      const mins = Number(row.duration ?? row.duration_minutes ?? 0);
      if (Number.isFinite(mins) && mins > 0) {
        secs += mins * 60;
      }
    }
  }
  return null;
}

// Fields inside settings.clock_state that this route does NOT own. They are
// written by hand-for-hand.js, message.js and the break toggle, all of which
// merge. Every timer action here rebuilds clockState from scratch, and
// commander_clock_write does jsonb_set on the WHOLE clock_state object, so a
// single Pause or Next Level used to wipe the hand-for-hand flag, the floor
// announcement banner and the on-break state off the displays.
const CARRIED_CLOCK_FIELDS = [
  'hand_for_hand',
  'hand_for_hand_started_at',
  'messages',
  'current_message',
  'on_break',
  'break_started_at',
  // B-30: a manual break has its own countdown.
  'break_ends_at',
  'break_minutes',
  // Final-table metadata written by final-table.js must survive subsequent clock actions.
  'final_table',
  'final_table_started_at',
  // Which running state to return to when the break ends ('running' or
  // 'final_table'). Without it here, any timer action taken DURING a break -
  // a pause, a level change - rebuilds clockState without it, and ending the
  // break then demotes a final table back to 'running'.
  'pre_break_status',
  // Optional pause reason banner, audit pause history & tournament-wide pause accumulator survive time/level edits.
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
  'last_pause_idempotency_key'
];

export const VALID_ANNOUNCER_VOICES = Object.freeze(['gideon', 'helena', 'fraser', 'mateo']);
const VALID_VOICE_TOURNAMENT_TYPES = new Set([
  'main_event',
  'turbo',
  'bounty',
  'freeroll',
  'satellite',
  'high_roller',
]);
const CUSTOM_PA_CLIP_URL_RE = /^(?:https:\/\/[^\s"'<>]+|\/audio\/[A-Za-z0-9/_.-]+)\.(?:mp3|wav|ogg|m4a)$/i;

const VALID_PA_CHIME_PRESETS = Object.freeze(['none', 'classic_chime', 'wsop_bell', 'soft_gong']);
const VALID_PA_EQ_PRESETS = Object.freeze(['standard', 'crowded_room', 'large_hall']);
const UNDOABLE_CLOCK_ACTIONS = new Set([
  'pause',
  'resume',
  'next_level',
  'prev_level',
  'previous_level',
  'add_time',
  'subtract_time',
  'adjust_time',
  'set_time',
  'start_final_hands',
  'advance_final_hand',
  'clear_final_hands',
]);
const CLOCK_UNDO_TTL_MS = 30 * 1000;

function sanitizeVenueAnnouncerConfig(tcConfig, deskCustomization = null) {
  const tc = tcConfig && typeof tcConfig === 'object' && !Array.isArray(tcConfig) ? tcConfig : {};
  const desk = deskCustomization && typeof deskCustomization === 'object' && !Array.isArray(deskCustomization) ? deskCustomization : {};
  const rawDefault = String(tc.default_announcer_voice || '').trim().toLowerCase();
  const defaultAnnouncerVoice = VALID_ANNOUNCER_VOICES.includes(rawDefault) ? rawDefault : null;

  const byTournamentType = {};
  if (tc.voice_by_tournament_type && typeof tc.voice_by_tournament_type === 'object' && !Array.isArray(tc.voice_by_tournament_type)) {
    for (const [k, v] of Object.entries(tc.voice_by_tournament_type)) {
      const cleanKey = String(k || '').trim().toLowerCase();
      const cleanVoice = String(v || '').trim().toLowerCase();
      if (VALID_VOICE_TOURNAMENT_TYPES.has(cleanKey) && VALID_ANNOUNCER_VOICES.includes(cleanVoice)) {
        byTournamentType[cleanKey] = cleanVoice;
      }
    }
  }

  const byZone = {};
  if (tc.voice_by_zone && typeof tc.voice_by_zone === 'object' && !Array.isArray(tc.voice_by_zone)) {
    for (const [zoneName, v] of Object.entries(tc.voice_by_zone).slice(0, 32)) {
      const cleanZone = String(zoneName || '').trim().slice(0, 60);
      const cleanVoice = String(v || '').trim().toLowerCase();
      if (cleanZone && VALID_ANNOUNCER_VOICES.includes(cleanVoice)) {
        byZone[cleanZone] = cleanVoice;
      }
    }
  }

  const customPaClips = [];
  if (Array.isArray(tc.custom_pa_clips)) {
    for (const clip of tc.custom_pa_clips.slice(0, 8)) {
      if (!clip || typeof clip !== 'object' || Array.isArray(clip)) continue;
      const id = String(clip.id || '').trim().slice(0, 64);
      const label = String(clip.label || '').trim().slice(0, 80);
      const url = String(clip.url || '').trim();
      if (!id || !label || !url || url.length > 500 || url.includes('..')) continue;
      if (!CUSTOM_PA_CLIP_URL_RE.test(url)) continue;
      customPaClips.push({ id, label, url });
    }
  }

  const rawChime = String(tc.pa_chime_preset ?? desk.pa_chime_preset ?? '').trim().toLowerCase();
  const paChimePreset = VALID_PA_CHIME_PRESETS.includes(rawChime) ? rawChime : 'classic_chime';
  const rawEq = String(tc.pa_eq_preset ?? desk.pa_eq_preset ?? '').trim().toLowerCase();
  const paEqPreset = VALID_PA_EQ_PRESETS.includes(rawEq) ? rawEq : 'standard';
  const paSchedule = sanitizePaSchedule(tc.pa_schedule ?? desk.pa_schedule);
  const shotClockCouplePause = Boolean(tc.shot_clock_couple_pause ?? desk.shot_clock_couple_pause ?? false);

  return {
    defaultAnnouncerVoice,
    voiceRouting: { byTournamentType, byZone },
    customPaClips,
    paChimePreset,
    paEqPreset,
    paSchedule,
    shotClockCouplePause,
  };
}

const EMPTY_ANNOUNCER_CONFIG = Object.freeze({
  defaultAnnouncerVoice: null,
  voiceRouting: Object.freeze({ byTournamentType: {}, byZone: {} }),
  customPaClips: [],
  paChimePreset: 'classic_chime',
  paEqPreset: 'standard',
  paSchedule: [],
  shotClockCouplePause: false,
});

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
      console.warn('[clock.js] Venue announcer config lookup warning:', vErr.message || vErr);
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

function parseClientPausedAtMs(raw) {
  if (raw === undefined || raw === null || raw === '' || typeof raw === 'boolean') return NaN;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : NaN;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return NaN;
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const n = Number(trimmed);
      return Number.isFinite(n) ? n : NaN;
    }
    return Date.parse(trimmed);
  }
  return NaN;
}

function resolvePauseEtaInput(body, nowMs) {
  const src = body && typeof body === 'object' ? body : {};
  if (src.pause_eta_minutes !== undefined) {
    if (src.pause_eta_minutes === null || src.pause_eta_minutes === '' || Number(src.pause_eta_minutes) === 0) {
      return { provided: true, iso: null, error: null };
    }
    const mins = Number(src.pause_eta_minutes);
    if (typeof src.pause_eta_minutes === 'boolean' || !Number.isFinite(mins) || mins < 1 || mins > 240) {
      return { provided: true, iso: null, error: 'Pause ETA Minutes Must Be Between 1 And 240' };
    }
    return {
      provided: true,
      iso: new Date(nowMs + Math.round(mins * 60 * 1000)).toISOString(),
      error: null,
    };
  }
  if (src.estimated_resume_at !== undefined) {
    if (src.estimated_resume_at === null || src.estimated_resume_at === '') {
      return { provided: true, iso: null, error: null };
    }
    const parsedMs = Date.parse(String(src.estimated_resume_at));
    if (!Number.isFinite(parsedMs)) {
      return { provided: true, iso: null, error: 'Valid ISO estimated_resume_at Timestamp Required' };
    }
    return {
      provided: true,
      iso: new Date(parsedMs).toISOString(),
      error: null,
    };
  }
  return { provided: false, iso: undefined, error: null };
}

export function closeOpenPauseHistory(clockState, resumeNowMs = Date.now()) {
  const prev = clockState && typeof clockState === 'object' ? clockState : {};
  const resumeNowIso = new Date(resumeNowMs).toISOString();
  const prevHistory = Array.isArray(prev.pause_history) ? [...prev.pause_history] : [];
  let addedMs = 0;
  if (prevHistory.length > 0 && prevHistory[prevHistory.length - 1] && !prevHistory[prevHistory.length - 1].resumedAt) {
    const openEntry = prevHistory[prevHistory.length - 1];
    const startedMs = openEntry?.pausedAt ? new Date(openEntry.pausedAt).getTime() : NaN;
    addedMs = Number.isFinite(startedMs) ? Math.max(0, resumeNowMs - startedMs) : 0;
    prevHistory[prevHistory.length - 1] = {
      ...openEntry,
      resumedAt: resumeNowIso,
      durationSeconds: Number.isFinite(startedMs) ? Math.round(addedMs / 1000) : null,
    };
  } else if (prev.pause_started_at || prev.pausedAt) {
    const startedMs = new Date(prev.pause_started_at || prev.pausedAt).getTime();
    addedMs = Number.isFinite(startedMs) ? Math.max(0, resumeNowMs - startedMs) : 0;
  }
  const baseTotal = Number.isFinite(Number(prev.total_paused_ms))
    ? Math.max(0, Number(prev.total_paused_ms))
    : prevHistory.slice(0, -1).reduce((sum, entry) => sum + (Number(entry?.durationSeconds) || 0) * 1000, 0);
  return {
    pause_history: prevHistory.slice(-25),
    total_paused_ms: Math.round(baseTotal + addedMs),
  };
}

export function computeTotalPausedMs(clockState, isPaused, nowMs = Date.now()) {
  const cs = clockState && typeof clockState === 'object' ? clockState : {};
  const history = Array.isArray(cs.pause_history) ? cs.pause_history : [];
  const closedHistoryMs = history.reduce((sum, entry) => {
    if (entry && entry.resumedAt && Number.isFinite(Number(entry.durationSeconds))) {
      return sum + Math.max(0, Number(entry.durationSeconds) * 1000);
    }
    return sum;
  }, 0);
  const storedTotalMs = Number.isFinite(Number(cs.total_paused_ms))
    ? Math.max(0, Number(cs.total_paused_ms))
    : Math.max(closedHistoryMs, Number(cs.pausedDuration) || 0);
  const openEntry = history.length > 0 && !history[history.length - 1]?.resumedAt
    ? history[history.length - 1]
    : null;
  const activeStartIso = isPaused ? (openEntry?.pausedAt || cs.pause_started_at || cs.pausedAt || null) : null;
  const activeStartMs = activeStartIso ? new Date(activeStartIso).getTime() : NaN;
  const activePauseMs = Number.isFinite(activeStartMs) ? Math.max(0, nowMs - activeStartMs) : 0;
  return Math.round(storedTotalMs + activePauseMs);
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

// GET is the public live clock, polled every 15 seconds by the live page, every
// TV display and every kiosk in the room, so it reads columns instead of `*`.
// The multi-day, engine and audit columns on commander_tournaments are never
// referenced by this response.
const CLOCK_TOURNAMENT_COLUMNS = [
  'id', 'venue_id', 'name', 'status', 'current_level', 'current_entries',
  'players_remaining', 'average_stack', 'total_chips_in_play', 'blind_structure',
  'settings', 'updated_at', 'buyin_amount', 'rebuy_amount', 'addon_amount',
  'guaranteed_pool', 'actual_prizepool', 'payout_structure', 'paying_places',
  'final_payouts', 'tournament_type', 'bounty_amount',
  'variant', 'is_multi_day', 'total_days', 'current_day', 'flight_label',
  'resume_time', 'late_registration_levels', 'late_reg_open', 'starting_chips',
  'allows_rebuys', 'actual_start', 'scheduled_start', 'tables_remaining',
  'broadcast_to_smarter',
  'poker_venues(id,name,logo_url,is_active,is_suppressed,canonical_venue_id)'
].join(', ');

// See floor-view.js: the same clock_state backfill used to fire from this
// public GET on every poll from every display, and commander_clock_write
// restamps levelStartedAt each time, so a busy room could hold the level timer
// at full duration indefinitely. Throttled per process, guarded in the database.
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

// SERVER-SIDE LEVEL ADVANCE (2026-12-06).
// A level used to end only when a browser said so: the TV clock screen or the
// Tournament Director's clock screen called `next_level` at 0:00. With neither
// open (TV asleep, director working on the Players screen) the clock sat at
// 0:00 and the level never changed - seen for 22 minutes on the review room.
// Any read of the clock now advances an overdue level itself. The grace period
// leaves an open screen the first move, so its sounds and animation still lead.
const SERVER_ADVANCE_GRACE_MS = 10 * 1000;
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

// How late an advance may be and still be treated as "the level ended on
// time". Later than this, the room was not following the clock (nobody had it
// open); the next level then starts now rather than silently skipping ahead.
const ON_TIME_ADVANCE_WINDOW_MS = 5 * 60 * 1000;

/**
 * When the next level begins. If the old level ran out and the advance is
 * within the on-time window, that is the moment the old level was due to end;
 * otherwise (advanced early by hand, paused, or very late) it is now.
 */
export function nextLevelStartTime({ priorClockState, priorDurationMs, isRunning, nowMs }) {
  if (!isRunning || !priorClockState?.isRunning || !priorClockState.levelStartedAt) return nowMs;
  if (!(Number(priorDurationMs) > 0)) return nowMs;
  const startedMs = new Date(priorClockState.levelStartedAt).getTime();
  if (!Number.isFinite(startedMs)) return nowMs;
  const dueMs = startedMs + (Number(priorClockState.pausedDuration) || 0) + Number(priorDurationMs);
  const lateMs = nowMs - dueMs;
  return lateMs >= 0 && lateMs <= ON_TIME_ADVANCE_WINDOW_MS ? dueMs : nowMs;
}

/**
 * The public payout table once a deal is recorded (2026-12-07 QA sweep).
 * final_payouts holds only the players IN the deal, so the places paid before
 * it (5th place's $190 in the venue 3707 test) vanished from the public
 * Payouts tab and its total no longer matched the prize pool. Places the deal
 * does not cover come from the finishers' recorded payouts.
 */
export function dealPayoutTable(finalPayouts, entries) {
  const deal = (Array.isArray(finalPayouts) ? finalPayouts : []).map((p, i) => ({
    position: Number(p.position) || i + 1,
    amount: Math.round(Number(p.amount) || 0)
  }));
  const covered = new Set(deal.map((r) => r.position));
  const earlier = (Array.isArray(entries) ? entries : [])
    .filter((e) => Number(e.finish_position) > 0 && Number(e.payout_amount) > 0 && !covered.has(Number(e.finish_position)))
    .map((e) => ({ position: Number(e.finish_position), amount: Math.round(Number(e.payout_amount) || 0) }));
  return [...deal, ...earlier].sort((a, b) => a.position - b.position);
}

/** True when a running level ended more than the grace period ago. */
export function serverAdvanceDue({ status, clockState, levelDurationMs, nowMs, graceMs = SERVER_ADVANCE_GRACE_MS }) {
  if (!['running', 'final_table'].includes(status)) return false;
  if (!clockState || !clockState.isRunning || !clockState.levelStartedAt) return false;
  if (!(Number(levelDurationMs) > 0)) return false;
  const startedMs = new Date(clockState.levelStartedAt).getTime();
  if (!Number.isFinite(startedMs)) return false;
  const elapsed = nowMs - startedMs - (Number(clockState.pausedDuration) || 0);
  return elapsed >= Number(levelDurationMs) + graceMs;
}

// Runs the normal `next_level` action (blinds pushed to tables, auto-break
// check, audit entry) as the system. `from_level` makes it a no-op if a screen
// advanced the level in the meantime.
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

/**
 * For other routes that read the clock (the Tournament Director's floor view):
 * ends an overdue level the same way. Returns true when it advanced.
 */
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

/**
 * B-30: length of a manual break in minutes. The request wins (1-120), else
 * the first break row in the structure, else 10.
 */
export function manualBreakMinutes(requested, tournament) {
  const asked = Math.floor(Number(requested));
  if (Number.isFinite(asked) && asked >= 1) return Math.min(120, asked);
  const structure = parseBlindStructure(tournament?.blind_structure);
  const row = structure.find(b => b && (b.is_break || b.isBreak));
  const fromStructure = Math.floor(Number(row?.duration ?? row?.duration_minutes));
  if (Number.isFinite(fromStructure) && fromStructure >= 1) return Math.min(120, fromStructure);
  return 10;
}

/** B-30: seconds left on a manual break, or null when there is none. */
export function breakSecondsLeft(clockState, nowMs = Date.now()) {
  if (!clockState?.on_break || !clockState.break_ends_at) return null;
  const ends = new Date(clockState.break_ends_at).getTime();
  if (!Number.isFinite(ends)) return null;
  return Math.max(0, Math.floor((ends - nowMs) / 1000));
}

/** True when a manual break's countdown ran out more than the grace ago. */
export function breakEndDue(clockState, nowMs = Date.now(), graceMs = SERVER_ADVANCE_GRACE_MS) {
  if (!clockState?.on_break || !clockState.break_ends_at) return false;
  const ends = new Date(clockState.break_ends_at).getTime();
  return Number.isFinite(ends) && nowMs >= ends + graceMs;
}

/**
 * Ends a manual break whose countdown is over, as the system, through the
 * normal end_break action. Any clock read calls this (same idea as the level
 * auto-advance), so the room resumes on time with no screen open.
 */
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

// Auth: GET is PUBLIC (live clock page); POST clock actions require STAFF_WRITE.
export default async function handler(req, res) {
  try {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const { id: tournamentId } = req.query;

    if (!tournamentId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Tournament ID Required' }
      });
    }

    if (req.method === 'GET') {
      return getClockState(req, res, tournamentId);
    }

    if (req.method === 'POST') {
      // Wave 4: Feature moment tagging is open to staff (directors & dealers) AND paired table tablets
      if (req.body?.action === 'tag_feature_moment') {
        const caller = await resolveTableTabletCaller(req, res, getSupabase(), {
          allowDevice: true,
          guardStaffImpl: guardWriteStaff,
        });
        if (!caller.ok) return;
        return handleTagFeatureMoment(req, res, tournamentId, caller);
      }

      // Wave 5, Wave 6 & Wave 8: Floor dispatch ticket, mixed-game advance, break chip verification, tag-team swaps, chip-race audit, satisfaction pulse, and table-tablet TDA penalty hand decrement are open to paired table tablets AND staff
      const isTabletTdaPenaltyServe = req.body?.action === 'record_tda_penalty'
        && ['serve_hand', 'decrement'].includes(String(req.body?.operation || req.body?.mode || '').toLowerCase());
      if (isTabletTdaPenaltyServe || [
        'floor_dispatch_ticket',
        'advance_mixed_game',
        'submit_break_chips',
        'tag_team_swap',
        'record_chip_race',
        'record_satisfaction_pulse',
      ].includes(req.body?.action)) {
        const caller = await resolveTableTabletCaller(req, res, getSupabase(), {
          allowDevice: true,
          guardStaffImpl: guardWriteStaff,
        });
        if (!caller.ok) return;
        return handleWave5TabletOrStaffAction(req, res, tournamentId, caller);
      }

      // Clock actions remain staff-gated.
      const _g = await guardWriteStaff(req, res); if (!_g) return;
      // 2026-12-07 QA sweep: only directors run the clock. The one exception
      // is a TV display's level-end auto-advance, which carries from_level and
      // is idempotent (a stale from_level gets 409), so any signed display may
      // send it.
      const isDisplayAutoAdvance = req.body?.action === 'next_level' && req.body?.from_level !== undefined && req.body?.from_level !== null;
      if (!isDisplayAutoAdvance && denyNonDirector(res, _g)) return;
      return handleClockAction(req, res, tournamentId, _g);
    }

    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({
      success: false,
      error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
    });

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function getClockState(req, res, tournamentId, alreadyAdvanced = false) {
  try {
    // This is the live clock. clock.timeRemaining is recomputed from Date.now()
    // on every request, so an ETag would change on essentially every poll and
    // never produce a 304 - conditional responses are not worth adding here.
    // What IS worth stating explicitly is that nothing may cache it: the route
    // is public and kiosks often sit behind a venue proxy, and a proxy applying
    // heuristic freshness to a 200 with no validators would freeze the clock on
    // every screen in the room.
    res.setHeader('Cache-Control', 'no-store, max-age=0');

    // Decide up front whether the caller wants the heavy entries scan, so the
    // tournament row and the entries list can go out in one batch instead of
    // two serial round trips. Public live pages poll this with
    // ?include=chips,payouts.
    const include = String(req.query.include || '')
      .split(',')
      .map(s => s.trim().toLowerCase())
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
              // finish_position, payout_amount, created_at, payout_status/paid_at feed chips, payouts & exception radar.
              .select('id, player_name, status, table_number, seat_number, current_chips, rebuy_count, addon_taken, finish_position, payout_amount, payout_status, paid_at, created_at')
              .eq('tournament_id', tournamentId)
              .neq('status', 'cancelled'),
            { maxRows: 50000 }
          ).then((r) => ({ data: r.rows, error: null }), (error) => ({ data: null, error }))
        : Promise.resolve({ data: null })
    ]);

    const { data: tournament, error } = tournamentRes;

    if (error || !tournament) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Not Found' }
      });
    }

    // Resolve caller privilege ONCE unconditionally so authenticated staff & paired
    // tablets are never wrongly redacted when ?include=chips is omitted.
    const fullNamesResolved = await clockCallerSeesFullNames(req, getSupabase(), tournament.venue_id);

    if (
      !fullNamesResolved
      && (
        tournament.broadcast_to_smarter === false
        || tournament.settings?.test_batch != null
        || tournament.settings?.is_test_data === true
        || (tournament.poker_venues && (
          tournament.poker_venues.is_active === false
          || tournament.poker_venues.is_suppressed === true
          || tournament.poker_venues.canonical_venue_id != null
        ))
      )
    ) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Not Found' }
      });
    }

    const blindStructure = parseBlindStructure(tournament.blind_structure);
    const currentLevel = tournament.current_level || 0;
    const currentBlind = blindStructure[currentLevel] || null;

    // Read persisted clock state from the settings JSONB (not the clock_state column which has schema cache issues)
    const settings = tournament.settings || {};
    let clockState = settings.clock_state || null;

    if (!clockState && ['running', 'paused', 'final_table'].includes(tournament.status)) {
      // Initialize clock state and persist it
      // 2026-07-25 audit fix: when backfilling mid-tournament use now, not
      // actual_start - actual_start would make the current level appear expired.
      clockState = {
        isRunning: ['running', 'final_table'].includes(tournament.status),
        levelStartedAt: new Date().toISOString(),
        pausedAt: tournament.status === 'paused' ? new Date().toISOString() : null,
        pausedDuration: 0
      };
      // Throttled per process and guarded in the database, so a room full of
      // displays polling a tournament with no clock_state produces ONE write
      // rather than one per poll per device. The response never depends on it:
      // clockState above is already the value being returned.
      if (claimClockBackfill(tournamentId)) {
        try {
          const { error: guardErr } = await getSupabase()
            .from('commander_tournaments')
            .update({ settings: { ...settings, clock_state: clockState } })
            .eq('id', tournamentId)
            // `->>` not `->`: a stored JSON null (left behind by the clock
            // `end` action) must count as "no clock state" too.
            .is('settings->>clock_state', null);
          // Fallback for any PostgREST build that will not filter on a jsonb
          // path. Atomic jsonb_set on settings.clock_state so a concurrent
          // settings write from another tablet is never clobbered.
          if (guardErr) {
            const { error: clockWriteErr } = await getSupabase().rpc('commander_clock_write', {
              p_tournament_id: tournamentId,
              p_clock_state: clockState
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

    // B-30: a manual break whose countdown ran out ends here.
    if (!alreadyAdvanced && await endOverdueBreak(tournament)) {
      return getClockState(req, res, tournamentId, true);
    }

    // Calculate time remaining in level anchored to a single server timestamp
    const serverNowMs = Date.now();
    let timeRemaining = 0;
    if (currentBlind && clockState) {
      const levelDuration = (currentBlind.duration ?? currentBlind.duration_minutes ?? 0) * 60 * 1000; // Convert to ms
      const elapsed = clockState.isRunning
        ? serverNowMs - new Date(clockState.levelStartedAt).getTime() - (clockState.pausedDuration || 0)
        : clockState.pausedAt
          ? new Date(clockState.pausedAt).getTime() - new Date(clockState.levelStartedAt).getTime() - (clockState.pausedDuration || 0)
          : 0;

      timeRemaining = Math.max(0, levelDuration - elapsed);

      // Nobody ended this level: end it here, then answer with the new level.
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

    const remainingSeconds = Math.floor(timeRemaining / 1000);
    const isBba = isBigBlindAnte(currentBlind);
    const nextColorUp = findNextColorUp(blindStructure, currentLevel, remainingSeconds);
    const nextBlind = blindStructure[currentLevel + 1] || null;
    const currentPlayLevel = displayLevelNumber(blindStructure, currentLevel) || 1;
    const lateRegLevels = Number(tournament.late_registration_levels) || 0;

    // Color-up prep alert when the next break within 1 play level has color_up > 0
    let colorUpPrepAlert = null;
    {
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
            colorUpPrepAlert = {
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
    }

    // Live late-reg velocity & guarantee overlay forecast while late reg is still open
    const isLateRegStillOpen = ['scheduled', 'registration', 'registering', 'running', 'paused'].includes(tournament.status)
      && tournament.late_reg_open !== false
      && (lateRegLevels === 0 || currentPlayLevel <= lateRegLevels);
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

    // Mystery bounty reveal splash (visible on TVs for < 5 minutes)
    let mysteryBountyReveal = null;
    if (settings.latest_mystery_reveal && typeof settings.latest_mystery_reveal === 'object') {
      const revealedMs = Date.parse(settings.latest_mystery_reveal.revealed_at || '');
      if (Number.isFinite(revealedMs) && (serverNowMs - revealedMs) < 5 * 60 * 1000 && (serverNowMs - revealedMs) >= -60 * 1000) {
        mysteryBountyReveal = settings.latest_mystery_reveal;
      }
    }

    // Structure preflight check before shuffle-up (scheduled / registration)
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

    // Optional public live-event data (TableCaptain live page parity):
    // ?include=chips,payouts adds per-player chip counts and the live payout
    // table. This is intentionally public display data, name, table, seat and
    // stack only. No phones, ids, or metadata. The name is the public alias
    // unless the caller is the room's own staff or paired device.
    let publicChips;
    let publicPayouts;
    let loadedEntries = [];

    if (wantsEntries) {
      if (entriesRes?.error) throw entriesRes.error;
      const entries = entriesRes.data || [];
      loadedEntries = entries;

      if (include.includes('chips')) {
        const fullNames = Boolean(fullNamesResolved);
        publicChips = {
          updated_at: tournament.updated_at,
          // Public chip counts board. FIELD list, not seat occupancy: a
          // 'bagged' player still owns their stack and is still in the event,
          // so they belong on the board (their table/seat serialise as null,
          // which is correct - they are not sitting anywhere).
          players: entries
            .filter(e => ['seated', 'active', 'bagged'].includes(e.status))
            .sort((a, b) => (b.current_chips || 0) - (a.current_chips || 0))
            .map(e => ({
              player_name: fullNames ? (e.player_name || 'Player') : publicAlias(e.player_name),
              table_number: e.table_number,
              seat_number: e.seat_number,
              chips: e.current_chips || 0
            }))
        };
      }

      if (include.includes('payouts')) {
        const totalRebuys = entries.reduce((s, e) => s + (e.rebuy_count || 0), 0);
        const totalAddons = entries.filter(e => e.addon_taken).length;
        // Shared pool math: the bounty slice of a bounty/PKO buy-in is bounty
        // money, not prize money, so it is taken out here exactly as it is on
        // the TD payouts screen and in eliminate.js.
        const collected = collectedPrizePool(tournament, {
          entries: entries.length, rebuys: totalRebuys, addons: totalAddons
        });
        const pool = effectivePrizePool(tournament, collected);

        // Deal overrides win; otherwise the shared builder, which applies the
        // saved structure (or the standard field-size band), the satellite
        // seat schedule and the room's denomination rounding.
        const isDeal = Array.isArray(tournament.final_payouts) && tournament.final_payouts.length > 0;
        const built = isDeal ? null : buildPayoutTable(tournament, pool, entries.length);
        const table = isDeal
          ? dealPayoutTable(tournament.final_payouts, entries)
          : built.rows.map(r => ({
              position: r.position,
              percentage: r.percentage,
              amount: r.amount,
              // Satellites pay seats, and the live page labels them "Seat"
              // rather than a dollar prize.
              is_seat: r.is_seat || false,
              is_bubble: r.is_bubble || false
            }));

        publicPayouts = {
          prize_pool: pool,
          collected_pool: collected,
          overlay_amount: Math.max(0, (tournament.guaranteed_pool || 0) - collected),
          guaranteed_pool: tournament.guaranteed_pool || 0,
          is_deal: isDeal,
          // Satellite display data. seat_value is what one seat is worth, and
          // seats_awarded how many are being played for.
          is_satellite: built ? built.is_satellite : false,
          seat_value: built ? built.seat_value : 0,
          seats_awarded: built ? built.seats_awarded : 0,
          // Denomination rounding applied to the ladder above.
          denomination: built ? built.denomination : 1,
          // Bounty money, deliberately held out of prize_pool.
          tournament_type: tournament.tournament_type || null,
          bounty_pool: collectedBountyPool(tournament, { entries: entries.length, rebuys: totalRebuys }),
          bounty_per_entry: bountyPortionPerEntry(tournament),
          // Room totals for the wall clock's optional tiles. Counts only, the
          // same definitions the staff floor view reports.
          total_rebuys: totalRebuys,
          total_addons: totalAddons,
          players_eliminated: entries.filter(e => e.status === 'eliminated').length,
          tables_active: new Set(entries.filter(e => ['registered', 'seated', 'active'].includes(e.status)).map(e => e.table_number).filter(Boolean)).size,
          places: table
        };
      }
    }

    // Null means the assignment was cleared or its row is gone. On
    // store failure, omit the field so TVs retain the last preset.
    // Null means no preset applies (built-in board). On store failure, omit
    // the field so TVs retain the last preset. Scheduled Layouts (2026-12-13):
    // the tournament's own preset, then the room schedule, then the room default.
    let screenPreset;
    let presetRule;
    if (include.includes('preset')) {
      // ?preset_id= lets a stream overlay show another of this room's presets (Phase 5, 2026-12-13);
      // the lookup is scoped to the event's own room, so another room's preset reads as none.
      const askedPreset = typeof req.query.preset_id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(req.query.preset_id)
        ? req.query.preset_id : null;
      let loaded;
      if (askedPreset) {
        const { data: asked, error: askedError } = await getSupabase().from('commander_clock_presets')
          .select('id,theme,display_options,is_default').eq('venue_id', tournament.venue_id).eq('id', askedPreset).maybeSingle();
        if (askedError) console.warn('[clock] Could not load the asked preset:', askedError.message);
        loaded = { row: askedError ? undefined : (asked || null), rule: undefined };
      } else {
        // A paired TV's own preset (2026-12-14, clockTvView.js) comes first in the usual order.
        loaded = await loadScreenClockPreset(getSupabase(), tournament, { nowMs: serverNowMs, columns: 'id,theme,display_options,is_default', tvPresetId: typeof req.query.tv_preset === 'string' ? req.query.tv_preset : null });
      }
      const data = loaded.row;
      presetRule = loaded.rule;
      if (data === null) screenPreset = null;
      else if (data) {
        // This endpoint is public. Only expose the selected TV's rendering options.
        const pick = (source, keys) => Object.fromEntries(keys.filter(key => source?.[key] !== undefined).map(key => [key, source[key]]));
        screenPreset = {
          id: data.id,
          theme: pick(data.theme, ['background','text','accent','blinds','headerBg']),
          display_options: pick(data.display_options, ['show_prize_pool','show_payouts','show_icm','show_chip_chop','show_chip_colors','show_next_round','show_schedule_preview','show_seating','screen_cycle_enabled','screen_cycle_interval','sound_level_change','sound_break','sound_final_table','voice_announcements','announcer_voice','burn_in_prevention','sound_pack','logo_url','background_image_url']),
        };
        if (Array.isArray(data.display_options?.chip_denominations)) {
          screenPreset.display_options.chip_denominations = data.display_options.chip_denominations.map(chip => pick(chip, ['value','color','label']));
        }
        // Only a validated custom layout is published: tile ids from the registry, nothing else.
        const screenLayout = normalizeClockLayout(data.display_options?.layout);
        if (screenLayout) screenPreset.display_options.layout = screenLayout;
        // Clock Builder Phase 4: the preset's other screens, through the same validator (tile ids and settings only).
        const presetScreens = cleanClockScreens(data.display_options?.screens);
        if (presetScreens) screenPreset.display_options.screens = presetScreens;
        // 2026-12-14: moment animation settings and edited portrait versions, validated, nothing else.
        const presetMoments = cleanClockMoments(data.display_options?.moments);
        if (presetMoments) screenPreset.display_options.moments = presetMoments;
        const presetPortraits = cleanClockPortraits(data.display_options?.portraits, [CLOCK_SCREEN_MAIN_ID, ...(presetScreens?.list || []).map(screen => screen.id)]);
        if (presetPortraits) screenPreset.display_options.portraits = presetPortraits;
      }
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
          actor_name: entry?.actor_name || null,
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

    // Wave 3 live telemetry bundle (pure deterministic engines, zero PII on public reads)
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
      const mbConfig = (settings.mystery_bounty && typeof settings.mystery_bounty === 'object') ? settings.mystery_bounty : {};
      const rawTiers = Array.isArray(mbConfig.tiers) && mbConfig.tiers.length > 0
        ? mbConfig.tiers
        : (Array.isArray(settings.mystery_bounty_envelopes) ? settings.mystery_bounty_envelopes : []);
      const mappedTiers = rawTiers.map((t) => ({
        label: t?.label,
        amount: t?.amount ?? t?.value ?? 0,
        total: t?.total_count ?? t?.count ?? t?.total ?? 0,
        drawn: t?.drawn_count ?? t?.drawn ?? t?.claimed ?? 0,
      }));
      const payingPlaces = Number(tournament.paying_places) || 0;
      const playersRem = Number(tournament.players_remaining) || 0;
      const isItm = Boolean(
        settings.mystery_bounty_unlocked
        || mbConfig.unlocked
        || (payingPlaces > 0 && playersRem > 0 && playersRem <= payingPlaces)
      );
      const rawVault = summarizeMysteryBountyVault(mappedTiers, mbConfig.draws || settings.mystery_bounty_draws || [], {
        activationMode: mbConfig.activation_mode
          || settings.mystery_bounty_activation_mode
          || settings.mystery_bounty_activation_gate
          || settings.mystery_bounty_activation
          || 'itm',
        activationLevel: Number(mbConfig.active_from_level ?? settings.mystery_bounty_activation_level) || 1,
        currentLevel: currentPlayLevel,
        isItm,
        currentDay: Number(tournament.current_day) || 1,
      });
      mysteryVaultTelemetry = (settings.mystery_bounty_unlocked || mbConfig.unlocked)
        ? { ...rawVault, isActivated: true, activationLabel: 'Active (Unlocked By Tournament Director)' }
        : rawVault;
    }
    // Clock Builder Phase 2: records the optional tiles read, only for a TV that
    // asks (?include=extras&tiles=...) and only the tiles it named.
    let clockExtras;
    if (include.includes('extras')) {
      const extraTiles = requestedClockExtras(req.query.tiles);
      const namesNeeded = extraTiles.includes('last_eliminated') || extraTiles.includes('league_standings');
      const extraFullNames = namesNeeded ? Boolean(fullNamesResolved) : false;
      clockExtras = extraTiles.length
        ? await loadClockExtras(getSupabase(), { tournament, tiles: extraTiles, fullNames: Boolean(extraFullNames), mysteryVault: mysteryVaultTelemetry, nowMs: serverNowMs })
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

    // Wave 4 live telemetry bundle: pace drift & overflow table forecaster, VIP late-reg nudges, feature moments & jurisdiction compliance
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
      totalEntries: Math.max(0, Number(tournament.current_entries) || loadedEntries.length || 0),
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
              getSupabase()
                .from('commander_table_sessions')
                .select('id, member_id, player_name, table_number')
                .eq('venue_id', tournament.venue_id)
                .eq('status', 'active')
                .limit(100),
              getSupabase()
                .from('commander_tournament_entries')
                .select('player_id, metadata')
                .eq('tournament_id', tournamentId)
                .neq('status', 'cancelled')
                .limit(500),
            ]);
            if (cashSessRes.error) {
              console.warn('[clock.js] VIP cash session lookup warning:', cashSessRes.error.message || cashSessRes.error);
            }
            if (regIdsRes.error) {
              console.warn('[clock.js] VIP registered entries lookup warning:', regIdsRes.error.message || regIdsRes.error);
            }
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

    const wave4Telemetry = {
      pace_drift_overflow: paceDriftOverflow,
      vip_late_reg_nudges: vipLateRegNudges,
      feature_moments: (Array.isArray(settings.feature_moments) ? settings.feature_moments : []).slice(-20),
      jurisdiction_compliance: {
        preset: settings.jurisdiction_preset || null,
        code: settings.jurisdiction_code || null,
        fee_label: settings.fee_display_label || null,
        disclosure: settings.receipt_compliance_disclosure || null,
      },
    };

    // Wave 5 live telemetry bundle
    const wave5MixedCfg = (settings.wave5_mixed_game && typeof settings.wave5_mixed_game === 'object')
      ? settings.wave5_mixed_game
      : {};
    const wave5HwCfg = (settings.wave5_hardware && typeof settings.wave5_hardware === 'object')
      ? settings.wave5_hardware
      : {};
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
          reason: p.reason || '',
        });
        return {
          id: p.id || null,
          player_id: p.player_id || null,
          player_name: p.player_name || 'Player',
          table_number: p.table_number ?? null,
          seat_number: p.seat_number ?? null,
          started_at_ms: Number(p.started_at_ms) || serverNowMs,
          ...evalState,
        };
      })
      .filter((p) => p && p.is_active);

    const wave5Telemetry = {
      floor_dispatch_queue: summarizeFloorDispatchQueue(
        Array.isArray(settings.wave5_floor_dispatch) ? settings.wave5_floor_dispatch : [],
        { nowMs: serverNowMs }
      ),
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
        totalEntries: Math.max(0, Number(tournament.current_entries) || loadedEntries.length || 0),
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
      hardware_readiness: evaluateTournamentHardwareReadiness({
        tablets: Array.isArray(wave5HwCfg.tablets) ? wave5HwCfg.tablets : [],
        wallTvs: Array.isArray(wave5HwCfg.wall_tvs) ? wave5HwCfg.wall_tvs : [],
        printers: Array.isArray(wave5HwCfg.printers) ? wave5HwCfg.printers : [],
      }),
      break_chip_counts: reconcileBreakChipCounts(
        Array.isArray(settings.wave5_break_chips) ? settings.wave5_break_chips : [],
        { totalChipsInPlay: Number(tournament.total_chips_in_play) || 0 }
      ),
      alternate_seat_holds: evaluateAlternateSeatHoldQueue(
        Array.isArray(settings.wave5_alternate_holds) ? settings.wave5_alternate_holds : [],
        {
          holdSeconds: Number(settings.wave5_alternate_hold_seconds) || 180,
          openSeats: Number(settings.wave5_open_seats) || 1,
          nowMs: serverNowMs,
        }
      ),
      active_penalties: wave5ActivePenalties,
      tag_team_rosters: (Array.isArray(settings.wave5_tag_team) ? settings.wave5_tag_team : [])
        .filter((team) => team && typeof team === 'object')
        .map((team) => {
          const evaluated = evaluateTagTeamRosterState({
            teamId: team.team_id || team.id || '',
            members: Array.isArray(team.members) ? team.members : [],
            activeMemberId: team.active_member_id || null,
            swapHistory: Array.isArray(team.swap_history) ? team.swap_history : [],
            mandatoryMinSwaps: Number(team.mandatory_min_swaps ?? 1),
          });
          return {
            ...evaluated,
            team_name: team.team_name || null,
            table_number: team.table_number ?? null,
            members: Array.isArray(team.members) ? team.members : [],
            swap_history: Array.isArray(team.swap_history) ? team.swap_history : [],
            updated_at: team.updated_at || null,
          };
        }),
    };

    // Wave 6 live telemetry bundle
    const wave6TotalSeatsConfigured = Number(settings.wave6_total_seats_configured)
      || Number(tournament.max_entries)
      || (allocatedTablesNow * tableMaxSeats);
    const wave6AlternatesWaiting = loadedEntries.length > 0
      ? loadedEntries.filter((e) => String(e?.status || '').toLowerCase() === 'alternate').length
      : (Array.isArray(settings.wave5_alternate_holds) ? settings.wave5_alternate_holds.length : Number(settings.alternates_waiting) || 0);
    const wave6AvgBustsPerHour = Number(settings.wave6_avg_busts_per_hour)
      || Math.max(1, (Number(recentBusts30m) || 0) * 2 || 12);
    const wave6RawIntegrity = detectTournamentIntegrityAnomalies({
      entries: loadedEntries,
      eliminations: Array.isArray(settings.wave6_eliminations) ? settings.wave6_eliminations : [],
      manualEdits: Array.isArray(settings.wave6_manual_chip_edits) ? settings.wave6_manual_chip_edits : [],
      bountyClaims: Array.isArray(settings.wave6_bounty_claims) ? settings.wave6_bounty_claims : [],
    });
    const wave6IntegrityAnomalies = fullNamesResolved
      ? wave6RawIntegrity
      : {
          ...wave6RawIntegrity,
          alerts: (wave6RawIntegrity.alerts || []).map((a) => ({
            severity: a.severity,
            code: a.code,
            title: a.title,
            detail: a.title,
            player_id: null,
          })),
        };
    const wave6SponsorAirtimeLog = Array.isArray(settings.wave6_sponsor_airtime) ? settings.wave6_sponsor_airtime : [];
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
      seat_availability_meter: computeLiveSeatAvailabilityMeter({
        totalSeatsConfigured: wave6TotalSeatsConfigured,
        seatedPlayers: activePlayersNow,
        alternatesWaiting: wave6AlternatesWaiting,
        avgBustsPerHour: wave6AvgBustsPerHour,
      }),
      integrity_anomalies: wave6IntegrityAnomalies,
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
      chip_race_history: wave6ChipRaceHistory,
      realtime_channel: buildRealtimeFloorBroadcastPayload({ tournamentId }).channel,
    };

    // Wave 7 live telemetry bundle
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
      comp_accruals_count: Array.isArray(settings.wave7_comp_accruals) ? settings.wave7_comp_accruals.length : 0,
    };

    // Wave 8 live telemetry bundle (read safely from tournament.settings.wave8_state)
    const wave8State = (settings.wave8_state && typeof settings.wave8_state === 'object' && !Array.isArray(settings.wave8_state))
      ? settings.wave8_state
      : {};
    const wave8BuyinToPool = Math.max(1, (Number(tournament.buyin_amount) || 0) - (Number(bountyPortionPerEntry(tournament)) || 0));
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
    const wave8HwTablets = Array.isArray(wave5HwCfg?.tablets) ? wave5HwCfg.tablets : [];
    const wave8HwPrinters = Array.isArray(wave5HwCfg?.printers) ? wave5HwCfg.printers : [];
    const wave8HwWallTvs = Array.isArray(wave5HwCfg?.wall_tvs) ? wave5HwCfg.wall_tvs : [];
    const wave8PreflightReadiness = evaluateTournamentPreflightReadiness({
      blind_structure: blindStructure,
      tablets_online: wave8HwTablets.filter((t) => t && String(t.status || 'online').toLowerCase() === 'online').length,
      tables_assigned: Number(allocatedTablesNow) || Number(tournament.tables_remaining) || 0,
      printers_healthy: wave8HwPrinters.filter((p) => p && String(p.status || 'online').toLowerCase() === 'online' && !p.paper_out && !p.cover_open).length,
      wall_tv_paired: wave8HwWallTvs.some((tv) => tv && String(tv.status || 'online').toLowerCase() === 'online'),
      buyin_amount: Number(tournament.buyin_amount) || 0,
      starting_chips: Number(tournament.starting_chips) || 0,
    });
    const wave8RawAlternates = Array.isArray(wave8State.alternates) && wave8State.alternates.length > 0
      ? wave8State.alternates
      : loadedEntries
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
    const wave8TableCounts = new Map();
    for (const e of loadedEntries) {
      const tn = Number(e?.table_number);
      if (Number.isInteger(tn) && tn > 0 && LIVE_ENTRY_STATUSES.includes(e.status)) {
        wave8TableCounts.set(tn, (wave8TableCounts.get(tn) || 0) + 1);
      }
    }
    const wave8FloorplanInput = Array.isArray(wave8State.floorplan_tables) && wave8State.floorplan_tables.length > 0
      ? wave8State.floorplan_tables
      : Array.from(wave8TableCounts.entries())
          .sort((a, b) => a[0] - b[0])
          .map(([table_number, seated_count]) => ({
            table_number,
            seated_count,
            zone: (settings.table_zones && settings.table_zones[String(table_number)]) || 'Main',
          }));
    const wave8Floorplan = buildRoomFloorplanTableState(wave8FloorplanInput, {
      next_to_break_table: Number(wave8State.next_to_break_table) || 0,
      table_max: tableMaxSeats,
    });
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
    const wave8LastLongerConfig = (wave8State.last_longer_promo && typeof wave8State.last_longer_promo === 'object' && !Array.isArray(wave8State.last_longer_promo))
      ? wave8State.last_longer_promo
      : ((wave8State.last_longer && typeof wave8State.last_longer === 'object' && !Array.isArray(wave8State.last_longer)) ? wave8State.last_longer : null);
    const wave8LastLongerRaw = loadedEntries.length > 0
      ? evaluateLastLongerSidePromo(wave8LastLongerConfig || {}, loadedEntries)
      : ((wave8State.last_longer && typeof wave8State.last_longer === 'object' && !Array.isArray(wave8State.last_longer) && wave8State.last_longer.status)
          ? wave8State.last_longer
          : evaluateLastLongerSidePromo(wave8LastLongerConfig || {}, loadedEntries));
    const wave8LastLonger = fullNamesResolved
      ? wave8LastLongerRaw
      : {
          ...wave8LastLongerRaw,
          winner: wave8LastLongerRaw?.winner
            ? { ...wave8LastLongerRaw.winner, player_name: publicAlias(wave8LastLongerRaw.winner.player_name) }
            : null,
          surviving_players: (wave8LastLongerRaw?.surviving_players || []).map((p) => ({
            ...p,
            player_name: publicAlias(p.player_name),
          })),
        };
    const wave8CurrencyCode = String(wave8State.currency_fx?.source_currency || settings.currency || 'USD').toUpperCase();
    const wave8TargetCurrencyCode = String(wave8State.currency_fx?.target_currency || wave8CurrencyCode).toUpperCase();
    const wave8CurrencyFx = formatTournamentCurrencyAndFx(
      Number(tournament.actual_prizepool) || Number(tournament.guaranteed_pool) || Number(tournament.buyin_amount) || 0,
      wave8CurrencyCode,
      wave8TargetCurrencyCode,
      { fx_rate: Number(wave8State.currency_fx?.fx_rate) || 0 }
    );
    const wave8OfflineClockSnapshot = computeOfflineClockContinuity(
      {
        captured_at_ms: serverNowMs,
        server_offset_ms: Number(wave8State.offline_clock_snapshot?.server_offset_ms) || 0,
        status: clockState?.isRunning ? 'running' : 'paused',
        current_level: currentLevel,
        time_remaining_seconds: remainingSeconds,
        blind_structure: blindStructure.map((b) => ({
          duration_minutes: Number(b?.duration ?? b?.duration_minutes) || 20,
        })),
      },
      serverNowMs
    );
    const wave8RawRedraw = (wave8State.last_redraw && typeof wave8State.last_redraw === 'object' && !Array.isArray(wave8State.last_redraw))
      ? wave8State.last_redraw
      : null;
    const wave8LastRedraw = !wave8RawRedraw
      ? null
      : fullNamesResolved
        ? wave8RawRedraw
        : {
            ...wave8RawRedraw,
            assignments: Array.isArray(wave8RawRedraw.assignments)
              ? wave8RawRedraw.assignments.map((a) => ({
                  ...a,
                  player_name: publicAlias(a.player_name),
                }))
              : [],
          };
    const wave8Telemetry = {
      overlay_velocity: wave8OverlayVelocity,
      preflight_readiness: wave8PreflightReadiness,
      alternates_queue: wave8AlternatesQueue,
      floorplan: wave8Floorplan,
      mystery_bounty_podium: wave8MysteryPodium,
      tda_rulings: wave8TdaRulings,
      media_updates: wave8MediaUpdates,
      last_longer: wave8LastLonger,
      currency_fx: wave8CurrencyFx,
      offline_clock_snapshot: wave8OfflineClockSnapshot,
      last_redraw: wave8LastRedraw,
    };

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
          venue_name: venueDisplayBrand(tournament.poker_venues, tournament.venue_id).name,
            venue_logo_url: venueDisplayBrand(tournament.poker_venues, tournament.venue_id).logo_url,
          name: tournament.name,
          status: tournament.status,
          current_level: currentLevel,
          current_entries: tournament.current_entries,
          players_remaining: tournament.players_remaining,
          average_stack: tournament.average_stack,
          total_chips_in_play: tournament.total_chips_in_play
        },
        clock: {
          isRunning: clockState?.isRunning || false,
          isPaused: tournament.status === 'paused',
          handForHand: Boolean(clockState?.hand_for_hand || tournament.status === 'hand_for_hand'),
          timeRemaining: remainingSeconds, // in seconds
          levelDuration: (currentBlind?.duration ?? currentBlind?.duration_minutes ?? 0), // in minutes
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
          // B-30: manual break countdown for the displays.
          onBreak: Boolean(clockState?.on_break),
          breakEndsAt: clockState?.on_break ? (clockState.break_ends_at || null) : null,
          breakSecondsLeft: breakSecondsLeft(clockState, serverNowMs),
          // Late registration as this clock sees it, unscheduled breaks included (null when the event has none).
          lateRegistration: lateRegistrationFeed({ tournament, blindStructure, currentLevelIndex: currentLevel, remainingSeconds, clockState, nowMs: serverNowMs })
        },
        ...(clockExtras ? { extras: clockExtras } : {}),
        // 2026-07-25 audit fix: expose the floor message stored in settings.clock_state
        // message.js stamps expires_at on every floor announcement, and this
        // returned it regardless. The TD's own display filters on expiry, but
        // the PUBLIC clock GET feeds the room's TVs, the table tablets, the
        // structure display and the public page - so "Registration Closing"
        // stayed burned onto every screen for the rest of the night.
        currentMessage: (() => {
          const m = clockState?.current_message || settings?.current_message || null;
          if (!m) return null;
          if (m.expires_at && new Date(m.expires_at).getTime() <= Date.now()) return null;
          return m;
        })(),
        currentBlind: currentBlind ? {
          level: displayLevelNumber(blindStructure, currentLevel),
          smallBlind: currentBlind.small_blind,
          bigBlind: currentBlind.big_blind,
          ante: currentBlind.ante || 0,
          smallBet: currentBlind.small_bet || null,
          bigBet: currentBlind.big_bet || null,
          bringIn: currentBlind.bring_in || null,
          duration: (currentBlind.duration ?? currentBlind.duration_minutes ?? 0),
          isBreak: currentBlind.is_break || false,
          isDinnerBreak: Boolean(currentBlind.is_dinner_break) || /dinner/i.test(String(currentBlind.label || '')),
          isDayBreak: Boolean(currentBlind.is_day_break) || /bag\s*&\s*tag|end\s+of\s+day/i.test(String(currentBlind.label || '')),
          colorUp: currentBlind.color_up || null,
          label: currentBlind.label || null
        } : null,
        nextBlind: nextBlind ? {
          level: displayLevelNumber(blindStructure, currentLevel + 1),
          smallBlind: nextBlind.small_blind,
          bigBlind: nextBlind.big_blind,
          ante: nextBlind.ante || 0,
          smallBet: nextBlind.small_bet || null,
          bigBet: nextBlind.big_bet || null,
          bringIn: nextBlind.bring_in || null,
          duration: (nextBlind.duration ?? nextBlind.duration_minutes ?? 0),
          isBreak: nextBlind.is_break || false,
          isDinnerBreak: Boolean(nextBlind.is_dinner_break) || /dinner/i.test(String(nextBlind.label || '')),
          isDayBreak: Boolean(nextBlind.is_day_break) || /bag\s*&\s*tag|end\s+of\s+day/i.test(String(nextBlind.label || '')),
          colorUp: nextBlind.color_up || null,
          label: nextBlind.label || null
        } : null,
        blindStructure: blindStructure.map((b, i) => ({
          level: displayLevelNumber(blindStructure, i),
          smallBlind: b.small_blind,
          bigBlind: b.big_blind,
          ante: b.ante || 0,
          smallBet: b.small_bet || null,
          bigBet: b.big_bet || null,
          bringIn: b.bring_in || null,
          duration: (b.duration ?? b.duration_minutes ?? 0),
          isBreak: b.is_break || false,
          isDinnerBreak: Boolean(b.is_dinner_break) || /dinner/i.test(String(b.label || '')),
          isDayBreak: Boolean(b.is_day_break) || /bag\s*&\s*tag|end\s+of\s+day/i.test(String(b.label || '')),
          colorUp: b.color_up || null,
          label: b.label || null,
          isCurrent: i === currentLevel
        })),
        // Template & format runtime metadata for TV displays, kiosks, and dealer tablets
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
            Math.max(0, (displayLevelNumber(blindStructure, currentLevel) || 1) - 1)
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
            currentPlayLevel: displayLevelNumber(blindStructure, currentLevel) || 1,
            lateRegLevels: Number(tournament.late_registration_levels) || 0,
            flightLabel: tournament.flight_label || '',
          }),
          bag_and_tag_alert: Boolean(
            (currentBlind?.is_day_break)
            || (Number(settings.bag_and_tag_level) > 0 && displayLevelNumber(blindStructure, currentLevel) >= Number(settings.bag_and_tag_level))
          ),
        },
        wave3_telemetry: wave3Telemetry,
        wave4_telemetry: wave4Telemetry,
        wave5_telemetry: wave5Telemetry,
        wave6_telemetry: wave6Telemetry,
        wave7_telemetry: wave7Telemetry,
        wave8_telemetry: wave8Telemetry,
        // Present only when requested via ?include=
        chips: publicChips,
        payouts: publicPayouts
      }
    });
  } catch (error) {
    console.warn('Get clock state error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Get Clock State' }
    });
  }
}

async function handleTagFeatureMoment(req, res, tournamentId, caller) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    const { data: tournament, error: fetchError } = await getSupabase()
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

    const rawTableNum = req.body?.table_number;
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

    const momentType = typeof req.body?.moment_type === 'string' && req.body.moment_type.trim()
      ? req.body.moment_type.trim().slice(0, 64)
      : 'notable_pot';
    const summary = typeof req.body?.summary === 'string' ? req.body.summary.trim().slice(0, 500) : '';
    if (!summary && !req.body?.moment_type) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Feature Moment Summary Or moment_type Required' },
      });
    }
    const playerName = typeof req.body?.player_name === 'string' && req.body.player_name.trim()
      ? req.body.player_name.trim().slice(0, 120)
      : null;
    const structureRows = parseBlindStructure(tournament.blind_structure);
    const resolvedLevel = req.body?.level !== undefined && req.body?.level !== null && req.body?.level !== ''
      ? Number(req.body.level)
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
    const patched = await applyTournamentSettingsPatch(getSupabase(), {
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
      console.warn('[clock.js] tag_feature_moment save failed:', patched.error.message || patched.error);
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

function broadcastWave6FloorEvent(rawOpts) {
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

async function handleWave5TabletOrStaffAction(req, res, tournamentId, caller) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    const action = String(req.body?.action || '').trim();
    const { data: tournament, error: fetchError } = await getSupabase()
      .from('commander_tournaments')
      .select('id, venue_id, name, status, variant, total_chips_in_play, actual_start, settings, updated_at')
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

    if (action === 'floor_dispatch_ticket') {
      const clientTicket = (req.body?.ticket && typeof req.body.ticket === 'object' && !Array.isArray(req.body.ticket))
        ? req.body.ticket
        : null;
      const ticketTableNum = (clientTicket?.table_number != null && Number.isInteger(Number(clientTicket.table_number)) && Number(clientTicket.table_number) > 0)
        ? Number(clientTicket.table_number)
        : tableNumber;
      if (caller.access === 'device' && clientTicket?.table_number != null && denyWrongDeviceTable(res, caller, ticketTableNum)) {
        return;
      }
      const requestedBy = clientTicket?.requested_by
        || req.body?.requested_by
        || (caller.access === 'staff' ? (caller.staff?.name || caller.staff?.display_name || 'Floor Staff') : `Table ${ticketTableNum} Tablet`);
      const builtTicket = buildFloorDispatchTicket({
        tableNumber: ticketTableNum,
        category: clientTicket?.category || req.body?.category || 'floor_call',
        requestedBy,
        notes: clientTicket?.notes ?? req.body?.notes ?? '',
        rulingCode: clientTicket?.ruling_code ?? req.body?.ruling_code ?? '',
        rulingSummary: clientTicket?.ruling_summary ?? req.body?.ruling_summary ?? '',
        nowMs: Number(clientTicket?.created_at_ms) || nowMs,
      });
      const clientTicketId = typeof clientTicket?.id === 'string' && clientTicket.id.trim()
        ? clientTicket.id.trim().slice(0, 64)
        : null;
      const ticket = clientTicketId ? { ...builtTicket, id: clientTicketId } : builtTicket;

      let nextTickets = [];
      const patched = await applyTournamentSettingsPatch(getSupabase(), {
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
      const patched = await applyTournamentSettingsPatch(getSupabase(), {
        tournamentId,
        venueId: tournament.venue_id,
        computePatch: (fresh) => {
          const prev = (fresh.wave5_mixed_game && typeof fresh.wave5_mixed_game === 'object')
            ? fresh.wave5_mixed_game
            : {};
          const prevHand = Math.max(1, Number(prev.current_hand_number) || 1);
          const inc = req.body?.increment_hands !== undefined ? Number(req.body.increment_hands) : 1;
          const nextHand = req.body?.current_hand_number !== undefined
            ? Math.max(1, Number(req.body.current_hand_number) || 1)
            : Math.max(1, prevHand + (Number.isFinite(inc) ? inc : 1));
          nextMixed = {
            ...prev,
            rotation_key: req.body?.rotation_key ?? prev.rotation_key ?? fresh.game_variant ?? tournament.variant ?? 'horse',
            ...(Array.isArray(req.body?.custom_games) ? { custom_games: req.body.custom_games } : {}),
            mode: req.body?.mode ?? prev.mode ?? 'hands',
            hands_per_game: Number(req.body?.hands_per_game ?? prev.hands_per_game ?? 8) || 8,
            minutes_per_game: Number(req.body?.minutes_per_game ?? prev.minutes_per_game ?? 30) || 30,
            current_hand_number: nextHand,
            dealer_selected_game: req.body?.dealer_selected_game !== undefined
              ? String(req.body.dealer_selected_game || '')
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
      const rawBatch = Array.isArray(req.body?.submissions) ? req.body.submissions : null;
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
          player_id: req.body?.player_id || null,
          player_name: String(req.body?.player_name || 'Player').trim().slice(0, 120),
          table_number: tableNumber,
          chip_count: Math.max(0, Number(req.body?.chip_count) || 0),
          dealer_verified: true,
          verified_by: verifier,
          submitted_at: submittedAt,
        }];
      }

      let nextBreakChips = [];
      const patched = await applyTournamentSettingsPatch(getSupabase(), {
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
          submission: incomingSubmissions[0] || null,
          submissions: incomingSubmissions,
          break_chip_counts: reconcileBreakChipCounts(nextBreakChips, {
            totalChipsInPlay: Number(tournament.total_chips_in_play) || 0,
          }),
        },
      });
    }

    if (action === 'tag_team_swap') {
      const teamId = String(req.body?.team_id || req.body?.entry_id || req.body?.team_name || '').trim().slice(0, 80);
      if (!teamId) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'team_id Is Required For tag_team_swap' },
        });
      }
      const rawMembers = Array.isArray(req.body?.members)
        ? req.body.members
            .filter((m) => m && typeof m === 'object' && (m.id || m.player_id || m.name || m.player_name))
            .slice(0, 8)
            .map((m, idx) => ({
              id: String(m.id || m.player_id || `member_${idx + 1}`).trim().slice(0, 80),
              name: String(m.name || m.player_name || `Teammate ${idx + 1}`).trim().slice(0, 120),
            }))
        : null;
      const requestedActiveId = req.body?.active_member_id ?? req.body?.next_member_id ?? req.body?.to_member_id ?? null;
      const actor = caller.access === 'staff' ? (caller.staff?.id || 'staff') : `tablet:${tableNumber}`;
      const swapNotes = String(req.body?.notes || req.body?.reason || '').trim().slice(0, 200);
      const nowIso = new Date(nowMs).toISOString();

      let updatedTeam = null;
      let evaluatedState = null;
      let nextTagTeams = [];

      const patched = await applyTournamentSettingsPatch(getSupabase(), {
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
            || req.body?.record_swap === true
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
          const mandatoryMinSwaps = req.body?.mandatory_min_swaps !== undefined
            ? Math.max(0, Number(req.body.mandatory_min_swaps) || 0)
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
            team_name: String(req.body?.team_name || existing?.team_name || teamId).trim().slice(0, 120),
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
      if (!Array.isArray(req.body?.seats) || req.body.seats.length === 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Non-Empty Seats Array Is Required For Chip Race Audit' },
        });
      }
      const audit = computeChipRaceAudit({
        retiringDenom: req.body?.retiring_denom ?? req.body?.retiringDenom,
        nextDenom: req.body?.next_denom ?? req.body?.nextDenom,
        seats: req.body?.seats,
      });
      const actor = caller.access === 'staff' ? (caller.staff?.id || 'staff') : `tablet:${tableNumber}`;
      const raceRecord = {
        id: String(req.body?.race_id || `race_${nowMs}_${Math.random().toString(36).slice(2, 7)}`).slice(0, 64),
        table_number: tableNumber,
        recorded_at: new Date(nowMs).toISOString(),
        recorded_by: actor,
        ...audit,
      };
      let nextRaces = [];
      const patched = await applyTournamentSettingsPatch(getSupabase(), {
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
        id: String(req.body?.pulse_id || `pulse_${nowMs}_${Math.random().toString(36).slice(2, 7)}`).slice(0, 64),
        rating: req.body?.rating != null ? Number(req.body.rating) : null,
        structure_rating: req.body?.structure_rating != null ? Number(req.body.structure_rating) : (req.body?.rating != null ? Number(req.body.rating) : 5),
        dealers_rating: req.body?.dealers_rating != null ? Number(req.body.dealers_rating) : (req.body?.rating != null ? Number(req.body.rating) : 5),
        room_rating: req.body?.room_rating != null ? Number(req.body.room_rating) : (req.body?.rating != null ? Number(req.body.rating) : 5),
        comment: String(req.body?.comment || '').trim().slice(0, 300),
        table_number: hasExplicitTable ? tableNumber : null,
        recorded_at: new Date(nowMs).toISOString(),
        recorded_by: actor,
      };
      let nextResponses = [];
      const patched = await applyTournamentSettingsPatch(getSupabase(), {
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
      const op = String(req.body?.operation || req.body?.mode || '').toLowerCase();
      const targetPenaltyId = String(req.body?.penalty_id || req.body?.id || '').trim();
      if (!['serve_hand', 'decrement'].includes(op) || !targetPenaltyId) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Valid penalty_id And serve_hand/decrement Operation Required' },
        });
      }
      const nowIso = new Date(nowMs).toISOString();
      const delta = Math.max(1, Math.round(Number(req.body?.hands_served ?? 1) || 1));
      const tablePlayers = Number(req.body?.table_players ?? tournament.settings?.table_max) || 9;
      let foundPenalty = false;
      let wrongTable = false;
      let resolvedTableNum = tableNumber;
      let evaluated = null;
      const patched = await applyTournamentSettingsPatch(getSupabase(), {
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
          if (!target) {
            return {};
          }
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
    // Staff is already validated by guardWriteStaff at the handler level

    const { action } = req.body || {};

    // Get tournament
    const { data: tournament, error: fetchError } = await getSupabase()
      .from('commander_tournaments')
      .select('*')
      .eq('id', tournamentId)
      .maybeSingle();

    if (fetchError || !tournament) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Not Found' }
      });
    }

    // Venue scope: a valid session for one room must never act on another
    // room's clock. The GET above is deliberately PUBLIC (the room's clock
    // display is unauthenticated by design), so this guards writes only.
    // See src/lib/commander/venueScope.js.
    if (denyCrossVenue(res, staff, tournament)) return;

    // Read persisted clock state from settings
    const settings = tournament.settings || {};
    let clockState = settings.clock_state || {
      isRunning: false,
      levelStartedAt: null,
      pausedAt: null,
      pausedDuration: 0
    };

    // Active play states. 'final_table' and 'hand_for_hand' are live running
    // tournaments just like 'running', so every clock action (pause, resume,
    // next/prev level, set_level, set_time, add/subtract time, break, 0:00
    // auto-advance) must allow them and preserve pre_break_status across pauses/breaks.
    const RUNNING_STATES = ['running', 'final_table', 'hand_for_hand'];
    const ACTIVE_STATES = ['running', 'paused', 'final_table', 'hand_for_hand'];
    const isCurrentlyRunning = RUNNING_STATES.includes(tournament.status);

    // Wave 3 TD floor/tablet actions that update settings (or blind_structure) directly
    if (
      action === 'fleet_shot_clock_activate'
      || action === 'fleet_time_bank_grant'
      || action === 'apply_heads_up_halve'
      || action === 'table_break_ready'
      || action === 'broadcast_preset_announcement'
    ) {
      // Per-room switches (Tournament Settings > Tournament Tools).
      const toolForAction = {
        fleet_shot_clock_activate: 'shot_clock_fleet',
        fleet_time_bank_grant: 'shot_clock_fleet',
        apply_heads_up_halve: 'final_table_rollback',
        table_break_ready: 'restart_gate',
        broadcast_preset_announcement: 'floor_pa_deck',
      }[action];
      if (!isToolOn(await fetchTournamentToolSwitches(getSupabase(), tournament.venue_id), toolForAction)) {
        return res.status(403).json(TOOL_OFF_BODY(toolForAction));
      }
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const nextSettings = { ...settings };
      let nextBlindStructure = null;
      let responseExtra = {};
      let syncReason = action;
      // Actions that only change their own settings keys go through the
      // compare-and-set patch (never touching clock_state); the two that move
      // the clock itself write only if the row is unchanged since it was read.
      let computePatch = null;

      if (action === 'fleet_shot_clock_activate') {
        const requestedClock = Object.fromEntries(['seconds', 'time_bank_chips', 'time_bank_seconds']
          .filter((field) => req.body?.[field] !== undefined)
          .map((field) => [field, req.body[field]]));
        const shotClockError = validateTournamentShotClockSettings({ shot_clock: requestedClock });
        if (shotClockError) {
          return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: shotClockError } });
        }
        computePatch = (fresh) => {
          // Recheck the fresh row on every compare-and-set attempt. A fleet
          // action cannot opt an event in or undo a director's concurrent off.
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
        const grantCount = req.body?.count === undefined ? 1 : req.body.count;
        if (!Number.isInteger(grantCount) || grantCount < 1 || grantCount > 20) {
          return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Time Bank Grant Must Be A Whole Number From 1 To 20' } });
        }
        const grantReason = (typeof req.body?.reason === 'string' && req.body.reason.trim())
          ? req.body.reason.trim().slice(0, 200)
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
          if (idx === curIdx || req.body?.halve_remaining_levels === true) {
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
        const tableNum = Number(req.body?.table_number);
        if (!Number.isInteger(tableNum) || tableNum <= 0) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Valid Positive table_number Required' },
          });
        }
        const checkEntry = {
          dealer_seated: Boolean(req.body?.dealer_seated),
          color_up_verified: Boolean(req.body?.color_up_verified),
          bags_unbagged: Boolean(req.body?.bags_unbagged),
          updated_at: nowIso,
          updated_by: staff.display_name || staff.name || null,
        };
        const breakItemId = req.body?.item_id ? String(req.body.item_id).trim() : (req.body?.break_id ? String(req.body.break_id).trim() : '');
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
        const presetId = typeof req.body?.preset_id === 'string' ? req.body.preset_id.trim() : '';
        const preset = presetId ? PRESET_FLOOR_ANNOUNCEMENTS.find((p) => p.id === presetId) : null;
        const customMessage = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
        const messageText = preset ? preset.message : customMessage.slice(0, 500);
        if (!messageText) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Valid preset_id Or Message Text Required' },
          });
        }
        const rawType = typeof req.body?.type === 'string' && /^[a-z_]{1,32}$/.test(req.body.type)
          ? req.body.type
          : null;
        const durationSec = Math.min(3600, Math.max(10, Number(req.body?.duration_seconds) || 60));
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
        const patched = await applyTournamentSettingsPatch(getSupabase(), {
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
          console.warn(`[clock.js] ${action} update failed:`, patched.error.message || patched.error);
          return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Save Tournament Clock Setting' } });
        }
        await recordToolUse(getSupabase(), tournament.venue_id, toolForAction, staff?.role);
        broadcastTableSync({
          venueId: tournament.venue_id,
          tournamentId,
          tableNumber: action === 'table_break_ready' ? Number(req.body?.table_number) : null,
          reason: syncReason,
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
      const { data: updatedDirect, error: directErr } = await getSupabase()
        .from('commander_tournaments')
        .update(patchPayload)
        .eq('id', tournamentId)
        .eq('venue_id', tournament.venue_id)
        // Write only the version that was read, so the clock state and settings
        // derived from it can never overwrite a newer change.
        .eq('updated_at', tournament.updated_at)
        .select('*')
        .maybeSingle();

      if (directErr) {
        console.warn(`[clock.js] ${action} update failed:`, directErr.message || directErr);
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

      await recordToolUse(getSupabase(), tournament.venue_id, toolForAction, staff?.role);
      broadcastTableSync({
        venueId: tournament.venue_id,
        tournamentId,
        tableNumber: action === 'table_break_ready' ? Number(req.body?.table_number) : null,
        reason: syncReason,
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

    // Wave 5 staff-gated actions: resolve_floor_dispatch, record_player_penalty, replay_offline_queue
    if (action === 'resolve_floor_dispatch') {
      const ticketId = String(req.body?.ticket_id || req.body?.id || '').trim();
      if (!ticketId) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'ticket_id Is Required' },
        });
      }
      const nowMs = Date.now();
      let found = false;
      let nextTickets = [];
      const patched = await applyTournamentSettingsPatch(getSupabase(), {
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
              ...(req.body?.ruling_code !== undefined ? { ruling_code: String(req.body.ruling_code || '').slice(0, 40) } : {}),
              ...(req.body?.ruling_summary !== undefined ? { ruling_summary: String(req.body.ruling_summary || '').slice(0, 300) } : {}),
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
      const playerId = req.body?.player_id ? String(req.body.player_id) : null;
      const playerName = String(req.body?.player_name || 'Player').trim().slice(0, 120);
      const penaltyType = String(req.body?.penalty_type || '1_orbit').trim();
      const tableSeats = Number(req.body?.table_seats) || Number(tournament.settings?.table_max) || 9;
      const handsElapsed = Math.max(0, Number(req.body?.hands_elapsed) || 0);
      const startedAtMs = Number(req.body?.started_at_ms) || nowMs;
      const reason = String(req.body?.reason || '').trim().slice(0, 200);

      let recordedPenalty = null;
      let nextPenalties = [];
      const patched = await applyTournamentSettingsPatch(getSupabase(), {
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
            priorPenaltyCount: req.body?.prior_penalty_count !== undefined ? Number(req.body.prior_penalty_count) : priorCount,
            reason,
          });
          recordedPenalty = {
            id: req.body?.penalty_id || `pen_${nowMs}_${Math.random().toString(36).slice(2, 7)}`,
            player_id: playerId,
            player_name: playerName,
            table_number: req.body?.table_number != null ? Number(req.body.table_number) : null,
            seat_number: req.body?.seat_number != null ? Number(req.body.seat_number) : null,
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
      const targetId = String(req.body?.penalty_id || req.body?.id || '').trim();
      if (!targetId) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'penalty_id Is Required' },
        });
      }
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const delta = Math.max(1, Math.round(Number(req.body?.hands_delta ?? req.body?.hands_served ?? 1) || 1));
      const defaultSeats = Number(req.body?.table_seats ?? req.body?.table_players ?? settings.table_max) || 9;
      let foundInWave5 = false;
      let foundInWave8 = false;
      let updatedTableNum = null;
      let nextWave5Penalties = [];
      let nextWave8Tda = null;

      const patched = await applyTournamentSettingsPatch(getSupabase(), {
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
      const approvalId = String(req.body?.approval_id || req.body?.edit_id || req.body?.id || '').trim();
      const targetTableNum = req.body?.table_number != null ? Number(req.body.table_number) : null;
      if (!approvalId && !Number.isInteger(targetTableNum)) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'approval_id Or table_number Is Required' },
        });
      }
      const nowIso = new Date().toISOString();
      let approvedItem = null;
      let remainingQueue = [];
      const patched = await applyTournamentSettingsPatch(getSupabase(), {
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
      const WAVE5_ALLOWED_KEYS = new Set([
        'wave5_hardware',
        'wave5_alternate_holds',
        'wave5_zones',
        'wave5_seating_conflicts',
        'wave5_cage_shift',
        'wave5_chip_inventory',
        'wave5_overlay_forecast',
        'wave5_owner_pnl',
      ]);
      const rawPatchObj = (req.body?.patch && typeof req.body.patch === 'object' && !Array.isArray(req.body.patch))
        ? req.body.patch
        : null;
      const sanitizedPatch = {};
      if (rawPatchObj) {
        for (const [k, v] of Object.entries(rawPatchObj)) {
          if (!WAVE5_ALLOWED_KEYS.has(k)) {
            return res.status(400).json({
              success: false,
              error: { code: 'VALIDATION_ERROR', message: `Setting Key "${k}" Is Not Permitted In wave5_settings_patch` },
            });
          }
          sanitizedPatch[k] = v;
        }
      } else {
        for (const k of WAVE5_ALLOWED_KEYS) {
          if (req.body?.[k] !== undefined) sanitizedPatch[k] = req.body[k];
        }
      }
      const patchedKeys = Object.keys(sanitizedPatch);
      if (patchedKeys.length === 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'At Least One Allowlisted Wave 5 Setting Key Is Required' },
        });
      }

      const patched = await applyTournamentSettingsPatch(getSupabase(), {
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

    // Wave 6 staff-gated actions: log_sponsor_airtime, record_bsf_forfeiture
    if (action === 'log_sponsor_airtime') {
      const nowMs = Date.now();
      const slotSeconds = Math.max(5, Math.min(120, Number(req.body?.seconds_displayed ?? req.body?.slot_seconds ?? 20) || 20));
      let airtimeEntry = null;
      let nextAirtimeLog = [];
      const patched = await applyTournamentSettingsPatch(getSupabase(), {
        tournamentId,
        venueId: tournament.venue_id,
        computePatch: (fresh) => {
          const prevLog = Array.isArray(fresh.wave6_sponsor_airtime) ? fresh.wave6_sponsor_airtime : [];
          const slides = Array.isArray(req.body?.slides)
            ? req.body.slides
            : (Array.isArray(fresh.wave6_sponsor_slides) ? fresh.wave6_sponsor_slides : []);
          const selected = (req.body?.slide_id || req.body?.sponsor_name)
            ? {
                slide_id: String(req.body.slide_id || `sponsor-${prevLog.length + 1}`).slice(0, 80),
                sponsor_name: String(req.body.sponsor_name || 'Club Partner').trim().slice(0, 120),
                seconds_displayed: slotSeconds,
                impressions: Math.max(1, Math.floor(Number(req.body.impressions) || 1)),
              }
            : (selectBreakSponsorSlideAndLogAirtime({
                slides,
                isBreak: true,
                rotationIndex: Number(req.body?.rotation_index ?? prevLog.length) || 0,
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
      let bagsInput = Array.isArray(req.body?.bags) && req.body.bags.length > 0 ? req.body.bags : null;
      if (!bagsInput) {
        const hasSingleBag = Boolean(
          (typeof req.body?.bag_id === 'string' && req.body.bag_id.trim())
          || (typeof req.body?.player_name === 'string' && req.body.player_name.trim())
        );
        if (!hasSingleBag) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Non-Empty Bags Array Or Single-Bag Payload (bag_id / player_name) Required' },
          });
        }
        bagsInput = [{
          bag_id: String(req.body?.bag_id || `bag_${nowMs}`).trim(),
          player_id: req.body?.player_id || null,
          player_name: String(req.body?.player_name || 'Player').trim(),
          flight_label: String(req.body?.flight_label || 'Day 1').trim(),
          chip_count: Math.max(0, Number(req.body?.chip_count) || 0),
        }];
      }
      const evaluation = evaluateBestStackForwardForfeiture({
        bags: bagsInput,
        minCashBonusDollars: req.body?.min_cash_bonus_dollars ?? req.body?.minCashBonusDollars ?? req.body?.min_cash_bonus ?? 0,
      });
      const forfeitureRecord = {
        id: String(req.body?.forfeiture_id || `bsf_${nowMs}_${Math.random().toString(36).slice(2, 7)}`).slice(0, 64),
        recorded_at: new Date(nowMs).toISOString(),
        recorded_by: staff?.id || null,
        ...evaluation,
      };
      let nextForfeitures = [];
      const patched = await applyTournamentSettingsPatch(getSupabase(), {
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

    // Wave 7 staff-gated actions: ingest_rfid_snapshot, dispatch_lifecycle_cadence, record_comp_accrual
    if (action === 'ingest_rfid_snapshot') {
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const normalized = normalizeRfidFeatureTableSnapshot({
        source: req.body?.source,
        tableNumber: req.body?.table_number ?? req.body?.tableNumber,
        handNumber: req.body?.hand_number ?? req.body?.handNumber,
        potSize: req.body?.pot_size ?? req.body?.potSize,
        totalChipsExpected: req.body?.total_chips_expected ?? req.body?.totalChipsExpected ?? tournament.total_chips_in_play,
        boardCards: req.body?.board_cards ?? req.body?.boardCards,
        seats: req.body?.seats,
      });
      const rfidRecord = {
        ...normalized,
        ingested_at: nowIso,
        ingested_by: staff?.id || null,
      };
      let nextBreakChips = [];
      const patched = await applyTournamentSettingsPatch(getSupabase(), {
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

    if (action === 'dispatch_lifecycle_cadence') {
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const plan = buildTournamentLifecycleCadencePlan({
        tournamentName: req.body?.tournament_name || tournament.name || 'Tournament',
        stageId: req.body?.stage_id ?? req.body?.stageId,
        localHour: req.body?.local_hour ?? req.body?.localHour,
        quietHoursStart: req.body?.quiet_hours_start ?? req.body?.quietHoursStart,
        quietHoursEnd: req.body?.quiet_hours_end ?? req.body?.quietHoursEnd,
        recipients: req.body?.recipients,
      });
      const cadenceRecord = {
        id: String(req.body?.cadence_id || `cad_${nowMs}_${Math.random().toString(36).slice(2, 7)}`).slice(0, 64),
        recorded_at: nowIso,
        recorded_by: staff?.id || null,
        ...plan,
      };
      let nextHistory = [];
      const patched = await applyTournamentSettingsPatch(getSupabase(), {
        tournamentId,
        venueId: tournament.venue_id,
        computePatch: (fresh) => {
          const prev = Array.isArray(fresh.wave7_lifecycle_cadence) ? fresh.wave7_lifecycle_cadence : [];
          nextHistory = [...prev.filter((r) => !r || String(r.id) !== String(cadenceRecord.id)), cadenceRecord].slice(-100);
          return { wave7_lifecycle_cadence: nextHistory };
        },
      });
      if (patched.notFound) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
      if (patched.conflict) return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' } });
      if (patched.error) return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Persist Lifecycle Cadence Plan' } });

      return res.status(200).json({
        success: true,
        data: {
          cadence_plan: cadenceRecord,
          lifecycle_cadence_history: nextHistory,
        },
      });
    }

    if (action === 'record_comp_accrual') {
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const accrual = computeTournamentCompAccrual({
        buyinAmount: req.body?.buyin_amount ?? req.body?.buyinAmount ?? tournament.buyin_amount,
        houseFee: req.body?.house_fee ?? req.body?.houseFee ?? tournament.buyin_fee,
        compPctOfFee: req.body?.comp_pct_of_fee ?? req.body?.compPctOfFee,
        earlyBirdCheckedIn: req.body?.early_bird_checked_in ?? req.body?.earlyBirdCheckedIn,
        earlyBirdCompDollars: req.body?.early_bird_comp_dollars ?? req.body?.earlyBirdCompDollars,
        finishedItm: req.body?.finished_itm ?? req.body?.finishedItm,
        itmBonusTierPoints: req.body?.itm_bonus_tier_points ?? req.body?.itmBonusTierPoints,
        tierPointsPerDollar: req.body?.tier_points_per_dollar ?? req.body?.tierPointsPerDollar,
      });
      const accrualRecord = {
        id: String(req.body?.accrual_id || `comp_${nowMs}_${Math.random().toString(36).slice(2, 7)}`).slice(0, 64),
        player_id: req.body?.player_id ? String(req.body.player_id) : null,
        player_name: String(req.body?.player_name || 'Player').trim().slice(0, 120),
        recorded_at: nowIso,
        recorded_by: staff?.id || null,
        ...accrual,
      };
      let nextAccruals = [];
      const patched = await applyTournamentSettingsPatch(getSupabase(), {
        tournamentId,
        venueId: tournament.venue_id,
        computePatch: (fresh) => {
          const prev = Array.isArray(fresh.wave7_comp_accruals) ? fresh.wave7_comp_accruals : [];
          nextAccruals = [...prev.filter((r) => !r || String(r.id) !== String(accrualRecord.id)), accrualRecord].slice(-500);
          return { wave7_comp_accruals: nextAccruals };
        },
      });
      if (patched.notFound) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
      if (patched.conflict) return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' } });
      if (patched.error) return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Record Tournament Comp Accrual' } });

      return res.status(200).json({
        success: true,
        data: {
          comp_accrual: accrualRecord,
          comp_accruals_count: nextAccruals.length,
        },
      });
    }

    // Wave 8 staff/director-gated actions persisted atomically in tournament.settings.wave8_state
    if (action === 'redraw_tables') {
      const nowIso = new Date().toISOString();
      let players = Array.isArray(req.body?.players) ? req.body.players : [];
      if (players.length === 0) {
        const { data: activeSeated, error: seatedErr } = await getSupabase()
          .from('commander_tournament_entries')
          .select('id, player_name, current_chips, table_number, seat_number, status')
          .eq('tournament_id', tournamentId)
          .in('status', ['seated', 'active'])
          .limit(1000);
        if (seatedErr) {
          return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Load Active Players For Redraw' } });
        }
        players = (activeSeated || []).map((e) => ({
          entry_id: e.id,
          id: e.id,
          player_name: e.player_name || 'Player',
          current_chips: Number(e.current_chips) || 0,
          table_number: e.table_number ?? 0,
          seat_number: e.seat_number ?? 0,
        }));
      }
      if (players.length === 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'No Active Players Available To Redraw' },
        });
      }
      const tables = Array.isArray(req.body?.tables) ? req.body.tables : [];
      const redraw = generateCryptographicTableRedraw(players, tables, {
        table_max: req.body?.table_max ?? settings.table_max ?? 9,
        seed: req.body?.seed || `redraw-${tournamentId}-${Date.now()}`,
      });
      const redrawRecord = {
        ...redraw,
        published_at: nowIso,
        published_by: staff?.id || null,
      };
      const patched = await applyTournamentSettingsPatch(getSupabase(), {
        tournamentId,
        venueId: tournament.venue_id,
        computePatch: (fresh) => {
          const prevW8 = (fresh.wave8_state && typeof fresh.wave8_state === 'object' && !Array.isArray(fresh.wave8_state))
            ? fresh.wave8_state
            : {};
          return {
            wave8_state: {
              ...prevW8,
              last_redraw: redrawRecord,
            },
          };
        },
      });
      if (patched.notFound) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
      if (patched.conflict) return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' } });
      if (patched.error) return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Persist Table Redraw' } });

      // Apply the new table_number / seat_number assignments to commander_tournament_entries
      const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      const dbAssignments = (redraw.assignments || []).filter((a) => a?.entry_id && uuidRe.test(String(a.entry_id)));
      let seatsUpdated = 0;
      if (dbAssignments.length > 0) {
        const entryIds = dbAssignments.map((a) => String(a.entry_id));
        const { error: clearErr } = await getSupabase()
          .from('commander_tournament_entries')
          .update({ table_number: null, seat_number: null })
          .eq('tournament_id', tournamentId)
          .in('id', entryIds);
        if (clearErr) {
          console.warn('[clock.js] redraw_tables seat clear warning:', clearErr.message || clearErr);
        }
        for (const a of dbAssignments) {
          const { error: seatUpdErr } = await getSupabase()
            .from('commander_tournament_entries')
            .update({ table_number: a.new_table, seat_number: a.new_seat })
            .eq('id', a.entry_id)
            .eq('tournament_id', tournamentId);
          if (seatUpdErr) {
            console.warn('[clock.js] redraw_tables entry seat update warning:', a.entry_id, seatUpdErr.message || seatUpdErr);
          } else {
            seatsUpdated += 1;
          }
        }
      }

      broadcastTableSync({
        venueId: tournament.venue_id,
        tournamentId,
        tableNumber: null,
        reason: 'wave8_redraw_tables',
      });

      return res.status(200).json({
        success: true,
        data: {
          last_redraw: redrawRecord,
          seats_updated: seatsUpdated,
        },
      });
    }

    if (action === 'mystery_bounty_reveal') {
      const nowIso = new Date().toISOString();
      const revealInput = req.body?.reveal && typeof req.body.reveal === 'object'
        ? { ...req.body.reveal, revealed_at: req.body.reveal.revealed_at || nowIso }
        : {
            player_name: req.body?.player_name || 'Winner',
            amount: req.body?.amount,
            revealed_at: nowIso,
          };
      const revealAmount = Math.max(0, Math.round(Number(revealInput.amount) || 0));
      let podium = null;
      const patched = await applyTournamentSettingsPatch(getSupabase(), {
        tournamentId,
        venueId: tournament.venue_id,
        computePatch: (fresh) => {
          const prevW8 = (fresh.wave8_state && typeof fresh.wave8_state === 'object' && !Array.isArray(fresh.wave8_state))
            ? fresh.wave8_state
            : {};
          const sourceEnvelopes = Array.isArray(req.body?.envelopes)
            ? req.body.envelopes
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
      const tablePlayers = Number(req.body?.table_players ?? settings.table_max) || 9;
      let evaluated = null;
      let nextPenalties = [];
      const patched = await applyTournamentSettingsPatch(getSupabase(), {
        tournamentId,
        venueId: tournament.venue_id,
        computePatch: (fresh) => {
          const prevW8 = (fresh.wave8_state && typeof fresh.wave8_state === 'object' && !Array.isArray(fresh.wave8_state))
            ? fresh.wave8_state
            : {};
          const prevList = Array.isArray(prevW8.tda_penalties) ? [...prevW8.tda_penalties] : [];
          const op = String(req.body?.operation || req.body?.mode || 'append').toLowerCase();
          const targetPenaltyId = req.body?.penalty_id ? String(req.body.penalty_id) : '';
          if ((op === 'decrement' || op === 'serve_hand') && targetPenaltyId) {
            const delta = Math.max(1, Math.round(Number(req.body?.hands_served ?? 1) || 1));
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
              id: String(req.body?.id || req.body?.penalty_id || `pen_${nowMs}_${Math.random().toString(36).slice(2, 7)}`).slice(0, 64),
              player_id: req.body?.player_id ? String(req.body.player_id) : '',
              entry_id: req.body?.entry_id ? String(req.body.entry_id) : '',
              player_name: String(req.body?.player_name || 'Player').trim().slice(0, 120),
              table_number: Number(req.body?.table_number) || 0,
              seat_number: Number(req.body?.seat_number) || 0,
              penalty_type: String(req.body?.penalty_type || 'warning').toLowerCase(),
              orbits: Number(req.body?.orbits) || 0,
              missed_hands_total: Number(req.body?.missed_hands_total) || 0,
              missed_hands_served: Number(req.body?.missed_hands_served) || 0,
              ruling_code: String(req.body?.ruling_code || 'TDA-71').trim().slice(0, 32),
              reason: String(req.body?.reason || 'Floor Ruling').trim().slice(0, 300),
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
        tableNumber: req.body?.table_number != null ? Number(req.body.table_number) || null : null,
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
      const mediaEntry = buildLiveMediaUpdateEntry(req.body?.update || req.body || {}, {
        reporter_name: req.body?.reporter_name || staff?.display_name || staff?.name || 'Media Desk',
        now_iso: nowIso,
      });
      let nextMedia = [];
      const patched = await applyTournamentSettingsPatch(getSupabase(), {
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
          media_update: mediaEntry,
          media_updates: nextMedia,
        },
      });
    }

    if (action === 'enroll_satellite_winner') {
      const nowIso = new Date().toISOString();
      const winners = Array.isArray(req.body?.winners)
        ? req.body.winners
        : (req.body?.winner ? [req.body.winner] : []);
      const existingTargetEntries = Array.isArray(req.body?.existing_target_entries) ? req.body.existing_target_entries : [];
      const bridgeResult = evaluateSatelliteSeatBridge(winners, existingTargetEntries, {
        target_tournament_id: req.body?.target_tournament_id || '',
        seat_value: req.body?.seat_value ?? tournament.buyin_amount ?? 1100,
        multi_seat_policy: req.body?.multi_seat_policy || 'tournament_credit',
      });
      const logEntry = {
        ...bridgeResult,
        recorded_at: nowIso,
        recorded_by: staff?.id || null,
      };
      let nextBridgeLog = [];
      const patched = await applyTournamentSettingsPatch(getSupabase(), {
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

    if (action === 'update_last_longer') {
      const nowIso = new Date().toISOString();
      const rawPromo = req.body?.promo && typeof req.body.promo === 'object' ? req.body.promo : (req.body || {});
      const resolvedPromoName = String(rawPromo.name || rawPromo.promo_name || 'Club Last Longer').trim();
      const promoInput = {
        ...rawPromo,
        name: resolvedPromoName,
        promo_name: resolvedPromoName,
      };
      let entriesInput = Array.isArray(req.body?.entries) ? req.body.entries : null;
      if (!entriesInput) {
        const { data: liveEntries, error: liveEntriesErr } = await getSupabase()
          .from('commander_tournament_entries')
          .select('id, player_name, status, current_chips, metadata')
          .eq('tournament_id', tournamentId)
          .neq('status', 'cancelled')
          .limit(1000);
        if (liveEntriesErr) {
          return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Load Entries For Last Longer' } });
        }
        entriesInput = (liveEntries || []).map((e) => ({
          id: e.id,
          entry_id: e.id,
          player_name: e.player_name || 'Player',
          status: e.status,
          current_chips: Number(e.current_chips) || 0,
          last_longer_enrolled: Boolean(e?.metadata?.last_longer_enrolled),
        }));
      }
      const evaluated = evaluateLastLongerSidePromo(promoInput, entriesInput);
      const lastLongerRecord = {
        ...evaluated,
        updated_at: nowIso,
        updated_by: staff?.id || null,
      };
      const patched = await applyTournamentSettingsPatch(getSupabase(), {
        tournamentId,
        venueId: tournament.venue_id,
        computePatch: (fresh) => {
          const prevW8 = (fresh.wave8_state && typeof fresh.wave8_state === 'object' && !Array.isArray(fresh.wave8_state))
            ? fresh.wave8_state
            : {};
          return {
            wave8_state: {
              ...prevW8,
              last_longer_promo: {
                name: resolvedPromoName,
                promo_name: resolvedPromoName,
                prize_amount: Number(promoInput.prize_amount) || 0,
                enrolled_entry_ids: Array.isArray(promoInput.enrolled_entry_ids) ? promoInput.enrolled_entry_ids : [],
              },
              last_longer: lastLongerRecord,
            },
          };
        },
      });
      if (patched.notFound) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
      if (patched.conflict) return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' } });
      if (patched.error) return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Persist Last Longer State' } });

      return res.status(200).json({
        success: true,
        data: {
          last_longer: lastLongerRecord,
        },
      });
    }

    if (action === 'reconcile_outage_clock') {
      const nowMs = Number(req.body?.now_ms) || Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const structure = parseBlindStructure(tournament.blind_structure);
      const snapshotInput = {
        ...(req.body?.snapshot && typeof req.body.snapshot === 'object' ? req.body.snapshot : {}),
        captured_at_ms: Number(req.body?.snapshot?.captured_at_ms ?? req.body?.captured_at_ms) || nowMs,
        server_offset_ms: Number(req.body?.snapshot?.server_offset_ms ?? req.body?.server_offset_ms) || 0,
        status: req.body?.snapshot?.status ?? req.body?.status ?? (clockState?.isRunning ? 'running' : 'paused'),
        current_level: req.body?.snapshot?.current_level ?? req.body?.current_level ?? (Number(tournament.current_level) + 1),
        time_remaining_seconds: req.body?.snapshot?.time_remaining_seconds ?? req.body?.time_remaining_seconds ?? 0,
        blind_structure: Array.isArray(req.body?.snapshot?.blind_structure)
          ? req.body.snapshot.blind_structure
          : structure.map((b) => ({ duration_minutes: Number(b?.duration ?? b?.duration_minutes) || 20 })),
      };
      const reconciled = computeOfflineClockContinuity(snapshotInput, nowMs);
      const reconcileRecord = {
        ...reconciled,
        captured_at_ms: snapshotInput.captured_at_ms,
        server_offset_ms: snapshotInput.server_offset_ms,
        reconciled_at: nowIso,
        reconciled_by: staff?.id || null,
      };
      const shouldApplyReconciledClock = Boolean(
        reconciled.needs_reconcile
        && Number.isInteger(reconciled.current_level)
        && reconciled.current_level >= 1
        && Number.isFinite(reconciled.time_remaining_seconds)
        && reconciled.time_remaining_seconds >= 0
      );
      let reconciledLevelIndex = null;
      let reconciledClockState = null;
      if (shouldApplyReconciledClock) {
        reconciledLevelIndex = structure.length > 0
          ? Math.min(structure.length - 1, Math.max(0, reconciled.current_level - 1))
          : Math.max(0, reconciled.current_level - 1);
        const targetRow = structure[reconciledLevelIndex] || null;
        const targetDurationMs = Math.max(60000, (Number(targetRow?.duration ?? targetRow?.duration_minutes) || 20) * 60 * 1000);
        const targetRemMs = Math.min(targetDurationMs, Math.max(0, Math.round(reconciled.time_remaining_seconds) * 1000));
        const reconciledRunning = reconciled.status === 'running' || isCurrentlyRunning;
        reconciledClockState = {
          ...clockState,
          isRunning: reconciledRunning,
          levelStartedAt: new Date(nowMs - targetDurationMs + targetRemMs).toISOString(),
          pausedAt: reconciledRunning ? null : nowIso,
          pausedDuration: 0,
        };
      }
      let nextLog = [];
      const patched = await applyTournamentSettingsPatch(getSupabase(), {
        tournamentId,
        venueId: tournament.venue_id,
        computePatch: (fresh) => {
          const prevW8 = (fresh.wave8_state && typeof fresh.wave8_state === 'object' && !Array.isArray(fresh.wave8_state))
            ? fresh.wave8_state
            : {};
          const prevLog = Array.isArray(prevW8.outage_reconcile_log) ? prevW8.outage_reconcile_log : [];
          nextLog = [reconcileRecord, ...prevLog].slice(0, 50);
          return {
            ...(reconciledClockState ? { clock_state: reconciledClockState } : {}),
            wave8_state: {
              ...prevW8,
              offline_clock_snapshot: reconcileRecord,
              outage_reconcile_log: nextLog,
            },
          };
        },
      });
      if (patched.notFound) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
      if (patched.conflict) return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' } });
      if (patched.error) return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Persist Outage Clock Reconciliation' } });

      if (shouldApplyReconciledClock && reconciledLevelIndex !== null) {
        const { error: lvlErr } = await getSupabase()
          .from('commander_tournaments')
          .update({ current_level: reconciledLevelIndex, updated_at: nowIso })
          .eq('id', tournamentId)
          .eq('venue_id', tournament.venue_id);
        if (lvlErr) {
          console.warn('[clock.js] reconcile_outage_clock current_level update warning:', lvlErr.message || lvlErr);
        }
        broadcastTableSync({
          venueId: tournament.venue_id,
          tournamentId,
          tableNumber: null,
          reason: 'wave8_outage_clock_reconciled',
        });
      }

      return res.status(200).json({
        success: true,
        data: {
          offline_clock_snapshot: reconcileRecord,
          outage_reconcile_log: nextLog,
          ...(reconciledClockState ? { clock: reconciledClockState, current_level: reconciledLevelIndex } : {}),
        },
      });
    }

    if (action === 'alternates_queue_action') {
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const subAction = String(req.body?.queue_action || req.body?.operation || 'add').toLowerCase();
      const calloutWindowSeconds = Number(req.body?.callout_window_seconds) || 300;
      const openSeats = Math.max(0, Number(req.body?.open_seats ?? settings.wave5_open_seats ?? 0) || 0);
      let evaluatedQueue = null;
      const patched = await applyTournamentSettingsPatch(getSupabase(), {
        tournamentId,
        venueId: tournament.venue_id,
        computePatch: (fresh) => {
          const prevW8 = (fresh.wave8_state && typeof fresh.wave8_state === 'object' && !Array.isArray(fresh.wave8_state))
            ? fresh.wave8_state
            : {};
          let list = Array.isArray(prevW8.alternates) ? [...prevW8.alternates] : [];
          const altId = req.body?.alternate_id ? String(req.body.alternate_id) : '';
          if (subAction === 'add') {
            const newAlt = {
              id: String(req.body?.id || altId || `alt_${nowMs}_${Math.random().toString(36).slice(2, 6)}`).slice(0, 64),
              player_name: String(req.body?.player_name || 'Alternate').trim().slice(0, 120),
              phone: String(req.body?.phone || '').trim().slice(0, 32),
              status: 'waiting',
              added_at: nowIso,
            };
            list = [...list.filter((a) => a && String(a.id) !== newAlt.id), newAlt].slice(-250);
          } else if (subAction === 'call' && altId) {
            list = list.map((a) => (a && String(a.id) === altId ? { ...a, status: 'called', called_at: nowIso } : a));
          } else if (subAction === 'seat' && altId) {
            list = list.map((a) => (a && String(a.id) === altId ? { ...a, status: 'seated', seated_at: nowIso } : a));
          } else if (subAction === 'expire' && altId) {
            list = list.map((a) => (a && String(a.id) === altId ? { ...a, status: 'expired_no_show', expired_at: nowIso } : a));
          }
          evaluatedQueue = evaluateAlternatesQueue(list, {
            now_ms: nowMs,
            callout_window_seconds: calloutWindowSeconds,
            open_seats: openSeats,
          });
          return {
            wave8_state: {
              ...prevW8,
              callout_window_seconds: calloutWindowSeconds,
              alternates: list,
            },
          };
        },
      });
      if (patched.notFound) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
      if (patched.conflict) return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' } });
      if (patched.error) return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Update Alternates Queue' } });

      return res.status(200).json({
        success: true,
        data: {
          alternates_queue: evaluatedQueue,
        },
      });
    }

    if (action === 'emit_webhook') {
      const nowIso = new Date().toISOString();
      const rawEvent = String(req.body?.event_type || req.body?.event || 'level_changed');
      const eventType = TOURNAMENT_WEBHOOK_EVENTS.includes(rawEvent) ? rawEvent : 'level_changed';
      const signingSecret = process.env.COMMANDER_WEBHOOK_SECRET || 'commander-webhook-v1';
      const tournamentMeta = { id: tournament.id, name: tournament.name, venue_id: tournament.venue_id };
      const payloadObj = req.body?.payload && typeof req.body.payload === 'object' ? req.body.payload : {};
      const previewPayload = buildTournamentWebhookEvent(eventType, tournamentMeta, payloadObj, {
        timestamp: nowIso,
        signing_secret: signingSecret,
      });
      const hmacHex = crypto
        .createHmac('sha256', signingSecret)
        .update(`${nowIso}.${previewPayload.serialized}`)
        .digest('hex');
      const webhookPayload = buildTournamentWebhookEvent(
        eventType,
        tournamentMeta,
        payloadObj,
        {
          timestamp: nowIso,
          signing_secret: signingSecret,
          signature: `sha256=${hmacHex}`,
        }
      );
      const logRecord = {
        event: webhookPayload.event,
        timestamp: webhookPayload.timestamp,
        signature: webhookPayload.signature,
        headers: webhookPayload.headers,
        body: webhookPayload.body,
        emitted_by: staff?.id || null,
      };
      let nextWebhookLog = [];
      const patched = await applyTournamentSettingsPatch(getSupabase(), {
        tournamentId,
        venueId: tournament.venue_id,
        computePatch: (fresh) => {
          const prevW8 = (fresh.wave8_state && typeof fresh.wave8_state === 'object' && !Array.isArray(fresh.wave8_state))
            ? fresh.wave8_state
            : {};
          const prevLog = Array.isArray(prevW8.webhook_log) ? prevW8.webhook_log : [];
          nextWebhookLog = [logRecord, ...prevLog].slice(0, 100);
          return {
            wave8_state: {
              ...prevW8,
              webhook_log: nextWebhookLog,
            },
          };
        },
      });
      if (patched.notFound) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
      if (patched.conflict) return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' } });
      if (patched.error) return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Record Tournament Webhook Event' } });

      return res.status(200).json({
        success: true,
        data: {
          webhook_event: webhookPayload,
          webhook_log_count: nextWebhookLog.length,
        },
      });
    }

    if (action === 'save_fx_currency') {
      const nowIso = new Date().toISOString();
      const rawFrom = String(req.body?.currency || req.body?.from_currency || settings.currency || 'USD').toUpperCase();
      const fromCurrency = WAVE8_FX_CURRENCIES[rawFrom] ? rawFrom : 'USD';
      const rawTo = String(req.body?.target_currency || req.body?.to_currency || fromCurrency).toUpperCase();
      const toCurrency = WAVE8_FX_CURRENCIES[rawTo] ? rawTo : fromCurrency;
      const sampleAmount = Number(req.body?.amount ?? tournament.buyin_amount ?? 0) || 0;
      const fxFormatted = formatTournamentCurrencyAndFx(sampleAmount, fromCurrency, toCurrency, {
        fx_rate: Number(req.body?.fx_rate) || 0,
      });
      const fxRecord = {
        ...fxFormatted,
        updated_at: nowIso,
        updated_by: staff?.id || null,
      };
      const patched = await applyTournamentSettingsPatch(getSupabase(), {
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
      const queue = Array.isArray(req.body?.queue) ? req.body.queue : [];
      const reconciliation = reconcileOfflineMutationQueue(queue);
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const actorId = staff?.id || 'staff';
      const defaultTableSeats = Number(tournament.settings?.table_max) || 9;

      let executedCount = 0;
      let executedActions = [];

      const patched = await applyTournamentSettingsPatch(getSupabase(), {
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
            error: { code: 'VALIDATION_ERROR', message: 'Cannot Start A Completed Or Cancelled Tournament' }
          });
        }
        if (tournament.status === 'paused') {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Paused. Use Resume Instead.' }
          });
        }
        if (isCurrentlyRunning) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Already Running' }
          });
        }
        updates = {
          status: 'running',
          actual_start: new Date().toISOString(),
          current_level: 0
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
          // Cards are in the air: a stale break flag would leave BREAK burned
          // onto every display while the event runs.
          on_break: false,
          break_started_at: null,
          break_ends_at: null,
          break_minutes: null,
          pre_break_status: null
        };

        // --- Push Notification: Tournament Starting ---
        fireTournamentStartNotification(tournamentId, tournament.name).catch(err =>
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
            }
          });
        }
        if (!isCurrentlyRunning) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Running' }
          });
        }
        const now = new Date();
        const pauseEta = resolvePauseEtaInput(req.body, now.getTime());
        if (pauseEta.error) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: pauseEta.error }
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
          }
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
          // Remember 'final_table' / 'hand_for_hand' vs 'running' so resume never demotes state.
          pre_break_status: tournament.status
        };
        break;
      }

      case 'set_pause_reason': {
        if (tournament.status !== 'paused') {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Paused' }
          });
        }
        const pauseEta = resolvePauseEtaInput(req.body, Date.now());
        if (pauseEta.error) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: pauseEta.error }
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
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Paused' }
          });
        }
        const pauseEta = resolvePauseEtaInput(req.body, Date.now());
        if (pauseEta.error) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: pauseEta.error }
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
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Active' }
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
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Active' }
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
            error: { code: 'VALIDATION_ERROR', message: 'Final Hands Countdown Is Not Active' }
          });
        }
        const now = new Date();
        const fh = clockState.final_hands;
        const current = Number(fh.current) || 1;
        const total = Number(fh.total) || 5;
        let nextFinalHands;
        let nextReason;
        if (current < total) {
          nextFinalHands = {
            ...fh,
            current: current + 1,
          };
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
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Active' }
          });
        }
        clockState = {
          ...clockState,
          final_hands: null,
        };
        break;
      }

      case 'resume': {
        if (tournament.status !== 'paused') {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Paused' }
          });
        }
        const resumeNowMs = Date.now();
        const resumeNowIso = new Date(resumeNowMs).toISOString();
        const resumeTo = RUNNING_STATES.includes(clockState.pre_break_status)
          ? clockState.pre_break_status
          : 'running';
        const closedPause = closeOpenPauseHistory(clockState, resumeNowMs);
        const wasFinalLevelAutoPaused = clockState.final_level_completed_pause === true;
        updates = { status: resumeTo };
        clockState = {
          isRunning: true,
          // When resuming from a final-level-completed auto-pause, start a fresh
          // extended level timer so auto-advance does not immediately re-pause in a loop.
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
          // Resuming play ends any break. Without this the TD could press Play
          // and the displays kept showing BREAK for the rest of the level.
          on_break: false,
          break_started_at: null,
          break_ends_at: null,
          break_minutes: null,
          pre_break_status: null
        };
        break;
      }

      case 'next_level': {
        if (!ACTIVE_STATES.includes(tournament.status)) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Active' }
          });
        }
        // 2026-07-25 audit fix: optional optimistic-concurrency check so multiple
        // displays auto-advancing simultaneously cannot double-advance the level.
        const { from_level } = req.body || {};
        if (from_level !== undefined && from_level !== null &&
            Number(tournament.current_level || 0) !== Number(from_level)) {
          return res.status(409).json({
            success: false,
            error: { code: 'LEVEL_CONFLICT', message: 'Level Already Advanced By Another Client' }
          });
        }
        const blindStructure = parseBlindStructure(tournament.blind_structure);
        const prevLevelIdx = Number(tournament.current_level || 0);
        const nextLevel = prevLevelIdx + 1;

        let effectiveRules = {};
        if (isCurrentlyRunning) {
          let venueRules = {};
          try {
            const { data: vRow, error: vErr } = await getSupabase()
              .from('commander_venue_settings')
              .select('desk_customization')
              .eq('venue_id', tournament.venue_id)
              .maybeSingle();
            if (vErr) console.warn('[clock.js] Auto-pause settings lookup warning:', vErr.message || vErr);
            if (
              vRow?.desk_customization?.tc_config?.auto_pause_rules
              && typeof vRow.desk_customization.tc_config.auto_pause_rules === 'object'
              && !Array.isArray(vRow.desk_customization.tc_config.auto_pause_rules)
            ) {
              venueRules = vRow.desk_customization.tc_config.auto_pause_rules;
            }
          } catch { /* fallback to tournament settings */ }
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
                }
              ],
              pre_break_status: tournament.status,
              extended: true
            };
            break;
          }
          // At end of structure - extend the final level rather than hard-stopping.
          // Reset the level timer on the same (last) level so clock keeps running.
          updates = {}; // stay on current level
          clockState = {
            isRunning: isCurrentlyRunning,
            levelStartedAt: new Date().toISOString(),
            pausedAt: tournament.status === 'paused' ? new Date().toISOString() : null,
            pausedDuration: 0,
            extended: true // flag that we are in extension mode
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

        // The new level starts when the old one was due to end, not when the
        // advance happened to arrive. A screen or the server is always a few
        // seconds late, and those seconds used to be added to every level.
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
          pausedDuration: 0
        };
        break;
      }

      case 'prev_level':
      case 'previous_level': {
        if (!ACTIVE_STATES.includes(tournament.status)) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Active' }
          });
        }
        const currentLevelNow = tournament.current_level || 0;
        // At level 0 there is nowhere to go back to. This used to fall through
        // and rebuild clockState anyway, which restarted the CURRENT level's
        // timer: tapping "back" on Level 1 with 3 minutes left put 20:00 up on
        // every screen and the level ran its full length a second time.
        if (currentLevelNow <= 0) {
          return res.status(400).json({
            success: false,
            error: { code: 'AT_FIRST_LEVEL', message: 'Already On The First Level' }
          });
        }
        const prevLevel = currentLevelNow - 1;
        updates = { current_level: prevLevel };
        clockState = {
          isRunning: isCurrentlyRunning,
          levelStartedAt: new Date().toISOString(),
          pausedAt: tournament.status === 'paused' ? new Date().toISOString() : null,
          pausedDuration: 0
        };
        break;
      }

      case 'set_level': {
        if (!ACTIVE_STATES.includes(tournament.status)) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Active' }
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
              error: { code: 'VALIDATION_ERROR', message: 'Valid Level Index Required' }
            });
          }
          targetLevel = structureRows.length > 0
            ? Math.min(maxLevel, Math.max(0, parsedIdx))
            : Math.max(0, parsedIdx);
        } else {
          // Legacy { level } callers: keep strict bounds error behavior.
          if (typeof level !== 'number' || !Number.isInteger(level) || level < 0) {
            return res.status(400).json({
              success: false,
              error: { code: 'VALIDATION_ERROR', message: 'Valid Level Required' }
            });
          }
          if (structureRows.length > 0 && level > maxLevel) {
            return res.status(400).json({
              success: false,
              error: {
                code: 'LEVEL_OUT_OF_RANGE',
                message: `Level Must Be Between 0 And ${maxLevel.toLocaleString()}`
              }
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
          pausedDuration: 0
        };
        break;
      }

      case 'adjust_time': {
        if (!ACTIVE_STATES.includes(tournament.status)) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Active' }
          });
        }
        const rawDelta = Number(req.body?.delta_seconds);
        if (!Number.isFinite(rawDelta) || !Number.isInteger(rawDelta)) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Valid Delta Seconds Required' }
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
          pausedDuration: 0
        };
        break;
      }

      case 'set_time': {
        if (!ACTIVE_STATES.includes(tournament.status)) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Active' }
          });
        }
        const rawSeconds = Number(req.body?.seconds);
        if (!Number.isFinite(rawSeconds) || rawSeconds < 0) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Valid Seconds Required' }
          });
        }
        const targetSecs = Math.min(7200, Math.max(0, Math.round(rawSeconds)));
        const levelMs = levelDurationMs(tournament, clockState);
        const nowMs = Date.now();
        // levelRemaining = levelMs - (refMs - levelStartedAtMs - pausedDuration)
        // Solving for levelStartedAtMs with pausedDuration = 0:
        // levelStartedAtMs = refMs - levelMs + targetSecs * 1000
        const baseMs = levelMs > 0 ? levelMs : Math.max(targetSecs * 1000, 60000);
        const levelStartedAtMs = nowMs - baseMs + targetSecs * 1000;
        clockState = {
          ...clockState,
          isRunning: isCurrentlyRunning,
          levelStartedAt: new Date(levelStartedAtMs).toISOString(),
          pausedAt: tournament.status === 'paused' ? new Date(nowMs).toISOString() : null,
          pausedDuration: 0
        };
        break;
      }

      case 'add_time': {
        if (!ACTIVE_STATES.includes(tournament.status)) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Active' }
          });
        }
        // ADD time = move levelStartedAt LATER.
        //
        // remaining = levelDuration - (now - levelStartedAt - pausedDuration)
        //
        // so levelStartedAt and remaining move TOGETHER: pushing the start
        // later shrinks elapsed and grows what is left. This was inverted
        // until 2026-08-22 - it subtracted, and the comment asserted that an
        // earlier start meant "less elapsed", which is backwards. The TD's
        // "+1:00" button took a minute OFF the level on every screen in the
        // room, and the "-1:00" button added one.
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
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Active' }
          });
        }
        // REMOVE time = move levelStartedAt EARLIER (more elapsed, less left).
        // See add_time above: these two were transposed.
        //
        // Clamped so the start can never be pushed past "the level is already
        // over". Without the clamp, subtracting more than remains drives
        // elapsed beyond the level duration; remaining is floored at 0 by the
        // reader, but the overshoot is real and silently eats into the NEXT
        // level the moment the clock advances.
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
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Active' }
          });
        }
        const breakNow = new Date().toISOString();
        // B-30 (2026-12-07): Start Break used to only pause the clock, so the
        // displays showed a frozen level timer and nobody knew when play
        // resumed. A manual break now runs its own countdown (minutes from
        // the request, else the structure's break length, else 10) and the
        // clock resumes itself when it reaches zero.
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
            pre_break_status: tournament.status
          };
        } else {
          // Already paused: keep pausedAt and pre_break_status intact.
          clockState = {
            ...clockState,
            isRunning: false,
            estimated_resume_at: null,
            on_break: true,
            break_started_at: clockState.break_started_at || breakNow,
            break_minutes: breakMinutes,
            break_ends_at: breakEndsAt
          };
        }
        break;
      }

      case 'end_break': {
        if (!ACTIVE_STATES.includes(tournament.status)) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Active' }
          });
        }
        if (tournament.status === 'paused') {
          const endBreakNowMs = Date.now();
          const closedPause = closeOpenPauseHistory(clockState, endBreakNowMs);
          const resumeTo = RUNNING_STATES.includes(clockState.pre_break_status)
            ? clockState.pre_break_status
            : 'running';
          updates = { status: resumeTo };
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
            pre_break_status: null
          };
        } else {
          clockState = {
            ...clockState,
            estimated_resume_at: null,
            on_break: false,
            break_started_at: null,
            break_ends_at: null,
            break_minutes: null
          };
        }
        break;
      }

      case 'break': {
        if (!ACTIVE_STATES.includes(tournament.status)) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Active' }
          });
        }
        // Toggle on_break in the settings JSONB (same path all other clock state uses)
        // This keeps on_break + isRunning in one place so floor-view.js reads it correctly
        const isCurrentlyOnBreak = clockState?.on_break || false;
        const updatedBreakField = {
          ...clockState,
          estimated_resume_at: null,
          on_break: !isCurrentlyOnBreak,
          break_started_at: !isCurrentlyOnBreak ? new Date().toISOString() : null,
          break_ends_at: null,
          break_minutes: null
        };
        // Merge into clockState so it persists with the main settings write below
        clockState = updatedBreakField;
        // If starting break, pause the clock; if ending break, resume it.
        // The pre-break status is remembered so resuming returns to
        // 'final_table' rather than demoting the event to 'running'.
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
            pre_break_status: tournament.status
          };
        } else if (isCurrentlyOnBreak && tournament.status === 'paused') {
          const resumeNowMs = Date.now();
          const closedPause = closeOpenPauseHistory(clockState, resumeNowMs);
          const resumeTo = RUNNING_STATES.includes(clockState.pre_break_status)
            ? clockState.pre_break_status
            : 'running';
          updates = { status: resumeTo };
          clockState = {
            ...clockState,
            isRunning: true,
            pausedAt: null,
            pause_started_at: null,
            pause_reason: null,
            pause_history: closedPause.pause_history,
            total_paused_ms: closedPause.total_paused_ms,
            pausedDuration: (clockState.pausedDuration || 0) + (clockState.pausedAt ? resumeNowMs - new Date(clockState.pausedAt).getTime() : 0),
            pre_break_status: null
          };
        }
        break;
      }

      case 'final_table': {
        if (!ACTIVE_STATES.includes(tournament.status)) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Running' }
          });
        }
        const alreadyFinalTable = tournament.status === 'final_table' || clockState.final_table === true;
        const ftNow = new Date().toISOString();
        let autoPauseFt = req.body?.auto_pause === true;
        if (!autoPauseFt && tournament.status !== 'paused' && !alreadyFinalTable) {
          try {
            const { data: vRow, error: vErr } = await getSupabase()
              .from('commander_venue_settings')
              .select('desk_customization')
              .eq('venue_id', tournament.venue_id)
              .maybeSingle();
            if (vErr) console.warn('[clock.js] Auto-pause final-table settings lookup warning:', vErr.message || vErr);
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
              }
            ],
            pre_break_status: 'final_table'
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
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Not Active' }
          });
        }
        const structureRows = parseBlindStructure(tournament.blind_structure);
        const maxLevel = Math.max(0, structureRows.length - 1);
        let rollbackTarget = req.body?.target_level_index;
        if (rollbackTarget === undefined || rollbackTarget === null || rollbackTarget === '') {
          const evalRes = evaluateFinalTableStructureAdjustment({
            playersRemaining: Number(tournament.players_remaining) || 0,
            totalChipsInPlay: Number(tournament.total_chips_in_play) || 0,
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
            error: { code: 'VALIDATION_ERROR', message: 'Valid target_level_index Required For Final Table Rollback' }
          });
        }
        const rollbackNowIso = new Date().toISOString();
        updates = { current_level: parsedIdx };
        clockState = {
          isRunning: isCurrentlyRunning,
          levelStartedAt: rollbackNowIso,
          pausedAt: tournament.status === 'paused' ? rollbackNowIso : null,
          pausedDuration: 0
        };
        break;
      }

      case 'end': {
        if (!ACTIVE_STATES.includes(tournament.status)) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Cannot Be Ended' }
          });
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
          ended_at: new Date(endNowMs).toISOString()
        };
        // Preserve compact completed archive so post-event TD Reports retain full pause audit history.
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
          error: { code: 'VALIDATION_ERROR', message: 'Invalid Action' }
        });
    }

    // Carry forward the fields this route does not own (see CARRIED_CLOCK_FIELDS).
    // A branch above that sets one of them explicitly still wins, because the
    // rebuilt clockState is spread last.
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

    // Keep the comparison, commander_clock_write, and audit row together.
    // An outdated clock change must fail before updating the event.
    const { data: updatedRow, error: updateError } = await getSupabase()
      .rpc('commander_record_clock_correction', {
        p_tournament_id: tournamentId,
        p_clock_state: clockState,
        p_updates: updates,
        p_expected: {
          clock_state: settings.clock_state ?? null,
          status: tournament.status,
          current_level: tournament.current_level ?? null
        },
        p_actor_id: staff.id ?? null,
        p_actor_name: staff.display_name || staff.name || null,
        p_action: action
      });

    if (updateError?.code === '40001') {
      return res.status(409).json({
        success: false,
        error: { code: 'CLOCK_CONFLICT', message: 'Clock Changed On Another Device. Review The Current Clock Before Retrying.' }
      });
    }
    if (updateError) {
      console.warn('[clock.js] Update error:', JSON.stringify(updateError, null, 2));
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Update Clock State' }
      });
    }

    // Wave 2: Clock "End" completes the event. It gives its tables back and
    // counts toward the room's leagues (B-28), like an event played to a winner.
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

    // --- Push blinds to active tables if level changed ---
    if (updates.current_level !== undefined && updates.current_level !== tournament.current_level) {
      const blindStructure = parseBlindStructure(tournament.blind_structure);
      const newLevel = blindStructure[updates.current_level];
      if (newLevel) {
        const sb = newLevel.small_blind || 0;
        const bb = newLevel.big_blind || 0;
        const stakesStr = `${sb}/${bb}` + (newLevel.ante ? ` (${newLevel.ante}a)` : '');

        // Push the new blinds to all active tables for this tournament (Commander ecosystem)
        // 2026-08-20 audit fix: was `.neq('status', 'closed')`. commander_tables
        // has no 'closed' status (the CHECK allows available/in_use/reserved/
        // maintenance) so the predicate matched every row and only looked like
        // a guard. 'maintenance' is the real "table is out of play" state.
        // `status.is.null` is included because status is nullable and a bare
        // .neq skips nulls. Matches seat-draw.js and tournamentSeating.js.
        noteWrite(await getSupabase()
          .from('commander_tables')
          .update({
            stakes: stakesStr
          })
          .eq('tournament_id', tournamentId)
          .or('status.is.null,status.neq.maintenance'), 'tournaments/[id]/clock:commander_tables.update');

        // Push the new blinds to all active tables for this tournament (Club Arena legacy ecosystem)
        // NOTE: 'closed' IS a real status on the legacy `tables` table
        // (tables_status_check allows waiting/active/running/paused/closed), so
        // this predicate is deliberate and is NOT the same bug as the one above.
        // Do not "make it consistent" with the commander_tables filter.
        noteWrite(await getSupabase()
          .from('tables')
          .update({
            small_blind: sb,
            big_blind: bb,
            stakes: stakesStr
          })
          .eq('tournament_id', tournamentId)
          .neq('status', 'closed'), 'tournaments/[id]/clock:tables.update');

      }
    }



    // The RPC returns the updated row as jsonb, so no re-fetch round trip.
    const updated = updatedRow;

    // --- AUTO BREAK CHECK (runs only after level advances, post re-entry period) ---
    let autoBreakResult = null;
    if (
      (action === 'next_level' || action === 'set_level') &&
      updates.current_level !== undefined &&
      updated
    ) {
      // checkAndExecuteAutoBreak internally checks if re-entry period is over.
      // If it is and a table can break, it executes the break and returns receipt data.
      autoBreakResult = await checkAndExecuteAutoBreak(tournamentId, updated);
    }

    // Non-blocking social feed milestone auto-publish on final_table / end
    if ((action === 'final_table' || action === 'end') && updated?.venue_id) {
      try {
        await publishVenueSocialEvent(getSupabase(), {
          venueId: updated.venue_id,
          eventType: 'tournament_milestone',
          data: {
            tournament_id: tournamentId,
            tournament_name: updated.name || tournament.name || 'Tournament',
            milestone: action === 'end' ? 'completed' : 'final_table',
            prize_pool: Number(updated.actual_prizepool || tournament.actual_prizepool || tournament.guaranteed_pool || 0),
            players_remaining: Number(updated.players_remaining || tournament.players_remaining || 0),
          },
        });
      } catch (spErr) {
        console.warn('[clock.js] social auto-post warning:', spErr?.message || spErr);
      }
    }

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

    // Persist 30s Undo snapshot and Clock Audit Log entry on clock mutations and undo_last.
    let savedLastClockUndo = null;
    let savedClockAuditLog = null;
    if (UNDOABLE_CLOCK_ACTIONS.has(action) || action === 'undo_last') {
      const actorName = staff?.display_name || staff?.name || null;
      const rawClientPausedAt = req.body?.client_paused_at ?? null;
      const parsedClientMs = parseClientPausedAtMs(rawClientPausedAt);
      const skewMs = Number.isFinite(parsedClientMs) ? Math.round(postNowMs - parsedClientMs) : null;
      const auditReason = sanitizePauseReason(req.body?.pause_reason ?? req.body?.reason)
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
      savedLastClockUndo = nextUndoRecord;
      const prevAuditFallback = Array.isArray(settings.clock_audit_log) ? settings.clock_audit_log : [];
      savedClockAuditLog = [...prevAuditFallback, auditEntry].slice(-200);
      try {
        const metaPatched = await applyTournamentSettingsPatch(getSupabase(), {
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
    }

    return res.status(200).json({
      success: true,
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
        // Included when a table was automatically broken - frontend uses this to print receipts
        auto_break: autoBreakResult || undefined
      }
    });
  } catch (error) {
      try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[clock.js] Clock action exception:', error.message, error.stack);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Internal Server Error' }
    });
  }
}

// --- Push Notification: Mass notify all players that tournament is starting ---
async function fireTournamentStartNotification(tournamentId, tournamentName) {
  if (!isOneSignalConfigured()) return;

  let entries;
  try {
    ({ rows: entries } = await readAllPages(
      () => getSupabase()
        .from('commander_tournament_entries')
        .select('id, player_id')
        .eq('tournament_id', tournamentId)
        // Everyone still in the event. 'bagged' included: on a multi-day event the
        // players who need "the tournament is starting, take your seat" MOST are
        // the ones who bagged the night before.
        .in('status', LIVE_ENTRY_STATUSES),
      { maxRows: 50000 }
    ));
  } catch (entriesErr) {
    console.error('[clock] Start notification entries lookup error:', entriesErr.message || entriesErr);
    return;
  }

  const playerIds = (entries || []).map(e => e.player_id).filter(Boolean);
  if (playerIds.length === 0) return;

  await sendPushNotification({
    externalUserIds: playerIds,
    title: `${tournamentName || 'Tournament'} Starting Now`,
    message: 'The Tournament Is Starting! Please Take Your Seat.',
    url: `/hub/commander/tournament/${tournamentId}/my-status`,
    data: { type: 'tournament_starting', tournament_id: tournamentId }
  });
}
