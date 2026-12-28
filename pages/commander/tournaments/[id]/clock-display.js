import { tvClockUrl, clockEnded, clockOnBreak } from '../../../../src/lib/commander/tvClockHandoff';
import { clockMysteryInventory } from '../../../../src/lib/commander/clockMysteryInventory';
import { venueDisplayBrand } from '../../../../src/lib/commander/venueDisplayBrand';
import { isToolOn } from '../../../../src/lib/commander/tournamentToolSwitches';
import useVenueDisplayBrand from '../../../../src/hooks/useVenueDisplayBrand';
import { DEFAULT_CLOCK_THEME, DEFAULT_CLOCK_DISPLAY_OPTIONS } from '../../../../src/lib/commander/clockDisplayDefaults';
import TournamentClockBoard, { ClockDisplayHeader, clockAccessibleTheme, clockBackdropStyle, clockLogoPosition, clockThemeStyle } from '../../../../src/components/commander/displays/TournamentClockBoard';
import clockStyles from '../../../../styles/TournamentClockBoard.module.css';
import { CLOCK_HIGH_CONTRAST } from '../../../../src/lib/commander/clockAccessibility';
import compactStyles from '../../../../styles/ClockCompact.module.css';
import { compactAnteText, compactBlindsText, compactNextText } from '../../../../src/lib/commander/compactClock';
import { getStaffData } from '../../../../src/lib/commander/clientAuth';
import { isTournamentDirector } from '../../../../src/lib/commander/tournamentRoles';
import FloorStatusStrip from '../../../../src/components/commander/displays/FloorStatusStrip';
/**
 * Tournament Clock Display - Full Tournament Director & Table Captain TV Board
 * /commander/tournaments/[id]/clock-display
 *
 * Features:
 * - LEFT: Total Entries, Players Remaining, Average Stack, Chips In Play
 * - CENTER: 66% countdown, 34% current blinds, ante and next level
 * - RIGHT: Compact prize pool and next break around scrolling payouts; top-ten stack ticker
 * - TOP: Full-width high-contrast Custom Announcement Ticker (from staff message.js)
 * - MULTI-SCREEN AUTO-ROTATION: Clock <-> Payouts <-> Chip Leaders <-> Seating <-> Schedule (+ ICM)
 * - Shared soundEngine singleton (zero leaks) honoring sound_pack & edge-detected break/final-table alerts
 * - Supports ?muted=1&preview=1 (for embedded TD Clock preview) and ?preset=<id>
 */
import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import dynamic from 'next/dynamic';
const MysteryChestOverlay = dynamic(() => import('../../../../src/components/commander/MysteryChestOverlay'), { ssr: false });
const CompactClock = dynamic(() => import('../../../../src/components/commander/displays/CompactClock'), { ssr: false });
const ClockMomentLayer = dynamic(() => import('../../../../src/components/commander/displays/ClockMomentLayer'), { ssr: false });
const TvAudioUnlockBanner = dynamic(() => import('../../../../src/components/commander/displays/TvAudioUnlockBanner'), { ssr: false });
const DisplayAccessibilityBar = dynamic(() => import('../../../../src/components/commander/displays/DisplayAccessibilityBar'), { ssr: false });
const DisplayPreviewBackButton = dynamic(() => import('../../../../src/components/commander/displays/DisplayPreviewBackButton'), { ssr: false });
// Three physical pixels/module survive the clock stage compositor at short Fire TV viewports.
const ClockQr = dynamic(() => import('../../../../src/components/commander/displays/WaitlistQr'), { ssr: false });
import { useRouter } from 'next/router';
import SEOHead from '../../../../src/components/seo/SEOHead';
import { useCommanderSync, broadcastChange } from '../../../../src/lib/commander/useCommanderSync';
import useDisplayHeartbeat from '../../../../src/hooks/useDisplayHeartbeat';
import { useSponsorAirtime } from '../../../../src/lib/commander/useSponsorAirtime';
import useWakeLock from '../../../../src/hooks/useWakeLock';
import { createClockPulse, clockBoundary } from '../../../../src/lib/commander/clockPulse';
import useClientNow from '../../../../src/hooks/useClientNow';
import { busEmit } from '../../../../src/engine/EventBus';
import { isHardwareWedgeBurstActive } from '../../../../src/lib/commander/hardwareWedgeState';
import { commanderFetch, commanderFetchJSON } from '../../../../src/lib/commander/commanderFetch';
import { normalizeSdColor } from '../../../../src/lib/commander/sdPaletteRuntime';
import { useTvBurnInShield } from '../../../../src/lib/commander/tvBurnInShield';
import { normalizeClockPreset, buildClockFacts } from '../../../../src/lib/commander/clockLayout';
import { clockScreenList, clockScreenView, hasClockScreens } from '../../../../src/lib/commander/clockScreens';
// 2026-12-14: moment animations, per-TV layouts and portrait screens, and the blinds panel on a break.
import { clockMomentSettings, clockMomentSnapshot, createClockMomentLedger, stepClockMoments } from '../../../../src/lib/commander/clockMoments';
import { clockPortraitView, resolveTvClockScreen, tvClockIsPortrait, tvClockView } from '../../../../src/lib/commander/clockTvView';
import { clockBlindsText, clockBreakBlinds, clockShowsNextRoundLine } from '../../../../src/lib/commander/clockBreakBlinds';
import { countdownDeadline, countdownTick, pairedClockTournament, clockVoiceRequested } from '../../../../src/lib/commander/clockCountdown';
import { resolveTvOrientation } from '../../../../src/lib/commander/displayPrefs';
import { useClockTileFeeds } from '../../../../src/lib/commander/useClockTileFeeds';
import InlineStyle from '../../../../src/components/commander/shared/InlineStyle';
import { apiData, asArray, asObject } from '../../../../src/lib/commander/apiShape';
import { playSoundPack, playTone, playLevelEnd } from '../../../../src/lib/commander/soundEngine';
import { isWithinTvQuietHours, isTvSecondaryAudioMuted, resolveTvVoicePolicy } from '../../../../src/lib/commander/tvAudio';
import { useVenueBilingualMode } from '../../../../src/lib/commander/tvBilingual';
import { PA_PRIORITY } from '../../../../src/lib/commander/paQueueArbiter';
import { isAudioAutoplayBlocked, onAudioAutoplayBlockedChange } from '../../../../src/lib/commander/paAudioEnhancer';
import { getGameVariantLabel } from '../../../../src/components/commander/tournaments/tournamentTemplates';
import {
  getActiveMixedGame,
  formatTournamentCurrency,
  getMilestoneAnnouncement,
  normalizeShotClockConfig,
  summarizeMysteryBountyVault,
  estimateTournamentFinishTime,
} from '../../../../src/lib/commander/tournamentAnalytics';
import {
  loadDisplayPrefs,
  saveDisplayPrefs,
  buildDisplayContainerStyle,
  getBurnInShiftOffset,
} from '../../../../src/lib/commander/displayPrefs';
import { confirmedClock } from '../../../../src/lib/commander/clockScreenStatus';
import { updateServerClockOffset } from '../../../../src/lib/commander/tvClockSync';
import { saveTvBoardSnapshot, loadTvBoardSnapshot } from '../../../../src/lib/commander/tvOfflineCache';
import TvDisplayShell from '../../../../src/components/commander/displays/TvDisplayShell';
import { useTvScreen } from '../../../../src/lib/commander/tvScreen';
import { isFullscreenActive, requestElementFullscreen } from '../../../../src/lib/commander/tvViewportFit';
import { broadcastTvSignal } from '../../../../src/lib/commander/tvRealtime';
import { SatinButton } from '../../../../src/components/commander/shared/Satin';

const DEFAULT_ANNOUNCER_VOICE = 'gideon';
const ANNOUNCER_VOICE_STORAGE_KEY = 'commander_announcer_voice';
const ANNOUNCER_VOICE_EVENT = 'commander-announcer-voice-change';
const AUDIO_LOCK_EVENT = 'commander-audio-lock-change';
const ANNOUNCEMENT_PLAYED_EVENT = 'commander-announcement-played';
const CLOCK_VOICE_META = Object.freeze([
  Object.freeze({ id: 'gideon', label: 'Gideon' }),
  Object.freeze({ id: 'helena', label: 'Helena' }),
  Object.freeze({ id: 'fraser', label: 'Fraser' }),
  Object.freeze({ id: 'mateo', label: 'Mateo' }),
]);
const CLOCK_VOICE_ID_SET = new Set(CLOCK_VOICE_META.map((v) => v.id));

let _voicesModuleCache = null;
const loadAnnouncementVoices = () =>
  import('../../../../src/lib/commander/announcementVoices').then((mod) => {
    _voicesModuleCache = mod;
    return mod;
  });

const announceCustom = (...args) =>
  import('../../../../src/lib/commander/paAnnouncer')
    .then((mod) => mod.announceCustom(...args))
    .catch(() => null);

function normalizeAnnouncerVoice(voiceId) {
  const clean = String(voiceId || '').trim().toLowerCase();
  return CLOCK_VOICE_ID_SET.has(clean) ? clean : DEFAULT_ANNOUNCER_VOICE;
}

function getAnnouncerVoiceMeta(voiceId) {
  const id = normalizeAnnouncerVoice(voiceId);
  return CLOCK_VOICE_META.find((v) => v.id === id) || CLOCK_VOICE_META[0];
}

function getNextAnnouncerVoice(voiceId) {
  const current = normalizeAnnouncerVoice(voiceId);
  const idx = CLOCK_VOICE_META.findIndex((v) => v.id === current);
  const next = CLOCK_VOICE_META[(idx + 1) % CLOCK_VOICE_META.length];
  return next ? next.id : DEFAULT_ANNOUNCER_VOICE;
}

function getSelectedAnnouncerVoice(fallbackVoice = DEFAULT_ANNOUNCER_VOICE) {
  if (typeof window === 'undefined') return normalizeAnnouncerVoice(fallbackVoice);
  try {
    const saved = window.localStorage?.getItem(ANNOUNCER_VOICE_STORAGE_KEY);
    if (saved && CLOCK_VOICE_ID_SET.has(String(saved).trim().toLowerCase())) {
      return normalizeAnnouncerVoice(saved);
    }
    return normalizeAnnouncerVoice(fallbackVoice);
  } catch {
    return normalizeAnnouncerVoice(fallbackVoice);
  }
}

function hasSavedLocalAnnouncerVoice() {
  if (typeof window === 'undefined') return false;
  try {
    const saved = window.localStorage?.getItem(ANNOUNCER_VOICE_STORAGE_KEY);
    return Boolean(saved && CLOCK_VOICE_ID_SET.has(String(saved).trim().toLowerCase()));
  } catch {
    return false;
  }
}

function setSelectedAnnouncerVoice(voiceId) {
  const next = normalizeAnnouncerVoice(voiceId);
  if (typeof window === 'undefined') return next;
  try {
    window.localStorage?.setItem(ANNOUNCER_VOICE_STORAGE_KEY, next);
    if (typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent(ANNOUNCER_VOICE_EVENT, { detail: { voiceId: next } }));
    }
  } catch { /* ignore */ }
  return next;
}

function getAudioUnlockState() {
  if (typeof window !== 'undefined' && window.__COMMANDER_NATIVE_TV_KIOSK__ === true) {
    return 'armed';
  }
  if (_voicesModuleCache && typeof _voicesModuleCache.getAudioUnlockState === 'function') {
    return _voicesModuleCache.getAudioUnlockState();
  }
  if (typeof window !== 'undefined' && window.__commanderTvTelemetry?.audio_unlocked === true) {
    return 'armed';
  }
  return 'unknown';
}

function getLastAnnouncementPlayedAt() {
  if (_voicesModuleCache && typeof _voicesModuleCache.getLastAnnouncementPlayedAt === 'function') {
    return _voicesModuleCache.getLastAnnouncementPlayedAt();
  }
  if (typeof window !== 'undefined' && window.__commanderTvTelemetry?.last_announcement_at) {
    return window.__commanderTvTelemetry.last_announcement_at;
  }
  return null;
}

function armRoomAudio(voiceId) {
  return loadAnnouncementVoices()
    .then((mod) => mod.armRoomAudio?.(voiceId))
    .catch(() => null);
}

function preloadAnnouncerVoice(voiceId) {
  return loadAnnouncementVoices()
    .then((mod) => mod.preloadAnnouncerVoice?.(voiceId))
    .catch(() => null);
}

function previewAnnouncerVoice(voiceId) {
  return loadAnnouncementVoices()
    .then((mod) => mod.previewAnnouncerVoice?.(voiceId))
    .catch(() => null);
}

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

export function resolvePayoutPct(payout) {
  if (!payout || typeof payout !== 'object') return 0;
  const raw = payout.pct ?? payout.percentage ?? 0;
  const num = Number(raw);
  return Number.isFinite(num) && num > 0 ? num : 0;
}

// Both feeds supply the actual prize schedule, including denomination rounding.
// Keep raw percentages only for previews and older feeds without amounts.
export function clockPrizeRows(tournament, stats) {
  const rows = asArray(stats.payouts);
  if (rows.length) return rows.map(row => ({
    ...row, place: row.place ?? row.position,
  }));
  const saved = asArray(tournament.payout_structure);
  return saved.length ? saved : asArray(tournament.custom_payouts);
}

export function resolvePayoutAmount(payout, prizePool) {
  if (!payout || typeof payout !== 'object') return 0;
  const explicit = Number(payout.amount);
  if (Number.isFinite(explicit) && (explicit > 0 || (explicit === 0 && payout.position != null && payout.amount === 0))) return explicit;
  const pct = resolvePayoutPct(payout);
  const pool = Number(prizePool) || 0;
  return pct > 0 && pool > 0 ? (pool * pct) / 100 : 0;
}

export function resolveClockPlayAction(tournamentStatus, clockStatus) {
  if (clockStatus === 'running') return 'pause';
  if (['scheduled', 'registration', 'registering'].includes(tournamentStatus)) return 'start';
  return 'resume';
}

export function buildBreakAlertKey(currentLevel, onBreak) {
  return onBreak ? `break:${currentLevel ?? 0}` : null;
}

export const CLOCK_COLOR_BACKGROUNDS = Object.freeze({
  navy: '#0D192E',
  red: '#2A0A0A',
  green: '#122B46',
  royal: '#10264A',
  purple: '#10264A',
  ice: '#1E3A52',
  gold: '#1E3A52',
  teal: '#0D2C3A',
});

