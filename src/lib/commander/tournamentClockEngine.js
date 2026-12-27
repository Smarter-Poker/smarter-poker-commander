/**
 * Pure blind-level math, clock state serialization, pause-history accounting,
 * announcer config sanitization, and break / color-up calculations extracted
 * from `pages/api/tournaments/[id]/clock.js` (P2-04).
 */
import { sanitizePaSchedule } from './paScheduler';

export function parseBlindStructure(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string' && raw.length > 0) {
    try {
      const p = JSON.parse(raw);
      if (Array.isArray(p)) return p;
    } catch (_e) { /* not JSON */ }
  }
  return [];
}

export function displayLevelNumber(structure, index) {
  let n = 0;
  for (let i = 0; i <= index && i < structure.length; i++) {
    if (!structure[i]?.is_break) n++;
  }
  return n;
}

export function levelDurationMs(tournament, clockState) {
  const structure = parseBlindStructure(tournament?.blind_structure);
  const idx = Number(clockState?.currentLevel ?? tournament?.current_level ?? 0);
  const row = structure[idx];
  if (!row) return 0;
  const mins = Number(row.duration ?? row.duration_minutes ?? 0);
  return Number.isFinite(mins) && mins > 0 ? mins * 60 * 1000 : 0;
}

export function isBigBlindAnte(row) {
  if (!row || row.is_break) return false;
  const ante = Number(row.ante || 0);
  const bigBlind = Number(row.big_blind || 0);
  return ante > 0 && bigBlind > 0 && ante === bigBlind;
}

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
        minutes_until: i === startIdx ? 0 : Math.max(0, Math.ceil(secs / 60)),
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

export const CARRIED_CLOCK_FIELDS = Object.freeze([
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
]);

export function carryClockFields(sourceClockState, targetClockState = {}) {
  const src = sourceClockState && typeof sourceClockState === 'object' ? sourceClockState : {};
  const out = { ...targetClockState };
  for (const field of CARRIED_CLOCK_FIELDS) {
    if (src[field] !== undefined && out[field] === undefined) {
      out[field] = src[field];
    }
  }
  return out;
}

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

export const VALID_PA_CHIME_PRESETS = Object.freeze(['none', 'classic_chime', 'wsop_bell', 'soft_gong']);
export const VALID_PA_EQ_PRESETS = Object.freeze(['standard', 'crowded_room', 'large_hall']);
export const RESUMABLE_STATUSES = Object.freeze(['running', 'final_table']);

export const UNDOABLE_CLOCK_ACTIONS = new Set([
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
export const CLOCK_UNDO_TTL_MS = 30 * 1000;

export const EMPTY_ANNOUNCER_CONFIG = Object.freeze({
  defaultAnnouncerVoice: null,
  voiceRouting: Object.freeze({ byTournamentType: {}, byZone: {} }),
  customPaClips: [],
  paChimePreset: 'classic_chime',
  paEqPreset: 'standard',
  paSchedule: [],
  shotClockCouplePause: false,
});

export function sanitizeVenueAnnouncerConfig(tcConfig, deskCustomization = null) {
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

export function parseClientPausedAtMs(raw) {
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

export function resolvePauseEtaInput(body, nowMs) {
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

export const SERVER_ADVANCE_GRACE_MS = 10 * 1000;
export const ON_TIME_ADVANCE_WINDOW_MS = 5 * 60 * 1000;

export function nextLevelStartTime({ priorClockState, priorDurationMs, isRunning, nowMs }) {
  if (!isRunning || !priorClockState?.isRunning || !priorClockState.levelStartedAt) return nowMs;
  if (!(Number(priorDurationMs) > 0)) return nowMs;
  const startedMs = new Date(priorClockState.levelStartedAt).getTime();
  if (!Number.isFinite(startedMs)) return nowMs;
  const dueMs = startedMs + (Number(priorClockState.pausedDuration) || 0) + Number(priorDurationMs);
  const lateMs = nowMs - dueMs;
  return lateMs >= 0 && lateMs <= ON_TIME_ADVANCE_WINDOW_MS ? dueMs : nowMs;
}

export function serverAdvanceDue({ status, clockState, levelDurationMs: durMs, nowMs, graceMs = SERVER_ADVANCE_GRACE_MS }) {
  if (!['running', 'final_table'].includes(status)) return false;
  if (!clockState || !clockState.isRunning || !clockState.levelStartedAt) return false;
  if (!(Number(durMs) > 0)) return false;
  const startedMs = new Date(clockState.levelStartedAt).getTime();
  if (!Number.isFinite(startedMs)) return false;
  const elapsed = nowMs - startedMs - (Number(clockState.pausedDuration) || 0);
  return elapsed >= Number(durMs) + graceMs;
}

export function manualBreakMinutes(requested, tournament) {
  const asked = Math.floor(Number(requested));
  if (Number.isFinite(asked) && asked >= 1) return Math.min(120, asked);
  const structure = parseBlindStructure(tournament?.blind_structure);
  const row = structure.find((b) => b && (b.is_break || b.isBreak));
  const fromStructure = Math.floor(Number(row?.duration ?? row?.duration_minutes));
  if (Number.isFinite(fromStructure) && fromStructure >= 1) return Math.min(120, fromStructure);
  return 10;
}

export function breakSecondsLeft(clockState, nowMs = Date.now()) {
  if (!clockState?.on_break || !clockState.break_ends_at) return null;
  const ends = new Date(clockState.break_ends_at).getTime();
  if (!Number.isFinite(ends)) return null;
  return Math.max(0, Math.floor((ends - nowMs) / 1000));
}

export function breakEndDue(clockState, nowMs = Date.now(), graceMs = SERVER_ADVANCE_GRACE_MS) {
  if (!clockState?.on_break || !clockState.break_ends_at) return false;
  const ends = new Date(clockState.break_ends_at).getTime();
  return Number.isFinite(ends) && nowMs >= ends + graceMs;
}
