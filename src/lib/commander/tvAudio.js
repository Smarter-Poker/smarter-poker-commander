/**
 * Opt-In Per-TV Audio Chimes, Per-Chime Volume Profiles, Quiet Hours & Voice Callouts
 *
 * Uses Commander's singleton Web Audio synthesizer (zero external MP3 files for chimes,
 * handles browser autoplay restrictions gracefully without throwing), studio human
 * announcer voices (Gideon, Helena, Fraser, Mateo), validated custom venue audio clips,
 * automatic Primary Audio failover leader unmuting, and optional window.speechSynthesis
 * callouts when explicitly enabled in commander_table_displays.config.
 */
import { playToneSequence } from './soundEngine.js';
import { CHIME_PROFILE_EVENTS, sanitizeTvChimeProfiles } from './displayPrefs.js';
import { matchesTvZone } from './tvZones.js';
import { PA_PRIORITY, emitPaCaption, setPaDucking } from './paQueueArbiter.js';
import {
  getAnnouncementCaptionText,
  getSelectedAnnouncerVoice,
  isValidCustomPaClipUrl,
  matchAnnouncementClip,
  playAnnouncementClipDetailed,
  playCustomVenueAudioUrl,
  resolveEffectiveAnnouncerVoice,
} from './announcementVoices.js';
import {
  normalizePaChimePreset,
  normalizePaEqPreset,
  normalizePaVolume,
  playPreAnnouncementChime,
} from './paAudioEnhancer.js';

let pendingTvTtsTimer = null;
let tvTtsSeq = 0;

export { CHIME_PROFILE_EVENTS };

const TV_CHIME_NOTES = Object.freeze({
  high_hand: [
    { freq: 587.33, delay: 0, duration: 0.14, type: 'sine', gain: 0.14 },
    { freq: 880, delay: 0.12, duration: 0.22, type: 'sine', gain: 0.16 },
    { freq: 1174.66, delay: 0.26, duration: 0.3, type: 'sine', gain: 0.16 },
  ],
  bbj: [
    { freq: 987.77, delay: 0, duration: 0.14, type: 'triangle', gain: 0.16 },
    { freq: 1318.51, delay: 0.14, duration: 0.14, type: 'triangle', gain: 0.16 },
    { freq: 1567.98, delay: 0.28, duration: 0.32, type: 'triangle', gain: 0.18 },
  ],
  table_break: [
    { freq: 659.25, delay: 0, duration: 0.15, type: 'sine', gain: 0.14 },
    { freq: 523.25, delay: 0.16, duration: 0.22, type: 'sine', gain: 0.14 },
  ],
  emergency: [
    { freq: 1046.5, delay: 0, duration: 0.14, type: 'sawtooth', gain: 0.16 },
    { freq: 1396.91, delay: 0.16, duration: 0.14, type: 'sawtooth', gain: 0.18 },
    { freq: 1046.5, delay: 0.34, duration: 0.14, type: 'sawtooth', gain: 0.16 },
    { freq: 1396.91, delay: 0.5, duration: 0.26, type: 'sawtooth', gain: 0.2 },
  ],
  dealer_push: [
    { freq: 783.99, delay: 0, duration: 0.12, type: 'sine', gain: 0.13 },
    { freq: 1046.5, delay: 0.14, duration: 0.18, type: 'sine', gain: 0.14 },
  ],
  waitlist_call: [
    { freq: 523.25, delay: 0, duration: 0.12, type: 'sine', gain: 0.14 },
    { freq: 783.99, delay: 0.13, duration: 0.2, type: 'sine', gain: 0.16 },
  ],
  announcement: [
    { freq: 659.25, delay: 0, duration: 0.14, type: 'sine', gain: 0.14 },
    { freq: 880, delay: 0.14, duration: 0.2, type: 'sine', gain: 0.15 },
  ],
  seat_call: [
    { freq: 783.99, delay: 0, duration: 0.12, type: 'sine', gain: 0.14 },
    { freq: 987.77, delay: 0.12, duration: 0.18, type: 'sine', gain: 0.15 },
  ],
  must_move_call: [
    { freq: 659.25, delay: 0, duration: 0.12, type: 'sine', gain: 0.14 },
    { freq: 783.99, delay: 0.13, duration: 0.18, type: 'sine', gain: 0.15 },
  ],
  tournament_moment: [
    { freq: 587.33, delay: 0, duration: 0.14, type: 'triangle', gain: 0.15 },
    { freq: 880, delay: 0.15, duration: 0.24, type: 'triangle', gain: 0.16 },
  ],
});

