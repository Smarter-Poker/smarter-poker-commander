/**
 * Tournament Director - Clock & Broadcast
 * /commander/td/[tournamentId]/clock
 * Large countdown display optimized for TV casting via HDMI/Airplay
 * Full clock controls, break management, H4H, final table mode
 * Can open in fullscreen for projector display
 */
import useTournamentToolSwitches from '../../../../src/hooks/useTournamentToolSwitches';
import { useToolShown } from '../../../../src/hooks/useToolShown';
import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import dynamic from 'next/dynamic';
import MysteryChestThemePicker from '../../../../src/components/commander/MysteryChestThemePicker';
const MysteryChestOverlay = dynamic(() => import('../../../../src/components/commander/MysteryChestOverlay'), { ssr: false });
import { useRouter } from 'next/router';
import SEOHead from '../../../../src/components/seo/SEOHead';
import CommanderLayout from '../../../../src/components/commander/shared/CommanderLayout';
import LoadError from '../../../../src/components/commander/shared/LoadError';
import useTournamentRealtime from '../../../../src/hooks/useTournamentRealtime';
import useClientNow from '../../../../src/hooks/useClientNow';
import { broadcastChange } from '../../../../src/lib/commander/useCommanderSync';
import { Trophy, LayoutGrid, Users, Monitor, Play, Pause, SkipForward, SkipBack, Loader2, RefreshCw, Maximize, Minimize, Coffee, Hand, Star, Volume2, VolumeX, Plus, Minus, DollarSign, FileText, Square, Timer, UserPlus, Coins, Megaphone, Clock, RotateCcw, Keyboard, Layers, CheckCircle2, TrendingUp, BookOpen, ShieldAlert, WifiOff, Bell, Gift, Shuffle, Search, X, Archive, Radio, Handshake, UtensilsCrossed } from 'lucide-react';
import { busEmit } from '../../../../src/engine/EventBus';
import { commanderFetch } from '../../../../src/lib/commander/commanderFetch';
import { printSeatChangeCards } from '../../../../src/lib/commander/receiptTemplates';
import PageBar from '../../../../src/components/commander/shared/PageBar';
import { apiData, asArray, readJson } from '../../../../src/lib/commander/apiShape';
import { isHardwareWedgeBurstActive } from '../../../../src/lib/commander/hardwareWedgeState';
import { playLevelEnd, playClockWarning, playTone } from '../../../../src/lib/commander/soundEngine';
import { announceCustom } from '../../../../src/lib/commander/paAnnouncer';
import {
  ANNOUNCER_VOICES,
  ANNOUNCER_VOICE_EVENT,
  AUDIO_LOCK_EVENT,
  DEFAULT_ANNOUNCER_VOICE,
  PAUSE_REASON_PRESETS,
  getSelectedAnnouncerVoice,
  hasSavedLocalAnnouncerVoice,
  setSelectedAnnouncerVoice,
  normalizeAnnouncerVoice,
  getAudioUnlockState,
  armRoomAudio,
  preloadAnnouncerVoice,
  previewAnnouncerVoice,
} from '../../../../src/lib/commander/announcementVoices';
import { calculateOverlayRadar } from '../../../../src/lib/commander/tournamentMath';
import {
  TDA_2024_QUICK_RULES,
  formatTournamentCurrency,
  getActiveMixedGame,
  resolveSimultaneousBubbleBusts,
  evaluateFinalTableStructureAdjustment,
  estimateTournamentFinishTime,
  summarizeMysteryBountyVault,
  normalizeShotClockConfig,
  PRESET_FLOOR_ANNOUNCEMENTS,
  computeLivePaceDriftAndOverflow,
  evaluateBubbleProtectionAndVipAlerts,
} from '../../../../src/lib/commander/tournamentAnalytics';
import { SatinButton, SatinChip, SatinDialog } from '../../../../src/components/commander/shared/Satin';

const PAUSE_ETA_PRESETS = [
  { minutes: 5, label: '+5m ETA' },
  { minutes: 10, label: '+10m ETA' },
  { minutes: 15, label: '+15m ETA' },
  { minutes: 45, label: '+45m Dinner ETA' },
];
const FINAL_HAND_COUNTS = [3, 4, 5, 6, 7];

const Wave4TdOperationsPanels = dynamic(
  () => import('../../../../src/components/commander/td/Wave4TdOperationsPanels'),
  { ssr: false }
);
const Wave5TdOperationsPanels = dynamic(
  () => import('../../../../src/components/commander/td/Wave5TdOperationsPanels'),
  { ssr: false }
);
const Wave6TdOperationsPanels = dynamic(
  () => import('../../../../src/components/commander/td/Wave6TdOperationsPanels'),
  { ssr: false }
);

const TdWave2OperationsDrawer = dynamic(
  () => import('../../../../src/components/commander/td/TdWave2OperationsDrawer'),
  { ssr: false }
);

const SCHEDULE_PUSH_ACTIONS = [
  { type: 'late_reg_closing', label: 'Late Reg Closing' },
  { type: 'dinner_break', label: 'Dinner Break' },
  { type: 'dinner_break_ending', label: 'Dinner Ending' },
  { type: 'bag_and_tag', label: 'Bag & Tag' },
  { type: 'day2_seat_draw', label: 'Day 2 Seat Draw' },
];

const triggerTvTournamentMoment = (vid, payload) => {
  if (!vid) return;
  import('../../../../src/lib/commander/tvRealtime')
    .then((rt) => rt.broadcastTvSignal?.(vid, 'tournament_moment', payload))
    .catch(() => {});
};

function computeLateRegRemainingMinutes(structure, currentIndex, remainingSeconds, lateRegLevels) {
  if (!Array.isArray(structure) || structure.length === 0) return 0;
  const targetPlayLevels = Math.max(0, Number(lateRegLevels) || 0);
  if (targetPlayLevels <= 0) return 0;
  let playCount = 0;
  let cutoff = structure.length - 1;
  for (let i = 0; i < structure.length; i++) {
    if (!structure[i]?.is_break) {
      playCount += 1;
      if (playCount === targetPlayLevels) {
        cutoff = i;
        break;
      }
    }
  }
  const idx = Math.max(0, Number(currentIndex) || 0);
  if (idx > cutoff) return 0;
  let secs = Math.max(0, Number(remainingSeconds) || 0);
  for (let i = idx + 1; i <= cutoff; i++) {
    const mins = Number(structure[i]?.duration ?? structure[i]?.duration_minutes ?? 0);
    if (Number.isFinite(mins) && mins > 0) secs += mins * 60;
  }
  return Math.round(secs / 60);
}

function formatOverlayRadarLabel(status, overlayAmount) {
  const key = String(status || '').toLowerCase().trim();
  if (key === 'covered' || key === 'met' || overlayAmount <= 0) {
    return { label: 'Guarantee Covered', colorClass: 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]' };
  }
  if (key.includes('pace') || key.includes('track') || key === 'projected_covered' || key === 'healthy') {
    return { label: 'On Pace To Cover', colorClass: 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]' };
  }
  if (key.includes('locked') || key.includes('closed') || key.includes('confirmed')) {
    return { label: 'Overlay Locked', colorClass: 'bg-[#DC2626]/15 border-[#DC2626]/40 text-[#F2F7FF]' };
  }
  return { label: 'Overlay Risk', colorClass: 'bg-[#DC2626]/15 border-[#DC2626]/40 text-[#F2F7FF]' };
}

const TD_CLOCK_PA_KEY = 'commander_td_clock_pa';

function findNextColorUpLocal(structure, currentIndex, remainingSeconds) {
  if (!Array.isArray(structure) || structure.length === 0) return null;
  const startIdx = Math.max(0, Number(currentIndex) || 0);
  let secs = Math.max(0, Number(remainingSeconds) || 0);
  for (let i = startIdx; i < structure.length; i++) {
    const row = structure[i];
    if (!row) continue;
    if (row.is_break && (row.color_up || /color[\s-]*up/i.test(String(row.label || '')))) {
      return {
        break_index: i,
        label: row.label || 'Color-Up Break',
        color_up: row.color_up || null,
        minutes_until: i === startIdx ? 0 : Math.max(0, Math.ceil(secs / 60))
      };
    }
    if (i > startIdx) {
      const mins = Number(row.duration ?? row.duration_minutes ?? 0);
      if (Number.isFinite(mins) && mins > 0) secs += mins * 60;
    }
  }
  return null;
}

function buildLevelAnnouncement(row, displayLevel) {
  if (!row) return '';
  if (row.is_break) {
    const dur = Number(row.duration ?? row.duration_minutes ?? 0);
    return `Attention Players, Break Has Started. ${row.label || 'Scheduled Break'}${dur > 0 ? `, ${dur} Minutes` : ''}.`;
  }
  const sb = Number(row.small_blind || 0);
  const bb = Number(row.big_blind || 0);
  const ante = Number(row.ante || 0);
  if (ante > 0 && bb > 0 && ante === bb) {
    return `Level ${displayLevel}, Blinds ${sb.toLocaleString()} And ${bb.toLocaleString()} With A ${ante.toLocaleString()} Big Blind Ante.`;
  }
  if (ante > 0) {
    return `Level ${displayLevel}, Blinds ${sb.toLocaleString()} And ${bb.toLocaleString()} With A ${ante.toLocaleString()} Ante.`;
  }
  return `Level ${displayLevel}, Blinds ${sb.toLocaleString()} And ${bb.toLocaleString()}.`;
}

const extractErrorMessage = (err, fallback = 'Action Failed. Please Try Again.') =>
  typeof err === 'string' ? err : err?.message || fallback;

function parseTimeInputToSeconds(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (s.includes(':')) {
    const parts = s.split(':');
    if (parts.length !== 2) return null;
    const mins = parseInt(parts[0], 10);
    const secs = parseInt(parts[1], 10);
    if (!Number.isFinite(mins) || !Number.isFinite(secs) || mins < 0 || secs < 0 || secs > 59) return null;
    return mins * 60 + secs;
  }
  const minsOnly = Number(s);
  if (!Number.isFinite(minsOnly) || minsOnly < 0) return null;
  return Math.round(minsOnly * 60);
}

const NAV_ITEMS = [
  { key: 'control', path: '' }, { key: 'tables', path: '/tables' },
  { key: 'players', path: '/players' }, { key: 'payouts', path: '/payouts' },
  { key: 'reports', path: '/reports' }, { key: 'clock', path: '/clock' },
];
const NAV_ICONS = { control: Trophy, tables: LayoutGrid, players: Users, payouts: DollarSign, reports: FileText, clock: Monitor };

function formatClock(seconds) {
  const s = Number(seconds);
  if (!Number.isFinite(s) || s < 0) return '--:--';
  const m = Math.floor(s / 60);
  const rem = Math.floor(s % 60);
  return `${m}:${String(rem).padStart(2, '0')}`;
}

// ── Floor announcements ────────────────────────────────────────────────────
// One tap = the banner on every clock display (message.js writes
// settings.clock_state.current_message) AND the matching push to every
// registered player (notify.js). The two used to be separate screens and the
// push side had no caller at all, so nobody outside the room ever heard a
// break call.
const FLOOR_ANNOUNCEMENTS = [
  {
    key: 'tournament_starting', label: 'Shuffle Up & Deal', icon: Play, color: '#F2F7FF',
    message: 'Tournament Starting - Shuffle Up And Deal', messageType: 'announcement', durationSeconds: 180,
    notifyType: 'custom',
    notifyMessage: 'Attention Players, Welcome To The Tournament. Shuffle Up And Deal.',
    clipKey: 'tournament_starting'
  },
  {
    key: 'break', label: 'Break Time', icon: Coffee, color: '#F2F7FF',
    message: 'Break Time', messageType: 'announcement', durationSeconds: 300,
    notifyType: 'break', clipKey: 'break_started'
  },
  {
    key: 'break_ending', label: 'Break Ending, Two Minutes', icon: Timer, color: '#F2F7FF',
    message: 'Break Ending, Two Minutes', messageType: 'alert', durationSeconds: 120,
    notifyType: 'break_ending', clipKey: 'break_ending'
  },
  {
    key: 'registration_closing', label: 'Registration Closing', icon: UserPlus, color: '#EF4444',
    message: 'Registration Closing', messageType: 'alert', durationSeconds: 300,
    notifyType: 'custom',
    notifyMessage: 'Registration Is Closing. This Is The Last Call To Enter Or Re-Enter.',
    clipKey: 'registration_closing'
  },
  {
    key: 'hand_for_hand', label: 'Hand-For-Hand', icon: Hand, color: '#EF4444',
    message: 'Hand-For-Hand Play Active', messageType: 'hand_for_hand', durationSeconds: 300,
    notifyType: 'custom',
    notifyMessage: 'Attention Players, We Are Now Hand For Hand. Dealers Please Hold After The Current Hand.',
    clipKey: 'hand_for_hand'
  },
  {
    key: 'final_table', label: 'Final Table', icon: Star, color: '#F2F7FF',
    message: 'Final Table', messageType: 'announcement', durationSeconds: 300,
    notifyType: 'final_table', clipKey: 'final_table'
  },
  {
    key: 'color_up', label: 'Color Up', icon: Coins, color: '#F2F7FF',
    message: 'Color Up', messageType: 'announcement', durationSeconds: 300,
    notifyType: 'custom',
    notifyMessage: 'Color Up In Progress. Please Stack Your Chips For The Race.',
    clipKey: 'color_up'
  },
  {
    key: 'last_hand', label: 'Last Hand (3 More Hands)', icon: Clock, color: '#F2F7FF',
    message: 'Last Hand - Deal Three More Hands', messageType: 'alert', durationSeconds: 180,
    notifyType: 'custom',
    notifyMessage: 'Attention Dealers, Please Finish The Current Hand And Deal Three More Hands.',
    clipKey: 'last_hand'
  },
  {
    key: 'seats_open', label: 'Seats Open', icon: Users, color: '#F2F7FF',
    message: 'Seats Open - Check In At Brush Desk', messageType: 'announcement', durationSeconds: 180,
    notifyType: 'custom',
    notifyMessage: 'Attention Poker Players, Seats Are Now Open. Please Check In With The Brush Desk.',
    clipKey: 'seats_open'
  },
  {
    key: 'in_the_money', label: 'In The Money', icon: DollarSign, color: '#F2F7FF',
    message: 'Congratulations Players - In The Money', messageType: 'announcement', durationSeconds: 240,
    notifyType: 'custom',
    notifyMessage: 'Congratulations Players, You Are Now In The Money.',
    clipKey: 'in_the_money'
  },
  {
    key: 'dinner_break', label: 'Dinner Break', icon: UtensilsCrossed, color: '#F2F7FF',
    message: 'Dinner Break In Progress', messageType: 'announcement', durationSeconds: 300,
    notifyType: 'dinner_break',
    notifyMessage: 'Attention Players, Dinner Break Has Started. Please Leave Chips Visible On The Table.',
    clipKey: 'dinner_break'
  },
  {
    key: 'bag_and_tag', label: 'Bag And Tag', icon: Archive, color: '#F2F7FF',
    message: 'End Of Flight - Bag And Tag', messageType: 'alert', durationSeconds: 300,
    notifyType: 'bag_and_tag',
    notifyMessage: 'Attention Players And Dealers, Play Has Concluded For Tonight. Please Bag And Tag Your Chips.',
    clipKey: 'bag_and_tag'
  },
  {
    key: 'final_hands', label: 'Final Hands', icon: Clock, color: '#F2F7FF',
    message: 'Final Hands Of The Night', messageType: 'alert', durationSeconds: 240,
    notifyType: 'custom',
    notifyMessage: 'Attention Dealers And Players, Final Hands Of The Night Are Now Underway.',
    clipKey: 'final_hands'
  },
  {
    key: 'deal_discussion', label: 'Deal Discussion', icon: Handshake, color: '#F2F7FF',
    message: 'Clock Paused For Deal Discussion', messageType: 'announcement', durationSeconds: 300,
    notifyType: 'custom',
    notifyMessage: 'Attention Players, The Tournament Clock Is Paused For A Deal Discussion.',
    clipKey: 'deal_discussion'
  }
];

// Approximate wall-clock time late registration closes: remaining seconds of
// the current level plus the full duration of every structure row (breaks
// included, since they delay it) up to and including the lateRegLevels-th play level.
function lateRegCloseDate(blindStructure, currentLevelIdx, remainingSeconds, lateRegLevels) {
  if (!Array.isArray(blindStructure) || blindStructure.length === 0) return null;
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
  const idx = Number(currentLevelIdx) || 0;
  if (idx > cutoff) return null;
  let secs = Math.max(0, Number(remainingSeconds) || 0);
  for (let i = idx + 1; i <= cutoff; i++) {
    const row = blindStructure[i];
    secs += ((row?.duration ?? row?.duration_minutes ?? 0) * 60);
  }
  return new Date(Date.now() + secs * 1000);
}

// Render the broadcast at TV dimensions, then fit the full board into its preview.
const MIRROR_WIDTH = 1280;
const MIRROR_HEIGHT = 720;

function ClockMirror({ tournamentId, isFullscreen, toggleFullscreen }) {
  const container = useRef(null);
  useEffect(() => {
    if (isFullscreen) return;
    const node = container.current;
    const fit = () => node.style.setProperty('--mirror-scale',
      String(Math.min(node.clientWidth / MIRROR_WIDTH, node.clientHeight / MIRROR_HEIGHT)));
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(node);
    return () => observer.disconnect();
  }, [isFullscreen]);

  return (
    <div ref={container} className={`w-full bg-black relative overflow-hidden ${isFullscreen ? 'flex-1' : 'aspect-[16/9] max-h-[50vh]'}`}>
      <iframe
        src={`/commander/tournaments/${tournamentId}/clock-display?preview=1&muted=1`}
        className="absolute border-0 pointer-events-none"
        title="Clock Mirror"
        style={isFullscreen ? { inset: 0, width: '100%', height: '100%' } : {
          top: '50%', left: '50%', width: MIRROR_WIDTH, height: MIRROR_HEIGHT, maxWidth: 'none',
          transform: 'translate(-50%, -50%) scale(var(--mirror-scale, 0))',
        }}
      />
      {isFullscreen && (
        <SatinButton variant="secondary" onClick={toggleFullscreen} aria-label="Exit Fullscreen" className="absolute top-4 right-4 z-50 p-3 hover:bg-black/80 rounded-full backdrop-blur">
          <Minimize className="w-6 h-6 text-white" />
        </SatinButton>
      )}
    </div>
  );
}

