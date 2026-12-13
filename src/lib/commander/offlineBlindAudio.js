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
  playAnnouncementClip,
} from './announcementVoices';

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

export function playLocalChimePack(packId = 'classic_bell') {
  if (typeof window === 'undefined') return false;
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return false;
  const pack = AUDIO_PACKS.find((p) => p.id === packId) || AUDIO_PACKS[0];
  try {
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    pack.freqs.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = packId === 'soft_gong' ? 'sine' : 'triangle';
      osc.frequency.setValueAtTime(freq, now + idx * 0.14);
      gain.gain.setValueAtTime(0.0001, now + idx * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.22, now + idx * 0.14 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.14 + 0.45);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.14);
      osc.stop(now + idx * 0.14 + 0.48);
    });
    setTimeout(() => {
      try { ctx.close(); } catch { /* ignore */ }
    }, pack.freqs.length * 200 + 600);
    return true;
  } catch {
    return false;
  }
}

export function speakOfflineAnnouncement(text, { rate = 0.96, pitch = 1.0, lang = 'en-US' } = {}) {
  const clean = String(text || '').trim();
  if (!clean || typeof window === 'undefined' || !('speechSynthesis' in window)) return false;
  try {
    window.speechSynthesis.cancel();
    const utter = new window.SpeechSynthesisUtterance(clean);
    utter.rate = rate;
    utter.pitch = pitch;
    utter.lang = lang;
    window.speechSynthesis.speak(utter);
    return true;
  } catch {
    return false;
  }
}

export function announceBlindLevelChange(level, { packId = 'classic_bell', voiceEnabled = true, muted = false, voiceId, volume = 1.0, dedupeKey } = {}) {
  if (muted) return { playedChime: false, spokeText: '' };
  const playedChime = playLocalChimePack(packId);
  const text = formatBlindAnnouncementText(level);
  const clipKey = level?.is_break ? 'break_started' : 'level_up';
  if (voiceEnabled && text) {
    const played = playAnnouncementClip(clipKey, {
      voiceId: voiceId || getSelectedAnnouncerVoice(),
      volume,
      delayMs: 450,
      dedupeKey,
      onError: () => speakOfflineAnnouncement(text),
    });
    if (!played) {
      setTimeout(() => speakOfflineAnnouncement(text), 450);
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