function extractConfigObject(deviceConfig) {
  if (deviceConfig?.config && typeof deviceConfig.config === 'object') {
    return deviceConfig.config;
  }
  return deviceConfig && typeof deviceConfig === 'object' ? deviceConfig : {};
}

function parseHhMmMinutes(value) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(value || '').trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function localMinutesOfDay(nowDate, timeZone) {
  const d = nowDate instanceof Date ? nowDate : new Date(nowDate || Date.now());
  if (Number.isNaN(d.getTime())) return 0;
  if (timeZone && typeof Intl !== 'undefined' && typeof Intl.DateTimeFormat === 'function') {
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone,
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).formatToParts(d);
      const hr = Number(parts.find((p) => p.type === 'hour')?.value);
      const min = Number(parts.find((p) => p.type === 'minute')?.value);
      if (Number.isFinite(hr) && Number.isFinite(min)) return (hr % 24) * 60 + min;
    } catch { /* fall back to local Date hours */ }
  }
  return d.getHours() * 60 + d.getMinutes();
}

/**
 * True when `nowDate` falls within a configured quiet-hours window (handles
 * overnight windows like 22:00 to 08:00 cleanly).
 */
export function isWithinTvQuietHours(quietHours, nowDate = new Date(), timeZone = null) {
  if (!quietHours || quietHours.enabled !== true) return false;
  const startMin = parseHhMmMinutes(quietHours.start);
  const endMin = parseHhMmMinutes(quietHours.end);
  if (startMin === null || endMin === null || startMin === endMin) return false;
  const cur = localMinutesOfDay(nowDate, timeZone);
  if (startMin < endMin) {
    return cur >= startMin && cur < endMin;
  }
  return cur >= startMin || cur < endMin;
}

/** Extracts per-TV opt-in audio flags; both default to false. */
export function getTvAudioPrefs(deviceConfig) {
  const cfg = extractConfigObject(deviceConfig);
  return {
    audioChimes: cfg.audio_chimes === true,
    voiceCallouts: cfg.voice_callouts === true,
  };
}

/**
 * True when this TV is allowed to act as an active room PA speaker:
 * designated Primary Audio TV, elected Failover Primary Audio TV, or a room
 * without `primary_audio_only` lock.
 */
export function isTvActivePaSpeaker(deviceConfig) {
  const cfg = extractConfigObject(deviceConfig);
  return (
    cfg.primary_audio === true
    || deviceConfig?.failover_primary_audio === true
    || cfg.failover_primary_audio === true
    || cfg.primary_audio_only !== true
  );
}

/**
 * True when a room designated a Primary Audio TV and this TV is a muted secondary
 * screen (returns `false` when elected as `failover_primary_audio`).
 */
export function isTvSecondaryAudioMuted(deviceConfig) {
  const cfg = extractConfigObject(deviceConfig);
  if (
    cfg.primary_audio === true
    || deviceConfig?.failover_primary_audio === true
    || cfg.failover_primary_audio === true
  ) {
    return false;
  }
  return cfg.primary_audio_only === true;
}

function isUrlMuted() {
  if (typeof window === 'undefined') return false;
  try {
    const params = new URLSearchParams(window.location.search || '');
    const m = params.get('muted');
    return m === '1' || m === 'true';
  } catch {
    return false;
  }
}

/**
 * Resolve effective per-event chime enablement, volume (0..1), and quiet-hours
 * mute status for a TV device config.
 */