export default function TDClock() {

  useEffect(() => { busEmit.sessionStart('commander-td-tournamentId-clock'); }, []);
  const router = useRouter();
  const { tournamentId } = router.query;
  const [floor, setFloor] = useState(null);
  const toolSwitches = useTournamentToolSwitches();
  // Tool usage for Tournament Settings (once per device per day while the tool is on).
  useToolShown('finish_eta', toolSwitches.isOn('finish_eta'));
  // B-30: ticks the manual break countdown once a second.
  const [nowMs] = useClientNow({ asNumber: true, intervalMs: 1000 });
  const [clockMeta, setClockMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [clockSeconds, setClockSeconds] = useState(null);
  const [actionLoading, setActionLoading] = useState(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [messageText, setMessageText] = useState('');
  const [broadcastOverPa, setBroadcastOverPa] = useState(true);
  const [customPauseReason, setCustomPauseReason] = useState('');
  const [showMessage, setShowMessage] = useState(false);
  const [showEndConfirm, setShowEndConfirm] = useState(false);
  // Key of the floor announcement currently being sent (banner + push).
  const [announcing, setAnnouncing] = useState(null);
  // Direct MM:SS set_time override input
  const [setTimeInput, setSetTimeInput] = useState('');
  // Optional 30s Shot Clock panel
  const [shotClockOpen, setShotClockOpen] = useState(false);
  const [shotClockPreset, setShotClockPreset] = useState(30);
  const [shotClockRemaining, setShotClockRemaining] = useState(30);
  const [shotClockRunning, setShotClockRunning] = useState(false);
  const shotClockConfig = useMemo(() => normalizeShotClockConfig(floor?.tournament || {}), [floor?.tournament]);
  // Voice PA Announcements toggle & selected human announcer voice (persisted in localStorage)
  const [paEnabled, setPaEnabled] = useState(false);
  const [announcerVoice, setAnnouncerVoice] = useState(DEFAULT_ANNOUNCER_VOICE);
  const [audioLockState, setAudioLockState] = useState('unknown');

  // Synchronized Hand-For-Hand Table Tracker state
  const [h4hState, setH4hState] = useState(null);
  const [h4hBusy, setH4hBusy] = useState('');

  // Wave 2: Offline resilience, Schedule Push Notify, Mixed-Game Orbit Override, TDA 2024 & Seat Penalties
  const [isOnline, setIsOnline] = useState(true);
  const [pushBusyType, setPushBusyType] = useState(null);
  const [mixedGameStepOffset, setMixedGameStepOffset] = useState(0);
  const [advancingMixedGame, setAdvancingMixedGame] = useState(false);
  const [tdaDrawerOpen, setTdaDrawerOpen] = useState(false);
  const [tdaSearch, setTdaSearch] = useState('');
  const [penaltyTable, setPenaltyTable] = useState('1');
  const [penaltySeat, setPenaltySeat] = useState('1');
  const [seatPenalties, setSeatPenalties] = useState([]);

  // Wave 3 TD Clock Operations state
  const [bubbleResolverOpen, setBubbleResolverOpen] = useState(false);
  const [bubbleMode, setBubbleMode] = useState('starting_stack');
  const [bubblePayoutSlotsInput, setBubblePayoutSlotsInput] = useState('500, 0');
  const [bubblePlayers, setBubblePlayers] = useState([
    { id: 'b1', player_name: 'Seat A', table_number: '1', pre_hand_chips: '25000' },
    { id: 'b2', player_name: 'Seat B', table_number: '2', pre_hand_chips: '18000' },
  ]);
  const [breakRollCall, setBreakRollCall] = useState({});
  const [mbManualOverride, setMbManualOverride] = useState(null);
  const [mbBusy, setMbBusy] = useState(false);
  const [presetBusyId, setPresetBusyId] = useState(null);
  const [soundcheckBusy, setSoundcheckBusy] = useState(false);
  const [customClipBusyId, setCustomClipBusyId] = useState(null);
  const [wave2OpsOpen, setWave2OpsOpen] = useState(false);

  const announcerVoiceChoices = useMemo(() => {
    const list = Array.isArray(ANNOUNCER_VOICES) ? [...ANNOUNCER_VOICES] : [];
    if (!list.some((v) => v?.id === 'mateo')) {
      list.push({ id: 'mateo', label: 'Mateo' });
    }
    return list;
  }, []);

  const filteredTdaRules = useMemo(() => {
    const q = tdaSearch.trim().toLowerCase();
    if (!q) return TDA_2024_QUICK_RULES;
    return TDA_2024_QUICK_RULES.filter(
      (r) => r.rule.toLowerCase().includes(q)
        || r.title.toLowerCase().includes(q)
        || r.summary.toLowerCase().includes(q)
    );
  }, [tdaSearch]);

  // ── Toast notification state ──
  const [toast, setToast] = useState(null);

  // ── Toast auto-dismiss (5s when an Undo action is attached) ──
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.undoAction ? 5500 : 4000);
    return () => clearTimeout(t);
  }, [toast]);

  const timerRef = useRef(null);
  const shotTimerRef = useRef(null);
  const containerRef = useRef(null);
  const actionBusyRef = useRef(false);
  const warnedManualBreakRef = useRef(null);
  // Server-Clock Drift Correction refs: offset = server_now_ms - Date.now()
  const serverOffsetRef = useRef(0);
  const targetEndServerMsRef = useRef(null);
  const prevClockSecsRef = useRef(null);
  const floorReadRevision = useRef(0);
  const activeTournament = useRef(tournamentId);
  activeTournament.current = tournamentId;
  const warnedLevelRef = useRef(null);
  const warned30LevelRef = useRef(null);
  const warned10LevelRef = useRef(null);
  const lastAnnouncedLevelRef = useRef(null);
  const lastManualBreakRef = useRef(null);
  const paEnabledRef = useRef(false);
  const announcerVoiceRef = useRef(DEFAULT_ANNOUNCER_VOICE);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(TD_CLOCK_PA_KEY);
      const enabled = saved === 'true' || saved === '1';
      setPaEnabled(enabled);
      paEnabledRef.current = enabled;
      if (enabled) preloadAnnouncerVoice(getSelectedAnnouncerVoice()).catch(() => {});
    } catch { /* storage unavailable */ }
    const voice = getSelectedAnnouncerVoice();
    setAnnouncerVoice(voice);
    announcerVoiceRef.current = voice;
    setAudioLockState(getAudioUnlockState());
    // Inherit venue-wide default announcer voice when this tablet has no local override
    if (!hasSavedLocalAnnouncerVoice()) {
      commanderFetch('/api/commander/settings')
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          const roomVoice = j?.data?.default_announcer_voice;
          if (roomVoice && !hasSavedLocalAnnouncerVoice()) {
            const norm = normalizeAnnouncerVoice(roomVoice);
            setAnnouncerVoice(norm);
            announcerVoiceRef.current = norm;
          }
        })
        .catch(() => {});
    }
    const onVoiceChange = (ev) => {
      const next = normalizeAnnouncerVoice(ev?.detail?.voiceId || getSelectedAnnouncerVoice());
      setAnnouncerVoice(next);
      announcerVoiceRef.current = next;
    };
    const onLockChange = (ev) => {
      setAudioLockState(ev?.detail?.state || getAudioUnlockState());
    };
    window.addEventListener(ANNOUNCER_VOICE_EVENT, onVoiceChange);
    window.addEventListener(AUDIO_LOCK_EVENT, onLockChange);
    return () => {
      window.removeEventListener(ANNOUNCER_VOICE_EVENT, onVoiceChange);
      window.removeEventListener(AUDIO_LOCK_EVENT, onLockChange);
    };
  }, []);

  const handleSelectAnnouncerVoice = (nextId) => {
    const clean = String(nextId || '').trim().toLowerCase();
    const saved = clean === 'mateo' ? (() => {
      try { window.localStorage?.setItem('commander_announcer_voice', 'mateo'); } catch { /* ignore */ }
      return 'mateo';
    })() : setSelectedAnnouncerVoice(nextId);
    setAnnouncerVoice(saved);
    announcerVoiceRef.current = saved;
    if (paEnabledRef.current) preloadAnnouncerVoice(saved).catch(() => {});
  };

  const togglePaAnnouncements = () => {
    setPaEnabled(prev => {
      const next = !prev;
      paEnabledRef.current = next;
      try { localStorage.setItem(TD_CLOCK_PA_KEY, next ? 'true' : 'false'); } catch { /* ignore */ }
      setToast({
        type: 'success',
        text: next ? 'Voice PA Announcements Enabled.' : 'Voice PA Announcements Muted.'
      });
      return next;
    });
  };

  const fetchFloor = useCallback(async (signal) => {
    if (!router.isReady) return null;
    if (!tournamentId) return;
    const revision = ++floorReadRevision.current;
    const isCurrent = () => floorReadRevision.current === revision && activeTournament.current === tournamentId;
    const isAbortSignal = signal && typeof signal === 'object' && 'aborted' in signal;
    const fetchOpts = isAbortSignal ? { signal } : {};
    try {
      // Payload split: fetch floor-view for counts/alerts and /clock for
      // authoritative server_now_ms, is_bba, and next_color_up metadata.
      const [res, clockRes] = await Promise.all([
        commanderFetch(
          `/api/commander/tournaments/${tournamentId}/floor-view?include=tournament,clock,stats,alerts,tables,entries`,
          fetchOpts
        ),
        commanderFetch(
          `/api/commander/tournaments/${tournamentId}/clock`,
          fetchOpts
        ).catch(() => null)
      ]);
      if (!res.ok) throw new Error(`Request Failed (${res.status})`);
      const json = await readJson(res);
      const clockJson = clockRes && clockRes.ok ? await readJson(clockRes) : null;
      if (!isCurrent()) return;

      if (clockJson?.success) {
        const cData = apiData(clockJson);
        const serverNowMs = cData.server_now_ms || Date.now();
        serverOffsetRef.current = serverNowMs - Date.now();
        setClockMeta({
          is_bba: Boolean(cData.is_bba),
          next_color_up: cData.next_color_up || null,
          currentBlind: cData.currentBlind || null,
          meta: cData.meta || null,
          estimatedResumeAt: cData.clock?.estimatedResumeAt || null,
          estimatedResumeSecondsLeft: cData.clock?.estimatedResumeSecondsLeft ?? null,
          pauseEtaReady: Boolean(cData.clock?.pauseEtaReady),
          finalHands: cData.clock?.finalHands || null,
          customPaClips: asArray(cData.customPaClips),
          wave4_telemetry: cData.wave4_telemetry || null,
          wave5_telemetry: cData.wave5_telemetry || null,
          wave6_telemetry: cData.wave6_telemetry || null,
          wave7_telemetry: cData.wave7_telemetry || null,
          wave8_telemetry: cData.wave8_telemetry || null,
          lastClockUndo: cData.lastClockUndo || cData.clock?.lastClockUndo || cData.last_clock_undo || null,
          clockAuditLog: asArray(cData.clockAuditLog || cData.clock_audit_log),
          colorUpDetails: cData.colorUpDetails || cData.color_up_details || cData.clock?.colorUpDetails || null,
        });
      }

      if (json?.success) {
        const d = apiData(json);
        setLoadError(null);
        setFloor(d);
        const cs = d.clock?.clock_state;
        const cData = clockJson?.success ? apiData(clockJson) : null;
        const serverNowMs = (cData?.server_now_ms || Date.now());
        if (cData?.server_now_ms) {
          serverOffsetRef.current = serverNowMs - Date.now();
        }
        const authSecs = cData?.clock?.timeRemaining !== undefined
          ? cData.clock.timeRemaining
          : cs?.remaining_seconds;
        if (authSecs !== undefined && authSecs !== null) {
          const clampedSecs = Math.max(0, Number(authSecs) || 0);
          setClockSeconds(clampedSecs);
          prevClockSecsRef.current = clampedSecs;
          if (cs?.status === 'running') {
            targetEndServerMsRef.current = (Date.now() + serverOffsetRef.current) + clampedSecs * 1000;
          } else {
            targetEndServerMsRef.current = null;
          }
        }
      } else {
        setLoadError(extractErrorMessage(json?.error, 'Could Not Load Tournament Clock.'));
      }
    } catch (err) {
      if (isCurrent() && err.name !== 'AbortError') {
        console.warn(err);
        setLoadError(extractErrorMessage(err, 'Could Not Load Tournament Clock.'));
      }
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [router.isReady, tournamentId]);

  const fetchHandForHand = useCallback(async (signal) => {
    if (!router.isReady || !tournamentId) return;
    const isAbortSignal = signal && typeof signal === 'object' && 'aborted' in signal;
    const fetchOpts = isAbortSignal ? { signal } : {};
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/hand-for-hand`, fetchOpts);
      if (!res.ok) return;
      const json = await readJson(res);
      if (json?.success) setH4hState(apiData(json));
    } catch (err) {
      if (err?.name !== 'AbortError') console.warn('Clock H4H fetch error:', err);
    }
  }, [router.isReady, tournamentId]);

  // Offline Clock Resilience: track navigator.onLine and resync on reconnect
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    setIsOnline(navigator.onLine !== false);
    const onOnline = () => {
      setIsOnline(true);
      fetchFloor();
      setToast({ type: 'success', text: 'Connection Restored. Clock Resynced With Server.' });
    };
    const onOffline = () => {
      setIsOnline(false);
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [fetchFloor]);

  // Realtime first: 30s fallback while the channel is unproven, 5 minutes
  // once it has delivered. The countdown ticks locally in between either way.
  useTournamentRealtime(tournamentId, () => {
    fetchFloor();
    fetchHandForHand();
  }, { poll: true });
  useEffect(() => {
    const controller = new AbortController();
    fetchFloor(controller.signal);
    fetchHandForHand(controller.signal);
    return () => { controller.abort(); };
  }, [fetchFloor, fetchHandForHand]);

  // Fast 5-second synchronization poll while Hand-For-Hand mode is active
  const isH4hActiveClock = Boolean(floor?.alerts?.hand_for_hand || h4hState?.active);
  useEffect(() => {
    if (!tournamentId || !isH4hActiveClock) return;
    const poll = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      fetchHandForHand();
    }, 5000);
    return () => clearInterval(poll);
  }, [tournamentId, isH4hActiveClock, fetchHandForHand]);

  // Server-drift-corrected countdown anchored to serverOffsetRef
  useEffect(() => {
    if (timerRef.current) clearInterval(timerRef.current);
    const cs = floor?.clock?.clock_state;
    const currentIdx = floor?.clock?.current_level ?? 0;
    const structure = Array.isArray(floor?.tournament?.blind_structure) ? floor.tournament.blind_structure : [];
    const activeRow = structure[currentIdx] || null;
    const isBreakRow = Boolean(activeRow?.is_break);

    if (cs?.status === 'running') {
      if (targetEndServerMsRef.current == null && prevClockSecsRef.current != null) {
        targetEndServerMsRef.current = (Date.now() + serverOffsetRef.current) + prevClockSecsRef.current * 1000;
      }
      timerRef.current = setInterval(() => {
        const estimatedServerNow = Date.now() + serverOffsetRef.current;
        const nextSecs = targetEndServerMsRef.current != null
          ? Math.max(0, Math.round((targetEndServerMsRef.current - estimatedServerNow) / 1000))
          : Math.max(0, (prevClockSecsRef.current ?? 0) - 1);
        const prev = prevClockSecsRef.current;
        if (nextSecs === prev) return;
        prevClockSecsRef.current = nextSecs;

        // Reset warning latches if TD added time back above threshold
        if (nextSecs > 65 && warnedLevelRef.current === currentIdx) warnedLevelRef.current = null;
        if (nextSecs > 35 && warned30LevelRef.current === currentIdx) warned30LevelRef.current = null;
        if (nextSecs > 15 && warned10LevelRef.current === currentIdx) warned10LevelRef.current = null;

        // One-minute warning (fires once per level when crossing 60s)
        if (prev != null && prev > 60 && nextSecs <= 60 && nextSecs > 0 && warnedLevelRef.current !== currentIdx) {
          warnedLevelRef.current = currentIdx;
          playClockWarning();
          if (paEnabledRef.current) {
            announceCustom(
              isBreakRow
                ? 'One Minute Remaining In Break. Players Please Take Your Seats.'
                : 'One Minute Remaining In The Current Level.',
              {
                force: true,
                playChime: false,
                delayMs: 350,
                clipKey: isBreakRow ? 'break_one_minute' : 'one_minute_warning',
                voiceId: announcerVoiceRef.current,
              }
            );
          }
        }

        // 30-second and 10-second end-of-level countdown cues
        if (prev != null && prev > 30 && nextSecs <= 30 && nextSecs > 10 && warned30LevelRef.current !== currentIdx) {
          warned30LevelRef.current = currentIdx;
          playTone({ freq: 880, duration: 0.14, gain: 0.18 });
        }
        if (prev != null && prev > 10 && nextSecs <= 10 && nextSecs > 0 && warned10LevelRef.current !== currentIdx) {
          warned10LevelRef.current = currentIdx;
          playTone({ freq: 1174.66, duration: 0.18, gain: 0.22 });
        }

        // Level end alert
        if (prev != null && prev > 0 && nextSecs === 0) {
          playLevelEnd();
        }

        setClockSeconds(nextSecs);
      }, 500);
    } else {
      targetEndServerMsRef.current = null;
    }
    return () => { if (timerRef.current) clearInterval(timerRef.current); };
  }, [floor?.clock?.clock_state?.status, floor?.clock?.current_level, floor?.tournament?.blind_structure]);

  // Voice PA announcements on level advance and break start
  useEffect(() => {
    if (!floor?.tournament) return;
    const currentIdx = floor.clock?.current_level ?? 0;
    const manualBreakNow = Boolean(floor.alerts?.on_break);
    const structure = Array.isArray(floor.tournament.blind_structure) ? floor.tournament.blind_structure : [];

    // Baseline on first load so opening the screen never blurts out an announcement
    if (lastAnnouncedLevelRef.current === null) {
      lastAnnouncedLevelRef.current = currentIdx;
      lastManualBreakRef.current = manualBreakNow;
      return;
    }

    if (currentIdx !== lastAnnouncedLevelRef.current) {
      lastAnnouncedLevelRef.current = currentIdx;
      warnedLevelRef.current = null;
      warned30LevelRef.current = null;
      warned10LevelRef.current = null;
      if (paEnabledRef.current) {
        const row = structure[currentIdx];
        let displayNum = 0;
        for (let i = 0; i <= currentIdx && i < structure.length; i++) {
          if (!structure[i]?.is_break) displayNum += 1;
        }
        const msg = buildLevelAnnouncement(row, displayNum || 1);
        if (msg) {
          announceCustom(msg, {
            force: true,
            clipKey: row?.is_break ? 'break_started' : 'level_up',
            voiceId: announcerVoiceRef.current,
          });
        }
      }
    }

    if (manualBreakNow && !lastManualBreakRef.current) {
      if (paEnabledRef.current) {
        announceCustom('Attention Players, Tournament Break Has Started.', {
          force: true,
          clipKey: 'break_started',
          voiceId: announcerVoiceRef.current,
        });
      }
    }
    lastManualBreakRef.current = manualBreakNow;
  }, [floor?.clock?.current_level, floor?.alerts?.on_break, floor?.tournament]);

  // ── Seat Change Cards ──
  // Shared template module: identical paper on every screen and at the floor
  // print station, dealer copy + player copy, from-seat and chip count included.
  const printAutoBreakReceipts = (autoBreakResult) => {
    const receipts = autoBreakResult?.receipts || [];
    if (receipts.length === 0) return false;
    const printed = printSeatChangeCards(receipts);
    if (!printed) {
      setToast({ type: 'error', text: 'Popup Blocked. Seat Change Cards Are Waiting At The Print Station.' });
    }
    return printed;
  };

  // Optional Shot Clock countdown
  useEffect(() => {
    setShotClockRunning(false);
    setShotClockPreset(shotClockConfig.seconds);
    setShotClockRemaining(shotClockConfig.seconds);
    if (!shotClockConfig.enabled) setShotClockOpen(false);
  }, [tournamentId, shotClockConfig.enabled, shotClockConfig.seconds]);

  useEffect(() => {
    if (shotTimerRef.current) clearInterval(shotTimerRef.current);
    if (!shotClockConfig.enabled || !shotClockRunning) return;
    shotTimerRef.current = setInterval(() => {
      setShotClockRemaining(prev => {
        if (prev <= 1) {
          setShotClockRunning(false);
          playTone({ freq: 660, duration: 0.5, gain: 0.25 });
          return 0;
        }
        if (prev === 6) playTone({ freq: 980, duration: 0.15, gain: 0.25 });
        return prev - 1;
      });
    }, 1000);
    return () => { if (shotTimerRef.current) clearInterval(shotTimerRef.current); };
  }, [shotClockRunning, shotClockConfig.enabled]);

  const clockAction = useCallback(async (action, extra = {}) => {
    if (actionBusyRef.current) return false;
    actionBusyRef.current = true;
    setActionLoading(action);
    try {
      const body = { action, ...extra };
      if (action === 'pause') {
        if (!body.client_paused_at) {
          body.client_paused_at = new Date(Date.now() + serverOffsetRef.current).toISOString();
        }
        if (!body.idempotency_key) {
          body.idempotency_key = `td-pause-${tournamentId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        }
        if (body.reason && body.pause_reason === undefined) body.pause_reason = body.reason;
        if (body.pause_reason && body.reason === undefined) body.reason = body.pause_reason;
      }
      // Optimistic-concurrency guard: send the level index this screen believes
      // is current so two displays cannot double-advance (API 409s on conflict).
      if (action === 'next_level' && body.from_level === undefined) {
        body.from_level = floor?.clock?.current_level ?? 0;
      }
      if ((action === 'add_time' || action === 'subtract_time') && body.seconds === undefined) {
        body.seconds = 60;
      }
      const postClockRequest = () => commanderFetch(`/api/commander/tournaments/${tournamentId}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      let res;
      try {
        res = await postClockRequest();
      } catch (netErr) {
        if (action !== 'pause') throw netErr;
        await new Promise((resolve) => setTimeout(resolve, 1200));
        res = await postClockRequest();
      }
      if (action === 'pause' && res && (res.status === 502 || res.status === 503 || res.status === 504)) {
        await new Promise((resolve) => setTimeout(resolve, 1200));
        res = await postClockRequest();
      }
      if (res.status === 409) {
        const conflict = await readJson(res);
        await fetchFloor();
        broadcastChange('tournaments');
        if (conflict?.error?.code === 'LEVEL_CONFLICT') return true;
        setToast({ type: 'error', text: extractErrorMessage(conflict?.error, 'Clock Changed. Review The Current Time.') });
        return false;
      }
      const json = await readJson(res);
      if (res.ok && json?.success) {
        if (activeTournament.current !== tournamentId) return false;
        const d = apiData(json);
        if (d.server_now_ms) {
          serverOffsetRef.current = d.server_now_ms - Date.now();
        }
        if (d.next_color_up !== undefined || d.is_bba !== undefined || d.lastClockUndo !== undefined || d.clockAuditLog !== undefined || d.colorUpDetails !== undefined) {
          setClockMeta(prev => ({
            ...(prev || {}),
            ...(d.is_bba !== undefined ? { is_bba: Boolean(d.is_bba) } : {}),
            ...(d.next_color_up !== undefined ? { next_color_up: d.next_color_up } : {}),
            ...(d.lastClockUndo !== undefined ? { lastClockUndo: d.lastClockUndo } : {}),
            ...(d.clockAuditLog !== undefined ? { clockAuditLog: asArray(d.clockAuditLog) } : {}),
            ...(d.colorUpDetails !== undefined ? { colorUpDetails: d.colorUpDetails } : {}),
          }));
        }
        // Auto-print break receipts if the level advance triggered an auto-break
        if (d.auto_break?.executed) {
          printAutoBreakReceipts(d.auto_break);
        }
        // Time-only mutations return an authoritative countdown. A full floor
        // refresh is needed for level/status changes or an older API response.
        const timeOnly = ['adjust_time', 'set_time', 'add_time', 'subtract_time'].includes(action);
        if (timeOnly && Number.isFinite(d.remaining_seconds) && Number.isFinite(d.server_now_ms) &&
            typeof d.clock?.isRunning === 'boolean') {
          floorReadRevision.current += 1;
          const seconds = Math.max(0, d.remaining_seconds);
          setClockSeconds(seconds);
          prevClockSecsRef.current = seconds;
          targetEndServerMsRef.current = d.clock.isRunning ? d.server_now_ms + seconds * 1000 : null;
          setLoadError(null);
        } else {
          await fetchFloor();
        }
        if (action === 'start_break') {
          triggerTvTournamentMoment(floor?.tournament?.venue_id, {
            moment: 'break',
            tournament_name: floor?.tournament?.name || '',
            duration_minutes: Number(extra?.duration_minutes || extra?.minutes) || undefined,
          });
        }
        if (paEnabledRef.current) {
          const actionClips = {
            start: { clipKey: 'tournament_starting', text: 'Attention Players, Welcome To The Tournament. Shuffle Up And Deal.' },
            pause: { clipKey: 'clock_paused', text: 'Attention Players, The Tournament Clock Is Now Paused.' },
            resume: { clipKey: 'clock_resumed', text: 'Attention Players, The Tournament Clock Has Resumed.' },
          };
          const clipSpec = actionClips[action];
          if (clipSpec) {
            announceCustom(clipSpec.text, {
              force: true,
              clipKey: clipSpec.clipKey,
              voiceId: announcerVoiceRef.current,
              dedupeKey: `td:${tournamentId}:${action}`,
            });
          }
        }
        if (action === 'pause' && !extra._undo) {
          setToast({
            type: 'success',
            text: extra.pause_reason ? `Clock Paused (${extra.pause_reason}).` : 'Clock Paused.',
            undoLabel: 'Undo Pause',
            undoAction: 'resume',
          });
        } else if (action === 'resume' && !extra._undo) {
          setToast({
            type: 'success',
            text: 'Clock Resumed.',
            undoLabel: 'Undo Resume',
            undoAction: 'pause',
          });
        } else if (action === 'set_pause_reason') {
          setToast({
            type: 'success',
            text: extra.pause_reason ? `Pause Reason Set: ${extra.pause_reason}.` : 'Pause Reason Cleared.',
          });
        } else if (action === 'set_pause_eta') {
          setToast({
            type: 'success',
            text: Number(extra.pause_eta_minutes) > 0
              ? `Target Resume ETA Set (+${extra.pause_eta_minutes} Min · Holds Until TD Confirms).`
              : 'Target Resume ETA Cleared.',
          });
        } else if (action === 'clear_pause_eta') {
          setToast({ type: 'success', text: 'Target Resume ETA Cleared.' });
        } else if (action === 'start_final_hands') {
          const fh = d?.clock?.finalHands || d?.final_hands || null;
          const total = fh?.total || extra.total_hands || '';
          setToast({
            type: 'success',
            text: total ? `Final ${total} Hands Of The Night Active.` : 'Final Hands Of The Night Active.',
          });
        } else if (action === 'advance_final_hand') {
          setToast({ type: 'success', text: 'Recorded +1 Final Hand Complete.' });
        } else if (action === 'clear_final_hands') {
          setToast({ type: 'success', text: 'Cleared Final Hands Counter.' });
        }
        broadcastChange('tournaments');
        return true;
      }
      setToast({
        type: 'error',
        text: extractErrorMessage(json?.error, 'Clock Action Failed. Please Try Again.')
      });
      return false;
    } catch (err) {
      console.warn(err);
      setToast({ type: 'error', text: 'Clock Action Failed. Check Console.' });
      return false;
    } finally {
      actionBusyRef.current = false;
      setActionLoading(null);
    }
  }, [floor?.clock?.current_level, tournamentId, fetchFloor]);

  const handleSetTimeSubmit = async (e) => {
    if (e && e.preventDefault) e.preventDefault();
    const secs = parseTimeInputToSeconds(setTimeInput);
    if (secs === null) {
      setToast({ type: 'error', text: 'Enter Time As MM:SS (For Example 12:30).' });
      return;
    }
    const ok = await clockAction('set_time', { seconds: secs });
    if (ok) {
      setSetTimeInput('');
      setToast({ type: 'success', text: `Clock Set To ${formatClock(secs)}.` });
    }
  };

  // Keyboard shortcuts for fast desk/tablet operation:
  // Space = Play/Pause, ArrowRight = +1 Min, ArrowLeft = -1 Min, N = Next Level, P = Prev Level, B = Break
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.repeat || showMessage || showEndConfirm || actionLoading || isHardwareWedgeBurstActive()) return;
      const tag = (e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || tag === 'button' || tag === 'a' || e.target?.isContentEditable) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const cs = floor?.clock?.clock_state || {};
      const tStatus = floor?.tournament?.status;
      const runningNow = cs.status === 'running';
      const notStartedNow = cs.status === 'not_started' ||
        (['scheduled', 'registration', 'registering'].includes(tStatus) && !cs.levelStartedAt);

      if (e.code === 'Space' || e.key === 'MediaPlayPause' || e.key === 'F8') {
        e.preventDefault();
        clockAction(runningNow ? 'pause' : (notStartedNow ? 'start' : 'resume'));
      } else if (e.key === 'PageDown') {
        e.preventDefault();
        setShotClockOpen(true);
        setShotClockRemaining(shotClockPreset);
        setShotClockRunning(true);
      } else if (e.key === 'PageUp') {
        e.preventDefault();
        playClockWarning();
        announceCustom('One Minute Remaining In The Current Level.', {
          force: true,
          clipKey: 'one_minute_warning',
          voiceId: announcerVoiceRef.current,
        });
        if (floor?.tournament?.venue_id) {
          commanderFetch('/api/commander/displays/takeover', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'announce_audio',
              venue_id: floor.tournament.venue_id,
              message: 'One Minute Remaining In The Current Level.',
              clip_key: 'one_minute_warning',
              voice_id: announcerVoiceRef.current,
              chime: true,
            }),
          }).catch(() => {});
        }
        setToast({ type: 'success', text: '1-Minute Warning PA Sent.' });
      } else if (e.key === '.') {
        const fhNow = floor?.alerts?.final_hands || floor?.clock?.clock_state?.final_hands || clockMeta?.finalHands;
        if (fhNow?.active) {
          e.preventDefault();
          clockAction('advance_final_hand');
        }
      } else if (e.key === 'ArrowRight') {
        if (notStartedNow) return;
        e.preventDefault();
        clockAction('adjust_time', { delta_seconds: 60 });
      } else if (e.key === 'ArrowLeft') {
        if (notStartedNow) return;
        e.preventDefault();
        clockAction('adjust_time', { delta_seconds: -60 });
      } else if (!e.shiftKey && e.key === 'n') {
        if (notStartedNow) return;
        e.preventDefault();
        clockAction('next_level');
      } else if (!e.shiftKey && e.key === 'p') {
        if (notStartedNow) return;
        e.preventDefault();
        clockAction('prev_level');
      } else if (!e.shiftKey && e.key === 'b') {
        e.preventDefault();
        if (!notStartedNow) {
          const onManualBreak = !!floor?.alerts?.on_break;
          clockAction(onManualBreak ? 'end_break' : 'start_break');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [floor, clockMeta, shotClockPreset, showMessage, showEndConfirm, actionLoading, clockAction]);

  const toggleH4H = async () => {
    const isActive = Boolean(floor?.alerts?.hand_for_hand || h4hState?.active);
    setH4hBusy('toggle');
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/hand-for-hand`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ active: !isActive, action: !isActive ? 'start' : 'stop' })
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        setH4hState(apiData(json));
        if (!isActive) {
          triggerTvTournamentMoment(floor?.tournament?.venue_id, {
            moment: 'hand_for_hand',
            tournament_name: floor?.tournament?.name || '',
          });
        }
        if (!isActive && paEnabledRef.current) {
          announceCustom('Attention Players, We Are Now Hand For Hand.', {
            force: true,
            clipKey: 'hand_for_hand',
            voiceId: announcerVoiceRef.current,
          });
        }
        await fetchFloor();
        broadcastChange('tournaments');
      } else {
        setToast({
          type: 'error',
          text: extractErrorMessage(json?.error, 'Failed To Toggle Hand-For-Hand. Please Try Again.')
        });
      }
    } catch (err) { console.warn(err); setToast({ type: 'error', text: 'Hand-For-Hand Toggle Failed.' }); }
    finally { setH4hBusy(''); }
  };

  const handleH4HTableToggle = async (tableNum, currentlyComplete) => {
    setH4hBusy(`table-${tableNum}`);
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/hand-for-hand`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: currentlyComplete ? 'table_in_progress' : 'table_complete',
          table_number: tableNum
        })
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setToast({
          type: 'error',
          text: extractErrorMessage(json?.error, 'Failed To Update Table Status.')
        });
        return;
      }
      setH4hState(apiData(json));
      broadcastChange('tournaments');
    } catch (err) {
      console.warn(err);
      setToast({ type: 'error', text: 'Failed To Update Table Status.' });
    } finally {
      setH4hBusy('');
    }
  };

  const handleH4HNextHand = async () => {
    setH4hBusy('next_hand');
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/hand-for-hand`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'next_hand' })
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setToast({
          type: 'error',
          text: extractErrorMessage(json?.error, 'Failed To Deal Next Hand.')
        });
        return;
      }
      const nextData = apiData(json);
      setH4hState(nextData);
      setToast({
        type: 'success',
        text: `Round #${nextData.round_number || 1} Active - Deal Next Hand.`
      });
      broadcastChange('tournaments');
    } catch (err) {
      console.warn(err);
      setToast({ type: 'error', text: 'Failed To Deal Next Hand.' });
    } finally {
      setH4hBusy('');
    }
  };

  const triggerFinalTable = async () => {
    setActionLoading('final');
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/final-table`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ final_table_number: 1 })
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        const ftData = apiData(json);
        triggerTvTournamentMoment(floor?.tournament?.venue_id, {
          moment: 'final_table_redraw',
          tournament_name: floor?.tournament?.name || '',
        });
        if (paEnabledRef.current) {
          announceCustom('Final Table. Players Please Take Your Assigned Seats.', {
            force: true,
            clipKey: 'final_table',
            voiceId: announcerVoiceRef.current,
          });
        }
        setToast({
          type: 'success',
          text: ftData?.auto_paused ? 'Final Table Set. Clock Auto-Paused.' : 'Final Table Set.',
        });
        await fetchFloor();
        broadcastChange('tournaments');
      } else {
        setToast({
          type: 'error',
          text: extractErrorMessage(json?.error, 'Final Table Action Failed. Please Try Again.')
        });
      }
    } catch (err) { console.warn(err); setToast({ type: 'error', text: 'Final Table Action Failed. Check Console.' }); }
    finally { setActionLoading(null); }
  };

  const sendMessage = async () => {
    if (!messageText.trim()) return;
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/message`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: messageText, type: 'announcement', duration_seconds: 60 })
      });
      const json = await readJson(res);
      // A failed broadcast used to leave the modal open with no explanation.
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractErrorMessage(json?.error, 'Broadcast Failed. Please Try Again.') });
        return;
      }
      const spokenText = messageText.trim();
      if (broadcastOverPa && spokenText) {
        // Read custom TD text verbatim without hijacking into a canned clip
        announceCustom(spokenText, {
          force: true,
          preferClip: false,
          voiceId: announcerVoiceRef.current,
        });
        // Dispatch to room PA TVs (non-fatal if takeover API unavailable)
        if (floor?.tournament?.venue_id) {
          commanderFetch('/api/commander/displays/takeover', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'announce_audio',
              venue_id: floor.tournament.venue_id,
              message: spokenText,
              voice_id: announcerVoiceRef.current,
              chime: true,
            }),
          }).catch(() => {});
        }
      }
      setMessageText('');
      setShowMessage(false);
      setToast({
        type: 'success',
        text: broadcastOverPa ? 'Message Broadcast To Displays And Room PA.' : 'Message Is On The Clock Displays.',
      });
      await fetchFloor();
      broadcastChange('tournaments');
    } catch (err) {
      console.warn(err);
      setToast({ type: 'error', text: 'Broadcast Failed. Check Console.' });
    }
  };

  // One tap: banner on the displays (message.js) + push to players (notify.js).
  // The two calls are independent, so a push failure never swallows the banner
  // and the TD is told exactly which half landed.
  const sendFloorAnnouncement = async (item) => {
    if (announcing) return;
    setAnnouncing(item.key);
    try {
      const [msgRes, pushRes] = await Promise.all([
        commanderFetch(`/api/commander/tournaments/${tournamentId}/message`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: item.message,
            type: item.messageType,
            duration_seconds: item.durationSeconds
          })
        }).catch(() => null),
        commanderFetch(`/api/commander/tournaments/${tournamentId}/notify`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            type: item.notifyType,
            message: item.notifyMessage || item.message
          })
        }).catch(() => null)
      ]);

      const msgJson = msgRes ? await msgRes.json().catch(() => null) : null;
      const pushJson = pushRes ? await pushRes.json().catch(() => null) : null;
      const bannerOk = !!(msgRes && msgRes.ok && msgJson?.success);
      const pushOk = !!(pushRes && pushRes.ok && pushJson?.success);
      const notified = apiData(pushJson).in_app ?? apiData(pushJson).sent ?? 0;

      if (!bannerOk && !pushOk) {
        setToast({
          type: 'error',
          text: extractErrorMessage(msgJson?.error, extractErrorMessage(pushJson?.error, 'Announcement Failed. Please Try Again.'))
        });
      } else if (!bannerOk) {
        setToast({ type: 'error', text: 'Push Sent, But The Display Banner Failed.' });
      } else if (!pushOk) {
        setToast({ type: 'error', text: `"${item.message}" Is On The Displays, But The Push Failed.` });
      } else {
        setToast({
          type: 'success',
          text: `"${item.message}" On The Displays, ${notified} Player${notified === 1 ? '' : 's'} Notified.`
        });
      }

      if (bannerOk) {
        const momentByKey = {
          break: 'break',
          color_up: 'color_up',
          final_table: 'final_table_redraw',
          hand_for_hand: 'hand_for_hand',
        };
        const mappedMoment = momentByKey[item.key];
        if (mappedMoment) {
          triggerTvTournamentMoment(floor?.tournament?.venue_id, {
            moment: mappedMoment,
            tournament_name: floor?.tournament?.name || '',
            headline: item.label || item.message,
            message: item.notifyMessage || item.message,
          });
        }
      }
      if ((bannerOk || pushOk) && item.clipKey) {
        if (paEnabledRef.current) {
          announceCustom(item.notifyMessage || item.message, {
            force: true,
            clipKey: item.clipKey,
            voiceId: announcerVoiceRef.current,
          });
        }
        if (floor?.tournament?.venue_id) {
          commanderFetch('/api/commander/displays/takeover', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'announce_audio',
              venue_id: floor.tournament.venue_id,
              message: item.notifyMessage || item.message,
              clip_key: item.clipKey,
              voice_id: announcerVoiceRef.current,
              chime: true,
            }),
          }).catch(() => {});
        }
      }

      await fetchFloor();
      broadcastChange('tournaments');
    } catch (err) {
      console.warn(err);
      setToast({ type: 'error', text: 'Announcement Failed. Check Console.' });
    } finally {
      setAnnouncing(null);
    }
  };

  const sendSchedulePush = async (type, customMessage = null) => {
    if (!tournamentId || pushBusyType) return;
    setPushBusyType(type);
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/notify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type,
          ...(customMessage ? { message: customMessage } : {}),
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractErrorMessage(json?.error, 'Could Not Send Schedule Push Notification.') });
        return;
      }
      const d = apiData(json);
      const count = Number(d?.in_app ?? d?.sent ?? 0);
      setToast({
        type: 'success',
        text: `Schedule Push Sent (${count} Player${count === 1 ? '' : 's'} Notified).`,
      });
    } catch (err) {
      console.warn('Schedule push error:', err);
      setToast({ type: 'error', text: 'Could Not Send Schedule Push Notification.' });
    } finally {
      setPushBusyType(null);
    }
  };

  const handleAdvanceMixedGame = async () => {
    if (advancingMixedGame) return;
    setAdvancingMixedGame(true);
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'advance_mixed_game' }),
      });
      const json = await readJson(res);
      if (res.ok && json?.success) {
        setMixedGameStepOffset(0);
        await fetchFloor();
        broadcastChange('tournaments');
        setToast({ type: 'success', text: 'Mixed-Game Rotation Advanced.' });
      } else {
        setMixedGameStepOffset((v) => v + 1);
        setToast({ type: 'success', text: 'Local Mixed-Game Orbit Advanced.' });
      }
    } catch {
      setMixedGameStepOffset((v) => v + 1);
      setToast({ type: 'success', text: 'Local Mixed-Game Orbit Advanced.' });
    } finally {
      setAdvancingMixedGame(false);
    }
  };

  const addSeatPenalty = (label, durationSeconds) => {
    const tbl = Math.max(1, parseInt(penaltyTable, 10) || 1);
    const seat = Math.max(1, parseInt(penaltySeat, 10) || 1);
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const startedMs = Date.now();
    setSeatPenalties((prev) => [
      {
        id,
        table: tbl,
        seat,
        label,
        endsAtMs: startedMs + durationSeconds * 1000,
        pausedRemainingSec: null,
      },
      ...prev,
    ]);
    setToast({ type: 'success', text: `Penalty Started: Table ${tbl} Seat ${seat} (${label}).` });
  };

  const togglePenaltyPause = (penaltyId) => {
    const now = Date.now();
    setSeatPenalties((prev) => prev.map((p) => {
      if (p.id !== penaltyId) return p;
      if (p.pausedRemainingSec != null) {
        return { ...p, endsAtMs: now + p.pausedRemainingSec * 1000, pausedRemainingSec: null };
      }
      const rem = Math.max(0, Math.ceil((p.endsAtMs - now) / 1000));
      return { ...p, pausedRemainingSec: rem };
    }));
  };

  const removeSeatPenalty = (penaltyId) => {
    setSeatPenalties((prev) => prev.filter((p) => p.id !== penaltyId));
  };

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      containerRef.current?.requestFullscreen?.();
      setIsFullscreen(true);
    } else {
      document.exitFullscreen?.();
      setIsFullscreen(false);
    }
  };

  useEffect(() => {
    const handler = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', handler);
    return () => document.removeEventListener('fullscreenchange', handler);
  }, []);

  // Compute manual-break countdown before early returns so the 1-minute warning
  // hook always runs in the same order on every render (Rules of Hooks).
  const earlyManualBreak = !!floor?.alerts?.on_break;
  const earlyBreakEndsAt = floor?.alerts?.break_ends_at || null;
  const earlySyncedNowMs = nowMs ? nowMs + serverOffsetRef.current : 0;
  const earlyManualBreakEndsMs = earlyManualBreak && earlyBreakEndsAt
    ? new Date(earlyBreakEndsAt).getTime()
    : NaN;
  const earlyManualBreakSecondsLeft = Number.isFinite(earlyManualBreakEndsMs) && earlySyncedNowMs
    ? Math.max(0, Math.floor((earlyManualBreakEndsMs - earlySyncedNowMs) / 1000))
    : null;

  // Fire 1-minute break warning once for manual breaks
  useEffect(() => {
    if (!earlyManualBreak || !earlyBreakEndsAt || earlyManualBreakSecondsLeft == null) return;
    if (earlyManualBreakSecondsLeft > 0 && earlyManualBreakSecondsLeft <= 60 && warnedManualBreakRef.current !== earlyBreakEndsAt) {
      warnedManualBreakRef.current = earlyBreakEndsAt;
      playClockWarning();
      if (paEnabledRef.current) {
        announceCustom('One Minute Remaining In Break. Players Please Take Your Seats.', {
          force: true,
          playChime: false,
          delayMs: 350,
          clipKey: 'break_one_minute',
          voiceId: announcerVoiceRef.current,
          dedupeKey: `td:${tournamentId}:manual-break-1min:${earlyBreakEndsAt}`,
        });
      }
    }
  }, [earlyManualBreak, earlyBreakEndsAt, earlyManualBreakSecondsLeft, tournamentId]);

  const broadcastRoomPaClip = useCallback((clipKey, spokenMessage) => {
    if (paEnabledRef.current) {
      announceCustom(spokenMessage, {
        force: true,
        clipKey,
        voiceId: announcerVoiceRef.current,
      });
    }
    if (floor?.tournament?.venue_id) {
      commanderFetch('/api/commander/displays/takeover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'announce_audio',
          venue_id: floor.tournament.venue_id,
          message: spokenMessage,
          clip_key: clipKey,
          voice_id: announcerVoiceRef.current,
          chime: true,
        }),
      }).catch(() => {});
    }
  }, [floor?.tournament?.venue_id]);

  const handleRoomPaSoundcheck = useCallback(async () => {
    if (soundcheckBusy) return;
    setSoundcheckBusy(true);
    try {
      const vid = floor?.tournament?.venue_id;
      const query = vid ? `?venue_id=${encodeURIComponent(vid)}` : '';
      const res = await commanderFetch(`/api/commander/displays${query}`);
      const json = res.ok ? await readJson(res) : null;
      const allDisplays = asArray(apiData(json).displays).length > 0
        ? asArray(apiData(json).displays)
        : asArray(json?.data);
      const checkNow = Date.now();
      const onlineTvs = allDisplays.filter((d) => {
        if (!d) return false;
        if (d.is_online === true || d.status === 'online') return true;
        const hb = d.last_heartbeat || d.last_seen_at;
        return Boolean(hb && (checkNow - new Date(hb).getTime()) < 120000);
      });
      const armedTvs = onlineTvs.filter((d) => Boolean(
        d.audio_unlocked || d.telemetry?.audio_unlocked || d.config?.audio_unlocked
      ));
      const primaryTv = onlineTvs.find((d) => Boolean(
        d.is_primary_pa || d.config?.audio_profile?.primary_pa || d.config?.primary_pa
      ));
      const primaryArmed = primaryTv && Boolean(
        primaryTv.audio_unlocked || primaryTv.telemetry?.audio_unlocked || primaryTv.config?.audio_unlocked
      );
      const activePaTv = primaryArmed
        ? primaryTv
        : (armedTvs[0] || primaryTv || onlineTvs[0] || null);
      const failoverStatus = primaryTv && activePaTv && activePaTv.device_id !== primaryTv.device_id
        ? `Failover To ${activePaTv.device_name || activePaTv.device_id}`
        : (activePaTv ? `Active PA: ${activePaTv.device_name || activePaTv.device_id || 'Room TV'}` : 'Local Speaker Fallback');

      if (vid) {
        await commanderFetch('/api/commander/displays/takeover', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'test_audio',
            venue_id: vid,
            ...(activePaTv?.device_id ? { device_id: activePaTv.device_id } : {}),
            voice_id: announcerVoiceRef.current,
          }),
        }).catch(() => {});
      }
      if (!activePaTv) {
        previewAnnouncerVoice(announcerVoiceRef.current);
      }
      setToast({
        type: 'success',
        text: `PA Soundcheck: ${onlineTvs.length} Online, ${armedTvs.length} Armed (${failoverStatus}).`,
      });
    } catch (err) {
      console.warn('PA soundcheck error:', err);
      setToast({ type: 'error', text: 'Room PA Soundcheck Failed. Check Display Network.' });
    } finally {
      setSoundcheckBusy(false);
    }
  }, [soundcheckBusy, floor?.tournament?.venue_id]);

  const handleFireCustomPaClip = useCallback(async (clip) => {
    if (!clip?.url || customClipBusyId) return;
    setCustomClipBusyId(clip.id || clip.url);
    try {
      if (paEnabledRef.current && typeof window !== 'undefined' && typeof window.Audio === 'function') {
        try {
          const player = new window.Audio(clip.url);
          player.play?.().catch?.(() => {});
        } catch { /* ignore local playback failure */ }
      }
      if (floor?.tournament?.venue_id) {
        const res = await commanderFetch('/api/commander/displays/takeover', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'announce_audio',
            venue_id: floor.tournament.venue_id,
            message: clip.label || 'Custom Venue Announcement',
            custom_clip_url: clip.url,
            voice_id: announcerVoiceRef.current,
            chime: true,
          }),
        });
        if (!res.ok) throw new Error(`Takeover ${res.status}`);
      }
      setToast({ type: 'success', text: `Broadcasted Custom PA Clip: ${clip.label || 'Announcement'}.` });
    } catch (err) {
      console.warn('Custom PA clip error:', err);
      setToast({ type: 'error', text: 'Could Not Broadcast Custom PA Clip.' });
    } finally {
      setCustomClipBusyId(null);
    }
  }, [customClipBusyId, floor?.tournament?.venue_id]);

  const navigateTo = (path) => router.push(`/commander/td/${tournamentId}${path}`);

  if (loading) {
    return (
      <CommanderLayout title="Commander - Clock" backHref={`/commander/td/${tournamentId}`}>
        <div className="min-h-[50vh] bg-[#040D18] flex items-center justify-center">
          <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" />
        </div>
      </CommanderLayout>
    );
  }

  if (loadError && !floor) {
    return (
      <CommanderLayout title="Commander - Clock" backHref={`/commander/td/${tournamentId}`}>
        <SEOHead
          title="Commander - Clock"
          description="Club Commander Poker Room Management Tool."
          noindex={true}
        />
        <div className="min-h-[50vh] bg-[#040D18] px-4 py-8">
          <LoadError message={loadError} onRetry={fetchFloor} />
        </div>
      </CommanderLayout>
    );
  }

  const clock = floor?.clock || {};
  const stats = floor?.stats || {};
  const alerts = floor?.alerts || {};
  const tournament = floor?.tournament || {};
  const clockState = clock.clock_state || {};
  const isNotStarted = clockState.status === 'not_started' ||
    (['scheduled', 'registration', 'registering'].includes(tournament.status) && !clockState.levelStartedAt);
  const isRunning = !isNotStarted && (
    clockState.status === 'running' ||
    (['running', 'final_table', 'hand_for_hand'].includes(tournament.status) && clockState.status !== 'paused')
  );
  const isPaused = !isNotStarted && (clockState.status === 'paused' || tournament.status === 'paused');

  // Break state has two sources and the screen showed neither: the manual
  // toggle (settings.clock_state.on_break, surfaced as alerts.on_break) and a
  // scheduled break ROW in the structure (row.is_break with its own duration).
  const blindStructure = Array.isArray(tournament.blind_structure) ? tournament.blind_structure : [];
  const currentLevelIdx = clock.current_level ?? 0;
  const currentRow = blindStructure[currentLevelIdx] || null;
  const rowIsBreak = !!currentRow?.is_break;
  const breakRowMinutes = currentRow ? (currentRow.duration ?? currentRow.duration_minutes ?? 0) : 0;
  const manualBreak = !!alerts.on_break;
  const onBreak = manualBreak || rowIsBreak;
  // B-30 (2026-12-07): a manual break runs its own countdown (alerts.break_ends_at)
  // and the server resumes play when it reaches zero. Apply server clock offset to eliminate drift.
  const syncedNowMs = earlySyncedNowMs;
  const manualBreakSecondsLeft = earlyManualBreakSecondsLeft;
  const breakSecondsLeft = clockSeconds ?? clockState.remaining_seconds ?? null;
  const isBba = Boolean(
    clockMeta?.is_bba ||
    (currentRow && !currentRow.is_break && Number(currentRow.ante || 0) > 0 && Number(currentRow.ante) === Number(currentRow.big_blind))
  );
  const nextColorUp = clockMeta?.next_color_up !== undefined
    ? clockMeta.next_color_up
    : findNextColorUpLocal(blindStructure, currentLevelIdx, breakSecondsLeft ?? 0);

  const guaranteedPoolAmount = Number(tournament.guaranteed_pool) || 0;
  const lateRegRemainingMinutes = stats.late_reg_open
    ? computeLateRegRemainingMinutes(
        blindStructure,
        currentLevelIdx,
        breakSecondsLeft ?? 0,
        tournament.late_registration_levels
      )
    : 0;
  const elapsedMinutes = tournament.actual_start
    ? Math.max(0, Math.round((Date.now() - new Date(tournament.actual_start).getTime()) / 60000))
    : 0;
  const overlayRadar = guaranteedPoolAmount > 0
    ? calculateOverlayRadar({
        guaranteedPool: guaranteedPoolAmount,
        buyinAmount: Number(tournament.buyin_amount) || 0,
        entriesCount: Number(stats.total_entries) || 0,
        reentriesCount: Number(stats.total_rebuys) || 0,
        lateRegRemainingMinutes,
        elapsedMinutes
      })
    : null;
  const overlayBadge = overlayRadar
    ? formatOverlayRadarLabel(overlayRadar.status, overlayRadar.overlayAmount)
    : null;

  const h4hActive = Boolean(alerts.hand_for_hand || h4hState?.active);
  const h4hActiveTables = asArray(h4hState?.active_tables);
  const h4hCompletedTables = asArray(h4hState?.completed_tables);
  const h4hCompletedSet = new Set(h4hCompletedTables.map((t) => Number(t)));
  const h4hCompletedCount = h4hState?.completed_count ?? h4hActiveTables.filter((t) => h4hCompletedSet.has(Number(t))).length;
  const h4hTotalTables = h4hState?.total_tables ?? h4hActiveTables.length;
  const h4hAllComplete = Boolean(
    h4hState?.all_tables_complete ?? (h4hTotalTables > 0 && h4hCompletedCount >= h4hTotalTables)
  );
  const h4hRoundNumber = Math.max(1, Number(h4hState?.round_number) || 1);

  // Wave 2 runtime metadata from /api/commander/tournaments/[id]/clock
  const runtimeMeta = clockMeta?.meta || {};
  const metaCurrency = runtimeMeta.currency || tournament.settings?.currency || 'USD';
  const metaVariant = String(runtimeMeta.game_variant || tournament.settings?.game_variant || tournament.variant || 'nlh').toLowerCase();
  const baseMixedGame = runtimeMeta.mixed_game
    || getActiveMixedGame(metaVariant, Math.max(0, (clock.display_level || 1) - 1));

  // Wave 3 derived metrics: Projected Finish, Final Table Rollback / HU Halving, Mystery Bounty Vault, Break Roll-Call, TDA #17 Bubble Resolver
  const totalChipsInPlay = Number(stats.total_chips_in_play)
    || Number(stats.total_chips)
    || ((Number(stats.total_entries) || Number(stats.players_remaining) || 0) * (Number(tournament.starting_chips) || 0));

  const projectedFinish = estimateTournamentFinishTime({
    totalChipsInPlay,
    blindStructure,
    currentLevelIndex: currentLevelIdx,
    secondsRemainingInLevel: breakSecondsLeft ?? 0,
    nowMs: syncedNowMs || Date.now(),
  });
  const projectedFinishClockLabel = projectedFinish.estimatedFinishIso
    ? new Date(projectedFinish.estimatedFinishIso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
    : null;

  const ftAdjustment = evaluateFinalTableStructureAdjustment({
    playersRemaining: Number(stats.players_remaining) || 0,
    totalChipsInPlay,
    blindStructure,
    currentLevelIndex: currentLevelIdx,
    ftMinAvgBb: tournament.settings?.ft_min_avg_bb ?? 25,
    headsUpHalveMinutes: tournament.settings?.heads_up_halve_minutes !== false,
    tableMax: tournament.settings?.table_max ?? 9,
  });

  const activeTableNumbers = (() => {
    const fromTables = asArray(floor?.tables)
      .map((t) => Number(t?.table_number ?? t))
      .filter((n) => Number.isInteger(n) && n > 0);
    const merged = [...new Set([...fromTables, ...h4hActiveTables.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0)])];
    return merged.sort((a, b) => a - b);
  })();

  const breakReadyCount = activeTableNumbers.filter((tNum) => {
    const rec = breakRollCall[tNum] || {};
    return Boolean(rec.dealer_seated && rec.color_up_verified && rec.bags_unbagged);
  }).length;
  const allBreakTablesReady = activeTableNumbers.length === 0 || breakReadyCount >= activeTableNumbers.length;

  const toggleBreakCheck = (tableNum, field) => {
    setBreakRollCall((prev) => ({
      ...prev,
      [tableNum]: {
        dealer_seated: false,
        color_up_verified: false,
        bags_unbagged: false,
        ...(prev[tableNum] || {}),
        [field]: !prev[tableNum]?.[field],
      },
    }));
  };

  const markAllBreakTablesReady = () => {
    const next = {};
    for (const tNum of activeTableNumbers) {
      next[tNum] = { dealer_seated: true, color_up_verified: true, bags_unbagged: true };
    }
    setBreakRollCall(next);
  };

  const bubbleResolution = resolveSimultaneousBubbleBusts(
    bubblePlayers.map((p) => ({
      entry_id: p.id,
      player_name: p.player_name,
      table_number: Number(p.table_number) || null,
      pre_hand_chips: Number(p.pre_hand_chips) || 0,
    })),
    {
      payoutSlots: String(bubblePayoutSlotsInput || '')
        .split(/[,\s]+/)
        .map((v) => Number(v))
        .filter((n) => Number.isFinite(n) && n >= 0),
      nextPaidPosition: Math.max(1, (Number(stats.players_remaining) || 1) - bubblePlayers.length + 1),
      tieBreakMode: bubbleMode,
    }
  );

  const mbTiersRaw = clockMeta?.mystery_bounty_summary?.tiers
    || tournament.settings?.mystery_bounty?.tiers
    || tournament.settings?.mystery_bounty_envelopes
    || [];
  const mbHistoryRaw = clockMeta?.mystery_bounty_summary?.draws
    || tournament.settings?.mystery_bounty?.draws
    || tournament.settings?.mystery_bounty_draws
    || [];
  const isMysteryBountyEvent = tournament.tournament_type === 'mystery_bounty' || mbTiersRaw.length > 0;
  const mbVault = isMysteryBountyEvent
    ? summarizeMysteryBountyVault(mbTiersRaw, mbHistoryRaw, {
        activationMode: tournament.settings?.mystery_bounty_activation_gate || 'itm',
        activationLevel: tournament.settings?.mystery_bounty_activation_level || 1,
        currentLevel: Number(clock.display_level || (currentLevelIdx + 1)),
        isItm: Boolean(stats.is_itm || (stats.paid_places > 0 && Number(stats.players_remaining) <= Number(stats.paid_places))),
        currentDay: Number(tournament.current_day) || 1,
      })
    : null;
  const mbActiveState = mbManualOverride !== null ? mbManualOverride : Boolean(mbVault?.isActivated);
  const mbTokenQueue = asArray(floor?.entries).filter((e) => Number(e?.mystery_bounty_tokens ?? e?.metadata?.mystery_bounty_tokens ?? e?.bounties_won ?? 0) > 0);

  const handleToggleMysteryActivation = async () => {
    if (!tournamentId || mbBusy) return;
    const nextUnlocked = !mbActiveState;
    setMbBusy(true);
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/mystery-bounty`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: nextUnlocked ? 'unlock_vault' : 'lock_vault', activated: nextUnlocked }),
      });
      await readJson(res).catch(() => null);
      setMbManualOverride(nextUnlocked);
      setToast({
        type: 'success',
        text: nextUnlocked ? 'Mystery Bounty Vault UNLOCKED: Pulls Active.' : 'Mystery Bounty Vault LOCKED.',
      });
      fetchFloor();
    } catch {
      setMbManualOverride(nextUnlocked);
      setToast({
        type: 'success',
        text: nextUnlocked ? 'Mystery Bounty Vault Unlocked Locally.' : 'Mystery Bounty Vault Locked Locally.',
      });
    } finally {
      setMbBusy(false);
    }
  };

  const handleBroadcastPresetAnnouncement = async (preset) => {
    if (!preset || presetBusyId) return;
    setPresetBusyId(preset.id);
    try {
      await clockAction('broadcast_preset_announcement', {
        preset_id: preset.id,
        label: preset.label,
        message: preset.message,
        type: preset.type,
      });
      if (paEnabled) {
        announceCustom(preset.message, { force: true, voiceId: announcerVoice });
      }
      setToast({ type: 'success', text: `Broadcasted PA Preset: ${preset.label}` });
    } finally {
      setPresetBusyId(null);
    }
  };
  const activeMixedGame = baseMixedGame && mixedGameStepOffset > 0
    ? getActiveMixedGame(metaVariant, (baseMixedGame.index || 0) + mixedGameStepOffset)
    : baseMixedGame;
  const bagAndTagAlert = Boolean(runtimeMeta.bag_and_tag_alert);
  const colorUpPrepAlert = runtimeMeta.color_up_prep_alert || null;
  const overlayForecast = runtimeMeta.overlay_forecast || null;
  const mysteryBountySummary = runtimeMeta.mystery_bounty_summary || null;
  const mysteryTopRemaining = mysteryBountySummary
    ? (mysteryBountySummary.top_remaining ?? mysteryBountySummary.topRemaining ?? mysteryBountySummary.highest_remaining ?? 0)
    : 0;
  const mysteryRemainingCount = mysteryBountySummary
    ? (mysteryBountySummary.remaining_count ?? mysteryBountySummary.remainingCount ?? mysteryBountySummary.envelopes_remaining ?? 0)
    : 0;

  return (
    <CommanderLayout title="Commander - Clock" backHref={`/commander/td/${tournamentId}`}>
      {isMysteryBountyEvent && <MysteryChestOverlay tournamentId={tournamentId} role="director" request={commanderFetch} />}
      <SEOHead
        title="Commander - Clock"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />
      <div ref={containerRef} className={`min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans flex flex-col ${isFullscreen ? '' : 'pb-20'}`}>

        {/* Fullscreen header bar */}
        {!isFullscreen && (
          <PageBar
            title="Clock Control"
            summary="Run The Tournament Clock. The Mirror Shows Exactly What The TV Clock Shows. Pause, Resume, Move Levels And Add Or Remove Time Below. Fullscreen Puts The Mirror On The Whole Screen."
            status={tournament.name}
            className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
          >
            <div className="flex gap-2 ml-auto">
              <button onClick={toggleFullscreen} className="w-11 h-11 rounded-lg flex items-center justify-center active:bg-[#132A42]" aria-label="Fullscreen">
                <Maximize className="w-5 h-5 text-[#BDD0E2]" />
              </button>
              <button onClick={() => fetchFloor()} className="w-11 h-11 rounded-lg flex items-center justify-center active:bg-[#132A42]" aria-label="Refresh">
                <RefreshCw className="w-5 h-5 text-[#BDD0E2]" />
              </button>
            </div>
          </PageBar>
        )}

        <ClockMirror tournamentId={tournamentId} isFullscreen={isFullscreen} toggleFullscreen={toggleFullscreen} />

        {/* Controls Section */}
        {!isFullscreen && (
          <div className="flex-1 overflow-y-auto px-4 py-6 flex flex-col items-center">
            {/* Live Level Status Bar: Synced Timer + BBA Badge + Next Color-Up Badge + Voice PA Toggle */}
            <div className="w-full max-w-lg mb-4 p-3 rounded-xl bg-[#0A1829] border border-[#1E3A5F] flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center flex-wrap gap-2 min-w-0">
                <span className="text-lg font-bold font-mono tabular-nums text-[#F2F7FF]">
                  {formatClock(breakSecondsLeft)}
                </span>
                {currentRow && !currentRow.is_break && (
                  <span className="text-xs font-semibold text-[#9FB3C8]">
                    Level {clock.display_level || 1}: {Number(currentRow.small_blind || 0).toLocaleString()}/{Number(currentRow.big_blind || 0).toLocaleString()}
                    {Number(currentRow.ante || 0) > 0 ? ` (${Number(currentRow.ante).toLocaleString()})` : ''}
                  </span>
                )}
                {isBba && (
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-[#1054AE]/15 border border-[#1054AE]/40 text-[#F2F7FF]">
                    BBA
                  </span>
                )}
                {!isOnline && (
                  <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-[#EF4444]/15 border border-[#EF4444]/50 text-[#EF4444] flex items-center gap-1">
                    <WifiOff className="w-3 h-3" />
                    Offline Local Clock Active
                  </span>
                )}
                {mysteryBountySummary && (
                  <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-[#1054AE]/20 border border-[#1054AE]/50 text-[#F2F7FF] flex items-center gap-1">
                    <Gift className="w-3 h-3" />
                    Top Mystery Bounty: {formatTournamentCurrency(mysteryTopRemaining, metaCurrency)}
                    {mysteryRemainingCount > 0 ? ` (${mysteryRemainingCount} Left)` : ''}
                  </span>
                )}
                {overlayRadar && overlayBadge && (
                  <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold border flex items-center gap-1 ${overlayBadge.colorClass}`}>
                    <TrendingUp className="w-3 h-3" />
                    <span>{overlayBadge.label}</span>
                    {overlayRadar.overlayAmount > 0 && (
                      <span>· ${Number(overlayRadar.overlayAmount).toLocaleString()}</span>
                    )}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                <SatinButton variant={paEnabled ? 'primary' : 'secondary'}
                  type="button"
                  onClick={togglePaAnnouncements}
                  aria-pressed={paEnabled}
                  className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 border transition-colors ${paEnabled
                    ? 'border-[#1054AE]/50 text-[#F2F7FF]'
                    : 'border-[#445E77] text-[#9FB3C8]'
                    }`}
                >
                  {paEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
                  {paEnabled ? 'Voice PA On' : 'Voice PA Off'}
                </SatinButton>
                <select
                  aria-label="Announcer Voice"
                  value={announcerVoice}
                  onChange={(e) => handleSelectAnnouncerVoice(e.target.value)}
                  className="min-h-[36px] px-2.5 py-1 rounded-lg bg-[#040D18] border border-[#445E77] text-xs font-bold text-[#F2F7FF] cursor-pointer"
                >
                  {announcerVoiceChoices.map((v) => (
                    <option key={v.id} value={v.id}>{v.label}</option>
                  ))}
                </select>
                <SatinButton
                  variant="secondary"
                  type="button"
                  onClick={() => {
                    const ok = previewAnnouncerVoice(announcerVoice);
                    if (!ok) setToast({ type: 'error', text: 'Audio Playback Unavailable In This Browser.' });
                  }}
                  aria-label="Preview Announcer Voice"
                  className="min-h-[36px] px-2.5 py-1.5 rounded-lg text-xs font-bold text-[#F2F7FF]"
                >
                  Preview
                </SatinButton>
                <SatinButton
                  variant="secondary"
                  type="button"
                  disabled={soundcheckBusy}
                  data-testid="td-room-pa-soundcheck"
                  onClick={handleRoomPaSoundcheck}
                  className="min-h-[36px] px-2.5 py-1.5 rounded-lg text-xs font-bold text-[#F2F7FF] flex items-center gap-1"
                >
                  {soundcheckBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Radio className="w-3.5 h-3.5" />}
                  Room PA Soundcheck
                </SatinButton>
                <SatinButton
                  variant="secondary"
                  type="button"
                  data-testid="td-room-ops-btn"
                  onClick={() => setWave2OpsOpen(true)}
                  className="min-h-[36px] px-2.5 py-1.5 rounded-lg text-xs font-bold text-[#F2F7FF] flex items-center gap-1"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Room Ops &amp; Readiness
                </SatinButton>
                {clockMeta?.lastClockUndo && (
                  <SatinButton
                    variant="danger"
                    type="button"
                    disabled={!!actionLoading}
                    data-testid="td-undo-clock-btn"
                    onClick={() => clockAction('undo_last')}
                    className="min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-bold text-white flex items-center gap-1.5"
                  >
                    {actionLoading === 'undo_last'
                      ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      : <RotateCcw className="w-3.5 h-3.5" />}
                    Undo Last Action
                  </SatinButton>
                )}
                {paEnabled && audioLockState === 'locked' && (
                  <SatinButton
                    variant="primary"
                    type="button"
                    onClick={() => {
                      const ok = armRoomAudio(announcerVoice);
                      setAudioLockState(getAudioUnlockState());
                      setToast({
                        type: ok ? 'success' : 'error',
                        text: ok ? 'Room Audio Armed.' : 'Browser Blocked Audio Unlock. Tap Again.',
                      });
                    }}
                    className="min-h-[36px] px-2.5 py-1.5 rounded-lg text-xs font-bold text-white"
                  >
                    Arm Audio
                  </SatinButton>
                )}
              </div>
              {clockMeta?.colorUpDetails?.label && (
                <div
                  data-testid="td-color-up-details-badge"
                  className="w-full pt-2 mt-1 border-t border-[#1E3A5F] flex items-center gap-2 text-xs text-[#F2F7FF]"
                >
                  <span
                    aria-hidden="true"
                    className="w-3 h-3 rounded-full shrink-0 border border-white/40"
                    style={{ backgroundColor: clockMeta.colorUpDetails.hex || clockMeta.colorUpDetails.color || '#1054AE' }}
                  />
                  <span className="font-bold text-[#F2F7FF]">{clockMeta.colorUpDetails.label}</span>
                </div>
              )}
              {nextColorUp && (
                <div className="w-full pt-2 mt-1 border-t border-[#1E3A5F] flex items-center gap-2 text-xs text-[#F2F7FF]">
                  <Layers className="w-3.5 h-3.5 text-[#F2F7FF] flex-shrink-0" />
                  <span className="font-bold text-[#F2F7FF]">Next Color-Up:</span>
                  <span className="truncate text-[#F2F7FF] font-medium">
                    {nextColorUp.color_up ? `${nextColorUp.color_up} Chips` : nextColorUp.label}
                  </span>
                  <span className="ml-auto flex-shrink-0 px-2 py-0.5 rounded bg-[#132240] border border-[#445E77] text-[#F2F7FF] font-semibold">
                    {nextColorUp.minutes_until === 0 ? 'Now' : `In ${nextColorUp.minutes_until} Min`}
                  </span>
                </div>
              )}
              {toolSwitches.isOn('finish_eta') && projectedFinishClockLabel && (
                <div className="w-full pt-2 mt-1 border-t border-[#1E3A5F] flex items-center gap-2 text-xs text-[#F2F7FF]">
                  <Clock className="w-3.5 h-3.5 text-[#F2F7FF] flex-shrink-0" />
                  <span className="font-bold text-[#F2F7FF]">Projected Event Finish:</span>
                  <span className="font-semibold text-[#F2F7FF]">{projectedFinishClockLabel}</span>
                  <span className="text-[#A9BDD1]">
                    (~{Math.floor((projectedFinish.estimatedMinutesRemaining || 0) / 60)}h {(projectedFinish.estimatedMinutesRemaining || 0) % 60}m · Est. L{projectedFinish.projectedEndLevel})
                  </span>
                  <span className="ml-auto px-2 py-0.5 rounded bg-[#132240] border border-[#1E3A5F] text-[11px] text-[#A9BDD1]">
                    {projectedFinish.totalBbNow} Total BB
                  </span>
                </div>
              )}
            </div>

            {/* Wave 4: Live Pace-Drift & Overflow Table Forecaster, VIP Late-Reg Nudge & ISP-Blackout Floor Packet */}
            <Wave4TdOperationsPanels
              mode="clock"
              tournamentId={tournamentId}
              tournament={tournament}
              floor={floor}
              clockMeta={clockMeta}
              isOnline={isOnline}
              elapsedMinutes={elapsedMinutes}
              lateRegRemainingMinutes={lateRegRemainingMinutes}
              onSendVipNudge={(nudges) => sendSchedulePush(
                'late_reg_closing',
                `VIP Late-Reg Alert: ${Array.isArray(nudges) ? nudges.length : 1} Seated Cash Regular(s) Invited Before Cutoff.`
              )}
              onToast={setToast}
            />

            {/* Wave 5: TD Command Bar (Floor Dispatch, TDA Penalties, Mixed-Game Rotation, Hotkeys, Voice & Hardware) */}
            <Wave5TdOperationsPanels
              mode="clock"
              tournamentId={tournamentId}
              tournament={tournament}
              floor={floor}
              wave5Telemetry={clockMeta?.wave5_telemetry || null}
              isOnline={isOnline}
              onToggleClock={() => clockAction(isRunning ? 'pause' : 'resume')}
              onOpenBust={() => router.push(`/commander/td/${tournamentId}/players`)}
              onOpenMoveSeat={() => router.push(`/commander/td/${tournamentId}/tables`)}
              onToggleHandForHand={() => toggleH4H()}
              onOpenAnnouncement={() => setShowMessage(true)}
              onToast={setToast}
            />

            {/* Wave 6: Live Seat Meter, Integrity Detector, Sub-250ms Realtime Channel & IndexedDB Auto-Sync */}
            <Wave6TdOperationsPanels
              mode="clock"
              tournamentId={tournamentId}
              tournament={tournament}
              floor={floor}
              wave6Telemetry={clockMeta?.wave6_telemetry || null}
              wave7Telemetry={clockMeta?.wave7_telemetry || null}
              wave8Telemetry={clockMeta?.wave8_telemetry || null}
              isOnline={isOnline}
              onToast={setToast}
              onRefresh={() => fetchFloor()}
            />

            {/* Final Table Blind Rollback / Heads-Up Level Halving 1-Tap Banner */}
            {toolSwitches.isOn('final_table_rollback') && (ftAdjustment.rollbackRecommended || ftAdjustment.headsUpHalvingRecommended) && (
              <div className="w-full max-w-lg mb-4 p-3.5 rounded-xl bg-[#0D192E] border-2 border-[#1054AE] space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div>
                    <h3 className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">
                      {ftAdjustment.isHeadsUp ? 'Heads-Up Clock Adjustment Available' : 'Final Table Blind Rollback Recommended'}
                    </h3>
                    <p className="text-xs text-[#A9BDD1] mt-0.5">
                      Current Avg Stack: {ftAdjustment.currentAvgBb} BB
                      {ftAdjustment.rollbackRecommended && ` · Rollback To Level ${ftAdjustment.recommendedLevelNumber} Restores ${ftAdjustment.projectedAvgBb} BB Avg`}
                      {ftAdjustment.headsUpHalvingRecommended && ` · Halve Level To ${ftAdjustment.headsUpRecommendedMinutes}m For Heads-Up`}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {ftAdjustment.rollbackRecommended && (
                    <SatinButton
                      variant="primary"
                      size="sm"
                      disabled={!!actionLoading}
                      onClick={() => clockAction('apply_ft_rollback', {
                        target_level_index: ftAdjustment.recommendedLevelIndex,
                        recommended_level_number: ftAdjustment.recommendedLevelNumber,
                      })}
                    >
                      <RotateCcw className="w-3.5 h-3.5" /> Apply FT Rollback (L{ftAdjustment.recommendedLevelNumber})
                    </SatinButton>
                  )}
                  {ftAdjustment.headsUpHalvingRecommended && (
                    <SatinButton
                      variant="primary"
                      size="sm"
                      disabled={!!actionLoading}
                      onClick={() => clockAction('apply_heads_up_halve', {
                        duration_minutes: ftAdjustment.headsUpRecommendedMinutes,
                      })}
                    >
                      <Timer className="w-3.5 h-3.5" /> Halve Level To {ftAdjustment.headsUpRecommendedMinutes}m (HU)
                    </SatinButton>
                  )}
                </div>
              </div>
            )}

            {/* Active Mixed-Game Rotation Switcher (H.O.R.S.E. / Mixed NLH-PLO) */}
            {activeMixedGame && (
              <div className="w-full max-w-lg mb-4 p-3.5 rounded-xl bg-[#0D192E] border border-[#1054AE]/50 flex items-center justify-between gap-3 flex-wrap">
                <div className="flex items-center gap-2.5 min-w-0">
                  <Shuffle className="w-5 h-5 text-[#F2F7FF] flex-shrink-0" />
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="px-2 py-0.5 rounded bg-[#1054AE] text-[11px] font-bold text-white uppercase">
                        Now: {activeMixedGame.current?.code}
                      </span>
                      <span className="text-sm font-bold text-white truncate">{activeMixedGame.current?.label}</span>
                    </div>
                    <p className="text-xs text-[#9FB3C8] mt-0.5">
                      Next In Rotation: {activeMixedGame.next?.label} ({activeMixedGame.next?.code})
                    </p>
                  </div>
                </div>
                <SatinButton
                  variant="primary"
                  type="button"
                  disabled={advancingMixedGame}
                  onClick={handleAdvanceMixedGame}
                  className="min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-bold text-white flex items-center gap-1.5 flex-shrink-0"
                >
                  {advancingMixedGame ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <SkipForward className="w-3.5 h-3.5" />}
                  Advance Game
                </SatinButton>
              </div>
            )}

            {/* Bag & Tag Countdown Banner */}
            {bagAndTagAlert && (
              <div className="w-full max-w-lg mb-4 p-3.5 rounded-xl bg-[#1054AE]/20 border-2 border-[#1054AE] flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <Archive className="w-5 h-5 text-[#F2F7FF] flex-shrink-0" />
                  <div>
                    <h3 className="text-sm font-bold text-white uppercase tracking-wider">
                      Bag &amp; Tag Countdown Active{runtimeMeta.flight_label ? ` · ${runtimeMeta.flight_label}` : ''}
                    </h3>
                    <p className="text-xs text-[#A9BDD1]">
                      Prepare Chip Bags And Receipts For End-Of-Day Verification.
                    </p>
                  </div>
                </div>
                <span className="text-xl font-mono font-bold text-white tabular-nums flex-shrink-0">
                  {formatClock(breakSecondsLeft)}
                </span>
              </div>
            )}

            {/* Pre-Break Color-Up Cage Prep Alert */}
            {colorUpPrepAlert && (
              <div className="w-full max-w-lg mb-4 p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] flex items-center justify-between gap-3 flex-wrap">
                <div className="flex items-center gap-2.5 min-w-0">
                  <Coins className="w-5 h-5 text-[#F2F7FF] flex-shrink-0" />
                  <div className="min-w-0">
                    <h3 className="text-xs font-bold text-white uppercase tracking-wider">
                      Pre-Break Color-Up Cage Prep
                    </h3>
                    <p className="text-xs text-[#A9BDD1] mt-0.5">
                      {colorUpPrepAlert.message || `Retiring ${colorUpPrepAlert.retired_denomination || colorUpPrepAlert.color_up || ''} Chips`}
                      {colorUpPrepAlert.replacement_chips
                        ? ` · Pull ${Number(colorUpPrepAlert.replacement_chips).toLocaleString()} × ${colorUpPrepAlert.replacement_denomination || ''} Chips (${colorUpPrepAlert.replacement_racks || Math.ceil(colorUpPrepAlert.replacement_chips / 100)} Racks)`
                        : ''}
                    </p>
                  </div>
                </div>
                {colorUpPrepAlert.minutes_until != null && (
                  <span className="px-2.5 py-1 rounded bg-[#0D192E] text-xs font-bold text-[#F2F7FF] flex-shrink-0">
                    {colorUpPrepAlert.minutes_until === 0 ? 'Now' : `In ${colorUpPrepAlert.minutes_until} Min`}
                  </span>
                )}
              </div>
            )}

            {/* Live Overlay Risk Banner with 1-Click Last-Call Alert */}
            {overlayForecast?.riskLevel === 'overlay_risk' && (
              <div className="w-full max-w-lg mb-4 p-3.5 rounded-xl bg-[#EF4444]/15 border-2 border-[#EF4444]/60 flex items-center justify-between gap-3 flex-wrap">
                <div className="flex items-center gap-2.5 min-w-0">
                  <ShieldAlert className="w-5 h-5 text-[#EF4444] flex-shrink-0" />
                  <div className="min-w-0">
                    <h3 className="text-xs font-bold text-white uppercase tracking-wider">
                      Live Overlay Risk · Est. {formatTournamentCurrency(overlayForecast.projectedOverlay, metaCurrency)} Shortfall
                    </h3>
                    <p className="text-xs text-[#F2F7FF] mt-0.5">
                      {overlayForecast.entriesNeededForGuarantee} More Entr{overlayForecast.entriesNeededForGuarantee === 1 ? 'y' : 'ies'} Needed To Cover {formatTournamentCurrency(overlayForecast.guarantee, metaCurrency)} Guarantee.
                    </p>
                  </div>
                </div>
                <SatinButton
                  variant="danger"
                  type="button"
                  disabled={Boolean(pushBusyType)}
                  onClick={() => sendSchedulePush('late_reg_closing', `Last Call! ${overlayForecast.entriesNeededForGuarantee} Entries Needed For The ${formatTournamentCurrency(overlayForecast.guarantee, metaCurrency)} Guarantee.`)}
                  className="min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-bold text-white flex items-center gap-1.5 flex-shrink-0"
                >
                  {pushBusyType === 'late_reg_closing' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Bell className="w-3.5 h-3.5" />}
                  Send Last-Call Alert
                </SatinButton>
              </div>
            )}

            {/* Late Reg indicator + approximate wall-clock close time */}
            {stats.late_reg_open && (() => {
              const closeAt = lateRegCloseDate(
                tournament.blind_structure,
                clock.current_level || 0,
                clockSeconds ?? clockState.remaining_seconds,
                tournament.late_registration_levels
              );
              return (
                <div className="mb-4 px-4 py-2 rounded-xl bg-[#1054AE]/10 border border-[#1054AE]/30 text-center">
                  <p className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">Late Reg Open</p>
                  {closeAt && (
                    <p className="text-[11px] text-[#BDD0E2] mt-0.5">
                      Late Reg Closes ~{closeAt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
                    </p>
                  )}
                </div>
              );
            })()}
            {/* ON BREAK state, with the scheduled-break countdown */}
            {onBreak && (
              <div className="w-full max-w-lg mb-5 p-4 rounded-2xl bg-[#1054AE]/10 border-2 border-[#1054AE]/40">
                <div className="flex items-center gap-3">
                  <div className="w-11 h-11 rounded-full bg-[#1054AE]/20 flex items-center justify-center flex-shrink-0">
                    <Coffee className="w-6 h-6 text-[#F2F7FF]" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <h2 className="text-base font-bold text-[#F2F7FF] uppercase tracking-wider">On Break</h2>
                    <p className="text-xs text-[#BDD0E2] truncate">
                      {rowIsBreak
                        ? `${currentRow?.label || 'Scheduled Break'}${breakRowMinutes > 0 ? `, ${breakRowMinutes} Min` : ''}`
                        : manualBreakSecondsLeft != null
                          ? 'Manual Break, Play Resumes Automatically'
                          : 'Manual Break, Clock Paused'}
                    </p>
                  </div>
                  {manualBreak && manualBreakSecondsLeft != null && (
                    <div className="text-right flex-shrink-0">
                      <p className="text-3xl font-bold text-white tabular-nums leading-none">
                        {formatClock(manualBreakSecondsLeft)}
                      </p>
                      <p className="text-[10px] text-[#BDD0E2] uppercase tracking-wider mt-1">Break Remaining</p>
                    </div>
                  )}
                  {rowIsBreak && !manualBreak && (
                    <div className="text-right flex-shrink-0">
                      <p className="text-3xl font-bold text-white tabular-nums leading-none">
                        {formatClock(breakSecondsLeft)}
                      </p>
                      <p className="text-[10px] text-[#BDD0E2] uppercase tracking-wider mt-1">Break Remaining</p>
                    </div>
                  )}
                </div>

                {/* Break-End "All Tables Ready" Roll-Call Gate */}
                {toolSwitches.isOn('restart_gate') && activeTableNumbers.length > 0 && (
                  <div className="mt-3 p-3 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-2.5">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div>
                        <p className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                          Break-End &ldquo;All Tables Ready&rdquo; Roll-Call Gate
                        </p>
                        <p className="text-[11px]" style={{ color: allBreakTablesReady ? '#F2F7FF' : '#A9BDD1' }}>
                          {breakReadyCount} / {activeTableNumbers.length} Tables Verified Ready To Resume
                        </p>
                      </div>
                      <SatinButton size="sm" variant="secondary" onClick={markAllBreakTablesReady}>
                        Mark All Ready
                      </SatinButton>
                    </div>
                    <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                      {activeTableNumbers.map((tNum) => {
                        const rec = breakRollCall[tNum] || {};
                        const tableReady = Boolean(rec.dealer_seated && rec.color_up_verified && rec.bags_unbagged);
                        return (
                          <div
                            key={tNum}
                            className="p-2 rounded-lg bg-[#0A1829] border flex items-center justify-between gap-2 flex-wrap"
                            style={{ borderColor: tableReady ? '#F2F7FF' : '#1E3A5F' }}
                          >
                            <span className="text-xs font-bold text-[#F2F7FF]">
                              Table {tNum} {tableReady ? <CheckCircle2 className="inline w-3.5 h-3.5 align-[-2px]" aria-label="Ready" /> : null}
                            </span>
                            <div className="flex flex-wrap gap-1.5">
                              <SatinButton
                                size="sm"
                                variant={rec.dealer_seated ? 'primary' : 'secondary'}
                                onClick={() => toggleBreakCheck(tNum, 'dealer_seated')}
                              >
                                Dealer Seated
                              </SatinButton>
                              <SatinButton
                                size="sm"
                                variant={rec.color_up_verified ? 'primary' : 'secondary'}
                                onClick={() => toggleBreakCheck(tNum, 'color_up_verified')}
                              >
                                Color-Up Verified
                              </SatinButton>
                              <SatinButton
                                size="sm"
                                variant={rec.bags_unbagged ? 'primary' : 'secondary'}
                                onClick={() => toggleBreakCheck(tNum, 'bags_unbagged')}
                              >
                                Bags Unbagged
                              </SatinButton>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="mt-3 flex gap-2">
                  {manualBreak && (
                    <SatinButton variant="primary"
                      onClick={() => clockAction('end_break')}
                      disabled={!!actionLoading}
                      className="flex-1 h-12 rounded-xl text-white text-sm font-bold flex items-center justify-center gap-2 active:bg-[#1054AE] disabled:opacity-50"
                    >
                      {actionLoading === 'end_break'
                        ? <><Loader2 className="w-4 h-4 animate-spin" /> Ending Break...</>
                        : <><Play className="w-4 h-4" /> End Break And Resume Play</>
                      }
                    </SatinButton>
                  )}
                  {rowIsBreak && !manualBreak && (
                    <SatinButton variant="primary"
                      onClick={() => clockAction('next_level')}
                      disabled={!!actionLoading}
                      className="flex-1 h-12 rounded-xl text-white text-sm font-bold flex items-center justify-center gap-2 active:bg-[#1054AE] disabled:opacity-50"
                    >
                      {actionLoading === 'next_level'
                        ? <><Loader2 className="w-4 h-4 animate-spin" /> Starting Level...</>
                        : <><SkipForward className="w-4 h-4" /> End Break, Start Next Level</>
                      }
                    </SatinButton>
                  )}
                </div>
              </div>
            )}

            {/* PAUSED state banner when paused outside a break */}
            {isPaused && !onBreak && (() => {
              const pauseStartIso = clockState.pause_started_at || clockState.pausedAt || null;
              const pausedAtMs = pauseStartIso ? new Date(pauseStartIso).getTime() : NaN;
              const pausedElapsedSec = Number.isFinite(pausedAtMs) && syncedNowMs
                ? Math.max(0, Math.floor((syncedNowMs - pausedAtMs) / 1000))
                : null;
              const currentReason = alerts.pause_reason || clockState.pause_reason || null;
              const rawEtaIso = alerts.estimated_resume_at || clockState.estimated_resume_at || clockMeta?.estimatedResumeAt || null;
              const etaTargetMs = rawEtaIso ? new Date(rawEtaIso).getTime() : NaN;
              const pauseEtaSecLeft = Number.isFinite(etaTargetMs) && syncedNowMs
                ? Math.max(0, Math.floor((etaTargetMs - syncedNowMs) / 1000))
                : (clockMeta?.estimatedResumeSecondsLeft !== null && clockMeta?.estimatedResumeSecondsLeft !== undefined && Number.isFinite(Number(clockMeta.estimatedResumeSecondsLeft))
                  ? Math.max(0, Math.floor(Number(clockMeta.estimatedResumeSecondsLeft)))
                  : null);
              return (
                <div className="w-full max-w-lg mb-5 p-4 rounded-2xl bg-[#DC2626]/15 border-2 border-[#EF4444]/50 space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-11 h-11 rounded-full bg-[#DC2626]/25 flex items-center justify-center flex-shrink-0">
                        <Pause className="w-6 h-6 text-[#F2F7FF]" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <h2 className="text-base font-bold text-[#F2F7FF] uppercase tracking-wider">Clock Paused</h2>
                          {pausedElapsedSec !== null && (
                            <span data-testid="td-paused-elapsed" className="text-xs font-mono font-bold px-2 py-0.5 rounded bg-[#0A1829] border border-[#EF4444]/50 text-[#F2F7FF]">
                              Paused {formatClock(pausedElapsedSec)}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-[#BDD0E2] mt-0.5">
                          Countdown Frozen At {formatClock(breakSecondsLeft)}{currentReason ? ` · ${currentReason}` : ''}.
                        </p>
                      </div>
                    </div>
                    <SatinButton variant="primary"
                      onClick={() => clockAction('resume')}
                      disabled={!!actionLoading}
                      className="h-11 px-4 rounded-xl text-white text-sm font-bold flex items-center justify-center gap-2 flex-shrink-0 disabled:opacity-50"
                    >
                      {actionLoading === 'resume'
                        ? <><Loader2 className="w-4 h-4 animate-spin" /> Resuming...</>
                        : <><Play className="w-4 h-4" /> Resume Clock</>}
                    </SatinButton>
                  </div>

                  {/* Target Resume ETA (Hold Auto-Resume) */}
                  <div className="pt-2 border-t border-[#EF4444]/25 space-y-2" data-testid="td-pause-eta-section">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-[#F2F7FF]">
                        Target Resume ETA (Hold Auto-Resume)
                      </span>
                      <span data-testid="td-pause-eta-countdown" className="text-xs font-mono font-bold text-[#F2F7FF]">
                        {pauseEtaSecLeft !== null
                          ? `Resumes In ${formatClock(pauseEtaSecLeft)} · Holds Until TD Confirms`
                          : 'Awaiting TD Resume · Holds Until TD Confirms'}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {PAUSE_ETA_PRESETS.map((preset) => (
                        <SatinChip
                          key={preset.minutes}
                          selected={false}
                          disabled={!!actionLoading}
                          data-testid={`td-pause-eta-${preset.minutes}`}
                          onClick={() => clockAction('set_pause_eta', { pause_eta_minutes: preset.minutes })}
                          className="min-h-[32px] px-2.5 py-1 text-[11px] font-bold"
                        >
                          {preset.label}
                        </SatinChip>
                      ))}
                      {(rawEtaIso || pauseEtaSecLeft !== null) && (
                        <SatinChip
                          selected={false}
                          tone="danger"
                          disabled={!!actionLoading}
                          data-testid="td-pause-eta-clear"
                          onClick={() => clockAction('clear_pause_eta')}
                          className="min-h-[32px] px-2.5 py-1 text-[11px] font-bold"
                        >
                          Clear ETA
                        </SatinChip>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-[#EF4444]/25">
                    <span className="text-[11px] font-semibold text-[#BDD0E2] mr-1">Reason On TV:</span>
                    {PAUSE_REASON_PRESETS.map((reason) => {
                      const active = currentReason === reason;
                      return (
                        <SatinButton
                          key={reason}
                          type="button"
                          variant={active ? 'primary' : 'secondary'}
                          disabled={!!actionLoading}
                          onClick={() => clockAction('set_pause_reason', { pause_reason: active ? null : reason })}
                          className="min-h-[30px] px-2.5 py-1 rounded-lg text-[11px] font-bold text-[#F2F7FF]"
                        >
                          {reason}
                        </SatinButton>
                      );
                    })}
                    {currentReason && (
                      <SatinButton
                        type="button"
                        variant="ghost"
                        disabled={!!actionLoading}
                        onClick={() => {
                          setCustomPauseReason('');
                          clockAction('set_pause_reason', { pause_reason: null });
                        }}
                        className="min-h-[30px] px-2.5 py-1 rounded-lg text-[11px] font-bold text-[#BDD0E2]"
                      >
                        Clear Reason
                      </SatinButton>
                    )}
                  </div>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const clean = customPauseReason.trim();
                      if (!clean) return;
                      clockAction('set_pause_reason', { pause_reason: clean }).then((ok) => {
                        if (ok) setCustomPauseReason('');
                      });
                    }}
                    className="flex items-center gap-2"
                  >
                    <input
                      type="text"
                      value={customPauseReason}
                      onChange={(e) => setCustomPauseReason(e.target.value)}
                      maxLength={80}
                      placeholder="Custom Pause Reason For TV Banner..."
                      aria-label="Custom Pause Reason For TV Banner"
                      className="flex-1 min-h-[34px] px-3 py-1 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs text-[#F2F7FF] placeholder-[#9FB3C8]"
                    />
                    <SatinButton
                      type="submit"
                      variant="secondary"
                      disabled={!!actionLoading || !customPauseReason.trim()}
                      className="min-h-[34px] px-3 py-1 rounded-lg text-xs font-bold text-[#F2F7FF]"
                    >
                      Set Reason
                    </SatinButton>
                  </form>
                </div>
              );
            })()}

            {/* Controls */}
            <div className="cmd-clock-transport flex items-center gap-3 mb-3">
              <SatinButton variant="secondary" onClick={() => clockAction('prev_level')} disabled={!!actionLoading || isNotStarted}
                aria-label="Previous Level"
                className="w-14 h-14 rounded-xl border border-[#1E3A5F] flex items-center justify-center active:bg-[#1E3A5F] disabled:opacity-50">
                <SkipBack className="w-6 h-6 text-[#F2F7FF]" />
              </SatinButton>

              <SatinButton variant="secondary" onClick={() => clockAction('adjust_time', { delta_seconds: -60 })} disabled={!!actionLoading || isNotStarted}
                aria-label="Subtract One Minute"
                className="w-14 h-14 rounded-xl border border-[#1E3A5F] flex items-center justify-center active:bg-[#1E3A5F] disabled:opacity-50">
                <Minus className="w-6 h-6 text-[#F2F7FF]" />
              </SatinButton>

              {isRunning ? (
                <SatinButton variant="danger" onClick={() => clockAction('pause')} disabled={!!actionLoading}
                  aria-label="Pause Clock"
                  className="w-24 h-24 rounded-3xl flex flex-col items-center justify-center gap-1 text-white active:opacity-90 disabled:opacity-50 shadow-lg shadow-[#DC2626]/20">
                  {actionLoading === 'pause' ? <Loader2 className="w-9 h-9 text-white animate-spin" /> : <Pause className="w-9 h-9 text-white" />}
                  <span className="text-xs font-bold uppercase tracking-wider text-white">Pause</span>
                </SatinButton>
              ) : (
                <SatinButton variant="primary" onClick={() => clockAction(isNotStarted ? 'start' : isPaused ? 'resume' : 'start')} disabled={!!actionLoading}
                  aria-label={isNotStarted ? 'Start Tournament' : 'Resume Clock'}
                  className="w-24 h-24 rounded-3xl flex flex-col items-center justify-center gap-1 text-white active:opacity-90 disabled:opacity-50 shadow-lg shadow-[#1054AE]/20">
                  {actionLoading === 'start' || actionLoading === 'resume'
                    ? <Loader2 className="w-9 h-9 text-white animate-spin" />
                    : <Play className="w-9 h-9 text-white ml-0.5" />}
                  <span className="text-xs font-bold uppercase tracking-wider text-white">
                    {isNotStarted ? 'Start' : 'Resume'}
                  </span>
                </SatinButton>
              )}

              <SatinButton variant="secondary" onClick={() => clockAction('adjust_time', { delta_seconds: 60 })} disabled={!!actionLoading || isNotStarted}
                aria-label="Add One Minute"
                className="w-14 h-14 rounded-xl border border-[#1E3A5F] flex items-center justify-center active:bg-[#1E3A5F] disabled:opacity-50">
                <Plus className="w-6 h-6 text-[#F2F7FF]" />
              </SatinButton>

              <SatinButton variant="secondary" onClick={() => clockAction('next_level')} disabled={!!actionLoading || isNotStarted}
                aria-label="Next Level"
                className="w-14 h-14 rounded-xl border border-[#1E3A5F] flex items-center justify-center active:bg-[#1E3A5F] disabled:opacity-50">
                <SkipForward className="w-6 h-6 text-[#F2F7FF]" />
              </SatinButton>
            </div>

            {/* Quick Adjust ±1 Min / ±5 Min */}
            <div className="w-full max-w-lg grid grid-cols-4 gap-2 mb-4">
              {[
                { label: '-5 Min', delta: -300 },
                { label: '-1 Min', delta: -60 },
                { label: '+1 Min', delta: 60 },
                { label: '+5 Min', delta: 300 }
              ].map(btn => (
                <SatinButton variant="secondary"
                  key={btn.delta}
                  type="button"
                  onClick={() => clockAction('adjust_time', { delta_seconds: btn.delta })}
                  disabled={!!actionLoading || isNotStarted}
                  className="px-1.5 min-h-[44px] rounded-xl border border-[#445E77] text-[#F2F7FF] text-xs font-bold active:bg-[#132240] disabled:opacity-40"
                >
                  {btn.label}
                </SatinButton>
              ))}
            </div>

            {/* Keyboard shortcuts legend */}
            <div className="hidden sm:flex items-center gap-2 text-xs text-[#9FB3C8] mb-5 text-center">
              <Keyboard className="w-3.5 h-3.5 text-[#F2F7FF] flex-shrink-0" />
              <span>Space Or F8 Play/Pause • Left/Right ±1 Min • N/P Level • B Break • PgDn Shot Clock • PgUp 1m Warning • . +1 Final Hand</span>
            </div>

            {/* Direct Level Picker (set_level) & Direct Time Jump (set_time) */}
            <div className="w-full max-w-lg mb-5 grid grid-cols-1 gap-3">
              {blindStructure.length > 0 && (
                <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-3">
                  <label className="block text-xs font-bold text-[#9FB3C8] uppercase tracking-wider mb-1.5">
                    Jump To Level
                  </label>
                  <select
                    value={clock.current_level ?? 0}
                    disabled={!!actionLoading || isNotStarted}
                    onChange={(e) => {
                      const lvl = parseInt(e.target.value, 10);
                      if (Number.isInteger(lvl)) clockAction('set_level', { level_index: lvl });
                    }}
                    className="w-full min-h-[44px] bg-[#132240] border border-[#445E77] rounded-lg px-3 py-2 text-sm text-[#F2F7FF] focus:outline-none focus:border-[#1054AE] disabled:opacity-50"
                  >
                    {blindStructure.map((row, idx) => {
                      let playNum = 0;
                      for (let i = 0; i <= idx; i++) {
                        if (!blindStructure[i]?.is_break) playNum += 1;
                      }
                      const dur = row.duration ?? row.duration_minutes ?? 0;
                      const rowAnte = Number(row.ante || 0);
                      const rowBb = Number(row.big_blind || 0);
                      const anteTag = rowAnte > 0
                        ? (rowBb > 0 && rowAnte === rowBb ? ` (${rowAnte} BBA)` : ` (${rowAnte} Ante)`)
                        : '';
                      const label = row.is_break
                        ? `${row.label || 'Break'} (${dur} Min)`
                        : `Level ${playNum}: ${row.small_blind || 0}/${row.big_blind || 0}${anteTag} - ${dur} Min`;
                      return (
                        <option key={idx} value={idx}>{label}</option>
                      );
                    })}
                  </select>
                </div>
              )}

              <form onSubmit={handleSetTimeSubmit} className="bg-[#0A1829] border border-[#445E77] rounded-xl p-3">
                <label className="block text-xs font-bold text-[#BDD0E2] uppercase tracking-wider mb-1.5">
                  Set Clock Time (MM:SS)
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={setTimeInput}
                    onChange={(e) => setSetTimeInput(e.target.value)}
                    placeholder={formatClock(clockSeconds ?? clockState.remaining_seconds)}
                    disabled={!!actionLoading || isNotStarted}
                    className="flex-1 min-w-0 min-h-[44px] bg-[#132A42] border border-[#5A7590] rounded-lg px-3 py-2 text-sm font-mono text-[#F2F7FF] placeholder-[#BDD0E2]/50 focus:outline-none focus:border-[#1054AE] disabled:opacity-50"
                  />
                  <SatinButton variant="primary"
                    type="submit"
                    disabled={!!actionLoading || isNotStarted || !setTimeInput.trim()}
                    className="min-h-[44px] px-4 rounded-lg text-white text-xs font-bold active:bg-[#0A4AA8] disabled:opacity-40"
                  >
                    Set
                  </SatinButton>
                </div>
              </form>
            </div>

            {/* Action buttons */}
            <div className="flex flex-wrap gap-2 justify-center max-w-lg">
              <ActionChip icon={Coffee} label={manualBreak ? 'End Break' : 'Start Break'}
                onClick={() => clockAction(manualBreak ? 'end_break' : 'start_break')}
                active={manualBreak} activeColor="#1054AE" disabled={!!actionLoading || isNotStarted} />
              <ActionChip icon={Hand} label={h4hActive ? 'End H4H' : 'H4H'}
                onClick={toggleH4H} active={h4hActive} activeColor="#DC2626" disabled={h4hBusy === 'toggle'} />
              <ActionChip icon={Star} label="Final" onClick={triggerFinalTable}
                active={floor?.tournament?.status === 'final_table'} activeColor="#1054AE"
                disabled={stats.players_remaining > 10} />
              {shotClockConfig.enabled && (
                <ActionChip icon={Clock} label="Table-Tablet Shot Clock" onClick={() => setShotClockOpen(v => !v)}
                  active={shotClockOpen} activeColor="#0C55C0" />
              )}
              <ActionChip icon={BookOpen} label="TDA 2024 & Penalties" onClick={() => setTdaDrawerOpen(v => !v)}
                active={tdaDrawerOpen} activeColor="#1054AE" />
              <ActionChip icon={Volume2} label="Announce" onClick={() => setShowMessage(true)} />
              <ActionChip icon={Maximize} label="Fullscreen" onClick={toggleFullscreen} />
              <ActionChip icon={Square} label="End Event" onClick={() => setShowEndConfirm(true)}
                active={true} activeColor="#EF4444" disabled={!!actionLoading} />
            </div>

            {/* Live Hand-For-Hand Table Tracker Readout */}
            {h4hActive && (
              <div className="w-full max-w-lg mt-4 p-4 rounded-2xl bg-[#0A1829] border-2 border-[#1054AE]/50 space-y-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <Hand className="w-5 h-5 text-[#F2F7FF]" />
                    <div>
                      <h3 className="text-sm font-bold text-[#F2F7FF]">Hand-For-Hand Table Tracker</h3>
                      <p className="text-xs font-semibold text-[#F2F7FF]">
                        Round #{h4hRoundNumber} · {h4hCompletedCount} Of {h4hTotalTables} Tables Complete
                      </p>
                    </div>
                  </div>
                  <SatinButton variant="primary"
                    type="button"
                    disabled={!!h4hBusy}
                    onClick={handleH4HNextHand}
                    className={`min-h-[44px] px-4 rounded-xl text-xs font-bold flex items-center gap-1.5 active:scale-[0.98] disabled:opacity-50 ${
                      h4hAllComplete
                        ? 'text-white'
                        : 'text-white border border-[#1054AE]/40'
                    }`}
                  >
                    {h4hBusy === 'next_hand' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
                    Deal Next Hand
                  </SatinButton>
                </div>

                {h4hAllComplete && (
                  <div className="px-3 py-2 rounded-xl bg-[#1054AE]/15 border border-[#1054AE]/50 flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                    <span className="text-xs font-bold text-[#F2F7FF]">
                      All Tables Complete - Ready To Deal Next Hand
                    </span>
                  </div>
                )}

                {h4hActiveTables.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {h4hActiveTables.map((tableNum) => {
                      const isComplete = h4hCompletedSet.has(Number(tableNum));
                      const isBusy = h4hBusy === `table-${tableNum}`;
                      return (
                        <SatinButton variant={isComplete ? 'primary' : 'secondary'}
                          key={tableNum}
                          type="button"
                          disabled={!!h4hBusy}
                          onClick={() => handleH4HTableToggle(tableNum, isComplete)}
                          className={`min-h-[44px] px-3 py-1.5 rounded-xl border text-xs font-bold flex items-center gap-1.5 active:scale-[0.98] disabled:opacity-50 ${
                            isComplete
                              ? 'border-[#1054AE] text-[#F2F7FF]'
                              : 'border-[#445E77] text-[#BDD0E2]'
                          }`}
                        >
                          {isBusy ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : isComplete ? (
                            <CheckCircle2 className="w-3.5 h-3.5" />
                          ) : (
                            <Hand className="w-3.5 h-3.5 text-[#F2F7FF]" />
                          )}
                          <span>Table {tableNum}: {isComplete ? 'Complete' : 'In Progress'}</span>
                        </SatinButton>
                      );
                    })}
                  </div>
                )}

                {/* TDA Rule #17 Simultaneous Bubble Bust Resolver */}
                <div className="pt-2 border-t border-[#1E3A5F] space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                      TDA Rule #17 Simultaneous Bubble Bust Resolver
                    </span>
                    <SatinButton size="sm" variant="secondary" onClick={() => setBubbleResolverOpen((v) => !v)}>
                      {bubbleResolverOpen ? 'Hide Resolver' : 'Resolve Multi-Table Bust'}
                    </SatinButton>
                  </div>
                  {bubbleResolverOpen && (
                    <div className="p-3 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <SatinButton
                          size="sm"
                          variant={bubbleMode === 'starting_stack' ? 'primary' : 'secondary'}
                          onClick={() => setBubbleMode('starting_stack')}
                        >
                          Rank By Pre-Hand Stack (TDA #17)
                        </SatinButton>
                        <SatinButton
                          size="sm"
                          variant={bubbleMode === 'split_bubble' ? 'primary' : 'secondary'}
                          onClick={() => setBubbleMode('split_bubble')}
                        >
                          Even Bubble Split
                        </SatinButton>
                      </div>
                      <label className="block space-y-1">
                        <span className="text-[11px] uppercase text-[#A9BDD1] font-semibold">
                          Payout Slots For Spanned Positions (Comma-Separated $, e.g. `500, 0`)
                        </span>
                        <input
                          type="text"
                          value={bubblePayoutSlotsInput}
                          onChange={(e) => setBubblePayoutSlotsInput(e.target.value)}
                          className="w-full px-2.5 py-1.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                        />
                      </label>
                      <div className="space-y-1.5">
                        {bubblePlayers.map((bp, idx) => (
                          <div key={bp.id} className="grid grid-cols-12 gap-1.5 items-center">
                            <input
                              type="text"
                              value={bp.player_name}
                              onChange={(e) => setBubblePlayers((prev) => prev.map((r, i) => (i === idx ? { ...r, player_name: e.target.value } : r)))}
                              placeholder="Player Name"
                              className="col-span-5 px-2 py-1.5 rounded bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                            />
                            <input
                              type="number"
                              value={bp.table_number}
                              onChange={(e) => setBubblePlayers((prev) => prev.map((r, i) => (i === idx ? { ...r, table_number: e.target.value } : r)))}
                              placeholder="Tbl"
                              className="col-span-2 px-2 py-1.5 rounded bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                            />
                            <input
                              type="number"
                              value={bp.pre_hand_chips}
                              onChange={(e) => setBubblePlayers((prev) => prev.map((r, i) => (i === idx ? { ...r, pre_hand_chips: e.target.value } : r)))}
                              placeholder="Pre-Hand Chips"
                              className="col-span-4 px-2 py-1.5 rounded bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                            />
                            <SatinButton
                              size="sm"
                              variant="ghost"
                              aria-label="Remove Bubble Player"
                              onClick={() => setBubblePlayers((prev) => prev.filter((_, i) => i !== idx))}
                              className="col-span-1 px-1"
                            >
                              <X className="w-3.5 h-3.5" />
                            </SatinButton>
                          </div>
                        ))}
                        <SatinButton
                          size="sm"
                          variant="secondary"
                          onClick={() => setBubblePlayers((prev) => [...prev, { id: `b${Date.now()}`, player_name: `Seat ${prev.length + 1}`, table_number: String(prev.length + 1), pre_hand_chips: '10000' }])}
                        >
                          <Plus className="w-3.5 h-3.5" /> Add Simultaneous Bust
                        </SatinButton>
                      </div>
                      {bubbleResolution.placements.length > 0 && (
                        <div className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] space-y-1">
                          {bubbleResolution.placements.map((pl) => (
                            <div key={pl.entry_id} className="flex items-center justify-between text-xs text-[#F2F7FF]">
                              <span>
                                <strong>#{pl.finish_position}</strong> {pl.player_name} (Pre-Hand: {pl.pre_hand_chips.toLocaleString()})
                              </span>
                              <span className="font-bold text-[#F2F7FF]">
                                {formatTournamentCurrency(pl.payout_amount, metaCurrency)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* TDA Final Hands Of The Night (3-7) */}
            {(() => {
              const fh = alerts.final_hands || clockState.final_hands || clockMeta?.finalHands || null;
              const fhActive = Boolean(fh?.active);
              return (
                <div
                  data-testid="td-final-hands-card"
                  className="w-full max-w-lg mt-4 p-4 rounded-2xl bg-[#0A1829] border border-[#1E3A5F] space-y-3"
                >
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2">
                      <Shuffle className="w-4 h-4 text-[#F2F7FF]" />
                      <div>
                        <h3 className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">
                          TDA Final Hands Of The Night (3-7)
                        </h3>
                        <p className="text-[11px] text-[#9FB3C8]">
                          {fhActive
                            ? `Final ${fh.total} Hands · Hand ${fh.current} Of ${fh.total}${fh.drawn_randomly ? ' · Random Draw' : ''}${fh.completed ? ' · Complete' : ''}`
                            : 'Draw Randomly Or Select 3 To 7 Final Hands Before Bag And Tag'}
                        </p>
                      </div>
                    </div>
                    <SatinButton
                      variant="primary"
                      size="sm"
                      disabled={!!actionLoading}
                      data-testid="td-draw-final-hands"
                      onClick={async () => {
                        const ok = await clockAction('start_final_hands', { draw_random: true });
                        if (ok) {
                          broadcastRoomPaClip(
                            'final_hands',
                            'Attention Dealers And Players, Final Hands Of The Night Have Been Drawn.'
                          );
                        }
                      }}
                    >
                      <Shuffle className="w-3.5 h-3.5" /> Draw 3-7 Hands
                    </SatinButton>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Manual Final Hand Count">
                    {FINAL_HAND_COUNTS.map((count) => (
                      <SatinChip
                        key={count}
                        selected={Boolean(fhActive && Number(fh?.total) === count)}
                        disabled={!!actionLoading}
                        data-testid={`td-final-hands-count-${count}`}
                        onClick={async () => {
                          const ok = await clockAction('start_final_hands', { total_hands: count });
                          if (ok) {
                            broadcastRoomPaClip(
                              'final_hands',
                              `Attention Dealers And Players, We Will Play ${count} Final Hands Tonight.`
                            );
                          }
                        }}
                        className="min-h-[36px] px-3 text-xs font-bold"
                      >
                        {count}
                      </SatinChip>
                    ))}
                  </div>

                  {fhActive && (
                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[#1E3A5F]">
                      <SatinButton
                        variant="primary"
                        size="sm"
                        disabled={!!actionLoading || Boolean(fh?.completed)}
                        data-testid="td-advance-final-hand"
                        onClick={() => clockAction('advance_final_hand')}
                      >
                        <Plus className="w-3.5 h-3.5" /> +1 Hand Complete
                      </SatinButton>
                      <SatinButton
                        variant="secondary"
                        size="sm"
                        disabled={!!actionLoading || !!announcing}
                        data-testid="td-go-to-bag-and-tag"
                        onClick={async () => {
                          if (isRunning) {
                            await clockAction('pause', { reason: 'Bag And Tag', pause_reason: 'Bag And Tag' });
                          }
                          const bagItem = FLOOR_ANNOUNCEMENTS.find((a) => a.key === 'bag_and_tag');
                          if (bagItem) await sendFloorAnnouncement(bagItem);
                        }}
                      >
                        <Archive className="w-3.5 h-3.5" /> Go To Bag And Tag
                      </SatinButton>
                      <SatinButton
                        variant="ghost"
                        size="sm"
                        disabled={!!actionLoading}
                        data-testid="td-clear-final-hands"
                        onClick={() => clockAction('clear_final_hands')}
                      >
                        Clear Final Hands
                      </SatinButton>
                    </div>
                  )}
                </div>
              );
            })()}

            {/* 1-Click Schedule Push Notify Bar */}
            <div className="w-full max-w-lg mt-4 p-3.5 rounded-2xl bg-[#0A1829] border border-[#1E3A5F] space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Bell className="w-4 h-4 text-[#F2F7FF]" />
                  <h3 className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">1-Click Schedule Push Notify</h3>
                </div>
                <span className="text-[11px] text-[#9FB3C8]">Instant Player Alerts</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {SCHEDULE_PUSH_ACTIONS.map((item) => {
                  const busy = pushBusyType === item.type;
                  return (
                    <SatinButton
                      key={item.type}
                      variant="secondary"
                      type="button"
                      disabled={Boolean(pushBusyType)}
                      onClick={() => sendSchedulePush(item.type)}
                      className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[#445E77] text-xs font-semibold text-[#F2F7FF] flex items-center gap-1.5 disabled:opacity-50"
                    >
                      {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Bell className="w-3.5 h-3.5" />}
                      {item.label}
                    </SatinButton>
                  );
                })}
              </div>
            </div>

            {/* Collapsible TDA 2024 Floor Ruling Reference & Penalty Timer Drawer */}
            {tdaDrawerOpen && (
              <div className="w-full max-w-lg mt-4 p-4 rounded-2xl bg-[#0A1829] border-2 border-[#1054AE]/50 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <BookOpen className="w-5 h-5 text-[#F2F7FF]" />
                    <h3 className="text-sm font-bold text-white uppercase tracking-wider">TDA 2024 Rulings &amp; Seat Penalty Timers</h3>
                  </div>
                  <SatinButton
                    variant="secondary"
                    type="button"
                    onClick={() => setTdaDrawerOpen(false)}
                    aria-label="Close TDA Drawer"
                    className="p-1.5 rounded-lg text-[#A9BDD1]"
                  >
                    <X className="w-4 h-4" />
                  </SatinButton>
                </div>

                {/* Seat Penalty Countdown Timers */}
                <div className="p-3 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">Active Seat Penalty Timers</span>
                    <span className="text-[11px] text-[#9FB3C8]">{seatPenalties.length} Active</span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                    <input
                      type="number"
                      min="1"
                      value={penaltyTable}
                      onChange={(e) => setPenaltyTable(e.target.value)}
                      placeholder="Table"
                      aria-label="Penalty Table Number"
                      className="px-2.5 py-1.5 bg-[#0A1829] border border-[#1E3A5F] rounded-lg text-xs text-white"
                    />
                    <input
                      type="number"
                      min="1"
                      max="10"
                      value={penaltySeat}
                      onChange={(e) => setPenaltySeat(e.target.value)}
                      placeholder="Seat"
                      aria-label="Penalty Seat Number"
                      className="px-2.5 py-1.5 bg-[#0A1829] border border-[#1E3A5F] rounded-lg text-xs text-white"
                    />
                    <SatinButton
                      variant="secondary"
                      type="button"
                      onClick={() => addSeatPenalty('1-Orbit', 15 * 60)}
                      className="py-1.5 px-2 rounded-lg text-xs font-bold text-[#F2F7FF]"
                    >
                      1-Orbit
                    </SatinButton>
                    <SatinButton
                      variant="secondary"
                      type="button"
                      onClick={() => addSeatPenalty('10-Min', 10 * 60)}
                      className="py-1.5 px-2 rounded-lg text-xs font-bold text-[#F2F7FF]"
                    >
                      10-Min
                    </SatinButton>
                    <SatinButton
                      variant="danger"
                      type="button"
                      onClick={() => addSeatPenalty('20-Min', 20 * 60)}
                      className="py-1.5 px-2 rounded-lg text-xs font-bold text-white"
                    >
                      20-Min
                    </SatinButton>
                  </div>
                  {seatPenalties.length > 0 && (
                    <div className="space-y-1.5 pt-1">
                      {seatPenalties.map((p) => {
                        const remSec = p.pausedRemainingSec != null
                          ? p.pausedRemainingSec
                          : Math.max(0, Math.ceil((p.endsAtMs - (nowMs || Date.now())) / 1000));
                        const expired = remSec <= 0;
                        return (
                          <div key={p.id} className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg border ${expired ? 'bg-[#1054AE]/20 border-[#1054AE]' : 'bg-[#0A1829] border-[#0D192E]'}`}>
                            <div className="text-xs font-semibold text-white">
                              Table {p.table} · Seat {p.seat} <span className="text-[#9FB3C8]">({p.label})</span>
                            </div>
                            <div className="flex items-center gap-2">
                              <span className={`font-mono text-sm font-bold tabular-nums ${expired ? 'text-[#F2F7FF]' : 'text-[#EF4444]'}`}>
                                {expired ? 'Complete' : formatClock(remSec)}
                              </span>
                              {!expired && (
                                <SatinButton
                                  variant="secondary"
                                  type="button"
                                  onClick={() => togglePenaltyPause(p.id)}
                                  className="px-2 py-1 rounded text-[11px] font-semibold text-[#F2F7FF]"
                                >
                                  {p.pausedRemainingSec != null ? 'Resume' : 'Pause'}
                                </SatinButton>
                              )}
                              <SatinButton
                                variant="secondary"
                                type="button"
                                onClick={() => removeSeatPenalty(p.id)}
                                aria-label="Remove Penalty Timer"
                                className="px-2 py-1 rounded text-[11px] font-semibold text-[#9FB3C8]"
                              >
                                Clear
                              </SatinButton>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* TDA 2024 Quick-Reference Search */}
                <div className="space-y-2">
                  <div className="relative">
                    <Search className="w-4 h-4 text-[#9FB3C8] absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={tdaSearch}
                      onChange={(e) => setTdaSearch(e.target.value)}
                      placeholder="Search TDA 2024 Rules (BBA, String Bet, Chip Race, Dead Button)..."
                      aria-label="Search TDA 2024 Rules"
                      className="w-full pl-9 pr-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-xs text-white"
                    />
                  </div>
                  <div className="max-h-56 overflow-y-auto space-y-1.5 pr-1">
                    {filteredTdaRules.map((item) => (
                      <div key={item.rule} className="p-2.5 rounded-lg bg-[#0D192E] border border-[#0D192E]">
                        <div className="flex items-center gap-2">
                          <span className="px-1.5 py-0.5 rounded bg-[#1054AE]/25 text-[10px] font-bold text-[#F2F7FF] uppercase">
                            {item.rule}
                          </span>
                          <span className="text-xs font-bold text-white">{item.title}</span>
                        </div>
                        <p className="text-xs text-[#A9BDD1] mt-1 leading-relaxed">{item.summary}</p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* Optional Shot Clock Widget */}
            {shotClockConfig.enabled && shotClockOpen && (
              <div className="w-full max-w-lg mt-4 p-4 rounded-2xl bg-[#0A1829] border-2 border-[#1054AE]/40">
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2">
                    <Clock className="w-5 h-5 text-[#F2F7FF]" />
                    <h3 className="text-sm font-bold text-white uppercase tracking-wider">Table-Tablet Shot Clock</h3>
                  </div>
                  <div className="flex gap-1.5">
                    {[15, 30, 60].map(sec => (
                      <SatinButton variant={shotClockPreset === sec ? 'primary' : 'secondary'}
                        key={sec}
                        onClick={() => { setShotClockPreset(sec); setShotClockRemaining(sec); setShotClockRunning(false); }}
                        className={`px-2.5 py-1 rounded-lg text-xs font-bold ${shotClockPreset === sec ? 'text-white' : 'text-[#9FB3C8]'}`}
                      >
                        {sec}s
                      </SatinButton>
                    ))}
                  </div>
                </div>
                <div className="flex items-center justify-between gap-4">
                  <div className={`text-4xl font-bold font-mono tabular-nums ${shotClockRemaining <= 5 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>
                    {shotClockRemaining}s
                  </div>
                  <div className="flex gap-2">
                    <SatinButton variant="primary"
                      onClick={() => setShotClockRunning(r => !r)}
                      className={`min-h-[44px] px-4 rounded-xl text-sm font-bold flex items-center gap-1.5 ${shotClockRunning ? 'text-white' : 'text-white'}`}
                    >
                      {shotClockRunning ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                      {shotClockRunning ? 'Pause' : 'Start'}
                    </SatinButton>
                    <SatinButton variant="primary"
                      onClick={() => setShotClockRemaining(r => r + shotClockConfig.time_bank_seconds)}
                      className="min-h-[44px] px-3 rounded-xl text-white text-xs font-bold"
                    >
                      +{shotClockConfig.time_bank_seconds}s Time Bank
                    </SatinButton>
                    <SatinButton variant="secondary"
                      onClick={() => { setShotClockRunning(false); setShotClockRemaining(shotClockPreset); }}
                      aria-label="Reset Shot Clock"
                      className="min-h-[44px] px-3 rounded-xl text-[#F2F7FF] flex items-center justify-center"
                    >
                      <RotateCcw className="w-4 h-4" />
                    </SatinButton>
                  </div>
                </div>
                {/* TD Fleet Table-Tablet Shot Clock Controls (Table Tablets ONLY, Never TVs) */}
                {shotClockConfig.enabled && toolSwitches.isOn('shot_clock_fleet') && (
                <div className="mt-3 pt-3 border-t border-[#1E3A5F] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-[#F2F7FF]">
                      TD Fleet Controls: Table Tablets Only (Never TVs)
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <SatinButton
                      variant="primary"
                      size="sm"
                      disabled={!!actionLoading}
                      onClick={() => clockAction('fleet_shot_clock_activate', {
                        seconds: shotClockPreset,
                        target: 'table_tablets_only',
                      })}
                    >
                      <Timer className="w-3.5 h-3.5" /> Activate Shot Clock On All Tablets
                    </SatinButton>
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      disabled={!!actionLoading}
                      onClick={() => clockAction('fleet_time_bank_grant', {
                        count: 3,
                        target: 'table_tablets_only',
                      })}
                    >
                      <Plus className="w-3.5 h-3.5" /> Grant +3 Time Banks Room-Wide
                    </SatinButton>
                  </div>
                </div>
                )}
              </div>
            )}

            {/* Mystery Bounty Live Vault & Pull Queue Panel */}
            {mbVault && (
              <div className="w-full max-w-lg mt-4 p-4 rounded-2xl bg-[#0D192E] border-2 border-[#1E3A5F] space-y-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <Gift className="w-5 h-5 text-[#F2F7FF]" />
                    <div>
                      <h3 className="text-sm font-bold text-[#F2F7FF] uppercase tracking-wider">Mystery Bounty Live Vault</h3>
                      <p className="text-xs" style={{ color: mbActiveState ? '#F2F7FF' : '#A9BDD1' }}>
                        {mbActiveState ? 'ACTIVE: Pulls Unlocked' : mbVault.activationLabel}
                      </p>
                    </div>
                  </div>
                  <SatinButton
                    size="sm"
                    variant={mbActiveState ? 'danger' : 'primary'}
                    disabled={mbBusy}
                    onClick={handleToggleMysteryActivation}
                  >
                    {mbActiveState ? 'Lock Vault' : 'Unlock Vault'}
                  </SatinButton>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F]">
                    <div className="text-[10px] uppercase text-[#A9BDD1]">Live Pull EV</div>
                    <div className="text-base font-bold text-[#F2F7FF]">
                      {formatTournamentCurrency(mbVault.livePullEv, metaCurrency)}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F]">
                    <div className="text-[10px] uppercase text-[#A9BDD1]">Remaining</div>
                    <div className="text-base font-bold text-[#F2F7FF]">
                      {mbVault.totalRemainingEnvelopes} / {mbVault.totalEnvelopes}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F]">
                    <div className="text-[10px] uppercase text-[#A9BDD1]">Top Envelope</div>
                    <div className="text-base font-bold text-[#F2F7FF]">
                      {formatTournamentCurrency(mbVault.topRemainingBounty, metaCurrency)}
                    </div>
                  </div>
                </div>
                {tournament.id === tournamentId && (
                  <MysteryChestThemePicker
                    key={tournamentId}
                    tournamentId={tournamentId}
                    value={tournament.settings?.mystery_chest_theme}
                    disabled={!isOnline}
                    onSaved={(theme) => {
                      setFloor((prev) => prev?.tournament?.id === tournamentId
                        ? { ...prev, tournament: { ...prev.tournament, settings: { ...prev.tournament.settings, mystery_chest_theme: theme } } }
                        : prev);
                      fetchFloor();
                    }}
                  />
                )}
                {mbVault.tiers.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {mbVault.tiers.map((t) => (
                      <span
                        key={t.index}
                        className="px-2 py-1 rounded-md text-xs font-semibold border"
                        style={{
                          background: '#0A1829',
                          borderColor: t.remaining > 0 ? '#1054AE' : '#1E3A5F',
                          color: t.remaining > 0 ? '#F2F7FF' : '#445E77',
                        }}
                      >
                        {t.label}: {t.remaining}/{t.total}
                      </span>
                    ))}
                  </div>
                )}
                {mbTokenQueue.length > 0 && (
                  <div className="pt-2 border-t border-[#1E3A5F] space-y-1">
                    <div className="text-[11px] font-bold uppercase text-[#A9BDD1]">
                      Earned Pull Token Queue ({mbTokenQueue.length})
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {mbTokenQueue.slice(0, 8).map((entry) => (
                        <span key={entry.id} className="px-2 py-0.5 rounded bg-[#132240] text-xs text-[#F2F7FF]">
                          {entry.player_name} ({Number(entry.mystery_bounty_tokens ?? entry.metadata?.mystery_bounty_tokens ?? entry.bounties_won ?? 0)})
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Preset Tournament Floor PA Announcement Deck */}
            {toolSwitches.isOn('floor_pa_deck') && (
            <div className="w-full max-w-lg mt-4 p-4 rounded-2xl bg-[#0A1829] border border-[#1E3A5F] space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Volume2 className="w-4 h-4 text-[#F2F7FF]" />
                  <h3 className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">Preset Tournament Floor PA Deck</h3>
                </div>
                <span className="text-[11px] text-[#A9BDD1]">1-Tap Broadcast + PA</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {PRESET_FLOOR_ANNOUNCEMENTS.map((preset) => (
                  <SatinButton
                    key={preset.id}
                    variant="secondary"
                    size="sm"
                    disabled={!!presetBusyId || !!actionLoading}
                    onClick={() => handleBroadcastPresetAnnouncement(preset)}
                    className="justify-start text-left"
                  >
                    {presetBusyId === preset.id
                      ? <Loader2 className="w-3.5 h-3.5 animate-spin flex-shrink-0" />
                      : <Megaphone className="w-3.5 h-3.5 flex-shrink-0" />}
                    <span className="truncate">{preset.label}</span>
                  </SatinButton>
                ))}
              </div>
            </div>
            )}

            {/* ===== FLOOR ANNOUNCEMENTS (single tap: banner + push) ===== */}
            <div className="w-full max-w-lg mt-6">
              <div className="flex items-center gap-2 mb-2">
                <Megaphone className="w-4 h-4 text-[#F2F7FF]" />
                <h2 className="text-sm font-semibold text-[#BDD0E2] uppercase tracking-wider">
                  Floor Announcements
                </h2>
              </div>
              <p className="text-xs text-[#BDD0E2] mb-3">
                Each One Sets The Banner On Every Clock Display And Pushes To Every Registered Player.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {FLOOR_ANNOUNCEMENTS.map(item => {
                  const Icon = item.icon;
                  const busy = announcing === item.key;
                  return (
                    <SatinButton variant="secondary"
                      key={item.key}
                      onClick={() => sendFloorAnnouncement(item)}
                      disabled={!!announcing}
                      className="h-14 px-4 rounded-xl border border-[#445E77] text-[#F2F7FF] text-sm font-semibold flex items-center gap-3 text-left active:bg-[#132A42] transition-colors disabled:opacity-50"
                    >
                      {busy
                        ? <Loader2 className="w-5 h-5 animate-spin flex-shrink-0" style={{ color: item.color }} />
                        : <Icon className="w-5 h-5 flex-shrink-0" style={{ color: item.color }} />
                      }
                      <span className="flex-1 min-w-0 truncate">{item.label}</span>
                    </SatinButton>
                  );
                })}
              </div>

              {asArray(floor?.custom_pa_clips || clockMeta?.customPaClips).length > 0 && (
                <div className="mt-4 pt-4 border-t border-[#1E3A5F] space-y-2" data-testid="td-custom-pa-clips">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                      Custom Room PA Clips
                    </span>
                    <span className="text-[11px] text-[#9FB3C8]">Instant Audio Takeover</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {asArray(floor?.custom_pa_clips || clockMeta?.customPaClips).map((clip) => {
                      const clipId = clip?.id || clip?.url;
                      const busy = customClipBusyId === clipId;
                      return (
                        <SatinButton
                          key={clipId}
                          variant="secondary"
                          disabled={Boolean(customClipBusyId)}
                          data-testid={`td-custom-pa-clip-${clip?.id || 'item'}`}
                          onClick={() => handleFireCustomPaClip(clip)}
                          className="min-h-[44px] px-3.5 rounded-xl text-xs font-bold text-[#F2F7FF] flex items-center gap-2 text-left"
                        >
                          {busy ? <Loader2 className="w-4 h-4 animate-spin flex-shrink-0" /> : <Volume2 className="w-4 h-4 flex-shrink-0" />}
                          <span className="truncate">{clip?.label || 'Custom Clip'}</span>
                        </SatinButton>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
        {wave2OpsOpen && (
          <TdWave2OperationsDrawer
            open={wave2OpsOpen}
            onClose={() => setWave2OpsOpen(false)}
            tournamentId={tournamentId}
            tournamentName={tournament.name || 'Tournament'}
            clockAuditLog={clockMeta?.clockAuditLog || []}
            onRefreshClock={fetchFloor}
          />
        )}

        {/* Message Modal */}
        {showMessage && (
          <SatinDialog
            id="td-clock-broadcast-message"
            open
            onDismiss={() => setShowMessage(false)}
            labelledBy="td-clock-broadcast-title"
            className="items-end sm:items-center"
            sheetClassName="w-full max-w-lg p-5 space-y-4"
          >
            <h3 id="td-clock-broadcast-title" className="text-lg font-bold text-white">Broadcast To Displays</h3>
            <textarea value={messageText} onChange={e => setMessageText(e.target.value)}
              placeholder="Message To Show On Clock Displays..."
              rows={2}
              className="w-full bg-[#132A42] border border-[#5A7590] rounded-xl px-4 py-3 text-[#F2F7FF] text-base placeholder-[#BDD0E2]/50 focus:outline-none focus:border-[#1054AE] resize-none"
              autoFocus />
            <div className="flex gap-2 flex-wrap">
              {['Color Up', 'Break Time', 'Last Hand', 'Seats Open', 'Registration Closed'].map(q => (
                <SatinButton variant="secondary" key={q} onClick={() => setMessageText(q)}
                  className="px-3 py-2 rounded-lg text-[#BDD0E2] text-xs active:bg-[#1B3753]">{q}</SatinButton>
              ))}
            </div>
            <label className="flex items-center gap-2 text-xs font-semibold text-[#F2F7FF] cursor-pointer">
              <input
                type="checkbox"
                checked={broadcastOverPa}
                onChange={(e) => setBroadcastOverPa(e.target.checked)}
                className="w-4 h-4 accent-[#1054AE]"
              />
              Also Announce Over Room PA
            </label>
            <div className="flex gap-3">
              <SatinButton variant="secondary" onClick={() => setShowMessage(false)}
                className="flex-1 py-3 rounded-xl text-[#F2F7FF] font-medium active:bg-[#1B3753]">Cancel</SatinButton>
              <SatinButton variant="primary" onClick={sendMessage} disabled={!messageText.trim()}
                className="flex-1 py-3 rounded-xl text-white font-medium active:bg-[#0A4AA8] disabled:opacity-50 flex items-center justify-center gap-2">
                <Volume2 className="w-4 h-4" /> Broadcast
              </SatinButton>
            </div>
          </SatinDialog>
        )}

        {/* End Tournament Confirmation */}
        {showEndConfirm && (
          <SatinDialog
            id="td-clock-end-tournament"
            open
            onDismiss={() => { if (actionLoading !== 'end') setShowEndConfirm(false); }}
            disableEscape={actionLoading === 'end'}
            tone="danger"
            labelledBy="td-clock-end-title"
            sheetClassName="w-full max-w-sm p-6"
          >
            <div className="text-center mb-4">
              <div className="w-14 h-14 rounded-full mx-auto mb-3 flex items-center justify-center" style={{ backgroundColor: '#EF444420' }}>
                <Square className="w-7 h-7 text-[#EF4444]" />
              </div>
              <h3 id="td-clock-end-title" className="text-lg font-bold text-white">End Tournament?</h3>
              <p className="text-sm text-[#BDD0E2] mt-1">This Marks The Tournament Completed And Stops The Clock. This Cannot Be Undone.</p>
            </div>
            <div className="flex gap-3">
              <SatinButton variant="secondary" onClick={() => setShowEndConfirm(false)}
                className="flex-1 py-3 rounded-xl text-[#F2F7FF] font-medium active:bg-[#1B3753]">Cancel</SatinButton>
              <SatinButton variant="danger" onClick={async () => { setShowEndConfirm(false); await clockAction('end'); }}
                disabled={actionLoading === 'end'}
                className="flex-1 py-3 rounded-xl text-white font-bold active:opacity-80 disabled:opacity-50">
                {actionLoading === 'end' ? 'Ending...' : 'End Tournament'}
              </SatinButton>
            </div>
          </SatinDialog>
        )}

        {/* Bottom Nav (hidden in fullscreen) */}
        {!isFullscreen && (
          <nav className="fixed bottom-0 left-0 right-0 bg-[#0A1829] border-t border-[#445E77] z-40">
            <div className="flex items-center justify-around h-16 max-w-2xl mx-auto">
              {NAV_ITEMS.map(item => {
                const Icon = NAV_ICONS[item.key];
                const isActive = item.key === 'clock';
                return (
                  <button key={item.key} onClick={() => navigateTo(item.path)}
                    className={`flex flex-col items-center justify-center gap-0.5 w-16 h-14 rounded-lg ${isActive ? 'text-[#F2F7FF]' : 'text-[#BDD0E2] active:text-[#F2F7FF]'
                      }`}>
                    <Icon className="w-5 h-5" />
                    <span className="text-[10px] font-medium capitalize">{item.key}</span>
                  </button>
                );
              })}
            </div>
          </nav>
        )}
      </div>
    
      {/* TOAST */}
      {toast && (
        <div style={{
          position: 'fixed', bottom: 24, right: 24, zIndex: 9999,
          padding: '12px 20px', borderRadius: 12,
          background: toast.type === 'success' ? '#1054AE' : '#EF4444',
          color: '#fff', fontSize: 13, fontWeight: 600,
          boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
          display: 'flex', alignItems: 'center', gap: 8,
          animation: 'slideUp 0.3s ease',
          maxWidth: 360,
        }}>
          <span>{toast.text}</span>
          {toast.undoAction && (
            <SatinButton
              variant="secondary"
              type="button"
              disabled={!!actionLoading}
              onClick={() => {
                const act = toast.undoAction;
                setToast(null);
                clockAction(act, { _undo: true });
              }}
              className="min-h-[28px] px-2.5 py-1 rounded-md text-xs font-bold text-white disabled:opacity-50"
            >
              {toast.undoLabel || 'Undo'}
            </SatinButton>
          )}
          <button onClick={() => setToast(null)} style={{
            background: 'none', border: 'none', color: '#fff',
            cursor: 'pointer', fontSize: 16, lineHeight: 1, padding: 0, marginLeft: 8,
          }}>×</button>
        </div>
      )}
    </CommanderLayout>
  );
}

function ActionChip({ icon: Icon, label, onClick, active, activeColor, disabled }) {
  return (
    <SatinButton variant="secondary" onClick={onClick} disabled={disabled}
      className={`px-4 py-2.5 rounded-xl text-sm font-medium flex items-center gap-2 active:scale-[0.97] transition-transform disabled:opacity-40 ${active
        ? `text-white`
        : 'text-[#BDD0E2] active:bg-[#1B3753]'
        }`}
      style={active ? { backgroundColor: activeColor } : undefined}>
      <Icon className="w-4 h-4" />
      {label}
    </SatinButton>
  );
}
