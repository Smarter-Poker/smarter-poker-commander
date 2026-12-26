/**
 * Local Offline Blind-Clock Audio & Web Speech TTS Announcer
 *
 * Generates crisp local Web Audio chimes and offline browser SpeechSynthesis
 * callouts ("Blinds are now 1,000 / 2,000 with a 2,000 Big Blind Ante",
 * "One minute remaining before break", "Registration is now closed") with
 * ZERO cloud TTS dependency so tournament TV displays stay vocal even if
 * room Wi-Fi drops mid-event.
 */

import {
  getSelectedAnnouncerVoice,
  isAnnouncementDuplicate,
  playAnnouncementClipDetailed,
} from './announcementVoices';
import { playToneSequence } from './soundEngine';

export const AUDIO_PACKS = Object.freeze([
  { id: 'classic_bell', label: 'Classic Room Chime', freqs: [880, 1174.66, 1760] },
  { id: 'wsop_brass', label: 'Championship Horn', freqs: [523.25, 659.25, 783.99, 1046.5] },
  { id: 'soft_gong', label: 'Soft Lounge Gong', freqs: [440, 659.25] },
]);

export function formatBlindAnnouncementText(level = {}) {
  if (!level || typeof level !== 'object') return '';
  if (level.is_break) {
    const mins = Number(level.duration || level.duration_minutes) || 15;
    const colorUp = level.color_up ? ` With Chip Color-Up Of ${level.color_up}s` : '';
    return `Play Is Paused For A ${mins} Minute Break${colorUp}.`;
  }
  const sb = Number(level.small_blind ?? level.smallBlind) || 0;
  const bb = Number(level.big_blind ?? level.bigBlind) || 0;
  const ante = Number(level.ante) || 0;
  if (sb <= 0 && bb <= 0) return 'New Blind Level Starting Now.';

  const base = `Blinds Are Now ${sb.toLocaleString()} And ${bb.toLocaleString()}`;
  if (ante > 0 && ante === bb) {
    return `${base}, With A ${ante.toLocaleString()} Big Blind Ante.`;
  }
  if (ante > 0) {
    return `${base}, With A ${ante.toLocaleString()} Ante.`;
  }
  return `${base}.`;
}

export function playLocalChimePack(packId = 'classic_bell', { volume = 1.0 } = {}) {
  if (typeof window === 'undefined') return false;
  const safeVol = Number.isFinite(Number(volume)) ? Math.min(1, Math.max(0, Number(volume))) : 1.0;
  if (safeVol <= 0) return false;
  const pack = AUDIO_PACKS.find((p) => p.id === packId) || AUDIO_PACKS[0];
  try {
    const type = packId === 'soft_gong' ? 'sine' : 'triangle';
    const notes = pack.freqs.map((freq, idx) => ({
      freq,
      delay: idx * 0.14,
      duration: 0.45,
      type,
      gain: Math.max(0.005, Math.round(0.22 * safeVol * 1000) / 1000),
    }));
    return Boolean(playToneSequence(notes, { force: true }));
  } catch {
    return false;
  }
}

export function speakOfflineAnnouncement(text, { rate = 0.96, pitch = 1.0, lang = 'en-US', volume = 1.0 } = {}) {
  const clean = String(text || '').trim();
  if (!clean || typeof window === 'undefined') return false;
  const synth = window.speechSynthesis;
  const UtteranceCtor = window.SpeechSynthesisUtterance;
  if (!synth || typeof synth.speak !== 'function' || typeof UtteranceCtor !== 'function') return false;
  const safeVol = Number.isFinite(Number(volume)) ? Math.min(1, Math.max(0, Number(volume))) : 1.0;
  if (safeVol <= 0) return false;
  try {
    if (typeof synth.cancel === 'function') synth.cancel();
    const utter = new UtteranceCtor(clean);
    utter.rate = rate;
    utter.pitch = pitch;
    utter.lang = lang;
    utter.volume = safeVol;
    synth.speak(utter);
    return true;
  } catch {
    return false;
  }
}

export function announceBlindLevelChange(level, { packId = 'classic_bell', voiceEnabled = true, muted = false, voiceId, volume = 1.0, dedupeKey, recordedOnly = false } = {}) {
  if (muted) return { playedChime: false, spokeText: '' };
  const safeVol = Number.isFinite(Number(volume)) ? Math.min(1, Math.max(0, Number(volume))) : 1.0;
  if (safeVol <= 0) return { playedChime: false, spokeText: '' };
  if (dedupeKey && isAnnouncementDuplicate(dedupeKey)) {
    return { playedChime: false, spokeText: '', suppressed: true };
  }
  const playedChime = playLocalChimePack(packId, { volume: safeVol });
  const text = formatBlindAnnouncementText(level);
  const clipKey = level?.is_break ? 'break_started' : 'level_up';
  if (voiceEnabled && text) {
    const result = playAnnouncementClipDetailed(clipKey, {
      voiceId: voiceId || getSelectedAnnouncerVoice(),
      volume: safeVol,
      delayMs: playedChime ? 450 : 0,
      dedupeKey,
      onError: recordedOnly ? undefined : () => speakOfflineAnnouncement(text, { volume: safeVol }),
    });
    if (!recordedOnly && !result.played && !result.suppressed) {
      setTimeout(() => speakOfflineAnnouncement(text, { volume: safeVol }), playedChime ? 450 : 0);
    }
  }
  return { playedChime, spokeText: text, clipKey };
}

export default {
  AUDIO_PACKS,
  formatBlindAnnouncementText,
  playLocalChimePack,
  speakOfflineAnnouncement,
  announceBlindLevelChange,
};