export function resolveTvChimeProfile(
  deviceConfig,
  eventType = 'announcement',
  { now = new Date(), timeZone = null } = {}
) {
  const cfg = extractConfigObject(deviceConfig);
  const masterChimes = cfg.audio_chimes === true;
  const rawKind = String(eventType || 'announcement').toLowerCase();
  const kind = rawKind === 'jackpot_hit'
    ? 'bbj'
    : (rawKind === 'high_hand_celebration' ? 'high_hand' : rawKind);
  const hasCustomProfile = Boolean(cfg.audio_profile && typeof cfg.audio_profile === 'object');
  const profile = sanitizeTvChimeProfiles(cfg.audio_profile);
  const perEvent = profile.chimes[kind] || null;
  const effectiveTimeZone = timeZone || deviceConfig?.time_zone || cfg.time_zone || null;
  const inQuiet = isWithinTvQuietHours(profile.quiet_hours, now, effectiveTimeZone);
  const quietMuted = inQuiet && (kind !== 'emergency' || profile.quiet_hours.mute_emergency === true);

  if (!masterChimes) {
    return { enabled: false, volume: perEvent ? perEvent.volume : 1, quietMuted };
  }
  if (!hasCustomProfile) {
    return { enabled: true, volume: 1, quietMuted: false };
  }
  const eventEnabled = perEvent ? perEvent.enabled : true;
  const volume = perEvent ? perEvent.volume : 1;
  return {
    enabled: Boolean(eventEnabled && !quietMuted && volume > 0),
    volume,
    quietMuted,
  };
}

/**
 * Play a synthesized Web Audio chime when enabled, scaling note gain by volume.
 * Safe under SSR, missing Web Audio API, or suspended autoplay policies.
 */
export function playTvChime(eventType = 'announcement', { enabled = false, volume = 1 } = {}) {
  if (!enabled) return false;
  if (typeof window === 'undefined') return false;
  const safeVol = Number.isFinite(Number(volume)) ? Math.max(0, Math.min(1, Number(volume))) : 1;
  if (safeVol <= 0) return false;
  const rawKind = String(eventType || 'announcement').toLowerCase();
  const mappedKind = rawKind === 'jackpot_hit'
    ? 'bbj'
    : (rawKind === 'high_hand_celebration' ? 'high_hand' : rawKind);
  const baseNotes = TV_CHIME_NOTES[mappedKind] || TV_CHIME_NOTES.announcement;
  const scaledNotes = safeVol === 1
    ? baseNotes
    : baseNotes.map((n) => ({
        ...n,
        gain: Math.max(0.005, Math.round((Number(n.gain ?? 0.14) * safeVol) * 1000) / 1000),
      }));
  try {
    return Boolean(playToneSequence(scaledNotes, { force: true }));
  } catch {
    return false;
  }
}

/**
 * Speak a short room callout via pre-recorded studio voice (when `clipKey` or
 * `preferClip: true` is provided) or window.speechSynthesis fallback.
 * Honors `delayMs` for both studio clips and TTS so chimes never collide.
 */
export function speakTvCallout(
  text,
  {
    enabled = false,
    rate = 0.98,
    pitch = 1.0,
    volume = 1,
    clipKey,
    voiceId,
    delayMs = 0,
    preferClip = false,
    bilingualEs = false,
    priority = PA_PRIORITY.CLOCK_LEVEL,
    eqPreset = 'standard',
    chimePreset = 'none',
    muted = false,
  } = {}
) {
  if (!enabled) return false;
  const clean = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim().slice(0, 220) : '';
  const matchedClip = clipKey
    ? matchAnnouncementClip(clipKey)
    : (preferClip ? matchAnnouncementClip(clean) : null);
  if (!clean && !matchedClip) return false;
  if (muted === true) {
    const captionText = clean || (matchedClip ? getAnnouncementCaptionText(matchedClip, voiceId) : '');
    if (captionText) {
      emitPaCaption({
        text: captionText,
        clipKey: matchedClip || null,
        voiceId: String(voiceId || '').trim().toLowerCase() || null,
        priority,
      });
    }
    return false;
  }
  if (typeof window === 'undefined') return false;
  const safeVolume = Number.isFinite(Number(volume)) ? Math.min(1, Math.max(0, Number(volume))) : 1;
  if (safeVolume <= 0) return false;
  const safeDelay = Number.isFinite(Number(delayMs)) && Number(delayMs) > 0
    ? Math.min(2000, Math.round(Number(delayMs)))
    : 0;
  const voiceHint = String(voiceId || '').trim().toLowerCase();

  const speakSynthNow = () => {
    if (!clean) return false;
    const synth = window.speechSynthesis;
    const UtteranceCtor = window.SpeechSynthesisUtterance;
    if (!synth || typeof synth.speak !== 'function' || typeof UtteranceCtor !== 'function') {
      return false;
    }
    try {
      if (typeof synth.cancel === 'function') synth.cancel();
      const utterance = new UtteranceCtor(clean);
      if (voiceHint === 'mateo') {
        utterance.lang = 'es-MX';
      }
      utterance.rate = Number.isFinite(Number(rate)) ? Math.min(1.4, Math.max(0.7, Number(rate))) : 0.98;
      utterance.pitch = Number.isFinite(Number(pitch)) ? Math.min(1.4, Math.max(0.7, Number(pitch))) : 1.0;
      utterance.volume = safeVolume;
      utterance.onend = () => { setPaDucking(false); };
      utterance.onerror = () => { setPaDucking(false); };
      synth.speak(utterance);
      setPaDucking(true);
      emitPaCaption({
        text: clean,
        clipKey: null,
        voiceId: voiceHint || null,
        priority,
      });
      return true;
    } catch {
      setPaDucking(false);
      return false;
    }
  };

  tvTtsSeq += 1;
  if (pendingTvTtsTimer) {
    clearTimeout(pendingTvTtsTimer);
    pendingTvTtsTimer = null;
  }

  if (matchedClip) {
    const result = playAnnouncementClipDetailed(matchedClip, {
      voiceId: voiceId || getSelectedAnnouncerVoice(),
      volume: safeVolume,
      delayMs: safeDelay,
      bilingualEs: bilingualEs === true,
      priority,
      eqPreset,
      chimePreset,
      muted: muted === true,
      onError: clean ? speakSynthNow : undefined,
    });
    if (result.suppressed) return false;
    if (result.played) return true;
  }

  if (safeDelay > 0) {
    const seq = tvTtsSeq;
    pendingTvTtsTimer = setTimeout(() => {
      pendingTvTtsTimer = null;
      if (seq !== tvTtsSeq) return;
      speakSynthNow();
    }, safeDelay);
    return true;
  }

  return speakSynthNow();
}