function formatClock(seconds) {
  if (!seconds && seconds !== 0) return '--:--';
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function formatMoney(n) {
  if (!n && n !== 0) return '$0.00';
  return '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatChipCount(n) {
  if (!n) return '0';
  return Number(n).toLocaleString();
}

function formatOrdinal(n) {
  const num = Number(n);
  if (!Number.isFinite(num) || num <= 0) return '-';
  const s = ['th', 'st', 'nd', 'rd'];
  const v = num % 100;
  return num + (s[(v - 20) % 10] || s[v] || s[0]);
}

export function lateRegCloseDate(blindStructure, currentLevelIdx, remainingSeconds, lateRegLevels, nowMs) {
  if (!nowMs || !Array.isArray(blindStructure) || blindStructure.length === 0) return null;
  const targetPlayLevels = Math.max(0, Number(lateRegLevels) || 0);
  if (targetPlayLevels <= 0) return null;
  let playCount = 0;
  let cutoff = blindStructure.length - 1;
  for (let i = 0; i < blindStructure.length; i++) {
    if (!blindStructure[i]?.is_break) {
      playCount += 1;
      if (playCount === targetPlayLevels) {
        cutoff = i;
        break;
      }
    }
  }
  if (playCount === 0) return null;
  const idx = Number(currentLevelIdx) || 0;
  if (idx > cutoff) return null;
  let secs = Math.max(0, Number(remainingSeconds) || 0);
  for (let i = idx + 1; i <= cutoff; i++) {
    const row = blindStructure[i];
    secs += (row?.duration ?? row?.duration_minutes ?? 0) * 60;
  }
  return new Date(nowMs + secs * 1000);
}

export function formatAnteLabel(row) {
  const ante = Number(row?.ante) || 0;
  const bringIn = Number(row?.bring_in ?? row?.bringIn) || 0;
  const bb = Number(row?.big_blind ?? row?.bigBlind) || 0;
  const antePart = ante <= 0
    ? ''
    : (bb > 0 && ante === bb ? `BBA ${ante.toLocaleString()}` : `Ante ${ante.toLocaleString()}`);
  if (bringIn > 0) {
    return antePart ? `${antePart} · Bring-In ${bringIn.toLocaleString()}` : `Bring-In ${bringIn.toLocaleString()}`;
  }
  return antePart;
}

export function formatColorUpLabel(raw) {
  if (raw == null || raw === '') return null;
  if (typeof raw === 'object') {
    const denomVal = raw.color_up ?? raw.denomination ?? raw.chip ?? raw.value;
    if (denomVal != null && denomVal !== '') return formatColorUpLabel(denomVal);
    if (typeof raw.label === 'string' && raw.label.trim()) return raw.label.trim();
    return null;
  }
  const num = Number(raw);
  if (Number.isFinite(num) && num > 0) {
    const suffix = num >= 1000 && num % 1000 === 0 ? `${num / 1000}Ks` : `${num}s`;
    return `Color Up ${suffix}`;
  }
  const str = String(raw).trim();
  if (!str) return null;
  if (/^color[\s-]*up/i.test(str)) {
    return str.replace(/^color[\s-]*up/i, 'Color Up');
  }
  return `Color Up ${str}`;
}

const COLOR_UP_THRESHOLDS = [100, 500, 1000, 5000, 25000];

export function resolveNextColorUp(clock, clockState, blindStructure, currentLevelIdx, topLevelNextColorUp = null) {
  const direct = topLevelNextColorUp ?? clock?.next_color_up ?? clockState?.next_color_up;
  const directLabel = formatColorUpLabel(direct);
  if (directLabel) return directLabel;

  if (!Array.isArray(blindStructure) || blindStructure.length === 0) return null;
  const startIdx = Math.max(0, Number(currentLevelIdx) || 0);
  let nextBreakIdx = -1;
  for (let i = startIdx + 1; i < blindStructure.length; i++) {
    if (blindStructure[i]?.is_break) {
      nextBreakIdx = i;
      break;
    }
  }
  if (nextBreakIdx < 0) return null;
  const breakRow = blindStructure[nextBreakIdx];
  if (breakRow?.color_up) return formatColorUpLabel(breakRow.color_up);
  if (typeof breakRow?.label === 'string' && /color[\s-]*up/i.test(breakRow.label)) {
    const match = breakRow.label.match(/color[\s-]*up\s+([0-9a-zA-Z,]+)/i);
    return match ? `Color Up ${match[1]}` : 'Color Up';
  }

  let prevPlaying = null;
  for (let i = nextBreakIdx - 1; i >= 0; i--) {
    if (!blindStructure[i]?.is_break) { prevPlaying = blindStructure[i]; break; }
  }
  let nextPlaying = null;
  for (let i = nextBreakIdx + 1; i < blindStructure.length; i++) {
    if (!blindStructure[i]?.is_break) { nextPlaying = blindStructure[i]; break; }
  }
  if (!prevPlaying || !nextPlaying) return null;
  const prevSb = Number(prevPlaying.small_blind) || 0;
  const nextSb = Number(nextPlaying.small_blind) || 0;
  for (const denom of COLOR_UP_THRESHOLDS) {
    if (prevSb < denom && nextSb >= denom) {
      const removed = denom === 100 ? 25 : denom === 500 ? 100 : denom === 1000 ? 500 : denom === 5000 ? 1000 : 5000;
      return formatColorUpLabel(removed);
    }
  }
  return null;
}

export function computeServerDrift(serverNowMs, reqStartMs, reqEndMs) {
  const srv = Number(serverNowMs);
  if (!Number.isFinite(srv) || srv <= 0) return null;
  const clientMidMs = Math.round((reqStartMs + reqEndMs) / 2);
  const offsetMs = srv - clientMidMs;
  const oneWaySec = Math.max(0, (reqEndMs - clientMidMs) / 1000);
  return { offsetMs, oneWaySec, serverNowMs: srv };
}

const DEFAULT_THEME = DEFAULT_CLOCK_THEME;

const SCREENS = {
  CLOCK: 'clock',
  PAYOUTS: 'payouts',
  LEADERS: 'leaders',
  SEATING: 'seating',
  SCHEDULE: 'schedule',
  ICM: 'icm',
};

const ROTATABLE_SCREENS = [
  { key: SCREENS.CLOCK, label: 'Clock' },
  { key: SCREENS.PAYOUTS, label: 'Payouts' },
  { key: SCREENS.LEADERS, label: 'Chip Leaders' },
  { key: SCREENS.SEATING, label: 'Seating' },
  { key: SCREENS.SCHEDULE, label: 'Schedule' },
];
const CLOCK_SYNC_FAST_MS = 3000;
const KNOWN_VOICE_IDS = new Set(['gideon', 'helena', 'fraser', 'mateo']);

function cleanKnownVoice(raw) {
  if (typeof raw !== 'string') return null;
  const clean = raw.trim().toLowerCase();
  if (!clean || ['1', '0', 'true', 'false'].includes(clean)) return null;
  if (KNOWN_VOICE_IDS.has(clean)) return clean;
  if (Array.isArray(_voicesModuleCache?.ANNOUNCER_VOICES) && _voicesModuleCache.ANNOUNCER_VOICES.some(v => v?.id === clean)) {
    return clean;
  }
  return null;
}

function safeNormalizeVoiceId(raw) {
  const known = cleanKnownVoice(raw);
  if (known === 'mateo') return 'mateo';
  return normalizeAnnouncerVoice(known || raw);
}

function resolveEffectiveDisplayVoice({
  overrideVoice,
  queryVoice,
  queryVoiceId,
  voiceRouting,
  deviceConfig,
  presetVoice,
  tournamentType,
  isSpanishLocale,
  dataDefaultVoice,
  venueDefaultVoice,
  localVoice,
}) {
  if (typeof _voicesModuleCache?.resolveEffectiveAnnouncerVoice === 'function') {
    const routed = _voicesModuleCache.resolveEffectiveAnnouncerVoice({
      overrideVoice,
      queryVoice: cleanKnownVoice(queryVoiceId) || cleanKnownVoice(queryVoice),
      zone: deviceConfig?.config?.wall_zone || deviceConfig?.config?.zone || null,
      voiceRouting,
      presetVoice,
      tournamentType,
      locale: isSpanishLocale ? 'es' : 'en',
      defaultVoice: dataDefaultVoice || venueDefaultVoice || null,
      savedVoice: hasSavedLocalAnnouncerVoice() ? localVoice : null,
    });
    if (cleanKnownVoice(routed)) return cleanKnownVoice(routed);
  }
  const zoneKey = deviceConfig?.config?.wall_zone || deviceConfig?.config?.zone || '';
  const zoneVoice = zoneKey && voiceRouting?.byZone ? cleanKnownVoice(voiceRouting.byZone[zoneKey]) : null;
  const typeKey = tournamentType ? String(tournamentType).trim().toLowerCase() : '';
  const typeVoice = typeKey && voiceRouting?.byTournamentType
    ? cleanKnownVoice(voiceRouting.byTournamentType[typeKey] || voiceRouting.byTournamentType[tournamentType])
    : null;
  const picked = cleanKnownVoice(overrideVoice)
    || cleanKnownVoice(queryVoiceId)
    || cleanKnownVoice(queryVoice)
    || zoneVoice
    || cleanKnownVoice(presetVoice)
    || typeVoice
    || (isSpanishLocale ? 'mateo' : null)
    || cleanKnownVoice(dataDefaultVoice)
    || cleanKnownVoice(venueDefaultVoice)
    || (hasSavedLocalAnnouncerVoice() ? cleanKnownVoice(localVoice) : null)
    || cleanKnownVoice(localVoice)
    || DEFAULT_ANNOUNCER_VOICE;
  return safeNormalizeVoiceId(picked);
}

export default function ClockDisplay() {
  useEffect(() => { busEmit.sessionStart('commander-tournaments-id-clock-display'); }, []);
  const router = useRouter();
  const { id } = router.query;
  const previewParam = router.query.preview === '1' || router.query.preview === 'true';
  const rehearsalScene = previewParam && ['level', 'break'].includes(router.query.scene) ? router.query.scene : null;
  // Dealer And Floor View (2026-12-13): level, time, current and next blinds
  // and ante only, in the preset's colours, for dealer tablets and floor screens. Always silent.
  const dealerView = router.query.view === 'dealer';
  const mutedParam = dealerView || router.query.muted === '1' || router.query.muted === 'true';
  const voiceParam = router.query.voice;
  const presetQueryParam = typeof router.query.preset === 'string' ? router.query.preset : null;

  const [data, setData] = useState(null);
  const followsRoom = !previewParam && router.query.auto_follow === '1';
  const ended = clockEnded(data?.tournament?.status);
  // Room switches for Wave 3 tools (2026-12-14): read from the public tournament
  // details on load and every 5 minutes; every tool stays on until read.
  const [tvToolSwitches, setTvToolSwitches] = useState({});
  useEffect(() => {
    if (!router.isReady || !id) return undefined;
    let alive = true;
    const read = () => commanderFetchJSON(`/api/commander/tournaments/${id}`, {})
      .then((json) => {
        const sw = json?.success ? apiData(json)?.tool_switches : null;
        if (alive && sw && typeof sw === 'object') setTvToolSwitches(sw);
      })
      .catch(() => {});
    read();
    const timer = setInterval(read, 5 * 60 * 1000);
    return () => { alive = false; clearInterval(timer); };
  }, [router.isReady, id]);
  const [confirmed, setConfirmed] = useState(null);
  const lastConfirmed = confirmed?.eventId === id ? confirmed : null;
  const rememberClock = useCallback((payload, receivedAt) => {
    const saved = confirmedClock(payload, id, receivedAt);
    if (!saved || previewParam) return;
    setConfirmed(saved);
    try { sessionStorage.setItem('commander_last_confirmed_clock', JSON.stringify(saved)); }
    catch { /* The in-memory snapshot still works with storage disabled. */ }
  }, [id, previewParam]);
  const [loadError, setLoadError] = useState(null);
  const [pulse] = useState(createClockPulse);
  const [pageSeconds, setPageSeconds] = useState(null);
  const seconds = pulse.read() ?? pageSeconds;
  const setSeconds = useCallback(value => {
    pulse.publish(value);
    setPageSeconds(value);
  }, [pulse]);
  const isolateTicks = useRef(false);
  const [showControls, setShowControls] = useState(false);
  const [displayPrefs, setDisplayPrefs] = useState(() => loadDisplayPrefs('clock-display'));
  const handleDisplayPrefsChange = useCallback((next) => {
    setDisplayPrefs(saveDisplayPrefs(next, 'clock-display'));
  }, []);
  const [actionLoading, setActionLoading] = useState(false);
  const [preset, setPreset] = useState(null);
  // Scheduled Layouts: when the room schedule next starts or ends a window.
  const [presetChangeAt, setPresetChangeAt] = useState(null);
  const [activeScreen, setActiveScreen] = useState(SCREENS.CLOCK);
  // Clock Builder Phase 4: a screen of the preset staff forced from the clock controls (null: automatic).
  const [forcedScreenId, setForcedScreenId] = useState(null);
  const [handTimerActive, setHandTimerActive] = useState(false);
  const [handTimerSeconds, setHandTimerSeconds] = useState(60);
  const [burnInOffset, setBurnInOffset] = useState({ x: 0, y: 0 });
  const [venueId, setVenueId] = useState(null);
  const [isMuted, setIsMuted] = useState(false);
  const [voiceOverride, setVoiceOverride] = useState(null);
  const [announcerVoiceOverride, setAnnouncerVoiceOverride] = useState(null);
  const [localAnnouncerVoice, setLocalAnnouncerVoice] = useState(DEFAULT_ANNOUNCER_VOICE);
  const [venueDefaultVoice, setVenueDefaultVoice] = useState('');
  const [venueVoiceRouting, setVenueVoiceRouting] = useState(null);
  const [audioLockState, setAudioLockState] = useState('unknown');
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [paChimePreset, setPaChimePreset] = useState('classic_chime');
  const [paEqPreset, setPaEqPreset] = useState('standard');
  const [paScheduledAnnouncements, setPaScheduledAnnouncements] = useState([]);
  const [serverOffsetMs, setServerOffsetMs] = useState(0);
  const [showQr, setShowQr] = useState(true);
  const [publicOrigin, setPublicOrigin] = useState('');
  const [isPublicMode, setIsPublicMode] = useState(false);
  const [canDirectClock, setCanDirectClock] = useState(false);
  const [actionError, setActionError] = useState(null);
  const [icmMath, setIcmMath] = useState(null);

  useEffect(() => {
    if (activeScreen !== SCREENS.ICM || icmMath) return;
    let cancelled = false;
    import('../../../../src/lib/commander/icm-utils')
      .then((mod) => {
        if (!cancelled) setIcmMath(mod);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeScreen, icmMath]);

  const resolvedVenueId = venueId || router.query.venue_id || router.query.venue || null;
  const roomBrand = useVenueDisplayBrand(resolvedVenueId);
  const { deviceId, deviceConfig } = useDisplayHeartbeat({
    venueId: resolvedVenueId,
    currentScreen: followsRoom ? 'live_clock' : 'clock',
    tournamentId: id,
    disabled: previewParam,
    screenReady: Boolean(data?.tournament?.id === id && !loadError),
  });
  // Sponsor screen time (Phase 5): a paired room TV only, never a preview or a rehearsal.
  useSponsorAirtime({ venueId: resolvedVenueId, deviceId, enabled: !previewParam && !rehearsalScene });
  const burnInShield = useTvBurnInShield({
    enabled: !previewParam && !rehearsalScene,
    burnInShieldConfig: (previewParam || rehearsalScene)
      ? false
      : deviceConfig?.config?.burn_in_shield,
  });
  const { staleLabel, markGood, markError } = useTvScreen();
  const deviceConfigRef = useRef(deviceConfig);
  deviceConfigRef.current = deviceConfig;
  // This TV's own clock choice from its device settings (clockTvView.js). A preview,
  // a rehearsal and the dealer view never use one.
  const tvView = previewParam || rehearsalScene || dealerView ? null : tvClockView(deviceConfig);
  const tvPresetId = presetQueryParam ? null : tvView?.preset_id || null;
  const tvPresetRef = useRef(tvPresetId);
  tvPresetRef.current = tvPresetId;
  // Moment animations: the queue on screen, the ledger of keys already shown and the last reading.
  const [momentQueue, setMomentQueue] = useState([]);
  const momentLedgerRef = useRef(null);
  const momentSnapRef = useRef(null);
  // A TV mounted portrait (by its settings, or a portrait screen with no setting) draws the portrait version.
  const [viewportPortrait, setViewportPortrait] = useState(false);
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const read = () => setViewportPortrait(window.innerHeight > window.innerWidth * 1.1);
    read();
    window.addEventListener('resize', read);
    return () => window.removeEventListener('resize', read);
  }, []);
  const bilingual = useVenueBilingualMode(resolvedVenueId, router.query.bilingual || router.query.lang);
  const tr = bilingual.tr;
  const isBilingualAudio = Boolean(bilingual?.mode === 'bilingual' || bilingual?.enabled);
  const isSpanishLocale = Boolean(
    bilingual?.locale === 'es'
    || bilingual?.lang === 'es'
    || String(router.query.lang || '').trim().toLowerCase() === 'es'
  );
  const bilingualEsRef = useRef(false);
  bilingualEsRef.current = isBilingualAudio;
  const nextRead = useRef(0);
  const appliedRead = useRef(0);

  // Configurable TV multi-screen auto-rotation (defaults initialized from preset or manual toggle)
  const [rotationEnabled, setRotationEnabled] = useState(false);
  const [rotationIntervalSec, setRotationIntervalSec] = useState(15);
  const [rotationScreens, setRotationScreens] = useState([
    SCREENS.CLOCK,
    SCREENS.PAYOUTS,
    SCREENS.LEADERS,
    SCREENS.SEATING,
  ]);
  const rotationUserTouchedRef = useRef(false);
  const presetRotationRef = useRef(false);

  // Editable ICM/Chop state
  const [editableStacks, setEditableStacks] = useState([]);
  const [chopMode, setChopMode] = useState('icm');
  const [payoutPage, setPayoutPage] = useState(0);
  // Keep the wall-time interval only when the server-aligned tick is idle.
  const running = !ended && !loadError && data?.clock?.clock_state?.status === 'running';
  const [nowMs, setNowMs] = useClientNow({ asNumber: true, intervalMs: running ? 0 : 1000 });

  const timerRef = useRef(null);
  const handTimerRef = useRef(null);
  useWakeLock();
  const isRunningRef = useRef(false);
  const controlsTimeoutRef = useRef(null);
  const cycleRef = useRef(null);
  const prevLevelRef = useRef(null);
  const lastBreakAlertKeyRef = useRef(null);
  const prevFinalTableRef = useRef(false);
  const prevHandForHandRef = useRef(false);
  const prevBubbleRef = useRef(false);
  const prevFinalHandsRef = useRef(false);
  const prevClockStatusRef = useRef(null);
  const mutedRef = useRef(false);
  const voiceEnabledRef = useRef(false);
  const announcerVoiceRef = useRef(DEFAULT_ANNOUNCER_VOICE);
  const paChimePresetRef = useRef('classic_chime');
  paChimePresetRef.current = paChimePreset;
  const paEqPresetRef = useRef('standard');
  paEqPresetRef.current = paEqPreset;
  const firedScheduledIdsRef = useRef(new Set());
  const warned60Ref = useRef(null);
  const warned30Ref = useRef(null);
  const warned10Ref = useRef(null);
  const currentLevelKeyRef = useRef('0:');
  const isBreakNowRef = useRef(false);
  const clockActionRef = useRef(null);
  const prevTickSecRef = useRef(null);
  const serverOffsetRef = useRef(0);
  const clockAnchorRef = useRef(null);
  const presetRef = useRef(null);
  const autoAdvanceRetryRef = useRef(null);

  const applyPreset = useCallback((row) => {
    const next = row ? normalizeClockPreset(row) : null;
    if (JSON.stringify(presetRef.current) === JSON.stringify(next)) return;
    presetRef.current = next;
    setPreset(next);
  }, []);

  // Usage counts (2026-12-13): one load per preset per page, never in a
  // rehearsal or preview. Counts only; a refused or failed count changes nothing on screen.
  const usageCountedRef = useRef(null);
  useEffect(() => {
    const presetId = preset?.id;
    // The Dealer And Floor View shows no tiles, so it does not count toward tile usage.
    if (!presetId || previewParam || rehearsalScene || dealerView || usageCountedRef.current === presetId) return;
    usageCountedRef.current = presetId;
    commanderFetch('/api/commander/clock-preset-usage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ preset_id: presetId }),
    }).catch(err => console.warn('[clock] Preset usage not recorded:', err?.message || err));
  }, [preset?.id, previewParam, rehearsalScene, dealerView]);

  useEffect(() => {
    if (!actionError) return;
    const t = setTimeout(() => setActionError(null), 5000);
    return () => clearTimeout(t);
  }, [actionError]);

  // Sync mute, Primary PA leader election, Voice PA state, selected voice, and TV audio telemetry
  useEffect(() => {
    const secondaryMuted = isTvSecondaryAudioMuted(deviceConfig);
    const effectivelyMuted = isMuted || mutedParam || previewParam || secondaryMuted;
    mutedRef.current = effectivelyMuted;
    const wantsVoice = voiceOverride !== null
      ? voiceOverride
      : clockVoiceRequested(voiceParam, preset?.display_options?.voice_announcements);
    const voicePolicy = resolveTvVoicePolicy(deviceConfig);
    voiceEnabledRef.current = Boolean(!effectivelyMuted && wantsVoice && voicePolicy.allowed);
    const resolvedVoice = resolveEffectiveDisplayVoice({
      overrideVoice: announcerVoiceOverride,
      queryVoice: typeof router.query.voice === 'string' ? router.query.voice : null,
      queryVoiceId: typeof router.query.voice_id === 'string' ? router.query.voice_id : null,
      voiceRouting: data?.voiceRouting || data?.voice_routing || venueVoiceRouting,
      deviceConfig,
      presetVoice: preset?.display_options?.announcer_voice,
      tournamentType: data?.tournament?.tournament_type || data?.tournament?.settings?.tournament_type,
      isSpanishLocale,
      dataDefaultVoice: data?.defaultAnnouncerVoice || data?.default_announcer_voice,
      venueDefaultVoice,
      localVoice: localAnnouncerVoice,
    });
    announcerVoiceRef.current = resolvedVoice;
    if (voiceEnabledRef.current) {
      Promise.all([
        loadAnnouncementVoices(),
        import('../../../../src/lib/commander/offlineAudioCache'),
      ])
        .then(([voicesMod, cacheMod]) => {
          voicesMod.preloadAnnouncerVoice?.(resolvedVoice)?.catch?.(() => {});
          const clipKeys = Object.keys(voicesMod.ANNOUNCEMENT_CLIPS || {});
          const voiceUrls = clipKeys.map((k) => `/audio/announcements/${resolvedVoice}/${k}.mp3`);
          return cacheMod.precacheVoicePack(resolvedVoice, voiceUrls);
        })
        .catch(() => {});
    }
    if (typeof window !== 'undefined') {
      const unlockState = getAudioUnlockState();
      window.__commanderTvTelemetry = {
        ...(window.__commanderTvTelemetry || {}),
        voice_pa_enabled: voiceEnabledRef.current,
        announcer_voice: resolvedVoice,
        audio_unlocked: unlockState === 'armed',
        audio_blocked: Boolean(audioBlocked),
        drift_ms: Math.round(Number(serverOffsetRef.current || 0)),
        ...(getLastAnnouncementPlayedAt() ? { last_announcement_at: getLastAnnouncementPlayedAt() } : {}),
      };
    }
  }, [isMuted, mutedParam, previewParam, voiceParam, voiceOverride, preset, announcerVoiceOverride, localAnnouncerVoice, venueDefaultVoice, venueVoiceRouting, data?.voiceRouting, data?.voice_routing, data?.defaultAnnouncerVoice, data?.default_announcer_voice, data?.tournament?.tournament_type, data?.tournament?.settings?.tournament_type, router.query.voice, router.query.voice_id, isSpanishLocale, deviceConfig, audioLockState, audioBlocked, serverOffsetMs]);

  // Subscribe to browser autoplay lock state from paAudioEnhancer
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    try {
      setAudioBlocked(Boolean(isAudioAutoplayBlocked()));
    } catch { /* ignore */ }
    const unsubscribe = onAudioAutoplayBlockedChange((blocked) => {
      setAudioBlocked(Boolean(blocked));
    });
    return () => {
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, []);

  // Inherit venue default announcer voice when authenticated/paired (non-fatal 401 on public view)
  useEffect(() => {
    if (!resolvedVenueId || previewParam) return undefined;
    let cancelled = false;
    commanderFetch(`/api/commander/settings?venue_id=${encodeURIComponent(resolvedVenueId)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (cancelled || !json) return;
        const sData = apiData(json);
        const v = sData?.default_announcer_voice;
        if (typeof v === 'string' && v.trim()) {
          setVenueDefaultVoice(safeNormalizeVoiceId(v));
        }
        const routing = sData?.voice_routing || sData?.announcer_voice_routing;
        if (routing && typeof routing === 'object') {
          setVenueVoiceRouting(routing);
        }
        if (typeof sData?.pa_chime_preset === 'string' && sData.pa_chime_preset.trim()) {
          setPaChimePreset(sData.pa_chime_preset.trim());
        }
        if (typeof sData?.pa_eq_preset === 'string' && sData.pa_eq_preset.trim()) {
          setPaEqPreset(sData.pa_eq_preset.trim());
        }
        if (Array.isArray(sData?.pa_schedule)) {
          setPaScheduledAnnouncements(sData.pa_schedule);
        } else if (Array.isArray(sData?.pa_scheduled_announcements)) {
          setPaScheduledAnnouncements(sData.pa_scheduled_announcements);
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [resolvedVenueId, previewParam]);

  // Clear clock-display voice telemetry fields on unmount so screen rotation doesn't leak stale PA state
  useEffect(() => {
    return () => {
      if (typeof window !== 'undefined' && window.__commanderTvTelemetry && typeof window.__commanderTvTelemetry === 'object') {
        delete window.__commanderTvTelemetry.voice_pa_enabled;
        delete window.__commanderTvTelemetry.announcer_voice;
      }
    };
  }, []);

  // Capture browser origin, director authority, audio lock state, and saved announcer voice once mounted
  useEffect(() => {
    if (typeof window !== 'undefined') {
      setPublicOrigin(window.location.origin);
      setLocalAnnouncerVoice(getSelectedAnnouncerVoice());
      setAudioLockState(getAudioUnlockState());
      try {
        setCanDirectClock(isTournamentDirector(getStaffData()));
      } catch {
        setCanDirectClock(false);
      }
      const onVoiceChange = (ev) => {
        setLocalAnnouncerVoice(normalizeAnnouncerVoice(ev?.detail?.voiceId || getSelectedAnnouncerVoice()));
      };
      const onLockChange = (ev) => {
        setAudioLockState(ev?.detail?.state || getAudioUnlockState());
      };
      const onAnnouncementPlayed = (ev) => {
        if (ev?.detail?.at && window.__commanderTvTelemetry && typeof window.__commanderTvTelemetry === 'object') {
          window.__commanderTvTelemetry.last_announcement_at = ev.detail.at;
        }
      };
      window.addEventListener(ANNOUNCER_VOICE_EVENT, onVoiceChange);
      window.addEventListener(AUDIO_LOCK_EVENT, onLockChange);
      window.addEventListener(ANNOUNCEMENT_PLAYED_EVENT, onAnnouncementPlayed);
      return () => {
        window.removeEventListener(ANNOUNCER_VOICE_EVENT, onVoiceChange);
        window.removeEventListener(AUDIO_LOCK_EVENT, onLockChange);
        window.removeEventListener(ANNOUNCEMENT_PLAYED_EVENT, onAnnouncementPlayed);
      };
    }
  }, []);

  // Audio lifecycle is managed by shared soundEngine singleton (replaces legacy audioCtxRef / audioCtxRef.current.close() teardown)
  useEffect(() => {
    return () => {
      if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current);
      if (autoAdvanceRetryRef.current) clearTimeout(autoAdvanceRetryRef.current);
    };
  }, []);

  // Local WebAudio blind-up chime fallback via singleton soundEngine so level transitions still chime cleanly if network audio fetch fails during a Wi-Fi blip
  const playLocalWebAudioBlindChimeFallback = useCallback(() => {
    if (mutedRef.current || typeof window === 'undefined') return false;
    try {
      playLevelEnd({ force: true });
      return true;
    } catch {
      return false;
    }
  }, []);

  // Shared soundEngine playback honoring displayOpts.sound_pack and per-TV quiet hours, with local WebAudio fallback
  const playAlert = useCallback((type, soundPack = 'classic') => {
    if (mutedRef.current || typeof window === 'undefined') return;
    const cfg = deviceConfigRef.current;
    if (isWithinTvQuietHours(cfg?.config?.audio_profile?.quiet_hours, new Date(), cfg?.time_zone)) {
      return;
    }
    const event = type === 'break' ? 'break' : type === 'final' ? 'final' : 'level_end';
    try {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        if (!playLocalWebAudioBlindChimeFallback()) {
          playTone({ freq: 783.99, duration: 0.25, gain: 0.2, force: true });
        }
        return;
      }
      const res = playSoundPack(soundPack || 'classic', event, { force: true });
      if (res && typeof res.catch === 'function') {
        res.catch(() => {
          if (!playLocalWebAudioBlindChimeFallback()) {
            playTone({ freq: 783.99, duration: 0.25, gain: 0.2, force: true });
          }
        });
      }
    } catch {
      if (!playLocalWebAudioBlindChimeFallback()) {
        playTone({ freq: 783.99, duration: 0.25, gain: 0.2, force: true });
      }
    }
  }, [playLocalWebAudioBlindChimeFallback]);

  // Burn-in prevention (honors both local OLED Safe toggle and preset setting)
  useEffect(() => {
    const displayOpts = preset?.display_options || {};
    const shiftEnabled = Boolean(displayPrefs.burnInShift || displayOpts.burn_in_prevention);
    if (!shiftEnabled) {
      setBurnInOffset({ x: 0, y: 0 });
      return undefined;
    }
    let step = 1;
    setBurnInOffset(getBurnInShiftOffset(step, true));
    const interval = setInterval(() => {
      step += 1;
      setBurnInOffset(getBurnInShiftOffset(step, true));
    }, 30000);
    return () => clearInterval(interval);
  }, [preset, displayPrefs.burnInShift]);

  // Hydrate default rotation settings from clock preset unless staff customized them live
  useEffect(() => {
    // A multi-screen preset switches by its own triggers (clockScreens.js): the older
    // rotation stays off so the room never has two rotations fighting over the TV.
    if (hasClockScreens(preset?.display_options)) {
      presetRotationRef.current = false;
      rotationUserTouchedRef.current = false;
      setRotationEnabled(false);
      setActiveScreen(SCREENS.CLOCK);
      return;
    }
    setForcedScreenId(null);
    if (rotationUserTouchedRef.current) return;
    const opts = preset?.display_options || {};
    const enabled = Boolean(opts.screen_cycle_enabled);
    if (!enabled && presetRotationRef.current) setActiveScreen(SCREENS.CLOCK);
    presetRotationRef.current = enabled;
    setRotationEnabled(enabled);
    if (!enabled) return;

    const list = [SCREENS.CLOCK];
    if (opts.show_payouts !== false) list.push(SCREENS.PAYOUTS);
    list.push(SCREENS.LEADERS);
    if (opts.show_seating) list.push(SCREENS.SEATING);
    if (opts.show_schedule_preview) list.push(SCREENS.SCHEDULE);
    setRotationScreens(prev => prev.length === list.length && prev.every((screen, i) => screen === list[i]) ? prev : list);
    setRotationIntervalSec(Number(opts.screen_cycle_interval) || 15);
  }, [preset]);

  // Configurable multi-screen auto-rotation
  useEffect(() => {
    if (cycleRef.current) clearInterval(cycleRef.current);
    if (!rotationEnabled || rotationScreens.length <= 1) return;
    const intervalMs = Math.max(5, Number(rotationIntervalSec) || 15) * 1000;
    cycleRef.current = setInterval(() => {
      setActiveScreen((current) => {
        const curIdx = rotationScreens.indexOf(current);
        const nextIdx = curIdx >= 0 ? (curIdx + 1) % rotationScreens.length : 0;
        return rotationScreens[nextIdx];
      });
    }, intervalMs);
    return () => {
      if (cycleRef.current) clearInterval(cycleRef.current);
    };
  }, [rotationEnabled, rotationScreens, rotationIntervalSec]);

  // Fetch clock preset
  const loadingPresetRef = useRef(null);
  const fetchPreset = useCallback(async (presetId) => {
    const request = { id: presetId };
    loadingPresetRef.current = request;
    try {
      const json = await commanderFetchJSON('/api/commander/clock-presets', {});
      if (loadingPresetRef.current !== request || !json?.success) return;
      const list = Array.isArray(json?.data) ? json.data : asArray(apiData(json).presets);
      const found = list.find(p => p.id === presetId);
      if (found) applyPreset(found);
    } catch (err) {
      console.warn(err);
    } finally {
      if (loadingPresetRef.current === request) loadingPresetRef.current = null;
    }
  }, [applyPreset]);

  // Load explicit ?preset=<id> query parameter if provided
  useEffect(() => {
    if (!router.isReady || !presetQueryParam) return;
    fetchPreset(presetQueryParam);
    return () => { loadingPresetRef.current = null; };
  }, [router.isReady, presetQueryParam, fetchPreset]);

  // Hydrate immediately from reboot-resilient offline snapshot during brief Wi-Fi drops.
  useEffect(() => {
    if (!router.isReady || !id || rehearsalScene || previewParam) return;
    const snapshotVenue = router.query.venue_id || router.query.venue;
    if (!snapshotVenue) return;
    const cached = loadTvBoardSnapshot(`clock_display_${id}`, snapshotVenue);
    // A recovered snapshot is never live data or a source of clock actions.
    const saved = cached?.payload;
    if (saved?.eventId === id && Number.isFinite(saved.confirmedAt) && Number.isFinite(saved.seconds)) {
      setConfirmed(saved);
    }
  }, [router.isReady, id, router.query.venue_id, router.query.venue, rehearsalScene, previewParam]);

  // Fetch floor-view data with unauthenticated public TV fallback on 401/403
  const fetchData = useCallback(async (signal) => {
    if (!id) return;
    const readNumber = ++nextRead.current;
    const fetchOpts = signal ? { signal } : {};
    const reqStartMs = Date.now();
    try {
      if (rehearsalScene) {
        const result = await commanderFetchJSON(`/api/commander/tournaments/${id}`, fetchOpts);
        if (!result?.success) throw new Error('Could Not Read Tournament For Preview');
        if (signal?.aborted || readNumber < appliedRead.current) return;
        appliedRead.current = readNumber;
        const event = apiData(result).tournament;
        const now = Date.now();
        const { clockRehearsal } = await import('../../../../src/lib/commander/clockRehearsal');
        const preview = event && clockRehearsal(event, rehearsalScene, now);
        if (!preview) {
          setData(null);
          setLoadError(rehearsalScene === 'break' ? 'This Tournament Has No Scheduled Break.' : 'This Tournament Has No Blind Levels.');
          return;
        }
        setVenueId(event.venue_id || null);
        setData(preview);
        setLoadError(null);
        const remaining = preview.clock.clock_state.remaining_seconds;
        clockAnchorRef.current = { deadline: now + remaining * 1000 };
        setSeconds(remaining);
        return;
      }
      const res = await commanderFetch(
        `/api/commander/tournaments/${id}/floor-view?include=tournament,clock,stats,stacks,alerts,tables${presetQueryParam ? '' : ',preset'}${tvPresetRef.current ? `&tv_preset=${encodeURIComponent(tvPresetRef.current)}` : ''}`,
        fetchOpts
      );
      const json = await res.json().catch(() => null);
      let reqEndMs = Date.now();
      let payload = null;
      let publicFallbackUsed = false;
      let missingEvent = res.status === 404;

      if (res.ok && json?.success) {
        payload = apiData(json);
      } else if (res.status === 401 || res.status === 403) {
        // Unauthenticated wall/lobby TV fallback using public endpoints
        const fallbackStartMs = Date.now();
        const [tRes, cRes] = await Promise.all([
          fetch(`/api/commander/tournaments/${id}`, fetchOpts).then(r => r.json()).catch(() => null),
          // commanderFetch, not fetch: a paired TV is refused the staff feed above, and its pairing
          // credential is what earns it the full player names here. Without it the chip leaders
          // scroll as "First L.", the alias a stranger gets.
          commanderFetch(`/api/commander/tournaments/${id}/clock?include=chips,payouts,preset${tvPresetRef.current ? `&tv_preset=${encodeURIComponent(tvPresetRef.current)}` : ''}`, fetchOpts).then(r => {
            missingEvent = r.status === 404;
            return r.json();
          }).catch(() => null),
        ]);
        reqEndMs = Date.now();
        const tData = apiData(tRes);
        const cData = apiData(cRes);
        const tObj = asObject(tData.tournament);
        const mergedTourney = pairedClockTournament(tObj, cData);
        // The public clock can outlive the staff-only tournament read. Only
        // mystery events carry this aggregate on that feed.
        if (!mergedTourney.tournament_type && Array.isArray(cData.wave3_telemetry?.mystery_vault?.tiers)) {
          mergedTourney.tournament_type = 'mystery_bounty';
        }
        if (cRes?.success && (mergedTourney.id || mergedTourney.name)) {
          publicFallbackUsed = true;
          if (signal?.aborted || readNumber < appliedRead.current) return;
          const clockInfo = asObject(cData.clock);
          const curBlind = cData.currentBlind || null;
          const nxtBlind = cData.nextBlind || null;
          const pubPayouts = asObject(cData.payouts);
          const pubChips = asObject(cData.chips);
          const clockStatus = clockInfo.isRunning
            ? 'running'
            : (clockInfo.isPaused ? 'paused' : 'not_started');

          if (typeof cData.defaultAnnouncerVoice === 'string' && cData.defaultAnnouncerVoice.trim()) {
            setVenueDefaultVoice(safeNormalizeVoiceId(cData.defaultAnnouncerVoice));
          }
          payload = {
            server_now_ms: cData.server_now_ms ?? clockInfo.server_now_ms ?? null,
            _fallbackStartMs: fallbackStartMs,
            dealer_strings: pubChips.dealer_strings,
            defaultAnnouncerVoice: cData.defaultAnnouncerVoice || null,
            voiceRouting: cData.voiceRouting || null,
            customPaClips: asArray(cData.customPaClips),
            colorUpDetails: cData.colorUpDetails || cData.color_up_details || null,
            tournament: mergedTourney,
            clock: {
              current_level: mergedTourney.current_level ?? 0,
              display_level: curBlind?.level,
              server_now_ms: cData.server_now_ms ?? clockInfo.server_now_ms ?? null,
              next_color_up: cData.next_color_up ?? clockInfo.next_color_up ?? null,
              late_registration: clockInfo.lateRegistration ?? undefined,
              pauseReason: clockInfo.pauseReason || null,
              estimatedResumeAt: clockInfo.estimatedResumeAt || null,
              estimatedResumeSecondsLeft: clockInfo.estimatedResumeSecondsLeft ?? null,
              pauseEtaReady: Boolean(clockInfo.pauseEtaReady),
              finalHands: clockInfo.finalHands || null,
              current_blinds: curBlind ? {
                small_blind: curBlind.smallBlind,
                big_blind: curBlind.bigBlind,
                ante: curBlind.ante || 0,
                duration: curBlind.duration || 0,
                is_break: Boolean(curBlind.isBreak),
                label: curBlind.label || null,
              } : {},
              next_blinds: nxtBlind ? {
                small_blind: nxtBlind.smallBlind,
                big_blind: nxtBlind.bigBlind,
                ante: nxtBlind.ante || 0,
                duration: nxtBlind.duration || 0,
                is_break: Boolean(nxtBlind.isBreak),
                label: nxtBlind.label || null,
              } : {},
              clock_state: {
                status: clockStatus,
                remaining_seconds: clockInfo.timeRemaining ?? 0,
                remaining_ms: clockInfo.remaining_ms,
                levelStartedAt: clockInfo.levelStartedAt || null,
                pausedAt: clockInfo.pausedAt || null,
                pause_reason: clockInfo.pauseReason || null,
                server_now_ms: cData.server_now_ms ?? clockInfo.server_now_ms ?? null,
                next_color_up: cData.next_color_up ?? clockInfo.next_color_up ?? null,
              },
            },
            stats: {
              total_entries: pubPayouts.total_entries ?? ((Number(mergedTourney.current_entries) || 0) + (Number(pubPayouts.total_rebuys) || 0)),
              players_remaining: mergedTourney.players_remaining ?? 0,
              total_chips: mergedTourney.total_chips_in_play ?? 0,
              prize_pool: pubPayouts.prize_pool ?? mergedTourney.actual_prizepool ?? 0,
              overlay_amount: pubPayouts.overlay_amount ?? 0,
              // Room totals the optional clock tiles read; absent on an older feed.
              bounty_pool: pubPayouts.bounty_pool,
              total_rebuys: pubPayouts.total_rebuys,
              total_addons: pubPayouts.total_addons,
              players_eliminated: pubPayouts.players_eliminated,
              last_eliminated: pubChips.last_eliminated,
              tables_active: pubPayouts.tables_active,
              payouts: asArray(pubPayouts.places),
              player_stacks: asArray(pubChips.players).map(p => ({
                name: p.player_name || 'Player',
                chips: p.chips || 0,
              })),
            },
            alerts: {
              on_break: Boolean(curBlind?.isBreak) || Boolean(clockInfo.onBreak),
              break_ends_at: clockInfo.breakEndsAt || null,
              hand_for_hand: Boolean(clockInfo.handForHand || mergedTourney.status === 'hand_for_hand'),
              final_table: mergedTourney.status === 'final_table',
              pause_reason: clockInfo.pauseReason || null,
              estimated_resume_at: clockInfo.estimatedResumeAt || null,
              final_hands: clockInfo.finalHands || null,
            },
            currentMessage: cData.currentMessage || null,
            mystery_vault: cData.wave3_telemetry?.mystery_vault,
            clock_meta: cData.clock_meta || cData.meta || (cData.mystery_bounty_reveal ? { mystery_bounty_reveal: cData.mystery_bounty_reveal } : null),
            preset: cData.preset,
            preset_rule: cData.preset_rule,
            tables: [],
          };
        }
      }

      if (signal?.aborted || readNumber < appliedRead.current) return;
      appliedRead.current = readNumber;
      if (!payload || payload.tournament?.id !== id || !payload.clock?.clock_state) {
        const errMsg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || `Unable To Load Tournament Clock (${res.status})`);
        // A confirmed removal invalidates a previous snapshot. A temporary
        // network outage must keep the last known clock instead.
        if (missingEvent) setData(null);
        if (!previewParam) markError(missingEvent ? 'EVENT_UNAVAILABLE' : 'CLOCK_UNAVAILABLE');
        setLoadError(errMsg);
        return;
      }

      setIsPublicMode(publicFallbackUsed);
      if ((publicFallbackUsed || !presetQueryParam) && payload.preset !== undefined) {
        // Explicit null clears a removed preset. Omission preserves the
        // last confirmed preset while its store is unavailable.
        loadingPresetRef.current = null;
        applyPreset(payload.preset);
        setPresetChangeAt(Number(payload.preset_rule?.next_change_ms) || null);
      } else if (!publicFallbackUsed && presetQueryParam && presetRef.current?.id !== presetQueryParam && loadingPresetRef.current?.id !== presetQueryParam) {
        fetchPreset(presetQueryParam);
      }
      if (!previewParam) markGood();
      rememberClock(payload, reqEndMs);
      setData(payload);
      setLoadError(null);
      if (!rehearsalScene && !previewParam && payload?.tournament?.id === id) {
        const saved = confirmedClock(payload, id, reqEndMs);
        if (saved) saveTvBoardSnapshot(`clock_display_${id}`, payload.tournament.venue_id, saved);
      }

      const tourney = asObject(payload.tournament);
      const clockObj = asObject(payload.clock);
      const alertsObj = asObject(payload.alerts);
      if (tourney.venue_id) setVenueId(tourney.venue_id);
      if (clockEnded(tourney.status)) {
        isRunningRef.current = false;
        clockAnchorRef.current = null;
        return;
      }

      const cs = asObject(clockObj.clock_state);
      const effectiveReqStart = payload._fallbackStartMs || reqStartMs;
      const rawServerNow = payload.server_now_ms ?? clockObj.server_now_ms ?? cs.server_now_ms;
      const drift = computeServerDrift(rawServerNow, effectiveReqStart, reqEndMs);
      if (drift) {
        serverOffsetRef.current = drift.offsetMs;
        setServerOffsetMs(drift.offsetMs);
        updateServerClockOffset(effectiveReqStart, rawServerNow, reqEndMs);
      }

      if (Number.isFinite(cs.remaining_seconds) && (cs.remaining_seconds > 0 || (cs.remaining_seconds === 0 && cs.status !== 'not_started'))) {
        if (cs.status === 'running') {
          const anchor = countdownDeadline(clockAnchorRef.current, clockObj.current_level,
            Number.isFinite(cs.remaining_ms) ? cs.remaining_ms : cs.remaining_seconds * 1000,
            reqEndMs, (drift?.oneWaySec || 0) * 1000);
          clockAnchorRef.current = anchor;
          setSeconds(countdownTick(anchor.deadline, reqEndMs).seconds);
        } else {
          clockAnchorRef.current = null;
          setSeconds(cs.remaining_seconds);
        }
      } else if (cs.remaining_seconds === 0 || cs.remaining_seconds === undefined) {
        clockAnchorRef.current = null;
        if (cs.status !== 'running') {
          const blindStructure = parseBlinds(tourney.blind_structure);
          const currentLvl = clockObj.current_level || 0;
          const levelData = blindStructure[currentLvl];
          const levelMinutes = levelData ? (levelData.duration ?? levelData.duration_minutes ?? 0) : 0;
          if (levelMinutes > 0) {
            setSeconds(levelMinutes * 60);
          }
        }
      }
      isRunningRef.current = cs.status === 'running';

      // Sound & optional Voice PA alerts - strictly edge-detected so alerts fire ONCE per transition
      const currentLevel = clockObj.current_level;
      const displayOpts = presetRef.current?.display_options || {};
      const soundPack = displayOpts.sound_pack || 'classic';
      const blindRows = parseBlinds(tourney.blind_structure);
      const currentRowObj = blindRows[currentLevel] || null;
      const onBreakNow = clockOnBreak(payload, currentRowObj);
      const breakKey = buildBreakAlertKey(currentLevel, onBreakNow);
      const isFinalTableNow = Boolean(alertsObj.final_table) || tourney.status === 'final_table';
      const isH4hNow = Boolean(alertsObj.hand_for_hand) || tourney.status === 'hand_for_hand';
      const payoutsArr = asArray(payload.stats?.payouts);
      const placesPaid = payoutsArr.length > 0 ? payoutsArr.length : Number(tourney.payout_places || 0);
      const playersRem = Number(payload.stats?.players_remaining ?? tourney.players_remaining ?? 0);
      const isBubbleNow = placesPaid > 0 && playersRem === placesPaid + 1;
      const emitMomentVenueId = tourney.venue_id || resolvedVenueId || null;

      const emitTournamentMoment = (momentPayload) => {
        if (previewParam || !emitMomentVenueId) return;
        broadcastTvSignal(emitMomentVenueId, 'tournament_moment', momentPayload);
        if (typeof window !== 'undefined') {
          try {
            window.dispatchEvent(new CustomEvent('commander-tv-tournament-moment', {
              detail: { ...momentPayload, audioHandled: true },
            }));
          } catch { /* ignore */ }
        }
      };

      const levelChanged = prevLevelRef.current !== null && currentLevel !== prevLevelRef.current;
      const enteringBreak = Boolean(breakKey && breakKey !== lastBreakAlertKeyRef.current && prevLevelRef.current !== null);
      currentLevelKeyRef.current = `${currentLevel ?? 0}:${cs.levelStartedAt || ''}`;
      isBreakNowRef.current = Boolean(onBreakNow);

      const voicePolicy = resolveTvVoicePolicy(deviceConfigRef.current, {
        now: new Date(),
        timeZone: deviceConfigRef.current?.time_zone,
      });
      const canSpeakNow = voiceEnabledRef.current && !mutedRef.current && voicePolicy.allowed;

      if (levelChanged && !onBreakNow) {
        const playedChime = displayOpts.sound_level_change !== false;
        if (playedChime) {
          playAlert('level', soundPack);
        }
        if (canSpeakNow && !onBreakNow) {
          const curBlinds = asObject(clockObj.current_blinds);
          const dispLevel = clockObj.display_level ?? (blindRows.length
            ? blindRows.slice(0, (currentLevel || 0) + 1).filter(l => !l.is_break).length
            : (currentLevel || 0) + 1);
          const sbVal = Number(curBlinds.small_blind ?? currentRowObj?.small_blind) || 0;
          const bbVal = Number(curBlinds.big_blind ?? currentRowObj?.big_blind) || 0;
          const anteVal = Number(curBlinds.ante ?? currentRowObj?.ante) || 0;
          const anteVoice = anteVal > 0
            ? (bbVal > 0 && anteVal === bbVal ? `, Big Blind Ante ${anteVal}` : `, Ante ${anteVal}`)
            : '';
          const blindSpeech = bbVal > 0 ? ` Blinds Are Now ${sbVal} And ${bbVal}${anteVoice}.` : '';
          // Voice policy already applies the device volume.
          const effectivePaVolume = voicePolicy.volume ?? 1;
          import('../../../../src/lib/commander/blindSpeechStitcher')
            .then(({ playDynamicBlindAnnouncement }) =>
              Promise.resolve(
                playDynamicBlindAnnouncement({
                  level: dispLevel,
                  smallBlind: sbVal,
                  bigBlind: bbVal,
                  ante: anteVal,
                  isBigBlindAnte: Boolean(bbVal > 0 && anteVal === bbVal),
                  voiceId: announcerVoiceRef.current,
                  locale: isSpanishLocale ? 'es' : 'en',
                  bilingual: bilingualEsRef.current,
                  chimePreset: playedChime ? 'none' : paChimePresetRef.current,
                  delayMs: playedChime ? 450 : 0,
                  eqPreset: paEqPresetRef.current,
                  volume: effectivePaVolume,
                })
              )
            )
            .catch(() => ({ played: false }))
            .then((dynamicRes) => {
              if (dynamicRes?.played) return null;
              return announceCustom(`Level ${dispLevel}.${blindSpeech}`, {
                force: true,
                playChime: false,
                delayMs: playedChime ? 450 : 0,
                clipKey: 'level_up',
                voiceId: announcerVoiceRef.current,
                volume: effectivePaVolume,
                bilingualEs: bilingualEsRef.current,
                recordedOnly: true,
                dedupeKey: `clock:${id}:level:${currentLevel}`,
              });
            })
            .catch(() => {
              playLocalWebAudioBlindChimeFallback();
            });
        }
      }
      if (breakKey && breakKey !== lastBreakAlertKeyRef.current) {
        // Fire only when entering a break (after initial load or level transition)
        if (enteringBreak) {
          const playedBreakChime = displayOpts.sound_break !== false;
          if (playedBreakChime) {
            playAlert('break', soundPack);
          }
          const breakMins = Number(currentRowObj?.duration ?? currentRowObj?.duration_minutes ?? 0);
          const curColorUp = formatColorUpLabel(currentRowObj?.color_up);
          if (canSpeakNow) {
            const durSpeech = breakMins > 0 ? ` ${breakMins} Minute Break.` : '';
            const colorSpeech = curColorUp ? ` ${curColorUp}.` : '';
            announceCustom(`Break Time.${durSpeech}${colorSpeech}`, {
              force: true,
              playChime: false,
              delayMs: playedBreakChime ? 450 : 0,
              clipKey: currentRowObj?.is_day_break ? 'bag_and_tag' : currentRowObj?.is_dinner_break ? 'dinner_break' : 'break_started',
              voiceId: announcerVoiceRef.current,
              volume: voicePolicy.volume,
              bilingualEs: bilingualEsRef.current,
              recordedOnly: true,
              dedupeKey: `clock:${id}:break:${breakKey}`,
            });
          }
          emitTournamentMoment({
            moment: curColorUp ? 'color_up' : 'break',
            tournament_name: tourney.name || '',
            duration_minutes: breakMins || undefined,
            color_up: curColorUp || undefined,
          });
        }
        lastBreakAlertKeyRef.current = breakKey;
      } else if (!breakKey) {
        lastBreakAlertKeyRef.current = null;
      }
      if (isH4hNow && !prevHandForHandRef.current && prevLevelRef.current !== null) {
        if (canSpeakNow) {
          announceCustom('Attention Players, We Are Now Hand For Hand.', {
            force: true,
            playChime: false,
            clipKey: 'hand_for_hand',
            voiceId: announcerVoiceRef.current,
            volume: voicePolicy.volume,
            bilingualEs: bilingualEsRef.current,
            recordedOnly: true,
            dedupeKey: `clock:${id}:hand_for_hand`,
          });
        }
        emitTournamentMoment({
          moment: 'hand_for_hand',
          tournament_name: tourney.name || '',
        });
      }
      if (isBubbleNow && !prevBubbleRef.current && prevLevelRef.current !== null) {
        emitTournamentMoment({
          moment: 'bubble',
          tournament_name: tourney.name || '',
          players_remaining: playersRem,
          places_paid: placesPaid,
        });
      }
      if (isFinalTableNow && !prevFinalTableRef.current && prevLevelRef.current !== null) {
        const playedFtChime = displayOpts.sound_final_table !== false;
        if (playedFtChime) {
          playAlert('final', soundPack);
        }
        if (canSpeakNow) {
          announceCustom('Final Table. Players Please Take Your Assigned Seats.', {
            force: true,
            playChime: false,
            delayMs: playedFtChime ? 450 : 0,
            clipKey: 'final_table',
            voiceId: announcerVoiceRef.current,
            volume: voicePolicy.volume,
            bilingualEs: bilingualEsRef.current,
            recordedOnly: true,
            dedupeKey: `clock:${id}:final_table`,
          });
        }
        emitTournamentMoment({
          moment: 'final_table_redraw',
          tournament_name: tourney.name || '',
        });
      }
      // Moment animations (clockMoments.js): from the same reading as the chimes and the
      // announcer above, so they start together. The ledger keeps the keys already shown
      // in this TV's storage: a reconnect or a reload never plays one again.
      if (!previewParam && !dealerView) {
        if (momentLedgerRef.current?.id !== id) {
          let storage = null;
          try { storage = window.localStorage; } catch { /* Storage blocked: memory only. */ }
          momentLedgerRef.current = { id, ledger: createClockMomentLedger(storage, id) };
          momentSnapRef.current = null;
        }
        const levelNumberNow = clockObj.display_level ?? (blindRows.length
          ? blindRows.slice(0, (currentLevel || 0) + 1).filter(l => !l.is_break).length : (currentLevel || 0) + 1);
        const curBlindsNow = asObject(clockObj.current_blinds);
        const blindsRowNow = Number(curBlindsNow.big_blind) > 0 || Number(curBlindsNow.big_bet) > 0 ? curBlindsNow : currentRowObj;
        const snap = clockMomentSnapshot({
          levelIndex: currentLevel, levelNumber: levelNumberNow,
          blindsText: blindsRowNow && !blindsRowNow.is_break ? clockBlindsText(blindsRowNow) : null,
          onBreak: onBreakNow, breakStamp: alertsObj.break_ends_at || null,
          breakMinutes: currentRowObj?.is_break ? Number(currentRowObj.duration ?? currentRowObj.duration_minutes ?? 0) : null,
          colorUp: currentRowObj?.is_break ? formatColorUpLabel(currentRowObj.color_up) : null,
          handForHand: isH4hNow, finalTable: isFinalTableNow,
          finalTableSize: asObject(tourney.settings).final_table_size || asObject(tourney.settings).table_max || 9,
          playersRemaining: payload.stats?.players_remaining ?? tourney.players_remaining ?? null,
          // The same payout ladder the board shows: the event's structure first, then the feed's places.
          placesPaid: clockPrizeRows(tourney, asObject(payload.stats)).length || placesPaid || null,
          playersEliminated: payload.stats?.players_eliminated ?? null,
          lastEliminated: payload.stats?.last_eliminated,
          started: !['scheduled', 'registration', 'registering'].includes(tourney.status),
          atMs: Date.now() + serverOffsetRef.current,
        });
        const play = stepClockMoments(momentLedgerRef.current.ledger, momentSnapRef.current, snap, clockMomentSettings(displayOpts));
        momentSnapRef.current = snap;
        if (play.length) {
          setMomentQueue(queue => [...queue, ...play].slice(-2));
          if (play.some(m => m.kind === 'in_money') && canSpeakNow) {
            announceCustom('Congratulations Players, You Are Now In The Money.', {
              force: true,
              playChime: true,
              clipKey: 'in_the_money',
              voiceId: announcerVoiceRef.current,
              volume: voicePolicy.volume,
              bilingualEs: bilingualEsRef.current,
              recordedOnly: true,
              dedupeKey: `clock:${id}:in_the_money`,
            });
          }
        }
      }
      const finalHandsNow = alertsObj.final_hands || clockObj.finalHands || cs.final_hands || asObject(tourney.settings).clock_state?.final_hands || null;
      const isFinalHandsActiveNow = Boolean(finalHandsNow?.active);
      if (isFinalHandsActiveNow && !prevFinalHandsRef.current && prevLevelRef.current !== null && canSpeakNow) {
        announceCustom(`Attention Players, Final ${finalHandsNow.total} Hands Of The Night.`, {
          force: true,
          playChime: true,
          clipKey: 'final_hands',
          voiceId: announcerVoiceRef.current,
          volume: voicePolicy.volume,
          bilingualEs: bilingualEsRef.current,
          recordedOnly: true,
          dedupeKey: `clock:${id}:final_hands:${finalHandsNow.total}`,
        });
      }
      prevFinalHandsRef.current = isFinalHandsActiveNow;
      prevHandForHandRef.current = isH4hNow;
      prevBubbleRef.current = isBubbleNow;
      const nextClockStatus = cs.status || tourney.status || null;
      if (prevClockStatusRef.current && nextClockStatus && prevClockStatusRef.current !== nextClockStatus) {
        if (canSpeakNow && !enteringBreak && !levelChanged) {
          if (prevClockStatusRef.current === 'not_started' && nextClockStatus === 'running') {
            announceCustom('Attention Players, Welcome To The Tournament. Shuffle Up And Deal.', {
              force: true,
              playChime: false,
              clipKey: 'tournament_starting',
              voiceId: announcerVoiceRef.current,
              volume: voicePolicy.volume,
              recordedOnly: true,
              dedupeKey: `clock:${id}:started`,
            });
          } else if (nextClockStatus === 'paused' && !onBreakNow) {
            announceCustom('Attention Players, The Tournament Clock Is Now Paused.', {
              force: true,
              playChime: false,
              clipKey: 'clock_paused',
              voiceId: announcerVoiceRef.current,
              volume: voicePolicy.volume,
              recordedOnly: true,
              dedupeKey: `clock:${id}:paused:${cs.pausedAt || currentLevel}`,
            });
          } else if (prevClockStatusRef.current === 'paused' && nextClockStatus === 'running') {
            announceCustom('Attention Players, The Tournament Clock Has Resumed.', {
              force: true,
              playChime: false,
              clipKey: 'clock_resumed',
              voiceId: announcerVoiceRef.current,
              volume: voicePolicy.volume,
              recordedOnly: true,
              dedupeKey: `clock:${id}:resumed:${currentLevel}`,
            });
          }
        }
      }
      prevClockStatusRef.current = nextClockStatus;
      prevFinalTableRef.current = isFinalTableNow;
      prevLevelRef.current = currentLevel;
    } catch (err) {
      if (!signal?.aborted && readNumber >= appliedRead.current && err.name !== 'AbortError') {
        appliedRead.current = readNumber;
        console.warn(err);
        if (!previewParam) markError('CLOCK_DISCONNECTED');
        setLoadError('Connection Error Loading Tournament Clock.');
      }
    }
  }, [id, rehearsalScene, presetQueryParam, applyPreset, fetchPreset, playAlert, rememberClock, previewParam, markGood, markError]);

  // Initial fetch
  useEffect(() => {
    if (!router.isReady || !id) return;
    const controller = new AbortController();
    if (!previewParam) {
      try {
        const saved = JSON.parse(sessionStorage.getItem('commander_last_confirmed_clock'));
        if (saved?.eventId === id && Number.isFinite(saved.confirmedAt) && Number.isFinite(saved.seconds)) setConfirmed(saved);
      } catch { /* No usable saved clock. */ }
    }
    fetchData(controller.signal);
    const disconnected = () => {
      appliedRead.current = ++nextRead.current;
      if (!previewParam) markError('CLOCK_DISCONNECTED');
      setLoadError('Clock Connection Lost.');
    };
    window.addEventListener('offline', disconnected);
    const onVisibilityWake = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        fetchData();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityWake);
    }
    return () => {
      controller.abort();
      appliedRead.current = ++nextRead.current;
      window.removeEventListener('offline', disconnected);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityWake);
      }
    };
  }, [router.isReady, id, previewParam, fetchData, markError]);

  // Primary PA TV: poll Room PA Scheduler every 20s and enqueue due announcements at PROMO priority
  useEffect(() => {
    if (previewParam || rehearsalScene || dealerView || paScheduledAnnouncements.length === 0) return undefined;
    const isPrimaryPaTv = Boolean(
      deviceConfig?.is_primary_pa
      || deviceConfig?.config?.primary_pa
      || deviceConfig?.config?.audio_profile?.primary_pa
      || !deviceId
    );
    if (!isPrimaryPaTv) return undefined;
    const runSchedulerCheck = () => {
      if (!voiceEnabledRef.current || mutedRef.current) return;
      if (!Array.isArray(paScheduledAnnouncements) || paScheduledAnnouncements.length === 0) return;
      import('../../../../src/lib/commander/paScheduler')
        .then(({ findDueScheduledAnnouncements }) => {
          if (!voiceEnabledRef.current || mutedRef.current) return;
          const nowDate = new Date(Date.now() + serverOffsetRef.current);
          const due = findDueScheduledAnnouncements(
            paScheduledAnnouncements,
            nowDate,
            deviceConfig?.time_zone || null,
            firedScheduledIdsRef.current
          );
          for (const item of asArray(due)) {
            const key = item.fireKey || `${item.id || item.label}:${Math.floor(nowDate.getTime() / 60000)}`;
            if (firedScheduledIdsRef.current.has(key)) continue;
            firedScheduledIdsRef.current.add(key);
            if (item?.message || item?.clip_key) {
              announceCustom(item.message || item.label || 'Room Announcement', {
                force: true,
                preferClip: Boolean(item.clip_key),
                ...(item.clip_key ? { clipKey: item.clip_key } : {}),
                priority: PA_PRIORITY.PROMO,
                voiceId: announcerVoiceRef.current,
                dedupeKey: `pa_sched:${key}`,
              });
            }
          }
        })
        .catch(() => {});
    };
    runSchedulerCheck();
    const timer = setInterval(runSchedulerCheck, 20000);
    return () => clearInterval(timer);
  }, [previewParam, rehearsalScene, dealerView, paScheduledAnnouncements, deviceConfig, deviceId]);

  // A cold start can fail before the response identifies the venue. Retry
  // while it is unknown, then hand polling to the established venue sync.
  useEffect(() => {
    if (!router.isReady || !id || rehearsalScene || venueId || !loadError) return;
    const controller = new AbortController();
    let inFlight = false;
    const timer = setInterval(() => {
      if (!navigator.onLine || inFlight) return;
      inFlight = true;
      fetchData(controller.signal).finally(() => { inFlight = false; });
    }, CLOCK_SYNC_FAST_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [router.isReady, id, rehearsalScene, venueId, loadError, fetchData]);

  useCommanderSync(rehearsalScene ? null : venueId, (entity) => {
    if (rehearsalScene) return;
    fetchData();
    // An explicit preview preset keeps its identity, but still receives saved colors.
    if (entity === 'tournaments' && presetQueryParam) fetchPreset(presetQueryParam);
  }, {
    entities: ['tournaments'],
    poll: { fastMs: CLOCK_SYNC_FAST_MS, slowMs: 15000 }
  });

  // A new per-TV preset choice (device settings) is read at once, not at the next poll.
  const tvPresetSeen = useRef(tvPresetId);
  useEffect(() => {
    if (tvPresetSeen.current === tvPresetId) return;
    tvPresetSeen.current = tvPresetId;
    if (router.isReady && id && !rehearsalScene) fetchData();
  }, [tvPresetId, router.isReady, id, rehearsalScene, fetchData]);

  // Scheduled Layouts (2026-12-13): read the feed again the moment a schedule
  // window starts or ends, so the screen changes preset at the boundary
  // without a reload. One timer per boundary; the regular sync still runs.
  useEffect(() => {
    if (!presetChangeAt || rehearsalScene || previewParam) return undefined;
    const wait = presetChangeAt - (Date.now() + serverOffsetRef.current) + 750;
    if (wait > 2 ** 31 - 1) return undefined;
    const timer = setTimeout(() => { fetchData(); }, Math.max(250, wait));
    return () => clearTimeout(timer);
  }, [presetChangeAt, rehearsalScene, previewParam, fetchData]);

  // Millisecond lockstep countdown tick aligned to the server's wall-clock second
  // boundary so multiple wall TVs flip digits simultaneously while waking 1x/sec.
  useEffect(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    let cancelled = false;
    const status = ended ? null : data?.clock?.clock_state?.status;
    isRunningRef.current = status === 'running';
    if (!loadError && status === 'running') {
      const scheduleNext = () => {
        if (cancelled || !isRunningRef.current) return;
        const anchor = clockAnchorRef.current;
        if (Number.isFinite(anchor?.deadline)) {
          const computed = countdownTick(anchor.deadline, Date.now()).seconds;
          const prevSec = prevTickSecRef.current;
          const lvlKey = currentLevelKeyRef.current;
          const cfg = deviceConfigRef.current;
          const warning = prevSec != null && ((prevSec > 60 && computed <= 60) ||
            (prevSec > 30 && computed <= 30) || (prevSec > 10 && computed <= 10));
          const inQuiet = warning && isWithinTvQuietHours(cfg?.config?.audio_profile?.quiet_hours, new Date(), cfg?.time_zone);
          if (computed > 65 && warned60Ref.current === lvlKey) warned60Ref.current = null;
          if (computed > 35 && warned30Ref.current === lvlKey) warned30Ref.current = null;
          if (computed > 15 && warned10Ref.current === lvlKey) warned10Ref.current = null;
          if (warning && !mutedRef.current && !inQuiet && prevSec !== null) {
            if (prevSec > 60 && computed <= 60 && computed > 30 && warned60Ref.current !== lvlKey) {
              warned60Ref.current = lvlKey;
              playTone({ freq: 784, duration: 0.14, gain: 0.14, force: true });
              const vPolicy = resolveTvVoicePolicy(cfg, { now: new Date(), timeZone: cfg?.time_zone });
              if (voiceEnabledRef.current && vPolicy.allowed) {
                const onBrk = isBreakNowRef.current;
                announceCustom(
                  onBrk ? 'One Minute Remaining In Break. Players Please Take Your Seats.' : 'One Minute Remaining In The Current Level.',
                  {
                    force: true,
                    playChime: false,
                    delayMs: 300,
                    clipKey: onBrk ? 'break_one_minute' : 'one_minute_warning',
                    voiceId: announcerVoiceRef.current,
                    volume: vPolicy.volume,
                    bilingualEs: onBrk ? bilingualEsRef.current : false,
                    recordedOnly: true,
                    dedupeKey: `clock:${id}:1min:${lvlKey}`,
                  }
                );
              }
            }
            if (prevSec > 30 && computed <= 30 && computed > 10 && warned30Ref.current !== lvlKey) {
              warned30Ref.current = lvlKey;
              playTone({ freq: 880, duration: 0.14, gain: 0.16, force: true });
            }
            if (prevSec > 10 && computed <= 10 && computed > 0 && warned10Ref.current !== lvlKey) {
              warned10Ref.current = lvlKey;
              playTone({ freq: 1174.66, duration: 0.18, gain: 0.2, force: true });
              const vPolicy10 = resolveTvVoicePolicy(cfg, { now: new Date(), timeZone: cfg?.time_zone });
              if (voiceEnabledRef.current && vPolicy10.allowed) {
                announceCustom('Ten Seconds Remaining.', {
                  force: true,
                  playChime: false,
                  delayMs: 220,
                  clipKey: 'ten_seconds_warning',
                  voiceId: announcerVoiceRef.current,
                  volume: vPolicy10.volume,
                  recordedOnly: true,
                  dedupeKey: `clock:${id}:10sec:${lvlKey}`,
                });
              }
            }
          }
          prevTickSecRef.current = computed;
          pulse.publish(computed);
          if (!isolateTicks.current || clockBoundary(prevSec, computed)) {
            setPageSeconds(computed);
            setNowMs(Date.now());
          }
        }
        const delay = anchor ? Math.max(5, countdownTick(anchor.deadline, Date.now()).delay) : 1000;
        timerRef.current = setTimeout(scheduleNext, delay);
      };
      scheduleNext();
    }
    return () => {
      cancelled = true;
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [data?.clock?.clock_state?.status, data?.clock?.current_level, data?.clock?.clock_state?.remaining_ms, loadError, ended]);

  // Keep Fire TV remote navigation. The approved board scrolls payouts by
  // default; a remote page selection lets the viewer inspect a six-place group.
  const totalPayoutCount = useMemo(() => {
    const tObj = asObject(data?.tournament);
    const sObj = asObject(data?.stats);
    const list = clockPrizeRows(tObj, sObj);
    const rem = sObj.players_remaining ?? 0;
    return rem > 0 ? Math.min(list.length, rem) : list.length;
  }, [data]);
  const payoutPageCount = Math.max(1, Math.ceil(totalPayoutCount / 6));

  useEffect(() => {
    setPayoutPage((prev) => (prev >= payoutPageCount ? 0 : prev));
  }, [payoutPageCount]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onRemoteNav = (event) => {
      const dir = event?.detail?.direction;
      if (dir !== 'next' && dir !== 'prev') return;
      const list = rotationEnabled && rotationScreens.length > 0 ? rotationScreens : [SCREENS.CLOCK];
      if (list.length > 1) {
        setActiveScreen((curr) => {
          const idx = list.indexOf(curr);
          const nextIdx = dir === 'next'
            ? (idx + 1) % list.length
            : (idx - 1 + list.length) % list.length;
          return list[nextIdx];
        });
      } else if (payoutPageCount > 1) {
        setPayoutPage((prev) => (dir === 'next'
          ? (prev + 1) % payoutPageCount
          : (prev - 1 + payoutPageCount) % payoutPageCount));
      }
    };
    window.addEventListener('commander-tv-remote-nav', onRemoteNav);
    return () => window.removeEventListener('commander-tv-remote-nav', onRemoteNav);
  }, [rotationEnabled, rotationScreens, payoutPageCount]);

  // Director-gated remote & keyboard shortcut: Space or hardware MediaPlayPause
  // toggles Pause/Resume directly on the clock display (suppressed on public/paired TVs).
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const allowShortcut = Boolean(canDirectClock && !previewParam && !isPublicMode && !router.query.device_id);
    if (!allowShortcut) return undefined;
    const onKeyDown = (e) => {
      if (e.repeat || actionLoading || isHardwareWedgeBurstActive()) return;
      const tag = (e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || tag === 'button' || tag === 'a' || e.target?.isContentEditable) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.code === 'Space' || e.key === 'MediaPlayPause' || e.key === 'MediaPause' || e.key === 'MediaPlay') {
        e.preventDefault();
        const csObj = asObject(data?.clock?.clock_state);
        const tObj = asObject(data?.tournament);
        const running = csObj.status === 'running';
        const notStarted = csObj.status === 'not_started' || (['scheduled', 'registration', 'registering'].includes(tObj.status) && !csObj.levelStartedAt);
        const act = running ? 'pause' : (notStarted ? 'start' : 'resume');
        clockActionRef.current?.(act);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [canDirectClock, previewParam, isPublicMode, router.query.device_id, actionLoading, data?.clock?.clock_state, data?.tournament]);

  // Auto-follow return: when launched from /commander/displays/live-clock (?auto_follow=1),
  // hand back cleanly to live-clock once this tournament completes, is cancelled,
  // or becomes unavailable (e.g. deleted) so the TV picks up the next event.
  const returnUrl = tvClockUrl({ venueId: resolvedVenueId, deviceId: deviceId || router.query.device_id, query: router.query });
  useEffect(() => {
    if (!followsRoom || !resolvedVenueId) return undefined;
    const shouldReturn = (ended && data?.tournament?.id === id) || (Boolean(loadError) && !data?.tournament?.id);
    if (!shouldReturn) return undefined;
    let active = true;
    const timer = setTimeout(async () => {
      const opened = await router.replace(returnUrl).catch(() => false);
      if (!opened && active) window.location.replace(returnUrl);
    }, 15000);
    return () => { active = false; clearTimeout(timer); };
  }, [followsRoom, router, ended, id, data?.tournament?.id, loadError, resolvedVenueId, returnUrl]);

  // Auto-advance level when timer hits 0 (suppressed in ?preview=1 iframe mode or public read-only TV mode)
  useEffect(() => {
    if (ended || followsRoom || previewParam || isPublicMode || loadError || router.query.device_id || data?.tournament?.id !== id) return;
    if (seconds === 0 && isRunningRef.current && !actionLoading && data?.clock?.clock_state?.status === 'running') {
      const blindStructure = parseBlinds(data?.tournament?.blind_structure);
      const currentLevelIdx = data?.clock?.current_level ?? 0;
      const isLastLevel = currentLevelIdx >= blindStructure.length - 1;

      isRunningRef.current = false;

      if (isLastLevel) {
        const lastRow = blindStructure[currentLevelIdx];
        const lastLevelDuration = lastRow?.duration ?? lastRow?.duration_minutes ?? 20;
        setSeconds(lastLevelDuration * 60);
      }

      clockAction('next_level', isLastLevel, { from_level: currentLevelIdx }).then((ok) => {
        if (!ok) {
          // Do not permanently freeze the display at 0:00 if auto-advance fails transiently
          if (autoAdvanceRetryRef.current) clearTimeout(autoAdvanceRetryRef.current);
          autoAdvanceRetryRef.current = setTimeout(() => {
            isRunningRef.current = true;
            fetchData();
          }, 3000);
        }
      });
    }
  }, [ended, followsRoom, previewParam, isPublicMode, loadError, router.query.device_id, seconds, actionLoading, data?.clock?.clock_state?.status]);

  // Hand timer tick
  useEffect(() => {
    if (handTimerRef.current) clearInterval(handTimerRef.current);
    if (handTimerActive && handTimerSeconds > 0) {
      handTimerRef.current = setInterval(() => {
        setHandTimerSeconds(prev => {
          if (prev <= 1) {
            setHandTimerActive(false);
            playAlert('break', preset?.display_options?.sound_pack || 'classic');
            return 0;
          }
          return prev - 1;
        });
      }, 1000);
    }
    return () => { if (handTimerRef.current) clearInterval(handTimerRef.current); };
  }, [handTimerActive, handTimerSeconds, playAlert, preset]);

  // Room PA voice announcement for template milestones (Dinner Break, Bag & Tag, Color Up, Late Reg Closing).
  // Kept unconditionally above all early returns to obey React's Rules of Hooks.
  const lastSpokenCueRef = useRef(null);
  useEffect(() => {
    const tObj = data?.tournament;
    if (!tObj || tObj.id !== id) return;
    const mutedNow = Boolean(isMuted || mutedParam || previewParam || isTvSecondaryAudioMuted(deviceConfig));
    const voiceEnabledNow = Boolean(
      !mutedNow && (voiceOverride !== null ? voiceOverride : clockVoiceRequested(voiceParam, preset?.display_options?.voice_announcements))
    );
    if (!voiceEnabledNow) return;
    const structure = parseBlinds(tObj.blind_structure);
    const lvlIdx = data?.clock?.current_level || 0;
    const rowNow = structure[lvlIdx] || null;
    const playLvl = data?.clock?.display_level ?? (structure.length
      ? structure.slice(0, lvlIdx + 1).filter(l => !l.is_break).length
      : lvlIdx + 1);
    const cue = getMilestoneAnnouncement({
      currentRow: rowNow,
      nextRow: structure[lvlIdx + 1] || null,
      secondsRemaining: seconds ?? data?.clock?.clock_state?.remaining_seconds ?? 0,
      currentPlayLevel: playLvl,
      lateRegLevels: Number(tObj.late_registration_levels) || 0,
      flightLabel: tObj.flight_label || tObj.settings?.flight_label || '',
    });
    // The transition handler owns break audio. A second milestone call
    // here used to interrupt the recorded announcement with browser speech.
    if (!cue?.spokenText || rowNow?.is_break) return;
    const cueKey = `${lvlIdx}:${cue.type}`;
    if (lastSpokenCueRef.current === cueKey) return;
    lastSpokenCueRef.current = cueKey;
    const voiceIdNow = resolveEffectiveDisplayVoice({
      overrideVoice: announcerVoiceOverride,
      queryVoice: typeof router.query.voice === 'string' ? router.query.voice : null,
      queryVoiceId: typeof router.query.voice_id === 'string' ? router.query.voice_id : null,
      voiceRouting: data?.voiceRouting || data?.voice_routing || venueVoiceRouting,
      deviceConfig,
      presetVoice: preset?.display_options?.announcer_voice,
      tournamentType: tObj.tournament_type || tObj.settings?.tournament_type,
      isSpanishLocale,
      dataDefaultVoice: data?.defaultAnnouncerVoice || data?.default_announcer_voice,
      venueDefaultVoice,
      localVoice: localAnnouncerVoice,
    });
    const isRegClosingCue = /registration|late\s+reg/i.test(String(cue.type || cue.spokenText || ''));
    announceCustom(cue.spokenText, {
      recordedOnly: true,
      voiceEnabled: true,
      muted: mutedNow,
      voiceId: voiceIdNow,
      ...(isRegClosingCue ? { clipKey: 'registration_closing', bilingualEs: isBilingualAudio } : {}),
    });
  }, [
    data, id, seconds, isMuted, mutedParam, previewParam, deviceConfig,
    voiceOverride, voiceParam, preset, announcerVoiceOverride, router.query.voice, router.query.voice_id,
    localAnnouncerVoice, venueDefaultVoice, venueVoiceRouting, isSpanishLocale, isBilingualAudio,
  ]);

  // Clock action handler - returns true on success/409, false on failure
  const clockAction = async (action, skipSecondsOverride = false, extraBody = {}) => {
    if (ended || followsRoom || !id || actionLoading || previewParam || isPublicMode || router.query.device_id || loadError || data?.tournament?.id !== id) return false;
    setActionLoading(true);
    setActionError(null);
    try {
      const pausePayload = action === 'pause'
        ? {
            client_paused_at: extraBody.client_paused_at || new Date(Date.now() + serverOffsetRef.current).toISOString(),
            idempotency_key: extraBody.idempotency_key || `display-${id}-pause-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          }
        : {};
      const res = await commanderFetch(`/api/commander/tournaments/${id}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...pausePayload, ...extraBody })
      });
      if (res.status === 409) {
        fetchData();
        setActionLoading(false);
        return true;
      }
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        const errMsg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || `Clock Action Failed (${res.status})`);
        setActionError(errMsg);
        setActionLoading(false);
        return false;
      }
      const refreshStartMs = Date.now();
      const res2 = await commanderFetch(
        `/api/commander/tournaments/${id}/floor-view?include=tournament,clock,stats,stacks,alerts,tables`,
        {}
      );
      if (res2.ok) {
        const json2 = await res2.json().catch(() => null);
        const refreshEndMs = Date.now();
        if (json2?.success) {
          const payload2 = apiData(json2);
          rememberClock(payload2, refreshEndMs);
          setData(payload2);
          const clock2 = asObject(payload2.clock);
          const cs = asObject(clock2.clock_state);
          const rawSrv = payload2.server_now_ms ?? clock2.server_now_ms ?? cs.server_now_ms;
          const drift2 = computeServerDrift(rawSrv, refreshStartMs, refreshEndMs);
          if (drift2) {
            serverOffsetRef.current = drift2.offsetMs;
            setServerOffsetMs(drift2.offsetMs);
          }
          if (!skipSecondsOverride && cs.remaining_seconds !== undefined && cs.remaining_seconds > 0) {
            clockAnchorRef.current = cs.status === 'running'
              ? countdownDeadline(null, clock2.current_level, cs.remaining_ms ?? cs.remaining_seconds * 1000,
                refreshEndMs, (drift2?.oneWaySec || 0) * 1000) : null;
            setSeconds(clockAnchorRef.current ? countdownTick(clockAnchorRef.current.deadline, refreshEndMs).seconds : cs.remaining_seconds);
          } else if (cs.status !== 'running') {
            clockAnchorRef.current = null;
          }
          isRunningRef.current = cs.status === 'running';
        }
      }
      broadcastChange('tournaments');
      // Run fetchData edge-detection so transition chimes/voice fire immediately without waiting for the next poll.
      fetchData();
      setActionLoading(false);
      return true;
    } catch (err) {
      console.warn('Clock action error:', err);
      setActionError('Clock Action Failed. Retrying Sync...');
      setActionLoading(false);
      return false;
    }
  };
  clockActionRef.current = clockAction;

  const toggleControls = (e) => {
    e.stopPropagation();
    if (!previewParam && !isPublicMode && !isFullscreenActive(document, window)) {
      requestElementFullscreen(document.documentElement);
    }
    setShowControls(prev => !prev);
    if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current);
    controlsTimeoutRef.current = setTimeout(() => setShowControls(false), 12000);
  };

  const toggleRotationScreen = (screenKey) => {
    rotationUserTouchedRef.current = true;
    setRotationScreens((prev) => {
      if (prev.includes(screenKey)) {
        if (prev.length <= 1) return prev; // Keep at least one screen
        return prev.filter((k) => k !== screenKey);
      }
      return [...prev, screenKey];
    });
  };

  const goFullscreen = () => {
    if (!previewParam) requestElementFullscreen(document.documentElement);
  };

  // Room records for the tiles a saved layout places; nothing is read for a layout without them.
  const blindStructure = parseBlinds(data?.tournament?.blind_structure);
  const currentLevelIdx = data?.clock?.current_level || 0;
  const currentRow = blindStructure[currentLevelIdx] || null;
  const isBreak = clockOnBreak(data, currentRow);
  const visibleScreen = isBreak && rotationEnabled ? SCREENS.CLOCK : activeScreen;
  const tileFeeds = useClockTileFeeds({
    tournamentId: id && data?.tournament?.id === id ? id : null,
    venueId: data?.tournament?.venue_id ?? venueId,
    layout: preset?.display_options?.layout,
    screens: preset?.display_options?.screens,
    onBreak: isBreak,
    refreshKey: `${data?.stats?.players_remaining ?? ''}.${data?.stats?.total_entries ?? ''}`,
  });


  const publicPageUrl = publicOrigin && id
    ? `${publicOrigin}/commander/tournaments/${id}/public`
    : '';
  // Phase 5 (2026-12-13): the clock QR opens the phone view; the public page stays reachable from it and elsewhere.
  const phonePageUrl = publicOrigin && id
    ? `${publicOrigin}/commander/tournaments/${id}/phone`
    : '';

  if (loadError && (!data || data.tournament?.id !== id)) {
    return (
      <>
        <SEOHead title="Commander - Clock Display" description="Club Commander Poker Room Management Tool." noindex={true} />
        <TvDisplayShell
          screenName="Tournament Clock"
          venueId={resolvedVenueId}
          deviceId={deviceId}
          deviceConfig={deviceConfig}
          queryOrientation={router.query.orientation}
          staleLabel={staleLabel}
          isPreview={previewParam}
          skipOverlays={previewParam || Boolean(rehearsalScene)}
        >
        <div style={S.loading}>
          <div style={{ textAlign: 'center', maxWidth: 480, padding: 32, background: '#0A1829', border: '2px solid #445E77', borderRadius: 16 }}>
            <p style={{ color: '#EF4444', fontSize: 22, fontWeight: 700, marginBottom: 12 }}>Clock Display Unavailable</p>
            <p style={{ color: '#BDD0E2', fontSize: 16, marginBottom: 24 }}>{loadError}</p>
            {lastConfirmed && !previewParam && (
              <div role="status">
                <p>{lastConfirmed.name} · Last Confirmed {new Date(lastConfirmed.confirmedAt).toLocaleString()}</p>
                <p role="timer" aria-label="Last Confirmed Countdown">{formatClock(lastConfirmed.seconds)}</p>
                {lastConfirmed.status && <p>{lastConfirmed.status}</p>}
              </div>
            )}
            <SatinButton variant="primary"
              type="button"
              onClick={() => fetchData()}
              style={{ padding: '12px 28px', borderRadius: 10, border: '2px solid #1054AE', color: '#FFFFFF', fontSize: 16, fontWeight: 700, cursor: 'pointer' }}
            >
              Try Again
            </SatinButton>
          </div>
        </div>
        </TvDisplayShell>
      </>
    );
  }

  if (!data || data.tournament?.id !== id) {
    return (
      <>
        <SEOHead title="Commander - Clock Display" description="Club Commander Poker Room Management Tool." noindex={true} />
        <TvDisplayShell
          screenName="Tournament Clock"
          venueId={resolvedVenueId}
          deviceId={deviceId}
          deviceConfig={deviceConfig}
          queryOrientation={router.query.orientation}
          staleLabel={staleLabel}
          isPreview={previewParam}
          skipOverlays={previewParam || Boolean(rehearsalScene)}
        >
        <div style={S.loading}>
          <p style={{ color: '#FFFFFF', fontSize: 24, fontFamily: 'Inter, sans-serif' }}>Loading Tournament Clock...</p>
        </div>
        </TvDisplayShell>
      </>
    );
  }

  const t = asObject(data.tournament);
  const venueBrand = venueDisplayBrand({ id:t.venue_id, name:t.venue_name, logo_url:t.venue_logo_url }, resolvedVenueId);
  const clock = asObject(data.clock);
  const stats = asObject(data.stats);
  const alerts = asObject(data.alerts);
  const tablesList = asArray(data.tables);

  // Honor settings.clock_color when no preset overrides theme.background
  const clockColorKey = t.clock_color || t.settings?.clock_color || 'navy';
  const colorBg = CLOCK_COLOR_BACKGROUNDS[clockColorKey] || DEFAULT_THEME.background;
  const rawTheme = {
    ...DEFAULT_THEME,
    background: colorBg,
    ...(preset?.theme || {}),
  };
  const roomTheme = {
    background: normalizeSdColor(rawTheme.background, DEFAULT_THEME.background),
    text: normalizeSdColor(rawTheme.text, DEFAULT_THEME.text),
    accent: normalizeSdColor(rawTheme.accent, DEFAULT_THEME.accent),
    blinds: normalizeSdColor(rawTheme.blinds, DEFAULT_THEME.blinds),
    headerBg: rawTheme.headerBg || DEFAULT_THEME.headerBg,
  };

  const displayOpts = {
    ...DEFAULT_CLOCK_DISPLAY_OPTIONS,
    ...(preset?.display_options || {}),
  };

  // Chip leaders - copy before sort so state is never mutated in place
  const chipLeaders = [...asArray(stats.player_stacks)]
    .filter(p => p.chips > 0)
    .sort((a, b) => (b.chips || 0) - (a.chips || 0))
    .slice(0, 20);

  const blinds = asObject(clock.current_blinds);
  const nextBlinds = asObject(clock.next_blinds);
  const afterBreakBlinds = clock.after_break_blinds || null;
  const clockState = asObject(clock.clock_state);

  // Active staff floor announcement banner (from message.js)
  const effectiveNowMs = nowMs ? (running ? Date.now() : nowMs) + serverOffsetMs : nowMs;
  const currentMessage = data.currentMessage || clockState.current_message || null;
  const messageActive = Boolean(
    currentMessage &&
    currentMessage.text &&
    (!currentMessage.expires_at || !effectiveNowMs || new Date(currentMessage.expires_at).getTime() > effectiveNowMs)
  );
  const messageStyleMap = {
    alert: { bg: 'rgba(239, 68, 68, 0.28)', border: '#EF4444', badge: 'Alert' },
    hand_for_hand: { bg: 'rgba(239, 68, 68, 0.28)', border: '#EF4444', badge: 'Hand-For-Hand' },
    break_table: { bg: 'rgba(16, 84, 174, 0.22)', border: '#1054AE', badge: 'Table Break' },
    info: { bg: 'rgba(16, 84, 174, 0.22)', border: '#1054AE', badge: 'Notice' },
    announcement: { bg: 'rgba(16, 84, 174, 0.28)', border: '#1054AE', badge: 'Announcement' },
  };
  const msgStyle = messageStyleMap[currentMessage?.type] || messageStyleMap.announcement;

  // B-30 (2026-12-07): a manual break shows its own countdown instead of the
  // frozen level timer, so the room can see when play resumes.
  const manualBreakEndsMs = isBreak && alerts.break_ends_at ? new Date(alerts.break_ends_at).getTime() : NaN;
  const manualBreakSeconds = Number.isFinite(manualBreakEndsMs) && effectiveNowMs
    ? Math.max(0, Math.ceil((manualBreakEndsMs - effectiveNowMs) / 1000))
    : null;
  const liveSeconds = manualBreakSeconds ?? seconds ?? clockState.remaining_seconds ?? 0;
  const displaySeconds = loadError && lastConfirmed ? lastConfirmed.seconds : liveSeconds;
  const isH4H = Boolean(alerts.hand_for_hand) || t.status === 'hand_for_hand';
  const currentLevel = clock.display_level ?? (blindStructure.length
    ? blindStructure.slice(0, currentLevelIdx + 1).filter(l => !l.is_break).length
    : currentLevelIdx + 1);

  const totalEntries = stats.total_entries || 0;
  const playersIn = stats.players_remaining ?? 0;
  const totalChips = stats.total_chips || totalEntries * (t.starting_chips || 1500);
  const avgStack = playersIn > 0 ? Math.round(totalChips / playersIn) : 0;
  const prizePool = stats.prize_pool || 0;
  const payouts = clockPrizeRows(t, stats);
  const remainingPayouts = playersIn > 0 ? payouts.filter((_, i) => i < playersIn) : payouts;

  // Next break calculation
  let nextBreakSec = clockState.next_break_seconds;
  if (!nextBreakSec && blindStructure.length > 0) {
    const hasFutureBreak = blindStructure.some((l, i) => i > currentLevelIdx && l.is_break);
    if (hasFutureBreak) {
      let secsUntilBreak = displaySeconds;
      for (let i = currentLevelIdx + 1; i < blindStructure.length; i++) {
        if (blindStructure[i].is_break) break;
        secsUntilBreak += (blindStructure[i].duration ?? blindStructure[i].duration_minutes ?? 0) * 60;
      }
      nextBreakSec = secsUntilBreak > 0 ? secsUntilBreak : null;
    } else {
      nextBreakSec = null;
    }
  }

  const prizeAmounts = payouts.map(p => resolvePayoutAmount(p, prizePool));
  const playAction = resolveClockPlayAction(t.status, clockState.status);
  const playLabel = playAction === 'pause' ? 'Pause' : playAction === 'start' ? 'Start Clock' : 'Resume';
  const headerPlayLabel = playAction === 'pause' ? 'Pause Clock' : playAction === 'start' ? 'Start Clock' : 'Resume Clock';
  const showDirectClockActions = !followsRoom && !previewParam && !isPublicMode && !router.query.device_id && canDirectClock && !['completed', 'cancelled'].includes(t.status);

  const chipDenoms = asArray(displayOpts.chip_denominations);



  const nextColorUpLabel = resolveNextColorUp(clock, clockState, blindStructure, currentLevelIdx, data.next_color_up);
  const colorUpDetails = data?.colorUpDetails || data?.color_up_details || clock?.colorUpDetails || clockState?.color_up_details || null;

  const secondaryAudioMuted = isTvSecondaryAudioMuted(deviceConfig);
  const currentVoicePolicy = resolveTvVoicePolicy(deviceConfig);
  const effectiveMuted = isMuted || mutedParam || previewParam || secondaryAudioMuted;
  const chestVolume = effectiveMuted || !currentVoicePolicy.allowed
    || String(displayOpts.sound_pack || '').toLowerCase() === 'silent'
    || isWithinTvQuietHours(deviceConfig?.config?.audio_profile?.quiet_hours, new Date(), deviceConfig?.time_zone)
    ? 0 : currentVoicePolicy.volume;
  const effectiveVoiceOn = Boolean(
    !effectiveMuted && currentVoicePolicy.allowed && (voiceOverride !== null ? voiceOverride : clockVoiceRequested(voiceParam, displayOpts.voice_announcements))
  );
  const effectiveAnnouncerVoice = resolveEffectiveDisplayVoice({
    overrideVoice: announcerVoiceOverride,
    queryVoice: typeof router.query.voice === 'string' ? router.query.voice : null,
    queryVoiceId: typeof router.query.voice_id === 'string' ? router.query.voice_id : null,
    voiceRouting: data?.voiceRouting || data?.voice_routing || venueVoiceRouting,
    deviceConfig,
    presetVoice: displayOpts.announcer_voice,
    tournamentType: t.tournament_type || t.settings?.tournament_type,
    isSpanishLocale,
    dataDefaultVoice: data?.defaultAnnouncerVoice || data?.default_announcer_voice,
    venueDefaultVoice,
    localVoice: localAnnouncerVoice,
  });
  const baseVoiceMeta = getAnnouncerVoiceMeta(effectiveAnnouncerVoice);
  const activeVoiceMeta = effectiveAnnouncerVoice === 'mateo' && baseVoiceMeta?.id !== 'mateo'
    ? { id: 'mateo', label: 'Mateo' }
    : baseVoiceMeta;
  const isClockPausedNow = (clockState.status === 'paused' || t.status === 'paused') && !isBreak && !['scheduled', 'registration', 'registering'].includes(t.status);
  const pauseReasonDisplay = isClockPausedNow
    ? (alerts.pause_reason || clockState.pause_reason || clock.pauseReason || null)
    : null;
  const rawFinalHands = alerts.final_hands || clock.finalHands || clockState.final_hands || t.settings?.clock_state?.final_hands || null;
  const activeFinalHands = rawFinalHands?.active ? rawFinalHands : null;
  const rawEstimatedResumeAt = alerts.estimated_resume_at || clock.estimatedResumeAt || clockState.estimated_resume_at || t.settings?.clock_state?.estimated_resume_at || null;
  const estimatedResumeMs = rawEstimatedResumeAt ? new Date(rawEstimatedResumeAt).getTime() : NaN;
  const pauseEtaSecondsLeft = isClockPausedNow
    ? (Number.isFinite(estimatedResumeMs) && effectiveNowMs
      ? Math.max(0, Math.floor((estimatedResumeMs - effectiveNowMs) / 1000))
      : (clock.estimatedResumeSecondsLeft !== null && clock.estimatedResumeSecondsLeft !== undefined && Number.isFinite(Number(clock.estimatedResumeSecondsLeft))
        ? Math.max(0, Math.floor(Number(clock.estimatedResumeSecondsLeft)))
        : null))
    : null;
  const pauseEtaDisplay = isClockPausedNow
    ? (pauseEtaSecondsLeft !== null && pauseEtaSecondsLeft > 0
      ? `${tr('Resumes In')} ${formatClock(pauseEtaSecondsLeft)}`
      : tr('Awaiting TD Resume'))
    : null;
  const finalHandsDisplay = activeFinalHands
    ? `FINAL ${activeFinalHands.total} HANDS OF THE NIGHT · HAND ${activeFinalHands.current} OF ${activeFinalHands.total}`
    : null;
  const boardStatusDetail = [finalHandsDisplay, pauseReasonDisplay, pauseEtaDisplay].filter(Boolean).join(' · ') || null;

  const tSettings = asObject(t.settings);
  const clockMeta = asObject(data.clock_meta || clock.meta || clockState);
  const gameVariant = tSettings.game_variant || t.variant || 'nlh';
  const clockCurrency = tSettings.currency || 'USD';
  const flightLabel = t.flight_label || tSettings.flight_label || null;
  const tableMax = tSettings.table_max || 9;
  const shotClockCfg = normalizeShotClockConfig(t);
  const mixedGameInfo = getActiveMixedGame(gameVariant, Math.max(0, (currentLevel || 1) - 1));
  const isMysteryBountyEvent = String(t.tournament_type || '').toLowerCase() === 'mystery_bounty';
  // Public TVs have the clock API's live summary. The floor feed gives staff
  // settings and paired devices only the public counts from those settings.
  const inventory = isMysteryBountyEvent ? (data.mystery_inventory || clockMysteryInventory(tSettings)) : null;
  const vault = inventory && (Array.isArray(data.mystery_vault?.tiers) ? data.mystery_vault
    : summarizeMysteryBountyVault(inventory.tiers, [], {
      activationMode: inventory.activationMode, activationLevel: inventory.activationLevel,
      currentLevel: Number(currentLevel) || 1, currentDay: Number(t.current_day) || 1,
      isItm: playersIn > 0 && playersIn <= (payouts.length || Number(t.paying_places) || 0),
    }));
  const mysteryVaultSummary = inventory?.unlocked
    ? { ...vault, isActivated: true, activationLabel: 'Active (Unlocked By Tournament Director)' }
    : vault;
  const mysteryTopRemaining = mysteryVaultSummary?.topRemainingBounty || 0;
  const isClockRunningForEta = clockState.status === 'running' || t.status === 'running';
  const estimatedFinish = isToolOn(tvToolSwitches, 'finish_eta') && isClockRunningForEta && totalChips > 0 && blindStructure.length > 0
    ? estimateTournamentFinishTime({
        totalChipsInPlay: totalChips,
        blindStructure,
        currentLevelIndex: currentLevelIdx,
        secondsRemainingInLevel: displaySeconds,
        nowMs: effectiveNowMs || Date.now(),
      })
    : null;
  const estimatedFinishLabel = estimatedFinish?.estimatedFinishIso
    ? new Date(estimatedFinish.estimatedFinishIso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
    : null;
  const rawMysteryReveal = clockMeta?.mystery_bounty_reveal
    || clock?.mystery_bounty_reveal
    || data?.mystery_bounty_reveal
    || tSettings.mystery_bounty?.latest_reveal
    || null;
  const mysteryRevealActive = Boolean(
    rawMysteryReveal
    && typeof rawMysteryReveal === 'object'
    && (Number(rawMysteryReveal.amount ?? rawMysteryReveal.pulled_amount ?? 0) > 0 || rawMysteryReveal.winner_name || rawMysteryReveal.player_name)
    && (!rawMysteryReveal.expires_at || !effectiveNowMs || new Date(rawMysteryReveal.expires_at).getTime() > effectiveNowMs)
  );
  const mysteryRevealAmount = mysteryRevealActive
    ? Number(rawMysteryReveal.amount ?? rawMysteryReveal.pulled_amount ?? 0)
    : 0;
  const mysteryRevealTier = mysteryRevealActive
    ? (rawMysteryReveal.tier_label || rawMysteryReveal.tier || 'Mystery Envelope')
    : '';
  const mysteryRevealWinner = mysteryRevealActive
    ? (rawMysteryReveal.winner_name || rawMysteryReveal.player_name || 'Player')
    : '';
  const mysteryRevealTopRemaining = mysteryRevealActive
    ? Number(rawMysteryReveal.top_bounty_remaining ?? rawMysteryReveal.top_remaining ?? mysteryTopRemaining)
    : mysteryTopRemaining;
  const currentIsDinnerBreak = Boolean(currentRow?.is_dinner_break) || /dinner/i.test(String(currentRow?.label || ''));
  const currentIsDayBreak = Boolean(currentRow?.is_day_break) || /bag\s*&\s*tag|end\s+of\s+day/i.test(String(currentRow?.label || ''));

  const breakBannerStatus = currentIsDayBreak
    ? `END OF DAY${flightLabel ? ` (${flightLabel.toUpperCase()})` : ''} - BAG & TAG`
    : currentIsDinnerBreak
      ? 'DINNER BREAK'
      : (manualBreakSeconds != null ? 'BREAK - PLAY RESUMES IN' : tr('BREAK'));

  // Values for the tiles a room can add. Only what the feed sent; nothing is assumed.
  const explicitVariant = tSettings.game_variant || t.variant || null;
  const levelSecondsLeft = loadError && lastConfirmed ? lastConfirmed.seconds
    : manualBreakSeconds != null ? (seconds ?? clockState.remaining_seconds ?? null) : liveSeconds;
  const clockFacts = buildClockFacts({
    tournament: t, stats, blindStructure, levelIndex: currentLevelIdx, levelNumber: currentLevel,
    levelSeconds: levelSecondsLeft, nowMs: effectiveNowMs,
    payouts: payouts.map((p, i) => ({ place: p.place || i + 1, amount: resolvePayoutAmount(p, prizePool) })),
    playersRemaining: playersIn, bigBlind: blinds.big_blind,
    gameType: explicitVariant ? getGameVariantLabel(explicitVariant) : null,
    started: !['scheduled', 'registration', 'registering'].includes(t.status),
    mysteryVault: t.tournament_type ? mysteryVaultSummary : undefined,
    extras: tileFeeds.extras, feeds: tileFeeds.feeds, lateRegistration: clock.late_registration,
    alerts: { on_break: isBreak || Boolean(currentRow?.is_break), final_table: Boolean(alerts.final_table) || t.status === 'final_table', hand_for_hand: isH4H },
    tables: tablesList, finalTableSize: tSettings.final_table_size || tSettings.table_max,
  });
  // Clock Builder Phase 4: the preset screen showing now (forced, by trigger, or the Main Clock).
  // A preset without screens has none and draws exactly as before.
  const multiScreen = hasClockScreens(displayOpts);
  // Per-TV layouts (2026-12-14): staff forcing, then this TV's own screen, then the triggers.
  const screenPick = multiScreen ? resolveTvClockScreen(displayOpts, clockFacts, { forcedId: forcedScreenId, tvScreenId: tvView?.screen_id, nowMs: effectiveNowMs }) : null;
  const explicitOrientation = router.query.orientation || router.query.rotation || deviceConfig?.config?.orientation || deviceConfig?.config?.rotation_deg || deviceConfig?.orientation;
  const tvOrientation = explicitOrientation ? resolveTvOrientation(router.query.orientation, deviceConfig, router.query.rotation) : (viewportPortrait ? 'portrait' : 'landscape');
  const portraitBoard = tvClockIsPortrait(tvView, tvOrientation);
  const screenOpts = portraitBoard
    ? { ...DEFAULT_CLOCK_DISPLAY_OPTIONS, ...clockPortraitView(displayOpts, screenPick?.screen.id || 'main') }
    : screenPick ? { ...DEFAULT_CLOCK_DISPLAY_OPTIONS, ...clockScreenView(displayOpts, screenPick.screen.id) } : displayOpts;
  // Timed custom tiles, message expiry and rotating screens still need a page
  // tick. The ordinary playing and scheduled break boards need only digits.
  const timedTiles = ['time_to_color_up', 'elapsed_time', 'current_time', 'starts_in', 'late_registration'];
  const layout = screenOpts.layout;
  const timeDependent = timedTiles.some(key => layout?.grid?.cells?.[key] ||
    Object.values(layout?.zones || {}).some(items => Array.isArray(items) && items.includes(key)));
  const digitsOnly = running && visibleScreen === SCREENS.CLOCK && !multiScreen && !timeDependent &&
    !(messageActive && currentMessage?.expires_at) && !mysteryRevealActive && manualBreakSeconds == null &&
    !isClockPausedNow && Number.isFinite(clockAnchorRef.current?.deadline);
  isolateTicks.current = digitsOnly;
  const momentSettings = clockMomentSettings(displayOpts);
  // On a break the blinds panel shows the level after it instead of "0 / 0".
  const breakBlinds = clockBreakBlinds({
    onBreak: isBreak, currentRow, blinds, nextBlinds, afterBreakBlinds, blindStructure, levelIndex: currentLevelIdx,
  });
  // A High Contrast clock look (Clock Builder Phase 6) draws in black and white whatever the room's colours, per screen.
  const theme = clockAccessibleTheme(roomTheme, screenOpts.layout);
  // The page's own strips (event info, mystery vault, reveal, announcement ticker) take the same black field,
  // white words and silver edge as the board. Each is null for every other look, so those strips are unchanged.
  const highContrast = theme.contrast === 'high';
  const hcStrip = highContrast ? { background: CLOCK_HIGH_CONTRAST.field, borderBottom: `1px solid ${CLOCK_HIGH_CONTRAST.frame[2]}`, color: CLOCK_HIGH_CONTRAST.text } : null;
  const hcPill = highContrast ? { background: CLOCK_HIGH_CONTRAST.field, border: `1px solid ${CLOCK_HIGH_CONTRAST.frame[2]}`, color: CLOCK_HIGH_CONTRAST.text } : null;
  const hcWords = highContrast ? { color: CLOCK_HIGH_CONTRAST.text } : null;
  const presetScreens = multiScreen ? clockScreenList(displayOpts) : [];

  // A background chosen from the room's image library (Clock Builder Phase 3) wins over the older address field.
  const backdropStyle = clockBackdropStyle(screenOpts.layout, tileFeeds.feeds.slideImages);
  const bgStyle = backdropStyle || (displayOpts.background_image_url
    ? { backgroundImage: `url(${displayOpts.background_image_url})`, backgroundSize: 'cover', backgroundPosition: 'center' }
    : { background: `linear-gradient(180deg, ${theme.background} 0%, ${adjustColor(theme.background, -20)} 100%)` });
  if (Object.keys(nextBlinds).length > 0) {
    clockFacts.nextBlindsText = nextBlinds.is_break ? tr('Break')
      : `${(nextBlinds.small_blind || 0).toLocaleString()} / ${(nextBlinds.big_blind || 0).toLocaleString()}`;
  }

  if (ended) {
    const completed = t.status === 'completed';
    return (
      <>
        <SEOHead title="Commander - Tournament Results" noindex={true} />
        <TvDisplayShell
          screenName="Tournament Clock"
          venueId={resolvedVenueId}
          deviceId={deviceId}
          deviceConfig={deviceConfig}
          queryOrientation={router.query.orientation}
          staleLabel={staleLabel}
          isPreview={previewParam}
          skipOverlays={previewParam || Boolean(rehearsalScene)}
        >
          <main data-clock-result={t.status} style={{
            height: 'var(--commander-public-viewport, 100vh)', padding: '4vmin', boxSizing: 'border-box', textAlign: 'center',
            display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center',
            gap: '2.5vmin', background: 'radial-gradient(ellipse at top, #143c6a, #040d18 75%)',
            color: '#fff', fontSize: '3.5vmin', fontWeight: 700, overflowWrap: 'anywhere',
          }}>
            <div style={{ color: '#BDD0E2' }}>{t.name}</div>
            <h1 style={{ margin: 0, fontSize: '8vmin', lineHeight: 1.1 }}>
              {completed ? tr('Tournament Complete') : tr('Tournament Cancelled')}
            </h1>
            {completed && totalEntries > 0 && <div>{totalEntries} {tr('Entries')}</div>}
            {completed && showQr && !previewParam && publicPageUrl && t.public_results !== false && (
              <a className={clockStyles.resultLink} href={publicPageUrl} style={{ color: '#fff', display: 'grid', gap: '1vmin', justifyItems: 'center' }}>
                <ClockQr target={publicPageUrl} minModulePixels={3} label="Tournament Results QR Code" />
                {tr('View Tournament Results')}
              </a>
            )}
            {followsRoom ? <div role="status">{tr('Checking For The Next Tournament')}</div>
              : !previewParam && resolvedVenueId && !deviceId && !router.query.device_id
                ? <a href={returnUrl} style={{ color: '#BDD0E2' }}>{tr('Follow Live Tournaments')}</a>
                : null}
          </main>
        </TvDisplayShell>
      </>
    );
  }

  if (dealerView) {
    const levelSeconds = (currentRow?.duration || currentRow?.duration_minutes || 0) * 60;
    const nextKnown = Object.keys(nextBlinds).length > 0;
    const dealerControls = showDirectClockActions ? (
      <>
        <SatinButton
          variant={playAction === 'pause' ? 'danger' : 'primary'}
          size="sm"
          disabled={actionLoading}
          data-testid="dealer-view-clock-toggle"
          onClick={() => clockAction(playAction)}
          style={{ minHeight: 36, padding: '4px 12px', fontSize: 12, fontWeight: 800 }}
        >
          {actionLoading ? tr('Updating...') : tr(headerPlayLabel)}
        </SatinButton>
        {Boolean(alerts.on_break) && (
          <SatinButton
            variant="secondary"
            size="sm"
            disabled={actionLoading}
            data-testid="dealer-view-end-break"
            onClick={() => clockAction('end_break')}
            style={{ minHeight: 36, padding: '4px 12px', fontSize: 12, fontWeight: 800 }}
          >
            {tr('End Break')}
          </SatinButton>
        )}
      </>
    ) : null;
    return (
      <>
        <SEOHead title="Commander - Dealer Clock" description="Club Commander Poker Room Management Tool." noindex={true} />
        <TvDisplayShell screenName="Dealer Clock" venueId={resolvedVenueId} venueName={t.venue_name || ''} deviceId={deviceId}
          deviceConfig={deviceConfig} queryOrientation={router.query.orientation} staleLabel={staleLabel} isPreview={previewParam} skipOverlays>
          {isMysteryBountyEvent && !previewParam && !rehearsalScene && <MysteryChestOverlay tournamentId={id} role="display" tvVolume={chestVolume} />}
          <main className={`${compactStyles.dealer} h-screen`}>
            <CompactClock variant="dealer" testId="dealer-clock" theme={preset?.theme} title={t.name || tr('Tournament')}
              level={currentLevel} countdown={formatClock(displaySeconds)}
              status={isBreak || currentRow?.is_break ? 'Break' : isClockPausedNow ? (isH4H ? 'Paused · Hand For Hand' : 'Paused') : isH4H ? 'Hand For Hand' : null}
              pauseReason={pauseReasonDisplay} etaSecondsLeft={isClockPausedNow ? pauseEtaSecondsLeft : null}
              finalHands={activeFinalHands} controls={dealerControls}
              blinds={isBreak || currentRow?.is_break ? (currentRow?.label || tr('Break')) : compactBlindsText(blinds)}
              ante={isBreak || currentRow?.is_break ? '' : compactAnteText(blinds)}
              next={nextKnown ? compactNextText(nextBlinds) : ''} nextTitle={nextBlinds.is_break ? 'Next Round' : 'Next Level'}
              progress={levelSeconds > 0 ? 100 * (1 - displaySeconds / levelSeconds) : 0} tr={tr} />
          </main>
        </TvDisplayShell>
      </>
    );
  }

  const showMetaStrip = Boolean(
    (gameVariant && gameVariant !== 'nlh')
    || flightLabel
    || tableMax !== 9
    || shotClockCfg.enabled
    || mixedGameInfo
    || mysteryTopRemaining > 0
    || Boolean(estimatedFinishLabel)
  );

  return (
    <>
      <SEOHead title="Commander - Clock Display" description="Club Commander Poker Room Management Tool." noindex={true} />
      {isMysteryBountyEvent && !previewParam && !rehearsalScene && <MysteryChestOverlay tournamentId={id} role="display" tvVolume={chestVolume} />}

      <InlineStyle css={`
        html, body { overflow: hidden !important; overscroll-behavior: none !important; }
        @keyframes announceTickerScroll {
          0% { transform: translateX(0); }
          100% { transform: translateX(-50%); }
        }
        .announce-ticker {
          animation: announceTickerScroll 24s linear infinite;
        }
      `} />

      <TvDisplayShell
        screenName="Tournament Clock"
        venueId={resolvedVenueId}
        venueName={t.venue_name || ''}
        deviceId={deviceId}
        deviceConfig={deviceConfig}
        queryOrientation={router.query.orientation}
        queryAmbient={router.query.ambient}
        staleLabel={staleLabel}
        isPreview={previewParam}
        skipOverlays={previewParam || Boolean(rehearsalScene)}
      >
      <div
        className={clockStyles.frame}
        data-tv-burn-in-shield={burnInShield.active ? 'active' : 'off'}
        style={{
          ...S.container,
          ...clockThemeStyle(theme),
          ...bgStyle,
          ...buildDisplayContainerStyle(displayPrefs, 0),
          ...burnInShield.orbitStyle,
          color: theme.text,
          transform: (burnInOffset.x !== 0 || burnInOffset.y !== 0)
            ? `translate(${burnInOffset.x}px, ${burnInOffset.y}px) scale(0.995)`
            : burnInShield.orbitStyle.transform,
        }}
        onClick={goFullscreen}
        data-clock-orientation={portraitBoard ? 'portrait' : 'landscape'}
        data-clock-tv-screen={tvView?.screen_id || undefined}
        data-clock-contrast={highContrast ? 'high' : undefined}
      >
        {momentQueue[0] && momentQueue[0].kind !== 'knockout' && (
          <ClockMomentLayer moment={momentQueue[0]} intensity={momentSettings.intensity} tr={tr}
            onDone={key => setMomentQueue(queue => queue.filter(item => item.key !== key))} />
        )}
        {loadError && <div role="status" style={{ position: 'absolute', top: 8, right: 8, zIndex: 5, background: '#071220', padding: 8, color: '#fff', ...hcPill }}>Connection Interrupted{lastConfirmed && <> · Last Confirmed {new Date(lastConfirmed.confirmedAt).toLocaleString()}</>}</div>}
        {/* ===== CLOCK ACTION ERROR NOTICE ===== */}
        {actionError && (
          <div
            role="alert"
            style={{
              position: 'fixed',
              bottom: 24,
              right: 24,
              zIndex: 9999,
              background: 'rgba(239, 68, 68, 0.92)',
              color: '#FFFFFF',
              padding: '10px 16px',
              borderRadius: 10,
              fontSize: 14,
              fontWeight: 700,
              border: '1px solid #FCA5A5',
            }}
          >
            {actionError}
          </div>
        )}

        {/* ===== HAND TIMER OVERLAY ===== */}
        {handTimerActive && (
          <div style={S.handTimerOverlay} onClick={(e) => { e.stopPropagation(); setHandTimerActive(false); }}>
            <div style={S.handTimerBox}>
              <div style={{ fontSize: 16, fontWeight: 700, letterSpacing: 2, opacity: 0.75, marginBottom: 4 }}>PLAYER ON THE CLOCK</div>
              <div style={{ fontSize: 96, fontWeight: 800, fontFamily: "'CommanderTvTabular', 'Inter', -apple-system, 'Segoe UI', sans-serif", fontVariantNumeric: 'tabular-nums', fontFeatureSettings: "'zero' 0, 'tnum' 1", color: handTimerSeconds <= 10 ? '#EF4444' : '#FFFFFF' }}>
                {handTimerSeconds}
              </div>
              <div style={{ fontSize: 14, opacity: 0.6, marginTop: 4 }}>Click To Dismiss</div>
            </div>
          </div>
        )}

        {/* ===== MANAGEMENT & TV KIOSK CONTROLS ===== */}
        {showControls && !followsRoom && canDirectClock && !previewParam && !isPublicMode && !router.query.device_id && (
          <div style={S.controlBar} onClick={e => e.stopPropagation()}>
            <SatinButton variant="danger"
              type="button"
              style={{ ...S.controlBtn, borderColor: '#EF4444' }}
              onClick={() => clockAction('prev_level')}
              disabled={actionLoading}
            >
              Prev Level
            </SatinButton>
            <SatinButton variant="primary"
              type="button"
              style={{ ...S.controlBtn, ...S.controlBtnPrimary, borderColor: playAction === 'pause' ? '#1054AE' : '#1054AE' }}
              onClick={() => clockAction(playAction)}
              disabled={actionLoading}
            >
              {playLabel}
            </SatinButton>
            <SatinButton variant="primary"
              type="button"
              style={{ ...S.controlBtn, borderColor: '#1054AE' }}
              onClick={() => clockAction('next_level', false, { from_level: currentLevelIdx })}
              disabled={actionLoading}
            >
              Next Level
            </SatinButton>
            <SatinButton variant="primary"
              type="button"
              style={{ ...S.controlBtn, borderColor: '#1054AE' }}
              onClick={() => { setHandTimerSeconds(60); setHandTimerActive(true); }}
            >
              Hand Timer
            </SatinButton>

            {/* Preset Screens (Clock Builder Phase 4): force one, or return to automatic switching. */}
            {multiScreen && (
              <div role="group" aria-label="Preset Screens" data-clock-screen-controls="1" style={{ display: 'flex', gap: 4, marginLeft: 8, flexWrap: 'wrap' }}>
                <SatinButton variant={!forcedScreenId && activeScreen === SCREENS.CLOCK ? 'primary' : 'ghost'}
                  type="button" aria-pressed={!forcedScreenId && activeScreen === SCREENS.CLOCK}
                  onClick={() => { setForcedScreenId(null); setActiveScreen(SCREENS.CLOCK); }}
                  style={{ ...S.controlBtn, padding: '8px 12px', fontSize: 13 }}
                >
                  {tr('Automatic')}
                </SatinButton>
                {presetScreens.map(screen => (
                  <SatinButton variant={forcedScreenId === screen.id && activeScreen === SCREENS.CLOCK ? 'primary' : 'ghost'}
                    type="button" key={screen.id} data-clock-force-screen={screen.id}
                    aria-pressed={forcedScreenId === screen.id && activeScreen === SCREENS.CLOCK}
                    onClick={() => { setForcedScreenId(screen.id); setActiveScreen(SCREENS.CLOCK); }}
                    style={{ ...S.controlBtn, padding: '8px 12px', fontSize: 13 }}
                  >
                    {screen.name}
                  </SatinButton>
                ))}
              </div>
            )}

            {/* Screen Switcher */}
            <div style={{ display: 'flex', gap: 4, marginLeft: 8, flexWrap: 'wrap' }}>
              {[
                { key: SCREENS.CLOCK, label: 'Clock' },
                { key: SCREENS.PAYOUTS, label: 'Payouts' },
                { key: SCREENS.LEADERS, label: 'Leaders' },
                { key: SCREENS.SEATING, label: 'Seating' },
                { key: SCREENS.SCHEDULE, label: 'Schedule' },
                { key: SCREENS.ICM, label: 'ICM' },
              ].map(({ key, label }) => (
                <SatinButton variant={activeScreen === key ? 'primary' : 'ghost'}
                  type="button"
                  key={key}
                  onClick={() => { setActiveScreen(key); if (key === SCREENS.CLOCK) setForcedScreenId(null); }}
                  style={{ ...S.controlBtn, padding: '8px 12px', fontSize: 13, borderColor: activeScreen === key ? '#1054AE' : 'rgba(255,255,255,0.2)' }}
                >
                  {label}
                </SatinButton>
              ))}
            </div>

            {/* Auto-Rotation Kiosk Controls (a multi-screen preset switches by its own triggers instead) */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginLeft: 8, flexWrap: 'wrap' }}>
              {!multiScreen && <SatinButton variant={rotationEnabled ? 'primary' : 'ghost'}
                type="button"
                onClick={() => {
                  rotationUserTouchedRef.current = true;
                  setRotationEnabled(prev => !prev);
                }}
                style={{ ...S.controlBtn, padding: '8px 12px', fontSize: 13, borderColor: rotationEnabled ? '#1054AE' : 'rgba(255,255,255,0.2)' }}
              >
                {rotationEnabled ? `Auto-Rotate: On (${rotationIntervalSec}s)` : 'Auto-Rotate: Off'}
              </SatinButton>}
              {rotationEnabled && (
                <>
                  {[10, 15, 30].map((sec) => (
                    <SatinButton variant={rotationIntervalSec === sec ? 'primary' : 'ghost'}
                      type="button"
                      key={sec}
                      onClick={() => { rotationUserTouchedRef.current = true; setRotationIntervalSec(sec); }}
                      style={{ ...S.controlBtn, padding: '6px 10px', fontSize: 12, borderColor: rotationIntervalSec === sec ? '#1054AE' : 'rgba(255,255,255,0.2)' }}
                    >
                      {sec}s
                    </SatinButton>
                  ))}
                  {ROTATABLE_SCREENS.map(({ key, label }) => {
                    const included = rotationScreens.includes(key);
                    return (
                      <SatinButton variant={included ? 'primary' : 'ghost'}
                        type="button"
                        key={`rot-${key}`}
                        onClick={() => toggleRotationScreen(key)}
                        style={{ ...S.controlBtn, padding: '6px 10px', fontSize: 12, borderColor: included ? '#1054AE' : 'rgba(255,255,255,0.15)', opacity: included ? 1 : 0.55 }}
                      >
                        {included ? '✓ ' : ''}{label}
                      </SatinButton>
                    );
                  })}
                </>
              )}
              <SatinButton variant={effectiveMuted ? 'danger' : 'ghost'}
                type="button"
                onClick={() => setIsMuted(prev => !prev)}
                style={{ ...S.controlBtn, padding: '8px 12px', fontSize: 13, borderColor: effectiveMuted ? '#EF4444' : 'rgba(255,255,255,0.2)' }}
              >
                {effectiveMuted ? 'Sound: Muted' : 'Sound: On'}
              </SatinButton>
              <SatinButton variant={effectiveVoiceOn ? 'primary' : 'ghost'}
                type="button"
                disabled={mutedParam || previewParam}
                onClick={() => setVoiceOverride(prev => (prev === null ? !effectiveVoiceOn : !prev))}
                style={{ ...S.controlBtn, padding: '8px 12px', fontSize: 13, borderColor: effectiveVoiceOn ? '#1054AE' : 'rgba(255,255,255,0.2)', opacity: mutedParam || previewParam ? 0.5 : 0.95 }}
              >
                {effectiveVoiceOn ? 'Voice PA: On' : 'Voice PA: Off'}
              </SatinButton>
              {effectiveVoiceOn && audioLockState === 'locked' && (
                <SatinButton
                  variant="primary"
                  type="button"
                  data-clock-arm-audio="1"
                  onClick={(e) => {
                    e.stopPropagation();
                    armRoomAudio(effectiveAnnouncerVoice);
                    setAudioLockState(getAudioUnlockState());
                  }}
                  style={{ ...S.controlBtn, padding: '8px 12px', fontSize: 13 }}
                >
                  Tap To Arm Audio
                </SatinButton>
              )}
              <SatinButton variant="ghost"
                type="button"
                disabled={mutedParam || previewParam}
                onClick={() => {
                  const nextVoice = getNextAnnouncerVoice(effectiveAnnouncerVoice);
                  setAnnouncerVoiceOverride(nextVoice);
                  setSelectedAnnouncerVoice(nextVoice);
                  if (!effectiveMuted) {
                    previewAnnouncerVoice(nextVoice);
                  }
                }}
                aria-label={`Announcer Voice ${activeVoiceMeta.label}`}
                style={{ ...S.controlBtn, padding: '8px 12px', fontSize: 13, borderColor: 'rgba(255,255,255,0.25)', opacity: mutedParam || previewParam ? 0.5 : 0.95 }}
              >
                Voice: {activeVoiceMeta.label}
              </SatinButton>
              <SatinButton variant={showQr ? 'primary' : 'ghost'}
                type="button"
                onClick={() => setShowQr(prev => !prev)}
                style={{ ...S.controlBtn, padding: '8px 12px', fontSize: 13, borderColor: showQr ? '#1054AE' : 'rgba(255,255,255,0.2)' }}
              >
                {showQr ? 'QR: On' : 'QR: Off'}
              </SatinButton>
              <DisplayAccessibilityBar
                prefs={displayPrefs}
                onChange={handleDisplayPrefsChange}
                voiceEnabled={effectiveVoiceOn}
                onToggleVoice={() => {
                  const next = !effectiveVoiceOn;
                  setVoiceOverride(next);
                  if (next && currentRow && currentVoicePolicy.allowed) {
                    import('../../../../src/lib/commander/offlineBlindAudio')
                      .then(({ announceBlindLevelChange }) =>
                        announceBlindLevelChange(currentRow, {
                          voiceEnabled: true,
                          muted: effectiveMuted,
                          voiceId: effectiveAnnouncerVoice,
                          volume: currentVoicePolicy.volume,
                          recordedOnly: true,
                          dedupeKey: `clock:${id}:toggle-voice:${currentLevelIdx}`,
                        })
                      )
                      .catch(() => {});
                  }
                }}
                showVoiceToggle={true}
              />
            </div>
          </div>
        )}

        <div style={{ position: 'relative' }}>
          {previewParam && (
            <div style={{ position: 'absolute', left: 16, top: '50%', transform: 'translateY(-50%)', zIndex: 2 }}>
              <DisplayPreviewBackButton fallbackHref={id ? `/commander/td/${id}/clock` : '/commander/displays'} />
            </div>
          )}
        {momentQueue[0]?.kind === 'knockout' && (
          <ClockMomentLayer moment={momentQueue[0]} intensity={momentSettings.intensity} tr={tr}
            onDone={key => setMomentQueue(queue => queue.filter(item => item.key !== key))} />
        )}
          <ClockDisplayHeader
            venueName={venueBrand.name || roomBrand.name || (String(getStaffData()?.venue_id) === String(resolvedVenueId) ? getStaffData()?.venue_name : '')}
            title={(t.name || tr('Tournament')) + (rehearsalScene ? ' · Preview' : '')}
            logo={roomBrand.logo_url || venueBrand.logo_url}
            fallbackLogo={roomBrand.custom_logo_url}
            logoPosition={clockLogoPosition(screenOpts.layout)}
            tr={tr}
            bilingualBadge={bilingual.badgeLabel}
            bilingualMode={bilingual.mode}
            controls={showDirectClockActions ? (
              <div
                data-clock-staff-controls="1"
                style={{ display: 'flex', alignItems: 'center', gap: '0.45cqw', flexShrink: 0 }}
                onClick={e => e.stopPropagation()}
              >
                <SatinButton
                  variant={playAction === 'pause' ? 'danger' : 'primary'}
                  type="button"
                  disabled={actionLoading}
                  aria-label={headerPlayLabel}
                  onClick={(e) => {
                    e.stopPropagation();
                    clockAction(playAction);
                  }}
                  style={{
                    minHeight: 0,
                    padding: '0.28em 0.75em',
                    fontSize: '1.15cqw',
                    lineHeight: 1.15,
                    whiteSpace: 'nowrap',
                    color: '#FFFFFF',
                  }}
                >
                  {actionLoading ? 'Updating...' : headerPlayLabel}
                </SatinButton>
                <SatinButton
                  variant="ghost"
                  type="button"
                  aria-label={showControls ? 'Hide Clock Controls' : 'Show Clock Controls'}
                  aria-pressed={showControls}
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowControls(prev => !prev);
                    if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current);
                    controlsTimeoutRef.current = setTimeout(() => setShowControls(false), 12000);
                  }}
                  style={{
                    minHeight: 0,
                    padding: '0.28em 0.65em',
                    fontSize: '1.15cqw',
                    lineHeight: 1.15,
                    whiteSpace: 'nowrap',
                    color: '#F2F7FF',
                  }}
                >
                  Controls
                </SatinButton>
              </div>
            ) : null}
          />
        </div>

        {/* ===== EVENT META STRIP (VARIANT / FLIGHT / MIXED ROTATION / STATIC TABLE-TABLET SHOT CLOCK / MYSTERY BOUNTY) ===== */}
        {showMetaStrip && (
          <div data-clock-meta-strip="1" style={{
            display: 'flex', alignItems: 'center', justifyContent: 'center', flexWrap: 'wrap', gap: 14,
            padding: '6px 18px', background: 'rgba(10, 24, 41, 0.92)', borderBottom: '1px solid rgba(16, 84, 174, 0.45)',
            fontSize: 14, fontWeight: 700, color: '#F2F7FF', letterSpacing: '0.04em', ...hcStrip
          }}>
            <span>{getGameVariantLabel(gameVariant)}</span>
            {flightLabel && <span>· {flightLabel}</span>}
            {tableMax !== 9 && <span>· {tableMax}-Max</span>}
            {mixedGameInfo && (
              <span>· Now Playing: {mixedGameInfo.current.label} (Next: {mixedGameInfo.next.code})</span>
            )}
            {shotClockCfg.enabled && (
              <span>· Table-Tablet Shot Clock: {shotClockCfg.seconds}s{shotClockCfg.time_bank_chips > 0 ? ` (${shotClockCfg.time_bank_chips} Time Banks)` : ''}</span>
            )}
            {mysteryTopRemaining > 0 && (
              <span>· Top Mystery Bounty Remaining: {formatTournamentCurrency(mysteryTopRemaining, clockCurrency)}</span>
            )}
            {estimatedFinishLabel && (
              <span
                data-testid="clock-estimated-finish-chip"
                style={{
                  padding: '2px 9px',
                  borderRadius: 999,
                  background: '#132240',
                  border: '1px solid #445E77',
                  color: '#F2F7FF',
                  fontSize: 12,
                  fontWeight: 800,
                  ...hcPill,
                }}
              >
                Est. Finish ~{estimatedFinishLabel}
              </span>
            )}
          </div>
        )}

        {/* ===== READ-ONLY MYSTERY BOUNTY VAULT & LIVE PULL EV STRIP ===== */}
        {isMysteryBountyEvent && mysteryVaultSummary && (
          <div
            data-testid="clock-mystery-bounty-vault-strip"
            style={{
              flexShrink: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 12,
              padding: '7px 20px',
              background: '#0D192E',
              borderBottom: '1px solid #1E3A5F',
              color: '#F2F7FF',
              fontSize: 13,
              fontWeight: 700,
              ...hcStrip,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <span
                style={{
                  padding: '2px 9px',
                  borderRadius: 999,
                  background: mysteryVaultSummary.isActivated ? 'rgba(16, 84, 174, 0.28)' : '#132240',
                  border: `1px solid ${mysteryVaultSummary.isActivated ? '#1054AE' : '#445E77'}`,
                  color: mysteryVaultSummary.isActivated ? '#F2F7FF' : '#A9BDD1',
                  fontSize: 11,
                  fontWeight: 800,
                  textTransform: 'uppercase',
                  letterSpacing: '0.05em',
                  ...hcPill,
                }}
              >
                {mysteryVaultSummary.activationLabel}
              </span>
              {mysteryVaultSummary.tiers.filter((tier) => tier.remaining > 0).slice(0, 4).map((tier) => (
                <span
                  key={`${tier.index}-${tier.amount}`}
                  style={{
                    padding: '2px 8px',
                    borderRadius: 6,
                    background: '#0A1829',
                    border: '1px solid #445E77',
                    fontSize: 12,
                    fontWeight: 800,
                    fontVariantNumeric: 'tabular-nums',
                    ...hcPill,
                  }}
                >
                  {formatTournamentCurrency(tier.amount, clockCurrency)} × {tier.remaining}
                </span>
              ))}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap', fontVariantNumeric: 'tabular-nums' }}>
              <span style={{ color: '#A9BDD1', ...hcWords }}>
                Envelopes Left:{' '}
                <strong style={{ color: '#F2F7FF', ...hcWords }}>
                  {mysteryVaultSummary.totalRemainingEnvelopes} / {mysteryVaultSummary.totalEnvelopes}
                </strong>
              </span>
              {mysteryVaultSummary.isActivated && mysteryVaultSummary.totalRemainingEnvelopes > 0 && (
                <span
                  style={{
                    padding: '2px 10px',
                    borderRadius: 999,
                    background: 'rgba(16, 84, 174, 0.28)',
                    border: '1px solid #1054AE',
                    color: '#F2F7FF',
                    fontSize: 12,
                    fontWeight: 800,
                    ...hcPill,
                  }}
                >
                  Live Pull EV: {formatTournamentCurrency(mysteryVaultSummary.livePullEv, clockCurrency)}
                </span>
              )}
            </div>
          </div>
        )}

        {/* ===== MYSTERY BOUNTY ENVELOPE PULL REVEAL SPLASH ===== */}
        {mysteryRevealActive && (
          <div
            role="status"
            data-testid="mystery-bounty-reveal-splash"
            style={{
              flexShrink: 0,
              background: 'linear-gradient(90deg, #0A1829 0%, #0C55C0 50%, #0A1829 100%)',
              borderBottom: '2px solid #F2F7FF',
              padding: '10px 24px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 18,
              flexWrap: 'wrap',
              ...(hcStrip && { ...hcStrip, borderBottomWidth: 2 }),
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
              <span style={{
                padding: '4px 10px',
                borderRadius: 6,
                background: '#0A1829',
                border: '1px solid #F2F7FF',
                color: '#F2F7FF',
                fontSize: 12,
                fontWeight: 800,
                textTransform: 'uppercase',
                letterSpacing: '0.08em',
                ...hcPill,
              }}>
                Mystery Bounty Pull · {mysteryRevealTier}
              </span>
              <span style={{ fontSize: 28, fontWeight: 900, color: '#FFFFFF', fontVariantNumeric: 'tabular-nums' }}>
                {formatTournamentCurrency(mysteryRevealAmount, clockCurrency)}
              </span>
              <span style={{ fontSize: 20, fontWeight: 700, color: '#F2F7FF', ...hcWords }}>
                Won By {mysteryRevealWinner}
              </span>
            </div>
            {mysteryRevealTopRemaining > 0 && (
              <div style={{ fontSize: 15, fontWeight: 700, color: '#F2F7FF', ...hcWords }}>
                Top Bounty Remaining: <strong style={{ color: '#FFFFFF' }}>{formatTournamentCurrency(mysteryRevealTopRemaining, clockCurrency)}</strong>
              </div>
            )}
          </div>
        )}

        {/* ===== FULL-WIDTH CUSTOM ANNOUNCEMENT TICKER ===== */}
        {messageActive && (
          <div
            role="status"
            style={{
              ...S.messageBanner,
              background: msgStyle.bg,
              borderBottomColor: msgStyle.border,
              ...(hcStrip && { background: hcStrip.background, borderBottomColor: CLOCK_HIGH_CONTRAST.frame[2], color: hcStrip.color }),
            }}
          >
            {currentMessage.text.length > 65 ? (
              <div style={{ overflow: 'hidden', whiteSpace: 'nowrap', width: '100%' }}>
                <div className="announce-ticker" style={{ display: 'inline-flex', gap: 48 }}>
                  <span>
                    <strong style={{ color: '#F2F7FF', marginRight: 12, ...hcWords }}>[{msgStyle.badge.toUpperCase()}]</strong>
                    {currentMessage.text}
                  </span>
                  <span>
                    <strong style={{ color: '#F2F7FF', marginRight: 12, ...hcWords }}>[{msgStyle.badge.toUpperCase()}]</strong>
                    {currentMessage.text}
                  </span>
                </div>
              </div>
            ) : (
              <div>
                <span style={{ color: '#F2F7FF', marginRight: 12, fontSize: 22, ...hcWords }}>[{msgStyle.badge.toUpperCase()}]</span>
                <span>{currentMessage.text}</span>
              </div>
            )}
          </div>
        )}

        {/* Wave 2 Autoplay Unlock Banner */}
        {audioBlocked && !effectiveMuted && (
          <TvAudioUnlockBanner
            voiceId={effectiveAnnouncerVoice}
            onUnlocked={() => {
              setAudioBlocked(false);
              setAudioLockState(getAudioUnlockState());
            }}
          />
        )}

        {/* Exact Chip Color-Up Badge During Break / Color-Up */}
        {colorUpDetails?.label && (isBreak || currentRow?.is_break || colorUpDetails.active) && (
          <div
            role="status"
            data-testid="clock-display-color-up-badge"
            style={{
              flexShrink: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 10,
              padding: '8px 20px',
              background: 'rgba(10, 24, 41, 0.94)',
              borderBottom: '2px solid #1054AE',
              color: '#F2F7FF',
              fontSize: 18,
              fontWeight: 800,
              letterSpacing: '0.04em',
              ...(hcStrip || {}),
            }}
          >
            <span
              aria-hidden="true"
              style={{
                width: 14,
                height: 14,
                borderRadius: '50%',
                background: colorUpDetails.hex || colorUpDetails.color || '#1054AE',
                border: '2px solid rgba(255,255,255,0.75)',
                flexShrink: 0,
              }}
            />
            <span>{colorUpDetails.label}</span>
          </div>
        )}

        {/* Browser Autoplay Lock Banner (hidden once armed or on native Fire TV Kiosk) */}
        {effectiveVoiceOn && !effectiveMuted && audioLockState === 'locked' && (
          <div
            role="status"
            data-clock-audio-lock-banner="1"
            style={{
              position: 'fixed', bottom: 18, right: 18, zIndex: 120,
              display: 'flex', alignItems: 'center', gap: 10,
              background: '#0A1829', border: '2px solid #1054AE',
              borderRadius: 12, padding: '8px 14px', color: '#F2F7FF',
              boxShadow: '0 8px 28px rgba(0,0,0,0.45)',
            }}
            onClick={(e) => {
              e.stopPropagation();
              armRoomAudio(effectiveAnnouncerVoice);
              setAudioLockState('armed');
            }}
          >
            <span style={{ fontSize: 13, fontWeight: 700 }}>Room Audio Locked</span>
            <SatinButton
              variant="primary"
              type="button"
              size="sm"
              onClick={(e) => {
                e.stopPropagation();
                armRoomAudio(effectiveAnnouncerVoice);
                setAudioLockState(getAudioUnlockState());
              }}
              style={{ minHeight: 34, padding: '4px 12px', fontSize: 12 }}
            >
              Tap To Arm Speakers
            </SatinButton>
          </div>
        )}

        {/* ===== MAIN CONTENT - SCREEN SWITCHER ===== */}
        {visibleScreen === SCREENS.CLOCK && (
          <TournamentClockBoard
            pulse={digitsOnly ? { source: pulse, format: formatClock, deadline: clockAnchorRef.current.deadline,
              duration: (currentRow?.duration || currentRow?.duration_minutes || 0) * 60,
              breakOffset: nextBreakSec == null ? null : Math.max(0, nextBreakSec - displaySeconds),
            } : null}
            countdown={formatClock(displaySeconds)} level={currentLevel}
            status={(isBreak || currentRow?.is_break)
              ? (manualBreakSeconds != null ? 'BREAK - PLAY RESUMES IN' : breakBannerStatus)
              : isClockPausedNow
                ? (isH4H ? `${tr('PAUSED')} · ${tr('HAND FOR HAND')}` : tr('PAUSED'))
                : isH4H ? tr('HAND FOR HAND') : null}
            statusDetail={boardStatusDetail}
            breakActive={isBreak}
            registration={['scheduled', 'registration', 'registering'].includes(t.status) && clockState.status !== 'running'
              ? tr('Registration Open') : t.late_registration_levels > 0 ? (stats.late_reg_open ? tr('Late Reg Open') : tr('Late Reg Closed')) : null}
            totalEntries={totalEntries} playersRemaining={playersIn} averageStack={avgStack} totalChips={totalChips}
            blinds={breakBlinds ? clockBlindsText(breakBlinds.row) : Number(blinds.big_bet || currentRow?.big_bet) > 0
              ? `${Number(blinds.small_bet || currentRow?.small_bet || blinds.big_blind || 0).toLocaleString()} / ${Number(blinds.big_bet || currentRow?.big_bet || 0).toLocaleString()} Limits`
              : `${(blinds.small_blind || 0).toLocaleString()} / ${(blinds.big_blind || 0).toLocaleString()}`}
            blindsTitle={breakBlinds ? breakBlinds.title : undefined}
            ante={formatAnteLabel(breakBlinds ? breakBlinds.row : blinds)} onTimerClick={toggleControls}
            progress={(currentRow?.duration || currentRow?.duration_minutes) > 0 ? 100 * (1 - displaySeconds / ((currentRow.duration || currentRow.duration_minutes) * 60)) : 0}
            nextRoundTitle={nextBlinds.is_break ? tr('Next Round') : tr('Next Level')}
            nextRound={screenOpts.show_next_round !== false && clockShowsNextRoundLine(breakBlinds, nextBlinds) ? (nextBlinds.is_break
              ? <>{tr('Break')} ({nextBlinds.duration ?? nextBlinds.duration_minutes ?? 0} Min){afterBreakBlinds && <div>After Break: {(afterBreakBlinds.small_blind || 0).toLocaleString()} / {(afterBreakBlinds.big_blind || 0).toLocaleString()} · {formatAnteLabel(afterBreakBlinds)}</div>}</>
              : <>{(nextBlinds.small_blind || 0).toLocaleString()} / {(nextBlinds.big_blind || 0).toLocaleString()} · {formatAnteLabel(nextBlinds)}</>) : null}
            mysteryRows={clockFacts.mysteryRows}
            prizePool={prizePool} showPrizePool={screenOpts.show_prize_pool !== false} showPayouts={screenOpts.show_payouts !== false}
            payouts={remainingPayouts.map((p, i) => ({ place: p.place || i + 1, amount: resolvePayoutAmount(p, prizePool) }))}
            nextBreak={nextBreakSec ? formatClock(nextBreakSec) : '--:--'} colorUp={nextColorUpLabel}
            leaders={chipLeaders} eliminationName={momentSettings.eliminationTicker && momentQueue[0]?.kind === 'knockout' ? momentQueue[0].name : null} payoutPage={payoutPage}
            tr={tr} layout={screenOpts.layout} facts={clockFacts} screen={screenPick?.screen.id} bilingual={bilingual}
            denominations={screenOpts.show_chip_colors && chipDenoms.length > 0 ? <div style={{ display: 'flex', gap: 8, fontSize: '1cqw' }}>{chipDenoms.map((ch, i) => <span key={i}><i style={{ display: 'inline-block', width: '.7em', height: '.7em', borderRadius: '50%', marginRight: 4, background: normalizeSdColor(ch.color, '#1054AE') }} />{ch.label || formatChipCount(ch.value)}</span>)}</div> : null}
            qr={showQr && !previewParam && phonePageUrl ? <><ClockQr target={phonePageUrl} minModulePixels={3} label="Live Tournament Phone View QR Code" /><span>{tr('Live Updates')}</span></> : null}
          />

        )}

        {/* ===== PAYOUTS SCREEN ===== */}
        {visibleScreen === SCREENS.PAYOUTS && (
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 28, overflowY: 'auto' }}>
            <div style={{ fontSize: 22, fontWeight: 800, letterSpacing: 3, color: '#F2F7FF', marginBottom: 20, textTransform: 'uppercase' }}>
              Prize Pool: {formatMoney(prizePool)}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'auto auto auto auto', gap: '12px 28px', fontSize: 28, fontWeight: 700 }}>
              {payouts.slice(0, 12).map((p, i) => {
                const amount = resolvePayoutAmount(p, prizePool);
                const pct = resolvePayoutPct(p);
                const place = formatOrdinal(p.place || i + 1);
                const placeColor = i === 0 ? '#FFFFFF' : i === 1 ? '#F2F7FF' : i === 2 ? '#DCE8F5' : theme.text;
                return (
                  <React.Fragment key={i}>
                    <span style={{ opacity: 0.7, textAlign: 'right' }}>{place}</span>
                    <span style={{ opacity: 0.4 }}>-</span>
                    <span style={{ color: placeColor }}>{formatMoney(amount)}</span>
                    <span style={{ fontSize: 18, opacity: 0.6, alignSelf: 'center' }}>{pct > 0 ? `${pct}%` : ''}</span>
                  </React.Fragment>
                );
              })}
            </div>
            {payouts.length === 0 && <div style={{ opacity: 0.5, fontSize: 22, marginTop: 20 }}>Payouts TBD</div>}
          </div>
        )}

        {/* ===== CHIP LEADERS SCREEN ===== */}
        {visibleScreen === SCREENS.LEADERS && (
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', padding: '20px 36px', overflow: 'hidden' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
              <div style={{ fontSize: 22, fontWeight: 800, letterSpacing: 2, color: '#F2F7FF', textTransform: 'uppercase' }}>
                Top Chip Leaders
              </div>
              <div style={{ fontSize: 18, color: '#BDD0E2', fontWeight: 600 }}>
                Avg Stack: {formatChipCount(avgStack)} · {playersIn} Remaining
              </div>
            </div>
            {chipLeaders.length > 0 ? (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px 32px', flex: 1, overflowY: 'auto' }}>
                {chipLeaders.slice(0, 16).map((player, i) => (
                  <div key={i} style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 14,
                    padding: '10px 18px',
                    borderRadius: 10,
                    background: i < 3 ? 'rgba(16, 84, 174, 0.12)' : 'rgba(255,255,255,0.05)',
                    border: i < 3 ? '1px solid rgba(16, 84, 174, 0.4)' : '1px solid rgba(255,255,255,0.1)',
                  }}>
                    <span style={{ fontSize: 24, fontWeight: 800, color: i < 3 ? '#F2F7FF' : '#BDD0E2', minWidth: 40 }}>
                      #{i + 1}
                    </span>
                    <span style={{ flex: 1, fontSize: 24, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {player.name || 'Player'}
                    </span>
                    <span style={{ fontSize: 26, fontWeight: 800, color: '#F2F7FF', fontVariantNumeric: 'tabular-nums' }}>
                      {formatChipCount(player.chips)}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 24, opacity: 0.55 }}>
                Chip Counts Will Appear Once Stacks Are Recorded
              </div>
            )}
          </div>
        )}

        {/* ===== SEATING SCREEN ===== */}
        {visibleScreen === SCREENS.SEATING && (
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', padding: '18px 28px', overflow: 'hidden' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
              <div style={{ fontSize: 22, fontWeight: 800, letterSpacing: 2, color: '#F2F7FF', textTransform: 'uppercase' }}>
                Live Table Seating
              </div>
              <div style={{ fontSize: 18, color: '#BDD0E2', fontWeight: 600 }}>
                {tablesList.length} Active Tables · {playersIn} Players Remaining
              </div>
            </div>
            {tablesList.length > 0 ? (
              <div style={{
                display: 'grid',
                gridTemplateColumns: tablesList.length <= 4 ? 'repeat(2, 1fr)' : 'repeat(3, 1fr)',
                gap: 14,
                flex: 1,
                overflowY: 'auto',
              }}>
                {tablesList.slice(0, 9).map((tbl) => (
                  <div key={tbl.table_number} style={{
                    background: 'rgba(10, 24, 41, 0.85)',
                    border: '1px solid rgba(16, 84, 174, 0.25)',
                    borderRadius: 12,
                    padding: '12px 16px',
                  }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, borderBottom: '1px solid rgba(255,255,255,0.1)', paddingBottom: 6 }}>
                      <span style={{ fontSize: 20, fontWeight: 800, color: '#F2F7FF' }}>Table {tbl.table_number}</span>
                      <span style={{ fontSize: 15, color: '#BDD0E2' }}>{asArray(tbl.players).length} Players</span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      {[...asArray(tbl.players)]
                        .sort((a, b) => (a.seat_number || 0) - (b.seat_number || 0))
                        .map((p, idx) => (
                          <div key={p.entry_id || p.id || idx} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 16 }}>
                            <span style={{ opacity: 0.65, width: 32 }}>S{p.seat_number || '-'}</span>
                            <span style={{ flex: 1, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {p.player_name || p.name || 'Player'}
                            </span>
                            {p.current_chips > 0 && (
                              <span style={{ color: '#F2F7FF', fontWeight: 700, marginLeft: 8 }}>
                                {formatChipCount(p.current_chips)}
                              </span>
                            )}
                          </div>
                        ))}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 22, opacity: 0.55 }}>
                No Active Tables Seated Yet
              </div>
            )}
          </div>
        )}

        {/* ===== SCHEDULE SCREEN ===== */}
        {visibleScreen === SCREENS.SCHEDULE && (
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
            <div style={{ fontSize: 20, fontWeight: 800, letterSpacing: 3, color: '#F2F7FF', marginBottom: 18, textTransform: 'uppercase' }}>
              Blind Schedule
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'auto auto auto auto auto', gap: '10px 28px', fontSize: 22, fontWeight: 600 }}>
              <span style={{ fontWeight: 700, opacity: 0.6, fontSize: 15 }}>Level</span>
              <span style={{ fontWeight: 700, opacity: 0.6, fontSize: 15 }}>Small</span>
              <span style={{ fontWeight: 700, opacity: 0.6, fontSize: 15 }}>Big</span>
              <span style={{ fontWeight: 700, opacity: 0.6, fontSize: 15 }}>Ante</span>
              <span style={{ fontWeight: 700, opacity: 0.6, fontSize: 15 }}>Time</span>
              {blindStructure.slice(Math.max(0, currentLevelIdx - 1), currentLevelIdx + 7).map((level, i) => {
                const rowIdx = Math.max(0, currentLevelIdx - 1) + i;
                const levelNum = blindStructure.slice(0, rowIdx + 1).filter(l => !l.is_break).length;
                const isCurrent = rowIdx === currentLevelIdx;
                const rowColor = isCurrent ? '#F2F7FF' : theme.text;
                const rowStyle = isCurrent
                  ? { color: rowColor, fontWeight: 800, borderBottom: '2px solid #1054AE', paddingBottom: 2 }
                  : { color: rowColor, fontWeight: 600 };
                return (
                  <React.Fragment key={i}>
                    <span style={rowStyle}>
                      {level.is_break ? (level.label || 'Break') : levelNum}
                    </span>
                    <span style={rowStyle}>{level.is_break ? '-' : (level.small_blind || 0).toLocaleString()}</span>
                    <span style={rowStyle}>{level.is_break ? '-' : (level.big_blind || 0).toLocaleString()}</span>
                    <span style={rowStyle}>
                      {level.is_break ? '-' : (level.ante > 0 ? formatAnteLabel(level) : '-')}
                    </span>
                    <span style={rowStyle}>{(level.duration ?? level.duration_minutes) || '-'}m</span>
                  </React.Fragment>
                );
              })}
            </div>
          </div>
        )}

        {/* ===== ICM / CHOP CALCULATOR SCREEN ===== */}
        {visibleScreen === SCREENS.ICM && (
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', padding: 20, overflow: 'hidden' }} onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 16, marginBottom: 12, flexShrink: 0 }}>
              <div style={{ fontSize: 16, fontWeight: 700, letterSpacing: 3, opacity: 0.7, textTransform: 'uppercase' }}>
                {chopMode === 'icm' ? 'ICM Chop Calculator' : 'Chip Chop Calculator'}
              </div>
              <div style={{ display: 'flex', gap: 4 }}>
                <SatinButton variant={chopMode === 'icm' ? 'primary' : 'ghost'}
                  type="button"
                  onClick={() => setChopMode('icm')}
                  style={{ padding: '6px 16px', borderRadius: 6, border: '2px solid', borderColor: chopMode === 'icm' ? '#1054AE' : 'rgba(255,255,255,0.2)', color: '#FFFFFF', fontSize: 13, fontWeight: 700, cursor: 'pointer' }}
                >
                  ICM
                </SatinButton>
                <SatinButton variant={chopMode === 'chip_chop' ? 'primary' : 'ghost'}
                  type="button"
                  onClick={() => setChopMode('chip_chop')}
                  style={{ padding: '6px 16px', borderRadius: 6, border: '2px solid', borderColor: chopMode === 'chip_chop' ? '#1054AE' : 'rgba(255,255,255,0.2)', color: '#FFFFFF', fontSize: 13, fontWeight: 700, cursor: 'pointer' }}
                >
                  Chip Chop
                </SatinButton>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 20, marginBottom: 12, flexShrink: 0 }}>
              <div style={{ fontSize: 16, fontWeight: 700 }}>
                Prize Pool: <span style={{ color: '#F2F7FF' }}>{formatMoney(prizePool)}</span>
              </div>
              <SatinButton variant="primary"
                type="button"
                onClick={() => {
                  const stacks = [...asArray(stats.player_stacks)].filter(p => p.chips > 0).sort((a, b) => b.chips - a.chips);
                  setEditableStacks(stacks.map(p => ({ name: p.name || 'Player', chips: p.chips })));
                }}
                style={{ padding: '6px 14px', borderRadius: 6, border: '2px solid rgba(16, 84, 174, 0.5)', color: '#F2F7FF', fontSize: 13, fontWeight: 700, cursor: 'pointer' }}
              >
                Load From Tournament
              </SatinButton>
              <SatinButton variant="primary"
                type="button"
                onClick={() => {
                  setEditableStacks([...editableStacks, { name: `Player ${editableStacks.length + 1}`, chips: 0 }]);
                }}
                style={{ padding: '6px 14px', borderRadius: 6, border: '2px solid rgba(16, 84, 174,0.5)', color: '#F2F7FF', fontSize: 13, fontWeight: 700, cursor: 'pointer' }}
              >
                + Add Player
              </SatinButton>
              <div style={{ fontSize: 13, opacity: 0.65 }}>{editableStacks.length} Players</div>
            </div>

            {editableStacks.length > 0 ? (
              <div style={{ flex: 1, overflow: 'auto', minHeight: 0 }}>
                <div style={{ display: 'grid', gridTemplateColumns: '34px 1fr 140px 140px 140px 84px 36px', gap: '0 12px', padding: '6px 8px', position: 'sticky', top: 0, background: 'rgba(13,25,46,0.95)', zIndex: 2 }}>
                  <span style={{ fontSize: 12, fontWeight: 700, opacity: 0.6 }}>#</span>
                  <span style={{ fontSize: 12, fontWeight: 700, opacity: 0.6 }}>Player</span>
                  <span style={{ fontSize: 12, fontWeight: 700, opacity: 0.6 }}>Chips</span>
                  <span style={{ fontSize: 12, fontWeight: 700, color: '#F2F7FF' }}>{chopMode === 'icm' ? 'ICM Value' : 'Chop Value'}</span>
                  <span style={{ fontSize: 12, fontWeight: 700, color: '#F2F7FF' }}>{chopMode === 'icm' ? 'Chip Chop' : 'Vs ICM'}</span>
                  <span style={{ fontSize: 12, fontWeight: 700, opacity: 0.6 }}>Equity</span>
                  <span></span>
                </div>

                {(() => {
                  const stacks = editableStacks.map(p => p.chips).filter(c => c > 0);
                  const activePrizes = prizeAmounts.slice(0, stacks.length);
                  const icm = stacks.length > 1 && icmMath?.calculateICM ? icmMath.calculateICM(stacks, activePrizes) : [];
                  const chipChop = stacks.length > 1 && icmMath?.calculateChipChop ? icmMath.calculateChipChop(stacks, activePrizes) : [];
                  let icmIdx = 0;

                  return editableStacks.map((player, i) => {
                    const isValid = player.chips > 0;
                    const icmRow = isValid ? icm[icmIdx] : null;
                    const chopRow = isValid ? chipChop[icmIdx] : null;
                    if (isValid) icmIdx++;

                    return (
                      <div key={i} style={{
                        display: 'grid',
                        gridTemplateColumns: '34px 1fr 140px 140px 140px 84px 36px',
                        gap: '0 12px',
                        padding: '6px 8px',
                        alignItems: 'center',
                        background: i % 2 === 0 ? 'rgba(255,255,255,0.03)' : 'transparent',
                        borderBottom: '1px solid rgba(255,255,255,0.06)',
                      }}>
                        <span style={{ fontSize: 14, fontWeight: 800, opacity: 0.5 }}>{i + 1}</span>
                        <input
                          value={player.name}
                          onChange={e => {
                            const updated = [...editableStacks];
                            updated[i] = { ...updated[i], name: e.target.value };
                            setEditableStacks(updated);
                          }}
                          style={{
                            background: 'rgba(255,255,255,0.08)',
                            border: '1px solid rgba(255,255,255,0.15)',
                            borderRadius: 4,
                            padding: '5px 8px',
                            color: '#FFFFFF',
                            fontSize: 14,
                            fontWeight: 600,
                            fontFamily: "var(--font-inter), sans-serif",
                            width: '100%',
                          }}
                        />
                        <input
                          type="number"
                          value={player.chips || ''}
                          onChange={e => {
                            const updated = [...editableStacks];
                            updated[i] = { ...updated[i], chips: parseInt(e.target.value, 10) || 0 };
                            setEditableStacks(updated);
                          }}
                          style={{
                            background: 'rgba(255,255,255,0.08)',
                            border: '1px solid rgba(255,255,255,0.15)',
                            borderRadius: 4,
                            padding: '5px 8px',
                            color: '#FFFFFF',
                            fontSize: 14,
                            fontWeight: 700,
                            fontFamily: "var(--font-inter), sans-serif",
                            width: '100%',
                            textAlign: 'right',
                          }}
                        />
                        <span style={{ color: '#F2F7FF', fontWeight: 700, fontSize: 15, textAlign: 'right' }}>
                          {isValid && icmRow ? formatMoney(chopMode === 'icm' ? icmRow.equity : chopRow?.chop || 0) : '-'}
                        </span>
                        <span style={{ color: '#F2F7FF', fontWeight: 700, fontSize: 15, textAlign: 'right' }}>
                          {isValid && chopRow ? formatMoney(chopMode === 'icm' ? chopRow.chop : icmRow?.equity || 0) : '-'}
                        </span>
                        <span style={{ opacity: 0.7, fontSize: 13, textAlign: 'right' }}>
                          {isValid && icmRow ? `${icmRow.percentage}%` : '-'}
                        </span>
                        <SatinButton variant="danger"
                          type="button"
                          aria-label="Remove Player"
                          onClick={() => setEditableStacks(editableStacks.filter((_, j) => j !== i))}
                          style={{ border: '1px solid rgba(239,68,68,0.3)', borderRadius: 4, color: '#EF4444', fontSize: 14, cursor: 'pointer', padding: '4px 8px', fontWeight: 700 }}
                        >
                          ×
                        </SatinButton>
                      </div>
                    );
                  });
                })()}
              </div>
            ) : (
              <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 16, opacity: 0.55 }}>
                <div style={{ fontSize: 20, fontWeight: 700 }}>No Players Entered</div>
                <div style={{ fontSize: 14 }}>Click Load From Tournament Or Add Player To Begin</div>
              </div>
            )}
          </div>
        )}

        {!rehearsalScene && resolvedVenueId
          ? <FloorStatusStrip venueId={resolvedVenueId} strings={data?.dealer_strings} deviceConfig={deviceConfig} showPoweredBy={true} />
          : <FloorStatusStrip venueId={null} deviceConfig={deviceConfig} showPoweredBy={true} />}
      </div>
      </TvDisplayShell>
    </>
  );
}

function adjustColor(hex, amount) {
  try {
    const h = hex.replace('#', '');
    const r = Math.max(0, Math.min(255, parseInt(h.substring(0, 2), 16) + amount));
    const g = Math.max(0, Math.min(255, parseInt(h.substring(2, 4), 16) + amount));
    const b = Math.max(0, Math.min(255, parseInt(h.substring(4, 6), 16) + amount));
    return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
  } catch {
    return hex;
  }
}

const S = {
  loading: { minHeight: 'var(--commander-public-viewport, 100vh)', background: '#0D192E', display: 'flex', alignItems: 'center', justifyContent: 'center' },
  container: {
    width: '100%', maxWidth: '100%', boxSizing: 'border-box',
    height: 'var(--commander-public-viewport, 100vh)', maxHeight: 'var(--commander-public-viewport, 100vh)', fontFamily: "var(--font-inter), 'Segoe UI', sans-serif", color: '#FFFFFF',
    display: 'flex', flexDirection: 'column', userSelect: 'none', position: 'relative',
    overflow: 'hidden', transition: 'transform 0.5s ease', fontFeatureSettings: "'zero' 0",
    overscrollBehavior: 'none',
  },

  messageBanner: {
    flexShrink: 0, textAlign: 'center', padding: '10px 24px',
    background: 'rgba(16, 84, 174, 0.25)', borderBottom: '2px solid #1054AE',
    color: '#FFFFFF', fontSize: 26, fontWeight: 800, letterSpacing: 1,
  },
  controlBar: {
    position: 'absolute', top: 0, left: 0, right: 0, zIndex: 50,
    background: 'rgba(4, 13, 24, 0.92)', backdropFilter: 'blur(8px)',
    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10,
    padding: '12px 20px', borderBottom: '2px solid #445E77',
    flexWrap: 'wrap',
  },
  controlBtn: {
    padding: '8px 16px', borderRadius: 8, border: '2px solid', color: '#FFFFFF',
    fontSize: 14, fontWeight: 700, cursor: 'pointer', fontFamily: "var(--font-inter), sans-serif",
    transition: 'all 0.2s', opacity: 0.95,
  },
  controlBtnPrimary: { padding: '10px 26px', fontSize: 16 },
  handTimerOverlay: {
    position: 'absolute', inset: 0, zIndex: 100,
    background: 'rgba(0,0,0,0.85)', backdropFilter: 'blur(4px)',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    cursor: 'pointer',
  },
  handTimerBox: {
    textAlign: 'center', padding: 40,
    border: '4px solid rgba(239,68,68,0.5)', borderRadius: 24,
    background: 'rgba(239,68,68,0.1)',
  },
};
