/**
 * Club Commander Dynamic Blind Speech Stitcher
 *
 * Formats exact tournament blind levels and big blind antes for natural
 * English and Spanish spoken callouts, then pairs the studio `level_up`
 * announcement clip with an optional live numeric readout.
 */
import { playAnnouncementClipDetailed } from './announcementVoices.js';
import { playPreAnnouncementChime, normalizePaChimePreset } from './paAudioEnhancer.js';

/**
 * Format a chip denomination for crisp spoken readout (e.g. 1500 -> "1,500",
 * 25000 -> "25,000").
 */
export function formatBlindAmountSpoken(amount, locale = 'en') {
  const num = Number(amount);
  if (!Number.isFinite(num) || num <= 0) return '0';
  const rounded = Math.round(num);
  // Keep comma grouping consistent across English and Spanish poker callouts
  void locale;
  return rounded.toLocaleString('en-US');
}

/**
 * Build a structured speech plan for a blind level transition in both English
 * and Spanish, paired with the studio `level_up` clip key.
 */
export function buildBlindLevelSpeechPlan({
  level,
  smallBlind,
  bigBlind,
  ante = 0,
  isBigBlindAnte = false,
  voiceId,
  locale = 'en',
} = {}) {
  const levelNum = Number.isFinite(Number(level)) && Number(level) > 0
    ? Math.round(Number(level))
    : null;
  const sb = formatBlindAmountSpoken(smallBlind, locale);
  const bb = formatBlindAmountSpoken(bigBlind, locale);
  const anteNum = Number.isFinite(Number(ante)) && Number(ante) > 0
    ? Math.round(Number(ante))
    : 0;
  const anteStr = anteNum > 0 ? formatBlindAmountSpoken(anteNum, locale) : '';

  const enPrefix = levelNum ? `Level ${levelNum}. ` : '';
  const enAnte = anteNum > 0
    ? (isBigBlindAnte ? `, with a ${anteStr} big blind ante.` : `, with a ${anteStr} ante.`)
    : '.';
  const spokenText = `${enPrefix}Blinds Are ${sb} And ${bb}${enAnte}`;

  const esPrefix = levelNum ? `Nivel ${levelNum}. ` : '';
  const esAnte = anteNum > 0
    ? (isBigBlindAnte ? `, con ante de ciega grande de ${anteStr}.` : `, con ante de ${anteStr}.`)
    : '.';
  const spanishText = `${esPrefix}Las Ciegas Son ${sb} Y ${bb}${esAnte}`;

  const tokens = [];
  if (levelNum) tokens.push({ type: 'level', value: String(levelNum) });
  tokens.push({ type: 'small_blind', value: sb });
  tokens.push({ type: 'big_blind', value: bb });
  if (anteNum > 0) {
    tokens.push({ type: isBigBlindAnte ? 'big_blind_ante' : 'ante', value: anteStr });
  }

  return {
    clipKey: 'level_up',
    voiceId: voiceId || null,
    locale: String(locale || 'en').trim().toLowerCase() || 'en',
    spokenText,
    spanishText,
    tokens,
  };
}

/**
 * Play a dynamic blind level announcement: optional pre-chime, studio
 * `level_up` clip, and live numeric blind readout via SpeechSynthesis when
 * available in the browser.
 */
export function playDynamicBlindAnnouncement({
  level,
  smallBlind,
  bigBlind,
  ante = 0,
  isBigBlindAnte = false,
  voiceId,
  locale = 'en',
  bilingual = false,
  chimePreset = 'none',
  eqPreset = 'standard',
  volume = 1,
} = {}) {
  const plan = buildBlindLevelSpeechPlan({
    level,
    smallBlind,
    bigBlind,
    ante,
    isBigBlindAnte,
    voiceId,
    locale,
  });

  if (typeof window === 'undefined') {
    return { played: false, chimed: false, ttsSpoken: false, clipResult: null, plan, reason: 'ssr' };
  }

  const safeVol = Number.isFinite(Number(volume)) ? Math.min(1, Math.max(0, Number(volume))) : 1;
  const safeChime = normalizePaChimePreset(chimePreset);
  const chimed = safeChime !== 'none'
    ? playPreAnnouncementChime(safeChime, { volume: safeVol })
    : false;

  const isEs = String(locale || 'en').trim().toLowerCase().startsWith('es');
  const primaryText = isEs ? plan.spanishText : plan.spokenText;

  let clipResult = null;
  try {
    clipResult = playAnnouncementClipDetailed(plan.clipKey, {
      voiceId,
      eqPreset,
      chimePreset: 'none',
      volume: safeVol,
      delayMs: chimed ? 350 : 0,
      bilingualEs: Boolean(bilingual && !isEs),
      captionText: primaryText,
    });
  } catch {
    clipResult = { played: false, suppressed: false, reason: 'exception' };
  }

  let ttsSpoken = false;
  try {
    const synth = window.speechSynthesis;
    const UtteranceCtor = window.SpeechSynthesisUtterance;
    if (synth && typeof synth.speak === 'function' && typeof UtteranceCtor === 'function') {
      const speakReadout = () => {
        try {
          if (typeof synth.cancel === 'function') synth.cancel();
          const primaryUtterance = new UtteranceCtor(primaryText);
          primaryUtterance.lang = isEs ? 'es-MX' : 'en-US';
          primaryUtterance.rate = 0.98;
          primaryUtterance.volume = safeVol;
          synth.speak(primaryUtterance);

          if (bilingual && !isEs) {
            const esUtterance = new UtteranceCtor(plan.spanishText);
            esUtterance.lang = 'es-MX';
            esUtterance.rate = 0.98;
            esUtterance.volume = safeVol;
            synth.speak(esUtterance);
          }
        } catch {
          // ignore speech synthesis runtime errors
        }
      };

      const ttsDelayMs = clipResult?.played ? (chimed ? 2600 : 2250) : (chimed ? 350 : 0);
      if (ttsDelayMs > 0) {
        setTimeout(speakReadout, ttsDelayMs);
      } else {
        speakReadout();
      }
      ttsSpoken = true;
    }
  } catch {
    ttsSpoken = false;
  }

  return {
    played: Boolean(clipResult?.played || ttsSpoken || chimed),
    chimed,
    ttsSpoken,
    clipResult,
    plan,
  };
}

const blindSpeechStitcher = {
  formatBlindAmountSpoken,
  buildBlindLevelSpeechPlan,
  playDynamicBlindAnnouncement,
};

export default blindSpeechStitcher;