/**
 * Resolve effective TV voice PA policy honoring Primary Audio Leader Election
 * (`primary_audio_only` + `failover_primary_audio`), independent
 * `audio_profile.voice_volume`, and quiet-hours `mute_voice` override
 * (exempting emergency alerts when `mute_emergency` is false).
 */
export function resolveTvVoicePolicy(deviceConfig, { now = new Date(), timeZone = null, eventType = 'announcement' } = {}) {
  const cfg = extractConfigObject(deviceConfig);
  const paMuted = cfg.pa_muted === true;
  const secondaryMuted = isTvSecondaryAudioMuted(deviceConfig);
  const profile = sanitizeTvChimeProfiles(cfg.audio_profile);
  const effectiveTimeZone = timeZone || deviceConfig?.time_zone || cfg.time_zone || null;
  const inQuiet = isWithinTvQuietHours(profile.quiet_hours, now, effectiveTimeZone);
  const isEmergency = String(eventType || '').toLowerCase() === 'emergency';
  const quietMuted = inQuiet && (isEmergency
    ? profile.quiet_hours.mute_emergency === true
    : profile.quiet_hours.mute_voice !== false);
  const hasExplicitPaVolume = cfg.pa_volume !== undefined && cfg.pa_volume !== null && cfg.pa_volume !== '';
  const volume = hasExplicitPaVolume
    ? normalizePaVolume(cfg.pa_volume) / 100
    : (Number.isFinite(Number(profile.voice_volume))
        ? Math.max(0, Math.min(1, Number(profile.voice_volume)))
        : 1.0);
  const eqPreset = normalizePaEqPreset(cfg.pa_eq_preset);
  const chimePreset = normalizePaChimePreset(cfg.pa_chime_preset);
  return {
    allowed: !paMuted && !secondaryMuted && !quietMuted && volume > 0,
    volume,
    quietMuted,
    secondaryMuted,
    paMuted,
    eqPreset,
    chimePreset,
  };
}

/** Pure formatter for room TV voice callouts. */
export function buildTvCalloutText(eventType, details = {}) {
  const kind = String(eventType || '').toLowerCase();
  const d = details && typeof details === 'object' ? details : {};
  if (kind === 'emergency') {
    const headline = String(d.headline || d.title || 'Emergency Room Notice').trim();
    const msg = String(d.message || d.subtext || 'Please Follow Floor Staff Instructions.').trim();
    return `Emergency Alert: ${headline}. ${msg}`;
  }
  if (kind === 'high_hand') {
    const hand = String(d.hand || d.headline || 'New High Hand').trim();
    const tablePart = d.tableNumber ? ` at Table ${d.tableNumber}` : '';
    const rawPrize = d.prizeAmount !== undefined && d.prizeAmount !== null && d.prizeAmount !== ''
      ? d.prizeAmount
      : d.amount;
    const prizeText = rawPrize !== undefined && rawPrize !== null ? String(rawPrize).trim() : '';
    const prizeNum = Number(prizeText.replace(/[$,\s]/g, ''));
    const prizePart = Number.isFinite(prizeNum) && prizeNum > 0
      ? ` for $${prizeNum.toLocaleString('en-US')}`
      : (prizeText ? ` for ${prizeText}` : '');
    return `New High Hand Leader: ${hand}${tablePart}${prizePart}.`;
  }
  if (kind === 'bbj') {
    const rawAmt = d.amount !== undefined && d.amount !== null && d.amount !== ''
      ? d.amount
      : d.prizeAmount;
    const amountPart = rawAmt ? ` ${String(rawAmt).trim()}.` : '';
    return `Bad Beat Jackpot Alert.${amountPart} All Qualifying Tables Hold Action For Floor Verification.`;
  }
  if (kind === 'table_break') {
    const tbl = d.tableNumber ? `Table ${d.tableNumber}` : 'A Table';
    return `${tbl} Is Breaking Now. Please Follow Floor Seating Instructions.`;
  }
  if (kind === 'dealer_push') {
    const tablePart = d.tableNumber ? ` At Table ${d.tableNumber}` : '';
    return `Dealer Rotation Push Is Due${tablePart}.`;
  }
  if (kind === 'seat_call') {
    const who = String(d.playerName || d.player_name || 'Next Player').trim();
    const tbl = d.tableNumber ?? d.table_number;
    const game = String(d.gameLabel || d.game_label || '').trim();
    const tblPart = tbl ? ` To Table ${tbl}` : '';
    const gamePart = game ? ` For ${game}` : '';
    return `Now Calling ${who}${tblPart}${gamePart}.`;
  }
  if (kind === 'must_move_call') {
    const fromTbl = d.fromTable ?? d.from_table;
    const toTbl = d.toTable ?? d.to_table;
    const who = String(d.playerName || d.player_name || '').trim();
    const whoPart = who ? ` ${who},` : '';
    return `Must-Move:${whoPart} Table ${fromTbl || ''} To Table ${toTbl || ''}.`.replace(/\s+/g, ' ').trim();
  }
  if (kind === 'tournament_moment') {
    const head = String(d.headline || d.title || 'Tournament Update').trim();
    const msg = String(d.message || d.detail || '').trim();
    return msg ? `${head}. ${msg}` : `${head}.`;
  }
  if (kind === 'high_hand_celebration') {
    return buildTvCalloutText('high_hand', d);
  }
  if (kind === 'jackpot_hit') {
    return buildTvCalloutText('bbj', d);
  }
  if (kind === 'waitlist_call') {
    const player = String(d.playerName || 'Player').trim();
    const gamePart = d.gameLabel ? ` For ${String(d.gameLabel).trim()}` : '';
    const tablePart = d.tableNumber != null && d.tableNumber !== '' ? ` At Table ${d.tableNumber}` : '';
    return `Now Calling ${player}${gamePart}${tablePart}.`;
  }
  return String(d.headline || d.message || '').trim();
}

/**
 * Trigger opt-in TV chime and/or voice callout according to paired TV config,
 * honoring per-event chime profile enable/volume and quiet-hours mute.
 */
export function triggerTvAudioAlert(eventType, details, deviceConfig, { now = new Date(), timeZone = null } = {}) {
  if (isUrlMuted()) return { chimed: false, spoken: false };
  if (isTvSecondaryAudioMuted(deviceConfig)) return { chimed: false, spoken: false };
  const cfg = extractConfigObject(deviceConfig);
  const { voiceCallouts } = getTvAudioPrefs(deviceConfig);
  const effectiveTimeZone = timeZone || deviceConfig?.time_zone || cfg.time_zone || null;
  const chimeProfile = resolveTvChimeProfile(deviceConfig, eventType, { now, timeZone: effectiveTimeZone });
  const voicePolicy = resolveTvVoicePolicy(deviceConfig, { now, timeZone: effectiveTimeZone, eventType });
  const effectiveVoice = resolveEffectiveAnnouncerVoice({
    zoneVoice: cfg.zone_voice,
    voiceByZone: cfg.voice_by_zone,
    tvZone: cfg.zone || deviceConfig?.zone,
    presetVoice: details?.voiceId || details?.voice_id,
  });
  const priority = String(eventType || '').toLowerCase() === 'emergency'
    ? PA_PRIORITY.EMERGENCY
    : PA_PRIORITY.CLOCK_LEVEL;
  const calloutText = buildTvCalloutText(eventType, details);

  if (cfg.pa_muted === true) {
    if (calloutText) {
      emitPaCaption({
        text: calloutText,
        clipKey: details?.clipKey || details?.clip_key || null,
        voiceId: effectiveVoice,
        priority,
      });
    }
    return { chimed: false, spoken: false, muted: true };
  }

  const chimed = chimeProfile.enabled
    ? playTvChime(eventType, { enabled: true, volume: chimeProfile.volume })
    : false;
  const voiceAllowed = voiceCallouts && voicePolicy.allowed;
  const spoken = voiceAllowed
    ? speakTvCallout(calloutText, {
        enabled: true,
        volume: voicePolicy.volume,
        delayMs: chimed ? 350 : 0,
        clipKey: details?.clipKey || details?.clip_key || undefined,
        voiceId: effectiveVoice,
        preferClip: false,
        priority,
        eqPreset: voicePolicy.eqPreset,
        chimePreset: chimed ? 'none' : voicePolicy.chimePreset,
      })
    : false;
  return { chimed, spoken };
}

const MAX_CLAIMED_PA_IDS = 32;
const claimedPaCalloutIds = new Set();

/**
 * Play a zone-targeted Floor PA voice announcement at most once per callout ID.
 * Honors TV zone targeting, secondary-audio muting (with failover unmuting),
 * zone voice overrides, custom venue audio clip URLs, voice policy volume &
 * quiet hours, and ?muted=1.
 */
export function playZonePaCallout(
  payload,
  deviceConfig,
  { now = new Date(), timeZone = null, claimedIds = claimedPaCalloutIds } = {}
) {
  if (!payload || typeof payload !== 'object') return { played: false, reason: 'invalid' };
  const id = String(payload.id || '').trim();
  const message = typeof payload.message === 'string' ? payload.message.replace(/\s+/g, ' ').trim().slice(0, 180) : '';
  const explicitClip = typeof payload.clip_key === 'string' && payload.clip_key.trim() ? payload.clip_key.trim() : null;
  const rawCustomUrl = typeof payload.custom_clip_url === 'string' ? payload.custom_clip_url.trim() : '';
  const validCustomUrl = rawCustomUrl && isValidCustomPaClipUrl(rawCustomUrl) ? rawCustomUrl : null;
  if (!id || (!message && !explicitClip && !validCustomUrl)) {
    return { played: false, reason: rawCustomUrl && !validCustomUrl ? 'invalid_custom_clip_url' : 'missing_fields' };
  }
  if (payload.expires_at) {
    const expMs = new Date(payload.expires_at).getTime();
    const nowMs = now instanceof Date ? now.getTime() : Number(now) || Date.now();
    if (Number.isFinite(expMs) && expMs <= nowMs) return { played: false, reason: 'expired' };
  }
  if (!deviceConfig || typeof deviceConfig !== 'object') {
    return { played: false, chimed: false, spoken: false, reason: 'config_unloaded' };
  }
  const targetZone = String(payload.target_zone || '').trim();
  if (targetZone && !matchesTvZone(deviceConfig, targetZone)) {
    return { played: false, reason: 'zone_mismatch' };
  }
  if (isUrlMuted()) return { played: false, chimed: false, spoken: false, reason: 'url_muted' };
  if (isTvSecondaryAudioMuted(deviceConfig)) return { played: false, chimed: false, spoken: false, reason: 'secondary_muted' };
  if (claimedIds.has(id)) return { played: false, reason: 'duplicate' };
  if (claimedIds.size >= MAX_CLAIMED_PA_IDS) claimedIds.clear();
  claimedIds.add(id);

  const cfg = extractConfigObject(deviceConfig);
  const rawPriority = String(payload.priority || '').trim().toLowerCase();
  const paEventType = rawPriority === 'emergency' ? 'emergency' : 'announcement';
  const paPriority = rawPriority === 'emergency'
    ? PA_PRIORITY.EMERGENCY
    : rawPriority === 'critical'
      ? PA_PRIORITY.CLOCK_CRITICAL
      : PA_PRIORITY.CLOCK_LEVEL;

  const wantsChime = payload.chime !== false;
  const effectiveTimeZone = timeZone || deviceConfig?.time_zone || cfg.time_zone || null;
  const chimeProfile = resolveTvChimeProfile(deviceConfig, paEventType, { now, timeZone: effectiveTimeZone });
  const voicePolicy = resolveTvVoicePolicy(deviceConfig, { now, timeZone: effectiveTimeZone, eventType: paEventType });
  const { voiceCallouts } = getTvAudioPrefs(deviceConfig);
  const effectiveVoice = resolveEffectiveAnnouncerVoice({
    zoneVoice: cfg.zone_voice,
    voiceByZone: cfg.voice_by_zone,
    tvZone: cfg.zone || deviceConfig?.zone,
    presetVoice: payload.voice_id,
  });

  if (cfg.pa_muted === true) {
    const captionText = message
      || (explicitClip ? getAnnouncementCaptionText(explicitClip, effectiveVoice) : '')
      || (validCustomUrl ? 'Floor Announcement' : '');
    if (captionText) {
      emitPaCaption({
        text: captionText,
        clipKey: explicitClip || (validCustomUrl ? 'custom_clip' : null),
        voiceId: effectiveVoice,
        priority: paPriority,
      });
    }
    return { played: false, chimed: false, spoken: false, reason: 'pa_muted' };
  }

  const chimed = wantsChime && chimeProfile.enabled
    ? playTvChime(paEventType, { enabled: true, volume: chimeProfile.volume })
    : false;
  const voiceAllowed = voiceCallouts && voicePolicy.allowed;

  let spoken = false;
  if (voiceAllowed) {
    if (validCustomUrl) {
      const customResult = playCustomVenueAudioUrl(validCustomUrl, {
        volume: voicePolicy.volume,
        title: message || 'Floor Announcement',
        delayMs: chimed ? 350 : 0,
        priority: paPriority,
        eqPreset: voicePolicy.eqPreset,
        chimePreset: chimed ? 'none' : voicePolicy.chimePreset,
      });
      spoken = typeof customResult === 'object' && customResult !== null
        ? Boolean(customResult.played)
        : Boolean(customResult);
    } else {
      spoken = speakTvCallout(message, {
        enabled: true,
        volume: voicePolicy.volume,
        delayMs: chimed ? 350 : 0,
        clipKey: explicitClip || undefined,
        voiceId: effectiveVoice,
        preferClip: Boolean(explicitClip),
        bilingualEs: payload.bilingual_es === true,
        priority: paPriority,
        eqPreset: voicePolicy.eqPreset,
        chimePreset: chimed ? 'none' : voicePolicy.chimePreset,
      });
    }
  }
  return { played: Boolean(chimed || spoken), chimed, spoken };
}

/**
 * Trigger a remote test chime on a paired TV using its configured chime preset
 * (defaulting to `classic_chime`) and `pa_volume`.
 */
export function triggerRemoteTvTestChime(deviceConfig) {
  const cfg = extractConfigObject(deviceConfig);
  if (cfg.pa_muted === true) {
    return { played: false, preset: 'none', volume: 0, reason: 'pa_muted' };
  }
  const configuredPreset = normalizePaChimePreset(cfg.pa_chime_preset);
  const preset = configuredPreset !== 'none' ? configuredPreset : 'classic_chime';
  const volume = normalizePaVolume(cfg.pa_volume) / 100;
  const played = playPreAnnouncementChime(preset, { volume });
  return { played, preset, volume };
}

export default {
  CHIME_PROFILE_EVENTS,
  isWithinTvQuietHours,
  getTvAudioPrefs,
  isTvActivePaSpeaker,
  isTvSecondaryAudioMuted,
  resolveTvChimeProfile,
  resolveTvVoicePolicy,
  playTvChime,
  speakTvCallout,
  buildTvCalloutText,
  triggerTvAudioAlert,
  playZonePaCallout,
  triggerRemoteTvTestChime,
};
